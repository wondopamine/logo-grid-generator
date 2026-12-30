/** How far a drawing is from the upload it was made from, measured along the whole outline. */
import { dist } from "./geometry";
import { sampleLoop } from "./path";
import { ARTWORK_SIZE, type LogoModel, type ModelLayer, type Pt, type TraceResult } from "./types";

interface Track {
  points: Pt[];
  closed: boolean;
}

/** A point of an outline. */
interface Spot {
  p: Pt;
  before: Pt;
  after: Pt;
  /** Unit vector towards the ink. Null where there is no telling: on a pen line, or with the same on both sides. */
  inward: Pt | null;
  /** Whether it can be seen: an edge between ink and ink, or paper and paper, does not stand for anything. */
  seen: boolean;
}

/** Spots sorted into cells, so that most of them are never looked at. */
type Cells = Map<number, Spot[]>;

const STEP = 3;
const CELL = 16;
/** Nothing can be further off than the whole logo is long. */
const FAR = ARTWORK_SIZE;
/** What is thinner than twice this cannot be seen, like a bar whose sides have fallen together. */
const HAIR = 0.125;
/** So many spots on from an edge an outline may be back at one, and what lies between is a sharp tip with paper on both sides. */
const TIP = 2;
/** Height of the bands that edges are sorted into to look up what is inside. */
const BAND = 4;

function toSegment(p: Pt, a: Pt, b: Pt): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = dx * dx + dy * dy;
  const t = length > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** Tells whether a place is inked, by the even-odd rule that fill layers are painted with. */
function inkOf(tracks: Track[]): (x: number, y: number) => boolean {
  const bands = new Map<number, number[]>();
  for (const { points } of tracks) {
    points.forEach((b, i) => {
      const a = points[i > 0 ? i - 1 : points.length - 1];
      if (a.y === b.y) return;
      const last = Math.floor(Math.max(a.y, b.y) / BAND);
      for (let k = Math.floor(Math.min(a.y, b.y) / BAND); k <= last; k++) {
        const band = bands.get(k);
        if (band) band.push(a.x, a.y, b.x, b.y);
        else bands.set(k, [a.x, a.y, b.x, b.y]);
      }
    });
  }
  return (x, y) => {
    const band = bands.get(Math.floor(y / BAND));
    let inside = false;
    if (!band) return inside;
    for (let i = 0; i < band.length; i += 4) {
      const [ay, by] = [band[i + 1], band[i + 3]];
      if (ay > y !== by > y && x < band[i] + ((band[i + 2] - band[i]) * (y - ay)) / (by - ay)) inside = !inside;
    }
    return inside;
  };
}

function spotsOf(tracks: Track[], filled: boolean): Spot[] {
  const ink = filled ? inkOf(tracks) : null;
  const spots: Spot[] = [];
  for (const { points, closed } of tracks) {
    const n = points.length;
    const first = spots.length;
    points.forEach((p, i) => {
      const before = points[i > 0 ? i - 1 : closed ? n - 1 : 0];
      const after = points[i < n - 1 ? i + 1 : closed ? 0 : n - 1];
      if (!ink) {
        spots.push({ p, before, after, inward: null, seen: true });
        return;
      }
      const length = dist(before, after) || 1;
      const x = (before.y - after.y) / length;
      const y = (after.x - before.x) / length;
      const here = ink(p.x + HAIR * x, p.y + HAIR * y);
      const edge = here !== ink(p.x - HAIR * x, p.y - HAIR * y);
      spots.push({ p, before, after, inward: edge ? (here ? { x, y } : { x: -x, y: -y }) : null, seen: edge });
    });
    if (ink) showTips(spots.slice(first));
  }
  return spots;
}

function showTips(loop: Spot[]) {
  const n = loop.length;
  const edgeNear = (i: number, way: 1 | -1) => {
    for (let k = 1; k <= TIP; k++) if (loop[(i + k * way + n) % n]?.inward) return true;
    return false;
  };
  loop.forEach((spot, i) => {
    if (!spot.seen) spot.seen = edgeNear(i, -1) && edgeNear(i, 1);
  });
}

const cellOf = (x: number, y: number) => (x + 4096) * 8192 + y + 4096;

function cellsOf(spots: Spot[]): Cells {
  const cells: Cells = new Map();
  for (const spot of spots) {
    const key = cellOf(Math.floor(spot.p.x / CELL), Math.floor(spot.p.y / CELL));
    const cell = cells.get(key);
    if (cell) cell.push(spot);
    else cells.set(key, [spot]);
  }
  return cells;
}

/** The other edge of a stroke is no match, however thin the stroke is. */
const alike = (a: Pt | null, b: Pt | null) => !a || !b || a.x * b.x + a.y * b.y > -0.5;

/** Distance from a spot to the nearest one like it, or anything up to `enough` if there is one that close. */
function distanceTo(cells: Cells, { p, inward }: Spot, enough: number): number {
  const [cx, cy] = [Math.floor(p.x / CELL), Math.floor(p.y / CELL)];
  const [fx, fy] = [p.x - cx * CELL, p.y - cy * CELL];
  // Nothing outside the cells searched so far can be closer than this plus a cell per ring.
  const margin = Math.min(fx, CELL - fx, fy, CELL - fy);
  let best = FAR;
  for (let ring = 0; best > enough && best > margin + (ring - 1) * CELL; ring++) {
    for (let x = -ring; x <= ring; x++) {
      const edge = Math.abs(x) === ring;
      for (let y = -ring; y <= ring; y += edge || ring === 0 ? 1 : 2 * ring) {
        const cell = cells.get(cellOf(cx + x, cy + y));
        if (!cell) continue;
        for (const { p: q, before, after, inward: other } of cell) {
          if (dist(p, q) - CELL < best && alike(inward, other)) best = Math.min(best, toSegment(p, before, q), toSegment(p, q, after));
        }
      }
    }
  }
  return best;
}

function farthest(spots: Spot[], cells: Cells, worst: number): number {
  if (cells.size === 0) return spots.length > 0 ? FAR : worst;
  for (const spot of spots) worst = Math.max(worst, distanceTo(cells, spot, worst));
  return worst;
}

/** One colour of the outline that is measured against. */
interface Source {
  id: string;
  strokeWidth: number;
  probes: Spot[];
  cells: Cells;
}

const sources = new WeakMap<TraceResult | LogoModel, Source[]>();

function sourceOf<K extends TraceResult | LogoModel>(key: K, read: (key: K) => Source[]): Source[] {
  const source = sources.get(key) ?? read(key);
  sources.set(key, source);
  return source;
}

/** The upload as it was read, before anything was mirrored. */
const readTrace = (trace: TraceResult): Source[] =>
  (trace.source ?? trace.layers).map(({ id, paths, mode, strokeWidth }) => {
    const spots = spotsOf(paths, mode === "fill");
    return { id, strokeWidth, probes: spots, cells: cellsOf(spots) };
  });

const tracksOf = (model: LogoModel, layer: ModelLayer): Track[] => layer.loops.map((loop) => ({ points: sampleLoop(model, loop, STEP), closed: loop.closed }));

const visible = (spots: Spot[]) => spots.filter((spot) => spot.seen);

const readModel = (model: LogoModel): Source[] =>
  model.layers.map((layer) => {
    const spots = visible(spotsOf(tracksOf(model, layer), layer.mode === "fill"));
    return { id: layer.id, strokeWidth: layer.strokeWidth, probes: spots, cells: cellsOf(spots) };
  });

/**
 * The farthest any point of either outline is from the other one, in artboard units.
 * Edges only match edges of the same colour with their ink on the same side, so a part
 * that is missing, filled in or has no width left is as far off as the nearest one like it.
 * Never less than half a pixel of the upload, because nothing finer can be known.
 */
export const drift = (trace: TraceResult, model: LogoModel): number => apart(sourceOf(trace, readTrace), model, (trace.pixelSize ?? 0) / 2);

/** How far an outline moved from what it was, measured in the same way. 0 when nothing did. */
export const shift = (before: LogoModel, after: LogoModel): number => (before === after ? 0 : apart(sourceOf(before, readModel), after, 0));

function apart(source: Source[], model: LogoModel, worst: number): number {
  for (const id of new Set([...source, ...model.layers].map((layer) => layer.id))) {
    const { probes, cells, strokeWidth } = source.find((l) => l.id === id) ?? { probes: [], cells: new Map(), strokeWidth: 0 };
    const layer = model.layers.find((l) => l.id === id);
    const filled = layer?.mode === "fill";
    const spots = layer ? spotsOf(tracksOf(model, layer), filled) : [];
    // Lines are compared along their middle, so their edges are off by this much more.
    const wider = layer && !filled ? Math.abs(layer.strokeWidth - strokeWidth) / 2 : 0;
    worst = farthest(spots, cells, Math.max(0, worst - wider));
    worst = wider + farthest(probes, cellsOf(visible(spots)), worst);
  }
  return worst;
}
