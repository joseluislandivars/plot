import { minSingularValue, pixelArea, pixelFromMap } from "@/lib/affine";
import { axisOf, projectExtent } from "@/lib/axis";
import { canopeoMask } from "@/lib/canopeo";
import { mosaicCrsError, sameCrs } from "@/lib/crs";
import { centroidOf, coordinatesOf, rasterMask, type Geom } from "@/lib/geometry";
import { PEANUT_PARAMS, type MeasureParams } from "@/lib/measure";
import { loadBoundary } from "@/lib/plots";
import { openRaster, readChmOnGrid, readRgbWindow, type OpenedRaster } from "@/lib/raster";
import { projectToChm, reproject, requiredProj, type PairInput } from "@/lib/run";

export type SuggestInput = { boundary: File; pairs: PairInput[] };
export type Suggestion = { params: MeasureParams; heightEstimated: boolean };

function percentile(values: number[], fraction: number) {
  values.sort((a, b) => a - b);
  const rank = (values.length - 1) * fraction;
  const lo = Math.floor(rank);
  return values[lo] + (values[Math.ceil(rank)] - values[lo]) * (rank - lo);
}

// Starting values only. One shared cutoff keeps all image pairs comparable.
export function suggestSettings(plots: Geom[], heights: number[], step: number, area: number): Suggestion {
  const widths: number[] = [];
  let longest = 0;
  for (const plot of plots) {
    const span = projectExtent(coordinatesOf(plot), centroidOf(plot), axisOf(plot));
    widths.push(span.width);
    longest = Math.max(longest, span.length);
  }
  const width = percentile(widths, 0.5);
  if (!(width > 0 && longest > 0 && step > 0 && area > 0)) throw new Error("Invalid plot dimensions");
  const round = (value: number) => Number(value.toFixed(3));
  const bufferM = round(Math.min(0.5, width * 0.2));
  const valid = heights.filter(h => Number.isFinite(h) && h > 0);
  const heightEstimated = valid.length >= 32;
  return {
    heightEstimated,
    params: {
      minHeightM: heightEstimated ? Math.max(0.001, round(percentile(valid, 0.9) * 0.2)) : PEANUT_PARAMS.minHeightM,
      bufferM,
      searchLengthM: Math.ceil((longest + 2 * bufferM - 1e-9) * 100) / 100,
      seedInsetM: round(Math.min(0.1, width * 0.05)),
      bridgeRadiusM: Math.min(0.03, Math.floor(10 * step * 1000) / 1000),
      minComponentM2: Math.max(0.01, round(area * 4)),
    },
  };
}

async function sampleHeights(plots: Geom[], rgb: OpenedRaster, chm: OpenedRaster) {
  const project = projectToChm(rgb, chm);
  const values: number[] = [];
  // Bound I/O even on very large trials. Read small windows, never entire rasters.
  const count = Math.min(12, plots.length);
  for (let i = 0; i < count; i++) {
    const plot = plots[Math.floor((i + 0.5) * plots.length / count)];
    const [x, y] = pixelFromMap(rgb.transform, ...centroidOf(plot));
    const col = Math.max(0, Math.floor(x) - 48);
    const row = Math.max(0, Math.floor(y) - 48);
    const width = Math.min(rgb.width, Math.floor(x) + 48) - col;
    const height = Math.min(rgb.height, Math.floor(y) + 48) - row;
    if (width <= 0 || height <= 0) continue;
    const color = await readRgbWindow(rgb, { col, row, width, height });
    const green = canopeoMask(color.rgb, color.valid);
    const inside = rasterMask(plot, width, height, color.transform);
    const grid = await readChmOnGrid(chm, color.transform, width, height, project);
    for (let j = 0; j < grid.length; j++) {
      if (inside[j] && green[j] && grid[j] > 0 && Number.isFinite(grid[j])) values.push(grid[j]);
    }
  }
  return values;
}

export async function suggestFromFiles({ boundary, pairs }: SuggestInput): Promise<Suggestion> {
  const { features, crs } = await loadBoundary(boundary.name, await boundary.arrayBuffer());
  let shapes: Geom[] = [];
  let step = Infinity;
  let area = 0;
  const heights: number[] = [];
  for (const pair of pairs) {
    const rgb = await openRaster(pair.rgb);
    if (mosaicCrsError(rgb.crs) || rgb.samples < 3) throw new Error("Invalid mosaic");
    const plots = features.map(({ geometry }) => sameCrs(crs, rgb.crs)
      ? geometry : reproject(geometry, requiredProj(crs), requiredProj(rgb.crs)));
    if (!shapes.length) shapes = plots;
    step = Math.min(step, minSingularValue(rgb.transform));
    area = Math.max(area, pixelArea(rgb.transform));
    const samples = await sampleHeights(plots, rgb, await openRaster(pair.chm));
    for (const value of samples) heights.push(value);
  }
  return suggestSettings(shapes, heights, step, area);
}
