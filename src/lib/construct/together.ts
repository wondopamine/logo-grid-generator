/** Several added shapes taken as one: where they are, which way they lean, and the same shapes turned. */
import { combineShapes, type AddedShape } from "./combine";
import { arcSpan, dist, segmentEnds, signedAngle } from "./geometry";
import { modelBounds } from "./path";
import { EXACT } from "./scale";
import type { LogoModel, Loop, Pt } from "./types";

const NOTHING: LogoModel = { shapes: {}, layers: [], mirrorX: null, pairs: [] };

/** What these shapes draw on their own. An overlap that cuts leaves a hole of the same form, so it is measured as if it were added. */
const drawnBy = (shapes: AddedShape[]): LogoModel => combineShapes(NOTHING, shapes);

/** The middle of the box around the shapes themselves. */
export function middleOf(shapes: AddedShape[]): Pt {
  // A turned rectangle reaches no further than its corners.
  const reach = (s: AddedShape) => (s.kind === "circle" ? s.r : Math.hypot(s.width, s.height) / 2);
  const middle = (at: (s: AddedShape) => number) => (Math.min(...shapes.map((s) => at(s) - reach(s))) + Math.max(...shapes.map((s) => at(s) + reach(s)))) / 2;
  return { x: middle((s) => s.cx), y: middle((s) => s.cy) };
}

/** The middle of the box around what these shapes draw, or around the shapes themselves when they draw nothing. */
export function inkMiddle(shapes: AddedShape[]): Pt {
  const { x, y, width, height } = modelBounds(drawnBy(shapes));
  return width > 0 ? { x: x + width / 2, y: y + height / 2 } : middleOf(shapes);
}

/** Points on every arc of an outline, for its area. */
const PER_ARC = 32;

function polygon(model: LogoModel, loop: Loop): Pt[] {
  return loop.segments.flatMap(({ shape: id, dir }, i) => {
    const shape = model.shapes[id];
    const ends = segmentEnds(loop, i);
    if (shape.kind === "line") return ends ? [ends.from] : [];
    const start = ends ? Math.atan2(ends.from.y - shape.cy, ends.from.x - shape.cx) : 0;
    const span = ends ? arcSpan(shape, dir, ends.from, ends.to) : 2 * Math.PI;
    return Array.from({ length: PER_ARC }, (_, k) => {
      const angle = start + (dir * span * k) / PER_ARC;
      return { x: shape.cx + shape.r * Math.cos(angle), y: shape.cy + shape.r * Math.sin(angle) };
    });
  });
}

/**
 * Where these shapes balance. Turning them about it leaves it in place, which is not true of the
 * middle of a box: turned step by step they would wander off.
 */
export function balanceOf(shapes: AddedShape[]): Pt {
  const model = drawnBy(shapes);
  let [area, x, y] = [0, 0, 0];
  for (const loop of model.layers.flatMap((layer) => layer.loops)) {
    const points = polygon(model, loop);
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length];
      const part = p.x * q.y - q.x * p.y;
      area += part;
      x += (p.x + q.x) * part;
      y += (p.y + q.y) * part;
    });
  }
  if (Math.abs(area) > EXACT) return { x: x / (3 * area), y: y / (3 * area) };
  const mean = (at: (s: AddedShape) => number) => shapes.reduce((sum, s) => sum + at(s), 0) / shapes.length;
  return { x: mean((s) => s.cx), y: mean((s) => s.cy) };
}

/** The way from the middle of the first shape to that of the next one elsewhere, above -π and up to π. null when all share one middle. */
export function leanOf([first, ...others]: AddedShape[]): number | null {
  const next = others.find((s) => dist({ x: s.cx, y: s.cy }, { x: first.cx, y: first.cy }) > EXACT);
  if (!next) return null;
  const angle = Math.atan2(next.cy - first.cy, next.cx - first.cx);
  // Straight to the left can come out either way, by a rounding error. It should read the same each time.
  return angle < 1e-9 - Math.PI ? Math.PI : angle;
}

/** The shape turned about a point, clockwise on screen. */
export function turned<S extends AddedShape>(shape: S, about: Pt, by: number): S {
  const [cos, sin] = [Math.cos(by), Math.sin(by)];
  const [dx, dy] = [shape.cx - about.x, shape.cy - about.y];
  const place = { cx: about.x + dx * cos - dy * sin, cy: about.y + dx * sin + dy * cos };
  return shape.kind === "circle" ? { ...shape, ...place } : { ...shape, ...place, angle: signedAngle(shape.angle + by) };
}
