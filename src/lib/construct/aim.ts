/**
 * Turns pointer positions into exact shapes: where a drag wants a shape to be,
 * and which relation to the rest of the drawing it caught on the way.
 */
import { cornerRadius, fromLocal, sidesOf, toLocal } from "./added";
import { addedLoop, type AddedRect } from "./combine";
import { dist, lineDistance, nearestOnShape, segmentEnds } from "./geometry";
import type { Grip } from "./hit-test";
import { reshape } from "./reshape";
import { EXACT, nearestStep, stepBeyond } from "./scale";
import { isShown, type Scene } from "./scene";
import {
  meetsCorner,
  onStretch,
  SMALLEST,
  snapBox,
  snapCenter,
  snapCorner,
  snapResize,
  snapRounded,
  type RoundCorner,
  type SnapContext,
  type SnapHint,
} from "./snap";
import { isBlank, type Drawing, type NewShape } from "./store";
import { ARTWORK_SIZE, type CircleShape, type LineShape, type LogoModel, type Pt } from "./types";

export interface Keys {
  /** Alt: no snapping. */
  free: boolean;
  /** Shift: along one direction, in equal proportion, or in steps of 15 degrees. */
  straight: boolean;
}

/** Artboard units. */
export interface Reach {
  snap: number;
  scale: number;
}

const TURN = Math.PI / 12;
const TURN_REACH = Math.PI / 60;

/** Shapes that the solver moves along with `id`: snapping to those would chase a moving target. */
function attached(model: LogoModel, id: string): Set<string> {
  const ids = new Set([id]);
  for (const pair of model.pairs) if (pair.includes(id)) pair.forEach((p) => ids.add(p));
  const own = new Set(ids);
  for (const { segments, closed } of model.layers.flatMap((l) => l.loops)) {
    segments.forEach((s, i) => {
      if (!own.has(s.shape)) return;
      if (closed || i > 0) ids.add(segments[(i + segments.length - 1) % segments.length].shape);
      if (closed || i < segments.length - 1) ids.add(segments[(i + 1) % segments.length].shape);
    });
  }
  return ids;
}

/** Where the straight edges of a model are drawn. */
function drawnStretches(model: LogoModel): Map<string, [Pt, Pt][]> {
  const stretches = new Map<string, [Pt, Pt][]>();
  for (const loop of model.layers.flatMap((l) => l.loops)) {
    loop.segments.forEach(({ shape }, i) => {
      const ends = segmentEnds(loop, i);
      if (!ends || model.shapes[shape].kind !== "line") return;
      stretches.set(shape, [...(stretches.get(shape) ?? []), [ends.from, ends.to]]);
    });
  }
  return stretches;
}

function cornersOf(rect: AddedRect): RoundCorner[] {
  const { shapes, loop } = addedLoop(rect);
  return loop.segments.flatMap(({ shape }, i) => {
    const arc = shapes.find((s) => s.id === shape);
    const ends = segmentEnds(loop, i);
    return arc?.kind === "circle" && ends ? [{ arc, ends: [ends.from, ends.to] }] : [];
  });
}

/** What the logo does when its circle `id` is resized. Every radius asked for is solved once. */
function follower(model: LogoModel, id: string) {
  const seen = new Map<number, LogoModel>();
  return (r: number): LogoModel => {
    const after = seen.get(r) ?? reshape(model, model, id, { r }).model;
    seen.set(r, after);
    return after;
  };
}

const reaches = (after: LogoModel, id: string, r: number): boolean => {
  const shape = after.shapes[id];
  return shape.kind === "circle" && Math.abs(shape.r - r) < 1e-6;
};

/** The logo's own circles are held by their neighbours and amplify every pull, so they snap from closer by. */
const HELD = 0.65;

/**
 * Everything on screen that `moving` can line up with: one shape, or several that move as one.
 * Without `moving`, for a shape that is still to be drawn. A shape the user adds always follows
 * the proportion system. The logo's own circles do where the outline can follow, and otherwise
 * only stop where it is near.
 */
export function snapContext(drawing: Drawing, scene: Scene, moving: string | readonly string[] | null, reach: Reach): SnapContext {
  const { run, custom, guides } = drawing;
  const { proportions } = run.options;
  const { unit } = run.report;
  const ids = new Set(moving === null ? [] : [moving].flat());
  const own = [...ids].filter((id) => id in run.model.shapes);
  const held = own.length > 0;
  // What cannot be seen should not pull either.
  const visible = new Set(scene.guides.flatMap((g) => (g.type !== "path" && g.type !== "text" && g.role !== "label" && g.shapeId ? [g.shapeId] : [])));
  const without = new Set(own.flatMap((id) => [...attached(run.model, id)]));
  const base = Object.values(run.model.shapes).filter((s) => visible.has(s.id) && !without.has(s.id));
  const others = custom.filter((c) => !ids.has(c.id) && isShown(drawing, c));
  const circles = others.filter((c) => c.kind === "circle").map(({ id, cx, cy, r }): CircleShape => ({ id, kind: "circle", cx, cy, r }));
  const rects = others.filter((c) => c.kind === "rect");
  const sides = rects.flatMap(sidesOf);
  const ends = drawnStretches(run.model);
  for (const side of sides) ends.set(side.line.id, [side.ends]);
  const scaled = proportions.system !== "none" && unit > 0;
  const step = (r: number) => {
    const near = nearestStep(r, proportions, unit);
    return near < SMALLEST ? stepBeyond(near, 1, proportions, unit) : near;
  };
  const follow = own.length === 1 ? follower(run.model, own[0]) : undefined;
  const canReach = (r: number) => follow !== undefined && reaches(follow(r), own[0], r);
  return {
    shapes: [...base, ...circles, ...sides.map((s) => s.line)],
    ends,
    points: rects.map(({ id, cx, cy }) => ({ id, x: cx, y: cy })),
    corners: rects.flatMap(cornersOf),
    tolerance: reach.snap * (held ? HELD : 1),
    // The middle of the logo shifts along with its own circles, so they have nothing to aim for there.
    center: !held && (guides.axes || isBlank(drawing)) ? scene.centre : undefined,
    module: guides.modules || proportions.system === "grid" ? ARTWORK_SIZE / proportions.divisions : undefined,
    strictGrid: !held && proportions.system === "grid",
    strictScale: proportions.system === "golden",
    follow,
    ...(scaled && {
      snapRadius: step,
      scaleTolerance: held ? reach.scale * HELD : Infinity,
      followsSteps: (r: number) => canReach(step(r)) && canReach(stepBeyond(step(r), r < step(r) ? -1 : 1, proportions, unit)),
    }),
  };
}

/**
 * Whether a drag still is closer to where it began than to what it would catch on.
 * Then it follows the pointer, so that small moves stay small and the start is never out of reach.
 */
const nearStart = (fromStart: number, fromStop: number, ctx: SnapContext) => fromStart <= ctx.tolerance && fromStart < fromStop - 1e-9;

export interface Aim<Patch> {
  patch: Patch;
  hints: SnapHint[];
}

const straightened = (dx: number, dy: number): [number, number, "x" | "y"] => (Math.abs(dx) > Math.abs(dy) ? [dx, 0, "x"] : [0, dy, "y"]);

export function moveLine(line: LineShape, from: Pt, p: Pt): Aim<{ offset: number }> {
  const along = (p.x - from.x) * Math.cos(line.angle) + (p.y - from.y) * Math.sin(line.angle);
  return { patch: { offset: line.offset + along }, hints: [] };
}

/** `own` marks an added circle, which is free to touch anything. The logo's own circles are held by their neighbours. */
export function moveCircle(circle: CircleShape, own: boolean, from: Pt, p: Pt, ctx: SnapContext, keys: Keys): Aim<{ cx: number; cy: number }> {
  let [dx, dy] = [p.x - from.x, p.y - from.y];
  let only: "x" | "y" | undefined;
  if (keys.straight) [dx, dy, only] = straightened(dx, dy);
  const at = { x: circle.cx + dx, y: circle.cy + dy };
  if (keys.free) return { patch: { cx: at.x, cy: at.y }, hints: [] };
  const { x, y, hints } = own && !only ? snapCenter(at, circle.r, ctx) : snapBox(at, { x: 0, y: 0 }, ctx, only);
  if (nearStart(Math.hypot(dx, dy), dist(at, { x, y }), ctx)) return { patch: { cx: at.x, cy: at.y }, hints: [] };
  return { patch: { cx: x, cy: y }, hints };
}

export function resizeCircle(circle: CircleShape, from: Pt, p: Pt, ctx: SnapContext, keys: Keys): Aim<{ r: number }> {
  const center = { x: circle.cx, y: circle.cy };
  const wanted = Math.max(SMALLEST, circle.r + dist(p, center) - dist(from, center));
  if (keys.free) return { patch: { r: wanted }, hints: [] };
  const { follow } = ctx;
  const strict = ctx.scaleTolerance === Infinity || (ctx.followsSteps?.(wanted) ?? false);
  // The outline may not get that far, or have to shift the circle on the way.
  const confirm = follow && ((r: number, hints: SnapHint[]) => {
    const after = follow(r);
    return reaches(after, circle.id, r) ? confirmed(hints, after.shapes[circle.id] as CircleShape, after, ctx) : [];
  });
  const { r, hints } = snapResize(center, wanted, strict ? { ...ctx, scaleTolerance: Infinity } : ctx, confirm);
  const moved = Math.abs(wanted - circle.r);
  // Between two steps there is only the size it had to go back to.
  if (nearStart(moved, Math.abs(wanted - r), ctx)) return { patch: { r: strict ? circle.r : wanted }, hints: [] };
  // A step that pulls from far away must not hold on to a circle that started on it for just as long.
  const stuck = Math.abs(r - circle.r) < 1e-6 && !strict && moved > ctx.tolerance / 2;
  if (stuck) return { patch: { r: wanted }, hints: [] };
  return { patch: { r }, hints };
}

const isLevel = (rect: AddedRect) => Math.abs(Math.sin(2 * rect.angle)) < 1e-6;
/** Whether the width of a level rectangle runs up and down. */
const onEnd = (rect: AddedRect) => Math.abs(Math.sin(rect.angle)) > 0.5;

export function moveRect(rect: AddedRect, from: Pt, p: Pt, ctx: SnapContext, keys: Keys): Aim<{ cx: number; cy: number }> {
  let [dx, dy] = [p.x - from.x, p.y - from.y];
  let only: "x" | "y" | undefined;
  if (keys.straight) [dx, dy, only] = straightened(dx, dy);
  const at = { x: rect.cx + dx, y: rect.cy + dy };
  if (keys.free) return { patch: { cx: at.x, cy: at.y }, hints: [] };
  // The sides of a turned rectangle are not level, so only its middle lines up.
  const [w, h] = onEnd(rect) ? [rect.height, rect.width] : [rect.width, rect.height];
  const half = isLevel(rect) ? { x: w / 2, y: h / 2 } : { x: 0, y: 0 };
  const corners = cornersOf({ ...rect, cx: 0, cy: 0 });
  const { x, y, hints } = corners.length > 0 && !only ? snapRounded(at, half, corners, ctx) : snapBox(at, half, ctx, only, cornerRadius(rect));
  if (nearStart(Math.hypot(dx, dy), dist(at, { x, y }), ctx)) return { patch: { cx: at.x, cy: at.y }, hints: [] };
  return { patch: { cx: x, cy: y }, hints };
}

/**
 * Several shapes that move as one, held by one of them. That one catches on things as it would alone. On the
 * centre lines it is the whole that counts: `middle` is that of all they draw together.
 */
export function moveTogether(held: CircleShape | AddedRect, middle: Pt, from: Pt, p: Pt, ctx: SnapContext, keys: Keys): Aim<{ cx: number; cy: number }> {
  const { center } = ctx;
  // Where the one that is held has to be for the whole to be centred. A strict grid has places of its own for it.
  const its = center && !ctx.strictGrid ? { x: held.cx + center.x - middle.x, y: held.cy + center.y - middle.y } : undefined;
  const own = { ...ctx, center: its, centerForMiddle: true };
  const { patch, hints } = held.kind === "circle" ? moveCircle(held, true, from, p, own, keys) : moveRect(held, from, p, own, keys);
  if (!center || keys.free) return { patch, hints };
  const now = { x: middle.x + patch.cx - held.cx, y: middle.y + patch.cy - held.cy };
  const centred = Math.abs(now.x - center.x) < EXACT || Math.abs(now.y - center.y) < EXACT;
  return { patch, hints: [...(centred ? [{ kind: "axis" as const, from: now, to: center }] : []), ...hints.filter((h) => h.kind !== "axis")] };
}

/** Pull one side or corner while the opposite one stays where it is. */
export function resizeRect(
  rect: AddedRect,
  grip: Grip,
  from: Pt,
  p: Pt,
  ctx: SnapContext,
  keys: Keys,
): Aim<{ cx: number; cy: number; width: number; height: number }> {
  if (rect.angle !== 0 && isLevel(rect)) {
    // The same rectangle without the turn, with the grip where it is now.
    const swap = onEnd(rect);
    const [cos, sin] = [Math.round(Math.cos(rect.angle)), Math.round(Math.sin(rect.angle))];
    const upright = { ...rect, angle: 0, width: swap ? rect.height : rect.width, height: swap ? rect.width : rect.height };
    const { patch, hints } = resizeRect(upright, { x: grip.x * cos - grip.y * sin, y: grip.x * sin + grip.y * cos } as Grip, from, p, ctx, keys);
    return { patch: swap ? { ...patch, width: patch.height, height: patch.width } : patch, hints };
  }
  const half = { x: rect.width / 2, y: rect.height / 2 };
  const [a, b] = [toLocal(rect, from), toLocal(rect, p)];
  const fixed = { x: -grip.x * half.x, y: -grip.y * half.y };
  const pulled = { x: grip.x * half.x + b.x - a.x, y: grip.y * half.y + b.y - a.y };
  // Never past the side that stays: a rectangle does not turn inside out.
  const hold = (q: Pt): Pt => ({
    x: grip.x ? grip.x * Math.max(SMALLEST - half.x, grip.x * q.x) : 0,
    y: grip.y ? grip.y * Math.max(SMALLEST - half.y, grip.y * q.y) : 0,
  });
  let corner = hold(pulled);
  let hints: SnapHint[] = [];
  if (keys.straight && grip.x && grip.y) {
    const scale = Math.max(Math.abs(corner.x - fixed.x) / rect.width, Math.abs(corner.y - fixed.y) / rect.height);
    corner = { x: fixed.x + grip.x * rect.width * scale, y: fixed.y + grip.y * rect.height * scale };
  } else if (!keys.free) {
    const moves = { x: grip.x !== 0, y: grip.y !== 0 };
    // A side that stays still has its length measured from where it is.
    const seen = { x: moves.x ? corner.x : half.x, y: moves.y ? corner.y : half.y };
    const still = { x: moves.x ? fixed.x : -half.x, y: moves.y ? fixed.y : -half.y };
    // The sides of a turned rectangle are not level, so only its proportion counts.
    const level = rect.angle === 0;
    const place = level ? { x: rect.cx, y: rect.cy } : { x: 0, y: 0 };
    const placed = (q: Pt): Pt => ({ x: q.x + place.x, y: q.y + place.y });
    const s = snapCorner(placed(seen), placed(still), moves, level ? ctx : { shapes: [], tolerance: ctx.tolerance }, rect.radius);
    const stop = { x: grip.x ? s.x - place.x : 0, y: grip.y ? s.y - place.y : 0 };
    const fits = dist(hold(stop), stop) < 1e-9;
    if (fits && !nearStart(dist(corner, { x: grip.x * half.x, y: grip.y * half.y }), dist(corner, stop), ctx)) {
      corner = stop;
      hints = s.hints;
    }
  }
  const middle = fromLocal(rect, { x: grip.x ? (corner.x + fixed.x) / 2 : 0, y: grip.y ? (corner.y + fixed.y) / 2 : 0 });
  return {
    patch: {
      cx: middle.x,
      cy: middle.y,
      width: grip.x ? Math.abs(corner.x - fixed.x) : rect.width,
      height: grip.y ? Math.abs(corner.y - fixed.y) : rect.height,
    },
    hints,
  };
}

export function turnRect(rect: AddedRect, p: Pt, keys: Keys): Aim<{ angle: number }> {
  const angle = Math.atan2(p.y - rect.cy, p.x - rect.cx) + Math.PI / 2;
  const step = Math.round(angle / TURN) * TURN;
  return { patch: { angle: keys.straight || (!keys.free && Math.abs(angle - step) < TURN_REACH) ? step : angle }, hints: [] };
}

/** Where a new shape begins. */
export function startAt(kind: "circle" | "rect", p: Pt, ctx: SnapContext, keys: Keys): { at: Pt; hints: SnapHint[] } {
  if (keys.free) return { at: p, hints: [] };
  const { x, y, hints } = kind === "circle" ? snapCenter(p, 0, ctx) : snapCorner(p, p, { x: true, y: true }, ctx);
  return { at: { x, y }, hints };
}

export function drawnCircle(center: Pt, p: Pt, ctx: SnapContext, keys: Keys): { shape: NewShape; hints: SnapHint[] } {
  const wanted = Math.max(SMALLEST, dist(center, p));
  const { r, hints } = keys.free ? { r: wanted, hints: [] } : snapResize(center, wanted, ctx);
  return { shape: { kind: "circle", cx: center.x, cy: center.y, r: Math.max(SMALLEST, r) }, hints };
}

export function drawnRect(from: Pt, p: Pt, ctx: SnapContext, keys: Keys): { shape: NewShape; hints: SnapHint[] } {
  let to = p;
  let hints: SnapHint[] = [];
  if (keys.straight) {
    const side = Math.max(Math.abs(p.x - from.x), Math.abs(p.y - from.y));
    to = { x: from.x + (p.x < from.x ? -side : side), y: from.y + (p.y < from.y ? -side : side) };
  } else if (!keys.free) {
    const s = snapCorner(p, from, { x: true, y: true }, ctx);
    to = { x: s.x, y: s.y };
    hints = s.hints;
  }
  const shape: NewShape = {
    kind: "rect",
    cx: (from.x + to.x) / 2,
    cy: (from.y + to.y) / 2,
    width: Math.max(SMALLEST, Math.abs(to.x - from.x)),
    height: Math.max(SMALLEST, Math.abs(to.y - from.y)),
    radius: 0,
    angle: 0,
  };
  return { shape, hints };
}

/**
 * The hints that are true of the drawing as it turned out, with their lines where the
 * circle is now. The solver may have stopped it short, let its centre slide while it
 * was resized, or moved what it was lined up with.
 */
export function confirmed(hints: SnapHint[], circle: CircleShape, after: LogoModel, ctx: SnapContext): SnapHint[] {
  const at = { x: circle.cx, y: circle.cy };
  const same = (a: number, b: number) => Math.abs(a - b) < EXACT;
  const ends = hints.some((h) => h.kind === "tangent" && h.shapeId && after.shapes[h.shapeId]) ? drawnStretches(after) : undefined;

  const check = (hint: SnapHint): SnapHint | null => {
    if (hint.kind === "scale") return ctx.snapRadius && same(ctx.snapRadius(circle.r), circle.r) ? hint : null;
    if (hint.kind === "grid") {
      const { axis, from } = hint;
      if (!axis || !from) return null;
      const reach = Math.abs(from[axis] - at[axis]);
      return same(reach, 0) || same(reach, circle.r) ? { ...hint, from: { ...at, [axis]: from[axis] } } : null;
    }
    if (!hint.shapeId) return null;
    const point = ctx.points?.find((p) => p.id === hint.shapeId);
    const corner = ctx.corners?.find(({ arc }) => arc.id === hint.shapeId);
    const other = after.shapes[hint.shapeId] ?? ctx.shapes.find((s) => s.id === hint.shapeId) ?? corner?.arc;
    if (other?.kind === "line") {
      const to = nearestOnShape(other, at);
      if (!same(Math.abs(lineDistance(other, at)), circle.r)) return null;
      return { ...hint, kind: onStretch(other, to, after.shapes[other.id] ? ends : ctx.ends, EXACT) ? "tangent" : "aligned", from: at, to };
    }
    const to = point ?? (other && { x: other.cx, y: other.cy });
    if (!to) return null;
    const apart = dist(at, to);
    const r = other?.r ?? 0;
    const holds: Partial<Record<SnapHint["kind"], boolean>> = {
      concentric: apart < EXACT,
      aligned: same(at.x, to.x) || same(at.y, to.y),
      tangent: (same(apart, r + circle.r) || same(apart, Math.abs(r - circle.r))) && (!corner || meetsCorner(corner, at, circle.r)),
      "on-rim": same(apart, r),
      "through-center": same(apart, circle.r),
      equal: same(circle.r, r),
    };
    return holds[hint.kind] ? { ...hint, from: at, to: { x: to.x, y: to.y } } : null;
  };
  return hints.map(check).filter((h) => h !== null);
}
