import { bboxHits, type BBox } from "@/lib/affine";
import { projectExtent, type Axis } from "@/lib/axis";
import { centroidOf, coordinatesOf, mapGeom, type Geom } from "@/lib/geometry";

export type Ends = { left: number; right: number };
export const RETRY_STEPS_M = [0.15, 0.4, 1];

export function searchLimits(
  index: number, searches: Geom[], boundaries: Geom[], boxes: BBox[], axis: Axis,
  clipped: ReadonlyMap<number, unknown>, pixel: number,
): Ends {
  const origin = centroidOf(searches[index]);
  const extent = (geometry: Geom) => projectExtent(coordinatesOf(geometry), origin, axis);
  const span = extent(searches[index]);
  const cap = Math.min(RETRY_STEPS_M[RETRY_STEPS_M.length - 1], span.length / 4);
  let left = cap;
  let right = cap;
  const [x0, y0, x1, y1] = boxes[index];
  const pad = cap * 2 + pixel;
  const nearby: BBox = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
  for (let j = 0; j < searches.length; j++) {
    if (j === index || !bboxHits(nearby, boxes[j])) continue;
    // Project both the original boundary and the initial search onto this plot's
    // axes. A manually shortened search may not contain the entire boundary.
    const other = extent(searches[j]);
    const plot = extent(boundaries[j]);
    const min = Math.min(other.minX, plot.minX);
    const max = Math.max(other.maxX, plot.maxX);
    const across = Math.max(Math.min(other.minY, plot.minY) - span.maxY, span.minY - Math.max(other.maxY, plot.maxY));
    if (clipped.has(j)) {
      // Both searches could grow. Each takes at most half a lower bound on
      // their separation, even for oblique rows and reversed input order.
      const gap = Math.max(across, min - span.maxX, span.minX - max);
      const share = (gap - pixel) / 2;
      if (max >= span.minX) right = Math.min(right, share);
      if (min <= span.maxX) left = Math.min(left, share);
    }
    if (across > pixel) continue;
    if (max >= span.maxX) right = Math.min(right, min - span.maxX - pixel);
    if (min <= span.minX) left = Math.min(left, span.minX - max - pixel);
  }
  // Round down so the reported millimetres never overstate the safe distance.
  const safe = (m: number) => m > pixel ? Math.floor(m * 1000) / 1000 : 0;
  return { left: safe(left), right: safe(right) };
}

/** Move only the requested ends along the long axis. The cross-axis stays fixed. */
export function extendSearch(search: Geom, axis: Axis, extra: Ends) {
  const origin = centroidOf(search);
  const span = projectExtent(coordinatesOf(search), origin, axis);
  const [dx, dy] = axis.u;
  return mapGeom(search, ([x, y]) => {
    const along = (x - origin[0]) * dx + (y - origin[1]) * dy;
    const shift = (along - span.minX) / span.length * (extra.left + extra.right) - extra.left;
    return [x + shift * dx, y + shift * dy];
  });
}
