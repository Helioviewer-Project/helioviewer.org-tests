import { test, expect, Page, TestInfo } from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { Helioviewer } from "../../../page_objects/helioviewer";

const execFileAsync = promisify(execFile);

/**
 * Observation date with both Solar Orbiter SPICE and EUI FSI 174 data
 * in the test data set.
 */
const OBSERVATION_DATE = new Date("2024-12-31T07:55:00Z");

/**
 * Loads Helioviewer and sets up two Solar Orbiter image layers:
 *   - Top layer:    SOLO SPICE intensity Mg IX 70.60 nm
 *   - Bottom layer: SOLO EUI FSI 174
 * EUI FSI 174 is set to full opacity. SPICE keeps the default layer's
 * opacity; tests set it themselves if needed.
 * Returns with the sidebar open.
 */
async function SetupSpiceLayers(hv: Helioviewer) {
  await hv.Load("/");
  await hv.CloseAllNotifications();
  await hv.SetObservationDateTimeFromDate(OBSERVATION_DATE);
  await hv.WaitForLoadingComplete();
  await hv.CloseAllNotifications();
  await hv.OpenSidebar();

  // The first layer in the sidebar is drawn on top. Change the default layer
  // into SPICE so it is the top layer.
  const spice = await hv.getImageLayer(0);
  await spice.set("Observatory:", "SOLO");
  await spice.set("Instrument:", "SPICE");
  await spice.set("Measurement:", "intensity");
  await spice.set("Line:", "Mg IX 70.60 nm");
  await hv.WaitForLoadingComplete();

  // New layers are added below existing layers.
  await hv.AddImageLayer();
  const eui = await hv.getImageLayer(1);
  await eui.set("Observatory:", "SOLO");
  await eui.set("Instrument:", "EUI");
  await eui.set("Detector:", "FSI");
  await eui.set("Measurement:", "174");
  await hv.WaitForLoadingComplete();
  await hv.CloseAllNotifications();
  // Helioviewer gives new layers a reduced starting opacity when other layers
  // share the same layering order, so EUI starts at 50%. Restore it to full
  // opacity.
  await eui.setOpacity(1);

  // Verify SPICE is the top layer and EUI FSI 174 is below it.
  const top = await hv.getImageLayer(0);
  await top.assert("Instrument:", "SPICE");
  await top.assert("Line:", "Mg IX 70.60 nm");
  const bottom = await hv.getImageLayer(1);
  await bottom.assert("Instrument:", "EUI");
  await bottom.assert("Detector:", "FSI");
  await bottom.assert("Measurement:", "174");

  return { spice: top, eui: bottom };
}

/**
 * Regression test for 2D rendering of a Solar Orbiter SPICE raster
 * overlaid on EUI FSI 174.
 */
test("SPICE Mg IX over EUI FSI 174 at 60% opacity", async ({ page }, info) => {
  const hv = new Helioviewer(page, info);
  const { spice } = await SetupSpiceLayers(hv);

  await spice.setOpacity(0.6);
  await hv.WaitForLoadingComplete();
  await hv.CloseSidebar();
  await hv.CloseAllNotifications();

  await expect(page).toHaveScreenshot();
});

/**
 * Regression test for 3D rendering of a Solar Orbiter SPICE raster
 * overlaid on EUI FSI 174.
 */
test("SPICE Mg IX over EUI FSI 174 in 3D", async ({ page, browserName }, info) => {
  test.skip(browserName === "firefox", "Firefox in playwright does not allow webgl2 creation");

  const hv = new Helioviewer(page, info);
  await SetupSpiceLayers(hv);
  await hv.CloseSidebar();

  await MockSolarOrbiterPosition(page);
  await Enable3D(hv, page);
  await hv.CloseAllNotifications();

  await expect(page).toHaveScreenshot();
});

/**
 * Regression test for movies of a Solar Orbiter SPICE raster overlaid on
 * EUI FSI 174. Builds a 1 hour full viewport movie and compares its video
 * stream against a reference movie for the browser engine.
 */
test("SPICE Mg IX over EUI FSI 174 movie", async ({ page, browserName }, info) => {
  const hv = new Helioviewer(page, info);
  await SetupSpiceLayers(hv);
  await hv.SetObservationDateTime("2024/12/31", "06:30:00");
  await hv.WaitForLoadingComplete();
  await hv.CloseAllNotifications();
  await hv.CloseSidebar();

  // Request a 1 hour movie of the full viewport.
  await hv.movie.toggleMovieDrawer();
  await hv.movie.selectFullScreenMovie();
  await page.getByLabel("Duration", { exact: true }).selectOption({ label: "1 hour" });
  await page.getByLabel("Submit").click();

  // The notification names the movie after its layers, so match the rest.
  const movieReady = page.getByText(/movie is ready! Click here to watch or download it\./);
  await expect(movieReady).toBeVisible({ timeout: 240000 });
  await movieReady.click();
  const player = page.locator(".movie-player-dialog");
  await expect(player).toBeVisible();

  const download = page.waitForEvent("download");
  await player.getByTitle("Download high-quality video").click();
  const movie = await fs.promises.readFile(await (await download).path());

  // Keep the movie in the report so a CI generated movie can be used as the reference.
  const moviePath = info.outputPath("spice_movie.mp4");
  await fs.promises.writeFile(moviePath, movie);
  await info.attach("spice_movie.mp4", { path: moviePath, contentType: "video/mp4" });

  await CompareToReferenceMovie(movie, `spice_movie_2024-12-31-${browserName}.mp4`, info);

  // The movie's first frame is at 06:00:55. A screenshot of the same viewport
  // at that time should show the same image.
  await page.keyboard.press("Escape");
  await expect(player).toBeHidden();
  await hv.movie.toggleMovieDrawer();
  await hv.SetObservationDateTime("2024/12/31", "06:00:55");
  await hv.WaitForLoadingComplete();
  await hv.CloseAllNotifications();
  await hv.CloseSidebar();

  await hv.screenshot.toggleScreenshotDrawer();
  await hv.screenshot.createFullScreenshot();
  const screenshotReady = page.getByText(/screenshot is ready! Click here to download\./);
  await expect(screenshotReady).toBeVisible({ timeout: 60000 });
  const screenshotDownload = page.waitForEvent("download");
  await screenshotReady.click();
  const screenshotPath = info.outputPath("spice_screenshot.png");
  await (await screenshotDownload).saveAs(screenshotPath);

  await CompareFirstFrameToScreenshot(moviePath, screenshotPath, info);
});

/**
 * Returns the encoded video stream of an MP4 file, which is the payload of
 * its top level mdat boxes. The API writes the creation time and movie ID
 * into the MP4 metadata, so the rest of the file differs between downloads.
 */
function ExtractVideoStream(movie: Buffer): Buffer {
  const payloads: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= movie.length) {
    let size = movie.readUInt32BE(offset);
    const type = movie.toString("latin1", offset + 4, offset + 8);
    let headerSize = 8;
    if (size === 1) {
      // A 64 bit size follows the box type.
      size = Number(movie.readBigUInt64BE(offset + 8));
      headerSize = 16;
    } else if (size === 0) {
      // The box runs to the end of the file.
      size = movie.length - offset;
    }
    if (size < headerSize || offset + size > movie.length) {
      throw new Error(`Invalid MP4 box "${type}" of size ${size} at offset ${offset}`);
    }
    if (type === "mdat") {
      payloads.push(movie.subarray(offset + headerSize, offset + size));
    }
    offset += size;
  }
  if (payloads.length === 0) {
    throw new Error("MP4 file has no mdat box");
  }
  return Buffer.concat(payloads);
}

/**
 * Compares a movie's video stream against the named reference movie next to
 * this spec. Like Playwright snapshots, a missing reference is written and
 * the test fails, and --update-snapshots overwrites the reference.
 *
 * References are per browser engine because each engine positions the
 * viewport slightly differently (a fraction of a pixel vertically), which
 * changes the bounds sent to postMovie and so the rendered frames. Edge
 * reports browserName "chromium" and shares the Chromium reference.
 */
async function CompareToReferenceMovie(movie: Buffer, referenceName: string, info: TestInfo) {
  const referencePath = path.join(__dirname, referenceName);
  if (!fs.existsSync(referencePath)) {
    await fs.promises.writeFile(referencePath, movie);
    throw new Error(`Reference movie did not exist, wrote it to ${referencePath}; review and commit it`);
  }
  if (info.config.updateSnapshots === "all") {
    await fs.promises.writeFile(referencePath, movie);
    return;
  }
  const reference = await fs.promises.readFile(referencePath);
  expect(
    Buffer.compare(ExtractVideoStream(movie), ExtractVideoStream(reference)),
    "movie video stream differs from reference"
  ).toBe(0);
}

/**
 * Compares the first frame of a movie with a screenshot using ffmpeg, which
 * must be on the PATH. The movie is H.264 at crf 15 in yuv420p, so its frames
 * are close to the server's rendering but not exact; the comparison measures
 * the PSNR between the two images instead of requiring identical pixels.
 * The frame and a difference image are attached to the report.
 */
async function CompareFirstFrameToScreenshot(moviePath: string, screenshotPath: string, info: TestInfo) {
  const framePath = info.outputPath("movie_frame_0.png");
  const diffPath = info.outputPath("movie_frame_0_diff.png");
  await execFileAsync("ffmpeg", ["-v", "error", "-i", moviePath, "-frames:v", "1", "-y", framePath]);
  const { stderr } = await execFileAsync("ffmpeg", [
    "-v",
    "info",
    "-i",
    framePath,
    "-i",
    screenshotPath,
    "-filter_complex",
    "[0:v]format=rgb24,split[a1][a2];[1:v]format=rgb24,split[b1][b2];" +
      "[a1][b1]psnr[p];[a2][b2]blend=all_mode=difference[d]",
    "-map",
    "[d]",
    "-y",
    diffPath,
    "-map",
    "[p]",
    "-f",
    "null",
    "-"
  ]);
  await info.attach("movie_frame_0.png", { path: framePath, contentType: "image/png" });
  await info.attach("spice_screenshot.png", { path: screenshotPath, contentType: "image/png" });
  await info.attach("movie_frame_0_diff.png", { path: diffPath, contentType: "image/png" });

  const psnr = stderr.match(/PSNR r:\S+ g:\S+ b:\S+ average:(\S+)/);
  expect(psnr, `ffmpeg did not report a PSNR:\n${stderr}`).not.toBeNull();
  console.log(`PSNR ${psnr![0]}`);
}

/**
 * Serve Solar Orbiter positions from a fixture instead of NASA SSCWeb.
 * The 3D client looks up the spacecraft position on SSCWeb before calling
 * the local /gse2frame endpoint, and layers stay hidden until that resolves.
 * The fixture covers 07:50-08:25Z on 2024-12-31, which includes both layers'
 * observation times; the client interpolates within it.
 */
async function MockSolarOrbiterPosition(page: Page) {
  const body = fs.readFileSync(path.join(__dirname, "sscweb_solarorbiter_2024-12-31.json"), "utf8");
  await page.route("https://sscweb.gsfc.nasa.gov/WS/sscr/2/locations/solarorbiter/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body })
  );
}

/**
 * Turns on 3D and waits for the scene to render.
 */
async function Enable3D(hv: Helioviewer, page: Page) {
  // This is the 3D model that the images will be rendered onto.
  const glbResponse = page.waitForResponse("**/zit.glb");
  await hv.Toggle3D();
  await glbResponse;
  await hv.WaitForLoadingComplete();
  // Give the scene time to render the images.
  await page.waitForTimeout(3000);
}
