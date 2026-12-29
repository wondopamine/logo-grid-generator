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
import type { CircleShape, LineShape, Pt, Shape } from "./types";

export type SnapKind = "concentric" | "aligned" | "tangent" | "on-rim" | "grid" | "axis" | "scale" | "equal" | "through-center";

export interface SnapHint {
  kind: SnapKind;
  /** The shape this relates to, when there is one. */
  shapeId?: string;
  /** Guide line to draw: from the moving circle to what it snapped to. */
  from?: Pt;
  to?: Pt;
}

export interface SnapContext {
  /** Everything that can be snapped to. Exclude the shape being moved. */
  shapes: readonly Shape[];
  /** Capture distance in artboard units. Keep it constant on screen: pixels / zoom. */
  tolerance: number;
  /** Centre lines of the composition. */
  center?: Pt;
  /** Square grid, lines passing through (500, 500). */
  module?: number;
  /** Nearest radius on the proportion scale. */
  snapRadius?: (r: number) => number;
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

function centerLoci(p: Pt, r: number, ctx: SnapContext): Locus[] {
  const loci: Locus[] = [];
  const add = (curve: Shape, kind: SnapKind, rank: number, shapeId?: string, reach = 1) => {
    const distance = distanceToShape(curve, p);
    if (distance <= ctx.tolerance * reach) loci.push({ curve, kind, shapeId, distance, rank });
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
    add(vertical(s.cx), "aligned", 2, s.id);
    add(horizontal(s.cy), "aligned", 2, s.id);
    if (r > 0) {
      add(around(s, s.r + r), "tangent", 0, s.id);
      if (Math.abs(s.r - r) > ctx.tolerance) add(around(s, Math.abs(s.r - r)), "tangent", 0, s.id);
    }
    add(around(s, s.r), "on-rim", 3, s.id);
  }
  if (ctx.module) {
    // Grid lines are everywhere, so they only capture from close by.
    add(vertical(nearestLine(p.x, ctx.module)), "grid", 4, undefined, 0.6);
    add(horizontal(nearestLine(p.y, ctx.module)), "grid", 4, undefined, 0.6);
  }
  return loci.sort((a, b) => a.distance + a.rank * ctx.tolerance * 0.08 - (b.distance + b.rank * ctx.tolerance * 0.08)).slice(0, 10);
}

function hintFor(locus: Locus, at: Pt, shapes: readonly Shape[]): SnapHint {
  const target = shapes.find((s) => s.id === locus.shapeId);
  const hint: SnapHint = { kind: locus.kind, from: at };
  if (locus.shapeId) hint.shapeId = locus.shapeId;
  if (target?.kind === "circle") hint.to = { x: target.cx, y: target.cy };
  else if (target) hint.to = nearestOnShape(target, at);
  return hint;
}

/** Snap a moving centre. `r` is the moving circle's radius, or 0 for a bare point. */
export function snapCenter(p: Pt, r: number, ctx: SnapContext): { x: number; y: number; hints: SnapHint[] } {
  let concentric: CircleShape | null = null;
  for (const s of ctx.shapes) {
    if (s.kind !== "circle") continue;
    const d = dist(p, { x: s.cx, y: s.cy });
    if (d <= ctx.tolerance && (!concentric || d < dist(p, { x: concentric.cx, y: concentric.cy }))) concentric = s;
  }
  if (concentric) {
    return { x: concentric.cx, y: concentric.cy, hints: [{ kind: "concentric", shapeId: concentric.id, from: { x: concentric.cx, y: concentric.cy } }] };
  }

  const loci = centerLoci(p, r, ctx);
  if (loci.length === 0) return { x: p.x, y: p.y, hints: [] };

  let best: { at: Pt; pair: [Locus, Locus]; score: number } | null = null;
  for (let i = 0; i < loci.length; i++) {
    for (let j = i + 1; j < loci.length; j++) {
      for (const at of intersect(loci[i].curve, loci[j].curve)) {
        const d = dist(at, p);
        if (d > ctx.tolerance * 1.3) continue;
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
    return { ...at, hints: (useful.length > 0 ? useful : holding).slice(0, 4).map((l) => hintFor(l, at, ctx.shapes)) };
  }
  const at = nearestOnShape(loci[0].curve, p);
  return { ...at, hints: [hintFor(loci[0], at, ctx.shapes)] };
}

/** Snap a radius while the centre stays put. */
export function snapResize(c: Pt, r: number, ctx: SnapContext): { r: number; hints: SnapHint[] } {
  const candidates: { r: number; hint: SnapHint; rank: number }[] = [];
  const add = (value: number, rank: number, hint: SnapHint) => {
    if (value > 0.5 && Math.abs(value - r) <= ctx.tolerance) candidates.push({ r: value, rank, hint });
  };
  if (ctx.snapRadius) add(ctx.snapRadius(r), 0, { kind: "scale" });
  if (ctx.module) add(Math.max(0.5, Math.round((r / ctx.module) * 2) / 2) * ctx.module, 3, { kind: "grid" });
  for (const s of ctx.shapes) {
    if (s.kind === "line") {
      const to = nearestOnShape(s, c);
      add(Math.abs(lineDistance(s, c)), 1, { kind: "tangent", shapeId: s.id, from: c, to });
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
