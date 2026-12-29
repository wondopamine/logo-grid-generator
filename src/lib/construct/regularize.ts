/** Turns many separate best fits into one construction: shared circles, equal radii, common centres, level lines. */
import { momentsOf } from "./circle-fit";
import { distanceToShape, signedAngle } from "./geometry";
import { edgeLength, edgePoints, settle, type Draft, type Edge, type Judgement, type Strand } from "./draft";
import type { Relation } from "./relax";
import { coincide, mirrorShape } from "./solver";
import type { CircleShape, LineShape, Pt, Shape } from "./types";

export interface Tidiness {
  /** Relative difference in radius that may be evened out. */
  radius: number;
  /** Distance between two centres (or between their x or y) that may be closed. */
  centre: number;
  /** Radians a line may be turned to become level or upright. Half of it for diagonals. */
  turn: number;
  /** Turning a line a little more than that may move its ends this far: short lines say little about their direction. */
  sway: number;
  /** Turning a line by any amount may move its ends this far, which is less than the trace can tell. */
  slip: number;
}

type Change = (draft: Draft) => Draft;

export interface Settled {
  draft: Draft;
  judgement: Judgement;
}

/** A tidier draft must still close and follow the outline about as well as it has to. */
function acceptable(before: Judgement, after: Judgement): boolean {
  if (!(after.gap < 1e-6)) return false;
  return after.strain.every((strand, s) =>
    strand.every((strain, i) => (!after.broken[s][i] || before.broken[s][i]) && strain <= Math.max(1, before.strain[s][i] * 1.1)),
  );
}

/** Changes that suit the drawing settle within a dozen steps; those that need more will be turned down anyway. */
const PATIENCE = 24;

/** Trials that lining up centres may take per direction. Marks stay far below it; a long word with dozens of arcs would not. */
const ALIGNMENTS = 16;

/** Apply every change that the outline can bear, in at most `budget.left` trials. Tried together first, then in ever smaller groups. */
function accept(state: Settled, changes: Change[], budget = { left: Infinity }): Settled {
  if (changes.length === 0 || budget.left <= 0) return state;
  budget.left--;
  const draft = changes.reduce((d, change) => change(d), state.draft);
  const judgement = settle(draft, PATIENCE);
  if (acceptable(state.judgement, judgement)) return { draft: { ...draft, shapes: judgement.shapes }, judgement };
  if (changes.length === 1) return state;
  const half = changes.length >> 1;
  return accept(accept(state, changes.slice(0, half), budget), changes.slice(half), budget);
}

/* ------------------------------------------------------------------ */
/* Sharing                                                             */
/* ------------------------------------------------------------------ */

interface Use {
  id: string;
  points: Pt[];
  length: number;
  tolerance: number;
  /** Ids this shape hands over to directly; those must stay distinct. */
  beside: Set<string>;
  /** The points again, per edge, and the layer it is painted in. */
  stretches: { layer: number; points: Pt[] }[];
}

function uses(draft: Draft): Map<string, Use> {
  const out = new Map<string, Use>();
  for (const strand of draft.strands) {
    const n = strand.edges.length;
    strand.edges.forEach((edge, i) => {
      const length = edgeLength(strand, edge);
      const use = out.get(edge.shape) ?? { id: edge.shape, points: [], length: 0, tolerance: Infinity, beside: new Set<string>(), stretches: [] };
      use.length += length;
      // Even spacing across all edges, so that longer ones weigh more.
      const points = edgePoints(strand, i, Math.max(6, Math.min(120, Math.round(length / 4))));
      use.points.push(...points);
      use.stretches.push({ layer: strand.layer, points });
      use.tolerance = Math.min(use.tolerance, strand.tolerance);
      for (const k of [i - 1, i + 1]) {
        const other = strand.edges[(k + n) % n];
        if (other && other !== edge) use.beside.add(other.shape);
      }
      out.set(edge.shape, use);
    });
  }
  return out;
}

const twinOf = (draft: Draft, id: string): string | undefined => {
  const pair = draft.pairs.find((p) => p.includes(id));
  return pair && (pair[0] === id ? pair[1] : pair[0]);
};

/** Stretch of a shape that points cover, as the middle and half its length (radians on a circle). */
function covered(shape: Shape, points: Pt[]): { middle: number; half: number } {
  if (shape.kind === "circle") {
    const angle = (p: Pt) => Math.atan2(p.y - shape.cy, p.x - shape.cx);
    const middle = angle(points[points.length >> 1]);
    return { middle, half: Math.max(...points.map((p) => Math.abs(signedAngle(angle(p) - middle)))) };
  }
  const along = points.map((p) => p.y * Math.cos(shape.angle) - p.x * Math.sin(shape.angle));
  const [lo, hi] = [Math.min(...along), Math.max(...along)];
  return { middle: (lo + hi) / 2, half: (hi - lo) / 2 };
}

/** Whether both run along the same stretch of `shape`. There they are the two edges of a thin stroke or gap, which would close if they became one. */
function facing(shape: Shape, a: Use, b: Use): boolean {
  return a.stretches.some((s) =>
    b.stretches.some((t) => {
      if (s.layer !== t.layer) return false;
      const [p, q] = [covered(shape, s.points), covered(shape, t.points)];
      const apart = shape.kind === "circle" ? Math.abs(signedAngle(p.middle - q.middle)) : Math.abs(p.middle - q.middle);
      return p.half + q.half - apart > 0.2 * Math.min(p.half, q.half);
    }),
  );
}

/** One circle or line through the points of both, if there is one within tolerance. */
function common(a: Shape, b: Shape, ua: Use, ub: Use): { shape: Shape; error: number } | null {
  const moments = momentsOf([...ua.points, ...ub.points]);
  let shape: Shape;
  if (a.kind === "circle" && b.kind === "circle") {
    const size = Math.max(a.r, b.r);
    if (Math.abs(a.r - b.r) > 0.35 * size || Math.hypot(a.cx - b.cx, a.cy - b.cy) > 0.35 * size) return null;
    const fit = moments.circle();
    if (!fit) return null;
    shape = { id: a.id, kind: "circle", cx: fit.cx, cy: fit.cy, r: fit.r };
  } else if (a.kind === "line" && b.kind === "line") {
    const turn = Math.abs(signedAngle(a.angle - b.angle));
    if (Math.min(turn, Math.PI - turn) > 0.25) return null;
    const fit = moments.line();
    const flip = Math.cos(a.angle) * fit.nx + Math.sin(a.angle) * fit.ny < 0 ? -1 : 1;
    shape = { id: a.id, kind: "line", angle: Math.atan2(fit.ny * flip, fit.nx * flip), offset: fit.offset * flip };
  } else return null;
  const tolerance = Math.min(ua.tolerance, ub.tolerance);
  let error = 0;
  for (const p of [...ua.points, ...ub.points]) error = Math.max(error, distanceToShape(shape, p));
  return error <= tolerance && !facing(shape, ua, ub) ? { shape, error: error / tolerance } : null;
}

/** Let `keep` stand in for `drop` everywhere, and likewise for their reflections. */
function merge(draft: Draft, keep: string, drop: string, shape: Shape): Draft {
  if (keep === drop || !draft.shapes[keep] || !draft.shapes[drop]) return draft;
  const rename = new Map([[drop, keep]]);
  const twinKeep = twinOf(draft, keep);
  const twinDrop = twinOf(draft, drop);
  let centred = twinKeep === keep || twinDrop === drop || twinKeep === drop;
  if (centred) {
    for (const id of [twinKeep, twinDrop]) if (id !== undefined && id !== keep) rename.set(id, keep);
  } else if (twinKeep !== undefined && twinDrop !== undefined) rename.set(twinDrop, twinKeep);
  centred &&= draft.mirrorX !== null;

  const before = draft.shapes;
  const shapes: Record<string, Shape> = {};
  for (const [id, s] of Object.entries(before)) if (!rename.has(id)) shapes[id] = s;
  shapes[keep] = shape;
  if (!centred && twinKeep !== undefined && draft.mirrorX !== null) shapes[twinKeep] = mirrorShape(shape, draft.mirrorX, twinKeep);
  const strands = draft.strands.map((strand) => ({
    ...strand,
    edges: strand.edges.map((edge) => {
      const into = rename.get(edge.shape);
      if (into === undefined) return edge;
      const old = before[edge.shape];
      const now = shapes[into];
      const opposite = old.kind === "line" && now.kind === "line" && Math.cos(old.angle - now.angle) < 0;
      return { ...edge, shape: into, dir: (opposite ? -edge.dir : edge.dir) as 1 | -1 };
    }),
  }));
  const named = draft.pairs.map(([a, b]) => [rename.get(a) ?? a, rename.get(b) ?? b] as [string, string]);
  const pairs = named.filter(([a, b], i) => named.findIndex(([c, d]) => (a === c && b === d) || (a === d && b === c)) === i);
  if (strands.some(({ edges, course }) => edges.some((e, i) => edges.length > 1 && (course.closed || i > 0) && edges.at(i - 1)!.shape === e.shape))) return draft;
  const extra = draft.extra.map((r) => ({ ...r, a: rename.get(r.a) ?? r.a, b: rename.get(r.b) ?? r.b })).filter((r) => r.a !== r.b);
  return { ...draft, shapes, strands, pairs, extra };
}

/** Arcs of one circle, or stretches of one line, become a single shape wherever they occur. */
export function shareShapes(state: Settled): Settled {
  // Merging changes what else fits, so look again until nothing new turns up.
  for (let round = 0; round < 3; round++) {
    const { draft } = state;
    const used = uses(draft);
    const ids = [...used.keys()];
    const found: { a: string; b: string; shape: Shape; error: number }[] = [];
    ids.forEach((a, i) => {
      for (const b of ids.slice(i + 1)) {
        const [ua, ub] = [used.get(a)!, used.get(b)!];
        if (ua.beside.has(b)) continue;
        const [big, small] = ua.length >= ub.length ? [ua, ub] : [ub, ua];
        const fit = common(draft.shapes[big.id], draft.shapes[small.id], big, small);
        if (fit) found.push({ a: big.id, b: small.id, ...fit });
      }
    });
    found.sort((p, q) => p.error - q.error);
    const taken = new Set<string>();
    const changes: Change[] = [];
    for (const { a, b, shape } of found) {
      const group = [a, b, twinOf(draft, a), twinOf(draft, b)].filter((id) => id !== undefined);
      if (group.some((id) => taken.has(id))) continue;
      group.forEach((id) => taken.add(id));
      changes.push((d) => merge(d, a, b, shape));
    }
    if (changes.length === 0) break;
    const before = Object.keys(state.draft.shapes).length;
    state = accept(state, changes);
    if (Object.keys(state.draft.shapes).length === before) break;
  }
  return state;
}

/* ------------------------------------------------------------------ */
/* Relations                                                           */
/* ------------------------------------------------------------------ */

const relate = (...relations: Relation[]): Change => (draft) => ({ ...draft, extra: [...draft.extra, ...relations] });

/** Neighbours in sorted order that are close enough, one change per link. */
function links<T>(items: T[], value: (t: T) => number, close: (a: T, b: T, gap: number) => boolean, change: (a: T, b: T) => Change): Change[] {
  const sorted = [...items].sort((a, b) => value(a) - value(b));
  return sorted.slice(1).flatMap((item, i) => (close(sorted[i], item, value(item) - value(sorted[i])) ? [change(sorted[i], item)] : []));
}

/** Even out what is nearly regular, as far as the outline allows. */
export function regularize(state: Settled, tidy: Tidiness): Settled {
  const { mirrorX } = state.draft;
  const circles = () => Object.values(state.draft.shapes).filter((s): s is CircleShape => s.kind === "circle");
  // Twins agree by construction; relating them again would only add work.
  const twins = (a: Shape, b: Shape) => twinOf(state.draft, a.id) === b.id;

  const used = uses(state.draft);
  const level = Object.values(state.draft.shapes)
    .filter((s): s is LineShape => s.kind === "line")
    .flatMap((line): Change[] => {
      const eighth = Math.PI / 4;
      const steps = Math.round(line.angle / eighth);
      const goal = steps * eighth;
      const length = used.get(line.id)?.length ?? Infinity;
      const loose = Math.max(Math.min(3 * tidy.turn, (2 * tidy.sway) / length), (2 * tidy.slip) / length);
      const allowed = Math.max(tidy.turn, loose) / (steps % 2 === 0 ? 1 : 2);
      const twin = twinOf(state.draft, line.id);
      if (Math.abs(line.angle - goal) > allowed || (twin !== undefined && twin < line.id)) return [];
      return [
        (draft) => {
          const now = draft.shapes[line.id] as LineShape;
          const p = middle(draft, line.id);
          const turned: LineShape = { ...now, angle: goal, offset: p.x * Math.cos(goal) + p.y * Math.sin(goal) };
          const shapes: Record<string, Shape> = { ...draft.shapes, [line.id]: turned };
          const settled = new Set(draft.level).add(line.id);
          if (twin !== undefined && twin !== line.id && mirrorX !== null) {
            shapes[twin] = mirrorShape(turned, mirrorX, twin);
            settled.add(twin);
          }
          return { ...draft, shapes, level: settled };
        },
      ];
    });
  state = accept(state, level);

  const near = (a: CircleShape, b: CircleShape) => Math.min(tidy.centre, 0.12 * Math.min(a.r, b.r));
  const concentric: Change[] = [];
  const grouped = new Set<string>();
  const list = circles().sort((a, b) => b.r - a.r);
  list.forEach((a, i) => {
    if (grouped.has(a.id)) return;
    for (const b of list.slice(i + 1)) {
      if (grouped.has(b.id) || Math.hypot(a.cx - b.cx, a.cy - b.cy) > near(a, b)) continue;
      grouped.add(b.id);
      concentric.push(relate({ type: "same-x", a: a.id, b: b.id }, { type: "same-y", a: a.id, b: b.id }));
    }
  });
  state = accept(state, concentric);

  // Two circles in the same place are the edges of a thin ring.
  const nested = (a: CircleShape, b: CircleShape) => Math.hypot(a.cx - b.cx, a.cy - b.cy) < 0.12 * b.r && facing(b, used.get(a.id)!, used.get(b.id)!);
  state = accept(
    state,
    links(circles(), (c) => c.r, (a, b, gap) => gap <= tidy.radius * b.r && !twins(a, b) && !nested(a, b), (a, b) => relate({ type: "equal-radius", a: a.id, b: b.id })),
  );

  for (const axis of ["cx", "cy"] as const) {
    const type = axis === "cx" ? "same-x" : "same-y";
    state = accept(
      state,
      links(circles(), (c) => c[axis], (a, b, gap) => gap <= near(a, b) && !(axis === "cy" && twins(a, b)), (a, b) => relate({ type, a: a.id, b: b.id })),
      { left: ALIGNMENTS },
    );
  }
  return { ...state, draft: shareCircles(unite(state.draft)) };
}

/** Separate parts of a layer that ended up on the very same circle share it. */
function shareCircles(draft: Draft): Draft {
  const layersOf = new Map([...uses(draft)].map(([id, use]) => [id, new Set(use.stretches.map((s) => s.layer))]));
  const ids = [...layersOf.keys()];
  ids.forEach((a, i) => {
    for (const b of ids.slice(i + 1)) {
      const { [a]: kept, [b]: other } = draft.shapes;
      const together = [...layersOf.get(a)!].some((layer) => layersOf.get(b)!.has(layer));
      if (kept && other && together && coincide(kept, other)) draft = merge(draft, a, b, kept);
    }
  });
  return draft;
}

/** Neighbours that ended up on the very same circle become one arc of it. */
function unite(draft: Draft): Draft {
  for (const [s, strand] of draft.strands.entries()) {
    const { edges, joints, course } = strand;
    const n = edges.length;
    const i = joints.findIndex((kind, k) => {
      const [a, b] = [edges[k], edges[(k + 1) % n]];
      return n > 1 && kind === "smooth" && a.dir === b.dir && coincide(draft.shapes[a.shape], draft.shapes[b.shape]);
    });
    if (i < 0) continue;
    const [a, b] = [edges[i], edges[(i + 1) % n]];
    const wraps = i === n - 1;
    const joined: Edge = { ...a, to: b.to + (wraps ? course.n : 0), tail: b.tail };
    const next: Strand = wraps
      ? { ...strand, edges: [...edges.slice(1, i), joined], joints: [...joints.slice(1, i), joints[0]] }
      : { ...strand, edges: [...edges.slice(0, i), joined, ...edges.slice(i + 2)], joints: joints.filter((_, k) => k !== i) };
    if (course.closed && n === 2) Object.assign(next, { edges: [{ ...joined, from: 0, to: course.n, lead: 0, tail: 0 }], joints: [] });

    const name = (id: string) => (id === b.shape ? a.shape : id);
    const strands = draft.strands.map((other, k) => (k === s ? next : other)).map((t) => ({ ...t, edges: t.edges.map((e) => ({ ...e, shape: name(e.shape) })) }));
    const pairs = draft.pairs.map(([p, q]) => [name(p), name(q)] as [string, string]);
    const shapes = { ...draft.shapes };
    if (b.shape !== a.shape) delete shapes[b.shape];
    return unite({
      ...draft,
      shapes,
      strands,
      pairs: pairs.filter(([p, q], k) => pairs.findIndex(([t, u]) => (p === t && q === u) || (p === u && q === t)) === k),
      extra: draft.extra.map((r) => ({ ...r, a: name(r.a), b: name(r.b) })).filter((r) => r.a !== r.b),
    });
  }
  return draft;
}

/** Centre of the outline points a line stands for: where turning it disturbs least. */
function middle(draft: Draft, id: string): Pt {
  const sum = { x: 0, y: 0, n: 0 };
  for (const strand of draft.strands) {
    strand.edges.forEach((edge, i) => {
      if (edge.shape !== id) return;
      for (const p of edgePoints(strand, i, 30)) {
        sum.x += p.x;
        sum.y += p.y;
        sum.n++;
      }
    });
  }
  return { x: sum.x / sum.n, y: sum.y / sum.n };
}
