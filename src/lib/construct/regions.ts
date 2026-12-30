/** Pen outline -> the regions it encloses, and which of them the drawer meant to be solid. */
import { SHORTEST_STROKE, type Skeleton } from "./centerline";
import { dist } from "./geometry";
import { blurField, components, makeField, nearestSite, signedDistance, type Components, type Field } from "./raster";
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

/** The white areas that ink goes all the way round, largest first. `cover` must have an empty border, which marks the outside. */
function enclosedAreas(cover: Field, pen: number) {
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
  return { parts, outside, deepest, found };
}

/** `cover` must have an empty border, which marks the outside. */
export function findRegions(cover: Field, pen: number): RegionMap {
  const { width, height, data } = cover;
  const { parts, outside, deepest, found } = enclosedAreas(cover, pen);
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
  const name = placeNames("r", { x: x0, y: y0 }, size);
  const regions = found.map(({ p, area }, k): Region => {
    const { i } = deepest[p];
    const heart = { x: (i % width) + 0.5, y: Math.floor(i / width) + 0.5 };
    return { id: name(heart), label: k + 1, area, heart, solid: false };
  });
  const map: RegionMap = { width, height, labels, open, regions };
  const solid = solidRegions(map, pen);
  regions.forEach((r) => (r.solid = solid.has(r.label)));
  return map;
}

/** Names areas after where they are, so that one keeps its name when others appear or vanish. */
export function placeNames(prefix: string, origin: Pt, size: number): (heart: Pt) => string {
  const taken = new Set<string>();
  return (heart) => {
    const name = `${prefix}${Math.round(((heart.x - origin.x) / size) * 20)}-${Math.round(((heart.y - origin.y) / size) * 20)}`;
    let id = name;
    for (let extra = 2; taken.has(id); extra++) id = `${name}-${extra}`;
    taken.add(id);
    return id;
  };
}

/** A separate part of a drawing that was filled in, such as an eye or the dot of an i. */
export interface SolidPart {
  /** Its ink alone, with an empty border. Starts at (x, y) of the drawing. */
  cover: Field;
  x: number;
  y: number;
  area: number;
  /** The point furthest from its edge. */
  heart: Pt;
  /** Of the widest circle that fits in. */
  width: number;
}

/** Ink down to this share of a full stroke still joins two parts. Below that there is paper between them. */
const JOINED = 0.3;
/** Pixels of empty border around a part that was cut out, enough to look beyond its edge. */
const BORDER = 3;
/** In pen widths. Pressing harder does not make a line this wide. */
const WIDER_THAN_LINE = 1.5;
/** In pen widths. Lines that cross, meet in a sharp corner or were drawn twice are not this wide. */
const SURELY_SOLID = 3;
/** Something this many times as long as it is wide is a line of a thicker pen. */
const LONGEST_SOLID = 3.5;
/** Its counterpart for the area, over the width squared. It rules out rings and bent lines. */
const LARGEST_SOLID = 3;

/** In pen widths. Ink this thin, */
const FINE = 0.6;
/** in a part no larger than this, is lettering such as a registered mark, and no line of this pen would do for it. */
const FINE_PRINT = 4;

const sideOf = ({ cover }: SolidPart) => Math.max(cover.width, cover.height) - 2 * BORDER;

/** Whether a part is about as long as it is wide, unlike a dash or a bent line. */
export const isCompact = (part: SolidPart) => part.area <= LARGEST_SOLID * part.width ** 2 && sideOf(part) <= LONGEST_SOLID * part.width;

const labelAt = (labels: Int32Array, width: number, p: Pt) => labels[Math.floor(p.y) * width + Math.floor(p.x)];

function cutOut(cover: Field, labels: Int32Array, id: number, box: Components["boxes"][number]): SolidPart {
  const [x, y] = [box.x0 - BORDER, box.y0 - BORDER];
  const part = makeField(box.x1 - x + 1 + BORDER, box.y1 - y + 1 + BORDER);
  for (let v = Math.max(0, -y); v < Math.min(part.height, cover.height - y); v++) {
    for (let u = Math.max(0, -x); u < Math.min(part.width, cover.width - x); u++) {
      const i = (v + y) * cover.width + u + x;
      // The soft rim of the ink carries the exact place of its edge.
      if (labels[i] === id || labels[i] === 0) part.data[v * part.width + u] = cover.data[i];
    }
  }
  const toPaper = nearestSite(part.width, part.height, (i) => part.data[i] < 0.5).dist2;
  let area = 0;
  let deepest = 0;
  part.data.forEach((v, i) => {
    if (v >= 0.5) area++;
    if (toPaper[i] > toPaper[deepest]) deepest = i;
  });
  const heart = { x: x + (deepest % part.width) + 0.5, y: y + Math.floor(deepest / part.width) + 0.5 };
  // Pixel centres sit half a pixel inside the edge.
  return { cover: part, x, y, area, heart, width: Math.max(0, 2 * Math.sqrt(toPaper[deepest]) - 1) };
}

/** A drawing as large as the one they were taken from with nothing but these parts in it. */
export function gatherParts(parts: SolidPart[], width: number, height: number): Field {
  const out = makeField(width, height);
  for (const { cover, x, y } of parts) {
    cover.data.forEach((v, i) => {
      const u = x + (i % cover.width);
      const o = (y + Math.floor(i / cover.width)) * width + u;
      if (v > 0 && u >= 0 && u < width && o >= 0 && o < out.data.length) out.data[o] = Math.max(out.data[o], v);
    });
  }
  return out;
}

/** The separate parts of a drawing. */
export const patchesOf = ({ width, height, data }: Field): Components => components(width, height, (i) => data[i] > JOINED, true);

const longerSide = ({ x0, y0, x1, y1 }: Components["boxes"][number]) => Math.max(x1 - x0, y1 - y0) + 1;

/** Takes the parts out that `isPart` picks from those no longer than `longest`. */
export function takeParts(cover: Field, { labels, boxes }: Components, longest: number, isPart: (part: SolidPart, id: number) => boolean): { rest: Field; parts: SolidPart[] } {
  const taken = new Set<number>();
  const parts = boxes.flatMap((box, id) => {
    if (id === 0 || longerSide(box) > longest) return [];
    const part = cutOut(cover, labels, id, box);
    if (!isPart(part, id)) return [];
    taken.add(id);
    return [part];
  });
  if (parts.length === 0) return { rest: cover, parts };
  return { rest: { ...cover, data: cover.data.map((v, i) => (taken.has(labels[i]) ? 0 : v)) }, parts };
}

/** What a pen left on the paper. */
export interface PenDrawing {
  lines: Field;
  /** What was filled in and touches no line. Neither a middle line nor an enclosed area would show it. */
  solids: SolidPart[];
  /** Areas of parts below the least that was asked for, in pixels. They are in neither. */
  crumbs: number[];
}

/** What a line drawing makes of a graph: whatever is too short for a stroke is not in it. */
const strokesOf = ({ graph, penWidth: pen }: Skeleton) => joinStrokes(graph, pen, pen * 2.5).filter((s) => pathLength(s.points, s.closed) > SHORTEST_STROKE * pen);

/** Tells lines from solid parts. `least` is the smallest area worth keeping. */
export function splitSolids(cover: Field, skeleton: Skeleton, least: number): PenDrawing {
  const { penWidth: pen, maxWidth } = skeleton;
  const patches = patchesOf(cover);
  const crumbs: number[] = [];
  if (patches.areas.length === 2) return { lines: cover, solids: [], crumbs };
  const drawn = new Set(strokesOf(skeleton).map(({ points }) => labelAt(patches.labels, cover.width, points[points.length >> 1])));
  const longest = Math.max(LONGEST_SOLID * maxWidth, FINE_PRINT * pen);
  const { rest, parts } = takeParts(cover, patches, longest, (part, id) => {
    const isStroke = drawn.has(id);
    if (part.area < least) {
      if (!isStroke) crumbs.push(part.area);
      return false;
    }
    if (isCompact(part) && part.width >= SURELY_SOLID * pen) return true;
    if (part.width <= FINE * pen && sideOf(part) <= FINE_PRINT * pen) return true;
    // Something drawn around a white area is a line, however small it is.
    return (!isStroke || (isCompact(part) && part.width >= WIDER_THAN_LINE * pen)) && enclosedAreas(part.cover, pen).found.length === 0;
  });
  // With nothing else in the picture, its solid parts are the drawing.
  const inkLeft = rest.data.reduce((sum, v) => sum + (v >= 0.5 ? 1 : 0), 0);
  return inkLeft > crumbs.reduce((a, b) => a + b, 0) ? { lines: rest, solids: parts, crumbs } : { lines: cover, solids: [], crumbs };
}

/** In pen widths. What is left of ink this far from its edge is no line. */
const CORE = 1.1;

/**
 * Solid parts that hang on to a line, such as the head of a pin, without that line. The `round`
 * ones can be drawn as they are. Others may just as well be lines that lie close together.
 */
export function attachedSolids(lines: Field, { penWidth: pen, maxWidth }: Skeleton): { round: SolidPart[]; others: number } {
  if (maxWidth < SURELY_SOLID * pen) return { round: [], others: 0 };
  const { width, height } = lines;
  const depth = signedDistance(lines);
  const coverOf = (level: (i: number) => number): Field => {
    const out = makeField(width, height);
    for (let i = 0; i < out.data.length; i++) out.data[i] = Math.min(1, Math.max(0, level(i) + 0.5));
    return out;
  };
  // Shrunk until all lines are gone, and grown again by as much.
  const cores = signedDistance(coverOf((i) => depth.data[i] - CORE * pen));
  const opened = coverOf((i) => cores.data[i] + CORE * pen);
  const { parts } = takeParts(opened, patchesOf(opened), Infinity, (part) => part.width >= SURELY_SOLID * pen);
  const round = parts.filter(isCompact);
  return { round, others: parts.length - round.length };
}

/** In pen widths. Ends that run past a corner are shorter. */
const SHORTEST_LOOSE = 4;

/**
 * How many pen lines have the same area on both sides, inside a shape or out. They enclose
 * nothing, so nothing of them is left once the areas are filled.
 */
export function countLooseLines({ width, height, labels }: RegionMap, lines: Field, { graph, penWidth: pen }: Skeleton): number {
  const label = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : labels[Math.floor(y) * width + Math.floor(x)]);
  const reach = pen * 0.9 + 1;
  const isLoose = (p: Pt) => {
    const here = label(p.x, p.y);
    return [0, 1, 2, 3, 4, 5, 6, 7].every((k) => label(p.x + reach * Math.cos((k * Math.PI) / 4), p.y + reach * Math.sin((k * Math.PI) / 4)) === here);
  };
  const patches = patchesOf(lines);
  const accounted = new Set<number>();
  let count = 0;
  for (const { points, closed } of joinStrokes(graph, pen, pen * 2.5)) {
    const loose = points.map(isLoose);
    const patch = labelAt(patches.labels, width, points[points.length >> 1]);
    if (loose.includes(false)) accounted.add(patch);
    // A closed line is looked at from where a loose stretch begins, so that none is counted in two halves.
    const start = closed ? Math.max(0, loose.findIndex((v, i) => v && !loose[(i || loose.length) - 1])) : 0;
    let length = 0;
    points.forEach((_, k) => {
      const i = (start + k) % points.length;
      const before = length;
      length = loose[i] ? before + (k > 0 ? dist(points[i], points[(i || points.length) - 1]) : 0) : 0;
      if (before >= SHORTEST_LOOSE * pen || length < SHORTEST_LOOSE * pen) return;
      count++;
      accounted.add(patch);
    });
  }
  // Short marks that stand by themselves are lost as well.
  patches.labels.forEach((id, i) => {
    if (id === 0 || accounted.has(id) || lines.data[i] < 0.5) return;
    accounted.add(id);
    if (patches.areas[id] >= pen * pen) count++;
  });
  return count;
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
