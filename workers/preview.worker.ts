/// <reference lib="webworker" />
import proj4 from "proj4";
import { rasterBounds } from "@/lib/affine";
import { openRaster, previewRgb } from "@/lib/raster";

self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    const rgb = await openRaster(data);
    if (!rgb.crs.proj4 || rgb.samples < 3) throw new Error("Invalid RGB mosaic");
    const preview = await previewRgb(rgb, rasterBounds(rgb.transform, rgb.width, rgb.height), 1536);
    if (!preview) throw new Error("Empty mosaic");
    const converter = proj4(rgb.crs.proj4, "WGS84");
    const corners = preview.corners.map(position => converter.forward(position));
    if (!corners.flat().every(Number.isFinite)) throw new Error("Invalid mosaic bounds");
    self.postMessage({ ...preview, corners }, [preview.rgba.buffer]);
  } catch {
    self.postMessage(null);
  }
};
