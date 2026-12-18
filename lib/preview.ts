import { getDecoder, type GeoTIFFImage } from "geotiff";

type Window = { col: number; row: number; width: number; height: number };
type Frame = (planes: Float32Array[], percent: number) => void;
type Progress = (percent: number) => void;
const MAX_PIXELS = 4_000_000;
const MAX_READ = 8 * 1024 * 1024;

// Preview only. Sample globally at pixel centers, so a tile boundary never
// shifts the image. Unread pixels remain NaN (transparent on the map).
export async function readPreview(image: GeoTIFFImage, win: Window, samples: number[],
  width: number, height: number, frame?: Frame, progress?: Progress) {
  const planes = samples.map(() => new Float32Array(width * height).fill(NaN));
  const xs = sampleAxis(win.col, win.width, width);
  const ys = sampleAxis(win.row, win.height, height);
  let filled = 0;
  let painted = 0;
  function paint(box: Window, read: (pixel: number, band: number) => number) {
    const left = lowerBound(xs, box.col), right = lowerBound(xs, box.col + box.width);
    const top = lowerBound(ys, box.row), bottom = lowerBound(ys, box.row + box.height);
    if (right <= left || bottom <= top) return false;
    for (let y = top; y < bottom; y++) {
      const row = (ys[y] - box.row) * box.width;
      for (let x = left; x < right; x++) {
        const pixel = row + xs[x] - box.col;
        for (let b = 0; b < samples.length; b++) planes[b][y * width + x] = read(pixel, b);
      }
    }
    filled += (right - left) * (bottom - top);
    return true;
  }
  function needed(box: Window) {
    return lowerBound(xs, box.col + box.width) > lowerBound(xs, box.col)
      && lowerBound(ys, box.row + box.height) > lowerBound(ys, box.row);
  }
  function publish() {
    const total = width * height;
    if (!filled || filled >= total) return;
    const percent = Math.floor(100 * filled / total);
    progress?.(percent);
    if (!frame) return;
    // First partial mosaic, then at most two later updates. The finished image
    // is rendered once by the caller.
    if (painted === 0 || (painted === 1 && filled * 3 >= total) || (painted === 2 && filled * 3 >= total * 2)) {
      frame(planes, percent);
      painted++;
    }
  }

  const large = win.width * win.height > MAX_PIXELS;
  if (large && !win.col && !win.row && win.width === image.getWidth() && win.height === image.getHeight()
    && await readByteTiles(image, samples, paint, needed, publish)) return planes;

  // Generic path for strips, multispectral data, unusual codecs and cropped windows.
  const tileWidth = typeof image.getTileWidth === "function" ? image.getTileWidth() || 1 : 0;
  const tileHeight = typeof image.getTileHeight === "function" ? image.getTileHeight() || 1 : 0;
  if (!large) {
    const raw = await image.readRasters({
      window: [win.col, win.row, win.col + win.width, win.row + win.height],
      width, height, samples, resampleMethod: "nearest", interleave: false,
    });
    for (let b = 0; b < samples.length; b++) planes[b].set(raw[b]);
    return planes;
  }
  const stepX = tileWidth > 0 && tileWidth <= MAX_PIXELS
    ? tileWidth * Math.max(1, Math.floor(2048 / tileWidth)) : 2048;
  const rows = Math.max(1, Math.floor(MAX_PIXELS / stepX));
  const stepY = tileHeight > 0
    ? (rows < tileHeight ? rows : Math.floor(rows / tileHeight) * tileHeight)
    : rows;
  for (const row of centered(win.row, win.height, stepY)) {
    for (const col of centered(win.col, win.width, stepX)) {
      const endX = Math.min((Math.floor(col / stepX) + 1) * stepX, win.col + win.width);
      const endY = Math.min((Math.floor(row / stepY) + 1) * stepY, win.row + win.height);
      const box = { col, row, width: endX - col, height: endY - row };
      if (!needed(box)) continue;
      const raw = await image.readRasters({
        window: [col, row, endX, endY], width: box.width, height: box.height, samples, interleave: false,
      });
      paint(box, (i, b) => raw[b][i]);
      publish();
    }
  }
  return planes;
}

function sampleAxis(start: number, size: number, count: number) {
  return Float64Array.from({ length: count }, (_, i) => start + Math.floor((i + 0.5) * size / count));
}

function lowerBound(axis: Float64Array, value: number) {
  let low = 0, high = axis.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (axis[mid] < value) low = mid + 1;
    else high = mid;
  }
  return low;
}

function* centered(start: number, size: number, step: number) {
  const first = Math.floor(start / step), last = Math.ceil((start + size) / step);
  const mid = Math.floor((first + last) / 2);
  for (let distance = 0; mid + distance < last || mid - distance >= first; distance++) {
    if (mid + distance < last) yield Math.max(start, (mid + distance) * step);
    if (distance && mid - distance >= first) yield Math.max(start, (mid - distance) * step);
  }
}

// Large RGB mosaics often contain tens of thousands of tiles. Decode only tiles
// that contribute a preview sample, in bounded compressed batches. GeoTIFF.js
// decode() applies Predictor 2/3. Never cache the full raster or use this path
// for analysis.
async function readByteTiles(image: GeoTIFFImage, samples: number[],
  paint: (box: Window, read: (pixel: number, band: number) => number) => boolean,
  needed: (box: Window) => boolean, publish: () => void) {
  if (!image.isTiled || image.planarConfiguration !== 1) return false;
  const dir = image.fileDirectory, compression = dir.getValue("Compression") ?? 1;
  const stride = image.getSamplesPerPixel(), tw = image.getTileWidth(), th = image.getTileHeight();
  const predictor = Number(await dir.loadValue("Predictor") ?? 1);
  if (![1, 5, 7, 8, 32946].includes(compression) || ![1, 2, 3].includes(predictor)
    || stride > 4 || tw * th > MAX_PIXELS || samples.some(b => b < 0 || b >= stride)) return false;
  for (let i = 0; i < stride; i++) if (image.getBitsPerSample(i) !== 8 || image.getSampleFormat(i) !== 1) return false;
  const cols = Math.ceil(image.getWidth() / tw), rows = Math.ceil(image.getHeight() / th);
  if (cols * rows > 1_000_000) return false;
  const offsets = await dir.loadValue("TileOffsets"), sizes = await dir.loadValue("TileByteCounts");
  if (!offsets || !sizes || offsets.length !== cols * rows || sizes.length !== offsets.length) return false;
  const parameters = { tileWidth: tw, tileHeight: th, predictor, bitsPerSample: 8,
    planarConfiguration: 1, samplesPerPixel: stride,
    JPEGTables: compression === 7 ? await dir.loadValue("JPEGTables") : undefined };
  const decoder = await getDecoder(compression, parameters);
  const tiles = Array.from(offsets, (offset, id) => ({ offset: Number(offset), length: Number(sizes[id]), id }))
    .filter(({ id }) => needed({ col: id % cols * tw, row: Math.floor(id / cols) * th, width: tw, height: th }));
  if (tiles.some(t => !Number.isSafeInteger(t.offset) || t.offset < 0 || t.length > MAX_READ)) return false;
  tiles.sort((a, b) => a.offset - b.offset);
  const batches = [];
  for (let i = 0; i < tiles.length;) {
    const start = i, offset = tiles[i].offset;
    let end = offset;
    while (i < tiles.length && i - start < 96 && tiles[i].offset + tiles[i].length - offset <= MAX_READ) {
      end = Math.max(end, tiles[i].offset + tiles[i].length);
      i++;
    }
    const group = tiles.slice(start, i);
    const distance = Math.min(...group.map(({ id }) =>
      Math.abs(Math.floor(id / cols) - rows / 2) + Math.abs(id % cols - cols / 2) / cols));
    batches.push({ group, distance, offset, length: end - offset });
  }
  batches.sort((a, b) => a.distance - b.distance);
  const fetchBatch = async ({offset, length}: {offset: number; length: number}) =>
    length ? new Uint8Array((await image.source.fetch([{ offset, length }]))[0]) : new Uint8Array();
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    const bytes = await fetchBatch(batch);
    for (const { id, offset, length } of batch.group) {
      const start = offset - batch.offset;
      const compressed = bytes.subarray(start, start + length);
      const pixels = !length ? null : new Uint8Array(await decoder.decode(compressed.slice().buffer));
      if (pixels && pixels.length < tw * th * stride) throw new Error("Incomplete TIFF tile");
      paint({ col: id % cols * tw, row: Math.floor(id / cols) * th, width: tw, height: th },
        (i, b) => pixels ? pixels[i * stride + samples[b]] : NaN);
    }
    publish();
  }
  return true;
}

// TIFF LZW uses MSB-first codes with early width changes. Store dictionary
// entries as ranges in the current tile instead of allocating arrays per code.
export function lzwReader(size: number) {
  const out = new Uint8Array(size), starts = new Uint32Array(4096), lengths = new Uint32Array(4096);
  return (input: Uint8Array) => {
    let bit = 0, bits = 9, next = 258, position = 0, previous = -1;
    while (position < size && bit + bits <= input.length * 8) {
      const i = bit >>> 3;
      const word = input[i] << 16 | input[i + 1] << 8 | input[i + 2];
      const code = (word >>> (24 - bits - (bit & 7))) & ((1 << bits) - 1);
      bit += bits;
      if (code === 256) { next = 258; bits = 9; previous = -1; continue; }
      if (code === 257) break;
      const start = position;
      if (code < 256) out[position++] = code;
      else {
        if (code > next || previous < 0) throw new Error("Invalid TIFF LZW code");
        const from = code === next ? previous : starts[code];
        const count = code === next ? position - previous + 1 : lengths[code];
        if (position + count > size) throw new Error("Invalid TIFF LZW length");
        for (let k = 0; k < count; k++) out[position++] = out[from + k];
      }
      if (previous >= 0 && next < 4096) {
        starts[next] = previous;
        lengths[next++] = start - previous + 1;
        if (bits < 12 && next === (1 << bits) - 1) bits++;
      }
      previous = start;
    }
    if (position !== size) throw new Error("Incomplete TIFF LZW tile");
    return out;
  };
}
