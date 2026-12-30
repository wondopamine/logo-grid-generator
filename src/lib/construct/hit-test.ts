/** Finding the construction shape under the pointer. */
import { arcSpan, dist, distanceToShape, nearestOnShape, segmentEnds } from "./geometry";
import { toLocal } from "./added";
import type { AddedRect } from "./combine";
import { loopPath, shapeLengths } from "./path";
import type { CircleShape, GuideItem, LogoModel, Pt, Shape } from "./types";

export type HitPart = "center" | "rim" | "line";

/** Artboard units. */
const ON_OUTLINE = 0.5;

export interface Hit {
  id: string;
  part: HitPart;
  /** Artboard units. */
  distance: number;
}

/** Distance from `p` to the stretches of outline that `id` draws. */
function outlineDistances(model: LogoModel, p: Pt): Map<string, number> {
  const best = new Map<string, number>();
  for (const layer of model.layers) {
    for (const loop of layer.loops) {
      loop.segments.forEach((segment, i) => {
        const shape = model.shapes[segment.shape];
        const near = nearestOnShape(shape, p);
        const ends = segmentEnds(loop, i);
        let d = dist(near, p);
        if (ends) {
          const inside =
            shape.kind === "circle"
              ? arcSpan(shape, segment.dir, ends.from, near) <= arcSpan(shape, segment.dir, ends.from, ends.to)
              : (near.x - ends.from.x) * (near.x - ends.to.x) + (near.y - ends.from.y) * (near.y - ends.to.y) <= 0;
          if (!inside) d = Math.min(dist(ends.from, p), dist(ends.to, p));
        }
        best.set(shape.id, Math.min(best.get(shape.id) ?? Infinity, d));
      });
    }
  }
  return best;
}

/**
 * Everything within `tolerance` of `p`, nearest first. Shapes can be grabbed by
 * the guide drawn for them, or by the part of the logo's edge they make up, so
 * circles left out of the drawing stay within reach.
 */
export function hitShapes(p: Pt, model: LogoModel, guides: GuideItem[], extra: CircleShape[], tolerance: number): Hit[] {
  const reach = outlineDistances(model, p);
  const offer = (id: string, d: number) => reach.set(id, Math.min(reach.get(id) ?? Infinity, d));
  for (const item of guides) {
    if (item.type === "circle" && item.shapeId) offer(item.shapeId, Math.abs(dist(p, { x: item.cx, y: item.cy }) - item.r));
    if (item.type === "line" && item.shapeId && model.shapes[item.shapeId]) {
      offer(item.shapeId, distanceToShape(model.shapes[item.shapeId], p));
    }
  }
  for (const c of extra) offer(c.id, distanceToShape(c, p));
  return [...reach]
    .filter(([, distance]) => distance <= tolerance)
    .map(([id, distance]): Hit => ({ id, part: model.shapes[id]?.kind === "line" ? "line" : "rim", distance }))
    .sort((a, b) => a.distance - b.distance);
}

/** Whether `id` draws the logo's outline at `p`, and not only the construction around it. */
export const drawsAt = (model: LogoModel, id: string, p: Pt): boolean => (outlineDistances(model, p).get(id) ?? Infinity) < ON_OUTLINE;

/** Artboard units. Snapping is exact, so this only allows for rounding. */
const TOUCHES = 0.01;

/** Where two shapes touch without crossing, or null. */
function touchPoint(a: Shape, b: Shape): Pt | null {
  if (a.kind === "line") return b.kind === "line" ? null : touchPoint(b, a);
  const middle = { x: a.cx, y: a.cy };
  if (b.kind === "line") return Math.abs(distanceToShape(b, middle) - a.r) < TOUCHES ? nearestOnShape(b, middle) : null;
  const apart = dist(middle, { x: b.cx, y: b.cy });
  if (apart < TOUCHES || Math.min(Math.abs(apart - a.r - b.r), Math.abs(apart - Math.abs(a.r - b.r))) > TOUCHES) return null;
  const [large, small] = a.r >= b.r ? [a, b] : [b, a];
  // Seen from the middle of the larger one, the smaller one lies that way whether it is inside or outside.
  return nearestOnShape(large, { x: small.cx, y: small.cy });
}

/** Whether these shapes touch where both of them are an edge of the logo, and not only as construction. */
export const touchInLogo = (model: LogoModel, one: Shape[], other: Shape[]): boolean =>
  one.some((a) =>
    other.some((b) => {
      const at = touchPoint(a, b);
      return at !== null && drawsAt(model, a.id, at) && drawsAt(model, b.id, at);
    }),
  );

/** SVG path of every stretch of outline that `id` draws. */
export function shapeOutline(model: LogoModel, id: string): string {
  return model.layers
    .flatMap((layer) => layer.loops)
    .flatMap((loop) =>
      loop.segments.map((segment, i) => {
        if (segment.shape !== id) return "";
        const ends = segmentEnds(loop, i);
        return loopPath(model, {
          id: loop.id,
          closed: !ends,
          segments: [segment],
          joints: [],
          ...(ends && { start: ends.from, end: ends.to }),
        });
      }),
    )
    .join("");
}

/** Share of a circle the logo's outline must follow before the circle reads as a shape of its own. */
const WHOLE_SHARE = 0.5;
const wholes = new WeakMap<LogoModel, CircleShape[]>();

/** The circles one sees as circles in the logo, the smallest first. The others only lend it a curve. */
export function wholeCircles(model: LogoModel): CircleShape[] {
  const known = wholes.get(model);
  if (known) return known;
  const drawn = shapeLengths(model);
  const found = Object.values(model.shapes)
    .filter((s): s is CircleShape => s.kind === "circle" && (drawn[s.id] ?? 0) >= WHOLE_SHARE * 2 * Math.PI * s.r)
    .sort((a, b) => a.r - b.r);
  wholes.set(model, found);
  return found;
}

/** Which side or corner of a rectangle is held: -1 left or top, 1 right or bottom, 0 neither. */
export interface Grip {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}

/** Share of a shape, from its edge to its middle, that belongs to the edge. The rest moves it. */
const RIM_SHARE = 0.35;

/** How far from its middle a shape can be picked up by it. */
export const innerReach = (shape: { r: number } | { width: number; height: number }) =>
  "r" in shape ? shape.r : Math.min(shape.width, shape.height) / 2;

/** How far inside the edge of a shape still counts as its edge, so that thin and small shapes can be moved too. */
export const rimDepth = (shape: Parameters<typeof innerReach>[0], tolerance: number) => Math.min(tolerance, innerReach(shape) * RIM_SHARE);

/** The side or corner of a rectangle under the pointer. Corners reach a little further, since they are what people aim for. */
export function hitRect(rect: AddedRect, p: Pt, tolerance: number): { grip: Grip; distance: number } | null {
  const q = toLocal(rect, p);
  const [hw, hh] = [rect.width / 2, rect.height / 2];
  const [right, bottom] = [q.x < 0 ? -1 : 1, q.y < 0 ? -1 : 1] as const;
  const [dx, dy] = [Math.abs(q.x) - hw, Math.abs(q.y) - hh];
  const depth = -rimDepth(rect, tolerance);
  // In the middle part of a thin bar neither of the long sides is meant.
  if (dx < depth && dy < depth) return null;
  const corner = Math.hypot(dx, dy);
  // On a small rectangle the corners must leave room for the sides between them.
  if (corner <= Math.min(tolerance * 1.4, Math.max(tolerance * 0.5, Math.min(hw, hh) * 0.6))) return { grip: { x: right, y: bottom }, distance: Math.min(corner, tolerance) };
  const upright = dy <= 0 && dx >= depth && dx <= tolerance;
  const level = dx <= 0 && dy >= depth && dy <= tolerance;
  if (upright && (!level || Math.abs(dx) <= Math.abs(dy))) return { grip: { x: right, y: 0 }, distance: Math.abs(dx) };
  if (level) return { grip: { x: 0, y: bottom }, distance: Math.abs(dy) };
  return null;
}
