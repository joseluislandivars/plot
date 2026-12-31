import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { connect } from "node:net";
import { afterEach, expect, it } from "vitest";

import { holdFolderLock } from "../scripts/local.mjs";

const socket = "/tmp/setup-" + createHash("sha256").update(process.cwd()).digest("hex").slice(0, 16) + ".sock";

function removeSocket() {
  try { unlinkSync(socket); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

function leaveStaleSocket() {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", `
      const { createServer } = require("node:net");
      const server = createServer();
      server.listen(${JSON.stringify(socket)}, () => process.stdout.write("listening"));
      setInterval(() => {}, 1000);
    `], { stdio: ["ignore", "pipe", "pipe"] });
    let listening = false;
    child.stdout?.on("data", () => { listening = true; });
    child.once("error", reject);
    const started = Date.now();
    const wait = () => {
      if (listening) {
        child.kill("SIGKILL");
        child.once("exit", () => resolve());
        return;
      }
      if (Date.now() - started > 5000) {
        child.kill("SIGKILL");
        reject(new Error("The lock helper did not create a socket."));
        return;
      }
      setTimeout(wait, 20);
    };
    wait();
  });
}

function socketAcceptsConnections() {
  return new Promise<boolean>((resolve) => {
    const client = connect(socket);
    client.once("connect", () => { client.destroy(); resolve(true); });
    client.once("error", () => { client.destroy(); resolve(false); });
  });
}

afterEach(() => {
  if (process.platform !== "win32") removeSocket();
});

it("reclaims a leftover folder lock after the previous process is killed", async () => {
  if (process.platform === "win32") return;
  removeSocket();
  await leaveStaleSocket();
  expect(existsSync(socket)).toBe(true);
  expect(await socketAcceptsConnections()).toBe(false);
  const lock = await holdFolderLock();
  expect(await socketAcceptsConnections()).toBe(true);
  await expect(holdFolderLock()).rejects.toThrow("This folder is already open. Check the other terminal window.");
  await new Promise<void>((resolve, reject) => lock.close((error) => error ? reject(error) : resolve()));
});
