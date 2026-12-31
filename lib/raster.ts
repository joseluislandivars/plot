import { readPreview } from "@/lib/preview";
import { fromBlob, type GeoTIFFImage } from "geotiff";
import { mapFromPixel, windowTransform, type Affine, type BBox, type PixelWindow } from "@/lib/affine";
import { alphaSampleIndex, rgbScale, rgbValidity, type RgbPlanes } from "@/lib/canopeo";
import { crsFromParts, epsgFromText, type Crs, type LinearUnit } from "@/lib/crs";
import { PlotError } from "@/lib/errors";
import type { Position } from "@/lib/geometry";
import { sampleNearest } from "@/lib/sample";

const MAX_WINDOW = 8_000_000;

export type SourceImage = {
  image: GeoTIFFImage;
  transform: Affine;
  width: number;
  height: number;
  res: number;
};

export type OpenedRaster = {
  crs: Crs;
  width: number;
  height: number;
  transform: Affine;
  samples: number;
  nodata: number | null;
  full: SourceImage;
  levels: SourceImage[];
};

export type RgbPreview = {
  rgba: Uint8Array;
  width: number;
  height: number;
  corners: [Position, Position, Position, Position];
};

export type PreviewWorkerMessage =
  | { type: "progress"; percent: number }
  | { type: "frame"; blob: Blob; corners: RgbPreview["corners"]; percent: number; width: number; height: number }
  | { type: "rgba"; preview: RgbPreview; percent: number; width: number; height: number }
  | null;

type Directory = { getValue(name: string): unknown };

/** Opens a GeoTIFF. Internal overviews, when present, are used for the map preview only. */
export async function openRaster(blob: Blob): Promise<OpenedRaster> {
  const main = await imagesOf(blob);
  const full = main[0];
  if (!full) throw new PlotError("The raster could not be read.");
  const crs = crsOf(full.image);
  const levels = [...main];
  return {
    crs,
    width: full.width,
    height: full.height,
    transform: full.transform,
    samples: full.image.getSamplesPerPixel(),
    nodata: nodataOf(full.image),
    full,
    levels,
  };
}

export async function readRgbWindow(source: OpenedRaster, win: PixelWindow) {
  assertWindow(win);
  const alpha = alphaIndex(source.full.image);
  const samples = alpha == null ? [0, 1, 2] : [0, 1, 2, alpha];
  const raw = await source.full.image.readRasters({
    window: [win.col, win.row, win.col + win.width, win.row + win.height],
    samples,
    interleave: false,
  });
  const rgb: RgbPlanes = [raw[0], raw[1], raw[2]];
  const alphaPlane = alpha == null ? null : raw[3];
  const valid = rgbValidity(rgb, [source.nodata, source.nodata, source.nodata], null, alphaPlane, alpha != null);
  return { rgb, valid, transform: windowTransform(source.transform, win.col, win.row) };
}

// Ground writes wide compressed strips. Reuse recently decoded strips
// across neighboring plots, with at most 16 MiB retained per CHM and worker.
const heightStrips = new WeakMap<GeoTIFFImage, Map<number, Float32Array>>();
export async function readHeightWindow(image: GeoTIFFImage, win: PixelWindow) {
  const width = image.getWidth(), rows = image.getTileHeight();
  const limit = Math.floor(16 * 1024 * 1024 / (width * rows * 4));
  const bottom = win.row + win.height;
  if (image.getTileWidth() !== width || rows < 8 || limit < 1 ||
      image.getBitsPerSample(0) !== 32 || image.getSampleFormat(0) !== 3) {
    return (await image.readRasters({
      window: [win.col, win.row, win.col + win.width, bottom], samples: [0], interleave: false,
    }))[0];
  }
  let cache = heightStrips.get(image);
  if (!cache) heightStrips.set(image, cache = new Map());
  const values = new Float32Array(win.width * win.height);
  for (let top = Math.floor(win.row / rows) * rows; top < bottom; top += rows) {
    let strip = cache.get(top);
    if (strip) cache.delete(top);
    else {
      if (cache.size >= limit) cache.delete(cache.keys().next().value!);
      const end = Math.min(image.getHeight(), top + rows);
      strip = (await image.readRasters({ window: [0, top, width, end], samples: [0], interleave: true })) as Float32Array;
    }
    cache.set(top, strip);
    for (let y = Math.max(top, win.row); y < Math.min(bottom, top + rows); y++) {
      const start = (y - top) * width + win.col;
      values.set(strip.subarray(start, start + win.width), (y - win.row) * win.width);
    }
  }
  return values;
}

export async function readChmOnGrid(
  source: OpenedRaster,
  dest: Affine,
  destWidth: number,
  destHeight: number,
  project: ((x: number, y: number) => [number, number]) | null,
) {
  const corners = [0, destWidth].flatMap((col) =>
    [0, destHeight].map((row) => {
      const point = mapFromPixel(dest, col, row);
      return project ? project(point[0], point[1]) : point;
    }),
  );
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of corners) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const pad = Math.abs(source.transform.a) + Math.abs(source.transform.b) + Math.abs(source.transform.d) + Math.abs(source.transform.e);
  const win = windowForImage(source.full, [minX - pad, minY - pad, maxX + pad, maxY + pad]);
  if (!win) return new Float64Array(destWidth * destHeight).fill(Number.NaN);
  assertWindow(win);
  const values = await readHeightWindow(source.full.image, win);
  return sampleNearest(destWidth, destHeight, dest, values, win.width, win.height, windowTransform(source.transform, win.col, win.row), source.nodata, project ?? undefined);
}

export async function previewRgb(source: OpenedRaster, box: BBox, maxSize = 960, onFrame?: (frame: RgbPreview, percent: number) => void, onProgress?: (percent: number) => void): Promise<RgbPreview | null> {
  const span = Math.max(box[2] - box[0], box[3] - box[1]);
  if (!(span > 0)) return null;
  const target = span / maxSize;
  const level = chooseLevel(source.levels, target);
  const win = windowForImage(level, box);
  if (!win) return null;
  const scale = Math.min(1, maxSize / Math.max(win.width, win.height));
  const width = Math.max(1, Math.round(win.width * scale));
  const height = Math.max(1, Math.round(win.height * scale));
  if (width * height > MAX_WINDOW) return null;
  const alpha = alphaIndex(level.image);
  const local = windowTransform(level.transform, win.col, win.row);
  const topLeft = mapFromPixel(local, 0, 0);
  const topRight = mapFromPixel(local, win.width, 0);
  const bottomRight = mapFromPixel(local, win.width, win.height);
  const bottomLeft = mapFromPixel(local, 0, win.height);
  const corners: RgbPreview["corners"] = [topLeft, topRight, bottomRight, bottomLeft];
  const samples = alpha == null ? [0, 1, 2] : [0, 1, 2, alpha];
  function render(planes: Float32Array[]): RgbPreview {
    const rgb: RgbPlanes = [planes[0], planes[1], planes[2]];
    const valid = rgbValidity(rgb, [source.nodata, source.nodata, source.nodata], null, planes[3], alpha != null);
    const gain = rgbScale(rgb, valid);
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < valid.length; i++) {
      if (!valid[i]) continue;
      for (let b = 0; b < 3; b++) rgba[i * 4 + b] = byte(rgb[b][i] * gain);
      rgba[i * 4 + 3] = 255;
    }
    return { rgba, width, height, corners };
  }
  const planes = await readPreview(level.image, win, samples, width, height,
    onFrame && ((partial, percent) => onFrame(render(partial), percent)), onProgress);
  return render(planes);
}

async function imagesOf(blob: Blob) {
  let tiff;
  try {
    tiff = await fromBlob(blob);
  } catch {
    throw new PlotError("The raster could not be read.");
  }
  const count = await tiff.getImageCount();
  const images: SourceImage[] = [];
  for (let i = 0; i < count; i++) {
    const image = await tiff.getImage(i);
    const width = image.getWidth();
    const height = image.getHeight();
    const base = images[0];
    // Keep covering RGB overviews even when the band count differs from the
    // full image. Single-band internal masks stay out of the preview pyramid.
    if (base && (image.getSamplesPerPixel() < 3 || width >= base.width || height >= base.height)) continue;
    let transform = affineOf(image);
    if ((!transform || transform.a === 0 || transform.e === 0) && base && width > 0 && height > 0) {
      const factorX = base.width / width;
      const factorY = base.height / height;
      transform = {
        a: base.transform.a * factorX,
        b: base.transform.b * factorY,
        c: base.transform.c,
        d: base.transform.d * factorX,
        e: base.transform.e * factorY,
        f: base.transform.f,
      };
    }
    if (!transform || width <= 0 || height <= 0) continue;
    images.push({ image, transform, width, height, res: Math.hypot(transform.a, transform.d) || Math.abs(transform.a) });
  }
  return images;
}

function affineOf(image: GeoTIFFImage): Affine | null {
  const directory = directoryOf(image);
  const matrix = directory?.getValue("ModelTransformation");
  if (matrix instanceof Array || ArrayBuffer.isView(matrix)) {
    const values = Array.from(matrix as ArrayLike<number>);
    if (values.length >= 8 && (values[0] !== 0 || values[5] !== 0)) {
      return { a: values[0], b: values[1], c: values[3], d: values[4], e: values[5], f: values[7] };
    }
  }
  try {
    const origin = image.getOrigin();
    const resolution = image.getResolution();
    return { a: resolution[0], b: 0, c: origin[0], d: 0, e: resolution[1], f: origin[1] };
  } catch {
    return null;
  }
}

function crsOf(image: GeoTIFFImage): Crs {
  const keys = image.getGeoKeys() ?? {};
  const projected = Number(keys.ProjectedCSTypeGeoKey ?? 0);
  const geographic = Number(keys.GeographicTypeGeoKey ?? 0);
  const model = Number(keys.GTModelTypeGeoKey ?? 0);
  const unitKey = Number(keys.ProjLinearUnitsGeoKey ?? 0);
  let unit: LinearUnit | undefined;
  if (unitKey === 9001) unit = "m";
  if (unitKey === 9002) unit = "ft";
  if (unitKey === 9003) unit = "us-ft";
  if (unitKey === 9102) unit = "degree";
  const directory = directoryOf(image);
  const ascii = stringValue(directory?.getValue("GeoAsciiParams"));
  const citation = [keys.GTCitationGeoKey, keys.PCSCitationGeoKey, ascii].find((value) => typeof value === "string") as string | undefined;
  const epsg = projected > 0 && projected !== 32767 ? projected : geographic > 0 && projected === 0 ? geographic : epsgFromText(citation ?? null);
  const wkt = citation && /PROJCS|GEOGCS/i.test(citation) ? citation : null;
  const crs = crsFromParts(epsg, wkt, unit);
  if (model === 2 || (geographic > 0 && projected === 0)) {
    crs.geographic = true;
    crs.unit = "degree";
    if (!crs.proj4) crs.proj4 = "+proj=longlat +datum=WGS84 +no_defs";
  }
  return crs;
}

function alphaIndex(image: GeoTIFFImage) {
  const samples = image.getSamplesPerPixel();
  const directory = directoryOf(image);
  const photo = Number(directory?.getValue("PhotometricInterpretation") ?? 0);
  const extra = directory?.getValue("ExtraSamples");
  const tagged = alphaSampleIndex(photo, extra == null ? null : (extra as ArrayLike<number>), samples);
  if (tagged != null) return tagged;
  const xml = stringValue(directory?.getValue("GDAL_METADATA"));
  if (!xml) return null;
  const match = /sample="(\d+)"[^>]*>(?:[^<]*\b(?:alpha|transparency)\b)/i.exec(xml);
  if (!match) return null;
  const index = Number(match[1]);
  return index >= 0 && index < samples ? index : null;
}

function nodataOf(image: GeoTIFFImage) {
  try {
    const value = image.getGDALNoData();
    return value == null || !Number.isFinite(value) ? null : value;
  } catch {
    return null;
  }
}

function directoryOf(image: GeoTIFFImage) {
  return (image as GeoTIFFImage & { fileDirectory?: Directory }).fileDirectory ?? null;
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value : null;
}

function chooseLevel(levels: SourceImage[], target: number) {
  const usable = levels.filter((level) => level.res >= target / 4);
  const pool = usable.length ? usable : levels;
  let best = pool[0];
  let bestScore = Infinity;
  for (const level of pool) {
    const score = Math.abs(Math.log((level.res || target) / target));
    if (score < bestScore) {
      best = level;
      bestScore = score;
    }
  }
  return best;
}

function windowForImage(level: SourceImage, box: BBox): PixelWindow | null {
  const corners: [number, number][] = [
    [box[0], box[1]],
    [box[2], box[1]],
    [box[2], box[3]],
    [box[0], box[3]],
  ];
  let minC = Infinity;
  let minR = Infinity;
  let maxC = -Infinity;
  let maxR = -Infinity;
  for (const [x, y] of corners) {
    const det = level.transform.a * level.transform.e - level.transform.b * level.transform.d;
    const col = (level.transform.e * (x - level.transform.c) - level.transform.b * (y - level.transform.f)) / det;
    const row = (-level.transform.d * (x - level.transform.c) + level.transform.a * (y - level.transform.f)) / det;
    minC = Math.min(minC, col);
    minR = Math.min(minR, row);
    maxC = Math.max(maxC, col);
    maxR = Math.max(maxR, row);
  }
  const col = Math.max(0, Math.floor(minC));
  const row = Math.max(0, Math.floor(minR));
  const col1 = Math.min(level.width, Math.ceil(maxC));
  const row1 = Math.min(level.height, Math.ceil(maxR));
  if (col1 <= col || row1 <= row) return null;
  return { col, row, width: col1 - col, height: row1 - row };
}

function assertWindow(win: PixelWindow) {
  if (win.width * win.height > MAX_WINDOW) throw new PlotError("A plot window is too large to read. Use coarser imagery or a shorter search.");
}

function byte(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}
