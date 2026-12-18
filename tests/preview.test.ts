import { expect, it, vi } from "vitest";
import { openRaster, previewRgb } from "@/lib/raster";

const { fromBlob } = vi.hoisted(() => ({ fromBlob: vi.fn() }));
vi.mock("geotiff", () => ({ fromBlob }));

function layer(size: number, bands: number, geo = false) {
  return {
    getWidth: () => size,
    getHeight: () => size,
    getSamplesPerPixel: () => bands,
    getGeoKeys: () => ({ ProjectedCSTypeGeoKey: 32614 }),
    getOrigin: () => {
      if (!geo) throw new Error("Overview inherits georeferencing");
      return [0, size];
    },
    getResolution: () => [1, -1],
    readRasters: vi.fn(({ width, height }: { width: number; height: number; window: number[] }) =>
      [30, 80, 10].map(value => new Uint8Array(width * height).fill(value))),
  };
}

it("uses reduced imagery for display and skips a single-band internal mask", async () => {
  const images = [layer(10000, 3, true), layer(500, 1), layer(500, 3)];
  fromBlob.mockResolvedValue({ getImageCount: () => images.length, getImage: (i: number) => images[i] });
  const source = await openRaster(new Blob());
  const preview = await previewRgb(source, [0, 0, 10000, 10000], 500);
  expect(preview?.corners).toEqual([[0, 10000], [10000, 10000], [10000, 0], [0, 0]]);
  expect(source.full.image).toBe(images[0]);
  expect(images[0].readRasters).not.toHaveBeenCalled();
  expect(images[1].readRasters).not.toHaveBeenCalled();
  expect(images[2].readRasters).toHaveBeenCalledOnce();
});

it("uses a covering overview even when its band count differs", async () => {
  const images = [layer(10000, 4, true), layer(500, 3)];
  fromBlob.mockResolvedValue({ getImageCount: () => images.length, getImage: (i: number) => images[i] });
  const source = await openRaster(new Blob());
  await previewRgb(source, [0, 0, 10000, 10000], 500);
  expect(source.full.image).toBe(images[0]);
  expect(images[0].readRasters).not.toHaveBeenCalled();
  expect(images[1].readRasters).toHaveBeenCalledOnce();
});

it("reads a large unpyramided mosaic in strips and covers the last row", async () => {
  const image = layer(10000, 3, true);
  fromBlob.mockResolvedValue({ getImageCount: () => 1, getImage: () => image });
  const preview = await previewRgb(await openRaster(new Blob()), [0, 0, 10000, 10000], 500);
  const calls = image.readRasters.mock.calls;
  expect(calls.length).toBeGreaterThan(1);
  for (const [{ window: [x, y, endX, endY] }] of calls) expect((endX - x) * (endY - y)).toBeLessThanOrEqual(8_000_000);
  expect(preview?.rgba.slice(-4)).toEqual(Uint8Array.of(30, 80, 10, 255));
});
