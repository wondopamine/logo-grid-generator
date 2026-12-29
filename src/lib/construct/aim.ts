/**
 * Turns pointer positions into exact shapes: where a drag wants a shape to be,
 * and which relation to the rest of the drawing it caught on the way.
 */
import { fromLocal, partsOf, toLocal } from "./added";
import type { AddedRect } from "./combine";
import { dist } from "./geometry";
import type { Grip } from "./hit-test";
import { snapRadius } from "./proportions";
import type { Scene } from "./scene";
import { snapBox, snapCenter, snapCorner, snapResize, type SnapContext, type SnapHint } from "./snap";
import { isBlank, type Drawing, type NewShape } from "./store";
import { ARTWORK_SIZE, type CircleShape, type LineShape, type LogoModel, type Pt, type Shape } from "./types";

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

const MIN_RADIUS = 2;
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

/** Everything on screen that `moving` can line up with. Without `moving`, for a shape that is still to be drawn. */
export function snapContext(drawing: Drawing, scene: Scene, moving: string | null, reach: Reach): SnapContext {
  const { run, custom, hidden, guides } = drawing;
  const { proportions } = run.options;
  const { unit } = run.report;
  // What cannot be seen should not pull either.
  const visible = new Set(scene.guides.flatMap((g) => (g.type !== "path" && g.type !== "text" && g.role !== "label" && g.shapeId ? [g.shapeId] : [])));
  const without = moving && run.model.shapes[moving] ? attached(run.model, moving) : null;
  const base = Object.values(run.model.shapes).filter((s) => visible.has(s.id) && !without?.has(s.id));
  const others = custom.filter((c) => c.id !== moving && !hidden.has(c.id));
  return {
    shapes: [...base, ...others.flatMap((c) => partsOf(c).filter((s) => c.kind === "circle" || s.kind === "line"))],
    points: others.filter((c) => c.kind === "rect").map(({ id, cx, cy }) => ({ id, x: cx, y: cy })),
    tolerance: reach.snap,
    center: guides.axes || isBlank(drawing) ? scene.centre : undefined,
    module: guides.modules || proportions.system === "grid" ? ARTWORK_SIZE / proportions.divisions : undefined,
    ...(proportions.system !== "none" && unit > 0 && { snapRadius: (r: number) => snapRadius(r, proportions, unit), scaleTolerance: reach.scale }),
  };
}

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
  return { patch: { cx: x, cy: y }, hints };
}

export function resizeCircle(circle: CircleShape, from: Pt, p: Pt, ctx: SnapContext, keys: Keys): Aim<{ r: number }> {
  const center = { x: circle.cx, y: circle.cy };
  const wanted = Math.max(MIN_RADIUS, circle.r + dist(p, center) - dist(from, center));
  if (keys.free) return { patch: { r: wanted }, hints: [] };
  const { r, hints } = snapResize(center, wanted, ctx);
  return { patch: { r: Math.max(MIN_RADIUS, r) }, hints };
}

export function moveRect(rect: AddedRect, from: Pt, p: Pt, ctx: SnapContext, keys: Keys): Aim<{ cx: number; cy: number }> {
  let [dx, dy] = [p.x - from.x, p.y - from.y];
  let only: "x" | "y" | undefined;
  if (keys.straight) [dx, dy, only] = straightened(dx, dy);
  const at = { x: rect.cx + dx, y: rect.cy + dy };
  if (keys.free) return { patch: { cx: at.x, cy: at.y }, hints: [] };
  // The sides of a turned rectangle are not level, so only its middle lines up.
  const level = Math.abs(Math.sin(2 * rect.angle)) < 1e-6;
  const turned = Math.abs(Math.sin(rect.angle)) > 0.5;
  const half = level ? { x: (turned ? rect.height : rect.width) / 2, y: (turned ? rect.width : rect.height) / 2 } : { x: 0, y: 0 };
  const { x, y, hints } = snapBox(at, half, ctx, only);
  return { patch: { cx: x, cy: y }, hints };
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
  const half = { x: rect.width / 2, y: rect.height / 2 };
  const [a, b] = [toLocal(rect, from), toLocal(rect, p)];
  const fixed = { x: -grip.x * half.x, y: -grip.y * half.y };
  const pulled = { x: grip.x * half.x + b.x - a.x, y: grip.y * half.y + b.y - a.y };
  // Never past the side that stays: a rectangle does not turn inside out.
  const hold = (q: Pt): Pt => ({
    x: grip.x ? grip.x * Math.max(MIN_RADIUS - half.x, grip.x * q.x) : 0,
    y: grip.y ? grip.y * Math.max(MIN_RADIUS - half.y, grip.y * q.y) : 0,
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
    if (Math.abs(rect.angle) < 1e-9) {
      const shift = (q: Pt): Pt => ({ x: q.x + rect.cx, y: q.y + rect.cy });
      const s = snapCorner(shift(seen), shift(still), moves, ctx);
      corner = hold({ x: s.x - rect.cx, y: s.y - rect.cy });
      hints = s.hints;
    } else {
      const s = snapCorner(seen, still, moves, { shapes: [], tolerance: ctx.tolerance });
      corner = hold(s);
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
  const wanted = Math.max(MIN_RADIUS, dist(center, p));
  const { r, hints } = keys.free ? { r: wanted, hints: [] } : snapResize(center, wanted, ctx);
  return { shape: { kind: "circle", cx: center.x, cy: center.y, r: Math.max(MIN_RADIUS, r) }, hints };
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
    width: Math.max(MIN_RADIUS, Math.abs(to.x - from.x)),
    height: Math.max(MIN_RADIUS, Math.abs(to.y - from.y)),
    radius: 0,
    angle: 0,
  };
  return { shape, hints };
}

const NEAR = 0.05;

/**
 * Hints that are still true after the solver had its say. It may have stopped the
 * circle short, or moved what it was lined up with.
 */
export function confirmed(hints: SnapHint[], wanted: { cx?: number; cy?: number; r?: number }, got: CircleShape, before: readonly Shape[], after: LogoModel): SnapHint[] {
  const reached = (["cx", "cy", "r"] as const).every((k) => wanted[k] === undefined || Math.abs(wanted[k] - got[k]) < NEAR);
  if (!reached) return [];
  return hints.filter((hint) => {
    const was = before.find((s) => s.id === hint.shapeId);
    const now = hint.shapeId ? after.shapes[hint.shapeId] : undefined;
    if (!was || !now) return true;
    if (was.kind === "circle" && now.kind === "circle") return dist({ x: was.cx, y: was.cy }, { x: now.cx, y: now.cy }) < NEAR && Math.abs(was.r - now.r) < NEAR;
    return was.kind === "line" && now.kind === "line" && Math.abs(was.offset - now.offset) < NEAR && Math.abs(was.angle - now.angle) < 1e-4;
  });
}
