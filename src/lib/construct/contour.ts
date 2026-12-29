/** Fields -> evenly spaced outlines. */
import { dist } from "./geometry";
import { num } from "./path";
import type { Field } from "./raster";
import type { Box, Pt } from "./types";

/** Positive for loops that run clockwise on screen, i.e. outer boundaries. */
export function signedArea(points: Pt[]): number {
  let sum = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    sum += points[j].x * points[i].y - points[i].x * points[j].y;
  }
  return sum / 2;
}

export function pathLength(points: Pt[], closed: boolean): number {
  let sum = closed && points.length > 1 ? dist(points[points.length - 1], points[0]) : 0;
  for (let i = 1; i < points.length; i++) sum += dist(points[i - 1], points[i]);
  return sum;
}

export function boundsOf(paths: Pt[][], pad = 0): Box {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const path of paths) {
    for (const p of path) {
      if (p.x < x0) x0 = p.x;
      if (p.x > x1) x1 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.y > y1) y1 = p.y;
    }
  }
  if (x0 > x1) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: x0 - pad, y: y0 - pad, width: x1 - x0 + 2 * pad, height: y1 - y0 + 2 * pad };
}

export const polylineData = (points: Pt[], closed: boolean) =>
  points.map((p, i) => `${i ? "L" : "M"}${num(p.x)} ${num(p.y)}`).join("") + (closed ? "Z" : "");

/**
 * Marching squares. Every loop keeps the filled side (value > level) on its
 * right as seen on screen, so outer boundaries have positive signed area and
 * holes negative. Values beyond the field's border count as 0.
 */
export function traceContours(field: Field, level: number): Pt[][] {
  const { width: w, height: h, data } = field;
  const stride = w + 2;
  const count = stride * (h + 2);
  const at = (gx: number, gy: number) => (gx < 1 || gy < 1 || gx > w || gy > h ? 0 : data[(gy - 1) * w + gx - 1]);
  // Crossings are named after the grid edge they lie on: horizontal edges first, then vertical.
  const next = new Int32Array(count * 2).fill(-1);
  const starts: number[] = [];
  const link = (from: number, to: number) => {
    next[from] = to;
    starts.push(from);
  };

  for (let gy = 0; gy <= h; gy++) {
    let a = at(0, gy);
    let d = at(0, gy + 1);
    for (let gx = 0; gx <= w; gx++) {
      const b = at(gx + 1, gy);
      const c = at(gx + 1, gy + 1);
      const code = (a > level ? 1 : 0) | (b > level ? 2 : 0) | (c > level ? 4 : 0) | (d > level ? 8 : 0);
      if (code !== 0 && code !== 15) {
        const cell = gy * stride + gx;
        const top = cell;
        const bottom = cell + stride;
        const left = count + cell;
        const right = count + cell + 1;
        const joined = (a + b + c + d) / 4 > level;
        switch (code) {
          case 1: link(top, left); break;
          case 2: link(right, top); break;
          case 3: link(right, left); break;
          case 4: link(bottom, right); break;
          case 5:
            if (joined) { link(top, right); link(bottom, left); }
            else { link(top, left); link(bottom, right); }
            break;
          case 6: link(bottom, top); break;
          case 7: link(bottom, left); break;
          case 8: link(left, bottom); break;
          case 9: link(top, bottom); break;
          case 10:
            if (joined) { link(left, top); link(right, bottom); }
            else { link(right, top); link(left, bottom); }
            break;
          case 11: link(right, bottom); break;
          case 12: link(left, right); break;
          case 13: link(top, right); break;
          case 14: link(left, top); break;
        }
      }
      a = b;
      d = c;
    }
  }

  const position = (id: number): Pt => {
    const vertical = id >= count;
    const cell = vertical ? id - count : id;
    const gx = cell % stride;
    const gy = (cell - gx) / stride;
    const v0 = at(gx, gy);
    const v1 = vertical ? at(gx, gy + 1) : at(gx + 1, gy);
    const t = (level - v0) / (v1 - v0);
    // Grid node (gx, gy) is the centre of pixel (gx - 1, gy - 1).
    return { x: gx - 0.5 + (vertical ? 0 : t), y: gy - 0.5 + (vertical ? t : 0) };
  };

  const loops: Pt[][] = [];
  for (const start of starts) {
    if (next[start] < 0) continue;
    const loop: Pt[] = [];
    for (let id = start; next[id] >= 0; ) {
      loop.push(position(id));
      const following = next[id];
      next[id] = -1;
      id = following;
    }
    if (loop.length > 2) loops.push(loop);
  }
  return loops;
}

/**
 * Evenly spaced points along a path. For mirrored artwork pass `axisX`: loops
 * then start exactly on the axis (or at their top), which makes the two halves
 * sample at mirrored positions.
 */
export function resamplePath(points: Pt[], closed: boolean, step: number, axisX?: number): Pt[] {
  let line = points;
  if (closed) {
    if (axisX !== undefined) line = startOnAxis(points, axisX);
    line = [...line, line[0]];
  }
  const total = pathLength(line, false);
  const pieces = Math.max(closed ? 8 : 1, Math.round(total / step));
  const out: Pt[] = [];
  let travelled = 0;
  let k = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const length = dist(a, b);
    while (k < pieces && (k * total) / pieces <= travelled + length) {
      const t = length > 0 ? ((k * total) / pieces - travelled) / length : 0;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      k++;
    }
    travelled += length;
  }
  while (out.length < pieces) out.push({ ...line[line.length - 1] });
  if (!closed) out.push({ ...line[line.length - 1] });
  return out;
}

function startOnAxis(points: Pt[], axisX: number): Pt[] {
  let best = -1;
  let crossing: Pt | null = null;
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length];
    if (a.x > axisX === b.x > axisX) return;
    const y = a.y + ((b.y - a.y) * (axisX - a.x)) / (b.x - a.x);
    if (crossing && crossing.y <= y) return;
    crossing = { x: axisX, y };
    best = i;
  });
  if (crossing) return [crossing, ...points.slice(best + 1), ...points.slice(0, best + 1)];
  const top = points.reduce((t, p, i) => (p.y < points[t].y ? i : t), 0);
  return [...points.slice(top), ...points.slice(0, top)];
}

/** Weights that evaluate a local parabola fit at offset 0 of the window [-before, after]. */
function parabolaWeights(before: number, after: number, sigma: number): number[] {
  const s = [0, 0, 0, 0, 0];
  const offsets = Array.from({ length: before + after + 1 }, (_, i) => i - before);
  const g = offsets.map((k) => Math.exp((-k * k) / (2 * sigma * sigma)));
  offsets.forEach((k, i) => s.forEach((_, p) => (s[p] += g[i] * k ** p)));
  // First row of the inverse of the 3 x 3 normal matrix [[s0 s1 s2] [s1 s2 s3] [s2 s3 s4]].
  const c0 = s[2] * s[4] - s[3] * s[3];
  const c1 = s[2] * s[3] - s[1] * s[4];
  const c2 = s[1] * s[3] - s[2] * s[2];
  const det = s[0] * c0 + s[1] * c1 + s[2] * c2;
  if (Math.abs(det) < 1e-9) return offsets.map((k) => (k === 0 ? 1 : 0));
  return offsets.map((k, i) => (g[i] * (c0 + c1 * k + c2 * k * k)) / det);
}

/**
 * Smooth an evenly spaced path by local parabola fits, `reach` points each way.
 * Unlike plain averaging this neither shrinks curves nor pulls in open ends.
 * Points that would move further than `limit` stay put: those are real corners.
 */
export function smoothPath(points: Pt[], closed: boolean, reach: number, limit = Infinity): Pt[] {
  const n = points.length;
  const r = Math.min(reach, closed ? Math.floor((n - 1) / 2) : n - 1);
  if (r < 2) return points;
  const cache = new Map<number, number[]>();
  return points.map((p, i) => {
    const before = closed ? r : Math.min(r, i);
    const after = closed ? r : Math.min(r, n - 1 - i);
    const key = before * 4096 + after;
    let weights = cache.get(key);
    if (!weights) cache.set(key, (weights = parabolaWeights(before, after, reach / 2)));
    let x = 0;
    let y = 0;
    for (let k = 0; k < weights.length; k++) {
      const q = points[(i - before + k + n) % n];
      x += q.x * weights[k];
      y += q.y * weights[k];
    }
    return Math.hypot(x - p.x, y - p.y) > limit ? p : { x, y };
  });
}
