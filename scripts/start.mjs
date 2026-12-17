import { localPort } from "./port.mjs";

const port = await localPort();
process.argv.splice(2, 0, "start", "-H", "127.0.0.1", "-p", String(port));
await import("next/dist/bin/next");
