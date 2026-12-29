/** Pixel-level building blocks for the tracer: resampling, blurring, labelling, distances. */
import type { Box, RasterImage } from "./types";

/** One number per pixel. Sample (x, y) sits at the pixel centre (x + 0.5, y + 0.5). */
export interface Field {
  width: number;
  height: number;
  data: Float32Array;
}

/** Interleaved RGBA, 0..255, colours premultiplied by alpha so that edge pixels are straight mixes. */
export interface Pixels {
  width: number;
  height: number;
  data: Float32Array;
}

export const makeField = (width: number, height: number): Field => ({
  width,
  height,
  data: new Float32Array(width * height),
});

/**
 * Crop and shrink by averaging whole areas. Output pixel (u, v) covers the
 * source square of side `step` whose corner is (x0 + u * step, y0 + v * step).
 */
export function shrinkImage(image: RasterImage, crop: Box, step: number): Pixels {
  const src = image.data;
  const width = Math.max(1, Math.ceil(crop.width / step - 1e-6));
  const height = Math.max(1, Math.ceil(crop.height / step - 1e-6));
  const data = new Float32Array(width * height * 4);
  if (step === 1) {
    for (let y = 0, o = 0; y < height; y++) {
      let i = ((y + crop.y) * image.width + crop.x) * 4;
      for (let x = 0; x < width; x++, i += 4, o += 4) {
        const a = src[i + 3];
        const k = a / 255;
        data[o] = src[i] * k;
        data[o + 1] = src[i + 1] * k;
        data[o + 2] = src[i + 2] * k;
        data[o + 3] = a;
      }
    }
    return { width, height, data };
  }

  const xEnd = Math.min(image.width, crop.x + crop.width);
  const yEnd = Math.min(image.height, crop.y + crop.height);
  // Each source column feeds one output column, or two when it straddles a boundary.
  const column = new Int32Array(xEnd - crop.x);
  const share = new Float32Array(xEnd - crop.x);
  for (let x = crop.x; x < xEnd; x++) {
    const u = Math.floor((x - crop.x) / step + 1e-9);
    column[x - crop.x] = u;
    share[x - crop.x] = Math.min(1, crop.x + (u + 1) * step - x);
  }
  const row = new Float32Array((width + 1) * 4);
  const weightX = new Float32Array(width + 1);
  for (let x = 0; x < column.length; x++) {
    weightX[column[x]] += share[x];
    weightX[column[x] + 1] += 1 - share[x];
  }
  const weightY = new Float32Array(height);
  for (let y = crop.y; y < yEnd; y++) {
    row.fill(0);
    let i = (y * image.width + crop.x) * 4;
    for (let x = 0; x < column.length; x++, i += 4) {
      const a = src[i + 3];
      const o = column[x] * 4;
      const s = share[x];
      const k = (s * a) / 255;
      row[o] += src[i] * k;
      row[o + 1] += src[i + 1] * k;
      row[o + 2] += src[i + 2] * k;
      row[o + 3] += a * s;
      if (s < 1) {
        const r = ((1 - s) * a) / 255;
        row[o + 4] += src[i] * r;
        row[o + 5] += src[i + 1] * r;
        row[o + 6] += src[i + 2] * r;
        row[o + 7] += a * (1 - s);
      }
    }
    const v = Math.floor((y - crop.y) / step + 1e-9);
    const s = Math.min(1, crop.y + (v + 1) * step - y);
    for (const [line, w] of [[v, s], [v + 1, 1 - s]] as const) {
      if (w <= 1e-6 || line >= height) continue;
      weightY[line] += w;
      const base = line * width * 4;
      for (let o = 0; o < width * 4; o++) data[base + o] += row[o] * w;
    }
  }
  for (let v = 0, o = 0; v < height; v++) {
    for (let u = 0; u < width; u++, o += 4) {
      const w = weightX[u] * weightY[v] || 1;
      data[o] /= w;
      data[o + 1] /= w;
      data[o + 2] /= w;
      data[o + 3] /= w;
    }
  }
  return { width, height, data };
}

const cubicBSpline = (t: number) => {
  const a = Math.abs(t);
  if (a < 1) return 2 / 3 - a * a + (a * a * a) / 2;
  return a < 2 ? (2 - a) ** 3 / 6 : 0;
};

/** Per output sample: the source samples it reads and how much of each. */
function taps(n: number, origin: number, scale: number) {
  const stretch = Math.max(1, 1 / scale);
  const count = Math.ceil(4 * stretch) + 1;
  const first = new Int32Array(n);
  const weight = new Float32Array(n * count);
  for (let u = 0; u < n; u++) {
    const s = origin + (u + 0.5) / scale - 0.5;
    first[u] = Math.ceil(s - 2 * stretch);
    let sum = 0;
    for (let k = 0; k < count; k++) sum += weight[u * count + k] = cubicBSpline((first[u] + k - s) / stretch);
    for (let k = 0; k < count; k++) weight[u * count + k] /= sum;
  }
  return { first, weight, count };
}

/**
 * Smoothly scale part of a field: `scale` output samples per source sample,
 * starting at source position (x0, y0). Reads 0 outside the source.
 */
export function resampleField(src: Field, x0: number, y0: number, width: number, height: number, scale: number): Field {
  const tx = taps(width, x0, scale);
  const ty = taps(height, y0, scale);
  const rowFrom = Math.max(0, ty.first[0]);
  const rowTo = Math.min(src.height, ty.first[height - 1] + ty.count);
  const mid = new Float32Array(width * Math.max(0, rowTo - rowFrom));
  for (let y = rowFrom; y < rowTo; y++) {
    const line = y * src.width;
    const o = (y - rowFrom) * width;
    for (let u = 0; u < width; u++) {
      let sum = 0;
      for (let k = 0, x = tx.first[u], w = u * tx.count; k < tx.count; k++, x++, w++) {
        if (x >= 0 && x < src.width) sum += src.data[line + x] * tx.weight[w];
      }
      mid[o + u] = sum;
    }
  }
  const out = makeField(width, height);
  for (let v = 0; v < height; v++) {
    const o = v * width;
    for (let k = 0; k < ty.count; k++) {
      const y = ty.first[v] + k;
      const w = ty.weight[v * ty.count + k];
      if (y < rowFrom || y >= rowTo || w === 0) continue;
      const i = (y - rowFrom) * width;
      for (let u = 0; u < width; u++) out.data[o + u] += mid[i + u] * w;
    }
  }
  return out;
}

/** Gaussian blur with edge pixels repeated outwards. */
export function blurField(src: Field, sigma: number): Field {
  const { width, height } = src;
  const reach = Math.max(1, Math.round(sigma * 2.3));
  const kernel = Array.from({ length: reach + 1 }, (_, i) => Math.exp((-i * i) / (2 * sigma * sigma)));
  const total = kernel[0] + 2 * kernel.slice(1).reduce((a, b) => a + b, 0);
  const mid = new Float32Array(width * height);
  const line = new Float32Array(width + 2 * reach);
  for (let y = 0; y < height; y++) {
    const o = y * width;
    line.set(src.data.subarray(o, o + width), reach);
    line.fill(src.data[o], 0, reach);
    line.fill(src.data[o + width - 1], reach + width);
    for (let x = 0; x < width; x++) {
      let sum = line[x + reach] * kernel[0];
      for (let k = 1; k <= reach; k++) sum += (line[x + reach - k] + line[x + reach + k]) * kernel[k];
      mid[o + x] = sum / total;
    }
  }
  const out = makeField(width, height);
  for (let y = 0; y < height; y++) {
    const o = y * width;
    for (let k = -reach; k <= reach; k++) {
      const i = Math.min(height - 1, Math.max(0, y + k)) * width;
      const w = kernel[Math.abs(k)] / total;
      for (let x = 0; x < width; x++) out.data[o + x] += mid[i + x] * w;
    }
  }
  return out;
}

export interface Components {
  /** 0 = not in the mask, otherwise 1-based component number. */
  labels: Int32Array;
  /** Indexed by component number; entry 0 is unused. */
  areas: number[];
  boxes: { x0: number; y0: number; x1: number; y1: number }[];
}

/** Connected components of the pixels where `inside(i)` holds. */
export function components(width: number, height: number, inside: (i: number) => boolean, eight: boolean): Components {
  const labels = new Int32Array(width * height);
  const queue = new Int32Array(width * height);
  const areas = [0];
  const boxes = [{ x0: 0, y0: 0, x1: 0, y1: 0 }];
  for (let start = 0; start < labels.length; start++) {
    if (labels[start] || !inside(start)) continue;
    const id = areas.length;
    const box = { x0: width, y0: height, x1: 0, y1: 0 };
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    labels[start] = id;
    while (head < tail) {
      const i = queue[head++];
      const x = i % width;
      const y = (i - x) / width;
      if (x < box.x0) box.x0 = x;
      if (x > box.x1) box.x1 = x;
      if (y < box.y0) box.y0 = y;
      if (y > box.y1) box.y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        if (y + dy < 0 || y + dy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if ((!eight && dx !== 0 && dy !== 0) || x + dx < 0 || x + dx >= width) continue;
          const j = i + dy * width + dx;
          if (labels[j] || !inside(j)) continue;
          labels[j] = id;
          queue[tail++] = j;
        }
      }
    }
    areas.push(tail);
    boxes.push(box);
  }
  return { labels, areas, boxes };
}

export interface Nearest {
  /** Squared distance in pixels to the nearest site. Infinity when there is none. */
  dist2: Float32Array;
  /** Index of that site, or -1. */
  site: Int32Array;
}

/** Exact Euclidean distance transform that also remembers which site is nearest. */
export function nearestSite(width: number, height: number, isSite: (i: number) => boolean): Nearest {
  const n = width * height;
  const FAR = 1e9;
  // Column pass: row of the nearest site above or below.
  const rowOf = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (isSite(i)) rowOf[i] = (i / width) | 0;
    else if (i >= width) rowOf[i] = rowOf[i - width];
  }
  for (let y = height - 2; y >= 0; y--) {
    for (let x = 0, i = y * width; x < width; x++, i++) {
      const below = rowOf[i + width];
      if (below > y && (rowOf[i] < 0 || below - y < y - rowOf[i])) rowOf[i] = below;
    }
  }
  // Row pass: lower envelope of the parabolas left by the column pass.
  const dist2 = new Float32Array(n);
  const site = new Int32Array(n);
  const peak = new Int32Array(width);
  const from = new Float64Array(width + 1);
  const g = new Float64Array(width);
  for (let y = 0; y < height; y++) {
    const o = y * width;
    let k = -1;
    for (let x = 0; x < width; x++) {
      const r = rowOf[o + x];
      if (r < 0) continue;
      g[x] = (r - y) * (r - y);
      let s = -FAR;
      while (k >= 0) {
        const p = peak[k];
        s = (g[x] + x * x - g[p] - p * p) / (2 * (x - p));
        if (s > from[k]) break;
        k--;
      }
      if (k < 0) s = -FAR;
      k++;
      peak[k] = x;
      from[k] = s;
    }
    if (k < 0) {
      dist2.fill(Infinity, o, o + width);
      site.fill(-1, o, o + width);
      continue;
    }
    const last = k;
    k = 0;
    for (let x = 0; x < width; x++) {
      while (k < last && from[k + 1] < x) k++;
      const p = peak[k];
      dist2[o + x] = (x - p) * (x - p) + g[p];
      site[o + x] = rowOf[o + p] * width + p;
    }
  }
  return { dist2, site };
}

/**
 * Distance to the 0.5 level of a coverage field, positive inside, in pixels.
 * Edge pixels carry their sub-pixel offset so the zero level stays accurate.
 */
export function signedDistance(cover: Field): Field {
  const { width, height, data } = cover;
  const out = makeField(width, height);
  const edge = new Uint8Array(data.length);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const here = data[i] >= 0.5;
      const left = x > 0 ? data[i - 1] : data[i];
      const right = x < width - 1 ? data[i + 1] : data[i];
      const up = y > 0 ? data[i - width] : data[i];
      const down = y < height - 1 ? data[i + width] : data[i];
      if (left >= 0.5 === here && right >= 0.5 === here && up >= 0.5 === here && down >= 0.5 === here) continue;
      edge[i] = 1;
      const slope = Math.max(0.35, Math.hypot(right - left, down - up) / 2);
      out.data[i] = Math.max(-0.75, Math.min(0.75, (data[i] - 0.5) / slope));
    }
  }
  const near = nearestSite(width, height, (i) => edge[i] === 1);
  for (let i = 0; i < data.length; i++) {
    if (edge[i]) continue;
    const s = near.site[i];
    const d = Math.sqrt(near.dist2[i]);
    out.data[i] = s < 0 ? (data[i] >= 0.5 ? 1e6 : -1e6) : (data[i] >= 0.5 ? d : -d) + out.data[s];
  }
  return out;
}

export const sampleField = (f: Field, x: number, y: number): number => {
  const sx = Math.min(f.width - 1.001, Math.max(0, x - 0.5));
  const sy = Math.min(f.height - 1.001, Math.max(0, y - 0.5));
  const ix = sx | 0;
  const iy = sy | 0;
  const fx = sx - ix;
  const fy = sy - iy;
  const i = iy * f.width + ix;
  const d = f.data;
  return (d[i] * (1 - fx) + d[i + 1] * fx) * (1 - fy) + (d[i + f.width] * (1 - fx) + d[i + f.width + 1] * fx) * fy;
};
