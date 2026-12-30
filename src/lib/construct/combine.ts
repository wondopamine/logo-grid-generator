/**
 * Designing with shapes: add a circle or rectangle to the logo, cut it out, or
 * keep only what lies inside it.
 *
 * Added shapes stay parametric. The outline is re-derived from the exact arcs
 * and lines every time something moves, so a circle can slide across the logo,
 * leave it and come back without anything breaking.
 *
 * Every edge is cut where it meets another one, and each piece is judged by
 * whether there is ink on its two sides. Designers line things up, so edges
 * that touch in a point, share a corner or run along each other are the rule.
 */
import { arcSpan, clamp, contactPoint, dist, distanceToShape, segmentEnds, smoothGap, tangentAt, TAU, wrapAngle } from "./geometry";
import type { CircleShape, Joint, LineShape, LogoModel, Loop, ModelLayer, Pt, Segment, Shape } from "./types";

export type AddedOp = "guide" | "add" | "cut" | "intersect";

interface AddedBase {
  id: string;
  /** guide: drawn for reference only. */
  op: AddedOp;
  /** Shapes that follow each other with the same group are worked out together. */
  group?: string;
  cx: number;
  cy: number;
}

export interface AddedCircle extends AddedBase {
  kind: "circle";
  r: number;
}

export interface AddedRect extends AddedBase {
  kind: "rect";
  width: number;
  height: number;
  /** Corner radius, 0 for sharp corners. */
  radius: number;
  /** Radians, clockwise on screen. */
  angle: number;
}

export type AddedShape = AddedCircle | AddedRect;

export const NEW_LAYER_COLOR = "#111111";

/** Points closer than this are the same corner. */
const SAME = 1e-3;
/** One corner found along two edges can be off by SAME on each. */
const MERGE = 2 * SAME;
/** Outlines this close to tangent touch, whichever side of zero the arithmetic lands on. */
const TOUCH = 1e-6;

/** A directed stretch of one shape. */
interface Edge {
  id: string;
  shape: Shape;
  dir: 1 | -1;
  from: Pt;
  to: Pt;
  /** Circles: start angle and angle travelled. */
  a0: number;
  span: number;
  length: number;
}

/**
 * The boundary of a filled area: loops that neither cross nor overlap, all
 * travelled with the filled side on the right (clockwise on screen around it).
 */
type Outline = Edge[][];

/* ------------------------------------------------------------------ */
/* Shapes -> edges                                                     */
/* ------------------------------------------------------------------ */

function lineEdge(shape: LineShape, dir: 1 | -1, from: Pt, to: Pt): Edge {
  return { id: shape.id, shape, dir, from, to, a0: 0, span: 0, length: dist(from, to) };
}

function arcEdge(shape: CircleShape, dir: 1 | -1, a0: number, span: number, from = onCircle(shape, a0), to = onCircle(shape, a0 + dir * span)): Edge {
  return { id: shape.id, shape, dir, from, to, a0, span, length: span * shape.r };
}

function fullCircle(shape: CircleShape, dir: 1 | -1): Edge {
  const east = onCircle(shape, 0);
  return arcEdge(shape, dir, 0, TAU, east, east);
}

function onCircle(c: CircleShape, a: number): Pt {
  return { x: c.cx + c.r * Math.cos(a), y: c.cy + c.r * Math.sin(a) };
}

const angleOn = (c: CircleShape, p: Pt) => Math.atan2(p.y - c.cy, p.x - c.cx);

function loopEdges(shapes: Record<string, Shape>, loop: Loop): Edge[] {
  return loop.segments
    .flatMap((segment, i) => {
      const shape = shapes[segment.shape];
      const ends = segmentEnds(loop, i);
      if (!ends) return shape.kind === "circle" ? [fullCircle(shape, segment.dir)] : [];
      const { from, to } = ends;
      if (shape.kind === "line") return [lineEdge(shape, segment.dir, from, to)];
      return [arcEdge(shape, segment.dir, angleOn(shape, from), arcSpan(shape, segment.dir, from, to), from, to)];
    })
    .filter((e) => e.length >= SAME);
}

/** The closed outline of an added shape, clockwise on screen like every outer boundary. */
export function addedLoop(added: AddedShape): { shapes: Shape[]; loop: Loop } {
  if (added.kind === "circle") {
    const shape: CircleShape = { id: added.id, kind: "circle", cx: added.cx, cy: added.cy, r: added.r };
    return { shapes: [shape], loop: { id: added.id, closed: true, segments: [{ shape: added.id, dir: 1 }], joints: [] } };
  }
  const { cx, cy, angle } = added;
  const hw = added.width / 2;
  const hh = added.height / 2;
  const radius = Math.min(added.radius, hw, hh);
  const place = (x: number, y: number): Pt => ({
    x: cx + x * Math.cos(angle) - y * Math.sin(angle),
    y: cy + x * Math.sin(angle) + y * Math.cos(angle),
  });
  const side = (name: string, normal: number, reach: number): Shape => {
    const a = normal + angle;
    return { id: `${added.id}:${name}`, kind: "line", angle: a, offset: cx * Math.cos(a) + cy * Math.sin(a) + reach };
  };
  const sides = [
    side("top", -Math.PI / 2, hh),
    side("right", 0, hw),
    side("bottom", Math.PI / 2, hh),
    side("left", Math.PI, hw),
  ];
  // Corners in travel order: top right, bottom right, bottom left, top left.
  const signs = [
    [1, -1],
    [1, 1],
    [-1, 1],
    [-1, -1],
  ];
  if (radius < SAME) {
    return {
      shapes: sides,
      loop: {
        id: added.id,
        closed: true,
        segments: sides.map((s) => ({ shape: s.id, dir: 1 })),
        joints: signs.map(([sx, sy]) => ({ kind: "corner", ...place(sx * hw, sy * hh) })),
      },
    };
  }
  const corners = signs.map(([sx, sy], i): CircleShape => {
    const c = place(sx * (hw - radius), sy * (hh - radius));
    return { id: `${added.id}:corner${i}`, kind: "circle", cx: c.x, cy: c.y, r: radius };
  });
  const segments: Segment[] = [];
  const joints: Joint[] = [];
  sides.forEach((s, i) => {
    const corner = corners[i];
    const next = sides[(i + 1) % 4];
    segments.push({ shape: s.id, dir: 1 }, { shape: corner.id, dir: 1 });
    joints.push(
      { kind: "smooth", ...contactPoint(s, 1, corner, 1)! },
      { kind: "smooth", ...contactPoint(corner, 1, next, 1)! },
    );
  });
  // A pill has no straight stretch on its short sides; such zero-length edges drop out when edges are built.
  return { shapes: [...sides, ...corners], loop: { id: added.id, closed: true, segments, joints } };
}

/* ------------------------------------------------------------------ */
/* Edge geometry                                                       */
/* ------------------------------------------------------------------ */

function pointAt(e: Edge, u: number): Pt {
  if (e.shape.kind === "circle") return onCircle(e.shape, e.a0 + e.dir * e.span * u);
  return { x: e.from.x + (e.to.x - e.from.x) * u, y: e.from.y + (e.to.y - e.from.y) * u };
}

/** Position along the edge of the point nearest to `p`, as a fraction of its length. Outside 0..1 beyond the ends. */
function paramOf(e: Edge, p: Pt): number {
  if (e.shape.kind === "line") {
    return ((p.x - e.from.x) * (e.to.x - e.from.x) + (p.y - e.from.y) * (e.to.y - e.from.y)) / (e.length * e.length);
  }
  const travelled = wrapAngle((angleOn(e.shape, p) - e.a0) * e.dir);
  // Off the arc, count from whichever end is closer.
  return (travelled > e.span && travelled - e.span > TAU - travelled ? travelled - TAU : travelled) / e.span;
}

function offEdge(e: Edge, p: Pt): number {
  if (e.shape.kind === "circle") return Math.abs(Math.hypot(p.x - e.shape.cx, p.y - e.shape.cy) - e.shape.r);
  return Math.abs((p.x - e.from.x) * (e.to.y - e.from.y) - (p.y - e.from.y) * (e.to.x - e.from.x)) / e.length;
}

const within = (e: Edge, u: number) => u * e.length > -SAME && (u - 1) * e.length < SAME;

function reverse(e: Edge): Edge {
  return { ...e, dir: e.dir === 1 ? -1 : 1, from: e.to, to: e.from, a0: e.a0 + e.dir * e.span };
}

function sameShape(a: Shape, b: Shape): boolean {
  if (a === b) return true;
  if (a.kind === "circle" && b.kind === "circle") {
    return Math.abs(a.r - b.r) < SAME && Math.hypot(a.cx - b.cx, a.cy - b.cy) < SAME;
  }
  if (a.kind === "line" && b.kind === "line") {
    const turn = Math.abs(Math.sin(a.angle - b.angle));
    const offset = Math.cos(a.angle - b.angle) > 0 ? b.offset : -b.offset;
    return turn < 1e-6 && Math.abs(a.offset - offset) < SAME;
  }
  return false;
}

/** Whether `b` carries on along the very line or circle that `a` arrives on. */
function continues(a: Edge, b: Edge): boolean {
  if (!sameShape(a.shape, b.shape)) return false;
  if (a.shape.kind === "circle") return a.dir === b.dir;
  return (a.to.x - a.from.x) * (b.to.x - b.from.x) + (a.to.y - a.from.y) * (b.to.y - b.from.y) > 0;
}

/**
 * Where two lines or circles meet: 0, 1 or 2 points, wherever the edges end.
 * Shapes that touch give one point even when rounding leaves them a hair apart.
 */
function meetingPoints(a: Edge, b: Edge): Pt[] {
  if (a.shape.kind === "circle" && b.shape.kind === "circle") {
    const [p, q] = [a.shape, b.shape];
    const dx = q.cx - p.cx;
    const dy = q.cy - p.cy;
    const d = Math.hypot(dx, dy);
    if (d < 1e-9 || d - p.r - q.r > TOUCH || Math.abs(p.r - q.r) - d > TOUCH) return [];
    // For almost equal circles that do not quite meet this can point far beyond the rim.
    const along = clamp((d * d + (p.r - q.r) * (p.r + q.r)) / (2 * d), -p.r, p.r);
    return chordEnds(p.cx + (dx * along) / d, p.cy + (dy * along) / d, -dy / d, dx / d, (p.r - along) * (p.r + along));
  }
  if (a.shape.kind === "circle") return meetingPoints(b, a);
  const ux = (a.to.x - a.from.x) / a.length;
  const uy = (a.to.y - a.from.y) / a.length;
  if (b.shape.kind === "circle") {
    const { cx, cy, r } = b.shape;
    const along = (cx - a.from.x) * ux + (cy - a.from.y) * uy;
    const off = Math.abs((cx - a.from.x) * uy - (cy - a.from.y) * ux);
    if (off - r > TOUCH) return [];
    return chordEnds(a.from.x + ux * along, a.from.y + uy * along, ux, uy, (r - off) * (r + off));
  }
  const vx = (b.to.x - b.from.x) / b.length;
  const vy = (b.to.y - b.from.y) / b.length;
  const det = ux * vy - uy * vx;
  if (Math.abs(det) < 1e-9) return [];
  const along = ((b.from.x - a.from.x) * vy - (b.from.y - a.from.y) * vx) / det;
  return [{ x: a.from.x + ux * along, y: a.from.y + uy * along }];
}

function chordEnds(x: number, y: number, ux: number, uy: number, halfSquared: number): Pt[] {
  const half = halfSquared > 0 ? Math.sqrt(halfSquared) : 0;
  if (half < SAME / 2) return [{ x, y }];
  return [
    { x: x + ux * half, y: y + uy * half },
    { x: x - ux * half, y: y - uy * half },
  ];
}

type Bounds = [left: number, top: number, right: number, bottom: number];

/** A box that surely holds the edge, with room for MERGE around it. */
function boundsOf(e: Edge): Bounds {
  if (e.shape.kind === "circle" && e.span > Math.PI) {
    const { cx, cy } = e.shape;
    const reach = e.shape.r + MERGE;
    return [cx - reach, cy - reach, cx + reach, cy + reach];
  }
  const bulge = MERGE + (e.shape.kind === "circle" ? e.shape.r * (1 - Math.cos(e.span / 2)) : 0);
  return [
    Math.min(e.from.x, e.to.x) - bulge,
    Math.min(e.from.y, e.to.y) - bulge,
    Math.max(e.from.x, e.to.x) + bulge,
    Math.max(e.from.y, e.to.y) + bulge,
  ];
}

const boundsOfAll = (edges: Edge[]): Bounds =>
  edges.map(boundsOf).reduce((a, b): Bounds => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);

const overlap = (a: Bounds, b: Bounds) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/* ------------------------------------------------------------------ */
/* Inside or outside                                                   */
/* ------------------------------------------------------------------ */

// Directions no designer's shape lines up with, so that rays rarely graze a corner.
const RAYS = [0.739, 2.253, 3.917, 5.471, 1.377, 4.683, 3.119, 6.057].map((a) => ({ x: Math.cos(a), y: Math.sin(a) }));
/** A ray passing this close to the end of an edge may slip through the joint. In tight spots it has to do with less. */
const GRAZES = [1e-2, SAME, 0];

/** How many edges a ray from `p` crosses, or null when it comes too close to an end to be sure. */
function crossingsAhead(edges: Edge[], p: Pt, ray: Pt, graze: number): number | null {
  let count = 0;
  for (const e of edges) {
    if (e.shape.kind === "line") {
      const dx = e.to.x - e.from.x;
      const dy = e.to.y - e.from.y;
      const wx = e.from.x - p.x;
      const wy = e.from.y - p.y;
      // Distances of both ends from the ray's line, one on each side for a crossing.
      const a = wx * ray.y - wy * ray.x;
      const b = a + dx * ray.y - dy * ray.x;
      if (a > graze ? b > graze : a < -graze && b < -graze) continue;
      const alongA = wx * ray.x + wy * ray.y;
      const alongB = alongA + dx * ray.x + dy * ray.y;
      if (alongA < -graze && alongB < -graze) continue;
      if (Math.abs(a) <= graze || Math.abs(b) <= graze) return null;
      if (alongA + ((alongB - alongA) * a) / (a - b) > 0) count++;
      continue;
    }
    const { cx, cy, r } = e.shape;
    const wx = p.x - cx;
    const wy = p.y - cy;
    if (e.span === TAU) {
      if (Math.hypot(wx, wy) < r) count++;
      continue;
    }
    const b = wx * ray.x + wy * ray.y;
    const off = Math.abs(wx * ray.y - wy * ray.x);
    if (off > r + graze) continue;
    const half = Math.sqrt(Math.max(0, (r - off) * (r + off)));
    for (const along of [-b - half, -b + half]) {
      if (along < -graze) continue;
      const travelled = wrapAngle((Math.atan2(wy + along * ray.y, wx + along * ray.x) - e.a0) * e.dir);
      if (Math.min(travelled, Math.abs(travelled - e.span), TAU - travelled) * r < graze) return null;
      if (along > 0 && travelled < e.span) count++;
    }
  }
  return count;
}

/** Look from `p` in the first of some directions that gives a clear answer: is the number of edges on the way odd? */
function look(edges: Edge[], p: Pt, rays: Pt[]): { ray: Pt; odd: boolean } {
  for (const graze of GRAZES) {
    for (const ray of rays) {
      const count = crossingsAhead(edges, p, ray, graze);
      if (count !== null) return { ray, odd: count % 2 === 1 };
    }
  }
  return { ray: rays[0], odd: false };
}

/** Even-odd test against exact arcs and lines. */
const isInside = (edges: Edge[], p: Pt): boolean => look(edges, p, RAYS).odd;

/* ------------------------------------------------------------------ */
/* Cutting edges up where they meet                                    */
/* ------------------------------------------------------------------ */

/** Part of an edge that nothing crosses on the way. `start` and `end` number the corners it runs between. */
interface Piece {
  edge: Edge;
  source: number;
  start: number;
  end: number;
}

interface Cut {
  u: number;
  p: Pt;
}

/** Note on both edges where they cross, touch or run onto each other. */
function findCuts(a: Edge, b: Edge, cutsA: Cut[], cutsB: Cut[]) {
  for (const p of meetingPoints(a, b)) {
    const u = paramOf(a, p);
    if (!within(a, u)) continue;
    const v = paramOf(b, p);
    if (!within(b, v)) continue;
    cutsA.push({ u, p });
    cutsB.push({ u: v, p });
  }
  // Edges on the same line never cross, but each has to be cut where the other one starts and stops.
  cutsA.push(...cutsOn(a, [{ p: b.from }, { p: b.to }]));
  cutsB.push(...cutsOn(b, [{ p: a.from }, { p: a.to }]));
}

/** Those of some places that lie on the edge, as cuts of it. */
function cutsOn(e: Edge, places: { p: Pt }[]): Cut[] {
  return places.flatMap(({ p }) => {
    if (offEdge(e, p) > SAME) return [];
    const u = paramOf(e, p);
    return within(e, u) ? [{ u, p: pointAt(e, clamp(u, 0, 1)) }] : [];
  });
}

/** Number points so that those within MERGE of each other, or listed as `tied`, share a number, directly or through others. */
function numberCorners(points: Pt[], tied: [number, number][]): number[] {
  const parent = points.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (const [i, j] of tied) parent[root(j)] = root(i);
  const order = points.map((_, i) => i).sort((i, j) => points[i].x - points[j].x);
  order.forEach((i, at) => {
    for (let k = at + 1; k < order.length && points[order[k]].x - points[i].x < MERGE; k++) {
      if (dist(points[i], points[order[k]]) < MERGE) parent[root(order[k])] = root(i);
    }
  });
  return parent.map((_, i) => root(i));
}

/**
 * Cut every edge wherever it meets another. With `split`, only edges before
 * that place in the list are held against those from it on. Edges that follow
 * each other in one of the `loops` keep sharing a corner.
 */
function cutUp(edges: Edge[], split = 0, loops: Outline = []): Piece[] {
  const cuts = edges.map((): Cut[] => []);
  const bounds = edges.map(boundsOf);
  const last = split || edges.length;
  const alike: [number, number][] = [];
  for (let i = 0; i < last; i++) {
    for (let j = Math.max(i + 1, split); j < edges.length; j++) {
      if (!overlap(bounds[i], bounds[j])) continue;
      findCuts(edges[i], edges[j], cuts[i], cuts[j]);
      if (sameShape(edges[i].shape, edges[j].shape)) alike.push([i, j]);
    }
  }
  // Edges that run along each other must be cut in the same places, also where only one was held against a third.
  const shared = alike.map(([i, j]) => [cutsOn(edges[i], cuts[j]), cutsOn(edges[j], cuts[i])]);
  alike.forEach(([i, j], k) => {
    cuts[i].push(...shared[k][0]);
    cuts[j].push(...shared[k][1]);
  });
  const points: Pt[] = [];
  const pieces: Piece[] = [];
  const ends = new Map<Edge, { first: number; last: number }>();
  edges.forEach((edge, source) => {
    let from: Cut = { u: 0, p: edge.from };
    const first = points.push(edge.from) - 1;
    let start = first;
    const add = (to: Cut) => {
      const end = points.push(to.p) - 1;
      const { shape, dir } = edge;
      const part =
        shape.kind === "line"
          ? lineEdge(shape, dir, from.p, to.p)
          : arcEdge(shape, dir, edge.a0 + dir * edge.span * from.u, edge.span * (to.u - from.u), from.p, to.p);
      pieces.push({ edge: cuts[source].length === 0 ? edge : part, source, start, end });
      from = to;
      start = end;
    };
    for (const cut of cuts[source].sort((a, b) => a.u - b.u)) {
      // Even a cut that is too close to the last one to make a piece ties its corner to the others around it.
      if ((cut.u - from.u) * edge.length > SAME && (1 - cut.u) * edge.length > SAME) add(cut);
      else points.push(cut.p);
    }
    add({ u: 1, p: edge.to });
    ends.set(edge, { first, last: start });
  });
  const tied = loops.flatMap((loop) => loop.map((e, i): [number, number] => [ends.get(e)!.last, ends.get(loop[(i + 1) % loop.length])!.first]));
  const corners = numberCorners(points, tied);
  return pieces
    .map((piece) => ({ ...piece, start: corners[piece.start], end: corners[piece.end] }))
    .filter(({ edge, start, end }) => start !== end || edge.span > Math.PI);
}

/** Pieces that run along each other between the same corners are one stretch of boundary. */
function bundle(pieces: Piece[]): Piece[][] {
  const bundles: Piece[][] = [];
  const byEnds = new Map<number, Piece[][]>();
  const size = pieces.reduce((n, p) => Math.max(n, p.start, p.end), 0) + 1;
  for (const piece of pieces) {
    const key = Math.min(piece.start, piece.end) * size + Math.max(piece.start, piece.end);
    const known = byEnds.get(key);
    const mid = known && pointAt(piece.edge, 0.5);
    const twin = known?.find(([first]) => dist(pointAt(first.edge, 0.5), mid!) < MERGE);
    if (twin) {
      twin.push(piece);
      continue;
    }
    const fresh = [piece];
    bundles.push(fresh);
    if (known) known.push(fresh);
    else byEnds.set(key, [fresh]);
  }
  return bundles;
}

/** +1 when both pieces of a bundle travel the same way, -1 when they run against each other. */
function heading(a: Piece, b: Piece): 1 | -1 {
  if (a.start !== a.end) return a.start === b.start ? 1 : -1;
  return a.edge.dir === b.edge.dir ? 1 : -1;
}

const turned = (p: Piece): Piece => ({ ...p, edge: reverse(p.edge), start: p.end, end: p.start });

/* ------------------------------------------------------------------ */
/* Joining pieces into loops                                           */
/* ------------------------------------------------------------------ */

/** Direction in which the piece leaves its start, or in which it lies as seen from its end. */
function bearing(e: Edge, end: "start" | "end"): number {
  // A little way along, so that curves which leave in the same direction can be told apart.
  const u = Math.min(1 / e.length, 0.5);
  const [corner, p] = end === "start" ? [e.from, pointAt(e, u)] : [e.to, pointAt(e, 1 - u)];
  return Math.atan2(p.y - corner.y, p.x - corner.x);
}

/**
 * Join pieces end to end. Where several meet in a corner, a line or circle that
 * passes straight through stays whole, and the others bend so that each filled
 * area keeps its own loop. null when a corner has more pieces coming than going.
 */
function link(pieces: Piece[]): Outline | null {
  const going = new Map<number, Piece[]>();
  const coming = new Map<number, Piece[]>();
  const file = (map: Map<number, Piece[]>, corner: number, piece: Piece) => {
    const there = map.get(corner);
    if (there) there.push(piece);
    else map.set(corner, [piece]);
  };
  for (const piece of pieces) {
    file(going, piece.start, piece);
    file(coming, piece.end, piece);
  }

  const next = new Map<Piece, Piece>();
  for (const [corner, arriving] of coming) {
    const leaving = going.get(corner);
    if (leaving?.length !== arriving.length) return null;
    const turning = arriving.filter((a) => {
      if (arriving.length === 1) return true;
      const through = leaving.findIndex((b) => continues(a.edge, b.edge));
      if (through >= 0) next.set(a, leaving.splice(through, 1)[0]);
      return through < 0;
    });
    for (const a of turning) {
      const back = bearing(a.edge, "end");
      const angles = leaving.length === 1 ? [0] : leaving.map((b) => wrapAngle(back - bearing(b.edge, "start")));
      next.set(a, leaving.splice(angles.indexOf(Math.min(...angles)), 1)[0]);
    }
  }
  if (next.size !== pieces.length) return null;

  const loops: Outline = [];
  const used = new Set<Piece>();
  for (const first of pieces) {
    if (used.has(first)) continue;
    const loop: Edge[] = [];
    for (let piece = first; !used.has(piece); piece = next.get(piece)!) {
      used.add(piece);
      loop.push(piece.edge);
    }
    loops.push(joinRuns(loop));
  }
  return loops;
}

/** Two stretches of one line or circle as a single edge, named after the longer. */
function join(a: Edge, b: Edge): Edge {
  const { shape, dir } = b.length > a.length + SAME ? b : a;
  return shape.kind === "line" ? lineEdge(shape, dir, a.from, b.to) : arcEdge(shape, dir, angleOn(shape, a.from), a.span + b.span, a.from, b.to);
}

function joinRuns(loop: Edge[], closed = true): Edge[] {
  const joined: Edge[] = [];
  for (const e of loop) {
    const last = joined[joined.length - 1];
    if (last && continues(last, e)) joined[joined.length - 1] = join(last, e);
    else joined.push(e);
  }
  if (closed && joined.length > 1 && continues(joined[joined.length - 1], joined[0])) joined[0] = join(joined.pop()!, joined[0]);
  const [only] = joined;
  return closed && joined.length === 1 && only.shape.kind === "circle" ? [fullCircle(only.shape, only.dir)] : joined;
}

/* ------------------------------------------------------------------ */
/* Boolean operation                                                   */
/* ------------------------------------------------------------------ */

type AreaOp = Exclude<AddedOp, "guide">;

const FILLED: Record<AreaOp, (base: boolean, tool: boolean) => boolean> = {
  add: (base, tool) => base || tool,
  cut: (base, tool) => base && !tool,
  intersect: (base, tool) => base && tool,
};

interface Combined {
  outline: Outline;
  /** False when the tool leaves every edge of the base as it was. */
  changed: boolean;
}

/** null when the pieces do not close, which only numerical bad luck can cause. */
function combineOutlines(base: Outline, tool: Outline, op: AreaOp): Combined | null {
  const toolEdges = tool.flat();
  if (toolEdges.length === 0) return op === "intersect" ? { outline: [], changed: base.length > 0 } : { outline: base, changed: false };
  const reach = boundsOfAll(toolEdges);
  const isNear = base.map((loop) => overlap(boundsOfAll(loop), reach));
  const nearLoops = base.filter((_, i) => isNear[i]);
  const near = nearLoops.flat();
  const far = op === "intersect" ? [] : base.filter((_, i) => !isNear[i]);
  if (near.length === 0) {
    if (op === "add") return { outline: [...base, ...tool], changed: true };
    return { outline: far, changed: far.length !== base.length };
  }

  const pieces = cutUp([...near, ...toolEdges], near.length, [...nearLoops, ...tool]);
  const ofBase = (p: Piece) => p.source < near.length;
  const ofTool = (p: Piece) => !ofBase(p);
  const kept: Piece[] = [];
  let changed = op === "intersect" && isNear.includes(false);
  for (const twins of bundle(pieces)) {
    const [first] = twins;
    /** Whether an area lies on the right and on the left of `first`. */
    const sides = (member: (p: Piece) => boolean, edges: Edge[]): [boolean, boolean] => {
      const own = twins.filter(member);
      const net = own.reduce((sum, p) => sum + heading(p, first), 0);
      if (net !== 0) return [net > 0, net < 0];
      const others = own.length === 0 ? edges : pieces.filter((p) => member(p) && !own.includes(p)).map((p) => p.edge);
      const inside = isInside(others, pointAt(first.edge, 0.5));
      return [inside, inside];
    };
    const [baseRight, baseLeft] = sides(ofBase, near);
    const [toolRight, toolLeft] = sides(ofTool, toolEdges);
    const right = FILLED[op](baseRight, toolRight);
    const left = FILLED[op](baseLeft, toolLeft);
    if (right !== left) kept.push(right ? first : turned(first));
    if (ofBase(first) ? !right || left : right !== left) changed = true;
  }
  if (!changed) return { outline: base, changed };
  const loops = link(kept);
  return loops && { outline: [...far, ...loops], changed };
}

/** Whether the even-odd rule paints the right-hand side of `e`, given all other edges of the drawing. */
function paintsRight(e: Edge, others: Edge[]): boolean {
  const mid = pointAt(e, 0.5);
  const t = tangentAt(e.shape, e.dir, mid);
  const toRight = (ray: Pt) => ray.y * t.x - ray.x * t.y;
  // Rays that leave a circle outwards do not meet it again.
  const { ray, odd } = look(others, mid, RAYS.filter((r) => (e.shape.kind === "circle" ? toRight(r) * e.dir < -0.2 : Math.abs(toRight(r)) > 0.2)));
  return toRight(ray) > 0 === odd;
}

/** What a fill layer paints. Its loops may run either way round, overlap or cross. */
function fillOutline(shapes: Record<string, Shape>, layer: ModelLayer): Outline {
  const loops = layer.loops.map((loop) => loopEdges(shapes, loop));
  // Under the even-odd rule two edges on top of each other cancel out.
  const pieces = bundle(cutUp(loops.flat())).flatMap((twins) => (twins.length % 2 === 1 ? [twins[0]] : []));
  const uses = new Map<number, number>();
  for (const { start, end } of pieces) for (const corner of [start, end]) uses.set(corner, (uses.get(corner) ?? 0) + 1);
  let right = true;
  const oriented = pieces.map((piece, i) => {
    // The painted side only changes where outlines meet.
    if (i === 0 || pieces[i - 1].end !== piece.start || uses.get(piece.start) !== 2) {
      right = paintsRight(piece.edge, pieces.filter((p) => p !== piece).map((p) => p.edge));
    }
    return right ? piece : turned(piece);
  });
  // Should the pieces not close, the loops themselves are the next best thing, each turned the right way round.
  return (
    link(oriented) ??
    loops.flatMap((loop, i) => {
      if (loop.length === 0) return [];
      const longest = loop.reduce((a, b) => (b.length > a.length ? b : a));
      const others = loops.flatMap((other, k) => (k === i ? other.filter((e) => e !== longest) : other));
      return [paintsRight(longest, others) ? loop : loop.map(reverse).reverse()];
    })
  );
}

/* ------------------------------------------------------------------ */
/* Strokes                                                             */
/* ------------------------------------------------------------------ */

/** How far `p` is from the edge, and the end it is nearest to when it lies beyond one. */
function reachOf(e: Edge, p: Pt): { distance: number; end: Pt | null } {
  const u = paramOf(e, p);
  if (u >= 0 && u <= 1) return { distance: offEdge(e, p), end: null };
  const end = dist(p, e.from) < dist(p, e.to) ? e.from : e.to;
  return { distance: dist(p, end), end };
}

/** An edge that may bound a stroke, with the stretch of centre line or the centre of the round end it was made from. */
interface Rim {
  edge: Edge;
  from: Edge | Pt;
}

/** The edges parallel to a stretch of centre line, each travelled with the stroke on its right. */
function parallels(e: Edge, half: number, layer: string): Edge[] {
  const [outer, inner] = ["outer", "inner"].map((side) => `${e.id}:${layer}:${side}`);
  const { shape } = e;
  if (shape.kind === "line") {
    const nx = Math.cos(shape.angle);
    const ny = Math.sin(shape.angle);
    const [first, last] = e.dir === 1 ? [e.from, e.to] : [e.to, e.from];
    const beside = (p: Pt, by: number): Pt => ({ x: p.x + nx * by, y: p.y + ny * by });
    return [
      lineEdge({ ...shape, id: outer, offset: shape.offset + half }, 1, beside(first, half), beside(last, half)),
      lineEdge({ ...shape, id: inner, offset: shape.offset - half }, -1, beside(last, -half), beside(first, -half)),
    ];
  }
  const grown = { ...shape, id: outer, r: shape.r + half };
  const shrunk = { ...shape, id: inner, r: shape.r - half };
  // A pen wider than the curve covers the middle of it, so there is no inner edge.
  const hollow = shrunk.r > SAME;
  if (e.span === TAU) return hollow ? [fullCircle(grown, 1), fullCircle(shrunk, -1)] : [fullCircle(grown, 1)];
  const first = e.dir === 1 ? e.a0 : e.a0 - e.span;
  return [arcEdge(grown, 1, first, e.span), ...(hollow ? [arcEdge(shrunk, -1, first + e.span, e.span)] : [])];
}

/** The area a round pen covers along some paths: everything within `half` of them. null when its outline does not close. */
function penOutline(paths: { id: string; closed: boolean; edges: Edge[] }[], half: number, layer: string): Outline | null {
  const rims: Rim[] = [];
  const centre = paths.flatMap((path) => path.edges);
  for (const { id, closed, edges } of paths) {
    for (const e of edges) for (const edge of parallels(e, half, layer)) rims.push({ edge, from: e });
    if (edges.length === 1 && edges[0].span === TAU) continue;
    const round = (i: number, p: Pt) =>
      rims.push({ edge: fullCircle({ id: `${id}:${layer}:round${i}`, kind: "circle", cx: p.x, cy: p.y, r: half }, 1), from: p });
    edges.forEach((e, i) => {
      const before = i > 0 ? edges[i - 1] : closed ? edges[edges.length - 1] : null;
      if (!before || !flowsOn(before, e, half)) round(i, e.from);
    });
    if (!closed) round(edges.length, edges[edges.length - 1].to);
  }

  const pieces = cutUp(rims.map((rim) => rim.edge));
  const kept = bundle(pieces).flatMap((twins) => {
    const [first] = twins;
    // Two strokes that touch along an edge have ink on both sides of it.
    if (twins.some((p) => heading(p, first) < 0)) return [];
    const mid = pointAt(first.edge, 0.5);
    const makers = twins.map((p) => rims[p.source].from);
    const covered = centre.some((e) => {
      if (makers.includes(e)) return false;
      const { distance, end } = reachOf(e, mid);
      if (distance >= half - 1e-9) return false;
      return !(end && makers.some((maker) => "x" in maker && dist(maker, end) < SAME));
    });
    return covered ? [] : [first];
  });
  return link(kept);
}

/** Whether a stroke passes from one edge to the next without leaving a notch for a round join to fill. */
function flowsOn(a: Edge, b: Edge, half: number): boolean {
  if ([a, b].some(({ shape }) => shape.kind === "circle" && shape.r - half <= SAME)) return false;
  const ta = tangentAt(a.shape, a.dir, a.to);
  const tb = tangentAt(b.shape, b.dir, b.from);
  return Math.hypot(ta.x - tb.x, ta.y - tb.y) * half < SAME;
}

function strokeOutline(shapes: Record<string, Shape>, loops: Loop[], width: number, layer: string): Outline | null {
  if (width < SAME) return null;
  const paths = loops.map((loop) => ({ id: loop.id, closed: loop.closed, edges: loopEdges(shapes, loop) })).filter((path) => path.edges.length > 0);
  return settle((nudge) => penOutline(paths, width / 2 + nudge, layer));
}

/** Trim the centre line of a stroke: only the part on one side of the shape is kept. */
function trimStroke(shapes: Record<string, Shape>, loop: Loop, region: Edge[], op: "cut" | "intersect"): Loop[] {
  const own = loopEdges(shapes, loop);
  if (own.length === 0) return [loop];
  const all = cutUp([...own, ...region], own.length);
  const pieces = all.filter((p) => p.source < own.length);
  const onRim = new Set(bundle(all).flatMap((twins) => (twins.some((p) => p.source >= own.length) ? twins : [])));
  const runs: Edge[][] = [];
  let open: Edge[] | null = null;
  for (const piece of pieces) {
    if (onRim.has(piece) || isInside(region, pointAt(piece.edge, 0.5)) !== (op === "intersect")) {
      open = null;
      continue;
    }
    if (open) open.push(piece.edge);
    else runs.push((open = [piece.edge]));
  }
  if (runs.length === 1 && runs[0].length === pieces.length) return [loop];
  if (loop.closed && runs.length > 1 && open && runs[0][0] === pieces[0].edge) {
    // The first and last runs are one stretch interrupted only by the loop's arbitrary start.
    runs[0] = [...runs.pop()!, ...runs[0]];
  }
  return runs.map((run, i): Loop => {
    const edges = joinRuns(run, false);
    return {
      id: `${loop.id}/${i}`,
      closed: false,
      segments: edges.map((e) => ({ shape: e.id, dir: e.dir })),
      joints: edges.slice(0, -1).map((e, k) => jointBetween(e, edges[k + 1])),
      start: edges[0].from,
      end: edges[edges.length - 1].to,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Edges -> loops                                                      */
/* ------------------------------------------------------------------ */

function jointBetween(a: Edge, b: Edge): Joint {
  const miss = (p: Pt) => Math.max(distanceToShape(a.shape, p), distanceToShape(b.shape, p));
  const p = miss(b.from) < miss(a.to) ? b.from : a.to;
  const ta = tangentAt(a.shape, a.dir, p);
  const tb = tangentAt(b.shape, b.dir, p);
  const smooth =
    ta.x * tb.x + ta.y * tb.y > 0 &&
    Math.abs(ta.x * tb.y - ta.y * tb.x) < 2e-3 &&
    Math.abs(smoothGap(a.shape, a.dir, b.shape, b.dir)) < SAME;
  return { kind: smooth ? "smooth" : "corner", x: p.x, y: p.y };
}

function toLoop(id: string, edges: Edge[]): Loop {
  return {
    id,
    closed: true,
    segments: edges.map((e) => ({ shape: e.id, dir: e.dir })),
    joints: edges.length === 1 ? [] : edges.map((e, i) => jointBetween(e, edges[(i + 1) % edges.length])),
  };
}

/* ------------------------------------------------------------------ */
/* The finished logo                                                   */
/* ------------------------------------------------------------------ */

/** Try as is, then with a shift far below what anyone can see, for the rare case that floating point cannot decide. */
function settle<T>(attempt: (nudge: number) => T | null): T | null {
  for (const nudge of [0, 0.0031, -0.0047, 0.0079]) {
    const result = attempt(nudge);
    if (result) return result;
  }
  return null;
}

/** A layer while shapes are being applied to it. */
interface Work {
  layer: ModelLayer;
  /** Pen width, 0 for a fill layer. It outlives the stroke: what is added later is still drawn with the pen. */
  pen: number;
  /** What the layer paints. Costly for strokes, so only worked out when something needs it. */
  area: () => Outline | null;
  /** `area` has replaced the loops of `layer`. */
  redrawn: boolean;
}

const areas = new WeakMap<ModelLayer, { shapes: Record<string, Shape>; outline: Outline | null }>();

/** What an untouched layer paints. Remembered, since the layer stays the same while shapes are dragged over it. */
function areaOf(shapes: Record<string, Shape>, layer: ModelLayer): Outline | null {
  const known = areas.get(layer);
  if (known?.shapes === shapes) return known.outline;
  const outline = layer.mode === "fill" ? fillOutline(shapes, layer) : strokeOutline(shapes, layer.loops, layer.strokeWidth, layer.id);
  areas.set(layer, { shapes, outline });
  return outline;
}

/** What is added, cut out or kept: one shape, or all that a group comes to. */
interface Tool {
  /** What it consists of while it is still drawn with the pen. */
  lines?: Loop[];
  area: () => Outline | null;
}

/** `added` by itself: a filled area, or its outline drawn with the pen of a stroke layer. */
function toolOf(added: AddedShape, pen: number, layer: string): Tool {
  const { shapes, loop } = addedLoop(added);
  const byId = Object.fromEntries(shapes.map((s) => [s.id, s]));
  if (pen === 0) return { area: () => [joinRuns(loopEdges(byId, loop))] };
  return { lines: [loop], area: () => strokeOutline(byId, [loop], pen, layer) };
}

/** The same outline moved by at most 1.23 times `nudge`. */
function nudged(outline: Outline, nudge: number): Outline {
  if (nudge === 0) return outline;
  const [dx, dy] = [nudge, nudge * -0.7];
  const move = (p: Pt): Pt => ({ x: p.x + dx, y: p.y + dy });
  const moved = (s: Shape): Shape =>
    s.kind === "circle" ? { ...s, cx: s.cx + dx, cy: s.cy + dy } : { ...s, offset: s.offset + dx * Math.cos(s.angle) + dy * Math.sin(s.angle) };
  return outline.map((loop) => loop.map((e) => ({ ...e, shape: moved(e.shape), from: move(e.from), to: move(e.to) })));
}

const isStroke = ({ layer, redrawn }: Work) => layer.mode === "stroke" && !redrawn;

function apply(work: Work, tool: Tool, op: AreaOp, shapes: Record<string, Shape>, strokes: StrokeCuts): Work {
  const { layer, pen, area } = work;
  const merge = () => {
    const base = area();
    const by = base && tool.area();
    return by && settle((nudge) => combineOutlines(base, nudged(by, nudge), op));
  };

  if (isStroke(work) && op === "add" && tool.lines) {
    return { ...work, layer: { ...layer, loops: [...layer.loops, ...tool.lines] }, area: () => merge()?.outline ?? null };
  }
  const result = isStroke(work) && strokes === "centre" ? null : merge();
  if (result) return result.changed ? { ...work, area: () => result.outline, redrawn: true } : work;
  if (!isStroke(work) || op === "add") return work;
  const region = (tool.area() ?? []).flat();
  const loops = layer.loops.flatMap((loop) => trimStroke(shapes, loop, region, op));
  return { ...work, layer: { ...layer, loops }, area: () => strokeOutline(shapes, loops, pen, layer.id) };
}

/**
 * How cutting and intersecting treat a stroke layer.
 * - outline: exactly what the shape covers goes. The layer becomes a filled area.
 * - centre:  the centre line is trimmed and stays a stroke, for drawing its construction.
 * Stroke layers that nothing cuts into stay strokes either way.
 */
export type StrokeCuts = "outline" | "centre";

export interface CombineOptions {
  strokes: StrokeCuts;
  /** What each group as a whole does to the logo. A group that is missing here is "add". */
  groups?: Readonly<Record<string, AddedOp>>;
}

/** Shapes that follow each other with the same group. A shape without one stands by itself. */
function runsOf(added: readonly AddedShape[]): AddedShape[][] {
  const runs: AddedShape[][] = [];
  for (const item of added) {
    const last = runs[runs.length - 1];
    if (item.group !== undefined && last?.[0].group === item.group) last.push(item);
    else runs.push([item]);
  }
  return runs;
}

/**
 * The finished logo: `model` with every added shape applied in order.
 * Adding goes into the topmost layer, or into the lines when there are any: the dots of a line
 * drawing lie above them. Cutting and intersecting go through all layers.
 *
 * A group works on an area of its own, which starts empty, and that area is then
 * added to the logo, cut out of it or intersected with it. The cuts of a group
 * that is added also go through what was there before, so that grouping shapes
 * changes nothing by itself; only an intersect stays inside.
 *
 * On a logo drawn with a pen, a single shape that is added is a line along its
 * outline. So is a group with an intersect: a line along the edge of its area.
 */
export function combineShapes(
  model: LogoModel,
  added: readonly AddedShape[],
  { strokes, groups = {} }: CombineOptions = { strokes: "outline" },
): LogoModel {
  const steps = runsOf(added)
    .map((run) => {
      const { group } = run[0];
      return { group, op: group === undefined ? "add" : (groups[group] ?? "add"), items: run.filter((a) => a.op !== "guide") };
    })
    .filter(({ op, items }) => op !== "guide" && items.length > 0);
  if (steps.length === 0) return model;

  const shapes: Record<string, Shape> = { ...model.shapes };
  const start = (layer: ModelLayer): Work => ({
    layer,
    pen: layer.mode === "stroke" ? layer.strokeWidth : 0,
    area: () => areaOf(model.shapes, layer),
    redrawn: false,
  });
  const hostIn = (works: Work[]): Work | undefined => works.findLast(({ pen }) => pen > 0) ?? works.at(-1);
  const through = (works: Work[], tool: (work: Work) => Tool, op: AreaOp): Work[] => {
    if (op !== "add") return works.map((work) => apply(work, tool(work), op, shapes, strokes));
    const host = hostIn(works) ?? start({ id: "layer-0", color: NEW_LAYER_COLOR, mode: "fill", strokeWidth: 0, loops: [] });
    const done = apply(host, tool(host), op, shapes, strokes);
    return works.length === 0 ? [done] : works.map((work) => (work === host ? done : work));
  };
  const put = (works: Work[], item: AddedShape): Work[] => {
    const op = item.op as AreaOp;
    for (const s of addedLoop(item).shapes) shapes[s.id] = s;
    return through(works, ({ pen, layer }) => toolOf(item, op === "add" ? pen : 0, layer.id), op);
  };

  /** The edge of an area as something to draw with a pen, like the outline of a single shape. */
  const penned = (id: string, outline: Outline, pen: number, layer: string): Tool => {
    for (const e of outline.flat()) shapes[e.id] = e.shape;
    const lines = outline.map((edges, i) => toLoop(i === 0 ? id : `${id}#${i}`, edges));
    return { lines, area: () => strokeOutline(shapes, lines, pen, layer) };
  };

  let works = model.layers.map(start);
  for (const { group, op, items } of steps) {
    if (op !== "add") {
      // Starting without a layer there is no pen, so on a line logo too the group is an area.
      const [own] = items.reduce(put, []);
      works = through(works, () => ({ area: () => (own ? own.area() : []) }), op as AreaOp);
      continue;
    }
    const last = group === undefined ? -1 : items.findLastIndex((item) => item.op === "intersect");
    const pen = hostIn(works)?.pen ?? 0;
    // Only what comes before the last intersect has to be kept apart from the logo. A pen draws around all of it together.
    const apart = pen > 0 && last >= 0 ? items : items.slice(0, last + 1);
    if (apart.length > 0) {
      const [own] = apart.reduce(put, []);
      works = apart.filter((item) => item.op === "cut").reduce(put, works);
      if (own) works = through(works, ({ layer }) => (pen > 0 ? penned(items[0].id, own.area() ?? [], pen, layer.id) : { area: own.area }), "add");
    }
    works = items.slice(apart.length).reduce(put, works);
  }

  const used = new Map<string, Shape>();
  const layers = works.map(({ layer, area, redrawn }): ModelLayer => {
    if (!redrawn) {
      for (const loop of layer.loops) for (const { shape } of loop.segments) used.set(shape, shapes[shape]);
      return layer;
    }
    const outline = area() ?? [];
    for (const e of outline.flat()) used.set(e.id, e.shape);
    return { ...layer, mode: "fill", strokeWidth: 0, loops: outline.map((edges, i) => toLoop(`${layer.id}/${i}`, edges)) };
  });
  // Shapes keep the order they came in, so that lists of them do not jump about during a drag.
  const order = [...Object.keys(shapes).filter((id) => used.has(id)), ...used.keys()];
  return {
    ...model,
    layers,
    shapes: Object.fromEntries(order.map((id) => [id, used.get(id)!])),
    pairs: model.pairs.filter(([a, b]) => used.has(a) && used.has(b)),
  };
}
