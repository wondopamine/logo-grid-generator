/** Test helper: turns models into pixels so the pipeline can be checked against known geometry. */
import { sampleLoop } from "./path";
import type { LogoModel, Pt, RasterImage } from "./types";

type Rgb = [number, number, number];

const hex = (c: string): Rgb => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as Rgb;

/** Small deterministic random source, 0..1. */
export function seeded(seed: number) {
  let s = seed % 2147483647 || 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

function blend(img: RasterImage, i: number, color: Rgb, a: number) {
  if (a <= 0) return;
  const d = img.data;
  const back = d[i + 3] / 255;
  const out = a + back * (1 - a);
  for (let c = 0; c < 3; c++) d[i + c] = Math.round((color[c] * a + d[i + c] * back * (1 - a)) / out);
  d[i + 3] = Math.round(out * 255);
}

/** Antialiased even-odd polygon fill. Points are in pixels. */
function fillPolygons(img: RasterImage, polygons: Pt[][], color: Rgb) {
  const SUB = 8;
  const cover = new Float32Array(img.width + 1);
  for (let y = 0; y < img.height; y++) {
    cover.fill(0);
    for (let s = 0; s < SUB; s++) {
      const sy = y + (s + 0.5) / SUB;
      const xs: number[] = [];
      for (const poly of polygons) {
        for (let i = 0; i < poly.length; i++) {
          const a = poly[i];
          const b = poly[(i + 1) % poly.length];
          if (a.y <= sy === b.y <= sy) continue;
          xs.push(a.x + ((sy - a.y) / (b.y - a.y)) * (b.x - a.x));
        }
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const x0 = Math.max(0, xs[k]);
        const x1 = Math.min(img.width, xs[k + 1]);
        for (let x = Math.floor(x0); x < x1; x++) cover[x] += (Math.min(x + 1, x1) - Math.max(x, x0)) / SUB;
      }
    }
    for (let x = 0; x < img.width; x++) blend(img, (y * img.width + x) * 4, color, Math.min(1, cover[x]));
  }
}

/** Antialiased round-capped polyline. */
export function strokePolyline(img: RasterImage, points: Pt[], closed: boolean, width: number, color: Rgb, alpha = 1) {
  const reach = width / 2 + 1;
  const best = new Map<number, number>();
  const n = closed ? points.length : points.length - 1;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy || 1;
    for (let y = Math.max(0, Math.floor(Math.min(a.y, b.y) - reach)); y <= Math.min(img.height - 1, Math.max(a.y, b.y) + reach); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(a.x, b.x) - reach)); x <= Math.min(img.width - 1, Math.max(a.x, b.x) + reach); x++) {
        const px = x + 0.5 - a.x;
        const py = y + 0.5 - a.y;
        const t = Math.min(1, Math.max(0, (px * dx + py * dy) / l2));
        const d = Math.hypot(px - t * dx, py - t * dy);
        const c = Math.min(1, Math.max(0, width / 2 + 0.5 - d));
        const key = y * img.width + x;
        if (c > (best.get(key) ?? 0)) best.set(key, c);
      }
    }
  }
  for (const [key, c] of best) blend(img, key * 4, color, c * alpha);
}

export function blank(size: number, background: string | null): RasterImage {
  const data = new Uint8ClampedArray(size * size * 4);
  if (background) {
    const [r, g, b] = hex(background);
    for (let i = 0; i < data.length; i += 4) data.set([r, g, b, 255], i);
  }
  return { width: size, height: size, data };
}

/** The finished logo as pixels. The 1000-unit artboard maps onto `size` pixels. */
export function rasterize(model: LogoModel, size = 1000, background: string | null = null): RasterImage {
  const img = blank(size, background);
  const k = size / 1000;
  const px = (p: Pt) => ({ x: p.x * k, y: p.y * k });
  for (const layer of model.layers) {
    const paths = layer.loops.map((loop) => sampleLoop(model, loop, 1).map(px));
    if (layer.mode === "fill") fillPolygons(img, paths, hex(layer.color));
    else layer.loops.forEach((loop, i) => strokePolyline(img, paths[i], loop.closed, layer.strokeWidth * k, hex(layer.color)));
  }
  return img;
}

export interface SketchOptions {
  size?: number;
  /** Pen width in artboard units. */
  pen?: number;
  /** Amplitude of the slow hand wobble, in artboard units. */
  wobble?: number;
  /** Units left open where each loop starts and ends. Negative overshoots. */
  gap?: number;
  seed?: number;
}

/** Someone drawing the logo's outline (or its strokes) by hand on unevenly lit paper. */
export function sketch(model: LogoModel, { size = 1000, pen = 7, wobble = 5, gap = 0, seed = 7 }: SketchOptions = {}): RasterImage {
  const random = seeded(seed);
  const img = blank(size, "#f0ece2");
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const shade = 1 - 0.22 * ((x + y) / (2 * size)) + (random() - 0.5) * 0.04;
      for (let c = 0; c < 3; c++) img.data[i + c] = Math.min(255, img.data[i + c] * shade);
    }
  }
  const k = size / 1000;
  for (const layer of model.layers) {
    for (const loop of layer.loops) {
      const phases = Array.from({ length: 6 }, () => random() * Math.PI * 2);
      const clean = sampleLoop(model, loop, 3);
      let length = 0;
      let points = clean.map((p, i) => {
        if (i) length += Math.hypot(p.x - clean[i - 1].x, p.y - clean[i - 1].y);
        const w = (o: number) =>
          (Math.sin(length / 47 + phases[o]) + 0.7 * Math.sin(length / 109 + phases[o + 1]) + 0.35 * Math.sin(length / 19 + phases[o + 2])) / 2.05;
        return { x: (p.x + wobble * w(0)) * k, y: (p.y + wobble * w(3)) * k };
      });
      if (loop.closed) {
        const drop = Math.round(Math.abs(gap) / 3);
        points = gap > 0 ? points.slice(0, points.length - drop) : [...points, ...points.slice(0, drop + 1)];
      }
      strokePolyline(img, points, loop.closed && gap === 0, pen * k, [42, 42, 48], 0.9);
    }
  }
  return img;
}
