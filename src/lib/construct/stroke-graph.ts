/** Networks of lines meeting at points, and how a hand would have drawn them: as continuous strokes. */
import { pathLength } from "./contour";
import { dist } from "./geometry";
import type { Pt } from "./types";

export interface GraphEdge {
  /** Node numbers at the first and last point; -1 for a loop that meets nothing. */
  a: number;
  b: number;
  points: Pt[];
}

export interface LineGraph {
  nodes: Pt[];
  edges: GraphEdge[];
}

export interface Stroke {
  points: Pt[];
  closed: boolean;
  /** Whether the first / last point is a loose end rather than a junction with another stroke. */
  freeStart: boolean;
  freeEnd: boolean;
  /** Merged junctions this stroke passes through or stops at. */
  nodes: number[];
}

/** One end of an edge. */
interface EdgeEnd {
  edge: number;
  atStart: boolean;
}

/** Sharper turns than this are never read as one stroke carrying on. */
const MAX_TURN = Math.PI * 0.36;
/** Two shapes that touch run into each other at less than this. */
const SHARED_TURN = Math.PI * 0.2;

/** Point at arc length `s` from the start (or the end) of a polyline. */
function pointAlong(points: Pt[], s: number, fromStart: boolean): Pt {
  let left = s;
  const n = points.length;
  for (let k = 1; k < n; k++) {
    const p = points[fromStart ? k - 1 : n - k];
    const q = points[fromStart ? k : n - 1 - k];
    const d = dist(p, q);
    if (d >= left && d > 0) return { x: p.x + ((q.x - p.x) * left) / d, y: p.y + ((q.y - p.y) * left) / d };
    left -= d;
  }
  return points[fromStart ? n - 1 : 0];
}

const turnBetween = (from: Pt, to: Pt) => Math.abs(Math.atan2(from.x * to.y - from.y * to.x, from.x * to.x + from.y * to.y));

const reverse = (v: Pt): Pt => ({ x: -v.x, y: -v.y });

/**
 * A crossing of two thick lines shows up as two T-junctions a short way apart.
 * Merge junctions closer than `reach` so that it becomes one again.
 */
function mergeJunctions(graph: LineGraph, reach: number): LineGraph {
  const parent = graph.nodes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const degree = graph.nodes.map(() => 0);
  for (const e of graph.edges) {
    if (e.a >= 0) degree[e.a]++;
    if (e.b >= 0) degree[e.b]++;
  }
  const between = graph.edges.filter((e) => e.a >= 0 && e.a !== e.b && degree[e.a] > 2 && degree[e.b] > 2);
  const near = (e: GraphEdge, limit: number) => pathLength(e.points, false) < limit;
  const twins = (e: GraphEdge, f: GraphEdge) => e !== f && Math.min(e.a, e.b) === Math.min(f.a, f.b) && Math.max(e.a, e.b) === Math.max(f.a, f.b);
  // A pair of short lines side by side is the slit between two strokes that almost coincide.
  const links = new Set(
    between.filter((e) => near(e, reach) || (near(e, reach * 2) && between.some((f) => twins(e, f) && near(f, reach * 2)))),
  );
  for (const e of links) parent[find(e.a)] = find(e.b);
  const roots = [...new Set(parent.map((_, i) => find(i)))];
  const number = new Map(roots.map((r, i) => [r, i]));
  const nodes = roots.map((r) => {
    const group = graph.nodes.filter((_, i) => find(i) === r);
    return { x: group.reduce((s, p) => s + p.x, 0) / group.length, y: group.reduce((s, p) => s + p.y, 0) / group.length };
  });
  const edges = graph.edges
    .filter((e) => !links.has(e))
    .map((e) => (e.a < 0 ? e : { ...e, a: number.get(find(e.a))!, b: number.get(find(e.b))! }))
    .filter((e) => e.a < 0 || e.a !== e.b || pathLength(e.points, false) >= reach);
  return joinPassing({ nodes, edges });
}

/** Junctions left with just two lines are not junctions any more. */
export function joinPassing({ nodes, edges }: LineGraph): LineGraph {
  const list = [...edges];
  for (let node = 0; node < nodes.length; node++) {
    const here = list.filter((e) => e.a === node || e.b === node);
    if (here.length === 1 && here[0].a === node && here[0].b === node) {
      list[list.indexOf(here[0])] = { a: -1, b: -1, points: here[0].points.slice(0, -1) };
      continue;
    }
    if (here.length !== 2 || here.some((e) => e.a === e.b)) continue;
    const [p, q] = here;
    const before = p.b === node ? p.points : [...p.points].reverse();
    const after = q.a === node ? q.points : [...q.points].reverse();
    const joined = {
      a: p.b === node ? p.a : p.b,
      b: q.a === node ? q.b : q.a,
      points: [...before.slice(0, -1), ...after.slice(1)],
    };
    list.splice(list.indexOf(p), 1);
    list.splice(list.indexOf(q), 1, joined);
  }
  return { nodes, edges: list };
}

/**
 * Joins edges into strokes, carrying each one straight on through crossings.
 * `width` is the line width; junctions closer together than `reach` count as one crossing.
 */
export function joinStrokes(source: LineGraph, width: number, reach: number): Stroke[] {
  const { nodes, edges } = mergeJunctions(source, reach);
  const lengths = edges.map((e) => pathLength(e.points, false));
  const ends: EdgeEnd[][] = nodes.map(() => []);
  edges.forEach((e, edge) => {
    if (e.a < 0) return;
    ends[e.a].push({ edge, atStart: true });
    ends[e.b].push({ edge, atStart: false });
  });
  const nodeOf = (end: EdgeEnd) => (end.atStart ? edges[end.edge].a : edges[end.edge].b);
  const key = (end: EdgeEnd) => end.edge * 2 + (end.atStart ? 0 : 1);
  const partner = new Map<number, EdgeEnd>();
  const pair = (p: EdgeEnd, q: EdgeEnd) => {
    partner.set(key(p), q);
    partner.set(key(q), p);
  };

  /** Heading away from the junction, measured clear of the blob where the lines overlap. */
  const heading = ({ edge, atStart }: EdgeEnd): Pt => {
    const reach = Math.min(width * 3.2, lengths[edge] * 0.6);
    const near = pointAlong(edges[edge].points, Math.min(width * 0.9, reach * 0.3), atStart);
    const far = pointAlong(edges[edge].points, reach, atStart);
    return { x: far.x - near.x, y: far.y - near.y };
  };

  // Where two closed shapes touch, they run along one shared edge. Lend that edge to the shape
  // it completes; the other shape then finds it free when its own ends are matched below.
  const lent = new Set<number>();
  const completed: [number, EdgeEnd][] = [];
  edges.forEach((e, edge) => {
    if (e.a < 0 || e.a === e.b || ends[e.a].length !== 3 || ends[e.b].length !== 3 || lent.has(edge)) return;
    const [start, finish] = [{ edge, atStart: true }, { edge, atStart: false }];
    let best: EdgeEnd | null = null;
    let least = SHARED_TURN;
    for (const link of ends[e.b]) {
      const far = { edge: link.edge, atStart: !link.atStart };
      if (link.edge === edge || nodeOf(far) !== e.a || lengths[link.edge] >= lengths[edge]) continue;
      const turn = Math.max(turnBetween(reverse(heading(finish)), heading(link)), turnBetween(reverse(heading(far)), heading(start)));
      if (turn >= least || lent.has(link.edge)) continue;
      least = turn;
      best = link;
    }
    if (!best) return;
    lent.add(best.edge);
    completed.push([edge, best]);
  });
  const whole = new Set(completed.map(([edge]) => edge));

  for (const all of ends) {
    if (all.length === 2) {
      pair(all[0], all[1]);
      continue;
    }
    const group = all.filter((end) => !whole.has(end.edge));
    if (group.length < 2) continue;
    const headings = group.map(heading);
    let best: [number, number][] = [];
    let least = Infinity;
    // Every way of pairing the ends; leaving two unpaired costs as much as the sharpest allowed turn.
    const match = (rest: number[], pairs: [number, number][], cost: number) => {
      if (cost >= least) return;
      if (rest.length === 0) {
        least = cost;
        best = pairs;
        return;
      }
      const [i, ...others] = rest;
      for (const j of others) {
        const turn = turnBetween(reverse(headings[i]), headings[j]);
        if (turn < MAX_TURN) match(others.filter((k) => k !== j), [...pairs, [i, j]], cost + turn);
      }
      match(others, pairs, cost + MAX_TURN / 2);
    };
    match(group.slice(0, 9).map((_, i) => i), [], 0);
    best.forEach(([i, j]) => pair(group[i], group[j]));
  }

  const used = new Set<number>();
  const strokes: Stroke[] = [];
  const walk = (first: EdgeEnd) => {
    const chain: EdgeEnd[] = [];
    let end: EdgeEnd | undefined = first;
    while (end && !used.has(end.edge)) {
      used.add(end.edge);
      chain.push(end);
      end = partner.get(key({ edge: end.edge, atStart: !end.atStart }));
    }
    strokes.push(assemble(chain, end !== undefined));
  };

  const assemble = (chain: EdgeEnd[], looped: boolean): Stroke => {
    const first = chain[0];
    const last = { edge: chain[chain.length - 1].edge, atStart: !chain[chain.length - 1].atStart };
    const from = nodeOf(first);
    const to = nodeOf(last);
    // A stroke that comes back to the very junction it left is a closed shape with a corner there.
    const closed = looped || (from >= 0 && from === to && chain.reduce((s, c) => s + lengths[c.edge], 0) > width * 6);
    const points: Pt[] = [];
    chain.forEach((c, i) => {
      const line = c.atStart ? edges[c.edge].points : [...edges[c.edge].points].reverse();
      const next = i + 1 < chain.length ? chain[i + 1] : looped ? chain[0] : null;
      const cutStart = i > 0 || looped ? crossingTrim(c) : 0;
      const cutEnd = next ? crossingTrim({ edge: c.edge, atStart: !c.atStart }) : 0;
      points.push(...trim(line, cutStart, cutEnd));
      if (next && cutEnd > 0) {
        const ahead = next.atStart ? edges[next.edge].points : [...edges[next.edge].points].reverse();
        points.push(...bridge(points, trim(ahead, crossingTrim(next), 0), width));
      }
    });
    if (!looped && from >= 0 && ends[from].length > 1) points.unshift(nodes[from]);
    if (!looped && !closed && to >= 0 && ends[to].length > 1) points.push(nodes[to]);
    return {
      points,
      closed,
      freeStart: !closed && from >= 0 && ends[from].length === 1,
      freeEnd: !closed && to >= 0 && ends[to].length === 1,
      nodes: [...new Set(chain.flatMap((c) => [edges[c.edge].a, edges[c.edge].b]).filter((v) => v >= 0))],
    };
  };
  /** Near a crossing the line's middle is pulled towards the other line, so that part is redrawn. */
  const crossingTrim = (end: EdgeEnd) =>
    ends[nodeOf(end)].length > 2 ? Math.min(width * 1.1, lengths[end.edge] * 0.3) : 0;

  for (const [edge, link] of completed) {
    used.add(edge);
    strokes.push(assemble([{ edge, atStart: true }, link], true));
    if (![true, false].some((atStart) => partner.has(key({ edge: link.edge, atStart })))) used.add(link.edge);
  }
  edges.forEach((e, edge) => {
    if (e.a < 0) {
      used.add(edge);
      strokes.push({ points: e.points, closed: true, freeStart: false, freeEnd: false, nodes: [] });
    }
  });
  for (const atStart of [true, false]) {
    edges.forEach((_, edge) => {
      if (!used.has(edge) && !partner.has(key({ edge, atStart }))) walk({ edge, atStart });
    });
  }
  edges.forEach((_, edge) => {
    if (!used.has(edge)) walk({ edge, atStart: true });
  });
  return strokes.filter((s) => s.points.length > 1);
}

/** The part of a polyline left after cutting this much length off its start and end. */
export function trim(points: Pt[], start: number, end: number): Pt[] {
  if (start <= 0 && end <= 0) return points;
  const total = pathLength(points, false);
  const out: Pt[] = [];
  if (start > 0) out.push(pointAlong(points, start, true));
  let s = 0;
  points.forEach((p, i) => {
    if (i) s += dist(points[i - 1], p);
    if (s > start && s < total - end) out.push(p);
    else if (i === 0 && start <= 0) out.push(p);
  });
  if (end > 0) out.push(pointAlong(points, end, false));
  else if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
  return out;
}

/** A smooth curve from the end of one line to the start of the next, both headings kept. */
export function bridge(before: Pt[], after: Pt[], width: number): Pt[] {
  const p = before[before.length - 1];
  const q = after[0];
  const back = pointAlong(before, width * 1.5, false);
  const ahead = pointAlong(after, width * 1.5, true);
  return bridgeCurve(p, { x: p.x - back.x, y: p.y - back.y }, q, { x: ahead.x - q.x, y: ahead.y - q.y });
}

/** Points strictly between p and q on a cubic that leaves p along `out` and arrives at q along `into`. */
export function bridgeCurve(p: Pt, out: Pt, q: Pt, into: Pt): Pt[] {
  const gap = dist(p, q);
  const n = Math.max(1, Math.round(gap));
  const unit = (v: Pt) => {
    const l = Math.hypot(v.x, v.y) || 1;
    return { x: (v.x / l) * gap, y: (v.y / l) * gap };
  };
  const a = unit(out);
  const b = unit(into);
  return Array.from({ length: n - 1 }, (_, i) => {
    const t = (i + 1) / n;
    const h0 = 2 * t ** 3 - 3 * t ** 2 + 1;
    const h1 = t ** 3 - 2 * t ** 2 + t;
    const h2 = -2 * t ** 3 + 3 * t ** 2;
    const h3 = t ** 3 - t ** 2;
    return { x: h0 * p.x + h1 * a.x + h2 * q.x + h3 * b.x, y: h0 * p.y + h1 * a.y + h2 * q.y + h3 * b.y };
  });
}
