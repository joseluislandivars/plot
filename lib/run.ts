import { type Crs } from "@/lib/crs";
import { PlotError } from "@/lib/errors";
import { measurePair } from "@/lib/parallel";
import { type MeasureParams, type MeasuredPlot } from "@/lib/measure";
import { identifyPlots, loadBoundary } from "@/lib/plots";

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

export type ResultPlot = MeasuredPlot & { field: string; mosaic: string; chm: string; pair: number };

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
    const measured = await measurePair({
      boundaryCrs: boundary.crs,
      plots,
      rgb: pair.rgb,
      chm: pair.chm,
      params: input.params,
      autoExtend: input.autoExtend,
    }, (done, total, retry) => {
      const fraction = input.autoExtend ? (retry ? 0.9 + 0.1 * done / total : 0.9 * done / total) : done / total;
      const label = retry ? "Pair {k} of {pairs}, checking clipped plot {i} of {n}" : "Pair {k} of {pairs}, plot {i} of {n}";
      onProgress(base + share * (0.2 + 0.8 * fraction), label, {
        k: pairIndex + 1, pairs: input.pairs.length, i: done, n: total,
      });
    }, () => onProgress(base + share * 0.12, "Reading the height model", {}));
    for (const plot of measured.plots) results.push({ ...plot, field, mosaic: pair.name, chm: (pair.chm as File).name ?? "", pair: pairIndex });
    crs = measured.crs;
  }
  if (!crs) throw new PlotError("The run failed.");
  return { crs, plots: results };
}

export { projectToChm, reproject, lonLatOf, requiredProj } from "@/lib/project";
