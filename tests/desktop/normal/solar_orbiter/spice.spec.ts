import { test, expect, Page } from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import { Helioviewer } from "../../../page_objects/helioviewer";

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
