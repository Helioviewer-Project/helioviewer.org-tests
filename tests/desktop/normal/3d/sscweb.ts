import { Page } from "@playwright/test";
import * as fs from "fs";
import * as path from "path";

const SSCWEB_SDO = "https://sscweb.gsfc.nasa.gov/WS/sscr/2/locations/sdo/";

/**
 * Serve SDO positions from fixtures instead of NASA SSCWeb.
 *
 * The 3D client looks up the spacecraft position on SSCWeb for the window
 * image time to image time + 24 min, then sends the points to /gse2frame.
 * Each fixture is the SSCWeb response for one window, keyed on the window
 * start (the image time):
 * - 20241231T000005Z: image closest to 2024-12-31 00:00Z.
 * - 20241231T000453Z: image closest to 2024-12-31 06:00Z. The test server
 *   has no image near 06:00Z, so it returns the one at 00:04:53Z.
 * - 20241231T000111Z: AIA 94 image in the hello_3d LoadState states.
 *
 * If SSCWeb fails the client silently falls back to the local
 * /coordinate/position API, so a window without a fixture doesn't fail a test.
 */
export async function MockSdoPosition(page: Page) {
  await RouteFixture(page, "20241231T000005Z", "sscweb_sdo_20241231T000005Z.json");
  await RouteFixture(page, "20241231T000453Z", "sscweb_sdo_20241231T000453Z.json");
  await RouteFixture(page, "20241231T000111Z", "sscweb_sdo_20241231T000111Z.json");
}

async function RouteFixture(page: Page, windowStart: string, file: string) {
  const body = fs.readFileSync(path.join(__dirname, file), "utf8");
  await page.route(
    (url) => url.href.startsWith(`${SSCWEB_SDO}${windowStart},`),
    (route) => route.fulfill({ status: 200, contentType: "application/json", body })
  );
}
