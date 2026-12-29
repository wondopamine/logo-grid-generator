/**
 * Smart snapping. While a circle is dragged this finds the exact position or
 * radius the designer is probably aiming for: concentric, aligned, tangent,
 * centred on another circle's rim, on the grid, or on the proportion scale.
 *
 * Every condition on a moving centre is itself a line or a circle ("tangent to
 * A" means "on a circle around A"), so two conditions at once are simply where
 * two of those curves cross.
 */
import { dist, distanceToShape, intersect, lineDistance, nearestOnShape } from "./geometry";
import { PHI, type CircleShape, type LineShape, type Pt, type Shape } from "./types";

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

export interface SnapContext {
  /** Everything that can be snapped to. Exclude the shape being moved. */
  shapes: readonly Shape[];
  /** The stretches of a line that are really drawn. Further out, a circle can line up with it but not touch it. */
  ends?: ReadonlyMap<string, readonly (readonly [Pt, Pt])[]>;
  points?: readonly SnapPoint[];
  /** Capture distance in artboard units. Keep it constant on screen: pixels / zoom. */
  tolerance: number;
  /** Centre lines of the composition. */
  center?: Pt;
  /** Square grid, lines passing through (500, 500). */
  module?: number;
  /** Everything goes to the grid that does not catch on something nearer. */
  strictGrid?: boolean;
  /** Nearest radius on the proportion scale. */
  snapRadius?: (r: number) => number;
  /** How far the scale reaches. Its steps lie far apart, so it can pull harder than the rest. */
  scaleTolerance?: number;
}

interface Locus {
  curve: Shape;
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

/** Whether `p`, a point on `line`, lies on a stretch that is drawn. */
export function onStretch(line: LineShape, p: Pt, ends: SnapContext["ends"], slack = TOUCH): boolean {
  const stretches = ends?.get(line.id);
  return !stretches || stretches.some(([a, b]) => dist(a, p) + dist(p, b) <= dist(a, b) + slack);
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

function centerLoci(p: Pt, r: number, ctx: SnapContext): Locus[] {
  const loci: Locus[] = [];
  const add = (curve: Shape, kind: SnapKind, rank: number, shapeId?: string, reach = ctx.tolerance) => {
    const distance = distanceToShape(curve, p);
    if (distance <= reach) loci.push({ curve, kind, shapeId, distance, rank });
  };
  if (ctx.center) {
    add(vertical(ctx.center.x), "axis", 1);
    add(horizontal(ctx.center.y), "axis", 1);
  }
  for (const s of ctx.shapes) {
    if (s.kind === "line") {
      if (r <= 0) continue;
      add({ ...s, offset: s.offset + r }, "tangent", 2, s.id);
      add({ ...s, offset: s.offset - r }, "tangent", 2, s.id);
      continue;
    }
    if (r > 0) {
      add(around(s, s.r + r), "tangent", 0, s.id);
      if (Math.abs(s.r - r) > ctx.tolerance) add(around(s, Math.abs(s.r - r)), "tangent", 0, s.id);
    }
    add(around(s, s.r), "on-rim", 3, s.id);
  }
  for (const a of anchorsOf(ctx)) {
    add(vertical(a.x), "aligned", 2, a.id);
    add(horizontal(a.y), "aligned", 2, a.id);
  }
  if (ctx.module) {
    add(vertical(nearestLine(p.x, ctx.module)), "grid", 4, undefined, gridReach(ctx));
    add(horizontal(nearestLine(p.y, ctx.module)), "grid", 4, undefined, gridReach(ctx));
  }
  const cost = (l: Locus) => l.distance + l.rank * ctx.tolerance * 0.08;
  loci.sort((a, b) => cost(a) - cost(b));
  return loci.filter((l, i) => i < 10 || l.kind === "grid");
}

function hintFor(locus: Locus, at: Pt, ctx: SnapContext): SnapHint {
  const hint: SnapHint = { kind: locus.kind, from: at };
  if (locus.shapeId) hint.shapeId = locus.shapeId;
  const anchor = anchorsOf(ctx).find((a) => a.id === locus.shapeId);
  const line = ctx.shapes.find((s) => s.id === locus.shapeId);
  if (anchor) hint.to = { x: anchor.x, y: anchor.y };
  else if (line) {
    hint.to = nearestOnShape(line, at);
    if (line.kind === "line" && !onStretch(line, hint.to, ctx.ends)) hint.kind = "aligned";
  } else if (locus.kind === "axis") hint.to = ctx.center;
  else if (locus.kind === "grid" && locus.curve.kind === "line") hint.axis = locus.curve.angle === 0 ? "x" : "y";
  return hint;
}

/** Snap a moving centre. `r` is the moving circle's radius, or 0 for a bare point. */
export function snapCenter(p: Pt, r: number, ctx: SnapContext): { x: number; y: number; hints: SnapHint[] } {
  const shared = sharedCentre(p, ctx);
  if (shared) {
    const at = { x: shared.x, y: shared.y };
    return { ...at, hints: [{ kind: "concentric", shapeId: shared.id, from: at }] };
  }

  const loci = centerLoci(p, r, ctx);
  if (loci.length === 0) return { x: p.x, y: p.y, hints: [] };
  // On a strict grid two of its lines always cross close by, so there is no need to settle for one condition.
  const limit = ctx.strictGrid ? Infinity : ctx.tolerance * 1.3;

  let best: { at: Pt; pair: [Locus, Locus]; score: number } | null = null;
  for (let i = 0; i < loci.length; i++) {
    for (let j = i + 1; j < loci.length; j++) {
      for (const at of intersect(loci[i].curve, loci[j].curve)) {
        const d = dist(at, p);
        if (d > limit) continue;
        const score = d + (loci[i].rank + loci[j].rank) * ctx.tolerance * 0.05;
        if (!best || score < best.score) best = { at, pair: [loci[i], loci[j]], score };
      }
    }
  }
  if (best) {
    const { at } = best;
    // Three or more conditions often meet in one spot (that is what a grid is), so report every one that holds.
    const holding = loci.filter((l) => distanceToShape(l.curve, at) < 1e-6);
    const useful = holding.filter((l) => l.kind !== "grid");
    return { ...at, hints: (useful.length > 0 ? useful : holding).slice(0, 4).map((l) => hintFor(l, at, ctx)) };
  }
  const at = nearestOnShape(loci[0].curve, p);
  return { ...at, hints: [hintFor(loci[0], at, ctx)] };
}

/** Snap a radius while the centre stays put. */
export function snapResize(c: Pt, r: number, ctx: SnapContext): { r: number; hints: SnapHint[] } {
  const candidates: { r: number; hint: SnapHint; rank: number }[] = [];
  const add = (value: number, rank: number, hint: SnapHint, reach = ctx.tolerance) => {
    if (value > 0.5 && Math.abs(value - r) <= reach) candidates.push({ r: value, rank, hint });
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
      add(Math.abs(lineDistance(s, c)), 1, { kind: onStretch(s, to, ctx.ends) ? "tangent" : "aligned", shapeId: s.id, from: c, to });
      continue;
    }
    const center = { x: s.cx, y: s.cy };
    const d = dist(c, center);
    add(s.r, 2, { kind: "equal", shapeId: s.id, from: c, to: center });
    if (d < 1e-6) continue;
    add(Math.abs(d - s.r), 1, { kind: "tangent", shapeId: s.id, from: c, to: center });
    add(d + s.r, 1, { kind: "tangent", shapeId: s.id, from: c, to: center });
    add(d, 2, { kind: "through-center", shapeId: s.id, from: c, to: center });
  }
  if (candidates.length === 0) return { r, hints: [] };
  const score = (k: (typeof candidates)[number]) => Math.abs(k.r - r) + k.rank * ctx.tolerance * 0.1;
  const best = candidates.reduce((a, b) => (score(b) < score(a) ? b : a));
  return { r: best.r, hints: candidates.filter((k) => Math.abs(k.r - best.r) < 1e-6).sort((a, b) => a.rank - b.rank).slice(0, 3).map((k) => k.hint) };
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
  if (ctx.center) marks.push({ v: ctx.center[axis], kind: "axis", rank: 1, to: ctx.center });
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

/**
 * Snap a box that moves as a whole, by its middle or any of its sides. With
 * `half` at zero this lines up a bare point. `only` keeps the other direction as it is.
 */
export function snapBox(c: Pt, half: Pt, ctx: SnapContext, only?: Axis): { x: number; y: number; hints: SnapHint[] } {
  const values = (axis: Axis) => [
    { v: c[axis], edge: false },
    ...(half[axis] > 0 ? [-1, 1].map((side) => ({ v: c[axis] + side * half[axis], edge: true })) : []),
  ];
  const sx = only === "y" ? null : snapAxis("x", values("x"), ctx);
  const sy = only === "x" ? null : snapAxis("y", values("y"), ctx);
  const at = { x: c.x + (sx?.by ?? 0), y: c.y + (sy?.by ?? 0) };
  const shared = sx && sy && sx.mark.kind === "aligned" && sy.mark.kind === "aligned" ? sx.mark.shapeId : undefined;
  if (shared && shared === sy?.mark.shapeId && anchorsOf(ctx).some((a) => a.id === shared && dist(a, at) < 1e-6)) {
    return { ...at, hints: [{ kind: "concentric", shapeId: shared, from: at }] };
  }
  const span = (axis: Axis): [number, number] => [at[axis] - half[axis], at[axis] + half[axis]];
  return { ...at, hints: [...(sx ? [stopHint("x", sx, at, span("y"))] : []), ...(sy ? [stopHint("y", sy, at, span("x"))] : [])] };
}

/** Longer side over shorter side of the boxes worth stopping at: the square and the golden rectangle. */
const RATIOS = [1, PHI];

/** Snap a pulled corner or side of a box. `fixed` stays put; `moves` says which coordinates follow the pointer. */
export function snapCorner(
  p: Pt,
  fixed: Pt,
  moves: { x: boolean; y: boolean },
  ctx: SnapContext,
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
  for (const axis of ["x", "y"] as const) {
    const stop = stops[axis];
    const other = axis === "x" ? "y" : "x";
    if (stop) hints.push(stopHint(axis, stop, at, [Math.min(at[other], fixed[other]), Math.max(at[other], fixed[other])]));
  }
  return { ...at, hints };
}
