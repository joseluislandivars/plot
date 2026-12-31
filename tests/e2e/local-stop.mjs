// Start the real launcher, load the Cyprus sample, stop the terminal process,
// then confirm the page reports that Plot is no longer running.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";

const root = new URL("../..", import.meta.url);

function startLauncher() {
  const child = spawn(process.execPath, ["scripts/local.mjs", "--no-open"], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const ready = new Promise((resolve, reject) => {
    const onData = (chunk) => {
      output += chunk.toString();
      const match = output.match(/Ready at (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) resolve(match[1]);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("error", reject);
    child.once("exit", (code) => {
      reject(new Error("Launcher exited before it was ready (" + code + ").\n" + output));
    });
  });
  return { child, ready, output: () => output };
}

async function stopLauncher(child) {
  if (child.exitCode !== null || child.signalCode) return;
  child.kill("SIGHUP");
  const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
  await once(child, "exit");
  clearTimeout(timer);
}

async function healthOk(url) {
  try {
    const response = await fetch(url + "/api/local-health", { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.ok === true;
  } catch {
    return false;
  }
}

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
let launcher = startLauncher();
try {
  const url = await launcher.ready;
  assert.match(url, /^http:\/\/127\.0\.0\.1:4721$/);
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await page.route("https://**", (route) => route.abort());
  await page.goto(url);
  await page.getByText("Running locally").waitFor();
  assert.equal(await page.getByText("Plot stopped running").count(), 0);
  assert.equal(await healthOk(url), true);

  const upload = (label, path) => page.getByLabel(label, { exact: true }).setInputFiles("public/sample/" + path);
  await upload("Boundary", "plots.geojson");
  await upload("RGB Orthomosaic", "mosaic.tif");
  await upload("CHM", "height.tif");
  await page.getByText("Suggested from your files. Review or edit before measuring.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Measure", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "%" }).first().waitFor();
  assert.equal(await page.getByText("Plot stopped running").count(), 0);

  await stopLauncher(launcher.child);
  assert.equal(await healthOk(url), false);
  const stoppedAt = Date.now();

  await page.getByText("Plot stopped running", { exact: true }).waitFor({ timeout: 12000 });
  await page.getByText("Stopped", { exact: true }).first().waitFor({ timeout: 12000 });
  assert.ok(Date.now() - stoppedAt <= 12000, "banner and Stopped status should appear within 12 s");
  await page.getByRole("button", { name: "Reload page", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Measure", exact: true }).isDisabled(), true);
  await page.getByText("plots.geojson", { exact: true }).waitFor();
  await page.getByText("mosaic.tif", { exact: true }).waitFor();

  launcher = startLauncher();
  const restarted = await launcher.ready;
  assert.equal(restarted, url);
  await page.getByText("Plot stopped running", { exact: true }).waitFor({ state: "hidden", timeout: 12000 });
  await page.getByRole("button", { name: "Measure", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Measure", exact: true }).isDisabled(), false);
  console.log("Local stop banner appeared after the launcher closed and cleared after restart.");
} finally {
  await stopLauncher(launcher.child).catch(() => {});
  await browser.close();
}
