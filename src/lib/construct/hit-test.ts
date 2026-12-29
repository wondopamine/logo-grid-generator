/** Finding the construction shape under the pointer. */
import { arcSpan, dist, distanceToShape, nearestOnShape, segmentEnds } from "./geometry";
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
