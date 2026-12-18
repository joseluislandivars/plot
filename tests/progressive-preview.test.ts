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
