type Point = { x: number; y: number };
type Corner = [number, number];

// One source pixel may fill this many screen pixels, matching a close QGIS view.
export const RASTER_OVERSCALE = 16;
export const DEFAULT_MAX_ZOOM = 22;

export function rasterPixelScale(
  project: (lngLat: Corner) => Point,
  coordinates: [Corner, Corner, Corner, Corner],
  width: number,
  height: number,
) {
  if (!(width > 0) || !(height > 0)) return 0;
  const [nw, ne, , sw] = coordinates;
  const origin = project(nw);
  const east = project(ne);
  const south = project(sw);
  const across = Math.hypot(east.x - origin.x, east.y - origin.y) / width;
  const down = Math.hypot(south.x - origin.x, south.y - origin.y) / height;
  return Math.max(across, down);
}

export function zoomForRasterScale(currentZoom: number, screenPixelsPerSourcePixel: number, targetScale: number) {
  if (!(screenPixelsPerSourcePixel > 0) || !(targetScale > 0)) return currentZoom;
  return currentZoom + Math.log2(targetScale / screenPixelsPerSourcePixel);
}

export function rasterMaxZoom(currentZoom: number, screenPixelsPerSourcePixel: number) {
  return zoomForRasterScale(currentZoom, screenPixelsPerSourcePixel, RASTER_OVERSCALE);
}

export function rasterPastNative(screenPixelsPerSourcePixel: number) {
  return screenPixelsPerSourcePixel > 1;
}
