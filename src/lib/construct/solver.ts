import { arcSpan, clamp, closestApproach, contactPoint, dist, distanceToShape, intersect, nearestOnShape, segmentEnds, signedAngle, smoothGap, TAU, tangentAt } from "./geometry";
import { relax, type PointPull, type Relation, type RelaxProblem, type ValuePull } from "./relax";
import type { CircleShape, Evidence, LineShape, LogoModel, Loop, Pt, Shape, ShapePatch, SolveResult } from "./types";

export interface SolveOptions {
  /** Shapes that must not change. */
  pinned?: ReadonlySet<string>;
  /** When given, only these shapes may change. */
  free?: ReadonlySet<string>;
  /** Radii to hold exactly. */
  radii?: Record<string, number>;
  /** Preferred centres. Followed as closely as tangency allows. */
  centers?: Record<string, Partial<Pt>>;
  /** Lines that may slide but must not turn, such as the edges of an upright stem. */
  steady?: ReadonlySet<string>;
  /** Pairs of circles to give one centre. */
  concentric?: [string, string][];
  /** Pairs of circles to give one radius, whatever that turns out to be. */
  equal?: [string, string][];
  /** Pull shapes towards the source outline. Omit to stay near the current shapes instead. */
  evidence?: Evidence;
}

type Freedom = [boolean, boolean, boolean];

/** Joints wider than this are open. Solved models end up orders of magnitude below it. */
const OPEN = 1e-3;
const MIN_RADIUS = 1;
const LARGEST_RADIUS = 20000;
/** How much more a radius resists change than a centre: radii carry the proportions. */
const RADIUS_STIFFNESS = 25;
/** Pull of a preferred centre, relative to that of the shape's own outline. */
const CENTRE_STRENGTH = 500;

/* ------------------------------------------------------------------ */
/* Reading a model                                                     */
/* ------------------------------------------------------------------ */

function eachJoint(model: LogoModel, visit: (loop: Loop, index: number, next: number) => void) {
  for (const layer of model.layers) {
    for (const loop of layer.loops) {
      loop.joints.forEach((_, i) => visit(loop, i, (i + 1) % loop.segments.length));
    }
  }
}

/** What keeps the outline together: tangency at smooth joints, crossing at corners. */
export function jointRelations(model: LogoModel): Relation[] {
  const relations: Relation[] = [];
  const seen = new Set<string>();
  eachJoint(model, (loop, i, j) => {
    const a = loop.segments[i];
    const b = loop.segments[j];
    if (a.shape === b.shape) return;
    const smooth = loop.joints[i].kind === "smooth";
    const key = a.shape < b.shape ? `${a.shape}|${b.shape}|${a.dir * b.dir}|${smooth}` : `${b.shape}|${a.shape}|${a.dir * b.dir}|${smooth}`;
    if (seen.has(key)) return;
    seen.add(key);
    relations.push(
      smooth
        ? { type: "tangent", a: a.shape, da: a.dir, b: b.shape, db: b.dir }
        : { type: "cross", a: a.shape, b: b.shape },
    );
  });
  return relations;
}

/** The stretch of each line that is part of the outline: its middle and half its length. */
export function lineSpans(model: LogoModel): NonNullable<RelaxProblem["spans"]> {
  const range = new Map<string, [number, number]>();
  for (const layer of model.layers) {
    for (const loop of layer.loops) {
      loop.segments.forEach((segment, i) => {
        const shape = model.shapes[segment.shape];
        const ends = segmentEnds(loop, i);
        if (shape.kind !== "line" || !ends) return;
        const along = (p: Pt) => -p.x * Math.sin(shape.angle) + p.y * Math.cos(shape.angle);
        const [lo, hi] = range.get(shape.id) ?? [Infinity, -Infinity];
        range.set(shape.id, [Math.min(lo, along(ends.from), along(ends.to)), Math.max(hi, along(ends.from), along(ends.to))]);
      });
    }
  }
  const spans: NonNullable<RelaxProblem["spans"]> = {};
  for (const [id, [lo, hi]] of range) {
    const line = model.shapes[id] as LineShape;
    const t = (lo + hi) / 2;
    spans[id] = {
      x: line.offset * Math.cos(line.angle) - t * Math.sin(line.angle),
      y: line.offset * Math.sin(line.angle) + t * Math.cos(line.angle),
      half: (hi - lo) / 2,
    };
  }
  return spans;
}

/** Outline points as pulls on the shapes that stand for them, weighted by the length they cover. */
function evidencePulls(model: LogoModel, evidence: Evidence): Record<string, PointPull[]> {
  const pulls: Record<string, PointPull[]> = {};
  for (const layer of model.layers) {
    for (const loop of layer.loops) {
      loop.segments.forEach((segment, i) => {
        const points = evidence[loop.id]?.[i];
        if (!points || points.length === 0) return;
        let length = 1;
        for (let k = 1; k < points.length; k++) length += dist(points[k], points[k - 1]);
        const flat = new Float64Array(points.length * 2);
        points.forEach((p, k) => flat.set([p.x, p.y], k * 2));
        (pulls[segment.shape] ??= []).push({ points: flat, weight: length / points.length });
      });
    }
  }
  return pulls;
}

export function mirrorShape(shape: Shape, x: number, id = shape.id): Shape {
  if (shape.kind === "circle") return { ...shape, id, cx: 2 * x - shape.cx };
  return { id, kind: "line", angle: Math.PI - shape.angle, offset: shape.offset - 2 * x * Math.cos(shape.angle) };
}

/** Twins become exact reflections of their partners, self-paired shapes sit exactly on the axis. */
export function enforceMirror(shapes: Record<string, Shape>, model: LogoModel, leaders?: ReadonlySet<string>): Record<string, Shape> {
  const { mirrorX, pairs } = model;
  if (mirrorX === null || pairs.length === 0) return shapes;
  const next = { ...shapes };
  for (const [a, b] of pairs) {
    if (!next[a] || !next[b]) continue;
    if (a === b) next[a] = centreOnAxis(next[a], mirrorX);
    else if (leaders?.has(b) && !leaders.has(a)) next[a] = mirrorShape(next[b], mirrorX, a);
    else next[b] = mirrorShape(next[a], mirrorX, b);
  }
  return next;
}

function centreOnAxis(shape: Shape, x: number): Shape {
  if (shape.kind === "circle") return { ...shape, cx: x };
  if (Math.abs(Math.sin(shape.angle)) > 0.5) {
    const up = Math.sin(shape.angle) > 0 ? 1 : -1;
    const y = (shape.offset - x * Math.cos(shape.angle)) / Math.sin(shape.angle);
    return { ...shape, angle: (up * Math.PI) / 2, offset: up * y };
  }
  const right = Math.cos(shape.angle) > 0;
  return { ...shape, angle: right ? 0 : Math.PI, offset: right ? x : -x };
}

/* ------------------------------------------------------------------ */
/* Following joints                                                    */
/* ------------------------------------------------------------------ */

/**
 * Put joints and open ends where the new shapes meet.
 *
 * Two shapes cross at up to two points whose order (as returned by `intersect`)
 * survives any continuous move, so a corner is followed by its place in that
 * order rather than by distance. `ok` is false once an edge has shrunk to
 * nothing or turned inside out, which a purely local look at joints would miss.
 */
function followJoints(model: LogoModel, shapes: Record<string, Shape>): { model: LogoModel; ok: boolean } {
  let ok = true;
  const layers = model.layers.map((layer) => ({
    ...layer,
    loops: layer.loops.map((loop) => {
      const n = loop.segments.length;
      if (loop.segments.every((s) => model.shapes[s.shape] === shapes[s.shape])) return loop;
      const joints = loop.joints.map((joint, i) => {
        const a = loop.segments[i];
        const b = loop.segments[(i + 1) % n];
        const [oldA, oldB, newA, newB] = [model.shapes[a.shape], model.shapes[b.shape], shapes[a.shape], shapes[b.shape]];
        if (oldA === newA && oldB === newB) return joint;
        if (joint.kind === "smooth") {
          const touch = contactPoint(newA, a.dir, newB, b.dir);
          if (touch) return { kind: joint.kind, ...touch };
          // Neighbours of equal size that curve the same way have become one circle: they meet anywhere on it.
          if (coincide(newA, newB)) return { kind: joint.kind, ...carry(oldA, newA, joint) };
        }
        const before = intersect(oldA, oldB);
        const after = intersect(newA, newB);
        if (after.length > 0) {
          // Two crossings that ran into one no longer tell which of them this corner was.
          if (after.length < before.length) ok = false;
          let place = 0;
          before.forEach((p, k) => {
            if (dist(p, joint) < dist(before[place], joint)) place = k;
          });
          return { kind: joint.kind, ...after[Math.min(place, after.length - 1)] };
        }
        ok = false;
        return { kind: joint.kind, ...closestApproach(newA, newB, joint) };
      });
      const next: Loop = { ...loop, joints };
      if (!loop.closed) {
        if (loop.start) next.start = carry(model.shapes[loop.segments[0].shape], shapes[loop.segments[0].shape], loop.start);
        if (loop.end) next.end = carry(model.shapes[loop.segments[n - 1].shape], shapes[loop.segments[n - 1].shape], loop.end);
      }
      loop.segments.forEach((segment, i) => {
        if (!keepsDirection(model.shapes[segment.shape], shapes[segment.shape], segment.dir, segmentEnds(loop, i), segmentEnds(next, i))) ok = false;
      });
      return next;
    }),
  }));
  return { model: { ...model, shapes, layers }, ok };
}

/** Whether two shapes are the same circle. */
export function coincide(a: Shape, b: Shape): boolean {
  return a.kind === "circle" && b.kind === "circle" && Math.hypot(a.cx - b.cx, a.cy - b.cy) < OPEN && Math.abs(a.r - b.r) < OPEN;
}

/** An open end rides along with its shape. */
function carry(before: Shape, after: Shape, p: Pt): Pt {
  if (before === after) return p;
  if (before.kind === "circle" && after.kind === "circle") {
    const k = after.r / before.r;
    return nearestOnShape(after, { x: after.cx + (p.x - before.cx) * k, y: after.cy + (p.y - before.cy) * k });
  }
  return nearestOnShape(after, p);
}

function keepsDirection(before: Shape, after: Shape, dir: 1 | -1, was: ReturnType<typeof segmentEnds>, now: ReturnType<typeof segmentEnds>): boolean {
  if (!was || !now) return true;
  if (after.kind === "line") {
    const t = tangentAt(after, dir, now.from);
    return (now.to.x - now.from.x) * t.x + (now.to.y - now.from.y) * t.y > 1e-6;
  }
  const old = arcSpan(before as CircleShape, dir, was.from, was.to);
  const span = old + signedAngle(arcSpan(after, dir, now.from, now.to) - old);
  return span * after.r > 1e-6 && span < TAU - 1e-6;
}

/**
 * Widest opening at any joint: distance from tangency, or from still crossing.
 * Joints that are as they were in `before` count with its gap.
 */
function worstGap(model: LogoModel, before?: Stage): number {
  let worst = before?.gap ?? 0;
  eachJoint(model, (loop, i, j) => {
    const a = loop.segments[i];
    const b = loop.segments[j];
    if (a.shape === b.shape) return;
    const [sa, sb] = [model.shapes[a.shape], model.shapes[b.shape]];
    if (before && sa === before.model.shapes[a.shape] && sb === before.model.shapes[b.shape]) return;
    let gap = 0;
    if (loop.joints[i].kind === "smooth") gap = Math.abs(smoothGap(sa, a.dir, sb, b.dir));
    else if (intersect(sa, sb).length === 0) {
      const p = closestApproach(sa, sb, loop.joints[i]);
      gap = dist(nearestOnShape(sa, p), nearestOnShape(sb, p));
    }
    worst = Math.max(worst, Number.isFinite(gap) ? gap : Infinity);
  });
  return worst;
}

function sane(shapes: Record<string, Shape>): boolean {
  for (const s of Object.values(shapes)) {
    if (s.kind === "line") {
      if (!Number.isFinite(s.angle + s.offset)) return false;
    } else if (!Number.isFinite(s.cx + s.cy + s.r) || s.r < MIN_RADIUS || s.r > LARGEST_RADIUS) return false;
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* Solving                                                             */
/* ------------------------------------------------------------------ */

interface Task {
  /** Where every shape started. Pulls towards "no change" are measured from here. */
  origin: LogoModel;
  relations: Relation[];
  spans: RelaxProblem["spans"];
  free: Record<string, Freedom>;
  /** Resistance of a free shape to leaving its original place. */
  weight?: (id: string) => number;
  /** How much more its radius resists. */
  stiffness?: (id: string) => number;
  points?: Record<string, PointPull[]>;
  centers?: Record<string, Partial<Pt>>;
}

interface Stage {
  model: LogoModel;
  gap: number;
  ok: boolean;
}

/**
 * Neighbours that curve the same way with equal, held radii can only be tangent
 * by being one circle. Said as a distance of zero that has no direction to work
 * with, so say it as equal centres.
 */
function fused(r: Relation, shapes: Record<string, Shape>, free: Record<string, Freedom>): Relation[] {
  if (r.type !== "tangent" || r.da !== r.db || free[r.a]?.[2] || free[r.b]?.[2]) return [r];
  const [a, b] = [shapes[r.a], shapes[r.b]];
  if (a.kind !== "circle" || b.kind !== "circle" || Math.abs(a.r - b.r) > 1e-9) return [r];
  return [
    { type: "same-x", a: r.a, b: r.b },
    { type: "same-y", a: r.a, b: r.b },
  ];
}

/** Give some shapes new values and let the free ones close every joint again. */
function advance(task: Task, current: LogoModel, set: Record<string, Shape>, before?: Stage): Stage {
  const { origin, relations, points, centers } = task;
  const shapes = { ...current.shapes, ...set };
  const values: Record<string, ValuePull[]> = {};
  const involved = new Set<string>();
  for (const [id, free] of Object.entries(task.free)) {
    if (!free.some(Boolean)) continue;
    involved.add(id);
    // With outline points to follow, the original values only settle what the points leave open.
    const w = (task.weight?.(id) ?? 1) * (points?.[id] ? 1e-4 : 1);
    const pull: ValuePull = { value: origin.shapes[id], a: w, b: w, c: w * (task.stiffness?.(id) ?? RADIUS_STIFFNESS) };
    const centre = centers?.[id];
    if (centre && pull.value.kind === "circle") {
      // Strong enough to win against everything but tangency.
      const mass = (points?.[id] ?? []).reduce((sum, p) => sum + p.weight * p.points.length, 1);
      if (centre.x !== undefined) pull.a = CENTRE_STRENGTH * mass;
      if (centre.y !== undefined) pull.b = CENTRE_STRENGTH * mass;
      pull.value = { ...pull.value, cx: centre.x ?? pull.value.cx, cy: centre.y ?? pull.value.cy };
    }
    values[id] = [pull];
  }
  const local = relations.filter((r) => involved.has(r.a) || involved.has(r.b)).flatMap((r) => fused(r, shapes, task.free));
  const part: Record<string, Shape> = {};
  for (const id of [...involved, ...local.flatMap((r) => [r.a, r.b])]) part[id] = shapes[id];
  const solved = relax({
    shapes: part,
    free: task.free,
    mirrorX: origin.mirrorX,
    pairs: origin.pairs.filter(([a, b]) => part[a] && part[b]),
    relations: local,
    points,
    values,
    spans: task.spans,
  });
  Object.assign(shapes, solved.shapes);
  const followed = followJoints(current, shapes);
  const gap = worstGap(followed.model, before);
  return { model: followed.model, gap, ok: followed.ok && gap < OPEN && sane(shapes) };
}

/**
 * Move shapes as little as possible so that every smooth joint is exactly tangent.
 *
 * Straight edges and radii are what a designer has settled on, so solutions
 * that only slide circle centres are tried before ones that tilt an edge.
 */
export function solveModel(model: LogoModel, options: SolveOptions = {}): SolveResult {
  const { pinned, free: only, radii = {}, centers, steady, concentric = [], equal = [], evidence } = options;
  if (!sane(model.shapes)) return { model, ok: false, gap: Infinity };
  // Joints have to come along: a twin that was a hair off its partner moves even if nothing else does.
  const origin = followJoints(model, enforceMirror(model.shapes, model, pinned)).model;
  const held: Record<string, number> = {};
  const movable = new Set<string>();
  for (const [id, shape] of Object.entries(origin.shapes)) {
    if (shape.kind === "circle" && radii[id] !== undefined && !pinned?.has(id)) held[id] = radii[id];
    if (!pinned?.has(id) && (!only || only.has(id))) movable.add(id);
  }
  for (const [a, b] of origin.pairs) {
    const r = held[a] ?? held[b];
    if (r !== undefined) held[a] = held[b] = r;
  }
  const base = {
    origin,
    relations: [
      ...jointRelations(origin),
      ...concentric.flatMap(([a, b]): Relation[] => [
        { type: "same-x", a, b },
        { type: "same-y", a, b },
      ]),
      ...equal.map(([a, b]): Relation => ({ type: "equal-radius", a, b })),
    ],
    spans: lineSpans(origin),
    points: evidence && evidencePulls(origin, evidence),
    centers,
  };
  const radius = (m: LogoModel, id: string) => (m.shapes[id] as CircleShape).r;
  const far = Math.max(0, ...Object.keys(held).map((id) => Math.abs(held[id] - radius(origin, id))));

  const wish = Math.max(
    0,
    ...Object.entries(centers ?? {}).map(([id, { x, y }]) => {
      const shape = origin.shapes[id];
      return shape?.kind === "circle" ? Math.hypot((x ?? shape.cx) - shape.cx, (y ?? shape.cy) - shape.cy) : 0;
    }),
  );

  const plans: { lines: boolean; radii: boolean }[] = [];
  // Edges stay put when only radii change. To reach a centre they have to be allowed to move.
  if (wish === 0 && (!evidence || far > 0)) plans.push({ lines: false, radii: !!evidence });
  if (!evidence) plans.push({ lines: true, radii: false });
  plans.push({ lines: true, radii: true });
  const reasonable = 3 * (far + wish + worstGap(origin)) + 10;

  let stage: Stage = { model: origin, ok: false, gap: Infinity };
  plans: for (const plan of plans) {
    const free: Record<string, Freedom> = {};
    for (const id of movable) {
      const line = origin.shapes[id].kind === "line";
      free[id] = line ? [plan.lines && !steady?.has(id), plan.lines, false] : [true, true, plan.radii && held[id] === undefined];
    }
    const task: Task = { ...base, free };
    // Held radii are approached in stages, so that no edge can jump over its neighbour unnoticed.
    const few = clamp(Math.ceil(far / 30), 1, 8);
    for (const stages of far > 0 ? [few, few * 3] : [1]) {
      stage = { model: origin, ok: true, gap: Infinity };
      for (let k = 1; k <= stages; k++) {
        const set: Record<string, Shape> = {};
        for (const id of Object.keys(held)) {
          const r = k === stages ? held[id] : radius(origin, id) + ((held[id] - radius(origin, id)) * k) / stages;
          set[id] = { ...(stage.model.shapes[id] as CircleShape), r };
        }
        stage = advance(task, stage.model, set);
      }
      if (!stage.ok) continue;
      const last = plan === plans[plans.length - 1];
      if (last || Object.values(origin.shapes).every((s) => travel(s, stage.model.shapes[s.id], base.spans?.[s.id]?.half ?? 100) <= reasonable)) break plans;
    }
  }
  // Chasing the outline can lead into a dead end. A sound logo a little further from it is the better answer.
  return stage.ok || !evidence ? stage : solveModel(model, { ...options, evidence: undefined });
}

/* ------------------------------------------------------------------ */
/* Editing                                                             */
/* ------------------------------------------------------------------ */

/** Artboard units an edit travels between two solves. */
const STRIDE = 8;
/** The shortest stride, for finding out how far the outline can go. */
const SHORTEST = 1 / 32;
/**
 * How many times faster than the edited shape the outline moves. Up to EASY the
 * nearest shapes manage alone. From there on more of them loosen, up to HASTY,
 * where they are as loose as they get. Anything faster is a leap.
 */
const EASY = 3;
const HASTY = 6;
/** Solves an edit may take before it counts as stuck, so that a drag never stalls. */
const PATIENCE = 400;

/** Shape ids grouped by how many smooth joints they are away from the start. */
function rings(relations: Relation[], start: Iterable<string>): string[][] {
  const beside = new Map<string, string[]>();
  for (const r of relations) {
    if (r.type !== "tangent") continue;
    beside.set(r.a, [...(beside.get(r.a) ?? []), r.b]);
    beside.set(r.b, [...(beside.get(r.b) ?? []), r.a]);
  }
  const seen = new Set(start);
  const out: string[][] = [];
  let front = [...seen];
  while (front.length > 0) {
    const next = new Set<string>();
    for (const id of front) for (const other of beside.get(id) ?? []) if (!seen.has(other)) next.add(other);
    next.forEach((id) => seen.add(id));
    front = [...next];
    if (front.length > 0) out.push(front);
  }
  return out;
}

/** The edited shape's goal, and which of its values the patch leaves open. */
function readPatch(shape: Shape, patch: ShapePatch): { goal: Shape; open: Freedom } | null {
  if (shape.kind === "circle") {
    const { cx, cy, r } = patch as { cx?: number; cy?: number; r?: number };
    const goal: Shape = { ...shape, cx: cx ?? shape.cx, cy: cy ?? shape.cy, r: r ?? shape.r };
    // Resizing alone says nothing about the centre, so that may give way.
    const slide = cx === undefined && cy === undefined && r !== undefined;
    return [cx, cy, r].every((v) => v === undefined) ? null : { goal, open: [slide, slide, false] };
  }
  const { angle, offset } = patch as { angle?: number; offset?: number };
  if (angle === undefined && offset === undefined) return null;
  return { goal: { ...shape, angle: angle ?? shape.angle, offset: offset ?? shape.offset }, open: [false, offset === undefined, false] };
}

export interface Course {
  model: LogoModel;
  /** Artboard units still to go where the outline could not follow any further. 0 when it reached the goal. */
  left: number;
  /** Largest remaining gap at any joint. */
  gap: number;
}

/** Which shapes give way: centres and lines up to `reach` joints away, radii up to `radii` joints away. */
interface Level {
  reach: number;
  radii: number;
  /** Lines may shift, but keep their direction. */
  steady?: boolean;
}

/** Levels to try in turn. Every one frees what the one before it does and a little more. */
interface Plan {
  levels: Level[];
  /** Whether the edited shape itself gives way, in the values its patch leaves open. */
  slides: boolean;
}

/**
 * A resized circle keeps its centre while the shapes next to it can make room, so
 * that its edge goes where it is pulled. Failing that it slides, like a corner
 * radius into its corner. Radii give way last.
 */
function plansOf(rings: number, open: boolean): Plan[] {
  const levels: Level[] = open || rings === 0 ? [{ reach: 0, radii: 0 }] : [];
  if (rings > 0) {
    for (const reach of [1, 2, 3, 5]) if (reach === 1 || reach <= rings) levels.push({ reach, radii: 0 });
    const { reach } = levels[levels.length - 1];
    for (const radii of [1, 2, 4]) if (radii === 1 || radii <= rings) levels.push({ reach, radii });
  }
  if (!open) return [{ levels, slides: false }];
  const still: Level[] = rings === 0 ? [{ reach: 0, radii: 0 }] : [{ reach: 1, radii: 0, steady: true }, { reach: 2, radii: 0, steady: true }, { reach: 2, radii: 0 }];
  return [{ levels: still, slides: false }, { levels, slides: true }];
}

/**
 * Set some of one shape's values and let its neighbours absorb the change,
 * going as far as the outline allows.
 *
 * The change is kept as local as geometry allows. First only the next shapes
 * along the outline adapt, with their radii held; then shapes further away;
 * radii give way last. Values the patch leaves out stay as they are. Only when
 * the outline cannot follow otherwise does a circle that is resized slide along
 * with its tangent neighbours. A patch with only an angle turns a line about the
 * middle of its visible stretch.
 *
 * Goals next to each other must get outlines next to each other, or the drawing
 * jumps about while it is dragged. So the way to the goal is walked in strides
 * that do not depend on where the goal is, each solved from where the last one
 * ended. And as neighbours that adapt alone tend to end like a ball pushed into
 * a wedge, moving ever faster until they fail, the shapes beyond them loosen
 * little by little as the outline gains speed.
 *
 * `holds` may refuse a stride for reasons of its own.
 */
export function followEdit(model: LogoModel, id: string, patch: ShapePatch, holds: (before: LogoModel, after: LogoModel) => boolean = () => true): Course {
  const shape = model.shapes[id];
  const failed: Course = { model, left: Infinity, gap: Infinity };
  const read = shape && readPatch(shape, patch);
  if (!read || !sane(model.shapes)) return failed;
  const origin: LogoModel = { ...model, shapes: enforceMirror(model.shapes, model, new Set([id])) };
  const spans = lineSpans(origin);
  let { goal } = read;
  const from = origin.shapes[id];
  if (goal.kind === "line" && from.kind === "line" && read.open[1]) {
    const p = spans[id];
    if (p) goal = { ...goal, offset: p.x * Math.cos(goal.angle) + p.y * Math.sin(goal.angle) };
  }
  const goals = enforceMirror({ ...origin.shapes, [id]: goal }, origin, new Set([id]));
  if (!sane(goals)) return failed;

  const twins = origin.mirrorX === null ? [] : origin.pairs.filter((p) => p.includes(id)).flat();
  const edited = new Set([id, ...twins]);
  const relations = jointRelations(origin);
  const around = rings(relations, edited);
  const plans = plansOf(around.length, read.open.some(Boolean));
  /** Smooth joints between a shape and the nearest one that adapts first. -1 for the edited shapes. */
  const distance = new Map<string, number>();
  edited.forEach((other) => distance.set(other, -1));
  around.forEach((ring, d) => ring.forEach((other) => distance.set(other, d)));

  const length = travel(from, goals[id], spans[id]?.half ?? 100);
  let current: Stage = { model: origin, ok: true, gap: worstGap(origin) };
  let done = 0;
  let stride = STRIDE;
  let solves = 0;

  /** One stride, to `to` units from the start, with the shapes of level `k` free. Those it frees first resist `grip` times as much as usual. */
  const attempt = (to: number, { levels, slides }: Plan, k: number, grip: number, start: Record<string, Shape> = {}): (Stage & { moved: number }) | null => {
    solves++;
    const now = current.model;
    const level = levels[k];
    const inner = levels[k - 1] ?? { reach: 0, radii: 0 };
    const free: Record<string, Freedom> = {};
    const set = { ...start };
    for (const [other, d] of distance) {
      if (d < 0) {
        free[other] = slides ? read.open : [false, false, false];
        set[other] = step(origin.shapes[other], goals[other], start[other] ?? now.shapes[other], read.open, to / length);
      } else if (d < level.reach) free[other] = [!level.steady || origin.shapes[other].kind === "circle", true, d < level.radii];
    }
    const loosened = (d: number, before: number) => (d >= before ? grip : 1);
    const next = advance(
      {
        origin: now,
        relations,
        spans,
        free,
        // Far shapes resist much more, so involving them hardly shows when it is not needed.
        weight: (other) => 100 ** Math.max(0, distance.get(other)!) * loosened(distance.get(other)!, inner.reach),
        stiffness: (other) => RADIUS_STIFFNESS * loosened(distance.get(other)!, inner.radii),
      },
      now,
      set,
      current,
    );
    return next.ok && holds(now, next.model) ? { ...next, moved: displacement(now, next.model) } : null;
  };

  /** The most local way to make a stride at an easy pace, or else the calmest there is. */
  const settle = (to: number) => {
    for (const plan of plans) {
      let best: { stage: NonNullable<ReturnType<typeof attempt>>; plan: Plan; k: number; grip: number } | null = null;
      let least = HASTY;
      let grip = 1;
      for (let k = 0; k < plan.levels.length && least > EASY; k++) {
        const stage = attempt(to, plan, k, grip);
        const pace = stage ? stage.moved / (to - done) : Infinity;
        if (stage && pace <= least) {
          best = { stage, plan, k, grip };
          least = pace;
        }
        grip = pace < HASTY ? (HASTY - EASY) / (pace - EASY) : 1;
      }
      if (best) return best;
    }
    return null;
  };

  while (length - done > 1e-6 && solves < PATIENCE) {
    const to = done + stride;
    // The whole stride decides which shapes adapt even when the goal is nearer, or that would depend on the goal.
    const whole = settle(to);
    let next = whole?.stage ?? null;
    if (whole && to > length) {
      // Near a tight spot the solution is easier to find from the far side.
      next = attempt(length, whole.plan, whole.k, whole.grip, changes(current.model.shapes, whole.stage.model.shapes));
      if (next && next.moved > whole.stage.moved + 0.01) next = null;
    }
    if (next) {
      current = next;
      done = to;
      if (done % STRIDE === 0) stride = STRIDE;
    } else if ((stride === STRIDE && !settle(done + SHORTEST)) || stride <= SHORTEST) break;
    else stride /= 2;
  }
  const left = length - done;
  return { model: current.model, left: left > 1e-6 ? left : 0, gap: current.gap };
}

/** `followEdit` for an edit that only counts when it can be done in full. */
export function editShape(model: LogoModel, id: string, patch: ShapePatch): SolveResult {
  const course = followEdit(model, id, patch);
  return { model: course.model, ok: course.left === 0, gap: course.gap };
}

/**
 * How far the edges of the outline moved sideways. Where a corner went is left
 * out: two edges that meet at a small angle send it far whoever gives way.
 */
function displacement(before: LogoModel, after: LogoModel): number {
  let most = 0;
  for (const layer of after.layers) {
    for (const loop of layer.loops) {
      loop.segments.forEach((segment, i) => {
        const [was, now] = [before.shapes[segment.shape], after.shapes[segment.shape]];
        if (was === now) return;
        const ends = segmentEnds(loop, i);
        if (now.kind === "line") {
          if (ends) most = Math.max(most, distanceToShape(was, ends.from), distanceToShape(was, ends.to));
          return;
        }
        const start = ends ? Math.atan2(ends.from.y - now.cy, ends.from.x - now.cx) : 0;
        const span = ends ? arcSpan(now, segment.dir, ends.from, ends.to) : TAU;
        for (let k = 0; k <= 4; k++) {
          const a = start + (segment.dir * span * k) / 4;
          most = Math.max(most, distanceToShape(was, { x: now.cx + now.r * Math.cos(a), y: now.cy + now.r * Math.sin(a) }));
        }
      });
    }
  }
  return most;
}

/** The shapes of `after` that are not those of `before`. */
function changes(before: Record<string, Shape>, after: Record<string, Shape>): Record<string, Shape> {
  return Object.fromEntries(Object.entries(after).filter(([id, shape]) => before[id] !== shape));
}

/** The edited shape part-way to its goal; values it is free to choose carry on from the current state. */
function step(from: Shape, goal: Shape, now: Shape, open: Freedom, t: number): Shape {
  const mix = (a: number, b: number) => (t === 1 ? b : a + (b - a) * t);
  if (from.kind === "circle" && goal.kind === "circle" && now.kind === "circle") {
    return {
      ...from,
      cx: open[0] ? now.cx : mix(from.cx, goal.cx),
      cy: open[1] ? now.cy : mix(from.cy, goal.cy),
      r: mix(from.r, goal.r),
    };
  }
  if (from.kind === "line" && goal.kind === "line") {
    const turn = signedAngle(goal.angle - from.angle);
    return { ...from, angle: t === 1 ? goal.angle : from.angle + turn * t, offset: mix(from.offset, goal.offset) };
  }
  return goal;
}

function travel(a: Shape, b: Shape, half: number): number {
  if (a.kind === "circle" && b.kind === "circle") return Math.max(Math.hypot(a.cx - b.cx, a.cy - b.cy), Math.abs(a.r - b.r));
  if (a.kind === "line" && b.kind === "line") return Math.max(Math.abs(signedAngle(a.angle - b.angle)) * half, Math.abs(a.offset - b.offset));
  return 0;
}
