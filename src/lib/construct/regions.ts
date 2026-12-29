/** Pen outline -> the regions it encloses, and which of them the drawer meant to be solid. */
import { dist } from "./geometry";
import { blurField, components, makeField, nearestSite, type Field } from "./raster";
import { pathLength, traceContours } from "./contour";
import { bridgeCurve, joinStrokes, type GraphEdge, type LineGraph } from "./stroke-graph";
import type { Pt } from "./types";

export interface Region {
  id: string;
  /** Number of this region in `RegionMap.labels`. */
  label: number;
  area: number;
  /** The point furthest from any ink. */
  heart: Pt;
  /** Filled unless the user says otherwise. */
  solid: boolean;
}

export interface RegionMap {
  width: number;
  height: number;
  /**
   * Region of every pixel: 0 outside, then 1, 2, ... Ink pixels belong to the
   * nearest region, so neighbouring regions meet along the middle of the pen line.
   */
  labels: Int32Array;
  /** Where there is no ink. */
  open: Uint8Array;
  regions: Region[];
}

interface LooseEnd {
  at: Pt;
  /** Unit vector pointing onwards, the way the pen was going. */
  heading: Pt;
  edge: GraphEdge;
  atStart: boolean;
}

/** Bridge breaks in the drawn line of up to `reach` pixels by drawing the missing piece. */
export function closeGaps(cover: Field, graph: LineGraph, pen: number, reach: number): Field {
  const ends = looseEnds(graph, pen);
  if (ends.length === 0 || reach <= 0) return cover;
  const out: Field = { ...cover, data: cover.data.slice() };
  const taken = new Set<LooseEnd>();
  const options: { p: LooseEnd; q: LooseEnd; cost: number }[] = [];
  ends.forEach((p, i) => {
    for (const q of ends.slice(i + 1)) {
      const d = dist(p.at, q.at);
      // Ends that point at each other are a break in one line; ends passing each other need to be closer.
      const facing = (along(p, q.at) + along(q, p.at)) / 2;
      const cost = d * (1.25 - 0.35 * facing);
      if (cost <= reach) options.push({ p, q, cost });
    }
  });
  options.sort((a, b) => a.cost - b.cost);
  for (const { p, q } of options) {
    if (taken.has(p) || taken.has(q)) continue;
    taken.add(p).add(q);
    drawBridge(out, p, q, pen);
  }
  // An end that stops just short of another part of the drawing, or of the line's own beginning.
  for (const p of ends) {
    if (taken.has(p)) continue;
    let target: Pt | null = null;
    let least = reach * 0.6;
    for (const edge of graph.edges) {
      const length = pathLength(edge.points, false);
      let travelled = 0;
      edge.points.forEach((q, i) => {
        if (i) travelled += dist(q, edge.points[i - 1]);
        const d = dist(p.at, q);
        if (d >= least) return;
        const own = edge !== p.edge ? Infinity : p.atStart ? travelled : length - travelled;
        // Right next to the end any direction will do; further away it has to be heading there.
        if (own < d * 3 + pen * 2 || (d > pen * 3 && along(p, q) < 0.6)) return;
        least = d;
        target = q;
      });
    }
    if (target) drawLine(out, [p.at, target], pen);
  }
  return out;
}

/** Last resort for a drawing that encloses nothing: join the ends of its longest line. */
export function closeLongest(cover: Field, graph: LineGraph, pen: number): Field | null {
  const ends = looseEnds(graph, pen);
  if (ends.length < 2) return null;
  let best: [LooseEnd, LooseEnd] | null = null;
  let widest = pen * 2;
  ends.forEach((p, i) => {
    for (const q of ends.slice(i + 1)) {
      if (dist(p.at, q.at) <= widest) continue;
      widest = dist(p.at, q.at);
      best = [p, q];
    }
  });
  if (!best) return null;
  const out: Field = { ...cover, data: cover.data.slice() };
  const [p, q] = best as [LooseEnd, LooseEnd];
  drawLine(out, [p.at, q.at], pen);
  return out;
}

/** How directly `end` heads for `target`, -1..1. */
function along(end: LooseEnd, target: Pt): number {
  const d = dist(end.at, target) || 1;
  return ((target.x - end.at.x) * end.heading.x + (target.y - end.at.y) * end.heading.y) / d;
}

function looseEnds(graph: LineGraph, pen: number): LooseEnd[] {
  const degree = graph.nodes.map(() => 0);
  for (const e of graph.edges) {
    if (e.a < 0) continue;
    degree[e.a]++;
    degree[e.b]++;
  }
  const ends: LooseEnd[] = [];
  const add = (edge: GraphEdge, atStart: boolean) => {
    const points = atStart ? edge.points : [...edge.points].reverse();
    const at = points[0];
    const back = points.find((p) => dist(p, at) > pen * 2.5) ?? points[points.length - 1];
    const l = dist(at, back) || 1;
    ends.push({ at, heading: { x: (at.x - back.x) / l, y: (at.y - back.y) / l }, edge, atStart });
  };
  for (const e of graph.edges) {
    if (e.a < 0) continue;
    if (degree[e.a] === 1) add(e, true);
    if (degree[e.b] === 1) add(e, false);
  }
  return ends;
}

function drawBridge(cover: Field, p: LooseEnd, q: LooseEnd, pen: number) {
  // Follow the pen's direction only where it leads towards the other end.
  const straight = { x: q.at.x - p.at.x, y: q.at.y - p.at.y };
  const out = along(p, q.at) > 0.7 ? p.heading : straight;
  const into = along(q, p.at) > 0.7 ? { x: -q.heading.x, y: -q.heading.y } : straight;
  drawLine(cover, [p.at, ...bridgeCurve(p.at, out, q.at, into), q.at], pen);
}

function drawLine(cover: Field, points: Pt[], pen: number) {
  const r = pen / 2;
  // The empty border has to stay empty: it is what marks the outside.
  const keep = (v: number, size: number) => Math.min(size - r - 3, Math.max(r + 3, v));
  const line = points.map((p) => ({ x: keep(p.x, cover.width), y: keep(p.y, cover.height) }));
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const n = Math.max(1, Math.ceil(dist(a, b)));
    for (let k = 0; k <= n; k++) {
      const x = a.x + ((b.x - a.x) * k) / n;
      const y = a.y + ((b.y - a.y) * k) / n;
      for (let v = Math.max(0, Math.floor(y - r - 1)); v <= Math.min(cover.height - 1, y + r + 1); v++) {
        for (let u = Math.max(0, Math.floor(x - r - 1)); u <= Math.min(cover.width - 1, x + r + 1); u++) {
          const c = Math.min(1, Math.max(0, r + 0.5 - Math.hypot(u + 0.5 - x, v + 0.5 - y)));
          if (c > cover.data[v * cover.width + u]) cover.data[v * cover.width + u] = c;
        }
      }
    }
  }
}

/** `cover` must have an empty border, which marks the outside. */
export function findRegions(cover: Field, pen: number): RegionMap {
  const { width, height, data } = cover;
  const parts = components(width, height, (i) => data[i] < 0.5, false);
  const outside = parts.labels[0];
  const toInk = nearestSite(width, height, (i) => data[i] >= 0.5).dist2;
  const deepest = parts.areas.map(() => ({ depth: 0, i: 0 }));
  for (let i = 0; i < data.length; i++) {
    const p = parts.labels[i];
    if (p && toInk[i] > deepest[p].depth) deepest[p] = { depth: toInk[i], i };
  }
  // Slits between two passes of the pen are part of the line, not shapes.
  const found = parts.areas
    .map((area, p) => ({ area, p }))
    .filter(({ area, p }) => p > 0 && p !== outside && Math.sqrt(deepest[p].depth) > pen * 0.75 && area > pen * pen * 3)
    .sort((a, b) => b.area - a.area);
  const number = new Int32Array(parts.areas.length).fill(-1);
  number[outside] = 0;
  found.forEach(({ p }, k) => (number[p] = k + 1));

  const open = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) open[i] = parts.labels[i] && number[parts.labels[i]] >= 0 ? 1 : 0;
  const near = nearestSite(width, height, (i) => open[i] === 1).site;
  const labels = new Int32Array(data.length);
  for (let i = 0; i < data.length; i++) labels[i] = number[parts.labels[near[i]]];

  const x0 = Math.min(...found.map(({ p }) => parts.boxes[p].x0));
  const y0 = Math.min(...found.map(({ p }) => parts.boxes[p].y0));
  const size = Math.max(1, ...found.map(({ p }) => Math.max(parts.boxes[p].x1 - x0, parts.boxes[p].y1 - y0)));
  const taken = new Set<string>();
  const regions = found.map(({ p, area }, k): Region => {
    const { i } = deepest[p];
    const heart = { x: (i % width) + 0.5, y: Math.floor(i / width) + 0.5 };
    // Named after where it is, so a region keeps its name when others appear or vanish.
    const name = `r${Math.round(((heart.x - x0) / size) * 20)}-${Math.round(((heart.y - y0) / size) * 20)}`;
    let id = name;
    for (let extra = 2; taken.has(id); extra++) id = `${name}-${extra}`;
    taken.add(id);
    return { id, label: k + 1, area, heart, solid: false };
  });
  const map: RegionMap = { width, height, labels, open, regions };
  const solid = solidRegions(map, pen);
  regions.forEach((r) => (r.solid = solid.has(r.label)));
  return map;
}

/**
 * Which regions a drawing means to be filled.
 *
 * The lines are first read back as the closed shapes someone drew, carrying
 * each line straight on through crossings. A shape inside another is a hole in
 * it (and a shape inside that is solid again); shapes that merely overlap are
 * both solid, so the lens they share is too.
 */
function solidRegions(map: RegionMap, pen: number): Set<number> {
  const { regions } = map;
  const { graph, sides, groups } = borderGraph(map);
  const area = [0, ...regions.map((r) => r.area)];
  const size = (s: Set<number>) => [...s].reduce((sum, l) => sum + area[l], 0);

  interface Shape {
    inside: Set<number>;
    nodes: number[];
  }
  const shapes: Shape[] = [];
  const groupIds = [...new Set(groups)];
  for (const group of groupIds) {
    const own = graph.edges.map((_, i) => i).filter((i) => groups[i] === group);
    const drawn: Shape[] = joinStrokes({ nodes: graph.nodes, edges: own.map((i) => graph.edges[i]) }, pen, pen * 1.7)
      .filter((s) => s.closed)
      .map((s) => ({
        inside: new Set(regions.filter((r) => winds(s.points, r.heart)).map((r) => r.label)),
        nodes: s.nodes,
      }))
      .filter((s) => s.inside.size > 0);
    shapes.push(...drawn);

    // Regions fenced in by several lines that never close on their own.
    const depth = depths(regions.length + 1, own.map((i) => sides[i]), sides.filter((_, i) => groups[i] !== group));
    const covered = new Set(drawn.flatMap((s) => [...s.inside]));
    // One that touches no outside edge is a hole, like the eye of a handle, unless it is a leftover between many others.
    const neighbours = (l: number) => new Set(own.flatMap((i) => (sides[i].includes(l) ? sides[i] : []))).size - 1;
    const patchwork = new Set(
      regions.map((r) => r.label).filter((l) => !covered.has(l) && (depth[l] % 2 === 1 || (depth[l] % 2 === 0 && depth[l] > 0 && neighbours(l) > 2))),
    );
    if (patchwork.size > 0) shapes.push({ inside: patchwork, nodes: [] });
  }

  shapes.sort((a, b) => size(b.inside) - size(a.inside));
  const children: Shape[][] = shapes.map(() => []);
  const roots: Shape[] = [];
  shapes.forEach((shape, k) => {
    for (let p = k - 1; p >= 0; p--) {
      const parent = shapes[p];
      const shared = size(new Set([...shape.inside].filter((l) => parent.inside.has(l))));
      if (shared < size(shape.inside) * 0.95) continue;
      // Two shapes crossing at a shallow angle can be read as an outer rim plus the lens they share.
      // Such a lens cuts the rest of the rim's inside in two; a real hole does not.
      const rest = [...parent.inside].filter((l) => !shape.inside.has(l) && area[l] > size(shape.inside) * 0.1);
      const lens = rest.length > 1 && shape.nodes.filter((n) => parent.nodes.includes(n)).length > 1;
      if (!lens) children[p].push(shape);
      return;
    }
    roots.push(shape);
  });
  const paint = (shape: Shape): Set<number> => {
    const out = new Set(shape.inside);
    for (const child of children[shapes.indexOf(shape)]) for (const l of paint(child)) out.delete(l);
    return out;
  };
  return new Set(roots.flatMap((r) => [...paint(r)]));
}

/** Number of `walls` that must be crossed to reach each region from outside; `doors` are free to pass. */
function depths(count: number, walls: [number, number][], doors: [number, number][]): number[] {
  const depth = new Array<number>(count).fill(Infinity);
  depth[0] = 0;
  for (let changed = true; changed; ) {
    changed = false;
    const relax = (from: number, to: number, cost: number) => {
      if (depth[from] + cost >= depth[to]) return;
      depth[to] = depth[from] + cost;
      changed = true;
    };
    for (const [p, q] of walls) {
      relax(p, q, 1);
      relax(q, p, 1);
    }
    for (const [p, q] of doors) {
      relax(p, q, 0);
      relax(q, p, 0);
    }
  }
  return depth;
}

/** Whether a closed path goes around `p` at least once on balance. */
function winds(path: Pt[], p: Pt): boolean {
  let turns = 0;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    const [a, b] = [path[j], path[i]];
    if (a.y <= p.y === b.y <= p.y) continue;
    const x = a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x);
    if (x > p.x) turns += b.y > a.y ? 1 : -1;
  }
  return turns !== 0;
}

/** The lines along which regions meet, as a graph on pixel corners. */
function borderGraph({ width, height, labels }: RegionMap) {
  const w = width + 1;
  const label = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : labels[y * width + x]);
  // Directions out of a pixel corner: right, down, left, up.
  const step = [1, w, -1, -w];
  const walls = (c: number) => {
    const x = c % w;
    const y = (c - x) / w;
    const [nw, ne, sw, se] = [label(x - 1, y - 1), label(x, y - 1), label(x - 1, y), label(x, y)];
    return [ne !== se, se !== sw, sw !== nw, nw !== ne];
  };
  const beside = (c: number, d: number): [number, number] => {
    const x = c % w;
    const y = (c - x) / w;
    const [nw, ne, sw, se] = [label(x - 1, y - 1), label(x, y - 1), label(x - 1, y), label(x, y)];
    return ([[ne, se], [se, sw], [sw, nw], [nw, ne]] as [number, number][])[d];
  };

  const corners: number[] = [];
  const nodeOf = new Map<number, number>();
  const nodes: Pt[] = [];
  const point = (c: number): Pt => ({ x: c % w, y: Math.floor(c / w) });
  for (let y = 0; y <= height; y++) {
    for (let x = 0; x <= width; x++) {
      const here = label(x, y);
      if (here === label(x - 1, y) && here === label(x, y - 1) && here === label(x - 1, y - 1)) continue;
      const c = y * w + x;
      corners.push(c);
      if (walls(c).filter(Boolean).length > 2) {
        nodeOf.set(c, nodes.length);
        nodes.push(point(c));
      }
    }
  }

  const edges: GraphEdge[] = [];
  const sides: [number, number][] = [];
  const used = new Set<number>();
  const trail = (start: number, direction: number) => {
    const points = [point(start)];
    let c = start;
    let d = direction;
    for (;;) {
      used.add(c * 4 + d);
      c += step[d];
      used.add(c * 4 + ((d + 2) & 3));
      points.push(point(c));
      if (nodeOf.has(c) || c === start) break;
      const back = (d + 2) & 3;
      d = walls(c).findIndex((wall, k) => wall && k !== back);
    }
    const closed = !nodeOf.has(start);
    edges.push({
      a: closed ? -1 : nodeOf.get(start)!,
      b: closed ? -1 : nodeOf.get(c)!,
      points: closed ? points.slice(0, -1) : points,
    });
    sides.push(beside(start, direction));
  };
  for (const c of nodeOf.keys()) walls(c).forEach((wall, d) => wall && !used.has(c * 4 + d) && trail(c, d));
  for (const c of corners) walls(c).forEach((wall, d) => wall && !used.has(c * 4 + d) && trail(c, d));

  // Lines that hang together form one drawing; separate drawings nest inside each other.
  const parent = nodes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (const e of edges) if (e.a >= 0) parent[find(e.a)] = find(e.b);
  const groups = edges.map((e, i) => (e.a >= 0 ? find(e.a) : nodes.length + i));
  return { graph: { nodes, edges }, sides, groups };
}

/** Positive inside the chosen regions, 0 along the middle of the pen line around them. */
export function regionField(map: RegionMap, chosen: Set<number>): Field {
  const { width, height, labels, open } = map;
  const inside = nearestSite(width, height, (i) => open[i] === 1 && chosen.has(labels[i])).dist2;
  const outside = nearestSite(width, height, (i) => open[i] === 1 && !chosen.has(labels[i])).dist2;
  const raw = makeField(width, height);
  for (let i = 0; i < raw.data.length; i++) {
    const v = (Math.sqrt(outside[i]) - Math.sqrt(inside[i])) / 2;
    raw.data[i] = Math.min(30, Math.max(-30, v));
  }
  return blurField(raw, 1.2);
}

/** Outline of one region, for hovering and clicking. */
export function regionOutline(map: RegionMap, label: number): Pt[][] {
  const { width, height, labels } = map;
  let [x0, y0, x1, y1] = [width, height, 0, 0];
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] !== label) continue;
    const x = i % width;
    const y = (i - x) / width;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const PAD = 5;
  const part = makeField(x1 - x0 + 1 + 2 * PAD, y1 - y0 + 1 + 2 * PAD);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (labels[y * width + x] === label) part.data[(y - y0 + PAD) * part.width + x - x0 + PAD] = 1;
    }
  }
  return traceContours(blurField(part, 1.5), 0.5).map((loop) => loop.map((p) => ({ x: p.x + x0 - PAD, y: p.y + y0 - PAD })));
}
