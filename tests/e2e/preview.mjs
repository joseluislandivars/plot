// Run with node tests/e2e/preview.mjs against a production build.
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { localPort } from "../../scripts/port.mjs";

const port = await localPort();
const url = "http://127.0.0.1:" + port;
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], { stdio: "inherit" });
let browser;
try {
  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null) throw new Error("Server exited");
    if (await fetch(url).then(r => r.ok, () => false)) break;
    await delay(500);
  }
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
  const page = await browser.newPage();
  await page.route("https://**", route => route.abort());
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(url);
  await page.getByText("Running locally").waitFor();
  await page.evaluate(() => {
    const el = document.querySelector(".map-root.maplibregl-map");
    const key = Object.keys(el).find(k => k.startsWith("__reactFiber$"));
    for (let f = el[key]; f; f = f.return) {
      for (let h = f.memoizedState; h; h = h.next) {
        if (h.memoizedState?.current?.getLayer) {
          window.mapUnderTest = h.memoizedState.current;
          return;
        }
      }
    }
    throw new Error("Map did not mount");
  });
  const input = page.getByLabel("RGB Orthomosaic", { exact: true });
  const status = page.locator(".map-chrome [role=status]");
  const upload = codec => input.setInputFiles(codec === "lzw" ? "public/sample/mosaic.tif" : "tests/fixtures/preview-jpeg.tif");
  for (const codec of ["lzw", "jpeg"]) {
    await upload(codec);
    await status.waitFor({ state: "visible" });
    assert.match(await status.innerText(), /Mosaic preview.*\d+%/s);
    await status.waitFor({ state: "hidden" });
    await page.waitForFunction(() => {
      const map = window.mapUnderTest;
      return map.getSource("ortho") && map.isSourceLoaded("ortho") && !map.isMoving();
    });
    const pixels = await page.evaluate(async () => {
      const image = new Image();
      image.src = window.mapUnderTest.getSource("ortho").serialize().url;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      return [ctx.getImageData(2, 2, 1, 1).data[3], ...ctx.getImageData(image.width >> 1, image.height >> 1, 1, 1).data];
    });
    assert.equal(pixels[0], 255);
    assert.equal(pixels[4], 255);
    assert.ok(pixels.slice(1, 4).some(channel => channel > 0));
    console.log(codec, "preview and opacity passed");
  }
  await upload("lzw");
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.waitForFunction(() => !window.mapUnderTest.getSource("ortho"));
  assert.equal(await status.count(), 0);
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server.kill();
}
