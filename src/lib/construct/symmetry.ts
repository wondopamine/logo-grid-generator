/** Left-right mirror symmetry: finding the axis, judging it, and making it exact. */
import { pathLength, traceContours } from "./contour";
import { components, makeField, sampleField, type Field } from "./raster";
import type { Pt, TracedPath } from "./types";

export interface MirrorAxis {
  /** Pixel columns x and `sum - x` mirror each other, so mirroring never needs interpolation. */
  sum: number;
  /** Overlap of the shape with its mirror image, 0..1. */
  score: number;
}

/** The axis lies at this x, in pixel coordinates. */
export const axisX = (axis: MirrorAxis) => (axis.sum + 1) / 2;

/** The half of a drawing that is kept when it is folded. The other one becomes its mirror image. */
export type Half = "left" | "right";

/** Everything below keeps the left half. The right one is the left one of the field seen in a mirror. */
function flipField({ width, height, data }: Field): Field {
  const out = makeField(width, height);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) out.data[i] = data[y * width + width - 1 - x];
  }
  return out;
}

const flipAxis = (axis: MirrorAxis, width: number): MirrorAxis => ({ ...axis, sum: 2 * (width - 1) - axis.sum });

interface Extent {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Null when nothing exceeds `level`. */
function extentOf({ width, height, data }: Field, level: number): Extent | null {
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
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/** Overlap about `sum`, looking at every `skip`-th pixel both ways. */
function overlap({ width, data }: Field, level: number, { x0, y0, x1, y1 }: Extent, sum: number, skip: number): number {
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
}

/** Best vertical axis for the area where `field` exceeds `level`. */
export function findAxis(field: Field, level: number): MirrorAxis {
  const extent = extentOf(field, level);
  if (!extent) return { sum: field.width - 1, score: 0 };
  const { x0, x1 } = extent;
  const middle = x0 + x1;
  const range = Math.round((x1 - x0) * 0.24);
  const search = (centre: number, span: number, step: number, skip: number): MirrorAxis => {
    let best = { sum: centre, score: -1 };
    for (let d = -span; d <= span; d += step) {
      const score = overlap(field, level, extent, centre + d, skip);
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
  return { sum: fine.sum, score: overlap(field, level, extent, fine.sum, 1) };
}

/** Halves of a run of ink or paper narrower than this share of the artwork are slivers. */
const SLIVER = 0.03;

/**
 * Rows in which a fold would leave a hair of ink or paper down the middle, the end of something
 * that lies on the other side, less those with a thin line or gap that belongs in the middle.
 */
function slivers({ width, data }: Field, level: number, { x0, y0, x1, y1 }: Extent, sum: number): number {
  const most = (x1 - x0) * SLIVER;
  const near = Math.floor(sum / 2);
  let rows = 0;
  for (let y = y0; y <= y1; y++) {
    const o = y * width;
    const ink = data[o + near] > level;
    let left = 1;
    while (left <= most && data[o + near - left] > level === ink) left++;
    if (left > most) continue;
    let right = 0;
    while (right <= 3 * left && near + right + 1 < width && data[o + near + right + 1] > level === ink) right++;
    rows += right > 3 * left ? 1 : -1;
  }
  return rows;
}

/**
 * Where to fold artwork that has no symmetry of its own: in the middle, unless `best` is
 * clearly the axis of its body, as with a cup whose handle sticks out on one side. A little
 * to the side of that if it saves a sliver. `layers` are the parts of `whole` by colour.
 */
export function foldAxis(whole: Field, layers: Field[], level: number, best: MirrorAxis, kept: Half): MirrorAxis {
  if (kept === "right") {
    const { width } = whole;
    return flipAxis(foldAxis(flipField(whole), layers.map(flipField), level, flipAxis(best, width), "left"), width);
  }
  const extent = extentOf(whole, level);
  if (!extent) return best;
  const { x0, x1 } = extent;
  const middle = x0 + x1;
  const body = best.score > 0.7 && best.score > overlap(whole, level, extent, middle, 1) + 0.08;
  const start = body ? best.sum : middle;
  let sum = start;
  let least = Infinity;
  // In half pixels. Less than a sliver, or making one wider would do as well as avoiding it.
  const reach = Math.round((x1 - x0) * SLIVER);
  for (let k = 0; k <= 2 * reach; k++) {
    const shift = k % 2 ? (k + 1) / 2 : -k / 2;
    const cost = Math.abs(shift) + layers.reduce((rows, layer) => rows + slivers(layer, level, extent, start + shift), 0);
    if (cost >= least) continue;
    least = cost;
    sum = start + shift;
  }
  return { sum, score: overlap(whole, level, extent, sum, 1) };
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

/** Two parts are no pair when one has more than this many times the area of the other. No hand draws two eyes that unequal. */
const PARTNER_AREA = 2;
/** Pixels around a part in which its distances are needed to find its edge. */
const RIM = 4;

/**
 * Does for small separate parts what `symmetrize` does for a large shape. A hand puts two eyes
 * further off than they are wide, and averaged in place they would vanish. So each part is
 * averaged with its partner first and then put halfway between the two. `distance` is positive
 * in the parts. Null when one has no partner within `reach`: this drawing is not symmetric.
 */
export function pairParts(distance: Field, axis: MirrorAxis, reach: number): Field | null {
  const { width, height, data } = distance;
  const { labels, areas, boxes } = components(width, height, (i) => data[i] > 0, true);
  const middles = areas.map(() => ({ x: 0, y: 0 }));
  labels.forEach((id, i) => {
    if (id === 0) return;
    middles[id].x += ((i % width) + 0.5) / areas[id];
    middles[id].y += (Math.floor(i / width) + 0.5) / areas[id];
  });
  const mirrored = (p: Pt): Pt => ({ x: axis.sum + 1 - p.x, y: p.y });
  const apart = (a: number, b: number) => Math.hypot(mirrored(middles[a]).x - middles[b].x, middles[a].y - middles[b].y);
  const ids = areas.map((_, id) => id).filter((id) => id > 0);
  const partners = areas.map((_, id) => ids.reduce((best, other) => (apart(id, other) < apart(id, best) ? other : best), id));
  const suits = (id: number) =>
    partners[partners[id]] === id && apart(id, partners[id]) <= reach && areas[id] <= PARTNER_AREA * areas[partners[id]] && areas[partners[id]] <= PARTNER_AREA * areas[id];
  if (!ids.every(suits)) return null;

  const out = makeField(width, height);
  out.data.fill(-width - height);
  for (const id of ids) {
    const [own, other] = [middles[id], middles[partners[id]]];
    const middle = { x: (own.x + mirrored(other).x) / 2, y: (own.y + other.y) / 2 };
    const size = [id, partners[id]].map((k) => boxes[k]);
    const w = Math.max(...size.map((b) => b.x1 - b.x0)) + RIM;
    const h = Math.max(...size.map((b) => b.y1 - b.y0)) + RIM;
    for (let y = Math.max(0, Math.floor(middle.y - h)); y <= Math.min(height - 1, middle.y + h); y++) {
      for (let x = Math.max(0, Math.floor(middle.x - w)); x <= Math.min(width - 1, middle.x + w); x++) {
        const [dx, dy] = [x + 0.5 - middle.x, y + 0.5 - middle.y];
        const v = (sampleField(distance, own.x + dx, own.y + dy) + sampleField(distance, other.x - dx, other.y + dy)) / 2;
        out.data[y * width + x] = Math.max(out.data[y * width + x], v);
      }
    }
  }
  return out;
}

/** Outlines of one half of a field and its mirror image. */
export function foldedContours(field: Field, level: number, axis: MirrorAxis, kept: Half): Pt[][] {
  if (kept === "left") return traceContours(reflectField(field, axis), level);
  const flipped = flipAxis(axis, field.width);
  // What was folded is its own mirror image, so all that is left to do is to move it back.
  const back = axisX(axis) - axisX(flipped);
  return traceContours(reflectField(flipField(field), flipped), level).map((loop) => loop.map((p) => ({ x: p.x + back, y: p.y })));
}

/** With less than this share of it in the half that is kept, a part belongs to the other one. */
const REMNANT = 0.25;

/** The same for small separate parts, given as coverage. None of them leaves just its rim behind. */
export function foldedParts(cover: Field, axis: MirrorAxis, kept: Half): Pt[][] {
  const { labels, areas } = components(cover.width, cover.height, (i) => cover.data[i] > 0, true);
  const share = new Float64Array(areas.length);
  labels.forEach((id, i) => {
    if (((i % cover.width) + 0.5 < axisX(axis)) === (kept === "left")) share[id] += 1 / areas[id];
  });
  const data = cover.data.map((v, i) => (share[labels[i]] < REMNANT ? 0 : v));
  return foldedContours({ ...cover, data }, 0.5, axis, kept);
}

/** The left half of a field and its mirror image. */
function reflectField({ width, height, data }: Field, axis: MirrorAxis): Field {
  const out = makeField(axis.sum + 1, height);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < out.width; x++, i++) out.data[i] = data[y * width + Math.min(x, axis.sum - x)];
  }
  return out;
}

/** The part of some lines on one side of `x` and its mirror image, joined where a line runs through the axis. Ends shorter than `least` are dropped. */
export function reflectLines(paths: TracedPath[], x: number, least: number, kept: Half): TracedPath[] {
  const mirrored = (points: Pt[]) => points.map((p) => ({ x: 2 * x - p.x, y: p.y })).reverse();
  // The mirror image has the right half on its left, and a folded drawing looks the same in a mirror.
  if (kept === "right") return reflectLines(paths.map((path) => ({ ...path, points: mirrored(path.points) })), x, least, "left");
  return paths.flatMap(({ points, closed }) =>
    leftPieces(points, closed, x).flatMap((piece): TracedPath[] => {
      if (pathLength(piece.points, piece.closed) < least) return [];
      const [starts, ends] = [piece.points[0].x === x, piece.points[piece.points.length - 1].x === x];
      const back = mirrored(piece.points);
      if (piece.closed || (!starts && !ends)) return [piece, { points: back, closed: piece.closed }];
      if (starts && ends) return [{ points: [...piece.points, ...back.slice(1, -1)], closed: true }];
      return [{ points: ends ? [...piece.points, ...back.slice(1)] : [...back, ...piece.points.slice(1)], closed: false }];
    }),
  );
}

/** What of a line lies left of `x`. Pieces that were cut end exactly on the axis. */
function leftPieces(points: Pt[], closed: boolean, x: number): TracedPath[] {
  const outside = points.findIndex((p) => p.x > x);
  if (outside < 0) return [{ points, closed }];
  const line = closed ? [...points.slice(outside), ...points.slice(0, outside + 1)] : points;
  const pieces: Pt[][] = [];
  let piece: Pt[] = [];
  line.forEach((p, i) => {
    const before = line[i - 1];
    if (i > 0 && p.x > x !== before.x > x) {
      const y = before.y + ((p.y - before.y) * (x - before.x)) / (p.x - before.x);
      piece.push({ x, y });
      if (p.x > x) {
        pieces.push(piece);
        piece = [];
      }
    }
    if (p.x <= x) piece.push(p);
  });
  if (piece.length > 1) pieces.push(piece);
  return pieces.map((part) => ({ points: part, closed: false }));
}

/**
 * How far the outline strays from its own mirror image, over the calmest `share`
 * of it. A shaky hand strays a little everywhere; a leaf or a bite strays a lot somewhere.
 */
export function mirrorStray(distance: Field, outline: Pt[], axis: MirrorAxis, share: number): number {
  const gaps = outline.map((p) => Math.abs(sampleField(distance, axis.sum + 1 - p.x, p.y))).sort((a, b) => a - b);
  return gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * share))] ?? 0;
}
