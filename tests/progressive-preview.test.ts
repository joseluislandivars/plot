import { readFileSync } from "node:fs";
import { fromArrayBuffer, type GeoTIFFImage } from "geotiff";
import { expect, it, vi } from "vitest";
import { lzwReader, readPreview } from "@/lib/preview";

// Synthetic 2561 x 2563 RGBA, no overviews, 256px tiles with partial right
// and bottom edges. Red encodes tile column, green encodes tile row.
it.each(["lzw", "jpeg"])("progressively samples a tiled %s mosaic without changing bands", async codec => {
  const bytes = readFileSync(`tests/fixtures/preview-${codec}.tif`);
  const tiff = await fromArrayBuffer(Uint8Array.from(bytes).buffer);
  expect(await tiff.getImageCount()).toBe(1);
  const image = await tiff.getImage();
  const win = { col: 0, row: 0, width: image.getWidth(), height: image.getHeight() };
  const fetch = vi.spyOn(image.source, "fetch");
  const progress: number[] = [];
  const size = 1536;
  const planes = await readPreview(image, win, [2, 1, 0, 3], size, size, (partial, pct) => {
    progress.push(pct);
    expect(partial[0].some(Number.isNaN)).toBe(true);
    expect(partial[0].some(Number.isFinite)).toBe(true);
  });
  expect(progress.length).toBeGreaterThan(0);
  expect(progress.length).toBeLessThanOrEqual(3);
  expect(progress.every((v, i) => v >= (progress[i - 1] ?? 0) && v < 100)).toBe(true);
  expect(fetch.mock.calls.length).toBeLessThan(20);
  expect(planes[0].every(Number.isFinite)).toBe(true);
  for (const [x, y] of [[0, 0], [400, 800], [768, 768], [1535, 1535]]) {
    const col = Math.floor((x + 0.5) * win.width / size);
    const row = Math.floor((y + 0.5) * win.height / size);
    const reference = await image.readRasters({ window: [col, row, col + 1, row + 1], samples: [2, 1, 0, 3] });
    expect(planes.map(p => p[y * size + x])).toEqual(planes.map((_, b) => reference[b][0]));
  }
});

it("bounds cropped reads and keeps a continuous sampling grid across tiles", async () => {
  const win = { col: 43, row: 57, width: 5013, height: 2145 };
  const image = {
    getTileWidth: () => 256, getTileHeight: () => 256,
    readRasters: ({ window: [x, y, x1, y1] }: { window: number[] }) => {
      expect((x1 - x) * (y1 - y)).toBeLessThanOrEqual(4_000_000);
      return [Uint16Array.from({ length: (x1 - x) * (y1 - y) }, (_, i) =>
        x + i % (x1 - x) + y + Math.floor(i / (x1 - x)))];
    },
  } as unknown as GeoTIFFImage;
  const [plane] = await readPreview(image, win, [0], 101, 73);
  expect(plane.every((v, i) => v === 100 + Math.floor((i % 101 + 0.5) * win.width / 101)
    + Math.floor((Math.floor(i / 101) + 0.5) * win.height / 73))).toBe(true);
});

it("rejects truncated LZW instead of recycling pixels from the preceding tile", () => {
  const decode = lzwReader(1);
  expect(decode(Uint8Array.of(0x80, 0x10, 0x40))[0]).toBe(65);
  expect(() => decode(Uint8Array.of(0x80))).toThrow(/incomplete/i);
});

it("decodes Predictor-2 tiles through GeoTIFF.js and skips unused preview tiles", async () => {
  const width = 2048, height = 2048, tile = 256;
  const bytes = predictorTiff(width, height, tile);
  const image = await (await fromArrayBuffer(bytes)).getImage();
  const fetch = vi.spyOn(image.source, "fetch");
  const size = 4;
  const win = { col: 0, row: 0, width, height };
  const [plane] = await readPreview(image, win, [0], size, size);
  expect(fetch.mock.calls.length).toBeLessThan(16);
  for (const [x, y] of [[0, 0], [1, 2], [3, 3]]) {
    const col = Math.floor((x + 0.5) * width / size);
    const row = Math.floor((y + 0.5) * height / size);
    expect(plane[y * size + x]).toBe((col + row) & 255);
  }
});

function predictorTiff(width: number, height: number, tile: number) {
  const cols = Math.ceil(width / tile), rows = Math.ceil(height / tile);
  const tiles: Uint8Array[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const raw = new Uint8Array(tile * tile * 3);
      for (let y = 0; y < tile; y++) {
        for (let x = 0; x < tile; x++) {
          const col = Math.min(width - 1, c * tile + x);
          const row = Math.min(height - 1, r * tile + y);
          const value = (col + row) & 255;
          const i = (y * tile + x) * 3;
          raw[i] = value; raw[i + 1] = value; raw[i + 2] = value;
        }
        for (let x = tile - 1; x > 0; x--) {
          const i = (y * tile + x) * 3, p = (y * tile + x - 1) * 3;
          raw[i] = (raw[i] - raw[p]) & 255;
          raw[i + 1] = (raw[i + 1] - raw[p + 1]) & 255;
          raw[i + 2] = (raw[i + 2] - raw[p + 2]) & 255;
        }
      }
      tiles.push(raw);
    }
  }
  return packTiledRgb(width, height, tile, tiles, 2);
}

function packTiledRgb(width: number, height: number, tile: number, tiles: Uint8Array[], predictor: number) {
  const parts: number[] = [];
  const u16 = (n: number) => { parts.push(n & 255, n >> 8); };
  const u32 = (n: number) => { parts.push(n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24); };
  parts.push(0x49, 0x49); u16(42); u32(0);
  const offsets: number[] = [];
  for (const tileBytes of tiles) {
    offsets.push(parts.length);
    for (const value of tileBytes) parts.push(value);
    if (parts.length % 2) parts.push(0);
  }
  const ifd = parts.length;
  const tags: [number, number, number, number | number[]][] = [
    [256, 4, 1, width], [257, 4, 1, height], [258, 3, 3, [8, 8, 8]], [259, 3, 1, 1],
    [262, 3, 1, 2], [277, 3, 1, 3], [284, 3, 1, 1], [317, 3, 1, predictor],
    [322, 4, 1, tile], [323, 4, 1, tile], [324, 4, tiles.length, offsets],
    [325, 4, tiles.length, tiles.map(t => t.length)], [339, 3, 3, [1, 1, 1]],
  ];
  const extras: number[] = [];
  const extraStart = ifd + 2 + tags.length * 12 + 4;
  const writeExtra = (values: number[], size: 2 | 4) => {
    const at = extraStart + extras.length;
    for (const value of values) {
      if (size === 2) extras.push(value & 255, value >> 8);
      else extras.push(value & 255, (value >> 8) & 255, (value >> 16) & 255, value >>> 24);
    }
    if (extras.length % 2) extras.push(0);
    return at;
  };
  u16(tags.length);
  for (const [tag, type, count, value] of tags) {
    u16(tag); u16(type); u32(count);
    if (Array.isArray(value)) u32(writeExtra(value, type === 3 ? 2 : 4));
    else if (type === 3) { u16(value); u16(0); }
    else u32(value);
  }
  u32(0);
  parts.push(...extras);
  const out = Uint8Array.from(parts);
  out[4] = ifd & 255; out[5] = (ifd >> 8) & 255; out[6] = (ifd >> 16) & 255; out[7] = ifd >>> 24;
  return out.buffer;
}
