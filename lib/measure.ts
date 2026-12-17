import { bboxHits, mapFromPixel, pixelArea, rasterBounds, windowForBounds, type Affine, type BBox, type PixelWindow } from "@/lib/affine";
import { axisOf, axisPoint, extentRect, projectExtent, setSearchLength, type Axis } from "@/lib/axis";
import { bridgeStructure } from "@/lib/bridge";
import { canopeoMask, type RgbPlanes } from "@/lib/canopeo";
import { PlotError } from "@/lib/errors";
import { geodesicMetres } from "@/lib/geodesic";
import {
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
    throw new PlotError("Minimum height must be a positive number of metres.");
  }
  if (!Number.isFinite(params.bufferM) || params.bufferM < 0) {
    throw new PlotError("Buffer must be zero or greater, in metres.");
  }
  if (!Number.isFinite(params.searchLengthM) || params.searchLengthM <= 0) {
    throw new PlotError("Search length must be a positive number of metres.");
  }
  if (!Number.isFinite(params.seedInsetM) || params.seedInsetM < 0) {
    throw new PlotError("Seed inset must be zero or greater, in metres.");
  }
  if (!Number.isFinite(params.bridgeRadiusM) || params.bridgeRadiusM < 0) {
    throw new PlotError("Bridge radius must be zero or greater, in metres.");
  }
  if (!Number.isFinite(params.minComponentM2) || params.minComponentM2 <= 0) {
    throw new PlotError("Minimum component area must be a positive number of square metres.");
  }
}

export async function measurePlots(
  plots: PlotInput[],
  view: RasterView,
  params: MeasureParams,
  toLonLat: (x: number, y: number) => [number, number],
  onPlot?: (done: number, total: number) => void,
): Promise<MeasuredPlot[]> {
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
  const searchBoxes = searches.map(bboxOf);
  const cell = Math.max(20, params.searchLengthM);
  const exclusive = searches.map((search, index) => {
    const others = neighborIndexes(searchBoxes, index, cell)
      .filter((other) => bboxHits(searchBoxes[index], searchBoxes[other]))
      .map((other) => searches[other]);
    const overlap = others.length ? intersectionGeom(search, unionGeoms(others)) : emptyGeom();
    return ownedRegion(plots[index].geometry, search, overlap);
  });

  const rasterBox = rasterBounds(view.transform, view.width, view.height);
  if (!searchBoxes.some((box) => bboxHits(box, rasterBox))) {
    throw new PlotError("No plot search region overlaps the RGB mosaic.");
  }

  const results: MeasuredPlot[] = [];
  for (let index = 0; index < plots.length; index++) {
    const plot = plots[index];
    const base = {
      id: plot.id,
      row: plot.row,
      col: plot.col,
      properties: plot.properties,
      plot: plot.geometry,
      extent: null,
      lengthLine: null,
    };
    const win = bboxHits(searchBoxes[index], rasterBox) ? windowForBounds(view.transform, searchBoxes[index], view.width, view.height) : null;
    if (!win) {
      results.push({ ...base, areaM2: null, coverPct: null, lengthM: null, widthM: null, flags: [FLAG_OUTSIDE] });
      onPlot?.(index + 1, plots.length);
      continue;
    }
    const data = await view.read(win);
    const measured = measureWindow(data, {
      plot: plot.geometry,
      owned: exclusive[index],
      seed: seeds[index],
      search: searches[index],
      axis: axes[index],
      params,
      pixelAreaM2: area,
      bridge,
      toLonLat,
    });
    results.push({ ...base, ...measured });
    onPlot?.(index + 1, plots.length);
  }
  return results;
}

function measureWindow(
  data: WindowData,
  input: {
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
    if (span.minX <= searchSpan.minX + tol || span.maxX >= searchSpan.maxX - tol) flags.push(FLAG_CLIPPING);
  } else {
    flags.push(FLAG_NO_CANOPY);
  }
  const availableCount = countOnes(available);
  if (availableCount > 0 && eligibleCount / availableCount < LOW_VALID_FRACTION) flags.push(FLAG_LOW_VALID);
  return {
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
    if (intersectionArea(plots[i].geometry, plots[j].geometry) > 1e-8) {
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

function neighborIndexes(boxes: BBox[], index: number, cell: number) {
  const keys = cellKeys(boxes[index], cell);
  if (!keys) return boxes.map((_, other) => other).filter((other) => other !== index);
  const found = new Set<number>();
  for (let other = 0; other < boxes.length; other++) {
    if (other === index) continue;
    const otherKeys = cellKeys(boxes[other], cell);
    if (!otherKeys || otherKeys.some((key) => keys.includes(key))) {
      if (bboxHits(boxes[index], boxes[other])) found.add(other);
    }
  }
  return [...found];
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
