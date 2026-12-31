/// <reference lib="webworker" />
import proj4 from "proj4";
import { rasterBounds } from "@/lib/affine";
import { openRaster, previewRgb, type PreviewWorkerMessage, type RgbPreview } from "@/lib/raster";

self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    const rgb = await openRaster(data);
    if (!rgb.crs.proj4 || rgb.samples < 3) throw new Error("Invalid RGB mosaic");
    const converter = proj4(rgb.crs.proj4, "WGS84");
    const project = (preview: RgbPreview) => {
      const corners = preview.corners.map(position => converter.forward(position)) as RgbPreview["corners"];
      if (!corners.flat().every(Number.isFinite)) throw new Error("Invalid mosaic bounds");
      return corners;
    };
    let chain = Promise.resolve();
    const enqueue = (task: () => Promise<void>) => {
      chain = chain.then(task);
      return chain;
    };
    async function send(preview: RgbPreview, percent: number) {
      const corners = project(preview);
      const blob = await encodePreview(preview);
      if (blob) self.postMessage({ type: "frame", blob, corners, percent, width: rgb.width, height: rgb.height } satisfies PreviewWorkerMessage);
      else self.postMessage({ type: "rgba", preview: { ...preview, corners }, percent, width: rgb.width, height: rgb.height } satisfies PreviewWorkerMessage, [preview.rgba.buffer]);
    }
    const preview = await previewRgb(
      rgb,
      rasterBounds(rgb.transform, rgb.width, rgb.height),
      1536,
      (frame, percent) => { void enqueue(() => send(frame, percent)); },
      (percent) => { self.postMessage({ type: "progress", percent } satisfies PreviewWorkerMessage); },
    );
    if (!preview) throw new Error("Empty mosaic");
    await enqueue(() => send(preview, 100));
  } catch {
    self.postMessage(null);
  }
};

async function encodePreview(preview: RgbPreview) {
  if (typeof OffscreenCanvas === "undefined") return null;
  try {
    const canvas = new OffscreenCanvas(preview.width, preview.height);
    const context = canvas.getContext("2d");
    if (!context) return null;
    const image = context.createImageData(preview.width, preview.height);
    image.data.set(preview.rgba);
    context.putImageData(image, 0, 0);
    return await canvas.convertToBlob({ type: "image/png" });
  } catch {
    return null;
  }
}
