/** Dragging a construction shape without ever breaking, flipping or folding the outline. */
import { arcSpan, dist, intersect, lineDistance, segmentEnds, signedAngle } from "./geometry";
import { followEdit } from "./solver";
import type { LogoModel, Loop, Pt, Segment, Shape, ShapePatch } from "./types";

export interface Reshaped {
  model: LogoModel;
  /** False when the outline could not follow all the way. The model is then as close as it could get. */
  ok: boolean;
}

/** A joint that travels further than this round its circle in one step has leapt. */
const LEAP = Math.PI / 4;
/** Artboard units that a drag may fall short before it looks for a way round. */
const NEAR = 1;
/** Artboard units. Outlines that overlap by less only touch: the solver closes joints far more tightly than this. */
const TOUCH = 1e-4;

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
      if (loop === before.layers[l].loops[o]) return false;
      const old = arcsOf(before, before.layers[l].loops[o]);
      return arcsOf(after, loop).some((arc, i) => {
        const was = old[i];
        return arc && was && (Math.abs(arc.span - was.span) > Math.PI || leapt(arc.from, was.from) || leapt(arc.to, was.to));
      });
    }),
  );
}

/* ------------------------------------------------------------------ */
/* Crossings                                                           */
/* ------------------------------------------------------------------ */

type Ends = NonNullable<ReturnType<typeof segmentEnds>>;

interface Edge {
  /** Which outline it belongs to. Only edges of one layer can cross. */
  layer: number;
  loop: number;
  segment: Segment;
  shape: Shape;
  /** null for a full circle. */
  ends: Ends | null;
  /** The edge it runs into without a corner, by place in the list of edges. */
  smooth: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The smallest upright box around an edge. */
function boxOf(shape: Shape, dir: 1 | -1, ends: Ends | null) {
  if (shape.kind === "line") {
    const { from, to } = ends!;
    return { x0: Math.min(from.x, to.x), y0: Math.min(from.y, to.y), x1: Math.max(from.x, to.x), y1: Math.max(from.y, to.y) };
  }
  const { cx, cy, r } = shape;
  const box = { x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r };
  if (!ends) return box;
  const { from, to } = ends;
  const span = arcSpan(shape, dir, from, to);
  const passes = (x: number, y: number) => arcSpan(shape, dir, from, { x: cx + x, y: cy + y }) <= span;
  if (!passes(-r, 0)) box.x0 = Math.min(from.x, to.x);
  if (!passes(0, -r)) box.y0 = Math.min(from.y, to.y);
  if (!passes(r, 0)) box.x1 = Math.max(from.x, to.x);
  if (!passes(0, r)) box.y1 = Math.max(from.y, to.y);
  return box;
}

/** Every edge of a filled area. Those that are as they were in `before` are the same objects. A pen line may cross itself. */
function edgesOf(model: LogoModel, before?: Edge[]): Edge[] {
  const edges: Edge[] = [];
  let loopIndex = 0;
  model.layers.forEach((layer, l) => {
    if (layer.mode === "stroke") return;
    for (const loop of layer.loops) {
      const first = edges.length;
      const n = loop.segments.length;
      loop.segments.forEach((segment, i) => {
        const shape = model.shapes[segment.shape];
        const ends = segmentEnds(loop, i);
        const old = before?.[first + i];
        if (old && old.shape === shape && old.ends?.from === ends?.from && old.ends?.to === ends?.to) edges.push(old);
        else edges.push({ layer: l, loop: loopIndex, segment, shape, ends, smooth: loop.joints[i]?.kind === "smooth" ? first + ((i + 1) % n) : -1, ...boxOf(shape, segment.dir, ends) });
      });
      loopIndex++;
    }
  });
  return edges;
}

/** Whether `p`, a point of the edge's shape, lies on the edge itself and not just at one of its ends. */
function carries({ shape, segment, ends }: Edge, p: Pt): boolean {
  if (!ends) return true;
  if (dist(p, ends.from) < TOUCH || dist(p, ends.to) < TOUCH) return false;
  if (shape.kind === "circle") return arcSpan(shape, segment.dir, ends.from, p) < arcSpan(shape, segment.dir, ends.from, ends.to);
  return (p.x - ends.from.x) * (p.x - ends.to.x) + (p.y - ends.from.y) * (p.y - ends.to.y) < 0;
}

/** How far two shapes that cross reach into each other. */
function overlap(a: Shape, b: Shape): number {
  if (a.kind === "circle" && b.kind === "circle") {
    const d = Math.hypot(a.cx - b.cx, a.cy - b.cy);
    return Math.min(a.r + b.r - d, d - Math.abs(a.r - b.r));
  }
  const [line, circle] = a.kind === "line" ? [a, b] : [b, a];
  return line.kind === "line" && circle.kind === "circle" ? circle.r - Math.abs(lineDistance(line, { x: circle.cx, y: circle.cy })) : Infinity;
}

/** How often two edges cross, away from the joint they may share. */
function crossingsOf(a: Edge, b: Edge): number {
  if (a.shape === b.shape || a.layer !== b.layer || a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0) return 0;
  const met = intersect(a.shape, b.shape);
  if (met.length === 0 || overlap(a.shape, b.shape) < TOUCH) return 0;
  return met.filter((p) => carries(a, p) && carries(b, p)).length;
}

type Tally = Map<string, number>;

/** Crossings per pair of loops, counting only pairs of edges that `involves` picks. */
function tally(edges: Edge[], involves: (edge: number) => boolean): Tally {
  const counts: Tally = new Map();
  edges.forEach((a, i) => {
    if (!involves(i)) return;
    edges.forEach((b, j) => {
      // Edges that run into each other smoothly touch at their joint and nowhere else.
      if (i === j || (j < i && involves(j)) || a.smooth === j || b.smooth === i) return;
      const n = crossingsOf(a, b);
      if (n > 0) {
        const key = a.loop < b.loop ? `${a.loop} ${b.loop}` : `${b.loop} ${a.loop}`;
        counts.set(key, (counts.get(key) ?? 0) + n);
      }
    });
  });
  return counts;
}

/** Tells whether a model's outline crosses itself or its neighbours more often than that of `origin` did. */
function foldTest(origin: LogoModel): (model: LogoModel) => boolean {
  const start = edgesOf(origin);
  return (model) => {
    const edges = edgesOf(model, start);
    // Pairs of edges that did not move cross as often as they did.
    const moved = (i: number) => edges[i] !== start[i];
    const now = tally(edges, moved);
    if (now.size === 0) return false;
    const before = tally(start, moved);
    return [...now].some(([loops, n]) => n > (before.get(loops) ?? 0));
  };
}

/* ------------------------------------------------------------------ */
/* Dragging                                                            */
/* ------------------------------------------------------------------ */

/** A drag that rests on a step asks for the same size again with every move of the pointer. */
let last: { origin: LogoModel; id: string; goal: string; result: Reshaped } | null = null;

/**
 * Move `id` towards `patch`. `origin` is the model when the drag began and
 * `shown` the one on screen. Solving from the origin keeps a drag reversible:
 * going back to the start restores the start, however fast the pointer moved.
 * When the straight way from there is blocked, try to get round the obstacle
 * from what is on screen, and failing that go as far as the outline allows.
 *
 * A drawing that arrived with an outline crossing itself stays editable, only
 * further crossings are refused.
 */
export function reshape(origin: LogoModel, shown: LogoModel, id: string, patch: ShapePatch): Reshaped {
  // To a single value there is only one way, whatever is on screen.
  const single = Object.keys(patch).length === 1;
  const goal = Object.entries(patch).flat().join(" ");
  if (single && last?.origin === origin && last.id === id && last.goal === goal) return last.result;
  const result = pull(origin, shown, id, patch, single);
  // A goal that is no number leaves what is on screen, and that is another model every time.
  if (single && result.model !== shown) last = { origin, id, goal, result };
  return result;
}

function pull(origin: LogoModel, shown: LogoModel, id: string, patch: ShapePatch, single: boolean): Reshaped {
  const folded = foldTest(origin);
  const holds = (before: LogoModel, after: LogoModel) => !flipped(before, after) && !folded(after);
  const direct = followEdit(origin, id, patch, holds);
  if (direct.left === 0) return { model: direct.model, ok: true };
  if (!Number.isFinite(direct.left)) return { model: shown, ok: false };
  // Going round is not worth it to gain a hair.
  if (direct.left > NEAR && shown !== origin && !single) {
    const onwards = followEdit(shown, id, patch, holds);
    if (onwards.left === 0) return { model: onwards.model, ok: true };
  }
  return { model: direct.model, ok: false };
}
