/**
 * Smart snapping. While a circle is dragged this finds the exact position or
 * radius the designer is probably aiming for: concentric, aligned, tangent,
 * centred on another circle's rim, on the grid, or on the proportion scale.
 *
 * Every condition on a moving centre is itself a line or a circle ("tangent to
 * A" means "on a circle around A"), so two conditions at once are simply where
 * two of those curves cross.
 */
import { arcSpan, dist, distanceToShape, intersect, lineDistance, nearestOnShape, TAU } from "./geometry";
import { PHI, type CircleShape, type LineShape, type LogoModel, type Pt, type Shape } from "./types";

export type SnapKind = "concentric" | "aligned" | "tangent" | "on-rim" | "grid" | "axis" | "scale" | "equal" | "through-center" | "ratio";

export interface SnapHint {
  kind: SnapKind;
  /** The shape this relates to, when there is one. */
  shapeId?: string;
  /** Guide line to draw: from the moving circle to what it snapped to. */
  from?: Pt;
  to?: Pt;
  /** Longer side over shorter side, for "ratio". */
  ratio?: number;
  /** Which way the grid line is crossed, for "grid". */
  axis?: Axis;
}

export type Axis = "x" | "y";

/** A place without an edge, such as the middle of a rectangle. */
export interface SnapPoint extends Pt {
  id: string;
}

/** A rounded corner of a rectangle: the stretch of a small circle that is drawn, clockwise from the first end. */
export interface RoundCorner {
  arc: CircleShape;
  ends: readonly [Pt, Pt];
}

export interface SnapContext {
  /** Everything that can be snapped to. Exclude the shape being moved. */
  shapes: readonly Shape[];
  /** The stretches of a line that are really drawn. Further out, a circle can line up with it but not touch it. */
  ends?: ReadonlyMap<string, readonly (readonly [Pt, Pt])[]>;
  points?: readonly SnapPoint[];
  corners?: readonly RoundCorner[];
  /** Capture distance in artboard units. Keep it constant on screen: pixels / zoom. */
  tolerance: number;
  /** Centre lines of the composition. */
  center?: Pt;
  /** They are meant for the middle of a shape only, not for its sides. */
  centerForMiddle?: boolean;
  /** Square grid, lines passing through (500, 500). */
  module?: number;
  /** Everything goes to the grid that does not catch on something nearer. */
  strictGrid?: boolean;
  /** Nearest radius on the proportion scale. */
  snapRadius?: (r: number) => number;
  /** How far the scale reaches. Its steps lie far apart, so it can pull harder than the rest. */
  scaleTolerance?: number;
  /** A radius leaves the scale only to touch something or to equal another circle, not to line up with it. */
  strictScale?: boolean;
  /** For a circle that holds a logo together: the logo with this radius, or as close to it as the outline can follow. */
  follow?: (r: number) => LogoModel;
  /** For such a circle: whether the outline can follow to the steps of the scale on both sides of a radius. */
  followsSteps?: (r: number) => boolean;
}

interface Locus {
  curve: Shape;
  /** Where on the curve the condition is met, if not everywhere. */
  holds?: (at: Pt) => boolean;
  kind: SnapKind;
  shapeId?: string;
  distance: number;
  /** Lower wins when two are equally near. */
  rank: number;
}

const vertical = (x: number): LineShape => ({ id: "", kind: "line", angle: 0, offset: x });
const horizontal = (y: number): LineShape => ({ id: "", kind: "line", angle: Math.PI / 2, offset: y });
const around = (c: CircleShape, r: number): CircleShape => ({ id: "", kind: "circle", cx: c.cx, cy: c.cy, r });

const GRID_ORIGIN = 500;
const nearestLine = (v: number, module: number) => GRID_ORIGIN + Math.round((v - GRID_ORIGIN) / module) * module;
/** Grid lines are everywhere, so they only capture from close by, and leave room between two of them. */
const GRID_REACH = 0.6;
const GRID_SHARE = 0.3;
const gridReach = ({ tolerance, module = 0, strictGrid }: SnapContext) =>
  strictGrid ? module : Math.min(tolerance * GRID_REACH, module * GRID_SHARE);

const TOUCH = 1e-3;
/** No circle and no side gets smaller than this. */
export const SMALLEST = 2;

/** Whether `p`, a point on `line`, lies on a stretch that is drawn. */
export function onStretch(line: LineShape, p: Pt, ends: SnapContext["ends"], slack = TOUCH): boolean {
  const stretches = ends?.get(line.id);
  return !stretches || stretches.some(([a, b]) => dist(a, p) + dist(p, b) <= dist(a, b) + slack);
}

/** Where a circle around `p` that touches the circle `other` does so. */
function contactOf(other: CircleShape, p: Pt, r: number): Pt {
  const d = Math.hypot(p.x - other.cx, p.y - other.cy) || 1;
  // A circle that surrounds the other one touches it on the far side.
  const surrounds = Math.abs(r - d - other.r) < Math.abs(r - Math.abs(d - other.r));
  const share = ((surrounds ? -1 : 1) * other.r) / d;
  return { x: other.cx + (p.x - other.cx) * share, y: other.cy + (p.y - other.cy) * share };
}

/** Whether `p`, a point on the circle of a rounded corner, lies on the stretch that is drawn. */
function onCorner({ arc, ends }: RoundCorner, p: Pt): boolean {
  const slack = TOUCH / arc.r;
  const along = arcSpan(arc, 1, ends[0], p);
  return along <= arcSpan(arc, 1, ends[0], ends[1]) + slack || along >= TAU - slack;
}

/** Whether the circle around `p` that touches the circle of a rounded corner touches the corner itself. */
export const meetsCorner = (corner: RoundCorner, p: Pt, r: number): boolean => onCorner(corner, contactOf(corner.arc, p, r));

interface Tangency {
  other: Shape;
  /** Where the middle of the moving circle has to be. */
  curve: Shape;
  holds?: (at: Pt) => boolean;
}

/** Every way for a circle of radius `r` to touch something. */
function tangencies(r: number, ctx: SnapContext): Tangency[] {
  const beside = (other: CircleShape): CircleShape[] => [
    around(other, other.r + r),
    ...(Math.abs(other.r - r) > ctx.tolerance ? [around(other, Math.abs(other.r - r))] : []),
  ];
  return [
    ...ctx.shapes.flatMap((other): Tangency[] => {
      if (other.kind === "circle") return beside(other).map((curve) => ({ other, curve }));
      return [r, -r].map((by) => ({ other, curve: { ...other, offset: other.offset + by } }));
    }),
    ...(ctx.corners ?? []).flatMap((corner) => beside(corner.arc).map((curve): Tangency => ({ other: corner.arc, curve, holds: (at) => meetsCorner(corner, at, r) }))),
  ];
}

/** Everything with a middle that something else can share or line up with. */
const anchorsOf = (ctx: SnapContext): SnapPoint[] => [
  ...ctx.shapes.flatMap((s) => (s.kind === "circle" ? [{ id: s.id, x: s.cx, y: s.cy }] : [])),
  ...(ctx.points ?? []),
];

function sharedCentre(p: Pt, ctx: SnapContext): SnapPoint | null {
  const near = anchorsOf(ctx).filter((a) => dist(p, a) <= ctx.tolerance);
  return near.length > 0 ? near.reduce((a, b) => (dist(p, b) < dist(p, a) ? b : a)) : null;
}

function byCost(loci: Locus[], ctx: SnapContext): Locus[] {
  const cost = (l: Locus) => l.distance + l.rank * ctx.tolerance * 0.08;
  return loci.sort((a, b) => cost(a) - cost(b));
}

function centerLoci(p: Pt, r: number, ctx: SnapContext): Locus[] {
  const loci: Locus[] = [];
  const add = (curve: Shape, kind: SnapKind, rank: number, shapeId?: string, reach = ctx.tolerance, holds?: Locus["holds"]) => {
    const distance = distanceToShape(curve, p);
    if (distance <= reach) loci.push({ curve, holds, kind, shapeId, distance, rank });
  };
  if (ctx.center) {
    add(vertical(ctx.center.x), "axis", 1);
    add(horizontal(ctx.center.y), "axis", 1);
  }
  if (r > 0) for (const { other, curve, holds } of tangencies(r, ctx)) add(curve, "tangent", other.kind === "line" ? 2 : 0, other.id, undefined, holds);
  for (const s of ctx.shapes) if (s.kind === "circle") add(s, "on-rim", 3, s.id);
  for (const a of anchorsOf(ctx)) {
    add(vertical(a.x), "aligned", 2, a.id);
    add(horizontal(a.y), "aligned", 2, a.id);
  }
  if (ctx.module) {
    add(vertical(nearestLine(p.x, ctx.module)), "grid", 4, undefined, gridReach(ctx));
    add(horizontal(nearestLine(p.y, ctx.module)), "grid", 4, undefined, gridReach(ctx));
  }
  return byCost(loci, ctx).filter((l, i) => i < 10 || l.kind === "grid");
}

function hintFor(locus: Locus, at: Pt, ctx: SnapContext): SnapHint {
  const hint: SnapHint = { kind: locus.kind, from: at };
  if (locus.shapeId) hint.shapeId = locus.shapeId;
  const anchor = anchorsOf(ctx).find((a) => a.id === locus.shapeId);
  const line = ctx.shapes.find((s) => s.id === locus.shapeId);
  const corner = ctx.corners?.find(({ arc }) => arc.id === locus.shapeId);
  if (corner) hint.to = { x: corner.arc.cx, y: corner.arc.cy };
  else if (anchor) hint.to = { x: anchor.x, y: anchor.y };
  else if (line) {
    hint.to = nearestOnShape(line, at);
    if (line.kind === "line" && !onStretch(line, hint.to, ctx.ends)) hint.kind = "aligned";
  } else if (locus.kind === "axis") hint.to = ctx.center;
  else if (locus.kind === "grid" && locus.curve.kind === "line") hint.axis = locus.curve.angle === 0 ? "x" : "y";
  return hint;
}

/** Where two of these conditions hold at once close to `p`, or else the place where the first one that can does. */
function restOn(p: Pt, loci: Locus[], ctx: SnapContext): { at: Pt; holding: Locus[] } | null {
  const met = ({ holds }: Locus, at: Pt) => !holds || holds(at);
  // On a strict grid two of its lines always cross close by, so there is no need to settle for one condition.
  const limit = ctx.strictGrid ? Infinity : ctx.tolerance * 1.3;

  let best: { at: Pt; score: number } | null = null;
  for (let i = 0; i < loci.length; i++) {
    for (let j = i + 1; j < loci.length; j++) {
      for (const at of intersect(loci[i].curve, loci[j].curve)) {
        const d = dist(at, p);
        if (d > limit || !met(loci[i], at) || !met(loci[j], at)) continue;
        const score = d + (loci[i].rank + loci[j].rank) * ctx.tolerance * 0.05;
        if (!best || score < best.score) best = { at, score };
      }
    }
  }
  if (best) {
    const { at } = best;
    // Three or more conditions often meet in one spot (that is what a grid is), so report every one that holds.
    const holding = loci.filter((l) => distanceToShape(l.curve, at) < 1e-6 && met(l, at));
    const useful = holding.filter((l) => l.kind !== "grid");
    return { at, holding: (useful.length > 0 ? useful : holding).slice(0, 4) };
  }
  const nearest = loci.find((l) => met(l, nearestOnShape(l.curve, p)));
  return nearest ? { at: nearestOnShape(nearest.curve, p), holding: [nearest] } : null;
}

/** Snap a moving centre. `r` is the moving circle's radius, or 0 for a bare point. */
export function snapCenter(p: Pt, r: number, ctx: SnapContext): { x: number; y: number; hints: SnapHint[] } {
  const shared = sharedCentre(p, ctx);
  if (shared) {
    const at = { x: shared.x, y: shared.y };
    return { ...at, hints: [{ kind: "concentric", shapeId: shared.id, from: at }] };
  }

  const rest = restOn(p, centerLoci(p, r, ctx), ctx);
  if (!rest) return { x: p.x, y: p.y, hints: [] };
  return { ...rest.at, hints: rest.holding.map((l) => hintFor(l, rest.at, ctx)) };
}

/**
 * Snap a radius while the centre stays put. `confirm` picks the relations that really come
 * about at a radius. One that brings none is passed over.
 */
export function snapResize(
  c: Pt,
  r: number,
  ctx: SnapContext,
  confirm: (r: number, hints: SnapHint[]) => SnapHint[] = (_, hints) => hints,
): { r: number; hints: SnapHint[] } {
  const candidates: { r: number; hint: SnapHint; rank: number }[] = [];
  const add = (value: number, rank: number, hint: SnapHint, reach = ctx.tolerance) => {
    if (value >= SMALLEST && Math.abs(value - r) <= reach) candidates.push({ r: value, rank, hint });
  };
  if (ctx.snapRadius) add(ctx.snapRadius(r), 0, { kind: "scale" }, ctx.scaleTolerance);
  // On a scale the radius itself counts. Without one, the rim can come to rest on a grid line.
  else if (ctx.module) {
    for (const axis of ["x", "y"] as const) {
      for (const side of [-1, 1]) {
        const line = nearestLine(c[axis] + side * r, ctx.module);
        add((line - c[axis]) * side, 3, { kind: "grid", axis, from: { ...c, [axis]: line } }, gridReach(ctx));
      }
    }
  }
  for (const s of ctx.shapes) {
    if (s.kind === "line") {
      const to = nearestOnShape(s, c);
      const touches = onStretch(s, to, ctx.ends);
      if (touches || !ctx.strictScale) add(Math.abs(lineDistance(s, c)), 1, { kind: touches ? "tangent" : "aligned", shapeId: s.id, from: c, to });
      continue;
    }
    const center = { x: s.cx, y: s.cy };
    const d = dist(c, center);
    add(s.r, 2, { kind: "equal", shapeId: s.id, from: c, to: center });
    if (d < 1e-6) continue;
    add(Math.abs(d - s.r), 1, { kind: "tangent", shapeId: s.id, from: c, to: center });
    add(d + s.r, 1, { kind: "tangent", shapeId: s.id, from: c, to: center });
    if (!ctx.strictScale) add(d, 2, { kind: "through-center", shapeId: s.id, from: c, to: center });
  }
  for (const corner of ctx.corners ?? []) {
    const { id, cx, cy, r: own } = corner.arc;
    const to = { x: cx, y: cy };
    const d = dist(c, to);
    for (const value of [Math.abs(d - own), d + own]) if (d > 1e-6 && meetsCorner(corner, c, value)) add(value, 1, { kind: "tangent", shapeId: id, from: c, to });
  }
  const score = (k: (typeof candidates)[number]) => Math.abs(k.r - r) + k.rank * ctx.tolerance * 0.1;
  candidates.sort((a, b) => score(a) - score(b));
  for (const best of candidates) {
    const together = candidates.filter((k) => Math.abs(k.r - best.r) < 1e-6).sort((a, b) => a.rank - b.rank);
    const hints = confirm(best.r, together.map((k) => k.hint));
    if (hints.length > 0) return { r: best.r, hints: hints.slice(0, 3) };
  }
  return { r, hints: [] };
}

/* ------------------------------------------------------------------ */
/* Rectangles, one direction at a time                                 */
/* ------------------------------------------------------------------ */

/** A coordinate worth stopping at. */
interface Mark {
  v: number;
  kind: SnapKind;
  rank: number;
  shapeId?: string;
  to?: Pt;
}

const UPRIGHT = 1e-6;

function marksFor(axis: Axis, value: number, edge: boolean, ctx: SnapContext): Mark[] {
  const marks: Mark[] = [];
  if (ctx.center && !(edge && ctx.centerForMiddle)) marks.push({ v: ctx.center[axis], kind: "axis", rank: 1, to: ctx.center });
  for (const a of anchorsOf(ctx)) marks.push({ v: a[axis], kind: "aligned", rank: edge ? 3 : 2, shapeId: a.id, to: a });
  for (const s of ctx.shapes) {
    if (s.kind === "circle") {
      if (!edge) continue;
      const middle = { x: s.cx, y: s.cy };
      for (const side of [-1, 1]) {
        const to = { ...middle, [axis]: middle[axis] + side * s.r };
        marks.push({ v: to[axis], kind: "tangent", rank: 1, shapeId: s.id, to });
      }
      continue;
    }
    const across = axis === "x" ? Math.cos(s.angle) : Math.sin(s.angle);
    if (1 - Math.abs(across) < UPRIGHT) marks.push({ v: s.offset / across, kind: "aligned", rank: 1, shapeId: s.id });
  }
  if (ctx.module) marks.push({ v: nearestLine(value, ctx.module), kind: "grid", rank: 4 });
  return marks;
}

interface Stop {
  by: number;
  mark: Mark;
}

/** The smallest shift that puts one of `values` on a mark. The first value is the middle, the rest are edges. */
function snapAxis(axis: Axis, values: { v: number; edge: boolean }[], ctx: SnapContext): Stop | null {
  let best: (Stop & { score: number }) | null = null;
  for (const { v, edge } of values) {
    for (const mark of marksFor(axis, v, edge, ctx)) {
      const by = mark.v - v;
      if (Math.abs(by) > (mark.kind === "grid" ? gridReach(ctx) : ctx.tolerance)) continue;
      const score = Math.abs(by) + (mark.rank + (edge ? 0.5 : 0)) * ctx.tolerance * 0.08;
      if (!best || score < best.score) best = { by, mark, score };
    }
  }
  return best;
}

/** The line a stop lies on, drawn from the moving box to what it lines up with. `span` is how far the box reaches along that line. */
function stopHint(axis: Axis, { mark }: Stop, at: Pt, span: [number, number]): SnapHint {
  const from = { ...at, [axis]: mark.v };
  const hint: SnapHint = { kind: mark.kind, from };
  if (mark.shapeId) hint.shapeId = mark.shapeId;
  if (mark.to) hint.to = { ...mark.to, [axis]: mark.v };
  if (mark.kind === "grid") hint.axis = axis;
  if (mark.kind === "tangent" && mark.to) {
    const along = mark.to[axis === "x" ? "y" : "x"];
    if (along < span[0] - TOUCH || along > span[1] + TOUCH) hint.kind = "aligned";
  }
  return hint;
}

const boxStop = (axis: Axis, c: Pt, half: Pt, ctx: SnapContext): Stop | null =>
  snapAxis(axis, [{ v: c[axis], edge: false }, ...(half[axis] > 0 ? [-1, 1].map((side) => ({ v: c[axis] + side * half[axis], edge: true })) : [])], ctx);

/**
 * Snap a box that moves as a whole, by its middle or any of its sides. With
 * `half` at zero this lines up a bare point. `only` keeps the other direction as it is.
 * Its corners are round by `round`, which leaves the sides that much shorter.
 */
export function snapBox(c: Pt, half: Pt, ctx: SnapContext, only?: Axis, round = 0): { x: number; y: number; hints: SnapHint[] } {
  const sx = only === "y" ? null : boxStop("x", c, half, ctx);
  const sy = only === "x" ? null : boxStop("y", c, half, ctx);
  const at = { x: c.x + (sx?.by ?? 0), y: c.y + (sy?.by ?? 0) };
  const shared = sx && sy && sx.mark.kind === "aligned" && sy.mark.kind === "aligned" ? sx.mark.shapeId : undefined;
  if (shared && shared === sy?.mark.shapeId && anchorsOf(ctx).some((a) => a.id === shared && dist(a, at) < 1e-6)) {
    return { ...at, hints: [{ kind: "concentric", shapeId: shared, from: at }] };
  }
  const span = (axis: Axis): [number, number] => [at[axis] - half[axis] + round, at[axis] + half[axis] - round];
  return { ...at, hints: [...(sx ? [stopHint("x", sx, at, span("y"))] : []), ...(sy ? [stopHint("y", sy, at, span("x"))] : [])] };
}

const placed = ({ arc, ends: [a, b] }: RoundCorner, by: Pt): RoundCorner => ({
  arc: { ...arc, cx: arc.cx + by.x, cy: arc.cy + by.y },
  ends: [
    { x: a.x + by.x, y: a.y + by.y },
    { x: b.x + by.x, y: b.y + by.y },
  ],
});

interface CornerTouch extends Locus {
  hint: (at: Pt) => SnapHint;
}

/** Every way for one of `corners` to touch something. They are those of a box with its middle at zero, and the curves are for that middle. */
function cornerTouches(corners: readonly RoundCorner[], p: Pt, ctx: SnapContext): CornerTouch[] {
  return corners.flatMap((corner) => {
    const { arc } = corner;
    return tangencies(arc.r, ctx).flatMap(({ other, curve, holds }): CornerTouch[] => {
      const locus: Shape =
        curve.kind === "circle"
          ? { ...curve, cx: curve.cx - arc.cx, cy: curve.cy - arc.cy }
          : { ...curve, offset: curve.offset - arc.cx * Math.cos(curve.angle) - arc.cy * Math.sin(curve.angle) };
      const distance = distanceToShape(locus, p);
      if (distance > ctx.tolerance) return [];
      const middle = (at: Pt): Pt => ({ x: at.x + arc.cx, y: at.y + arc.cy });
      const meets = (at: Pt): boolean => {
        const own = placed(corner, at);
        if (other.kind === "circle") return meetsCorner(own, { x: other.cx, y: other.cy }, other.r) && (!holds || holds(middle(at)));
        const to = nearestOnShape(other, middle(at));
        return onCorner(own, to) && onStretch(other, to, ctx.ends);
      };
      const hint = (at: Pt): SnapHint => {
        const from = middle(at);
        return { kind: "tangent", shapeId: other.id, from, to: other.kind === "circle" ? { x: other.cx, y: other.cy } : nearestOnShape(other, from) };
      };
      return [{ curve: locus, holds: meets, kind: "tangent", shapeId: other.id, distance, rank: 0, hint }];
    });
  });
}

/** Like `snapBox`, for a box that can also come to rest with one of its round corners against something. */
export function snapRounded(c: Pt, half: Pt, corners: readonly RoundCorner[], ctx: SnapContext): { x: number; y: number; hints: SnapHint[] } {
  const box = snapBox(c, half, ctx, undefined, corners[0].arc.r);
  const touches = cornerTouches(corners, c, ctx);
  if (touches.length === 0) return box;
  const stops = (["x", "y"] as const).flatMap((axis) => {
    const stop = boxStop(axis, c, half, ctx);
    if (!stop) return [];
    const { by, mark } = stop;
    const curve = axis === "x" ? vertical(c.x + by) : horizontal(c.y + by);
    return [{ curve, kind: mark.kind, distance: Math.abs(by), rank: mark.rank }];
  });
  const rest = restOn(c, byCost([...touches, ...stops], ctx), ctx);
  const touching = rest ? touches.filter((t) => rest.holding.includes(t)) : [];
  if (!rest || touching.length === 0) return box;
  // It may still line up with something in one direction.
  const { hints } = snapBox(rest.at, half, { ...ctx, tolerance: 1e-6, strictGrid: false }, undefined, corners[0].arc.r);
  return { ...rest.at, hints: [...touching.map((t) => t.hint(rest.at)), ...hints] };
}

/** Longer side over shorter side of the boxes worth stopping at: the square and the golden rectangle. */
const RATIOS = [1, PHI];

/** Snap a pulled corner or side of a box. `fixed` stays put; `moves` says which coordinates follow the pointer. `round` as for `snapBox`. */
export function snapCorner(
  p: Pt,
  fixed: Pt,
  moves: { x: boolean; y: boolean },
  ctx: SnapContext,
  round = 0,
): { x: number; y: number; hints: SnapHint[] } {
  const stops = {
    x: moves.x ? snapAxis("x", [{ v: p.x, edge: true }], ctx) : null,
    y: moves.y ? snapAxis("y", [{ v: p.y, edge: true }], ctx) : null,
  };
  const at = { x: p.x + (stops.x?.by ?? 0), y: p.y + (stops.y?.by ?? 0) };

  // One side sets the size, the other may then settle on a ratio. A grid line gives way to it: there is always another one near.
  const loose = (axis: Axis) => moves[axis] && (!stops[axis] || (stops[axis].mark.kind === "grid" && !ctx.strictGrid));
  let ratio: { axis: Axis; v: number; value: number; off: number } | null = null;
  for (const axis of ["y", "x"] as const) {
    if (!loose(axis)) continue;
    const other = axis === "x" ? "y" : "x";
    const length = Math.abs(at[other] - fixed[other]);
    if (length < ctx.tolerance * 2) continue;
    const way = p[axis] < fixed[axis] ? -1 : 1;
    for (const value of RATIOS) {
      for (const wanted of [length * value, length / value]) {
        const off = Math.abs(Math.abs(p[axis] - fixed[axis]) - wanted);
        if (off <= ctx.tolerance * (stops[axis] ? GRID_REACH : 1) && (!ratio || off < ratio.off)) ratio = { axis, v: fixed[axis] + way * wanted, value, off };
      }
    }
  }
  const hints: SnapHint[] = [];
  if (ratio) {
    const other = ratio.axis === "x" ? "y" : "x";
    at[ratio.axis] = ratio.v;
    // The spare grid line may still hold, for instance for a square drawn on the grid.
    if (Math.abs((stops[ratio.axis]?.mark.v ?? Infinity) - ratio.v) > 1e-6) stops[ratio.axis] = null;
    hints.push({ kind: "ratio", ratio: ratio.value });
    if (!moves[other]) stops[other] = null;
  }
  const short = Math.min(round, Math.abs(at.x - fixed.x) / 2, Math.abs(at.y - fixed.y) / 2);
  for (const axis of ["x", "y"] as const) {
    const stop = stops[axis];
    const other = axis === "x" ? "y" : "x";
    if (stop) hints.push(stopHint(axis, stop, at, [Math.min(at[other], fixed[other]) + short, Math.max(at[other], fixed[other]) - short]));
  }
  return { ...at, hints };
}
