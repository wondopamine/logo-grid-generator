/**
 * Designing with shapes: add a circle or rectangle to the logo, cut it out, or
 * keep only what lies inside it.
 *
 * Added shapes stay parametric. The outline is re-derived from the exact arcs
 * and lines every time something moves, so a circle can slide across the logo,
 * leave it and come back without anything breaking.
 */
import { arcSpan, contactPoint, dist, intersect, segmentEnds, smoothGap, tangentAt, TAU, wrapAngle } from "./geometry";
import type { CircleShape, Joint, LogoModel, Loop, ModelLayer, Pt, Segment, Shape } from "./types";

export type AddedOp = "guide" | "add" | "cut" | "intersect";

interface AddedBase {
  id: string;
  /** guide: drawn for reference only. */
  op: AddedOp;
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
}

/* ------------------------------------------------------------------ */
/* Shapes -> edges                                                     */
/* ------------------------------------------------------------------ */

function fullCircle(shape: CircleShape, dir: 1 | -1): Edge {
  const east = { x: shape.cx + shape.r, y: shape.cy };
  return { id: shape.id, shape, dir, from: east, to: east, a0: 0, span: TAU };
}

function edgeBetween(shape: Shape, dir: 1 | -1, from: Pt, to: Pt): Edge {
  if (shape.kind === "line") return { id: shape.id, shape, dir, from, to, a0: 0, span: 0 };
  return {
    id: shape.id,
    shape,
    dir,
    from,
    to,
    a0: Math.atan2(from.y - shape.cy, from.x - shape.cx),
    span: arcSpan(shape, dir, from, to),
  };
}

function loopEdges(shapes: Record<string, Shape>, loop: Loop): Edge[] {
  return loop.segments.flatMap((segment, i) => {
    const shape = shapes[segment.shape];
    const ends = segmentEnds(loop, i);
    if (!ends) return shape.kind === "circle" ? [fullCircle(shape, segment.dir)] : [];
    return [edgeBetween(shape, segment.dir, ends.from, ends.to)];
  });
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

const edgeLength = (e: Edge) => (e.shape.kind === "circle" ? e.span * e.shape.r : dist(e.from, e.to));

function pointAt(e: Edge, u: number): Pt {
  if (e.shape.kind === "line") {
    return { x: e.from.x + (e.to.x - e.from.x) * u, y: e.from.y + (e.to.y - e.from.y) * u };
  }
  const a = e.a0 + e.dir * e.span * u;
  return { x: e.shape.cx + e.shape.r * Math.cos(a), y: e.shape.cy + e.shape.r * Math.sin(a) };
}

/** Position of `p` along the edge as a 0..1 fraction, or null when it is not on it. */
function paramOf(e: Edge, p: Pt): number | null {
  const length = edgeLength(e);
  if (length < SAME) return null;
  if (e.shape.kind === "line") {
    const u = ((p.x - e.from.x) * (e.to.x - e.from.x) + (p.y - e.from.y) * (e.to.y - e.from.y)) / (length * length);
    return u * length > -SAME && (u - 1) * length < SAME ? Math.min(1, Math.max(0, u)) : null;
  }
  const travelled = wrapAngle((Math.atan2(p.y - e.shape.cy, p.x - e.shape.cx) - e.a0) * e.dir);
  if (travelled * e.shape.r < length + SAME) return Math.min(1, travelled / e.span);
  return (TAU - travelled) * e.shape.r < SAME ? 0 : null;
}

function reverse(e: Edge): Edge {
  return { ...e, dir: e.dir === 1 ? -1 : 1, from: e.to, to: e.from, a0: e.a0 + e.dir * e.span };
}

function sameShape(a: Shape, b: Shape): boolean {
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

// A direction no designer's shape lines up with, so the ray never grazes a corner.
const RAY = { x: Math.cos(0.739085), y: Math.sin(0.739085) };

/** Even-odd test against exact arcs and lines. */
function isInside(edges: Edge[], p: Pt): boolean {
  let crossings = 0;
  for (const e of edges) {
    if (e.shape.kind === "line") {
      const dx = e.to.x - e.from.x;
      const dy = e.to.y - e.from.y;
      const det = RAY.x * dy - RAY.y * dx;
      if (Math.abs(det) < 1e-12) continue;
      const wx = e.from.x - p.x;
      const wy = e.from.y - p.y;
      const along = (wx * dy - wy * dx) / det;
      const u = (wx * RAY.y - wy * RAY.x) / det;
      if (along > 0 && u >= 0 && u < 1) crossings++;
      continue;
    }
    const { cx, cy, r } = e.shape;
    const wx = p.x - cx;
    const wy = p.y - cy;
    const b = wx * RAY.x + wy * RAY.y;
    const disc = b * b - (wx * wx + wy * wy - r * r);
    if (disc <= 0) continue;
    for (const along of [-b - Math.sqrt(disc), -b + Math.sqrt(disc)]) {
      if (along <= 0) continue;
      const a = Math.atan2(wy + along * RAY.y, wx + along * RAY.x);
      if (wrapAngle((a - e.a0) * e.dir) < e.span) crossings++;
    }
  }
  return crossings % 2 === 1;
}

/* ------------------------------------------------------------------ */
/* Boolean operation                                                   */
/* ------------------------------------------------------------------ */

/** Cut every edge of `edges` wherever it meets `others`. */
function splitEdges(edges: Edge[], others: Edge[]): Edge[] {
  return edges.flatMap((e) => {
    const length = edgeLength(e);
    if (length < SAME) return [];
    const cuts: { u: number; p: Pt }[] = [];
    for (const o of others) {
      const points = sameShape(e.shape, o.shape) ? [o.from, o.to] : intersect(e.shape, o.shape);
      for (const p of points) {
        if (paramOf(o, p) === null) continue;
        const u = paramOf(e, p);
        if (u !== null) cuts.push({ u, p });
      }
    }
    cuts.sort((a, b) => a.u - b.u);
    const stops = [{ u: 0, p: e.from }, ...cuts, { u: 1, p: e.to }].filter(
      (stop, i, all) => i === 0 || i === all.length - 1 || ((stop.u - all[i - 1].u) * length > SAME && (1 - stop.u) * length > SAME),
    );
    return stops.slice(1).map((stop, i): Edge => {
      const start = stops[i];
      return {
        ...e,
        from: start.p,
        to: stop.p,
        a0: e.a0 + e.dir * e.span * start.u,
        span: e.span * (stop.u - start.u),
      };
    });
  });
}

type Side = "inside" | "outside" | "shared" | "opposed";

function classify(e: Edge, others: Edge[]): Side {
  const mid = pointAt(e, 0.5);
  for (const o of others) {
    if (!sameShape(e.shape, o.shape) || paramOf(o, mid) === null) continue;
    const a = tangentAt(e.shape, e.dir, mid);
    const b = tangentAt(o.shape, o.dir, mid);
    return a.x * b.x + a.y * b.y > 0 ? "shared" : "opposed";
  }
  return isInside(others, mid) ? "inside" : "outside";
}

/** Join loose edges end to end. null when they do not close, which only numerical bad luck can cause. */
function chain(edges: Edge[]): Edge[][] | null {
  const vertices: Pt[] = [];
  const vertexOf = (p: Pt) => {
    const found = vertices.findIndex((v) => Math.abs(v.x - p.x) < SAME * 4 && Math.abs(v.y - p.y) < SAME * 4);
    return found >= 0 ? found : vertices.push(p) - 1;
  };
  const items = edges.map((edge) => ({ edge, start: vertexOf(edge.from), end: vertexOf(edge.to), used: false }));
  const outgoing = new Map<number, typeof items>();
  for (const item of items) outgoing.set(item.start, [...(outgoing.get(item.start) ?? []), item]);

  const loops: Edge[][] = [];
  for (const first of items) {
    if (first.used) continue;
    const loop: Edge[] = [];
    let item = first;
    for (;;) {
      item.used = true;
      loop.push(item.edge);
      if (item.end === first.start) break;
      const choices: typeof items = (outgoing.get(item.end) ?? []).filter((c) => !c.used);
      if (choices.length === 0) return null;
      item = choices.find((c) => c.edge.id === item.edge.id && c.edge.dir === item.edge.dir) ?? choices[0];
    }
    loops.push(loop);
  }
  return loops;
}

function jointBetween(a: Edge, b: Edge): Joint {
  const p = a.to;
  const ta = tangentAt(a.shape, a.dir, p);
  const tb = tangentAt(b.shape, b.dir, p);
  const smooth =
    ta.x * tb.x + ta.y * tb.y > 0 &&
    Math.abs(ta.x * tb.y - ta.y * tb.x) < 2e-3 &&
    Math.abs(smoothGap(a.shape, a.dir, b.shape, b.dir)) < SAME;
  return { kind: smooth ? "smooth" : "corner", x: p.x, y: p.y };
}

function toLoop(id: string, edges: Edge[]): Loop | null {
  const merged: Edge[] = [];
  const canMerge = (a: Edge, b: Edge) => a.id === b.id && a.dir === b.dir;
  const join = (a: Edge, b: Edge): Edge => ({ ...a, to: b.to, span: a.span + b.span });
  for (const e of edges) {
    const last = merged[merged.length - 1];
    if (last && canMerge(last, e)) merged[merged.length - 1] = join(last, e);
    else merged.push(e);
  }
  if (merged.length > 1 && canMerge(merged[merged.length - 1], merged[0])) {
    merged[0] = join(merged.pop()!, merged[0]);
  }
  if (merged.length === 1) {
    const [only] = merged;
    if (only.shape.kind !== "circle") return null;
    return { id, closed: true, segments: [{ shape: only.id, dir: only.dir }], joints: [] };
  }
  return {
    id,
    closed: true,
    segments: merged.map((e) => ({ shape: e.id, dir: e.dir })),
    joints: merged.map((e, i) => jointBetween(e, merged[(i + 1) % merged.length])),
  };
}

/** Make sure the filled side is on the same side of travel for every loop. */
function orient(loops: Edge[][]): Edge[] {
  const all = loops.flat();
  return loops.flatMap((loop) => {
    const longest = loop.reduce((a, b) => (edgeLength(b) > edgeLength(a) ? b : a), loop[0]);
    if (!longest) return [];
    const mid = pointAt(longest, 0.5);
    const t = tangentAt(longest.shape, longest.dir, mid);
    const filled = isInside(all, { x: mid.x - t.y * 0.02, y: mid.y + t.x * 0.02 });
    return filled ? loop : loop.map(reverse).reverse();
  });
}

function combineEdges(a: Edge[], b: Edge[], op: Exclude<AddedOp, "guide">): Edge[][] | null {
  const keep: Edge[] = [];
  for (const e of splitEdges(a, b)) {
    const side = classify(e, b);
    if (op === "add" ? side === "outside" || side === "shared" : op === "cut" ? side === "outside" || side === "opposed" : side === "inside" || side === "shared") {
      keep.push(e);
    }
  }
  for (const e of splitEdges(b, a)) {
    const side = classify(e, a);
    if (op === "add") {
      if (side === "outside") keep.push(e);
    } else if (side === "inside") {
      keep.push(op === "cut" ? reverse(e) : e);
    }
  }
  return chain(keep);
}

/** Trim even-width strokes: they are not areas, so only the part on one side of the shape is kept. */
function trimStroke(shapes: Record<string, Shape>, loop: Loop, region: Edge[], op: "cut" | "intersect"): Loop[] {
  const wanted = op === "cut" ? "outside" : "inside";
  const pieces = splitEdges(loopEdges(shapes, loop), region);
  const runs: Edge[][] = [];
  let open: Edge[] | null = null;
  for (const e of pieces) {
    if (classify(e, region) !== wanted) {
      open = null;
      continue;
    }
    if (open) open.push(e);
    else runs.push((open = [e]));
  }
  if (runs.length === 1 && runs[0].length === pieces.length) return [loop];
  if (loop.closed && runs.length > 1 && open && runs[0][0] === pieces[0]) {
    // The first and last runs are one stretch interrupted only by the loop's arbitrary start.
    runs[0] = [...runs.pop()!, ...runs[0]];
  }
  return runs.map((run, i): Loop => {
    const merged = run.reduce<Edge[]>((acc, e) => {
      const last = acc[acc.length - 1];
      if (last && last.id === e.id && last.dir === e.dir) acc[acc.length - 1] = { ...last, to: e.to, span: last.span + e.span };
      else acc.push(e);
      return acc;
    }, []);
    return {
      id: `${loop.id}/${i}`,
      closed: false,
      segments: merged.map((e) => ({ shape: e.id, dir: e.dir })),
      joints: merged.slice(0, -1).map((e, k) => jointBetween(e, merged[k + 1])),
      start: merged[0].from,
      end: merged[merged.length - 1].to,
    };
  });
}

function applyToLayer(shapes: Record<string, Shape>, layer: ModelLayer, added: AddedShape): ModelLayer {
  if (added.op === "guide") return layer;
  const tool = addedLoop(added);
  const toolShapes = Object.fromEntries(tool.shapes.map((s) => [s.id, s]));

  if (layer.mode === "stroke") {
    if (added.op === "add") return { ...layer, loops: [...layer.loops, tool.loop] };
    const region = loopEdges(toolShapes, tool.loop);
    const op = added.op;
    return { ...layer, loops: layer.loops.flatMap((loop) => trimStroke(shapes, loop, region, op)) };
  }

  const base = orient(layer.loops.map((loop) => loopEdges(shapes, loop)));
  // Two outlines can meet in a way floating point cannot decide. A shift far
  // below what anyone can see settles it.
  for (const nudge of [0, 0.0031, -0.0047, 0.0083]) {
    const moved = nudge === 0 ? tool : addedLoop({ ...added, cx: added.cx + nudge, cy: added.cy - nudge * 0.7 });
    const region = loopEdges(Object.fromEntries(moved.shapes.map((s) => [s.id, s])), moved.loop);
    const result = combineEdges(base, region, added.op);
    if (!result) continue;
    const loops = result.map((edges, i) => toLoop(`${layer.id}/${i}`, edges)).filter((loop): loop is Loop => loop !== null);
    return { ...layer, loops };
  }
  return layer;
}

/**
 * The finished logo: `model` with every added shape applied in order.
 * Adding goes into the topmost layer; cutting and intersecting go through all of them.
 */
export function combineShapes(model: LogoModel, added: readonly AddedShape[]): LogoModel {
  const active = added.filter((a) => a.op !== "guide");
  if (active.length === 0) return model;

  const shapes: Record<string, Shape> = { ...model.shapes };
  let layers = model.layers;
  for (const item of active) {
    if (layers.length === 0) {
      if (item.op !== "add") continue;
      layers = [{ id: "layer-0", color: NEW_LAYER_COLOR, mode: "fill", strokeWidth: 0, loops: [] }];
    }
    const top = layers.length - 1;
    layers = layers.map((layer, i) => (item.op === "add" && i !== top ? layer : applyToLayer(shapes, layer, item)));
    for (const s of addedLoop(item).shapes) shapes[s.id] = s;
  }

  const used = new Set(layers.flatMap((l) => l.loops.flatMap((loop) => loop.segments.map((s) => s.shape))));
  return {
    ...model,
    layers,
    shapes: Object.fromEntries(Object.entries(shapes).filter(([id]) => used.has(id))),
    pairs: model.pairs.filter(([a, b]) => used.has(a) && used.has(b)),
  };
}
