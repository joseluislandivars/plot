import { readFileSync } from "node:fs";
import { fromArrayBuffer } from "geotiff";
import { vi } from "vitest";

// Node lacks the browser FileReader. Keep all TIFF decoding in GeoTIFF.js.
vi.mock("geotiff", async importOriginal => ({
  ...await importOriginal<typeof import("geotiff")>(),
  fromBlob: async (file: Blob) => fromArrayBuffer(await file.arrayBuffer()),
}));
export const file = (path: string) => new File([Uint8Array.from(readFileSync(path))], path.split("/").pop()!);
