import { readFileSync } from "node:fs";
import { fromArrayBuffer } from "geotiff";
import { expect, it, vi } from "vitest";
import { lzwReader, readPreview } from "@/lib/preview";

it.each(["lzw", "jpeg"])("progressively samples a tiled %s mosaic without changing bands", async codec => {
  const bytes = readFileSync(codec === "lzw" ? "public/sample/mosaic.tif" : "tests/fixtures/preview-jpeg.tif");
  const tiff = await fromArrayBuffer(Uint8Array.from(bytes).buffer);
  expect(await tiff.getImageCount()).toBe(1);
  const image = await tiff.getImage();
  const win = { col: 0, row: 0, width: image.getWidth(), height: image.getHeight() };
  const fetch = vi.spyOn(image.source, "fetch");
  const progress: number[] = [];
  const size = 1536;
  const planes = await readPreview(image, win, [2, 1, 0], size, size, (partial, pct) => {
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
    const reference = await image.readRasters({ window: [col, row, col + 1, row + 1], samples: [2, 1, 0] });
    expect(planes.map(p => p[y * size + x])).toEqual(planes.map((_, b) => reference[b][0]));
  }
});

it("rejects truncated LZW instead of recycling pixels from the preceding tile", () => {
  const decode = lzwReader(1);
  expect(decode(Uint8Array.of(0x80, 0x10, 0x40))[0]).toBe(65);
  expect(() => decode(Uint8Array.of(0x80))).toThrow(/incomplete/i);
});

it("samples a cropped window of the masked trial across Predictor-2 tiles", async () => {
  const bytes = readFileSync("tests/fixtures/trial.tif");
  const tiff = await fromArrayBuffer(Uint8Array.from(bytes).buffer);
  const image = await tiff.getImage();
  const win = { col: 43, row: 57, width: 731, height: 1301 };
  const [red, alpha] = await readPreview(image, win, [0, 3], 101, 73);
  const reference = await image.readRasters({
    window: [win.col, win.row, win.col + win.width, win.row + win.height],
    samples: [0, 3], width: 101, height: 73, resampleMethod: "nearest",
  });
  expect(alpha).toContain(0);
  expect(alpha).toContain(255);
  expect(red.every((v, i) => v === reference[0][i] && alpha[i] === reference[1][i])).toBe(true);
});
