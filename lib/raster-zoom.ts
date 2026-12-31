import type { Map } from "maplibre-gl";

/** One source pixel may fill this many screen pixels, matching the other Field Tools. */
export const MAX_RASTER_SCALE = 16;

export function rasterPixelScale(map: Map, corners: [[number, number], [number, number], [number, number], [number, number]], sourceWidth: number) {
  const nw = map.project(corners[0]);
  const ne = map.project(corners[1]);
  const screenWidth = Math.hypot(ne.x - nw.x, ne.y - nw.y);
  if (!(screenWidth > 0) || !(sourceWidth > 0)) return 0;
  return screenWidth / sourceWidth;
}

export function zoomForPixelScale(currentZoom: number, currentScale: number, targetScale: number) {
  if (!(currentScale > 0) || !(targetScale > 0)) return currentZoom;
  return currentZoom + Math.log2(targetScale / currentScale);
}

export function rasterResampling(scale: number): "nearest" | "linear" {
  return scale > 1 ? "nearest" : "linear";
}

export function applyRasterZoom(map: Map, image: { coordinates: [[number, number], [number, number], [number, number], [number, number]]; rasterWidth?: number } | null) {
  if (!image?.rasterWidth) {
    map.setMaxZoom(22);
    return;
  }
  const scale = rasterPixelScale(map, image.coordinates, image.rasterWidth);
  if (scale > 0) map.setMaxZoom(zoomForPixelScale(map.getZoom(), scale, MAX_RASTER_SCALE));
  const resampling = rasterResampling(scale);
  for (const id of ["ortho", "mosaic-detail"]) {
    if (map.getLayer(id)) map.setPaintProperty(id, "raster-resampling", resampling);
  }
  map.getContainer().dataset.pixelScale = scale.toFixed(3);
}
