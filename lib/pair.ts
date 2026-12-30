import { mosaicCrsError, sameCrs } from "@/lib/crs";
import { PlotError } from "@/lib/errors";
import { prepareMeasurement, type MeasureParams, type PlotInput, type RasterView } from "@/lib/measure";
import { openRaster, readChmOnGrid, readRgbWindow } from "@/lib/raster";
import { projectToChm, reproject, lonLatOf, requiredProj } from "@/lib/project";
import { positiveInt, type PlotFeature } from "@/lib/plots";
import type { Crs } from "@/lib/crs";

export type IdentifiedPlot = { feature: PlotFeature; id: string };

export type PairSetup = {
  boundaryCrs: Crs;
  plots: IdentifiedPlot[];
  rgb: Blob;
  chm: Blob;
  params: MeasureParams;
  autoExtend: boolean;
};

/** Opens one mosaic/height pair and prepares the original per-plot calculation. */
export async function preparePair(setup: PairSetup, onHeight?: () => void) {
  const rgb = await openRaster(setup.rgb);
  const problem = mosaicCrsError(rgb.crs);
  if (problem) throw new PlotError(problem);
  if (rgb.samples < 3) throw new PlotError("RGB mosaics need at least 3 bands.");
  if (!rgb.crs.proj4) throw new PlotError("This coordinate system cannot be used. Use a projected CRS in metres.");
  onHeight?.();
  const chm = await openRaster(setup.chm);
  if (chm.samples < 1 || (!chm.crs.proj4 && chm.crs.epsg == null && !chm.crs.wkt)) {
    throw new PlotError("The canopy height model must be georeferenced and have at least one band.");
  }
  const project = projectToChm(rgb, chm);
  const mosaicProj = rgb.crs.proj4;
  let projected: PlotInput[];
  try {
    projected = setup.plots.map(({ feature, id }) => ({
      id,
      row: positiveInt(feature.properties.row),
      col: positiveInt(feature.properties.col),
      properties: feature.properties,
      geometry: sameCrs(setup.boundaryCrs, rgb.crs) ? feature.geometry : reproject(feature.geometry, requiredProj(setup.boundaryCrs), mosaicProj),
    }));
  } catch {
    throw new PlotError("This coordinate system cannot be used. Use a projected CRS in metres.");
  }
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
  const prepared = await prepareMeasurement(projected, view, setup.params, lonLatOf(mosaicProj), undefined, setup.autoExtend);
  return Object.assign(prepared, { crs: rgb.crs });
}
