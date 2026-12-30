/** Finds pen or marker ink on photographed paper: uneven light, shadows, grain, printed squares. */
import { blurField, components, makeField, type Field, type Pixels } from "./raster";
import type { Box } from "./types";

export interface PaperInk {
  color: string;
  /** 0..1, 0.5 at the edge of the ink. Everything that is not ink is exactly 0. */
  cover: Field;
  /** The part of the input the cover stands for, in input pixels. */
  crop: Box;
}

const COARSE = 160;

/** "empty" when nothing stands out clearly enough to be a drawing, "busy" when too much does. */
export function separatePaper(pixels: Pixels): PaperInk | "empty" | "busy" {
  const { width, height, data } = pixels;
  const n = width * height;
  const lightInk = borderTone(pixels) < 105;

  // The weakest channel shows coloured ink on light paper best: blue, red and even yellow all lack one.
  const tone = makeField(width, height);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    tone.data[i] = lightInk
      ? 255 - Math.max(data[o], data[o + 1], data[o + 2])
      : Math.min(data[o], data[o + 1], data[o + 2]);
  }

  const paper = paperTone(tone);
  const depth = makeField(width, height);
  for (let i = 0; i < n; i++) depth.data[i] = paper.data[i] - tone.data[i];

  const contrast = inkContrast(depth);
  if (typeof contrast === "string") return contrast;

  const cover = blurField(depth, 0.6);
  for (let i = 0; i < n; i++) cover.data[i] /= contrast;
  const box = keepInk(cover);
  if (typeof box === "string") return box;

  const x0 = Math.max(0, box.x - 3);
  const y0 = Math.max(0, box.y - 3);
  const crop = {
    x: x0,
    y: y0,
    width: Math.min(width, box.x + box.width + 3) - x0,
    height: Math.min(height, box.y + box.height + 3) - y0,
  };
  const out = makeField(crop.width, crop.height);
  const reds: number[] = [];
  const greens: number[] = [];
  const blues: number[] = [];
  for (let y = 0, o = 0; y < crop.height; y++) {
    for (let x = 0; x < crop.width; x++, o++) {
      const i = (y + y0) * width + x + x0;
      out.data[o] = Math.min(1, Math.max(0, cover.data[i]));
      if (cover.data[i] > 0.85) {
        reds.push(data[i * 4]);
        greens.push(data[i * 4 + 1]);
        blues.push(data[i * 4 + 2]);
      }
    }
  }
  const color =
    "#" +
    [reds, greens, blues]
      .map((c) => Math.round(Math.min(255, c.length ? median(c) : 0)).toString(16).padStart(2, "0"))
      .join("");
  return { color, cover: out, crop };
}

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

function borderTone({ width, height, data }: Pixels): number {
  const tones: number[] = [];
  const inset = Math.max(1, Math.round(Math.min(width, height) * 0.02));
  const add = (x: number, y: number) => {
    const o = (y * width + x) * 4;
    tones.push(0.3 * data[o] + 0.59 * data[o + 1] + 0.11 * data[o + 2]);
  };
  for (let x = 0; x < width; x += 2) {
    add(x, inset);
    add(x, height - 1 - inset);
  }
  for (let y = 0; y < height; y += 2) {
    add(inset, y);
    add(width - 1 - inset, y);
  }
  return median(tones);
}

/** What the paper would look like without the drawing. */
function paperTone(tone: Field): Field {
  const { width, height } = tone;
  const cell = Math.max(4, Math.round(Math.max(width, height) / COARSE));
  const w = Math.ceil(width / cell);
  const h = Math.ceil(height / cell);
  const coarse = new Float32Array(w * h);
  const values = new Float32Array(cell * cell);
  const skip = cell > 5 ? 2 : 1;
  for (let v = 0; v < h; v++) {
    for (let u = 0; u < w; u++) {
      let count = 0;
      for (let y = v * cell; y < Math.min(height, (v + 1) * cell); y += skip) {
        for (let x = u * cell; x < Math.min(width, (u + 1) * cell); x += skip) values[count++] = tone.data[y * width + x];
      }
      const sorted = values.subarray(0, count).sort();
      coarse[v * w + u] = sorted[Math.floor(count * 0.7)];
    }
  }
  // Pen lines are narrower than the closing window, so they vanish here.
  const closed = squareFilter(squareFilter(coarse, w, h, 2, Math.max), w, h, 2, Math.min);
  // Filled shapes do not, but they are dark islands: no path to the border avoids brighter paper.
  const flooded = floodIslands(closed, w, h);
  let deepest = 0;
  for (let i = 0; i < flooded.length; i++) deepest = Math.max(deepest, flooded[i] - closed[i]);
  const island = Math.max(35, deepest * 0.45);
  const base: Field = { width: w, height: h, data: new Float32Array(w * h) };
  // Shallow dips are shadows and belong to the paper.
  for (let i = 0; i < flooded.length; i++) base.data[i] = flooded[i] - closed[i] > island ? flooded[i] : closed[i];
  const smooth = blurField(base, 1);

  const out = makeField(width, height);
  const column = new Int32Array(width);
  const right = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const sx = Math.min(w - 1, Math.max(0, (x + 0.5) / cell - 0.5));
    column[x] = Math.min(w - 2, sx | 0);
    right[x] = sx - column[x];
  }
  const row = new Float32Array(w);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(h - 1, Math.max(0, (y + 0.5) / cell - 0.5));
    const v = Math.min(h - 2, sy | 0);
    for (let u = 0; u < w; u++) row[u] = smooth.data[v * w + u] * (1 - sy + v) + smooth.data[(v + 1) * w + u] * (sy - v);
    for (let x = 0, o = y * width; x < width; x++, o++) {
      const u = column[x];
      out.data[o] = row[u] + (row[u + 1] - row[u]) * right[x];
    }
  }
  return out;
}

function squareFilter(src: Float32Array, w: number, h: number, r: number, pick: (a: number, b: number) => number) {
  const mid = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let best = src[y * w + x];
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) best = pick(best, src[y * w + k]);
      mid[y * w + x] = best;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let best = mid[y * w + x];
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) best = pick(best, mid[k * w + x]);
      out[y * w + x] = best;
    }
  }
  return out;
}

/** Raise every dark island to the darkest tone on its best way out to the border. */
function floodIslands(src: Float32Array, w: number, h: number): Float32Array {
  const level = new Float32Array(src.length).fill(-1);
  const buckets: number[][] = Array.from({ length: 256 }, () => []);
  const slot = (v: number) => Math.min(255, Math.max(0, Math.floor(v)));
  const seed = (i: number) => {
    if (level[i] >= 0) return;
    level[i] = src[i];
    buckets[slot(src[i])].push(i);
  };
  for (let x = 0; x < w; x++) {
    seed(x);
    seed((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    seed(y * w);
    seed(y * w + w - 1);
  }
  for (let b = 0; b < 256; b++) {
    const bucket = buckets[b];
    for (let k = 0; k < bucket.length; k++) {
      const i = bucket[k];
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= src.length || level[j] >= 0) continue;
        level[j] = Math.max(level[i], src[j]);
        buckets[Math.max(b, slot(level[j]))].push(j);
      }
    }
  }
  return level;
}

/** How much darker than the paper a full stroke is. */
function inkContrast(depth: Field): number | "empty" | "busy" {
  const n = depth.data.length;
  const histogram = new Int32Array(256);
  for (let i = 0; i < n; i++) histogram[Math.min(255, Math.max(0, depth.data[i] | 0))]++;
  const valueAt = (fromTop: number, floor = 0) => {
    let seen = 0;
    for (let v = 255; v >= floor; v--) if ((seen += histogram[v]) >= fromTop) return v;
    return floor;
  };
  const strongest = valueAt(Math.max(20, n * 0.0008));
  if (strongest < 28) return "empty";
  const floor = Math.round(strongest * 0.6);
  let ink = 0;
  for (let v = floor; v < 256; v++) ink += histogram[v];
  // Ink stands apart from its paper, however much of the paper it fills. In a photo of anything else the tones run on.
  const noise = valueAt(ink + (n - ink) * 0.2);
  if (strongest < noise * 3) return "busy";
  // Typical stroke rather than the darkest spot: the median of what is clearly ink.
  return valueAt(ink / 2, floor);
}

/** Widths as shares of the longer side of the photo. Anything as large as MARK and as dark as the ink was drawn, */
const MARK = 0.016;
/** and so was a round spot of this width. On a sheet of letter paper that is about 2 mm, more than a grain of dust has. */
const SPOT = 0.0075;
/** In pixels. A spot any narrower is mostly blurred edge, and may as well be noise. */
const LEAST_SPOT = 8;
/** A round spot fills this much of the square around it. A hair does not. */
const ROUND = 0.6;

/** Finds the real strokes and returns the box around them; everything else in that box is set to 0. */
function keepInk(cover: Field): Box | "empty" | "busy" {
  const { width, height, data } = cover;
  const blobs = components(width, height, (i) => data[i] > 0.36, true);
  const peak = new Float32Array(blobs.areas.length);
  for (let i = 0; i < data.length; i++) if (data[i] > peak[blobs.labels[i]]) peak[blobs.labels[i]] = data[i];
  const strong = blobs.areas.map((a, id) => (id > 0 && peak[id] > 0.62 ? a : 0));
  const largest = Math.max(...strong);
  if (largest < 12) return "empty";
  const total = strong.reduce((a, b) => a + b, 0);
  const atEdge = (id: number) => {
    const b = blobs.boxes[id];
    return b.x0 <= 1 || b.y0 <= 1 || b.x1 >= width - 2 || b.y1 >= height - 2;
  };
  const inner = strong.reduce((a, area, id) => a + (area && !atEdge(id) ? area : 0), 0);
  const side = Math.max(width, height);
  // Beside a large filled shape a dot is next to nothing, but still far bigger and darker than dust.
  const wasDrawn = (area: number, id: number) => {
    const { x0, y0, x1, y1 } = blobs.boxes[id];
    const isRound = area >= ROUND * (Math.max(x1 - x0, y1 - y0) + 1) ** 2;
    const spot = (Math.PI / 4) * Math.max(LEAST_SPOT, SPOT * side) ** 2;
    return peak[id] > 0.85 && (area >= (MARK * side) ** 2 || (isRound && area >= spot));
  };
  const keep = strong.map((area, id) => {
    if (area < Math.max(8, largest * 0.012) && !wasDrawn(area, id)) return false;
    // Table edges, fingers and page borders run off the photo; the drawing usually does not.
    return !(atEdge(id) && inner > total * 0.15);
  });
  // Dozens of pieces with no main one: foliage, print, texture.
  if (largest < total * 0.2 && keep.filter(Boolean).length > 40) return "busy";

  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  keep.forEach((k, id) => {
    if (!k) return;
    const b = blobs.boxes[id];
    x0 = Math.min(x0, b.x0);
    y0 = Math.min(y0, b.y0);
    x1 = Math.max(x1, b.x1);
    y1 = Math.max(y1, b.y1);
  });
  if (x1 < 0) return "empty";

  // Keep the soft rim around each stroke, it carries the sub-pixel position of the edge.
  const labels = blobs.labels;
  for (let y = Math.max(0, y0 - 4); y <= Math.min(height - 1, y1 + 4); y++) {
    for (let x = Math.max(0, x0 - 4), i = y * width + x; x <= Math.min(width - 1, x1 + 4); x++, i++) {
      if (labels[i]) {
        if (!keep[labels[i]]) data[i] = 0;
        continue;
      }
      if (data[i] <= 0) {
        data[i] = 0;
        continue;
      }
      let near = false;
      for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1) && !near; v++) {
        for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) if (keep[labels[v * width + u]]) near = true;
      }
      if (!near) data[i] = 0;
    }
  }
  return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}
