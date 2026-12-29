/** One traced path -> a chain of arcs and lines whose joints all close. */
import { circleThrough, momentsOf } from "./circle-fit";
import { dist, distanceToShape, resolveJoint, signedAngle, smoothGap } from "./geometry";
import { edgeLength, judge, recut, sampleAt, settle, turnAt, type Draft, type Edge, type Judgement, type Strand } from "./draft";
import { isStrokeEnd, makeCourse, segmentCourse, sideAt, type AxisEnds, type Course, type Limits, type Piece, type PieceShape } from "./segment";
import { mirrorShape } from "./solver";
import type { Joint, Pt, Shape, TracedPath } from "./types";

export interface StrandLimits extends Limits {
  /** An outline turning this much on the spot has a corner there. */
  cornerAngle: number;
  /** How far the blunted tip of a corner runs from the edges that form it. A real rounding runs further out. */
  blunting: number;
  /** How much of a sharp corner the pixels can have blunted. One that is longer is made up. */
  tip: number;
  step: number;
}

export interface FittedStrand {
  draft: Draft;
  judgement: Judgement;
}

/** An outline with a joint this far off its shapes is not closed. */
const OPEN = 1e-6;

const named = (shape: PieceShape, id: string): Shape => ({ ...shape, id }) as Shape;

/** Recognise a path that is one circle all the way round. */
function wholeCircle(course: Course, limits: Limits, axis?: number): PieceShape | null {
  if (!course.closed) return null;
  const points = Array.from({ length: course.n }, (_, k) => sampleAt(course, k));
  const fit = momentsOf(points).circle();
  if (!fit) return null;
  const circle: PieceShape = { kind: "circle", cx: axis ?? fit.cx, cy: fit.cy, r: fit.r };
  const allowed = Math.min(limits.tolerance * 1.2, limits.slack * course.n * course.step, 0.12 * fit.r);
  const worst = Math.max(...points.map((p) => distanceToShape(named(circle, ""), p)));
  if (worst > allowed || Math.sqrt(fit.mse) > allowed * 0.6) return null;
  return circle;
}

const turning = (course: Course, c: { cx: number; cy: number }): 1 | -1 => {
  let area = 0;
  for (let k = 0; k < course.n; k++) {
    const a = sampleAt(course, k);
    const b = sampleAt(course, k + 1);
    area += (a.x - c.cx) * (b.y - c.cy) - (b.x - c.cx) * (a.y - c.cy);
  }
  return area >= 0 ? 1 : -1;
};

/** Reflect the second half out of the first, so that both are exact twins. */
function symmetricCourse(points: Pt[], closed: boolean, x: number, step: number): { half: Course; full: Course } | null {
  const n = points.length;
  const crossings: number[] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    if (points[i].x - x > 0 !== points[(i + 1) % n].x - x > 0) crossings.push(i);
  }
  if (closed ? crossings.length !== 2 : crossings.length !== 1) return null;
  const onAxis = (i: number): Pt => {
    const a = points[i];
    const b = points[(i + 1) % n];
    const t = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x);
    return { x, y: a.y + (b.y - a.y) * t };
  };
  let half: Pt[];
  if (closed) {
    const [a, b] = crossings;
    half = [onAxis(a), ...points.slice(a + 1, b + 1), onAxis(b)];
  } else {
    half = [onAxis(crossings[0]), ...points.slice(crossings[0] + 1)];
  }
  if (half.length < 4) return null;
  const course = makeCourse(half, false, step);
  const last = course.n - 1;
  const at = (k: number): Pt => (k <= last ? { x: course.xs[k], y: course.ys[k] } : { x: 2 * x - course.xs[2 * last - k], y: course.ys[2 * last - k] });
  // Closed: axis, half, axis, reflection. Open: reflection, axis, half.
  const all = closed
    ? Array.from({ length: 2 * last }, (_, k) => at(k))
    : Array.from({ length: 2 * last + 1 }, (_, k) => (k < last ? { x: 2 * x - course.xs[last - k], y: course.ys[last - k] } : { x: course.xs[k - last], y: course.ys[k - last] }));
  const size = all.length;
  const xs = Float64Array.from(closed ? [...all, ...all] : all, (p) => p.x);
  const ys = Float64Array.from(closed ? [...all, ...all] : all, (p) => p.y);
  return { half: course, full: { xs, ys, n: size, step: course.step, closed } };
}

interface Chain {
  edges: Edge[];
  shapes: Record<string, Shape>;
  pairs: [string, string][];
}

function chainOf(pieces: Piece[]): Chain {
  const shapes: Record<string, Shape> = {};
  const edges = pieces.map((piece, i) => {
    shapes[i] = named(piece.shape, `${i}`);
    const { dir, from, to, lead, tail } = piece;
    return { shape: `${i}`, dir, from, to, lead, tail };
  });
  return { edges, shapes, pairs: [] };
}

/** Complete the pieces of one half with their reflections. */
function mirroredChain(pieces: Piece[], half: Course, closed: boolean, x: number): Chain {
  const last = half.n - 1;
  const shapes: Record<string, Shape> = {};
  const pairs: [string, string][] = [];
  const own: Edge[] = [];
  const twins: Edge[] = [];
  pieces.forEach((piece, i) => {
    const id = `${i}`;
    const { dir, from, to, lead, tail } = piece;
    shapes[id] = named(piece.shape, id);
    if (piece.onAxis) {
      pairs.push([id, id]);
      if (!closed) own.push({ shape: id, dir, from: last - to, to: last + to, lead: tail, tail });
      else if (piece.onAxis === "start") own.push({ shape: id, dir, from: -to, to, lead: tail, tail });
      else own.push({ shape: id, dir, from, to: 2 * last - from, lead, tail: lead });
      return;
    }
    const twin = `${i}m`;
    shapes[twin] = mirrorShape(shapes[id], x, twin);
    pairs.push([id, twin]);
    const flipped = { shape: twin, dir, lead: tail, tail: lead };
    if (closed) {
      own.push({ shape: id, dir, from, to, lead, tail });
      twins.push({ ...flipped, from: 2 * last - to, to: 2 * last - from });
    } else {
      own.push({ shape: id, dir, from: last + from, to: last + to, lead, tail });
      twins.push({ ...flipped, from: last - to, to: last - from });
    }
  });
  twins.reverse();
  return { edges: closed ? [...own, ...twins] : [...twins, ...own], shapes, pairs };
}

/** Decide where the outline runs on smoothly and where it turns a corner. */
function classify(strand: Strand, shapes: Record<string, Shape>, limits: StrandLimits): Joint["kind"][] {
  return strand.joints.map((_, i) => {
    const a = strand.edges[i];
    const b = strand.edges[(i + 1) % strand.edges.length];
    const [sa, sb] = [shapes[a.shape], shapes[b.shape]];
    if (sa.kind === "line" && sb.kind === "line") return "corner";
    const turn = jointTurn(strand, shapes, i, limits);
    if (turn < limits.smoothAngle) return "smooth";
    // Tight curves cross at a visible angle after the slightest offset.
    const near = Math.abs(smoothGap(sa, a.dir, sb, b.dir)) < 0.35 * limits.tolerance;
    if (near && turn < 2 * limits.smoothAngle) return "smooth";
    return sharpness(strand, i, shapes, limits) > limits.cornerAngle ? "corner" : "smooth";
  });
}

/**
 * How much more the outline itself turns around a joint than the curves on
 * either side account for. Coarse shapes may meet at an angle where the drawing
 * just bends; this tells the two apart.
 */
function sharpness(strand: Strand, i: number, shapes: Record<string, Shape>, limits: StrandLimits): number {
  const { course } = strand;
  const a = strand.edges[i];
  const b = strand.edges[(i + 1) % strand.edges.length];
  const wrap = i === strand.edges.length - 1 ? course.n : 0;
  const trim = Math.round(limits.trim / course.step);
  const from = a.to - Math.max(a.tail, trim);
  const to = b.from + wrap + Math.max(b.lead, trim);
  const window = Math.max(2, Math.round(limits.grain / course.step));
  const heading = (p: number, q: number) => {
    const [s, t] = [sampleAt(course, p), sampleAt(course, q)];
    return Math.atan2(t.y - s.y, t.x - s.x);
  };
  const turned = signedAngle(heading(to, to + window) - heading(from - window, from));
  const bend = ({ shape, dir }: Edge) => {
    const s = shapes[shape];
    return s.kind === "circle" ? dir / s.r : 0;
  };
  const expected = ((to - from + window) / 2) * course.step * (bend(a) + bend(b));
  return Math.abs(signedAngle(turned - expected));
}

function jointTurn(strand: Strand, shapes: Record<string, Shape>, i: number, limits: StrandLimits): number {
  const a = strand.edges[i];
  const b = strand.edges[(i + 1) % strand.edges.length];
  const reach = 4 * limits.tolerance + 2 * limits.trim;
  return turnAt(shapes[a.shape], a.dir, shapes[b.shape], b.dir, sampleAt(strand.course, a.to), reach);
}

/** Drop edges, joining what is left of their neighbours half-way. */
function without(draft: Draft, gone: ReadonlySet<number>): Draft {
  const strand = draft.strands[0];
  const { course } = strand;
  const kept = strand.edges.map((e, i) => ({ ...e, i })).filter((e) => !gone.has(e.i));
  const joints: Joint["kind"][] = [];
  kept.forEach((edge, k) => {
    const last = k === kept.length - 1;
    if (last && !course.closed) return;
    const next = kept[(k + 1) % kept.length];
    const wrap = last ? course.n : 0;
    if (edge.to !== next.from + wrap) {
      const cut = Math.round((edge.to + next.from + wrap) / 2);
      edge.tail += cut - edge.to;
      next.lead += next.from + wrap - cut;
      edge.to = cut;
      next.from = cut - wrap;
      joints.push("corner");
    } else joints.push(strand.joints[edge.i]);
  });
  const edges = kept.map(({ shape, dir, from, to, lead, tail }) => ({ shape, dir, from, to, lead, tail }));
  const used = new Set(edges.map((e) => e.shape));
  return {
    ...draft,
    strands: [{ ...strand, edges, joints, pins: new Set(), tips: new Map() }],
    shapes: Object.fromEntries(Object.entries(draft.shapes).filter(([id]) => used.has(id))),
    pairs: draft.pairs.filter(([a, b]) => used.has(a) && used.has(b)),
  };
}

/** Whether an edge is only the blunted tip of a corner its neighbours form by themselves. */
function isBlunting(draft: Draft, i: number, limits: StrandLimits): boolean {
  const strand = draft.strands[0];
  const n = strand.edges.length;
  const edge = strand.edges[i];
  if (edgeLength(strand, edge) > 2 * limits.grain || (!strand.course.closed && (i === 0 || i === n - 1))) return false;
  const [before, after] = [strand.edges[(i - 1 + n) % n], strand.edges[(i + 1) % n]];
  const side = ({ shape, dir }: Edge, k: number) => sideAt(draft.shapes[shape], dir, sampleAt(strand.course, k));
  const beside = [before, after].map((e) => draft.shapes[e.shape]);
  const back = Math.min(before.to - before.from, after.to - after.from);
  if (isStrokeEnd(side(before, edge.from), side(after, edge.to), distanceToShape(beside[1], sampleAt(strand.course, edge.from - back)), limits)) return false;
  for (let k = edge.from; k <= edge.to; k++) {
    const p = sampleAt(strand.course, k);
    if (Math.min(...beside.map((s) => distanceToShape(s, p))) > limits.blunting) return false;
  }
  return true;
}

/** The last resort: every shape passes exactly through both of its breakpoints, so all corners close by themselves. */
function interpolated(draft: Draft): FittedStrand {
  const strand = draft.strands[0];
  const { course } = strand;
  const shapes = { ...draft.shapes };
  const edges = strand.edges.map((edge): Edge => {
    const { shape: id } = edge;
    const a = sampleAt(course, edge.from);
    const b = sampleAt(course, edge.to);
    const m = sampleAt(course, Math.round((edge.from + edge.to) / 2));
    const arc = shapes[id].kind === "circle" ? circleThrough(a, m, b) : null;
    if (arc) {
      shapes[id] = { id, kind: "circle", cx: arc.cx, cy: arc.cy, r: arc.r };
      const cross = (m.x - a.x) * (b.y - m.y) - (m.y - a.y) * (b.x - m.x);
      return { ...edge, dir: cross >= 0 ? 1 : -1 };
    }
    const length = dist(a, b) || 1;
    const nx = (b.y - a.y) / length;
    const ny = -(b.x - a.x) / length;
    shapes[id] = { id, kind: "line", angle: Math.atan2(ny, nx), offset: a.x * nx + a.y * ny };
    return { ...edge, dir: 1 };
  });
  const plain: Draft = { ...draft, shapes, strands: [{ ...strand, edges, joints: strand.joints.map(() => "corner") }] };
  const judgement = judge(plain, shapes, 0);
  if (judgement.gap < OPEN || edges.length < 4) return { draft: plain, judgement };

  // Only neighbours on one straight line have no crossing to meet at: let one of them do.
  const flat = edges.findIndex((edge, i) => {
    const next = edges[(i + 1) % edges.length];
    const [a, b] = [shapes[edge.shape], shapes[next.shape]];
    return a.kind === "line" && b.kind === "line" && Math.abs(Math.sin(a.angle - b.angle)) < 1e-6;
  });
  if (flat < 0) return { draft: plain, judgement };
  const twin = draft.pairs.find((p) => p.includes(edges[flat].shape)) ?? [edges[flat].shape];
  const gone = new Set(edges.flatMap((e, i) => (twin.includes(e.shape) ? [i] : [])));
  return edges.length - gone.size < 2 ? { draft: plain, judgement } : interpolated(without(draft, gone));
}

/** How badly a fit misses; one that does not hold together loses to any that does. */
function strainOf({ judgement }: FittedStrand): number {
  // An outline that does not close is worse than any distortion.
  const open = judgement.gap < OPEN ? 0 : 1e6;
  return open + (judgement.broken[0].some(Boolean) ? 1000 : 0) + Math.max(...judgement.strain[0]);
}

/**
 * Demote or drop until every joint closes and the outline is followed. Joints
 * the drawing itself runs through smoothly only become corners when `force` is
 * set; without it the caller gets the chance to use more shapes instead.
 */
function reconcile(first: Draft, limits: StrandLimits, force: boolean): FittedStrand {
  let draft = first;
  let judgement = settle(draft);
  for (let attempt = 0; attempt < 24; attempt++) {
    if (judgement.ok) {
      // Two rounds of handing samples over to the shape that ended up covering them.
      for (let round = 0; round < 2; round++) {
        const next = recut({ ...draft, shapes: judgement.shapes }, judgement.shapes);
        if (next.moved === 0) break;
        const again = settle(next.draft);
        if (!again.ok) break;
        draft = next.draft;
        judgement = again;
      }
      return { draft: { ...draft, shapes: judgement.shapes }, judgement };
    }
    const strand = draft.strands[0];
    const n = strand.edges.length;
    const broken = judgement.broken[0];
    const strain = judgement.strain[0];
    const score = (i: number) => (broken[i] ? 100 : 0) + strain[i];
    const worst = strain.reduce((w, _, i) => (score(i) > score(w) ? i : w), 0);
    if (broken[worst] && n > 2 && isBlunting(draft, worst, limits)) {
      const gone = new Set([worst]);
      const twin = draft.pairs.find((p) => p.includes(strand.edges[worst].shape));
      if (twin) strand.edges.forEach((e, i) => twin.includes(e.shape) && gone.add(i));
      if (n - gone.size >= 2) {
        draft = without(draft, gone);
        draft = { ...draft, strands: [{ ...draft.strands[0], joints: classify(draft.strands[0], draft.shapes, limits) }] };
        judgement = settle(draft);
        continue;
      }
    }
    // The smooth joint beside the trouble whose shapes agreed least to begin with is probably a corner.
    const beside = (strand.course.closed || worst > 0 ? [(worst - 1 + n) % n] : []).concat(worst < strand.joints.length ? [worst] : []);
    const smooth = beside.filter((i) => strand.joints[i] === "smooth");
    const turns = smooth.map((i) => jointTurn(strand, draft.shapes, i, limits));
    const pickAt = turns.indexOf(Math.max(...turns));
    const cornerLike = smooth.length > 0 && turns[pickAt] > 0.5 * limits.smoothAngle && sharpness(strand, smooth[pickAt], draft.shapes, limits) > 0.5 * limits.cornerAngle;
    if (broken[worst] && !cornerLike) {
      const loose = beside.filter((i) => strand.joints[i] === "corner" && !strand.pins.has(i));
      if (loose.length > 0) {
        draft = { ...draft, strands: [{ ...strand, pins: new Set([...strand.pins, ...loose]) }] };
        judgement = settle(draft);
        continue;
      }
    }
    if (smooth.length === 0 || (!force && !cornerLike)) break;
    const demoted = new Set([smooth[pickAt]]);
    // Keep both halves of a mirrored strand alike.
    const link = (i: number) => [strand.edges[i].shape, strand.edges[(i + 1) % n].shape];
    const [a, b] = link(smooth[pickAt]);
    const other = (id: string) => draft.pairs.find((p) => p.includes(id))?.find((q, _, p) => q !== id || p[0] === p[1]) ?? id;
    strand.joints.forEach((_, i) => {
      const [c, d] = link(i);
      if ((c === other(b) && d === other(a)) || (c === other(a) && d === other(b))) demoted.add(i);
    });
    draft = { ...draft, strands: [{ ...strand, joints: strand.joints.map((k, i) => (demoted.has(i) ? "corner" : k)) }] };
    judgement = settle(draft);
  }
  return { draft: { ...draft, shapes: judgement.shapes }, judgement };
}

/**
 * Two flat curves that nearly touch cross far beyond the tip that was drawn.
 * Pull such corners back to where the pixels can have hidden them.
 */
function shorten(fitted: FittedStrand, limits: StrandLimits): FittedStrand {
  const { draft } = fitted;
  const [strand] = draft.strands;
  const tips = new Map<number, Pt>();
  strand.joints.forEach((kind, i) => {
    if (kind !== "corner") return;
    const next = strand.edges[(i + 1) % strand.edges.length];
    const drawn = sampleAt(strand.course, strand.edges[i].to);
    const at = resolveJoint(draft.shapes, strand.edges[i], next, { kind, ...drawn });
    const past = dist(at, drawn);
    if (past > limits.tip) tips.set(i, { x: drawn.x + ((at.x - drawn.x) * limits.tip) / past, y: drawn.y + ((at.y - drawn.y) * limits.tip) / past });
  });
  if (tips.size === 0) return fitted;
  const next = { ...draft, strands: [{ ...strand, tips }] };
  const judgement = settle(next);
  const sound = judgement.gap < OPEN && !judgement.broken[0].some(Boolean);
  return sound ? { draft: { ...next, shapes: judgement.shapes }, judgement } : fitted;
}

/** Fit one path. The result always closes; how closely it follows the outline is bounded by the limits where possible. */
export function fitStrand(path: TracedPath, id: string, layer: number, limits: StrandLimits, mirrorX: number | null): FittedStrand | null {
  let course = makeCourse(path.points, path.closed, limits.step);
  const symmetric = mirrorX === null ? null : symmetricCourse(path.points, path.closed, mirrorX, limits.step);
  if (symmetric) course = symmetric.full;
  const base = { id, layer, course, pins: new Set<number>(), tips: new Map<number, Pt>(), tolerance: limits.tolerance, trim: limits.trim, reach: 2 * limits.grain + 3 * limits.tolerance };
  const whole = wholeCircle(course, limits, symmetric ? mirrorX! : undefined);
  if (whole && whole.kind === "circle") {
    const draft: Draft = {
      strands: [{ ...base, edges: [{ shape: "0", dir: turning(course, whole), from: 0, to: course.n, lead: 0, tail: 0 }], joints: [] }],
      shapes: { 0: named(whole, "0") },
      mirrorX: symmetric ? mirrorX : null,
      pairs: symmetric ? [["0", "0"]] : [],
      extra: [],
      level: new Set(),
    };
    const judgement = settle(draft);
    return { draft: { ...draft, shapes: judgement.shapes }, judgement };
  }

  const axis: AxisEnds | undefined = symmetric ? { x: mirrorX!, start: true, end: path.closed } : undefined;
  let fallback: FittedStrand | null = null;
  let strictness = 1;
  let fewest = Infinity;
  const rounds = 4;
  for (let round = 0; round < rounds; round++, strictness *= 0.65) {
    const tight = { ...limits, tolerance: limits.tolerance * strictness };
    const pieces = segmentCourse(symmetric ? symmetric.half : course, tight, axis);
    if (!pieces) continue;
    const chain = symmetric ? mirroredChain(pieces, symmetric.half, path.closed, mirrorX!) : chainOf(pieces);
    const n = chain.edges.length;
    if (path.closed && n < 2) continue;
    // What takes many times the shapes to follow a little closer is noise.
    if (n > 3 * fewest && fallback && strainOf(fallback) < 1000) break;
    fewest = Math.min(fewest, n);
    let draft: Draft = {
      strands: [{ ...base, edges: chain.edges, joints: Array.from({ length: path.closed ? n : n - 1 }, () => "corner") }],
      shapes: chain.shapes,
      mirrorX: symmetric ? mirrorX : null,
      pairs: chain.pairs,
      extra: [],
      level: new Set(),
    };
    draft = { ...draft, strands: [{ ...draft.strands[0], joints: classify(draft.strands[0], draft.shapes, limits) }] };
    const result = reconcile(draft, limits, round === rounds - 1);
    if (result.judgement.ok) return shorten(result, limits);
    for (const option of [result, interpolated(draft)]) if (!fallback || strainOf(option) < strainOf(fallback)) fallback = option;
  }
  return fallback && fallback.judgement.gap < OPEN ? shorten(fallback, limits) : null;
}

/** The exact mirror image of a fitted path, travelled so that its filled side stays on the same side. */
export function reflectDraft(draft: Draft, x: number, id: string): Draft {
  const strand = draft.strands[0];
  const { course, edges, joints, pins, tips } = strand;
  const end = course.closed ? course.n : course.n - 1;
  const total = course.xs.length;
  const xs = new Float64Array(total);
  const ys = new Float64Array(total);
  for (let k = 0; k < total; k++) {
    const p = sampleAt(course, end - k);
    xs[k] = 2 * x - p.x;
    ys[k] = p.y;
  }
  const count = joints.length;
  // Reversing the edges also reverses the joints between them; the wrapping joint stays last.
  const opposite = (k: number) => (course.closed ? (2 * count - 2 - k) % count : count - 1 - k);
  return {
    ...draft,
    shapes: Object.fromEntries(Object.entries(draft.shapes).map(([key, shape]) => [key, mirrorShape(shape, x)])),
    strands: [
      {
        ...strand,
        id,
        course: { ...course, xs, ys },
        edges: edges.map((e) => ({ ...e, from: end - e.to, to: end - e.from, lead: e.tail, tail: e.lead })).reverse(),
        joints: joints.map((_, k) => joints[opposite(k)]),
        pins: new Set([...pins].map(opposite)),
        tips: new Map([...tips].map(([k, p]) => [opposite(k), { x: 2 * x - p.x, y: p.y }])),
      },
    ],
  };
}
