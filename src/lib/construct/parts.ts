/**
 * Moving a logo to given sizes and places with as little damage as possible.
 *
 * Not every wish can be met: two edges and the round cap between them, say,
 * leave no choice. Then some shapes go back to how they were drawn, the ones
 * that carry the least outline first, until everything else fits.
 */
import { arcSpan, nearestOnShape, refreshJoints, segmentEnds, signedAngle } from "./geometry";
import { sampleSegment, shapeLengths } from "./path";
import { lineSpans, mirrorShape, solveModel, type SolveOptions } from "./solver";
import { probeOutline, strainOf, type Probe, type Strain } from "./strain";
import { ARTBOARD, type CircleShape, type Evidence, type LineShape, type LogoModel, type Loop, type Pt, type Shape } from "./types";

/** Largest share of a stroke or gap that an edge may shift. */
const LIMIT = 0.18;
/** Radii closer than this are one size, and stay one size. */
const SAME_SIZE = 1e-4;
/** Centres closer than this are one centre, and stay one centre. */
const SAME_CENTRE = 0.05;
/** Points per edge that hold the outline in place while solving. */
const EVIDENCE = 32;
/** Pull of a corner on the two shapes that meet there, as a share of their whole edge. */
const CORNER_PULL = 0.25;
/** Edges that lean less than this over half their visible length are meant to be upright or level. */
const LEAN = 1.5;
const PARALLEL = 0.004;

/** A stretch of logo whose shapes hold each other in place. Parts move, and give way, independently. */
export interface Part {
  model: LogoModel;
  probes: Probe[];
  /** What a designer drew on purpose: edges that keep their direction, circles that share a centre, an outline to follow. */
  keep: Required<Pick<SolveOptions, "steady" | "concentric" | "evidence">>;
  /**
   * Edges that other parts rest on too, like the baseline under a row of
   * letters. They only move when a goal says so, and then for everyone.
   */
  anchors: ReadonlySet<string>;
  /** Position of each loop of `model` in the whole logo's layers. */
  places: number[][];
  solved: Map<string, Settled | null>;
}

/** What gives way as one: circles of equal size, edges on one line, and whatever mirrors them. */
export interface Piece {
  ids: string[];
  /** Outline it carries. */
  length: number;
}

/** Circles of one size. */
export interface Size extends Piece {
  r: number;
}

/** What shapes are asked to become. Those not mentioned stay as drawn if they can. */
export interface Goal {
  radii: Record<string, number>;
  edges: Record<string, LineShape>;
}

export interface Settled {
  model: LogoModel;
  strain: Strain;
}

export interface Attempt<P extends Piece = Piece> {
  goal: Goal;
  /** One model per part. */
  models: LogoModel[];
  /** Overall damage. */
  strain: number;
  /** One piece to give way for each part that came out wrong. */
  blame: P[];
}

export const circlesOf = (model: LogoModel) => Object.values(model.shapes).filter((s): s is CircleShape => s.kind === "circle");

export const uprightAxis = (line: LineShape, half: number): "x" | "y" | null => {
  const [c, s] = [Math.abs(Math.cos(line.angle)), Math.abs(Math.sin(line.angle))];
  if (Math.min(c, s) * half > LEAN) return null;
  return c > s ? "x" : "y";
};

export const isParallel = (a: number, b: number) => Math.abs(Math.sin(a - b)) < PARALLEL;

/** Edges that are upright, level or parallel to another one would look wrong at any other angle. */
function steadyLines(model: LogoModel): Set<string> {
  const spans = lineSpans(model);
  const lines = Object.values(model.shapes).filter((s): s is LineShape => s.kind === "line");
  return new Set(
    lines.filter((a) => uprightAxis(a, spans?.[a.id]?.half ?? 0) !== null || lines.some((b) => a !== b && isParallel(a.angle, b.angle))).map((l) => l.id),
  );
}

/** Links between circles around one centre: each to the first one there. */
function sharedCentres(model: LogoModel): [string, string][] {
  const first: CircleShape[] = [];
  const links: [string, string][] = [];
  for (const circle of circlesOf(model)) {
    const other = first.find((c) => Math.hypot(c.cx - circle.cx, c.cy - circle.cy) < SAME_CENTRE);
    if (other) links.push([other.id, circle.id]);
    else first.push(circle);
  }
  return links;
}

/** Points on the logo as drawn. Following these rather than the upload means that no strength is no change. */
function ownOutline(model: LogoModel): Evidence {
  const evidence: Evidence = {};
  for (const { loops } of model.layers) {
    for (const loop of loops) {
      evidence[loop.id] = loop.segments.map((_, i) => {
        const samples = sampleSegment(model, loop, i, 4);
        const skip = Math.ceil(samples.length / EVIDENCE);
        const points = samples.filter((_, k) => k % skip === 0);
        const ends = segmentEnds(loop, i);
        if (!ends) return points;
        // A corner is where two shapes cross, and a small shift of either can send it far along both.
        const n = loop.segments.length;
        const isSharp = (joint: number) => (!loop.closed && (joint < 0 || joint === n - 1)) || loop.joints[(joint + n) % n].kind === "corner";
        const pull = (joint: number, at: Pt) => (isSharp(joint) ? new Array<Pt>(Math.ceil(points.length * CORNER_PULL)).fill(at) : []);
        return [...pull(i - 1, ends.from), ...points, ...pull(i, ends.to)];
      });
    }
  }
  return evidence;
}

/** Edges that several loops run along. */
function commonLines(model: LogoModel): Set<string> {
  const users = new Map<string, number>();
  for (const { segments } of model.layers.flatMap((layer) => layer.loops)) {
    for (const id of new Set(segments.map((s) => s.shape))) users.set(id, (users.get(id) ?? 0) + 1);
  }
  return new Set([...users].filter(([id, count]) => count > 1 && model.shapes[id].kind === "line").map(([id]) => id));
}

export function splitParts(model: LogoModel, probes = probeOutline(model)): Part[] {
  const common = commonLines(model);
  const centres = sharedCentres(model);
  const steady = steadyLines(model);
  const root = new Map<string | Loop, string | Loop>();
  const find = (node: string | Loop): string | Loop => {
    let at = node;
    for (let up = root.get(at); up !== undefined && up !== at; up = root.get(at)) at = up;
    return at;
  };
  const loops = model.layers.flatMap((layer) => layer.loops);
  for (const loop of loops) for (const { shape } of loop.segments) if (!common.has(shape)) root.set(find(shape), find(loop));
  for (const [a, b] of [...model.pairs, ...centres]) if (!common.has(a) && !common.has(b)) root.set(find(a), find(b));

  const names = [...new Set(loops.map(find))];
  const usersOf = (id: string) => new Set(loops.filter((loop) => loop.segments.some((s) => s.shape === id)).map(find));
  const anchors = new Set([...common].filter((id) => usersOf(id).size > 1));
  return names.map((name) => {
    const places = model.layers.map((layer) => layer.loops.flatMap((loop, i) => (find(loop) === name ? [i] : [])));
    const layers = model.layers.map((layer, l) => ({ ...layer, loops: places[l].map((i) => layer.loops[i]) }));
    const used = new Set(layers.flatMap((layer) => layer.loops.flatMap((loop) => loop.segments.map((s) => s.shape))));
    const own = ([a, b]: [string, string]) => used.has(a) && used.has(b);
    const part: LogoModel = {
      ...model,
      shapes: Object.fromEntries([...used].map((id) => [id, model.shapes[id]])),
      pairs: model.pairs.filter(own),
      layers,
    };
    return {
      model: part,
      places,
      anchors: new Set([...anchors].filter((id) => used.has(id))),
      keep: { steady, concentric: centres.filter(own), evidence: ownOutline(part) },
      probes: probes.flatMap((p) => {
        const loop = places[p.layer].indexOf(p.loop);
        return loop < 0 ? [] : [{ ...p, loop }];
      }),
      solved: new Map(),
    };
  });
}

export function joinParts(whole: LogoModel, parts: Part[], models: LogoModel[]): LogoModel {
  const layers = whole.layers.map((layer) => ({ ...layer, loops: [...layer.loops] }));
  models.forEach((model, k) =>
    model.layers.forEach((layer, l) =>
      layer.loops.forEach((loop, i) => {
        layers[l].loops[parts[k].places[l][i]] = loop;
      }),
    ),
  );
  return { ...whole, shapes: Object.assign({}, whole.shapes, ...models.map((m) => m.shapes)), layers };
}

/**
 * Shapes that mirror each other left to right: the pairs the model knows about,
 * and in a logo that was not declared symmetric those that look the part.
 * Artwork is centred, so its axis can only be the middle of the artboard.
 */
export function twinsOf(model: LogoModel): Map<string, string> {
  const twins = new Map<string, string>();
  if (model.mirrorX !== null) for (const [a, b] of model.pairs) if (a !== b) twins.set(a, b).set(b, a);
  const lookAlike = (a: Shape, b: Shape) => {
    const image = mirrorShape(a, ARTBOARD / 2);
    if (image.kind === "circle" && b.kind === "circle") {
      const slack = 1 + 0.015 * b.r;
      return Math.hypot(image.cx - b.cx, image.cy - b.cy) < slack && Math.abs(image.r - b.r) < slack;
    }
    return image.kind === "line" && b.kind === "line" && Math.abs(signedAngle(image.angle - b.angle)) < 0.01 && Math.abs(image.offset - b.offset) < 2;
  };
  const shapes = Object.values(model.shapes);
  for (const a of shapes) {
    if (twins.has(a.id)) continue;
    const b = shapes.find((other) => other !== a && !twins.has(other.id) && lookAlike(a, other));
    if (b) twins.set(a.id, b.id).set(b.id, a.id);
  }
  return twins;
}

export function sizesOf(model: LogoModel): Size[] {
  const lengths = shapeLengths(model);
  const twins = twinsOf(model);
  const sizes: Size[] = [];
  for (const { id, r } of circlesOf(model).sort((a, b) => a.r - b.r)) {
    const length = lengths[id] ?? 0;
    const same = sizes.find((s) => Math.abs(r / s.r - 1) < SAME_SIZE || s.ids.includes(twins.get(id)!));
    if (!same) {
      sizes.push({ ids: [id], length, r });
      continue;
    }
    same.r *= (r / same.r) ** (length / (same.length + length || 1));
    same.length += length;
    same.ids.push(id);
  }
  return sizes;
}

/* ------------------------------------------------------------------ */
/* Trying a goal                                                       */
/* ------------------------------------------------------------------ */

/** True when an arc went from a short stretch to nearly all the way round, or back. */
function turnedOver(before: LogoModel, after: LogoModel): boolean {
  const span = (model: LogoModel, loop: Loop, i: number) => {
    const shape = model.shapes[loop.segments[i].shape];
    const ends = segmentEnds(loop, i);
    return shape.kind === "circle" && ends ? arcSpan(shape, loop.segments[i].dir, ends.from, ends.to) : 0;
  };
  return before.layers.some((layer, l) =>
    layer.loops.some((loop, o) => loop.segments.some((_, i) => Math.abs(span(before, loop, i) - span(after, after.layers[l].loops[o], i)) > Math.PI)),
  );
}

/** Open ends stay where the pen stopped instead of riding along with their circle. */
function holdEnds(drawn: LogoModel, model: LogoModel): LogoModel {
  const layers = model.layers.map((layer, l) => ({
    ...layer,
    loops: layer.loops.map((loop, o) => {
      const { start, end } = drawn.layers[l].loops[o];
      if (!start || !end) return loop;
      return {
        ...loop,
        start: nearestOnShape(model.shapes[loop.segments[0].shape], start),
        end: nearestOnShape(model.shapes[loop.segments[loop.segments.length - 1].shape], end),
      };
    }),
  }));
  return { ...model, layers };
}

/** A sound solution, or null. */
export function solvePart(part: Part, start: LogoModel, options: SolveOptions): LogoModel | null {
  const solved = solveModel(start, { ...part.keep, ...options, pinned: new Set([...part.anchors, ...(options.pinned ?? [])]) });
  if (!solved.ok) return null;
  const model = holdEnds(part.model, solved.model);
  return turnedOver(part.model, model) ? null : model;
}

export const isHurt = (strain: Strain) => Object.values(strain.byShape).some((s) => s > LIMIT);

const only = <T>(record: Record<string, T>, model: LogoModel): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([id]) => model.shapes[id]));

function settle(part: Part, goal: Goal): Settled | null {
  const radii = only(goal.radii, part.model);
  const edges = only(goal.edges, part.model);
  const key = JSON.stringify([radii, edges]);
  let settled = part.solved.get(key);
  if (settled === undefined) part.solved.set(key, (settled = solveGoal(part, { radii, edges })));
  return settled;
}

/** Links between circles of one size, as they come in the caps of a stroke: each to the first one like it. */
function sameSizes(circles: CircleShape[]): [string, string][] {
  return circles.flatMap(({ id, r }, i): [string, string][] => {
    const first = circles.findIndex((c) => Math.abs(c.r / r - 1) < SAME_SIZE);
    return first < i ? [[circles[first].id, id]] : [];
  });
}

function solveGoal(part: Part, { radii, edges }: Goal): Settled | null {
  const { model, probes } = part;
  const pinned = new Set(Object.keys(edges));
  if (pinned.size + Object.keys(radii).length === 0) return { model, strain: strainOf(probes, model) };
  const start = pinned.size > 0 ? refreshJoints({ ...model, shapes: { ...model.shapes, ...edges } }) : model;
  const resting = circlesOf(model).filter((c) => radii[c.id] === undefined);
  const drawn = Object.fromEntries(resting.map((c) => [c.id, c.r]));
  const ways: SolveOptions[] = [{ radii: { ...drawn, ...radii } }];
  // A circle off the scale keeps its size, or failing that finds one that suits its neighbours.
  if (resting.length > 0) ways.push({ radii, equal: sameSizes(resting) });
  let best: Settled | null = null;
  for (const way of ways) {
    const next = solvePart(part, start, { ...way, pinned });
    if (!next) continue;
    const strain = strainOf(probes, next);
    if (!isHurt(strain)) return { model: next, strain };
    if (!best || strain.sum < best.strain.sum) best = { model: next, strain };
  }
  return best;
}

export function attempt<P extends Piece>(parts: Part[], pieces: P[], goal: Goal): Attempt<P> {
  let sum = 0;
  let weight = 0;
  const blame = new Set<P>();
  const models = parts.map((part) => {
    const settled = settle(part, goal);
    if (settled) {
      sum += settled.strain.sum;
      weight += settled.strain.weight;
      if (!isHurt(settled.strain)) return settled.model;
    }
    const here = pieces.filter((p) => p.ids.some((id) => part.model.shapes[id]));
    const direct = here.filter((p) => p.ids.some((id) => (settled?.strain.byShape[id] ?? 0) > LIMIT));
    // Without any solution there is nothing to tell the culprit by, and one at a time would take long to get past it.
    const share = settled ? 0 : Math.floor(here.length / 4);
    const lightest = (direct.length > 0 ? direct : here).sort((a, b) => a.length - b.length);
    for (const piece of lightest.slice(0, Math.max(1, share))) blame.add(piece);
    return settled?.model ?? part.model;
  });
  return { goal, models, strain: Math.sqrt(sum / (weight || 1)), blame: [...blame] };
}

/** Let pieces go until the rest fits, then take back every one that turns out not to have been in the way. */
export function persuade<P extends Piece>(parts: Part[], pieces: P[], goalFor: (kept: P[]) => Goal): Attempt<P> & { kept: P[] } {
  let kept = pieces;
  let best = attempt(parts, kept, goalFor(kept));
  while (best.blame.length > 0) {
    const { blame } = best;
    kept = kept.filter((p) => !blame.includes(p));
    best = attempt(parts, kept, goalFor(kept));
  }
  for (const piece of pieces.filter((p) => !kept.includes(p)).sort((a, b) => b.length - a.length)) {
    const more = [...kept, piece];
    const next = attempt(parts, more, goalFor(more));
    if (next.blame.length > 0) continue;
    kept = more;
    best = next;
  }
  return { ...best, kept };
}

/* ------------------------------------------------------------------ */
/* Part of the way                                                     */
/* ------------------------------------------------------------------ */

export type Mix = (a: number, b: number, t: number) => number;
/** Changes by equal amounts. */
export const evenly: Mix = (a, b, t) => a + (b - a) * t;
/** Changes by equal ratios. */
export const byRatio: Mix = (a, b, t) => a * (b / a) ** t;

/** Where the middle of the artboard lies along a line's normal. Measured from there, twins turn alike. */
const toMiddle = (angle: number) => (ARTBOARD / 2) * (Math.cos(angle) + Math.sin(angle));

function between(from: LogoModel, to: LogoModel, t: number, mixSize: Mix): LogoModel {
  const shapes = Object.fromEntries(
    Object.entries(from.shapes).map(([id, a]): [string, Shape] => {
      const b = to.shapes[id];
      if (a.kind === "circle" && b.kind === "circle") {
        const r = mixSize(a.r, b.r, t);
        // Centre and radius keep step with each other, so that every point of the arc travels straight.
        const s = Math.abs(b.r - a.r) > 1e-6 ? (r - a.r) / (b.r - a.r) : t;
        return [id, { ...a, cx: evenly(a.cx, b.cx, s), cy: evenly(a.cy, b.cy, s), r }];
      }
      if (a.kind === "line" && b.kind === "line") {
        const angle = a.angle + signedAngle(b.angle - a.angle) * t;
        return [id, { ...a, angle, offset: evenly(a.offset - toMiddle(a.angle), b.offset - toMiddle(b.angle), t) + toMiddle(angle) }];
      }
      return [id, a];
    }),
  );
  const mixPoint = (a: Pt, b: Pt) => ({ x: evenly(a.x, b.x, t), y: evenly(a.y, b.y, t) });
  const layers = from.layers.map((layer, l) => ({
    ...layer,
    loops: layer.loops.map((loop, o) => {
      const goal = to.layers[l].loops[o];
      return {
        ...loop,
        joints: loop.joints.map((joint, i) => ({ ...joint, ...mixPoint(joint, goal.joints[i]) })),
        ...(loop.start && goal.start && { start: mixPoint(loop.start, goal.start) }),
        ...(loop.end && goal.end && { end: mixPoint(loop.end, goal.end) }),
      };
    }),
  }));
  return refreshJoints({ ...from, shapes, layers });
}

/**
 * One part, `t` of the way from how it was drawn to `to`. Mixing the two ends
 * leaves joints a hair open, which the solver closes, so the logo changes
 * evenly with `t`. `held` circles get exactly the size that belongs to `t`,
 * unless their sizes only agree with each other at the end of the way.
 */
export function partway(part: Part, to: LogoModel, held: ReadonlySet<string>, t: number, mixSize: Mix): LogoModel {
  const from = part.model;
  if (to === from || t <= 0) return from;
  if (t >= 1) return to;
  const at = (s: number) => {
    const start = between(from, to, s, mixSize);
    const sizes = Object.fromEntries(circlesOf(start).filter((c) => held.has(c.id)).map((c) => [c.id, c.r]));
    for (const radii of [sizes, {}]) {
      const solved = solveModel(start, { radii, steady: part.keep.steady, pinned: part.anchors });
      if (solved.ok && !turnedOver(from, solved.model)) return solved.model;
    }
    return null;
  };
  const direct = at(t);
  if (direct) return direct;
  // The way there can be blocked where both ends are fine. Go as far as it is open.
  let best = from;
  for (let lo = 0, hi = t, i = 0; i < 6; i++) {
    const s = (lo + hi) / 2;
    const model = at(s);
    if (model) {
      best = model;
      lo = s;
    } else hi = s;
  }
  return best;
}

/** Whether two circles or edges of a part end up touching smoothly: id -> the ids beside it. */
export function smoothNeighbours(model: LogoModel): Map<string, Set<string>> {
  const beside = new Map<string, Set<string>>();
  const link = (a: string, b: string) => beside.set(a, (beside.get(a) ?? new Set()).add(b));
  for (const { loops } of model.layers) {
    for (const loop of loops) {
      loop.joints.forEach((joint, i) => {
        const [a, b] = [loop.segments[i].shape, loop.segments[(i + 1) % loop.segments.length].shape];
        if (joint.kind !== "smooth" || a === b) return;
        link(a, b);
        link(b, a);
      });
    }
  }
  return beside;
}
