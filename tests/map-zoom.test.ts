import { file } from "./athalassa";
import { expect, it } from "vitest";
import proj4 from "proj4";
import { rasterBounds } from "@/lib/affine";
import { RASTER_OVERSCALE, rasterMaxZoom, rasterPastNative, rasterPixelScale, zoomForRasterScale } from "@/lib/map-zoom";
import { openRaster } from "@/lib/raster";

function mercator(lngLat: [number, number], zoom: number) {
  const scale = 512 * 2 ** zoom;
  const sin = Math.sin(lngLat[1] * Math.PI / 180);
  return {
    x: (lngLat[0] + 180) / 360 * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
}

it("lets the Cyprus mosaic zoom to 16 screen pixels per source pixel", async () => {
  const source = await openRaster(file("public/sample/mosaic.tif"));
  expect(source.crs.proj4).toBeTruthy();
  const project = proj4(source.crs.proj4 as string, "WGS84");
  const box = rasterBounds(source.transform, source.width, source.height);
  const corners = [
    project.forward([box[0], box[3]]),
    project.forward([box[2], box[3]]),
    project.forward([box[2], box[1]]),
    project.forward([box[0], box[1]]),
  ] as [[number, number], [number, number], [number, number], [number, number]];
  const zoom = 18;
  const scale = rasterPixelScale((lngLat) => mercator(lngLat, zoom), corners, source.width, source.height);
  const native = zoomForRasterScale(zoom, scale, 1);
  const max = rasterMaxZoom(zoom, scale);
  expect(source.width).toBe(1616);
  expect(source.height).toBe(2957);
  expect(native).toBeGreaterThan(21);
  expect(native).toBeLessThan(22);
  expect(max).toBeCloseTo(native + Math.log2(RASTER_OVERSCALE), 8);
  expect(max).toBeGreaterThan(25);
  expect(rasterPastNative(1)).toBe(false);
  expect(rasterPastNative(1.01)).toBe(true);
});
