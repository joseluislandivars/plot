/// <reference lib="webworker" />
import { fromBlob } from "geotiff";
import { readPreview } from "@/lib/preview";

type Frame = { west: number; north: number; dx: number; dy: number; width: number; height: number };
type Request = { file: File; box: number[]; side: number; frame?: Frame };

// This worker is disposable. Never decode the entire mosaic just to sharpen a view.
async function detail({ file, box, side, frame }: Request) {
  const tiff = await fromBlob(file);
  const base = await tiff.getImage();
  const bands = base.getSamplesPerPixel();
  if (bands < 3 || bands > 4 || base.getBitsPerSample(0) !== 8) return;
  let x = 0, y = 0, sx = 1, sy = 1;
  if (frame) {
    // Ground displays the photo clipped to the DSM in their common UTM grid.
    const [west, north] = base.getOrigin();
    const [dx, dy] = base.getResolution();
    x = (frame.west - west) / (dx * base.getWidth());
    y = (frame.north - north) / (dy * base.getHeight());
    sx = frame.width * frame.dx / (dx * base.getWidth());
    sy = -frame.height * frame.dy / (dy * base.getHeight());
  }
  const u = Math.max(0, x + box[0] * sx), v = Math.max(0, y + box[1] * sy);
  const du = Math.min(1, x + box[2] * sx) - u, dv = Math.min(1, y + box[3] * sy) - v;
  if (!(du > 0 && dv > 0)) return;
  let image = base;
  const count = await tiff.getImageCount();
  for (let i = 1; i < count; i++) {
    const level = await tiff.getImage(i);
    if (level.getSamplesPerPixel() !== bands || level.getBitsPerSample(0) !== 8 ||
        level.getWidth() >= image.getWidth() ||
        Math.abs(level.getHeight() - base.getHeight() * level.getWidth() / base.getWidth()) > 2) continue;
    if (Math.max(du * level.getWidth(), dv * level.getHeight()) >= side) image = level;
  }
  const w = image.getWidth(), h = image.getHeight();
  const tw = image.getTileWidth(), th = image.getTileHeight();
  // A strip may be the full width of the TIFF. Respect its actual decode cost.
  if (!(tw > 0 && th > 0) || tw * th > 4_000_000) return;
  const col = Math.floor(u * w), row = Math.floor(v * h);
  const width = Math.min(w, Math.ceil((u + du) * w)) - col;
  const height = Math.min(h, Math.ceil((v + dv) * h)) - row;
  const blocks = (Math.ceil((col + width) / tw) - Math.floor(col / tw)) *
    (Math.ceil((row + height) / th) - Math.floor(row / th));
  if (blocks * tw * th > 8 * side * side || blocks > 8192) return;
  const scale = Math.min(1, side / Math.max(width, height));
  const ow = Math.max(1, Math.round(width * scale)), oh = Math.max(1, Math.round(height * scale));
  const alpha = image.fileDirectory.getValue("ExtraSamples")?.[0];
  const samples = bands === 4 && (frame || alpha === 1 || alpha === 2) ? [0, 1, 2, 3] : [0, 1, 2];
  const [r, g, b, a] = await readPreview(image, { col, row, width, height }, samples, ow, oh);
  const pixels = new Uint8ClampedArray(ow * oh * 4);
  const nodata = image.getGDALNoData();
  for (let i = 0; i < r.length; i++) {
    if (!Number.isFinite(r[i]) || !((r[i] || g[i] || b[i])) ||
        (r[i] === nodata && g[i] === nodata && b[i] === nodata) || a?.[i] === 0) continue;
    pixels[i * 4] = r[i];
    pixels[i * 4 + 1] = g[i];
    pixels[i * 4 + 2] = b[i];
    pixels[i * 4 + 3] = 255;
  }
  return { pixels, width: ow, height: oh, bounds: [
    (col / w - x) / sx, (row / h - y) / sy,
    ((col + width) / w - x) / sx, ((row + height) / h - y) / sy,
  ] };
}

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    const result = await detail(data);
    if (result) self.postMessage(result, [result.pixels.buffer]);
    else self.postMessage(null);
  } catch {
    self.postMessage(null);
  }
};
