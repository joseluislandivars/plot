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
  await button("Load sample field").click();
  await page.getByText("Suggested from your files. Review or edit before measuring.", { exact: true }).waitFor();
  await button("Measure").click();
  await button("CSV").waitFor();
  await button("Clear").click();
  await button("Load sample field").waitFor();
  assert.equal(await page.getByRole("heading", { name: "Imagery" }).count(), 0);
  assert.equal(await page.getByText("Pair 1", { exact: true }).count(), 0);
  assert.equal(await page.getByText("Pixels at or above this height are kept.", { exact: true }).count(), 0);
  assert.equal(await page.getByText("Add plots and both images to suggest settings.", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "Add plots and both images to suggest settings.", exact: true }).click();
  await page.getByRole("tooltip").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Pixels at or above this height are kept.", exact: true }).click();
  await page.getByRole("tooltip").waitFor();
  await page.keyboard.press("Escape");
  await button("Add a pair").click();
  await page.getByText("Pair 1", { exact: true }).waitFor();
  await page.getByText("Pair 2", { exact: true }).waitFor();
  await button("Remove").first().click();
  assert.equal(await page.getByText("Pair 1", { exact: true }).count(), 0);
  assert.equal(await page.getByLabel("RGB Orthomosaic", { exact: true }).count(), 1);
  for (const lang of ["pt", "es", "en"]) {
    await page.locator(".language-pill button").filter({ hasText: lang }).click();
    await page.waitForFunction((id) => document.documentElement.lang === id, lang);
    assert.equal(await page.locator(".language-pill [aria-pressed=true]").count(), 1);
    assert.equal(await page.locator("footer strong").textContent(), "Jose L. Landivar Scott");
    assert.match(await page.locator("footer").textContent(), /Texas A&M AgriLife Research/);
  }
  const credits = page.locator("details.maplibregl-ctrl-attrib");
  const toggle = credits.locator("summary");
  await toggle.waitFor();
  assert.equal(await credits.evaluate(el => el.open), false);
  const legend = await page.locator(".map-legend").boundingBox();
  const info = await toggle.boundingBox();
  assert.ok(Math.abs(legend.y + legend.height / 2 - info.y - info.height / 2) < 2);
  await toggle.click();
  assert.equal(await credits.evaluate(el => el.open), true);
  await toggle.click();
  const custom = button("Custom");
  assert.equal(await custom.getAttribute("aria-pressed"), "true");
  // Inspect MapLibre from the browser test without adding a debug API to the app.
  await page.evaluate(() => {
    const el = document.querySelector(".map-root.maplibregl-map");
    const key = Object.keys(el).find(name => name.startsWith("__reactFiber$"));
    for (let fiber = el[key]; fiber; fiber = fiber.return) {
      for (let hook = fiber.memoizedState; hook; hook = hook.next) {
        const map = hook.memoizedState?.current;
        if (typeof map?.getLayer === "function") {
          window.testMap = map;
          return;
        }
      }
    }
    throw new Error("Map did not mount");
  });
  const upload = (label, path) => page.getByLabel(label, { exact: true }).setInputFiles("public/sample/" + path);
  const waitForMosaic = () => page.waitForFunction(() =>
    window.testMap.getLayer("ortho") && window.testMap.isSourceLoaded("ortho") && window.testMap.getZoom() > 15);
  const waitForPlots = () => page.waitForFunction(() => window.testMap.getLayer("plots-line")
    && window.testMap.queryRenderedFeatures({ layers: ["plots-line"] }).length > 0);
  await upload("Boundary", "plots.geojson");
  await waitForPlots();
  await upload("RGB Orthomosaic", "mosaic.tif");
  await waitForMosaic();
  assert.equal(await button("CSV").count(), 0);
  await button("Clear").click();
  await page.waitForFunction(() => !window.testMap.getSource("ortho"));
  await upload("RGB Orthomosaic", "mosaic.tif");
  await waitForMosaic();
  await upload("Boundary", "plots.geojson");
  await waitForPlots();
  await button("Clear").click();
  const style = button("Map style");
  await style.click();
  await page.getByRole("menuitemradio", { name: "None" }).click();
  await upload("Boundary", "plots.geojson");
  await upload("RGB Orthomosaic", "mosaic.tif");
  await upload("CHM", "height.tif");
  await page.getByText("mosaic.tif", { exact: true }).waitFor();
  await page.getByText("Suggested from your files. Review or edit before measuring.", { exact: true }).waitFor();
  assert.equal(await custom.getAttribute("aria-pressed"), "true");
  const settings = page.locator(".field input");
  const values = () => settings.evaluateAll(list => list.map(el => el.value));
  assert.deepEqual(await values(), ["0.12", "0.4", "4.8", "", "0.1", "0.03", "0.01"]);
  await settings.first().fill("0.08");
  await upload("CHM", "height.tif");
  await page.getByText("Manual edits kept. Select Custom again to restore suggestions.").waitFor();
  assert.equal(await settings.first().inputValue(), "0.08");
  await custom.click();
  assert.equal(await settings.first().inputValue(), "0.12");
  await button("Rice").click();
  assert.equal(await settings.first().inputValue(), "0.3");
  await button("Peanut").click();
  assert.deepEqual((await values()).slice(0, 3), ["0.05", "1", "7"]);
  await page.getByText("Advanced", { exact: true }).click();
  await page.getByRole("button", { name: "How far inside the plot the seed sits.", exact: true }).waitFor();
  await page.getByRole("button", { name: "Optional label copied into the results.", exact: true }).waitFor();
  const auto = page.getByRole("checkbox", { name: "Extend clipped searches automatically" });
  assert.ok(await auto.isChecked());
  await auto.uncheck();
  const run = button("Measure");
  await run.click();
  await button("Cancel").click();
  await waitForPlots();
  await waitForMosaic();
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
      assert.ok(column("search_length_m").every(value => value === 7));
      assert.ok(column("canopy_cover_pct").every((v) => v > 0 && v < 100));
    }
  }
  await custom.click();
  // The longest synthetic canopies end at 4 m. Their default 4.8 m
  // windows have clearance, so start on the canopy edge for this check.
  await settings.nth(2).fill("4");
  await auto.check();
  await run.click();
  await button("CSV").waitFor();
  const extended = page.locator("tbody tr").filter({ hasText: "Search extended to" });
  assert.equal(await extended.count(), 3);
  assert.equal(await extended.filter({ hasText: "May be clipped" }).count(), 0);
  const units = page.getByRole("combobox", { name: "Units", exact: true });
  const first = page.locator(".field input").first();
  const metres = await first.inputValue();
  assert.equal(await units.inputValue(), "m");
  await units.selectOption("ft");
  assert.ok(Math.abs(Number(await first.inputValue()) - Number(metres) / 0.3048) < 0.00001);
  assert.equal(await page.locator(".unit-picker option:checked").count(), 1);
  const [download] = await Promise.all([page.waitForEvent("download"), button("CSV").click()]);
  const data = await readFile(await download.path(), "utf8");
  assert.match(data, /area_ft2,canopy_cover_pct,plot_length_ft,plot_width_ft,flags,search_length_ft/);
  assert.ok((await page.locator("thead").innerText()).includes("ft²"));
  assert.ok((await extended.first().innerText()).includes(" ft"));
  await units.selectOption("m");
  assert.equal(await first.inputValue(), metres);
  assert.equal(await button("CSV").count(), 1);
  await units.selectOption("ft");
  await first.fill("1");
  await units.selectOption("m");
  assert.equal(Number(await first.inputValue()), 0.3048);
  await page.locator(".field input").first().fill("0.1");
  assert.equal(await button("CSV").count(), 0);
  await button("Clear").click();
  await page.getByText("plots.geojson", { exact: true }).waitFor({ state: "hidden" });
  assert.equal(await custom.getAttribute("aria-pressed"), "true");
  for (const width of [820, 375]) {
    await page.setViewportSize({ width, height: 760 });
    const sheet = await page.locator(".results-sheet").boundingBox();
    const bar = await page.locator(".language-pill").boundingBox();
    assert.ok(bar.width < 150 && bar.height <= 44);
    assert.equal(await page.locator(".language-pill button").count(), 3);
    assert.ok(bar.x + bar.width <= sheet.x || bar.y + bar.height <= sheet.y);
    assert.ok(await page.locator(".results-sheet").evaluate((el) => el.scrollWidth <= el.clientWidth));
  }
  assert.deepEqual(errors, []);
  console.log("Sample field, cancellation, exports, languages and responsive controls passed.");
} finally {
  await browser.close();
}
