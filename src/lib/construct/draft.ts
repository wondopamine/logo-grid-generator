/**
 * A logo while it is being fitted: loops cut into stretches of the traced
 * outline, each standing for one shape. Shapes start as separate best fits;
 * `settle` pulls them into a construction whose joints close exactly.
 */
import { arcSpan, clamp, dist, distanceToShape, intersect, resolveJoint, TAU, tangentAt } from "./geometry";
import { relax, type PointPull, type Relation, type ValuePull } from "./relax";
import type { Course } from "./segment";
import { enforceMirror, jointRelations, lineSpans } from "./solver";
import type { CircleShape, Joint, LogoModel, Loop, ModelLayer, Pt, Shape } from "./types";

export interface Edge {
  shape: string;
  dir: 1 | -1;
  /** Samples of the strand's course. `to` may run past the end of a closed one. */
  from: number;
  to: number;
  /** Samples at either end that a blunted corner has spoilt. */
  lead: number;
  tail: number;
}

export interface Strand {
  id: string;
  layer: number;
  course: Course;
  edges: Edge[];
  /** joints[i] is between edges[i] and edges[i + 1]. */
  joints: Joint["kind"][];
  /** Joints whose shapes have to pass through the breakpoint itself, because they would meet too far away otherwise. */
  pins: ReadonlySet<number>;
  /** Where to put corners that would otherwise lie far beyond the drawn tip. */
  tips: ReadonlyMap<number, Pt>;
  /** Accepted distance from the outline, and how much of it near a corner is ignored. */
  tolerance: number;
  trim: number;
  /** Farthest a corner may lie from the blunted outline it completes. */
  reach: number;
}

export interface Draft {
  strands: Strand[];
  shapes: Record<string, Shape>;
  mirrorX: number | null;
  pairs: [string, string][];
  /** Equal radii, shared centres and the like, enforced on top of the joints. */
  extra: Relation[];
  /** Lines whose direction is settled. */
  level: Set<string>;
}

export const sampleAt = (course: Course, k: number): Pt => {
  const i = course.closed ? ((k % course.n) + course.n) % course.n : clamp(k, 0, course.n - 1);
  return { x: course.xs[i], y: course.ys[i] };
};

export const edgeLength = (strand: Strand, edge: Edge) => (edge.to - edge.from) * strand.course.step;

const isCircleLoop = (strand: Strand) => strand.course.closed && strand.edges.length === 1;

/** Samples an edge stands for, leaving out the rounded surroundings of corners. */
export function edgePoints(strand: Strand, index: number, most: number): Pt[] {
  const { edges, joints, course } = strand;
  const edge = edges[index];
  const n = edges.length;
  if (isCircleLoop(strand)) return pick(course, edge.from, edge.to - 1, most);
  const before = course.closed ? joints[(index - 1 + n) % n] : joints[index - 1];
  const cut = Math.round(strand.trim / course.step);
  const room = Math.floor((edge.to - edge.from - Math.max(edge.lead, cut) - Math.max(edge.tail, cut)) / 2);
  // Very short edges keep at least their middle half.
  const spare = Math.max(0, Math.ceil((edge.to - edge.from) / 4) - Math.max(0, room));
  const lo = edge.from + (before === "corner" ? Math.max(0, Math.max(edge.lead, cut) - spare) : 0);
  const hi = edge.to - (joints[index] === "corner" ? Math.max(0, Math.max(edge.tail, cut) - spare) : 0);
  return pick(course, lo, hi, most);
}

function pick(course: Course, lo: number, hi: number, most: number): Pt[] {
  const count = clamp(hi - lo + 1, 2, most);
  return Array.from({ length: count }, (_, k) => sampleAt(course, Math.round(lo + ((hi - lo) * k) / (count - 1))));
}

/** The draft as a model. Joints are placed where the shapes meet nearest to where the outline was cut. */
export function toModel(draft: Draft, layers: Omit<ModelLayer, "loops">[], shapes = draft.shapes): LogoModel {
  const out: ModelLayer[] = layers.map((layer) => ({ ...layer, loops: [] }));
  for (const strand of draft.strands) {
    const { edges, joints, course } = strand;
    const n = edges.length;
    const loop: Loop = {
      id: strand.id,
      closed: course.closed,
      segments: edges.map(({ shape, dir }) => ({ shape, dir })),
      joints: isCircleLoop(strand)
        ? []
        : joints.map((kind, i) => ({
            kind,
            ...resolveJoint(shapes, edges[i], edges[(i + 1) % n], { kind, ...sampleAt(course, edges[i].to) }),
          })),
    };
    if (!course.closed) {
      loop.start = onto(shapes[edges[0].shape], sampleAt(course, 0));
      loop.end = onto(shapes[edges[n - 1].shape], sampleAt(course, course.n - 1));
    }
    out[strand.layer].loops.push(loop);
  }
  return { shapes, layers: out, mirrorX: draft.mirrorX, pairs: draft.pairs };
}

function onto(shape: Shape, p: Pt): Pt {
  if (shape.kind === "circle") {
    const d = dist(p, { x: shape.cx, y: shape.cy }) || 1;
    return { x: shape.cx + ((p.x - shape.cx) * shape.r) / d, y: shape.cy + ((p.y - shape.cy) * shape.r) / d };
  }
  const off = p.x * Math.cos(shape.angle) + p.y * Math.sin(shape.angle) - shape.offset;
  return { x: p.x - off * Math.cos(shape.angle), y: p.y - off * Math.sin(shape.angle) };
}

/** Turn between the travel directions of two shapes where they meet near `p`. 0 = smooth, pi = a cusp. */
export function turnAt(a: Shape, da: 1 | -1, b: Shape, db: 1 | -1, p: Pt, reach: number): number {
  const meet = intersect(a, b)
    .filter((q) => dist(p, q) <= reach)
    .sort((q, r) => dist(p, q) - dist(p, r))[0];
  const at = meet ?? p;
  const ta = tangentAt(a, da, at);
  const tb = tangentAt(b, db, at);
  return Math.abs(Math.atan2(ta.x * tb.y - ta.y * tb.x, ta.x * tb.x + ta.y * tb.y));
}

export interface Judgement {
  shapes: Record<string, Shape>;
  gap: number;
  ok: boolean;
  /** Per strand and edge: how far past what is acceptable it is. Up to 1 is fine. */
  strain: number[][];
  /** Edges whose arc no longer runs the way the outline does. */
  broken: boolean[][];
}

/** Pull of a shortened tip, as a share of that of the whole edge. */
const TIP_PULL = 0.5;

/** Outline points per solve, shared out between all edges. */
const POINTS = 1500;

/** Pull all shapes onto the outline with every joint closed, and judge the result. */
export function settle(draft: Draft, maxIterations?: number): Judgement {
  const model = toModel(draft, layersOf(draft));
  const points: Record<string, PointPull[]> = {};
  const values: Record<string, ValuePull[]> = {};
  const free: Record<string, [boolean, boolean, boolean]> = {};
  const mass: Record<string, number> = {};
  const share = clamp(Math.round(POINTS / draft.strands.reduce((sum, s) => sum + s.edges.length, 0)), 16, 90);
  for (const strand of draft.strands) {
    strand.edges.forEach((edge, i) => {
      const list = edgePoints(strand, i, share);
      const flat = new Float64Array(list.length * 2);
      list.forEach((p, k) => flat.set([p.x, p.y], k * 2));
      const weight = Math.max(edgeLength(strand, edge), 1) / list.length;
      (points[edge.shape] ??= []).push({ points: flat, weight });
      mass[edge.shape] = (mass[edge.shape] ?? 0) + weight * list.length;
    });
  }
  for (const strand of draft.strands) {
    for (const i of strand.pins) {
      const p = sampleAt(strand.course, strand.edges[i].to);
      for (const { shape } of [strand.edges[i], strand.edges[(i + 1) % strand.edges.length]]) {
        points[shape].push({ points: Float64Array.of(p.x, p.y), weight: 3 * mass[shape] });
      }
    }
  }
  for (const strand of draft.strands) {
    for (const [i, p] of strand.tips) {
      for (const { shape } of [strand.edges[i], strand.edges[(i + 1) % strand.edges.length]]) {
        points[shape].push({ points: Float64Array.of(p.x, p.y), weight: TIP_PULL * mass[shape] });
      }
    }
  }
  for (const id of Object.keys(draft.shapes)) {
    free[id] = [!draft.level.has(id), true, true];
    const w = 1e-5 * (mass[id] ?? 1);
    values[id] = [{ value: draft.shapes[id], a: w, b: w, c: w }];
  }
  const start = enforceMirror(draft.shapes, model);
  const joints = jointRelations(model);
  const base = { free, mirrorX: draft.mirrorX, pairs: draft.pairs, points, values, spans: lineSpans(model), precision: 2e-3 };

  // Circles of similar size touch at a point that swings wildly with their centres.
  // Fixing the direction of contact first (a linear problem) puts it at the right place.
  const touching = touches(draft, start);
  const first =
    touching.length > 0
      ? relax({
          ...base,
          shapes: start,
          relations: [...joints.filter((r) => r.type !== "tangent" || start[r.a].kind === "line" || start[r.b].kind === "line"), ...touching, ...draft.extra],
          maxIterations: 12,
        })
      : { shapes: start };
  const solved = relax({ ...base, shapes: first.shapes, relations: [...joints, ...draft.extra], maxIterations });
  return judge(draft, solved.shapes, solved.gap);
}

function touches(draft: Draft, shapes: Record<string, Shape>): Relation[] {
  const out: Relation[] = [];
  for (const { edges, joints, course } of draft.strands) {
    joints.forEach((kind, i) => {
      const a = edges[i];
      const b = edges[(i + 1) % edges.length];
      const sa = shapes[a.shape];
      const sb = shapes[b.shape];
      if (kind !== "smooth" || a.shape === b.shape || sa.kind !== "circle" || sb.kind !== "circle") return;
      const p = sampleAt(course, a.to);
      const na = outward(sa, a.dir, p);
      const nb = outward(sb, b.dir, p);
      const size = Math.hypot(na.x + nb.x, na.y + nb.y);
      if (size < 1e-6) return;
      const link = { type: "touch" as const, a: a.shape, da: a.dir, b: b.shape, db: b.dir };
      out.push({ ...link, axis: 0, n: (na.x + nb.x) / size }, { ...link, axis: 1, n: (na.y + nb.y) / size });
    });
  }
  return out;
}

const outward = (c: CircleShape, dir: 1 | -1, p: Pt): Pt => {
  const d = dist(p, { x: c.cx, y: c.cy }) || 1;
  return { x: ((p.x - c.cx) / d) * dir, y: ((p.y - c.cy) / d) * dir };
};

function layersOf(draft: Draft): Omit<ModelLayer, "loops">[] {
  const count = Math.max(0, ...draft.strands.map((s) => s.layer)) + 1;
  return Array.from({ length: count }, (_, i) => ({ id: `${i}`, color: "#000000", mode: "fill" as const, strokeWidth: 0 }));
}

/** Check shapes against the outline without moving them. */
export function judge(draft: Draft, shapes: Record<string, Shape>, gap: number): Judgement {
  const model = toModel(draft, layersOf(draft), shapes);
  const loops = new Map(model.layers.flatMap((l) => l.loops.map((loop) => [loop.id, loop] as const)));
  // The solver only knows about the conditions it was given, so see for itself that every joint is on both its shapes.
  for (const { segments, joints } of loops.values()) {
    joints.forEach((joint, i) => {
      const next = segments[(i + 1) % segments.length];
      gap = Math.max(gap, distanceToShape(shapes[segments[i].shape], joint), distanceToShape(shapes[next.shape], joint));
    });
  }
  let ok = gap < 1e-6;
  const broken: boolean[][] = [];
  const strain = draft.strands.map((strand) => {
    const loop = loops.get(strand.id)!;
    const n = strand.edges.length;
    const flags: boolean[] = [];
    const strains = strand.edges.map((edge, i) => {
      const shape = shapes[edge.shape];
      const points = edgePoints(strand, i, 40);
      const allowed = Math.min(strand.tolerance, 1 + 0.12 * edgeLength(strand, edge)) * 1.3;
      let worst = 0;
      for (const p of points) worst = Math.max(worst, distanceToShape(shape, p));
      let bad = !Number.isFinite(worst);
      if (!isCircleLoop(strand)) {
        const from = strand.course.closed || i > 0 ? loop.joints[(i - 1 + n) % n] : loop.start!;
        const to = strand.course.closed || i < n - 1 ? loop.joints[i] : loop.end!;
        const length = edgeLength(strand, edge);
        const leeway = 0.3 * length + 3 * strand.trim + 2 * strand.tolerance + 2 * (edge.lead + edge.tail) * strand.course.step;
        if (strand.joints[i] === "corner") bad ||= dist(to, sampleAt(strand.course, edge.to)) > strand.reach;
        if (shape.kind === "circle") {
          const span = arcSpan(shape, edge.dir, from, to);
          bad ||= Math.abs(span * shape.r - length) > leeway || span * shape.r < 0.05 * length || span > TAU - 0.02;
        } else {
          const t = tangentAt(shape, edge.dir, from);
          const run = (to.x - from.x) * t.x + (to.y - from.y) * t.y;
          bad ||= Math.abs(run - length) > leeway || run < 0.05 * length;
        }
      }
      flags.push(bad);
      return worst / allowed;
    });
    broken.push(flags);
    if (flags.some(Boolean) || strains.some((s) => s > 1)) ok = false;
    return strains;
  });
  return { shapes, gap, ok, strain, broken };
}

/** Joints drift while shapes settle; hand the samples in between to the shape that now covers them. */
export function recut(draft: Draft, shapes: Record<string, Shape>): { draft: Draft; moved: number } {
  let moved = 0;
  const strands = draft.strands.map((strand) => {
    if (strand.joints.length === 0) return strand;
    const { course } = strand;
    const n = strand.edges.length;
    const edges = strand.edges.map((e) => ({ ...e }));
    strand.joints.forEach((kind, i) => {
      const a = edges[i];
      const b = edges[(i + 1) % n];
      const at = resolveJoint(shapes, a, b, { kind, ...sampleAt(course, a.to) });
      const wrap = course.closed && i === n - 1 ? course.n : 0;
      const lo = a.from + 2;
      const hi = b.to + wrap - 2;
      let best = a.to;
      let near = dist(sampleAt(course, a.to), at);
      const reach = Math.ceil(near / course.step) + 2;
      for (let k = Math.max(lo, a.to - reach); k <= Math.min(hi, a.to + reach); k++) {
        const d = dist(sampleAt(course, k), at);
        if (d < near - 1e-9) {
          near = d;
          best = k;
        }
      }
      moved = Math.max(moved, Math.abs(best - a.to) * course.step);
      a.to = best;
      b.from = best - wrap;
    });
    return { ...strand, edges };
  });
  return { draft: { ...draft, strands }, moved };
}
