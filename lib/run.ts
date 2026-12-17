import proj4 from "proj4";
import { mapGeom } from "@/lib/geometry";
import { mosaicCrsError, sameCrs, type Crs } from "@/lib/crs";
import { PlotError } from "@/lib/errors";
import { measurePlots, type MeasureParams, type MeasuredPlot, type PlotInput, type RasterView } from "@/lib/measure";
import { identifyPlots, loadBoundary, positiveInt } from "@/lib/plots";
import { openRaster, readChmOnGrid, readRgbWindow, type OpenedRaster } from "@/lib/raster";

export type PairInput = {
  name: string;
  rgb: Blob;
  chm: Blob;
};

export type RunInput = {
  boundaryName: string;
  boundary: ArrayBuffer;
  idField: string | null;
  fieldName: string;
  params: MeasureParams;
  autoExtend: boolean;
  pairs: PairInput[];
};

export type ResultPlot = MeasuredPlot & { field: string; mosaic: string; pair: number };

export type RunResult = {
  crs: Crs;
  plots: ResultPlot[];
};

export async function runMeasurement(input: RunInput, onProgress: (pct: number, template: string, values: Record<string, string | number>) => void) {
  if (!input.pairs.length) throw new PlotError("Each pair needs an RGB mosaic and a canopy height model.");
  const field = input.fieldName.trim().slice(0, 80);
  onProgress(2, "Opening the files", {});
  const boundary = await loadBoundary(input.boundaryName, input.boundary);
  onProgress(8, "Checking the plots", {});
  const ids = identifyPlots(boundary.features, input.idField);
  const plots = boundary.features.map((feature, index) => ({ feature, id: ids[index] }));
  const results: ResultPlot[] = [];
  let crs: Crs | null = null;

  for (let pairIndex = 0; pairIndex < input.pairs.length; pairIndex++) {
    const pair = input.pairs[pairIndex];
    const base = (pairIndex / input.pairs.length) * 100;
    const share = 100 / input.pairs.length;
    onProgress(base + share * 0.05, "Reading the mosaic", {});
    const rgb = await openRaster(pair.rgb);
    const problem = mosaicCrsError(rgb.crs);
    if (problem) throw new PlotError(problem);
    if (rgb.samples < 3) throw new PlotError("RGB mosaics need at least 3 bands.");
    if (!rgb.crs.proj4) throw new PlotError("This coordinate system cannot be used. Use a projected CRS in metres.");
    onProgress(base + share * 0.12, "Reading the height model", {});
    const chm = await openRaster(pair.chm);
    if (chm.samples < 1 || (!chm.crs.proj4 && chm.crs.epsg == null && !chm.crs.wkt)) {
      throw new PlotError("The canopy height model must be georeferenced and have at least one band.");
    }
    const project = projectToChm(rgb, chm);
    const mosaicProj = rgb.crs.proj4;
    let projected: PlotInput[];
    try {
      projected = plots.map(({ feature, id }) => ({
        id,
        row: positiveInt(feature.properties.row),
        col: positiveInt(feature.properties.col),
        properties: feature.properties,
        geometry: sameCrs(boundary.crs, rgb.crs) ? feature.geometry : reproject(feature.geometry, requiredProj(boundary.crs), mosaicProj),
      }));
    } catch {
      throw new PlotError("This coordinate system cannot be used. Use a projected CRS in metres.");
    }
    const toLonLat = lonLat(mosaicProj);
    const view: RasterView = {
      width: rgb.width,
      height: rgb.height,
      transform: rgb.transform,
      async read(win) {
        const color = await readRgbWindow(rgb, win);
        const heights = await readChmOnGrid(chm, color.transform, win.width, win.height, project);
        return { width: win.width, height: win.height, transform: color.transform, rgb: color.rgb, valid: color.valid, chm: heights };
      },
    };
    const measured = await measurePlots(projected, view, input.params, toLonLat, (done, total, retry) => {
      const fraction = input.autoExtend ? (retry ? 0.9 + 0.1 * done / total : 0.9 * done / total) : done / total;
      const label = retry ? "Pair {k} of {pairs}, checking clipped plot {i} of {n}" : "Pair {k} of {pairs}, plot {i} of {n}";
      onProgress(base + share * (0.2 + 0.8 * fraction), label, {
        k: pairIndex + 1, pairs: input.pairs.length, i: done, n: total,
      });
    }, input.autoExtend);
    for (const plot of measured) results.push({ ...plot, field, mosaic: pair.name, pair: pairIndex });
    crs = rgb.crs;
  }
  if (!crs) throw new PlotError("The run failed.");
  return { crs, plots: results };
}

export function projectToChm(rgb: OpenedRaster, chm: OpenedRaster) {
  if (sameCrs(rgb.crs, chm.crs)) return null;
  if (!rgb.crs.proj4 || !chm.crs.proj4) {
    throw new PlotError("The canopy height model could not be aligned to the mosaic. Use the same CRS or a CRS this app can reproject.");
  }
  const converter = proj4(rgb.crs.proj4, chm.crs.proj4);
  return (x: number, y: number) => {
    const out = converter.forward([x, y]);
    return [out[0], out[1]] as [number, number];
  };
}

export function reproject(geometry: PlotInput["geometry"], from: string, to: string) {
  const converter = proj4(from, to);
  return mapGeom(geometry, (position) => {
    const out = converter.forward(position);
    return [out[0], out[1]];
  });
}

function lonLat(proj: string) {
  const converter = proj4(proj, "WGS84");
  return (x: number, y: number) => {
    const out = converter.forward([x, y]);
    return [out[0], out[1]] as [number, number];
  };
}

export function requiredProj(crs: Crs) {
  if (!crs.proj4) throw new PlotError("This coordinate system cannot be used. Use a projected CRS in metres.");
  return crs.proj4;
}
