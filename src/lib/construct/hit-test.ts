/** Finding the construction shape under the pointer. */
import { arcSpan, dist, distanceToShape, nearestOnShape, segmentEnds } from "./geometry";
import { toLocal } from "./added";
import type { AddedRect } from "./combine";
import { loopPath } from "./path";
import type { CircleShape, GuideItem, LogoModel, Pt } from "./types";

export type HitPart = "center" | "rim" | "line";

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

/** Which side or corner of a rectangle is held: -1 left or top, 1 right or bottom, 0 neither. */
export interface Grip {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}

/** The side or corner of a rectangle under the pointer. Corners reach a little further, since they are what people aim for. */
export function hitRect(rect: AddedRect, p: Pt, tolerance: number): { grip: Grip; distance: number } | null {
  const q = toLocal(rect, p);
  const [hw, hh] = [rect.width / 2, rect.height / 2];
  const [right, bottom] = [q.x < 0 ? -1 : 1, q.y < 0 ? -1 : 1] as const;
  const [dx, dy] = [Math.abs(q.x) - hw, Math.abs(q.y) - hh];
  const corner = Math.hypot(dx, dy);
  // On a small rectangle the corners must leave room for the sides between them.
  if (corner <= Math.min(tolerance * 1.4, Math.max(tolerance * 0.5, Math.min(hw, hh) * 0.6))) return { grip: { x: right, y: bottom }, distance: Math.min(corner, tolerance) };
  const upright = dy <= 0 && Math.abs(dx) <= tolerance;
  const level = dx <= 0 && Math.abs(dy) <= tolerance;
  if (upright && (!level || Math.abs(dx) <= Math.abs(dy))) return { grip: { x: right, y: 0 }, distance: Math.abs(dx) };
  if (level) return { grip: { x: 0, y: bottom }, distance: Math.abs(dy) };
  return null;
}
