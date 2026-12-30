import { bboxHits, mapFromPixel, pixelArea, rasterBounds, windowForBounds, type Affine, type BBox, type PixelWindow } from "@/lib/affine";
import { axisOf, axisPoint, extentRect, projectExtent, setSearchLength, type Axis } from "@/lib/axis";
import { bridgeStructure } from "@/lib/bridge";
import { canopeoMask, type RgbPlanes } from "@/lib/canopeo";
import { PlotError } from "@/lib/errors";
import { geodesicMetres } from "@/lib/geodesic";
import {
  areaOf,
  bboxOf,
  bufferGeom,
  centroidOf,
  coordinatesOf,
  emptyGeom,
  intersectionArea,
  intersectionGeom,
  isEmptyGeom,
  ownedRegion,
  rasterMask,
  unionGeoms,
  type Geom,
  type Position,
} from "@/lib/geometry";
import { extendSearch, RETRY_STEPS_M, searchLimits } from "@/lib/search";
import { selectCanopy } from "@/lib/select";

export const MIN_SEED_AREA_M2 = 0.01;
export const LOW_VALID_FRACTION = 0.5;
export const MAX_PLOTS = 65534;

export const FLAG_NO_CANOPY = "no_canopy";
export const FLAG_CLIPPING = "possible_canopy_clipping";
export const FLAG_LOW_VALID = "low_valid_fraction";
export const FLAG_OUTSIDE = "outside_mosaic";

export type MeasureParams = {
  minHeightM: number;
  bufferM: number;
  searchLengthM: number;
  seedInsetM: number;
  bridgeRadiusM: number;
  minComponentM2: number;
};

export const PEANUT_PARAMS: MeasureParams = {
  minHeightM: 0.05,
  bufferM: 1,
  searchLengthM: 7,
  seedInsetM: 0.1,
  bridgeRadiusM: 0.03,
  minComponentM2: 0.01,
};

export const RICE_PARAMS: MeasureParams = {
  ...PEANUT_PARAMS,
  minHeightM: 0.3,
  bufferM: 0.5,
};

export type Scalar = string | number | boolean | null;

export type PlotInput = {
  id: string;
  row: number | null;
  col: number | null;
  properties: Record<string, Scalar>;
  geometry: Geom;
};

export type MeasuredPlot = {
  searchLengthM: number;
  id: string;
  row: number | null;
  col: number | null;
  properties: Record<string, Scalar>;
  areaM2: number | null;
  coverPct: number | null;
  lengthM: number | null;
  widthM: number | null;
  flags: string[];
  plot: Geom;
  extent: Geom | null;
  lengthLine: [Position, Position] | null;
};

export type WindowData = {
  width: number;
  height: number;
  transform: Affine;
  rgb: RgbPlanes;
  valid: Uint8Array;
  chm: Float64Array;
};

export type RasterView = {
  width: number;
  height: number;
  transform: Affine;
  read(win: PixelWindow): Promise<WindowData>;
};

export function assertParams(params: MeasureParams) {
  if (!Number.isFinite(params.minHeightM) || params.minHeightM <= 0) {
    throw new PlotError("Minimum height must be a positive number.");
  }
  if (!Number.isFinite(params.bufferM) || params.bufferM < 0) {
    throw new PlotError("Buffer must be zero or greater.");
  }
  if (!Number.isFinite(params.searchLengthM) || params.searchLengthM <= 0) {
    throw new PlotError("Search length must be a positive number.");
  }
  if (!Number.isFinite(params.seedInsetM) || params.seedInsetM < 0) {
    throw new PlotError("Seed inset must be zero or greater.");
  }
  if (!Number.isFinite(params.bridgeRadiusM) || params.bridgeRadiusM < 0) {
    throw new PlotError("Bridge radius must be zero or greater.");
  }
  if (!Number.isFinite(params.minComponentM2) || params.minComponentM2 <= 0) {
    throw new PlotError("Minimum component area must be a positive number.");
  }
}

export async function measurePlots(
  plots: PlotInput[],
  view: RasterView,
  params: MeasureParams,
  toLonLat: (x: number, y: number) => [number, number],
  onPlot?: (done: number, total: number, retry: boolean) => void,
  autoExtend = true,
): Promise<MeasuredPlot[]> {
  return measureSerially(await prepareMeasurement(plots, view, params, toLonLat, onPlot, autoExtend), onPlot);
}

export type Touched = { left: boolean; right: boolean };

export type PreparedMeasurement = {
  plots: PlotInput[];
  results: MeasuredPlot[];
  clipped: Map<number, Touched>;
  /** Largest first-pass plot window in pixels, for bounding helper memory. */
  windowPixels: number;
  measureFirst(index: number): Promise<void>;
  retryPlot(index: number): Promise<void>;
};

/**
 * Shared by the serial and parallel paths. Setup, per-plot measurement and the
 * clipped-search retries are the original calculation. Each plot's result only
 * depends on the inputs and, for retries, on which plots were clipped in the
 * first pass, so plots can be measured in any order and stored by index.
 */
export async function prepareMeasurement(
  plots: PlotInput[],
  view: RasterView,
  params: MeasureParams,
  toLonLat: (x: number, y: number) => [number, number],
  onPlot?: (done: number, total: number, retry: boolean) => void,
  autoExtend = true,
): Promise<PreparedMeasurement> {
  assertParams(params);
  if (plots.length > MAX_PLOTS) throw new PlotError("At most 65534 plots can be measured in one file.");
  const area = pixelArea(view.transform);
  if (!(area > 0)) throw new PlotError("The mosaic pixel size is invalid.");
  const bridge = bridgeStructure(view.transform, params.bridgeRadiusM);
  assertNoInteriorOverlap(plots);

  const axes: Axis[] = [];
  const searches: Geom[] = [];
  for (const plot of plots) {
    const axis = axisOf(plot.geometry);
    axes.push(axis);
    const region = params.bufferM > 0 ? bufferGeom(plot.geometry, params.bufferM) : plot.geometry;
    searches.push(setSearchLength(region, axis.u, params.searchLengthM));
  }
  const seeds = plots.map((plot) => {
    if (params.seedInsetM === 0) return plot.geometry;
    const core = bufferGeom(plot.geometry, -params.seedInsetM);
    return isEmptyGeom(core) ? plot.geometry : core;
  });
  const boundaries = plots.map(plot => plot.geometry);
  const searchBoxes = searches.map(bboxOf);
  const boxes = searchBoxes.map(([west, south, east, north], i): BBox => {
    const box = bboxOf(boundaries[i]);
    return [Math.min(west, box[0]), Math.min(south, box[1]), Math.max(east, box[2]), Math.max(north, box[3])];
  });
  function owned(search: Geom, index: number) {
    const box = bboxOf(search);
    const others: Geom[] = [];
    for (let j = 0; j < boxes.length; j++) {
      if (j !== index && bboxHits(box, boxes[j])) others.push(searches[j], boundaries[j]);
    }
    const overlap = others.length ? intersectionGeom(search, unionGeoms(others)) : emptyGeom();
    return ownedRegion(boundaries[index], search, overlap);
  }

  const rasterBox = rasterBounds(view.transform, view.width, view.height);
  if (!searchBoxes.some((box) => bboxHits(box, rasterBox))) {
    throw new PlotError("No plot search region overlaps the RGB mosaic.");
  }

  async function read(index: number, search: Geom, win: PixelWindow, retry = false) {
    const data = await view.read(win);
    return measureWindow(data, {
      retry, plot: boundaries[index], owned: owned(search, index), seed: seeds[index],
      search, axis: axes[index], params, pixelAreaM2: area, bridge, toLonLat,
    });
  }
  const results: MeasuredPlot[] = new Array<MeasuredPlot>(plots.length);
  const clipped = new Map<number, Touched>();
  let windowPixels = 0;
  for (let index = 0; index < plots.length; index++) {
    if (!bboxHits(searchBoxes[index], rasterBox)) continue;
    const win = windowForBounds(view.transform, searchBoxes[index], view.width, view.height);
    if (win) windowPixels = Math.max(windowPixels, win.width * win.height);
  }

  async function measureFirst(index: number) {
    const plot = plots[index];
    const base = {
      id: plot.id,
      searchLengthM: params.searchLengthM,
      row: plot.row,
      col: plot.col,
      properties: plot.properties,
      plot: plot.geometry,
      extent: null,
      lengthLine: null,
    };
    const win = bboxHits(searchBoxes[index], rasterBox) ? windowForBounds(view.transform, searchBoxes[index], view.width, view.height) : null;
    if (!win) {
      results[index] = { ...base, areaM2: null, coverPct: null, lengthM: null, widthM: null, flags: [FLAG_OUTSIDE] };

      return;
    }
    const { touched, ...measured } = await read(index, searches[index], win);
    if (autoExtend && (touched.left || touched.right)) {
      clipped.set(index, touched);
    }
    results[index] = { ...base, ...measured };

  }

  const pixel = Math.max(Math.hypot(view.transform.a, view.transform.d), Math.hypot(view.transform.b, view.transform.e));
  async function retryPlot(index: number) {
    const initial = clipped.get(index);
    if (!initial) return;
    const limits = searchLimits(index, searches, boundaries, boxes, axes[index], clipped, pixel);
    let touched = initial;
    let previous = windowForBounds(view.transform, searchBoxes[index], view.width, view.height);
    let extra = { left: 0, right: 0 };
    for (const step of RETRY_STEPS_M) {
      const next = {
        left: touched.left ? Math.min(step, limits.left) : extra.left,
        right: touched.right ? Math.min(step, limits.right) : extra.right,
      };
      if (next.left === extra.left && next.right === extra.right) break;
      const search = extendSearch(searches[index], axes[index], next);
      const win = windowForBounds(view.transform, bboxOf(search), view.width, view.height);
      if (!win) break;
      if (previous && win.col === previous.col && win.row === previous.row &&
        win.width === previous.width && win.height === previous.height) continue;
      previous = win;
      let trial;
      try {
        trial = await read(index, search, win, true);
      } catch (error) {
        // An optional larger read must never discard a successful measurement.
        if (error instanceof PlotError) break;
        throw error;
      }
      const { touched: stillClipped, ...measured } = trial;
      if (measured.areaM2 < (results[index].areaM2 ?? 0) || measured.flags.includes(FLAG_LOW_VALID)) break;
      extra = next;
      touched = { left: touched.left && stillClipped.left, right: touched.right && stillClipped.right };
      const searchLengthM = params.searchLengthM + extra.left + extra.right;
      results[index] = { ...results[index], ...measured, searchLengthM };
      if (!touched.left && !touched.right) break;
    }

  }

  return { plots, results, clipped, windowPixels, measureFirst, retryPlot };
}

/** Original serial order: every plot in input order, then clipped retries in plot order. */
export async function measureSerially(
  prepared: PreparedMeasurement,
  onPlot?: (done: number, total: number, retry: boolean) => void,
) {
  const total = prepared.plots.length;
  for (let index = 0; index < total; index++) {
    await prepared.measureFirst(index);
    onPlot?.(index + 1, total, false);
  }
  const order = [...prepared.clipped.keys()].sort((a, b) => a - b);
  let done = 0;
  for (const index of order) {
    await prepared.retryPlot(index);
    onPlot?.(++done, order.length, true);
  }
  return prepared.results;
}

function measureWindow(
  data: WindowData,
  input: {
    retry: boolean;
    plot: Geom;
    owned: Geom;
    seed: Geom;
    search: Geom;
    axis: Axis;
    params: MeasureParams;
    pixelAreaM2: number;
    bridge: ReturnType<typeof bridgeStructure>;
    toLonLat: (x: number, y: number) => [number, number];
  },
) {
  const { width, height, transform } = data;
  const count = width * height;
  const color = canopeoMask(data.rgb, data.valid);
  const valid = new Uint8Array(data.valid);
  for (let i = 0; i < count; i++) {
    if (!Number.isFinite(data.chm[i])) valid[i] = 0;
  }
  const available = rasterMask(input.owned, width, height, transform);
  const seed = rasterMask(input.seed, width, height, transform);
  const eligible = new Uint8Array(count);
  const candidate = new Uint8Array(count);
  let eligibleCount = 0;
  let coverCount = 0;
  for (let i = 0; i < count; i++) {
    const heightPass = data.chm[i] >= input.params.minHeightM;
    const inside = available[i] === 1 && valid[i] === 1;
    if (inside) {
      eligible[i] = 1;
      eligibleCount += 1;
      if (color[i]) coverCount += 1;
    }
    if (inside && color[i] && heightPass) candidate[i] = 1;
  }
  const selected = selectCanopy(
    candidate,
    seed,
    eligible,
    width,
    height,
    input.pixelAreaM2,
    input.params.minComponentM2,
    MIN_SEED_AREA_M2,
    input.bridge,
  );
  let selectedCount = 0;
  for (let i = 0; i < count; i++) selectedCount += selected[i];
  const flags: string[] = [];
  const touched = { left: false, right: false };
  let lengthM: number | null = null;
  let widthM: number | null = null;
  let extent: Geom | null = null;
  let lengthLine: [Position, Position] | null = null;
  if (selectedCount > 0) {
    const origin = centroidOf(input.plot);
    const corners = pixelCorners(selected, width, height, transform);
    const span = projectExtent(corners, origin, input.axis);
    const centerX = (span.minX + span.maxX) / 2;
    const centerY = (span.minY + span.maxY) / 2;
    const lengthA = axisPoint(origin, input.axis, span.minX, centerY);
    const lengthB = axisPoint(origin, input.axis, span.maxX, centerY);
    const widthA = axisPoint(origin, input.axis, centerX, span.minY);
    const widthB = axisPoint(origin, input.axis, centerX, span.maxY);
    lengthM = geodesicMetres(...input.toLonLat(lengthA[0], lengthA[1]), ...input.toLonLat(lengthB[0], lengthB[1]));
    widthM = geodesicMetres(...input.toLonLat(widthA[0], widthA[1]), ...input.toLonLat(widthB[0], widthB[1]));
    extent = extentRect(origin, input.axis, span.minX, span.maxX, span.minY, span.maxY);
    lengthLine = [lengthA, lengthB];
    const searchSpan = projectExtent(coordinatesOf(input.search), origin, input.axis);
    const step = Math.max(Math.abs(transform.a), Math.abs(transform.e), Math.abs(transform.b), Math.abs(transform.d));
    const tol = step * 1.01;
    touched.left = span.minX <= searchSpan.minX + tol;
    touched.right = span.maxX >= searchSpan.maxX - tol;
    if (input.retry) {
      // Extending off the raster or into nodata cannot establish a canopy end.
      const validSpan = projectExtent(pixelCorners(eligible, width, height, transform), origin, input.axis);
      touched.left ||= span.minX <= validSpan.minX + tol;
      touched.right ||= span.maxX >= validSpan.maxX - tol;
    }
    if (touched.left || touched.right) flags.push(FLAG_CLIPPING);
  } else {
    flags.push(FLAG_NO_CANOPY);
  }
  const availableCount = countOnes(available);
  if (availableCount > 0 && eligibleCount / availableCount < LOW_VALID_FRACTION) flags.push(FLAG_LOW_VALID);
  return {
    touched,
    areaM2: selectedCount * input.pixelAreaM2,
    coverPct: eligibleCount > 0 ? (coverCount / eligibleCount) * 100 : null,
    lengthM,
    widthM,
    flags,
    extent,
    lengthLine,
  };
}

function pixelCorners(mask: Uint8Array, width: number, height: number, transform: Affine): Position[] {
  const points: Position[] = [];
  for (let row = 0; row < height; row++) {
    // Projecting an affine row is linear. Only its extreme pixels can
    // contribute extrema, even when there are holes in the mask.
    let left = 0;
    let right = width - 1;
    while (left < width && !mask[row * width + left]) left++;
    if (left === width) continue;
    while (right > left && !mask[row * width + right]) right--;
    points.push(mapFromPixel(transform, left, row), mapFromPixel(transform, right + 1, row),
      mapFromPixel(transform, right + 1, row + 1), mapFromPixel(transform, left, row + 1));
  }
  return points;
}

function countOnes(mask: Uint8Array) {
  let count = 0;
  for (let i = 0; i < mask.length; i++) count += mask[i];
  return count;
}

function assertNoInteriorOverlap(plots: PlotInput[]) {
  const boxes = plots.map((plot) => bboxOf(plot.geometry));
  const cell = Math.max(20, medianSize(boxes));
  for (const [i, j] of candidatePairs(boxes, cell)) {
    // Reprojected shared edges can leave microscopic slivers. Allow at
    // most one square millimetre and one millionth of the smaller plot.
    const overlap = intersectionArea(plots[i].geometry, plots[j].geometry);
    if (overlap > 0 && overlap > 1e-6 * Math.min(1, areaOf(plots[i].geometry), areaOf(plots[j].geometry))) {
      throw new PlotError("Original plot interiors overlap. Correct them before measuring.");
    }
  }
}

function medianSize(boxes: BBox[]) {
  if (!boxes.length) return 20;
  const sizes = boxes.map((box) => Math.max(box[2] - box[0], box[3] - box[1])).sort((a, b) => a - b);
  return Math.max(1, sizes[(sizes.length / 2) | 0]);
}

function candidatePairs(boxes: BBox[], cell: number) {
  const pairs: [number, number][] = [];
  const seen = new Set<string>();
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < boxes.length; i++) {
    const keys = cellKeys(boxes[i], cell);
    if (!keys) {
      for (let j = 0; j < i; j++) if (bboxHits(boxes[j], boxes[i])) pairs.push([j, i]);
      continue;
    }
    const hits = new Set<number>();
    for (const key of keys) {
      const bucket = buckets.get(key);
      if (bucket) for (const j of bucket) hits.add(j);
      else buckets.set(key, []);
      buckets.get(key)?.push(i);
    }
    for (const j of hits) {
      const id = `${j}:${i}`;
      if (seen.has(id) || !bboxHits(boxes[j], boxes[i])) continue;
      seen.add(id);
      pairs.push([j, i]);
    }
  }
  return pairs;
}

function cellKeys(box: BBox, cell: number) {
  const x0 = Math.floor(box[0] / cell);
  const x1 = Math.floor(box[2] / cell);
  const y0 = Math.floor(box[1] / cell);
  const y1 = Math.floor(box[3] / cell);
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) return null;
  const keys: string[] = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) keys.push(`${x}:${y}`);
  return keys;
}
