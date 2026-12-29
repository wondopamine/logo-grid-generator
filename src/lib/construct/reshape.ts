/** Dragging a construction shape without ever breaking or flipping the outline. */
import { arcSpan, segmentEnds, signedAngle } from "./geometry";
import { editShape } from "./solver";
import type { LogoModel, Loop, Pt, Shape, ShapePatch } from "./types";

export interface Reshaped {
  model: LogoModel;
  /** False when the outline could not follow all the way. The model is then as close as it could get. */
  ok: boolean;
}

/** Shorter and shorter steps taken towards a goal that cannot be reached in one. */
const STEPS = 8;
/** A joint that travels further than this round its circle in one step has leapt. */
const LEAP = Math.PI / 4;

interface ArcEnds {
  span: number;
  /** Where the arc starts and ends, as directions from its centre. */
  from: number;
  to: number;
}

function arcsOf(model: LogoModel, loop: Loop): (ArcEnds | null)[] {
  return loop.segments.map((segment, i) => {
    const shape = model.shapes[segment.shape];
    const ends = segmentEnds(loop, i);
    if (shape.kind !== "circle" || !ends) return null;
    const direction = (p: Pt) => Math.atan2(p.y - shape.cy, p.x - shape.cx);
    return { span: arcSpan(shape, segment.dir, ends.from, ends.to), from: direction(ends.from), to: direction(ends.to) };
  });
}

/**
 * True when the outline turned inside out: an arc went from a short stretch to
 * nearly all the way round, or a joint leapt to another side of its circle, as
 * it does when one of two nested circles outgrows the other.
 */
function flipped(before: LogoModel, after: LogoModel): boolean {
  const leapt = (a: number, b: number) => Math.abs(signedAngle(a - b)) > LEAP;
  return after.layers.some((layer, l) =>
    layer.loops.some((loop, o) => {
      const old = arcsOf(before, before.layers[l].loops[o]);
      return arcsOf(after, loop).some((arc, i) => {
        const was = old[i];
        return arc && was && (Math.abs(arc.span - was.span) > Math.PI || leapt(arc.from, was.from) || leapt(arc.to, was.to));
      });
    }),
  );
}

function step(from: LogoModel, shown: LogoModel, id: string, patch: ShapePatch): LogoModel | null {
  const result = editShape(from, id, patch);
  return result.ok && !flipped(shown, result.model) ? result.model : null;
}

/** The value `t` of the way from where `shape` is now to where `patch` wants it. */
function partway(shape: Shape, patch: ShapePatch, t: number): ShapePatch {
  const now = shape as unknown as Record<string, number>;
  return Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, now[key] + (value - now[key]) * t]));
}

/**
 * Move `id` towards `patch`. `origin` is the model when the drag began and
 * `shown` the one on screen. Solving from the origin keeps a drag reversible:
 * going back to the start restores the start. When that fails, continue from
 * what is on screen, and failing that go as far as the outline allows.
 */
export function reshape(origin: LogoModel, shown: LogoModel, id: string, patch: ShapePatch): Reshaped {
  const direct = step(origin, shown, id, patch) ?? step(shown, shown, id, patch);
  if (direct) return { model: direct, ok: true };
  let best = shown;
  let reached = 0;
  let stride = 0.5;
  for (let i = 0; i < STEPS && reached < 1; i++) {
    const t = Math.min(1, reached + stride);
    const next = step(shown, best, id, partway(shown.shapes[id], patch, t));
    if (next) {
      best = next;
      reached = t;
    } else stride /= 2;
  }
  return { model: best, ok: reached >= 1 };
}
