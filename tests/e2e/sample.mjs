// Run with npm start in another terminal. No network or private imagery required.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
try {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("https://**", (route) => route.abort());
  await page.goto(process.env.PLOT_BASE_URL ?? "http://127.0.0.1:4721");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.getByText("Running locally").waitFor();
  for (const lang of ["pt", "es", "en"]) {
    await page.locator(".brand-bar button").filter({ hasText: lang }).click();
    await page.waitForFunction((id) => document.documentElement.lang === id, lang);
    assert.equal(await page.locator(".brand-bar [aria-pressed=true]").count(), 1);
    assert.equal(await page.locator("footer strong").textContent(), "Jose Luis Landivar Scott");
    assert.match(await page.locator("footer").textContent(), /Texas A&M AgriLife Research/);
  }
  await button("Load sample field").click();
  await page.getByText("mosaic.tif", { exact: true }).waitFor();
  const run = button("Measure");
  await run.click();
  await button("Cancel").click();
  assert.equal(await button("CSV").count(), 0);
  await run.click();
  await button("CSV").waitFor();
  assert.ok(await page.locator(".map-root.maplibregl-map").evaluate((el) => el.clientHeight > 300));
  for (const format of ["CSV", "GeoJSON", "Shapefile", "Excel"]) {
    const [file] = await Promise.all([page.waitForEvent("download"), button(format).click()]);
    const bytes = await readFile(await file.path());
    assert.ok(bytes.length > 0);
    if (format === "GeoJSON") {
      const { features } = JSON.parse(bytes.toString());
      assert.equal(features.filter((f) => f.geometry.type === "Polygon").length, 12);
    }
    if (format === "CSV") {
      const [header, ...rows] = bytes.toString().trim().split(/\r?\n/);
      assert.equal(rows.length, 12);
      const column = (key) => rows.map((r) => Number(r.split(",")[header.split(",").indexOf(key)]));
      assert.equal(Math.max(...column("area_m2")), 7.2);
      assert.ok(column("canopy_cover_pct").every((v) => v > 0 && v < 100));
    }
  }
  await page.locator(".field input").first().fill("0.1");
  assert.equal(await button("CSV").count(), 0);
  await button("Clear").click();
  await button("Load sample field").waitFor();
  for (const width of [820, 375]) {
    await page.setViewportSize({ width, height: 760 });
    const sheet = await page.locator(".results-sheet").boundingBox();
    const bar = await page.locator(".brand-bar").boundingBox();
    assert.ok(bar.x + bar.width <= sheet.x || bar.y + bar.height <= sheet.y);
    assert.ok(await page.locator(".results-sheet").evaluate((el) => el.scrollWidth <= el.clientWidth));
  }
  assert.deepEqual(errors, []);
  console.log("Sample field, cancellation, exports, languages and responsive controls passed.");
} finally {
  await browser.close();
}
