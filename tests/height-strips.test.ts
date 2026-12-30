import { expect, it, vi } from "vitest";
import type { GeoTIFFImage } from "geotiff";
import { readHeightWindow } from "@/lib/raster";

it("shares decoded height strips across plots and clips the last strip", async () => {
  const readRasters = vi.fn(({window: [,top,,end]}) =>
    Float32Array.from({length: (end-top)*10}, (_, i) => top*10+i));
  const image = {
    getWidth: () => 10, getHeight: () => 18,
    getTileWidth: () => 10, getTileHeight: () => 8,
    getBitsPerSample: () => 32, getSampleFormat: () => 3, readRasters,
  } as unknown as GeoTIFFImage;
  expect(Array.from(await readHeightWindow(image, {col:2,row:7,width:2,height:2}))).toEqual([72,73,82,83]);
  expect(Array.from(await readHeightWindow(image, {col:8,row:15,width:2,height:3}))).toEqual([158,159,168,169,178,179]);
  expect(readRasters).toHaveBeenCalledTimes(3);
});
