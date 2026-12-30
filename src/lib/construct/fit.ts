import { signedArea } from "./contour";
import { edgeLength, edgePoints, judge, sampleAt, settle, toModel, type Draft } from "./draft";
import { clamp, dist, nearestOnShape, resolveJoint, TAU } from "./geometry";
import { regularize, shareShapes, type Tidiness } from "./regularize";
import { fitStrand, reflectDraft, type FittedStrand, type StrandLimits } from "./strand";
import { ARTWORK_SIZE, type Evidence, type FitOptions, type FitResult, type Shape, type TracedPath, type TraceResult } from "./types";

const DEGREE = Math.PI / 180;
/** Assumed when a trace does not say how coarse its image was. */
const USUAL_PIXEL = 1.5;
/** Paths shorter than this are dust, too small to carry a shape. */
const DUST = 4;
/** Curves tighter than this are corners that the pixels have blunted. */
const ROUNDING = 8;
/** Nor do they shorten the sharpest corner by more than this. */
const TIP = 16;
/** Length of an outline around the whole logo. */
const AROUND = Math.PI * ARTWORK_SIZE;
/** The pixels lose what is thinner than this many of them, so a corner may go on once its sides have come that close. */
const UNSEEN = 1.4;
/** It may go on by this share of its shorter side: the shorter a side is, the less it tells where the two would meet. */
const RUN_ON = 1 / 12;
/** Outlines shorter than this are small parts, like the letters of a tagline: their strokes are thinner than ROUNDING. */
const SMALL = 270;
/** Joints further than this off their shapes leave an outline open. */
const CLOSED = 1e-6;
/** Points kept per segment for later stages. */
const EVIDENCE = 40;

const lengthOf = (path: TracedPath) =>
  path.points.reduce((sum, p, i) => sum + (i > 0 ? dist(p, path.points[i - 1]) : path.closed ? dist(p, path.points[path.points.length - 1]) : 0), 0);

/** Mean width of the painted parts: hardly wider than the pen when the ink itself is traced. */
function inkWidth({ layers }: TraceResult): number {
  const paths = layers.filter((l) => l.mode === "fill").flatMap((l) => l.paths);
  if (paths.length === 0) return Infinity;
  const area = paths.reduce((sum, p) => sum + signedArea(p.points), 0);
  return (2 * Math.abs(area)) / paths.reduce((sum, p) => sum + lengthOf(p), 0);
}

function limitsFor(trace: TraceResult, detail: number, length: number): StrandLimits {
  const d = clamp(detail, 0, 1);
  if (trace.rough) {
    // A hand wobbles less over short distances than over long ones.
    const scale = clamp(Math.sqrt(length / 1200), 0.35, 1);
    // Both sides of a pen line are outline here. If each had its own way, the line between them would vanish in places.
    const tolerance = Math.min(22 * 0.12 ** d * scale, 0.25 * inkWidth(trace));
    return {
      tolerance,
      slack: 0.1,
      blur: 0,
      trim: 0.7 * tolerance,
      patience: 600,
      smoothAngle: 28 * DEGREE,
      cornerAngle: 42 * DEGREE,
      grain: 2 * tolerance,
      bite: 0,
      blunting: 1.6 * tolerance,
      // Past the middle of the scale the drawing counts for more than the point its corners seem to aim at.
      tip: 7 * tolerance * Math.min(1, 0.2 + 1.6 * (1 - d)),
      step: clamp(length / 700, 1, 3),
    };
  }
  const scale = clamp(Math.sqrt(length / 1100), 0.35, 1);
  const pixel = trace.pixelSize ?? USUAL_PIXEL;
  const blur = 0.14 * pixel;
  const tolerance = Math.max(3.2 * 0.12 ** d * scale, blur);
  const size = Math.min(1, length / SMALL);
  // Up to the smallest rounding worth keeping, unless the pixels themselves are larger.
  const grain = Math.max(ROUNDING * size, 2 * tolerance, Math.min(2.5 * pixel, 0.025 * length));
  return {
    tolerance,
    slack: 0.04,
    blur,
    trim: Math.max(2, 0.45 * pixel),
    patience: 150,
    smoothAngle: 12 * DEGREE,
    cornerAngle: 15 * DEGREE,
    grain,
    bite: clamp(2 * pixel, 2.4, 6),
    blunting: 0.36 * grain,
    tip: Math.max(TIP, 1.6 * pixel),
    step: clamp(length / 1800, 0.6, 1.5),
  };
}

function tidinessFor(trace: TraceResult, detail: number): Tidiness {
  const { tolerance } = limitsFor(trace, detail, Infinity);
  const pixel = trace.pixelSize ?? 0;
  return trace.rough
    ? { radius: 0.12, centre: 1.2 * tolerance, turn: 8 * DEGREE, sway: 0, slip: 0 }
    : { radius: 0.012 + 0.002 * pixel, centre: 1.5 * tolerance, turn: DEGREE, sway: tolerance, slip: Math.max(0.4, 0.2 * pixel) };
}

/** The path that is this one's reflection, if it is not its own. */
function reflectionOf(path: TracedPath, others: TracedPath[], x: number): number {
  const middle = (p: TracedPath) => p.points.reduce((m, q) => ({ x: m.x + q.x / p.points.length, y: m.y + q.y / p.points.length }), { x: 0, y: 0 });
  const here = middle(path);
  const size = lengthOf(path);
  let best = -1;
  let nearest = 0.04 * ARTWORK_SIZE;
  others.forEach((other, i) => {
    if (other === path || other.closed !== path.closed) return;
    const there = middle(other);
    const apart = Math.hypot(there.x - (2 * x - here.x), there.y - here.y) + 0.2 * Math.abs(lengthOf(other) - size);
    if (apart < nearest) {
      nearest = apart;
      best = i;
    }
  });
  return best;
}

/** Whether a path is its own reflection. One that merely touches the axis is not. */
function straddles(path: TracedPath, x: number): boolean {
  let left = Infinity;
  let right = -Infinity;
  for (const p of path.points) {
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
  }
  return left < x && right > x && Math.abs((left + right) / 2 - x) < 0.15 * (right - left);
}

/** A thin dash passes for a piece of a huge circle, which would then be drawn all the way round. */
function runsAway({ draft }: FittedStrand, length: number): boolean {
  const [{ edges, course }] = draft.strands;
  const shape = draft.shapes[edges[0].shape];
  return course.closed && edges.length === 1 && shape.kind === "circle" && TAU * shape.r > 2 * length;
}

/**
 * Pulls in the corners of a small part that run out in a spike. The sides of a thin stroke are all but parallel,
 * so the slightest error lets them cross far beyond its end. Shapes as large as the logo have sides long enough to trust.
 */
function withoutSpikes(fitted: FittedStrand, length: number, pixel: number): FittedStrand {
  if (length >= AROUND) return fitted;
  const { draft } = fitted;
  const [strand] = draft.strands;
  const tips = new Map(strand.tips);
  let spikes = false;
  strand.joints.forEach((kind, i) => {
    if (kind !== "corner") return;
    const sides = [strand.edges[i], strand.edges[(i + 1) % strand.edges.length]];
    const drawn = sampleAt(strand.course, sides[0].to);
    const at = resolveJoint(draft.shapes, sides[0], sides[1], { kind, ...drawn });
    const past = dist(at, drawn);
    const [p, q] = sides.map(({ shape }) => nearestOnShape(draft.shapes[shape], drawn));
    const goesOn = dist(p, q) < UNSEEN * pixel ? RUN_ON * Math.min(...sides.map((side) => edgeLength(strand, side))) : 0;
    const share = Math.max(TIP * (length / AROUND) ** 2, Math.min(goesOn, TIP), 1.6 * pixel) / past;
    if (share >= 1) return;
    tips.set(i, { x: drawn.x + (at.x - drawn.x) * share, y: drawn.y + (at.y - drawn.y) * share });
    spikes = true;
  });
  if (!spikes) return fitted;
  const next = { ...draft, strands: [{ ...strand, tips }] };
  const judgement = settle(next);
  return judgement.gap < CLOSED && !judgement.broken[0].some(Boolean) ? { draft: { ...next, shapes: judgement.shapes }, judgement } : fitted;
}

/** One path as a chain of shapes. A part too small for the Detail asked for is followed closely, not left out. */
function fitPath(path: TracedPath, id: string, layer: number, trace: TraceResult, detail: number, axis: number | null): FittedStrand | null {
  const length = lengthOf(path);
  for (const d of [detail, 1]) {
    const fitted = fitStrand(path, id, layer, limitsFor(trace, d, length), axis);
    if (!fitted || runsAway(fitted, length)) continue;
    return trace.rough ? fitted : withoutSpikes(fitted, length, trace.pixelSize ?? USUAL_PIXEL);
  }
  return null;
}

/** Give a strand's shapes names that are unique in the whole logo. */
function adopt(whole: Draft, part: Draft, prefix: string) {
  const name = (id: string) => `${prefix}${id}`;
  for (const [id, shape] of Object.entries(part.shapes)) whole.shapes[name(id)] = { ...shape, id: name(id) };
  for (const strand of part.strands) whole.strands.push({ ...strand, edges: strand.edges.map((e) => ({ ...e, shape: name(e.shape) })) });
  whole.pairs.push(...part.pairs.map(([a, b]) => [name(a), name(b)] as [string, string]));
}

/** Paths -> chains of circles and lines, tangent wherever the drawing is smooth. */
export function fitTrace(trace: TraceResult, options: FitOptions): FitResult {
  const mirrorX = trace.mirror.applied ? trace.mirror.x : null;
  const whole: Draft = { strands: [], shapes: {}, mirrorX, pairs: [], extra: [], level: new Set() };
  trace.layers.forEach((layer, l) => {
    const done = new Set<number>();
    // A dot says nothing about how thick the lines beside it are.
    const alone = { ...trace, layers: [layer] };
    layer.paths.forEach((path, i) => {
      if (done.has(i) || path.points.length < 3) return;
      if (!(lengthOf(path) > DUST)) return;
      done.add(i);
      const own = mirrorX !== null && straddles(path, mirrorX);
      const fitted = fitPath(path, `${layer.id}-${i}`, l, alone, options.detail, own ? mirrorX : null);
      if (!fitted) return;
      adopt(whole, fitted.draft, `${l}.${i}.`);
      if (mirrorX === null || own) return;
      const j = reflectionOf(path, layer.paths, mirrorX);
      if (j < 0 || done.has(j)) return;
      done.add(j);
      adopt(whole, reflectDraft(fitted.draft, mirrorX, `${layer.id}-${j}`), `${l}.${j}.`);
      for (const shape of Object.keys(fitted.draft.shapes)) whole.pairs.push([`${l}.${i}.${shape}`, `${l}.${j}.${shape}`]);
    });
  });

  const shared = shareShapes({ draft: whole, judgement: judge(whole, whole.shapes, 0) });
  return finish(regularize(shared, tidinessFor(trace, options.detail)).draft, trace);
}

/** Short names in order of appearance, joints at their final places, and a manageable amount of evidence. */
function finish(draft: Draft, trace: TraceResult): FitResult {
  const names = new Map<string, string>();
  const count = { circle: 0, line: 0 };
  for (const strand of draft.strands) {
    for (const { shape } of strand.edges) {
      if (names.has(shape)) continue;
      const { kind } = draft.shapes[shape];
      names.set(shape, `${kind === "circle" ? "c" : "l"}${++count[kind]}`);
    }
  }
  const shapes: Record<string, Shape> = {};
  for (const [old, id] of names) shapes[id] = { ...draft.shapes[old], id };
  const strands = draft.strands.map((strand) => ({ ...strand, edges: strand.edges.map((e) => ({ ...e, shape: names.get(e.shape)! })) }));
  const pairs = draft.pairs.filter(([a, b]) => names.has(a) && names.has(b)).map(([a, b]) => [names.get(a)!, names.get(b)!] as [string, string]);
  const layers = trace.layers.map(({ id, color, mode, strokeWidth }) => ({ id, color, mode, strokeWidth }));
  const evidence: Evidence = {};
  for (const strand of strands) evidence[strand.id] = strand.edges.map((_, i) => edgePoints(strand, i, EVIDENCE));
  return { model: toModel({ ...draft, strands, pairs }, layers, shapes), evidence };
}

/** Sensible starting `detail` for an upload. */
export function defaultDetail(trace: TraceResult): number {
  return trace.rough ? 0.5 : 0.35;
}
