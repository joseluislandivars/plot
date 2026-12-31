import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, globSync, unlinkSync } from "node:fs";
import { createServer, connect } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { localPort } from "./port.mjs";
const windows = process.platform === "win32";
const check = process.argv.includes("--check");
const next = "node_modules/next/dist/bin/next";
process.env.NEXT_TELEMETRY_DISABLED = "1";

function npm(...args) {
  // All arguments are fixed by the launcher. Invoke npm.cmd through cmd.exe so
  // Node 24 does not pass an args array with shell: true (DEP0190).
  if (windows) {
    execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npm.cmd", ...args], { stdio: "inherit" });
    return;
  }
  execFileSync("npm", args, { stdio: "inherit" });
}

function fingerprint(patterns) {
  const hash = createHash("sha256").update(process.version + process.platform + process.arch);
  for (const file of globSync(patterns, { withFileTypes: false }).sort()) {
    hash.update(file).update(readFileSync(file));
  }
  return hash.digest("hex");
}

function folderBusy() {
  return new Error("This folder is already open. Check the other terminal window.");
}

function folderSocket() {
  const key = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 16);
  return windows ? "\\\\.\\pipe\\setup-" + key : "/tmp/setup-" + key + ".sock";
}

function listenLock(lock, socket) {
  return new Promise((resolve, reject) => {
    const fail = (error) => {
      lock.off("listening", ok);
      reject(error);
    };
    const ok = () => {
      lock.off("error", fail);
      resolve();
    };
    lock.once("error", fail);
    lock.once("listening", ok);
    lock.listen(socket);
  });
}

function probeSocket(socket) {
  return new Promise((resolve) => {
    const client = connect(socket);
    const done = (result) => {
      client.removeAllListeners();
      client.destroy();
      resolve(result);
    };
    client.once("connect", () => done({ busy: true }));
    client.once("error", (error) => done({ busy: false, error }));
  });
}

function removeStaleSocket(socket) {
  try { unlinkSync(socket); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

export async function holdFolderLock() {
  // Keep concurrent double-clicks from running two installs in the same folder.
  const socket = folderSocket();
  let lock = createServer();
  try {
    await listenLock(lock, socket);
  } catch (error) {
    if (windows || error.code !== "EADDRINUSE") throw folderBusy();
    const probe = await probeSocket(socket);
    if (probe.busy) throw folderBusy();
    if (probe.error?.code !== "ECONNREFUSED" && probe.error?.code !== "ENOENT") throw folderBusy();
    removeStaleSocket(socket);
    lock = createServer();
    try {
      await listenLock(lock, socket);
    } catch {
      throw folderBusy();
    }
  }
  lock.unref();
  return lock;
}

async function start() {
  const lock = await holdFolderLock();
  // Install handlers before setup so a normal stop during npm or the build
  // also releases the folder lock. The shell execs this process on macOS.
  let server;
  let stopping = false;
  const closeLock = () => {
    try { lock.close(); } catch { /* already closed */ }
  };
  const haltServer = () => {
    if (!server || server.exitCode !== null || server.signalCode) return;
    try { server.kill("SIGTERM"); } catch { /* already gone */ }
  };
  const waitForServer = () => new Promise((resolve) => {
    if (!server || server.exitCode !== null || server.signalCode) {
      resolve();
      return;
    }
    const done = () => resolve();
    server.once("exit", done);
    setTimeout(() => {
      if (server && server.exitCode === null && !server.signalCode) {
        try { server.kill("SIGKILL"); } catch { /* already gone */ }
      }
      resolve();
    }, 4000);
  });
  const stop = () => {
    stopping = true;
    haltServer();
    closeLock();
  };
  const stopAndExit = () => {
    stop();
    void waitForServer().then(() => process.exit(0));
  };
  process.once("exit", () => {
    haltServer();
    closeLock();
  });
  // Closing the terminal sends SIGHUP. Ctrl+C is SIGINT. Both must stop Next
  // so an open page can see /api/local-health fail.
  process.once("SIGTERM", stopAndExit);
  process.once("SIGINT", stopAndExit);
  process.once("SIGHUP", stopAndExit);
  const stamp = "node_modules/.installed-local";
  const dependencies = fingerprint(["package*.json", "scripts/copy-*.mjs"]);
  if (!existsSync(next) || !existsSync(stamp) || readFileSync(stamp, "utf8") !== dependencies) {
    console.log("Installing packages. The first launch may take a few minutes.");
    npm("ci", "--no-audit", "--no-fund", "--include=dev");
    writeFileSync(stamp, dependencies);
  }
  const build = ".next/.built-local";
  const source = fingerprint(["package*.json", "*.config.*", "tsconfig.json", "{app,lib,components,hooks,types,scripts,data,workers}/**/*.*"]);
  if (!existsSync(".next/BUILD_ID") || !existsSync(build) || readFileSync(build, "utf8") !== source) {
    npm("run", "build");
    writeFileSync(build, source);
  }
  const port = await localPort();
  const url = "http://127.0.0.1:" + port;
  if (stopping) return;
  server = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", String(port)], { stdio: "inherit" });
  server.once("exit", closeLock);
  for (let i = 0; i < 120 && server.exitCode === null && !server.signalCode; i++) {
    await delay(500);
    const response = await fetch(url, { signal: AbortSignal.timeout(4000) }).catch(() => null);
    if (!response?.ok) continue;
    const html = await response.text();
    if (!html.toLowerCase().includes("plot")) break;
    console.log("Ready at " + url + " — keep this window open. Press Ctrl+C to stop.");
    if (check) stop();
    else if (!process.argv.includes("--no-open")) {
      const opener = windows ? "rundll32.exe" : process.platform === "darwin" ? "open" : "xdg-open";
      spawn(opener, windows ? ["url.dll,FileProtocolHandler", url] : [url], { stdio: "ignore" })
        .on("error", () => console.log("Open " + url + " in your browser."));
    }
    return;
  }
  if (stopping) return;
  stop();
  throw new Error("The local server did not start. Check the messages above.");
}

const entry = process.argv[1] ? resolve(process.argv[1]) : "";
if (entry === fileURLToPath(import.meta.url)) {
  start().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
