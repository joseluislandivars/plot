import proj4 from "proj4";
import { mapGeom } from "@/lib/geometry";
import { sameCrs, type Crs } from "@/lib/crs";
import { PlotError } from "@/lib/errors";
import type { PlotInput } from "@/lib/measure";
import type { OpenedRaster } from "@/lib/raster";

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

export function lonLatOf(proj: string) {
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
