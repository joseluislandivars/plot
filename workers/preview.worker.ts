/// <reference lib="webworker" />
import proj4 from "proj4";
import { rasterBounds } from "@/lib/affine";
import { openRaster, previewRgb, type RgbPreview } from "@/lib/raster";

self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    const rgb = await openRaster(data);
    if (!rgb.crs.proj4 || rgb.samples < 3) throw new Error("Invalid RGB mosaic");
    const converter = proj4(rgb.crs.proj4, "WGS84");
    function send(preview: RgbPreview, percent: number) {
      const corners = preview.corners.map(position => converter.forward(position));
      if (!corners.flat().every(Number.isFinite)) throw new Error("Invalid mosaic bounds");
      self.postMessage({ ...preview, corners, percent }, [preview.rgba.buffer]);
    }
    const preview = await previewRgb(rgb, rasterBounds(rgb.transform, rgb.width, rgb.height), 1536, send);
    if (!preview) throw new Error("Empty mosaic");
    send(preview, 100);
  } catch {
    self.postMessage(null);
  }
};
