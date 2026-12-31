import type { Map } from "maplibre-gl";

type XY = [number, number];
type Frame = { west: number; north: number; dx: number; dy: number; width: number; height: number };
type Tile = { pixels: Uint8ClampedArray<ArrayBuffer>; width: number; height: number; bounds: number[] };

// One temporary RGB window above the overview and below all measurement layers.
export function watchDetail(map: Map, file: File, corners: XY[], layer: string, frame?: Frame, mask?: string) {
  const id = "mosaic-detail";
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const cores = navigator.hardwareConcurrency || 2;
  const side = cores <= 4 || (memory && memory <= 4) ? 1280 : cores >= 8 && (memory ?? 8) >= 8 ? 2304 : 1792;
  let timer = 0, generation = 0;
  let worker: Worker | undefined, url: string | undefined;
  function cancel() {
    generation++;
    window.clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
  }
  function clear() {
    if (map.getStyle()?.layers) {
      if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(id)) map.removeSource(id);
    }
    if (url) URL.revokeObjectURL(url);
    url = undefined;
  }
  function refresh() {
    if (!map.getLayer(layer) || map.isMoving()) return;
    const token = generation;
    const [nw, ne, se, sw] = corners.map(c => map.project(c));
    const ax = ne.x - nw.x, ay = ne.y - nw.y, bx = sw.x - nw.x, by = sw.y - nw.y;
    const det = ax * by - ay * bx;
    const { clientWidth: w, clientHeight: h } = map.getCanvas();
    const span = Math.max(Math.hypot(ax, ay), Math.hypot(bx, by));
    if (!det || !w || !h || span * Math.min(devicePixelRatio, 2) < 1900) return clear();
    const view = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => [
      ((x - nw.x) * by - (y - nw.y) * bx) / det,
      ((y - nw.y) * ax - (x - nw.x) * ay) / det,
    ]);
    const us = view.map(p => p[0]), vs = view.map(p => p[1]);
    const box = [Math.max(0, Math.min(...us)), Math.max(0, Math.min(...vs)),
      Math.min(1, Math.max(...us)), Math.min(1, Math.max(...vs))];
    if (box[2] <= box[0] || box[3] <= box[1]) return clear();
    // Interpolate the image corners in map space, including rotated imagery.
    const point = (u: number, v: number): XY => {
      const px = nw.x + u * ax + v * bx + u * v * (se.x - ne.x - sw.x + nw.x);
      const py = nw.y + u * ay + v * by + u * v * (se.y - ne.y - sw.y + nw.y);
      return map.unproject([px, py]).toArray();
    };
    try {
      const job = new Worker(new URL("../workers/detail.worker.ts", import.meta.url));
      worker = job;
      job.onerror = () => job.terminate();
      job.onmessage = async ({ data }: MessageEvent<Tile | null>) => {
        job.terminate();
        if (token !== generation || !data) return;
        const [l, t, r, b] = data.bounds;
        const canvas = document.createElement("canvas");
        canvas.width = data.width;
        canvas.height = data.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.putImageData(new ImageData(data.pixels, data.width, data.height), 0, 0);
        if (mask) {
          const img = new Image();
          img.src = mask;
          try { await img.decode(); } catch { return; }
          if (token !== generation) return;
          ctx.globalCompositeOperation = "destination-in";
          ctx.drawImage(img, l * img.width, t * img.height, (r-l) * img.width, (b-t) * img.height, 0, 0, data.width, data.height);
        }
        canvas.toBlob(blob => {
          if (!blob || token !== generation || !map.getLayer(layer)) return;
          clear();
          const layers = map.getStyle().layers;
          const before = layers[layers.findIndex(item => item.id === layer) + 1]?.id;
          url = URL.createObjectURL(blob);
          map.addSource(id, { type: "image", url, coordinates: [point(l,t), point(r,t), point(r,b), point(l,b)] });
          map.addLayer({
            id,
            type: "raster",
            source: id,
            paint: {
              "raster-fade-duration": 0,
              "raster-resampling": map.getLayer("ortho") ? map.getPaintProperty("ortho", "raster-resampling") ?? "linear" : "linear",
            },
          }, before);
        });
      };
      job.postMessage({ file, box, side, frame });
    } catch {
      worker?.terminate(); // The existing preview remains usable without worker support.
    }
  }
  function schedule() {
    cancel();
    timer = window.setTimeout(refresh, 320);
  }
  map.on("movestart", cancel);
  map.on("moveend", schedule);
  map.on("resize", schedule);
  map.on("style.load", schedule);
  schedule();
  return () => {
    map.off("movestart", cancel);
    map.off("moveend", schedule);
    map.off("resize", schedule);
    map.off("style.load", schedule);
    cancel();
    clear();
  };
}
