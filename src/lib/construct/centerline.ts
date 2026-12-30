/** Ink -> the path the pen took. */
import { pathLength, resamplePath, smoothPath } from "./contour";
import { dist } from "./geometry";
import { nearestSite, sampleField, type Field } from "./raster";
import { bridge, joinPassing, joinStrokes, trim, type GraphEdge, type LineGraph, type Stroke } from "./stroke-graph";
import type { Pt } from "./types";

/** In pen widths. The middle line of anything shorter is too short to be a stroke. */
export const SHORTEST_STROKE = 1.5;

export interface Skeleton {
  graph: LineGraph;
  /** Typical ink width in pixels. */
  penWidth: number;
  /** Width of the thickest spot. */
  maxWidth: number;
}

/** The field must have an empty border at least one pixel wide. */
export function skeletonize(cover: Field): Skeleton {
  const { width, height, data } = cover;
  const mask = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) mask[i] = data[i] >= 0.5 ? 1 : 0;
  const depth = nearestSite(width, height, (i) => mask[i] === 0).dist2;
  let deepest = 0;
  for (let i = 0; i < data.length; i++) if (mask[i] && depth[i] > deepest) deepest = depth[i];
  thin(mask, width);

  const radii: number[] = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) radii.push(Math.sqrt(depth[i]));
  radii.sort((a, b) => a - b);
  // Pixel centres sit half a pixel inside the edge.
  const radius = (radii[radii.length >> 1] ?? 1) - 0.5;
  const penWidth = Math.max(1.5, 2 * radius);
  const graph = pruneSpurs(readGraph(mask, width), (p) => {
    const i = Math.floor(p.y) * width + Math.floor(p.x);
    return Math.max(penWidth * 1.4, Math.sqrt(depth[i]) * 1.5);
  }, penWidth);
  return { graph, penWidth, maxWidth: 2 * Math.sqrt(deepest) };
}

/** Zhang-Suen thinning, visiting only the shrinking border, then reduced to single-pixel lines. */
function thin(mask: Uint8Array, width: number) {
  const around = [-width, -width + 1, 1, width + 1, width, width - 1, -1, -width - 1];
  const ring = new Uint8Array(8);
  const look = (i: number) => {
    let count = 0;
    let rises = 0;
    for (let k = 0; k < 8; k++) count += ring[k] = mask[i + around[k]];
    for (let k = 0; k < 8; k++) if (!ring[k] && ring[(k + 1) & 7]) rises++;
    return { count, rises };
  };
  const queued = new Uint8Array(mask.length);
  let border: number[] = [];
  for (let i = width; i < mask.length - width; i++) {
    if (mask[i] && !(mask[i - 1] && mask[i + 1] && mask[i - width] && mask[i + width])) {
      border.push(i);
      queued[i] = 1;
    }
  }
  for (let quiet = 0, pass = 0; quiet < 2; pass ^= 1) {
    const gone: number[] = [];
    for (const i of border) {
      const { count, rises } = look(i);
      if (count < 2 || count > 6 || rises !== 1) continue;
      const [n, , e, , s, , w] = ring;
      if (pass === 0 ? (n && e && s) || (e && s && w) : (n && e && w) || (n && s && w)) continue;
      gone.push(i);
    }
    quiet = gone.length ? 0 : quiet + 1;
    for (const i of gone) mask[i] = 0;
    border = border.filter((i) => mask[i]);
    for (const i of gone) {
      for (const d of [-1, 1, -width, width]) {
        if (!mask[i + d] || queued[i + d]) continue;
        queued[i + d] = 1;
        border.push(i + d);
      }
    }
  }
  // Stair corners leave a pixel with two touching neighbours; drop it so that only real junctions branch.
  for (let i = width; i < mask.length - width; i++) {
    if (!mask[i]) continue;
    const { count } = look(i);
    if (count < 2) continue;
    let groups = 0;
    for (let k = 0; k < 8; k += 2) {
      if (!ring[k] && (ring[k + 1] || ring[(k + 2) & 7])) groups++;
    }
    const straight = ring[0] + ring[2] + ring[4] + ring[6];
    if (groups === 1 && straight < 4) mask[i] = 0;
  }
}

function readGraph(mask: Uint8Array, width: number): LineGraph {
  const around = [-width, 1, width, -1, -width + 1, width + 1, width - 1, -width - 1];
  const centre = (i: number): Pt => ({ x: (i % width) + 0.5, y: Math.floor(i / width) + 0.5 });
  const pixels: number[] = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) pixels.push(i);
  const neighbours = (i: number) => around.map((d) => i + d).filter((j) => mask[j]);
  const nodeOf = new Map<number, number>();
  const nodes: Pt[] = [];
  const members: number[][] = [];
  const branching = new Set(pixels.filter((i) => neighbours(i).length !== 2));
  for (const start of branching) {
    if (nodeOf.has(start)) continue;
    const group = [start];
    nodeOf.set(start, nodes.length);
    if (neighbours(start).length > 2) {
      for (let k = 0; k < group.length; k++) {
        for (const j of neighbours(group[k])) {
          if (!branching.has(j) || nodeOf.has(j) || neighbours(j).length < 3) continue;
          nodeOf.set(j, nodes.length);
          group.push(j);
        }
      }
    }
    const at = group.map(centre);
    nodes.push({ x: at.reduce((s, p) => s + p.x, 0) / at.length, y: at.reduce((s, p) => s + p.y, 0) / at.length });
    members.push(group);
  }

  const edges: GraphEdge[] = [];
  const visited = new Set<number>();
  const follow = (first: number, from: number, node: number): GraphEdge => {
    const points = node >= 0 ? [nodes[node], centre(first)] : [centre(first)];
    visited.add(first);
    let previous = from;
    let current = first;
    for (;;) {
      const options = neighbours(current).filter((j) => j !== previous);
      const onward = options.find((j) => !nodeOf.has(j) && !visited.has(j));
      const arrival = options.find((j) => nodeOf.has(j) && (nodeOf.get(j) !== node || points.length > 4));
      if (arrival !== undefined) {
        points.push(nodes[nodeOf.get(arrival)!]);
        return { a: node, b: nodeOf.get(arrival)!, points };
      }
      if (onward === undefined) return { a: node, b: -1, points };
      visited.add(onward);
      points.push(centre(onward));
      previous = current;
      current = onward;
    }
  };
  members.forEach((group, node) => {
    for (const i of group) {
      for (const j of neighbours(i)) {
        if (nodeOf.has(j)) {
          const other = nodeOf.get(j)!;
          if (other > node) edges.push({ a: node, b: other, points: [nodes[node], nodes[other]] });
        } else if (!visited.has(j)) {
          const edge = follow(j, i, node);
          // Dead ends without a node cannot happen on a thinned line except as one-pixel stubs.
          if (edge.b >= 0) edges.push(edge);
        }
      }
    }
  });
  for (const i of pixels) {
    if (visited.has(i) || nodeOf.has(i)) continue;
    const loop = follow(i, -1, -1);
    if (loop.points.length > 8) edges.push({ a: -1, b: -1, points: loop.points });
  }
  return { nodes, edges };
}

/** Thinning leaves short whiskers where the ink's edge is bumpy, at sharp corners and at blunt ends. */
function pruneSpurs(graph: LineGraph, shortest: (junction: Pt) => number, pen: number): LineGraph {
  let current = joinPassing(graph);
  for (;;) {
    const { nodes, edges } = current;
    const at = nodes.map((): GraphEdge[] => []);
    for (const e of edges) {
      if (e.a < 0) continue;
      at[e.a].push(e);
      if (e.b !== e.a) at[e.b].push(e);
      else at[e.a].push(e);
    }
    const length = new Map(edges.map((e) => [e, pathLength(e.points, false)]));
    const remove = new Set<GraphEdge>();
    at.forEach((around, node) => {
      if (around.length < 3) return;
      const whiskers = around
        .filter((e) => e.a !== e.b && at[e.a === node ? e.b : e.a].length === 1 && length.get(e)! < shortest(nodes[node]))
        .sort((p, q) => length.get(p)! - length.get(q)!);
      if (whiskers.length === 0) return;
      // The fork at a blunt end: neither prong is the stroke, it stops where they part.
      if (around.length === 3 && whiskers.length === 2) whiskers.forEach((e) => remove.add(e));
      else {
        remove.add(whiskers[0]);
        if (around.length === 3) keepCorner(around.filter((e) => e !== whiskers[0]), whiskers[0], node, pen);
      }
    });
    if (remove.size === 0) return current;
    current = joinPassing({ nodes, edges: edges.filter((e) => !remove.has(e)) });
  }
}

/**
 * In a sharp corner the two legs merge before they reach the tip, and the
 * whisker is the rest of the way. Lead both legs to its end.
 */
function keepCorner([p, q]: GraphEdge[], whisker: GraphEdge, node: number, pen: number) {
  if (p === q || !p || !q) return;
  const outward = (e: GraphEdge) => (e.a === node ? e.points : [...e.points].reverse());
  const cut = pathLength(whisker.points, false) + pen * 0.8;
  const legs = [p, q].map(outward);
  if (legs.some((l) => pathLength(l, false) < cut * 2)) return;
  const tip = outward(whisker)[whisker.points.length - 1];
  const start = legs.map((l) => l.findIndex((_, i) => pathLength(l.slice(0, i + 1), false) >= cut));
  const aim = legs.map((l, i) => {
    const far = l[Math.min(l.length - 1, start[i] + Math.round(pen * 2))];
    const near = l[start[i]];
    const d = dist(far, near) || 1;
    return { x: (far.x - near.x) / d, y: (far.y - near.y) / d };
  });
  if (aim[0].x * aim[1].x + aim[0].y * aim[1].y < 0.2) return;
  const middle = { x: aim[0].x + aim[1].x, y: aim[0].y + aim[1].y };
  const reach = { x: tip.x - legs[0][0].x, y: tip.y - legs[0][0].y };
  if (middle.x * reach.x + middle.y * reach.y > -0.7 * Math.hypot(middle.x, middle.y) * Math.hypot(reach.x, reach.y)) return;
  [p, q].forEach((e, i) => {
    // The junction itself is dropped when the legs are joined, hence the doubled tip.
    const line = [tip, tip, ...legs[i].slice(start[i])];
    e.points = e.a === node ? line : line.reverse();
  });
}

export interface PenPath {
  points: Pt[];
  closed: boolean;
}

/** Turns sharper than this are corners, where one line ends and the next begins. */
const CORNER = Math.PI * 0.36;
/** In pen widths. How far along the line its direction is looked up on either side of a corner. */
const ARM = 3;
/** In pen widths. The very end of a line may overlap or overshoot by this much. */
const RAGGED = 1.2;
/** In pen widths. Any loop smaller than this may be the hook at the end of a line. */
const LEAST_LOOP = 12;

interface Corner {
  stroke: Stroke;
  /** Which of its points. */
  index: number;
}

/**
 * Leads loose ends that stop up to `gap` short of a corner into it, or of the place where their
 * own line branches off another. A leaf drawn in one go comes back to its tip, where the vein
 * starts as well: what is meant is a closed leaf and a line, and not one line that turns back
 * on itself at the tip.
 */
function meetCorners(strokes: Stroke[], pen: number, gap: number): Stroke[] {
  if (gap === 0) return strokes;
  const all = [...strokes];
  for (const turned of [false, true]) {
    for (const stroke of [...all]) {
      if (stroke.closed || !(turned ? stroke.freeStart : stroke.freeEnd)) continue;
      const line = turned ? reversed(stroke) : stroke;
      const others = all.map((s) => (s === stroke ? line : s));
      const corner = isBack(line, pen, pen + gap) ? { stroke: line, index: 0 } : nearestCorner(line, others, pen, pen + gap);
      if (!corner) continue;
      const at = corner.stroke.points[corner.index];
      const led = [...trim(line.points, 0, pen * RAGGED), at];
      const whole = { ...line, points: led, freeEnd: false };
      const own = corner.stroke === line;
      // Back at a corner of its own, it has gone round a shape.
      const parts = own
        ? [
            { ...whole, points: led.slice(corner.index, -1), closed: true, freeStart: false },
            ...(corner.index > 0 ? [{ ...whole, points: led.slice(0, corner.index + 1) }] : []),
          ]
        : [whole];
      all.splice(all.indexOf(stroke), 1, ...parts);
    }
  }
  return all;
}

const reversed = (s: Stroke): Stroke => ({ ...s, points: [...s.points].reverse(), freeStart: s.freeEnd, freeEnd: s.freeStart });

/** Whether a line that branches off another one has come back to that place. */
const isBack = ({ points, freeStart }: Stroke, pen: number, reach: number) =>
  !freeStart && dist(points[0], points[points.length - 1]) <= reach && pathLength(points, false) >= pen * LEAST_LOOP;

/** The sharpest corner within `reach` of where `line` ends. */
function nearestCorner(line: Stroke, strokes: Stroke[], pen: number, reach: number): Corner | null {
  const end = line.points[line.points.length - 1];
  // The points lie a pixel apart.
  const arm = Math.round(pen * ARM);
  let best: Corner | null = null;
  let sharpest = CORNER;
  for (const stroke of strokes) {
    const { points } = stroke;
    const last = points.length - (stroke === line ? Math.round(pen * LEAST_LOOP) : arm);
    for (let index = arm; index < last; index++) {
      const at = points[index];
      if (dist(at, end) > reach) continue;
      const [before, after] = [points[index - arm], points[index + arm]];
      const [from, to] = [Math.atan2(at.y - before.y, at.x - before.x), Math.atan2(after.y - at.y, after.x - at.x)];
      const turn = Math.abs(Math.atan2(Math.sin(to - from), Math.cos(to - from)));
      if (turn <= sharpest) continue;
      sharpest = turn;
      best = { stroke, index };
    }
  }
  return best;
}

/**
 * Leads a stroke straight on underneath solid parts of the drawing. Their middle has pulled it
 * out of its way there. Null for one that is nothing but the middle of such a part.
 */
function passUnder(stroke: Stroke, solid: Field, pen: number): Stroke | null {
  const { points, closed } = stroke;
  const isOut = (p: Pt) => sampleField(solid, p.x, p.y) < 0.5;
  const first = points.findIndex(isOut);
  if (first < 0) return null;
  const line = closed ? [...points.slice(first), ...points.slice(0, first), points[first]] : points;
  const out: Pt[] = [];
  let from = 0;
  for (let i = Math.max(1, line.findIndex(isOut)); i < line.length; i++) {
    if (isOut(line[i])) continue;
    const back = line.findIndex((p, k) => k > i && isOut(p));
    if (back < 0) break;
    // Just outside of the part, too, the line is not where it was drawn.
    const before = trim(line.slice(from, i), 0, Math.min(pen, (i - from) / 3));
    const after = trim(line.slice(back), Math.min(pen, (line.length - back) / 3), 0);
    out.push(...before, ...bridge(before, after, pen));
    from = back + Math.ceil(Math.min(pen, (line.length - back) / 3));
    i = from;
  }
  out.push(...line.slice(from));
  return { ...stroke, points: closed ? out.slice(0, -1) : out };
}

/**
 * The strokes as smooth lines down the exact middle of the ink, in pixels, plus the ink's even
 * width. Loops that stop up to `gap` short of closing are closed. `solid` parts of the drawing
 * that hang on to its lines do not bend them.
 */
export function penPaths(cover: Field, skeleton: Skeleton, spacing: number, gap = 0, solid: Field | null = null): { paths: PenPath[]; width: number } {
  const pen = skeleton.penWidth;
  const strokes = joinStrokes(skeleton.graph, pen, pen * 2.5)
    .filter((s) => pathLength(s.points, s.closed) > pen * SHORTEST_STROKE)
    .map((s) => meetEnds(s, pen, gap));
  const widths: number[] = [];
  const centred = strokes.flatMap((stroke) => {
    const rough = smoothPath(resamplePath(stroke.points, stroke.closed, 1), stroke.closed, Math.max(3, Math.round(pen * 0.7)), Math.max(1.2, pen * 0.1));
    const line = { ...stroke, points: centreInInk(cover, rough, stroke.closed, pen, widths) };
    return (solid ? passUnder(line, solid, pen) : line) ?? [];
  });
  widths.sort((a, b) => a - b);
  const width = widths.length ? widths[widths.length >> 1] : pen;
  const reach = Math.max(3, Math.round((pen * 0.8) / spacing));
  // Smoothing moves a wobble by less than this and a corner by more.
  const limit = Math.max(1.2, pen * 0.1);
  return {
    width,
    // Not before the lines are centred: on its way into a corner a line runs through the ink of others.
    paths: meetCorners(centred, pen, gap).map(({ points, closed, freeStart, freeEnd }) => {
      let line = points;
      if (!closed) {
        if (freeEnd) line = reachEnd(cover, line, width);
        if (freeStart) line = reachEnd(cover, [...line].reverse(), width).reverse();
      }
      return { points: smoothPath(resamplePath(line, closed, spacing), closed, reach, limit), closed };
    }),
  };
}

/** Closes a loop with no more than `gap` of white between its two loose ends. */
function meetEnds(stroke: Stroke, pen: number, gap: number): Stroke {
  const { points } = stroke;
  if (gap === 0 || stroke.closed || !stroke.freeStart || !stroke.freeEnd) return stroke;
  if (dist(points[0], points[points.length - 1]) > pen + gap || pathLength(points, false) < pen * LEAST_LOOP) return stroke;
  // Drop the very ends, which may overlap or overshoot, and lead one into the other.
  const line = trim(points, pen * RAGGED, pen * RAGGED);
  return { ...stroke, closed: true, freeStart: false, freeEnd: false, points: [...line, ...bridge(line, line, pen)] };
}

/** Slide each point across the stroke to the middle of its ink. Widths of clean cross-sections go to `widths`. */
function centreInInk(cover: Field, points: Pt[], closed: boolean, pen: number, widths: number[]): Pt[] {
  const n = points.length;
  const STEP = 0.5;
  const reach = Math.ceil((pen * 1.1) / STEP) + 2;
  const normals = points.map((_, i) => {
    const p = points[closed ? (i - 2 + n) % n : Math.max(0, i - 2)];
    const q = points[closed ? (i + 2) % n : Math.min(n - 1, i + 2)];
    const l = dist(p, q) || 1;
    return { x: -(q.y - p.y) / l, y: (q.x - p.x) / l };
  });
  const shift = points.map((p, i) => {
    let mass = 0;
    let moment = 0;
    for (const side of [1, -1]) {
      for (let k = side === 1 ? 0 : 1; k <= reach; k++) {
        const s = side * k * STEP;
        const v = sampleField(cover, p.x + normals[i].x * s, p.y + normals[i].y * s);
        if (v < 0.04) break;
        mass += v * STEP;
        moment += v * STEP * s;
      }
    }
    if (mass < pen * 0.6 || mass > pen * 1.3) return null;
    widths.push(mass);
    return moment / mass;
  });
  // Crossings and ends have no clean cross-section: carry the offset over from the clean parts next to them.
  const known = shift.flatMap((s, i) => (s === null ? [] : [i]));
  if (known.length === 0) return points;
  let k = 0;
  return points.map((p, i) => {
    let s = shift[i];
    if (s === null) {
      while (k < known.length && known[k] < i) k++;
      const after = known[k] ?? known[known.length - 1];
      const before = known[Math.max(0, k - 1)];
      const t = after === before ? 0 : Math.min(1, Math.max(0, (i - before) / (after - before)));
      s = shift[before]! * (1 - t) + shift[after]! * t;
    }
    return { x: p.x + normals[i].x * s, y: p.y + normals[i].y * s };
  });
}

/** Move the last point so that a round cap of the given width ends exactly where the ink does. */
function reachEnd(cover: Field, points: Pt[], width: number): Pt[] {
  const n = points.length;
  const back = points[Math.max(0, n - 1 - Math.max(3, Math.round(width)))];
  const end = points[n - 1];
  const l = dist(back, end) || 1;
  const t = { x: (end.x - back.x) / l, y: (end.y - back.y) / l };
  let ink = 0;
  while (ink < width * 2 && sampleField(cover, end.x + t.x * ink, end.y + t.y * ink) >= 0.5) ink += 0.25;
  const move = ink - width / 2;
  if (move >= 0) return [...points, { x: end.x + t.x * move, y: end.y + t.y * move }];
  let cut = -move;
  let k = n - 1;
  while (k > 1 && cut > 0) cut -= dist(points[k], points[--k]);
  return points.slice(0, k + 1);
}
