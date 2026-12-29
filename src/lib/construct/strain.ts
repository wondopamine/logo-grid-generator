/** How much a change of shapes shows in the finished logo, compared with how much room there is for it. */
import { arcSpan, dist, nearestOnShape, segmentEnds, TAU } from "./geometry";
import { sampleSegment, shapeLengths } from "./path";
import type { LogoModel, Loop, Pt, Shape } from "./types";

/** A place on the outline that is watched while shapes move. */
export interface Probe {
  layer: number;
  loop: number;
  /** Segment for an edge, joint for a corner. */
  index: number;
  kind: "edge" | "corner" | "start" | "end";
  at: Pt;
  shapes: string[];
  /** Outline length it speaks for. */
  weight: number;
  /** Width of the stroke or gap it borders on, up to ROOM. A shift only shows in relation to this. */
  room: number;
}

/** Squared shifts, as shares of the room there was, summed over outline length. */
export interface Strain {
  sum: number;
  weight: number;
  /** Per shape: the typical share along the stretch it carries, or that of its worst corner. */
  byShape: Record<string, number>;
}

/** Beyond this a stroke or gap is simply "wide", in artboard units. */
export const ROOM = 100;
/** Detail finer than this is judged as if it were this wide. */
const FINE = 8;
const PROBES = 500;
/** Outline length that a corner or an open end stands for. */
export const CORNER_LENGTH = 12;

/** Which way is out of the logo at `p`, given that the filled side is on the same side of travel everywhere. */
function normalAt(shape: Shape, dir: 1 | -1, p: Pt): Pt {
  if (shape.kind === "line") return { x: Math.cos(shape.angle) * dir, y: Math.sin(shape.angle) * dir };
  return { x: ((p.x - shape.cx) / shape.r) * dir, y: ((p.y - shape.cy) / shape.r) * dir };
}

function segmentLength(model: LogoModel, loop: Loop, i: number): number {
  const segment = loop.segments[i];
  const shape = model.shapes[segment.shape];
  const ends = segmentEnds(loop, i);
  if (shape.kind === "line") return ends ? dist(ends.from, ends.to) : 0;
  return shape.r * (ends ? arcSpan(shape, segment.dir, ends.from, ends.to) : TAU);
}

export function probeOutline(model: LogoModel): Probe[] {
  const total = Object.values(shapeLengths(model)).reduce((a, b) => a + b, 0);
  const spacing = Math.max(4, total / PROBES);
  const edges: Probe[] = [];
  const normals: Pt[] = [];
  const points: Probe[] = [];
  model.layers.forEach((layer, l) =>
    layer.loops.forEach((loop, o) => {
      const place = { layer: l, loop: o };
      const n = loop.segments.length;
      loop.segments.forEach((segment, i) => {
        const samples = sampleSegment(model, loop, i, spacing);
        const weight = segmentLength(model, loop, i) / samples.length;
        for (const at of samples) {
          edges.push({ ...place, index: i, kind: "edge", at, shapes: [segment.shape], weight, room: ROOM });
          normals.push(normalAt(model.shapes[segment.shape], segment.dir, at));
        }
      });
      const point = (kind: Probe["kind"], index: number, at: Pt, shapes: string[]) =>
        points.push({ ...place, index, kind, at, shapes, weight: CORNER_LENGTH, room: ROOM });
      loop.joints.forEach((joint, i) => {
        if (joint.kind === "corner") point("corner", i, joint, [loop.segments[i].shape, loop.segments[(i + 1) % n].shape]);
      });
      if (loop.start) point("start", 0, loop.start, [loop.segments[0].shape]);
      if (loop.end) point("end", 0, loop.end, [loop.segments[n - 1].shape]);
    }),
  );
  // The largest circle that touches the outline here and still fits between here and a stretch facing it.
  edges.forEach((a, i) => {
    const n = normals[i];
    edges.forEach((b, j) => {
      const facing = n.x * normals[j].x + n.y * normals[j].y;
      // A pen line has no inside, so its direction of travel says nothing about which way it faces.
      if ((model.layers[b.layer].mode === "stroke" ? -Math.abs(facing) : facing) > -0.3) return;
      const dx = b.at.x - a.at.x;
      const dy = b.at.y - a.at.y;
      const height = Math.abs(dx * n.x + dy * n.y);
      const reach = dx * dx + dy * dy;
      if (reach > 0 && reach < a.room * height) a.room = reach / height;
    });
    a.room = Math.max(a.room, FINE);
  });
  return [...edges, ...points];
}

function distanceToSegment(model: LogoModel, loop: Loop, i: number, p: Pt): number {
  const segment = loop.segments[i];
  const shape = model.shapes[segment.shape];
  const ends = segmentEnds(loop, i);
  const foot = nearestOnShape(shape, p);
  if (!ends) return dist(p, foot);
  const { from, to } = ends;
  const within =
    shape.kind === "line"
      ? (foot.x - from.x) * (to.x - from.x) + (foot.y - from.y) * (to.y - from.y) >= 0 &&
        (foot.x - to.x) * (from.x - to.x) + (foot.y - to.y) * (from.y - to.y) >= 0
      : arcSpan(shape, segment.dir, from, foot) <= arcSpan(shape, segment.dir, from, to);
  return within ? dist(p, foot) : Math.min(dist(p, from), dist(p, to));
}

/** Distance from a probe to where the outline runs now. */
export function shiftOf(probe: Probe, model: LogoModel): number {
  const loop = model.layers[probe.layer].loops[probe.loop];
  if (probe.kind === "corner") return dist(probe.at, loop.joints[probe.index]);
  if (probe.kind !== "edge") return dist(probe.at, loop[probe.kind] ?? probe.at);
  const n = loop.segments.length;
  let best = distanceToSegment(model, loop, probe.index, probe.at);
  // Joints slide, so the outline here may now belong to a neighbour.
  if (n > 1 && (loop.closed || probe.index > 0)) best = Math.min(best, distanceToSegment(model, loop, (probe.index - 1 + n) % n, probe.at));
  if (n > 1 && (loop.closed || probe.index < n - 1)) best = Math.min(best, distanceToSegment(model, loop, (probe.index + 1) % n, probe.at));
  return best;
}

export function strainOf(probes: Probe[], model: LogoModel): Strain {
  const sums = new Map<string, { sum: number; weight: number; corner: number }>();
  let sum = 0;
  let weight = 0;
  for (const probe of probes) {
    const share = Math.min(1, shiftOf(probe, model) / probe.room);
    sum += probe.weight * share * share;
    weight += probe.weight;
    for (const id of probe.shapes) {
      const own = sums.get(id) ?? { sum: 0, weight: 0, corner: 0 };
      sums.set(id, own);
      if (probe.kind === "edge") {
        own.sum += probe.weight * share * share;
        own.weight += probe.weight;
      } else own.corner = Math.max(own.corner, share);
    }
  }
  const byShape: Record<string, number> = {};
  for (const [id, own] of sums) byShape[id] = Math.max(own.corner, Math.sqrt(own.sum / (own.weight || 1)));
  return { sum, weight, byShape };
}
