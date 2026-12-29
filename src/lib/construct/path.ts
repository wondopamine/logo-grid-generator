import { arcSpan, clamp, dist, nearestOnShape, segmentEnds, TAU } from "./geometry";
import type { Box, CircleShape, LogoModel, Loop, ModelLayer, Pt } from "./types";

export const num = (v: number) => {
  const rounded = Number(v.toFixed(3));
  return Object.is(rounded, -0) ? 0 : rounded;
};

const at = (c: CircleShape, a: number): Pt => ({ x: c.cx + c.r * Math.cos(a), y: c.cy + c.r * Math.sin(a) });
const xy = (p: Pt) => `${num(p.x)} ${num(p.y)}`;

/**
 * An SVG arc gives its circle only through its ends and radius. The closer it
 * is to a half turn, the further rounding those moves the centre: up to a
 * whole unit. So longer arcs are written in parts of at most a third of a turn.
 */
const LONGEST_ARC = TAU / 3 + 1e-6;

function arcPath(c: CircleShape, dir: 1 | -1, a0: number, span: number, parts: number, end: Pt): string {
  const r = num(c.r);
  let d = "";
  for (let k = 1; k <= parts; k++) d += `A${r} ${r} 0 0 ${dir > 0 ? 1 : 0} ${xy(k === parts ? end : at(c, a0 + (dir * span * k) / parts))}`;
  return d;
}

function segmentLength({ shapes }: LogoModel, loop: Loop, index: number): number {
  const { shape: id, dir } = loop.segments[index];
  const shape = shapes[id];
  const ends = segmentEnds(loop, index);
  if (shape.kind === "line") return ends ? dist(ends.from, ends.to) : 0;
  return shape.r * (ends ? arcSpan(shape, dir, ends.from, ends.to) : TAU);
}

/**
 * Whether an arc has to be drawn as a path of its own. Where a curve is tighter
 * than the pen, the inner edge of the stroke comes out on the far side, running
 * backwards, and renderers leave a hole there. Long lines on both sides of the
 * bend cover it. So do round ends, which only an open path has.
 */
function standsAlone(model: LogoModel, loop: Loop, index: number, pen: number): boolean {
  const n = loop.segments.length;
  const isTight = (i: number) => {
    const shape = model.shapes[loop.segments[i].shape];
    return shape.kind === "circle" && shape.r < pen;
  };
  if (!isTight(index)) return false;
  const beside = [index - 1, index + 1].map((i) => (loop.closed ? (i + n) % n : i)).filter((i) => i >= 0 && i < n);
  return beside.some((i) => isTight(i) || segmentLength(model, loop, i) < 2 * pen);
}

/**
 * SVG path data for one loop. Only M, L, A and Z are used, so arcs stay true arcs.
 * `pen` is half the width of the line it will be drawn with, 0 for a filled area.
 */
export function loopPath(model: LogoModel, loop: Loop, pen = 0): string {
  const { shapes } = model;
  const alone = loop.segments.map((_, i) => standsAlone(model, loop, i, pen));
  const close = loop.closed && !alone.includes(true) ? "Z" : "";
  if (loop.closed && loop.segments.length === 1) {
    const [{ shape, dir }] = loop.segments;
    const c = shapes[shape] as CircleShape;
    // Quarter turns, so that the points a designer finds on the circle are its extremes.
    return `M${xy(at(c, 0))}${arcPath(c, dir, 0, TAU, 4, at(c, 0))}${close}`;
  }

  let d = "";
  loop.segments.forEach((segment, i) => {
    const ends = segmentEnds(loop, i);
    if (!ends) return;
    if (!d || alone[i] || alone[i - 1]) d += `M${xy(ends.from)}`;
    const shape = shapes[segment.shape];
    if (shape.kind === "line") {
      d += `L${xy(ends.to)}`;
      return;
    }
    const span = arcSpan(shape, segment.dir, ends.from, ends.to);
    const a0 = Math.atan2(ends.from.y - shape.cy, ends.from.x - shape.cx);
    d += arcPath(shape, segment.dir, a0, span, Math.max(1, Math.ceil(span / LONGEST_ARC)), ends.to);
  });
  return d + close;
}

export function layerPath(model: LogoModel, layer: ModelLayer): string {
  return layer.loops.map((loop) => loopPath(model, loop, layer.mode === "stroke" ? layer.strokeWidth / 2 : 0)).join("");
}

/** Points along one segment, roughly `step` apart, including its start but not its end. */
export function sampleSegment(model: LogoModel, loop: Loop, index: number, step: number): Pt[] {
  const segment = loop.segments[index];
  const shape = model.shapes[segment.shape];
  const ends = segmentEnds(loop, index);
  if (shape.kind === "line") {
    if (!ends) return [];
    const n = Math.max(1, Math.ceil(dist(ends.from, ends.to) / step));
    return Array.from({ length: n }, (_, k) => ({
      x: ends.from.x + ((ends.to.x - ends.from.x) * k) / n,
      y: ends.from.y + ((ends.to.y - ends.from.y) * k) / n,
    }));
  }
  const a0 = ends ? Math.atan2(ends.from.y - shape.cy, ends.from.x - shape.cx) : 0;
  const span = ends ? arcSpan(shape, segment.dir, ends.from, ends.to) : TAU;
  const n = clamp(Math.ceil((span * shape.r) / step), 1, 4000);
  return Array.from({ length: n }, (_, k) => at(shape, a0 + (segment.dir * span * k) / n));
}

export function sampleLoop(model: LogoModel, loop: Loop, step = 2): Pt[] {
  const points = loop.segments.flatMap((_, i) => sampleSegment(model, loop, i, step));
  if (!loop.closed && loop.end) points.push(loop.end);
  return points;
}

/** Length of outline each shape carries, summed over every segment that uses it. */
export function shapeLengths(model: LogoModel): Record<string, number> {
  const lengths: Record<string, number> = {};
  for (const layer of model.layers) {
    for (const loop of layer.loops) {
      loop.segments.forEach((segment, i) => {
        lengths[segment.shape] = (lengths[segment.shape] ?? 0) + segmentLength(model, loop, i);
      });
    }
  }
  return lengths;
}

/** Bounding box of the finished artwork, stroke width included. */
export function modelBounds(model: LogoModel): Box {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = (p: Pt, pad: number) => {
    x0 = Math.min(x0, p.x - pad);
    y0 = Math.min(y0, p.y - pad);
    x1 = Math.max(x1, p.x + pad);
    y1 = Math.max(y1, p.y + pad);
  };
  for (const layer of model.layers) {
    const pad = layer.mode === "stroke" ? layer.strokeWidth / 2 : 0;
    for (const loop of layer.loops) {
      loop.segments.forEach((segment, i) => {
        const shape = model.shapes[segment.shape];
        const ends = segmentEnds(loop, i);
        if (ends) {
          add(ends.from, pad);
          add(ends.to, pad);
        }
        if (shape.kind !== "circle") return;
        // A circle's extremes only count where the arc actually passes through them.
        const span = ends ? arcSpan(shape, segment.dir, ends.from, ends.to) : TAU;
        for (let q = 0; q < 4; q++) {
          const p = at(shape, (q * Math.PI) / 2);
          if (!ends || arcSpan(shape, segment.dir, ends.from, p) <= span) add(p, pad);
        }
      });
    }
  }
  if (x0 > x1) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Largest distance from the source points to the segments that stand for them. */
export function maxDeviation(model: LogoModel, evidence: Record<string, Pt[][]>): number {
  let worst = 0;
  for (const layer of model.layers) {
    for (const loop of layer.loops) {
      loop.segments.forEach((segment, i) => {
        const shape = model.shapes[segment.shape];
        for (const p of evidence[loop.id]?.[i] ?? []) {
          worst = Math.max(worst, dist(p, nearestOnShape(shape, p)));
        }
      });
    }
  }
  return worst;
}
