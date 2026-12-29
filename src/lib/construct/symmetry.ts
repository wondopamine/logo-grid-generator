/** Left-right mirror symmetry: finding the axis, judging it, and making it exact. */
import { makeField, sampleField, type Field } from "./raster";
import type { Pt } from "./types";

export interface MirrorAxis {
  /** Pixel columns x and `sum - x` mirror each other, so mirroring never needs interpolation. */
  sum: number;
  /** Overlap of the shape with its mirror image, 0..1. */
  score: number;
}

/** The axis lies at this x, in pixel coordinates. */
export const axisX = (axis: MirrorAxis) => (axis.sum + 1) / 2;

/** Best vertical axis for the area where `field` exceeds `level`. */
export function findAxis(field: Field, level: number): MirrorAxis {
  const { width, height, data } = field;
  let x0 = width;
  let x1 = -1;
  let y0 = height;
  let y1 = -1;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (data[i] <= level) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return { sum: width - 1, score: 0 };

  /** Overlap about `sum`, looking at every `skip`-th pixel both ways. */
  const overlap = (sum: number, skip: number): number => {
    let both = 0;
    let either = 0;
    for (let y = y0; y <= y1; y += skip) {
      const o = y * width;
      for (let x = Math.min(x0, sum - x1); x * 2 <= sum; x += skip) {
        const left = x >= x0 && x <= x1 && data[o + x] > level;
        const m = sum - x;
        const right = m >= x0 && m <= x1 && data[o + m] > level;
        if (left && right) both++;
        if (left || right) either++;
      }
    }
    return either ? both / either : 0;
  };

  const middle = x0 + x1;
  const range = Math.round((x1 - x0) * 0.24);
  const search = (centre: number, span: number, step: number, skip: number): MirrorAxis => {
    let best = { sum: centre, score: -1 };
    for (let d = -span; d <= span; d += step) {
      const score = overlap(centre + d, skip);
      // Prefer the middle of the artwork when several axes do equally well.
      if (score > best.score + 1e-4 || (score > best.score - 1e-4 && Math.abs(centre + d - middle) < Math.abs(best.sum - middle))) {
        best = { sum: centre + d, score };
      }
    }
    return best;
  };
  const skip = Math.max(1, Math.round((x1 - x0) / 150));
  const coarse = search(middle, range - (range % skip), skip, skip);
  const fine = search(coarse.sum, skip * 2, 1, Math.max(1, skip >> 1));
  return { sum: fine.sum, score: overlap(fine.sum, 1) };
}

/** The small turn about (x, y), in radians, that stands a leaning shape upright. */
export interface Tilt {
  angle: number;
  x: number;
  y: number;
}

const MAX_TILT = (7 * Math.PI) / 180;

/**
 * How far a drawing leans. A mirror-symmetric shape keeps its axis through its
 * centroid, so only the angle has to be searched. Zero unless leaning clearly fits better.
 */
export function findTilt(distance: Field): Tilt {
  const { width, height, data } = distance;
  const points: Pt[] = [];
  let inside = 0;
  for (const v of data) if (v > 0) inside++;
  const skip = Math.max(1, Math.round(Math.sqrt(inside / 3000)));
  for (let y = 0; y < height; y += skip) {
    for (let x = 0; x < width; x += skip) if (data[y * width + x] > 0) points.push({ x: x + 0.5, y: y + 0.5 });
  }
  if (points.length === 0) return { angle: 0, x: 0, y: 0 };
  const cx = points.reduce((s, p) => s + p.x, 0) / points.length;
  const cy = points.reduce((s, p) => s + p.y, 0) / points.length;
  let best = 0;
  let most = -Infinity;
  const STEPS = 14;
  for (let k = -STEPS; k <= STEPS; k++) {
    const angle = (k / STEPS) * MAX_TILT;
    // Reflection in the line through the centroid that leans by `angle`.
    const c = -Math.cos(2 * angle);
    const s = -Math.sin(2 * angle);
    let hits = 0;
    for (const p of points) {
      const dx = p.x - cx;
      const dy = p.y - cy;
      const x = Math.floor(cx + c * dx + s * dy);
      const y = Math.floor(cy + s * dx - c * dy);
      if (x >= 0 && y >= 0 && x < width && y < height && data[y * width + x] > 0) hits++;
    }
    const score = hits / points.length - Math.abs(k) * 0.0015;
    if (score <= most) continue;
    most = score;
    best = angle;
  }
  return { angle: -best, x: cx, y: cy };
}

/** Where a point of the leaning drawing ends up once the drawing stands upright. */
export function upright(p: Pt, { angle, x, y }: Tilt): Pt {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: x + c * (p.x - x) - s * (p.y - y), y: y + s * (p.x - x) + c * (p.y - y) };
}

export function uprightField(field: Field, tilt: Tilt): Field {
  if (tilt.angle === 0) return field;
  const out = makeField(field.width, field.height);
  const back = { ...tilt, angle: -tilt.angle };
  for (let y = 0, i = 0; y < field.height; y++) {
    for (let x = 0; x < field.width; x++, i++) {
      const p = upright({ x: x + 0.5, y: y + 0.5 }, back);
      out.data[i] = sampleField(field, p.x, p.y);
    }
  }
  return out;
}

/** Average a signed distance field (positive inside) with its mirror image. */
export function symmetrize(distance: Field, axis: MirrorAxis): Field {
  const { width, height, data } = distance;
  const far = -width - height;
  const out = makeField(width, height);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const m = axis.sum - x;
      out.data[i] = (data[i] + (m >= 0 && m < width ? data[y * width + m] : far)) / 2;
    }
  }
  return out;
}

/**
 * How far the outline strays from its own mirror image, over the calmest `share`
 * of it. A shaky hand strays a little everywhere; a leaf or a bite strays a lot somewhere.
 */
export function mirrorStray(distance: Field, outline: Pt[], axis: MirrorAxis, share: number): number {
  const gaps = outline.map((p) => Math.abs(sampleField(distance, axis.sum + 1 - p.x, p.y))).sort((a, b) => a - b);
  return gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * share))] ?? 0;
}
