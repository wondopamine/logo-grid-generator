/** How far a drawing is from the upload it was made from, measured along the whole outline. */
import { dist } from "./geometry";
import { sampleLoop } from "./path";
import type { LogoModel, Pt, TraceResult } from "./types";

interface Track {
  points: Pt[];
  closed: boolean;
}

type Measure = (p: Pt) => number;

const STEP = 3;
const CELL = 16;
/** Past this many cells the exact distance no longer matters to anyone. */
const FAR = 64;

function toSegment(p: Pt, a: Pt, b: Pt): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = dx * dx + dy * dy;
  const t = length > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

const cellOf = (x: number, y: number) => (x + 4096) * 8192 + y + 4096;

/** Distance to the nearest of `tracks`. Points are sorted into cells, so that most of them are never looked at. */
function distanceTo(tracks: Track[]): Measure {
  const cells = new Map<number, { p: Pt; before: Pt; after: Pt }[]>();
  for (const { points, closed } of tracks) {
    const n = points.length;
    points.forEach((p, i) => {
      const key = cellOf(Math.floor(p.x / CELL), Math.floor(p.y / CELL));
      const entry = {
        p,
        before: points[i > 0 ? i - 1 : closed ? n - 1 : 0],
        after: points[i < n - 1 ? i + 1 : closed ? 0 : n - 1],
      };
      const cell = cells.get(key);
      if (cell) cell.push(entry);
      else cells.set(key, [entry]);
    });
  }
  return (p) => {
    const [cx, cy] = [Math.floor(p.x / CELL), Math.floor(p.y / CELL)];
    const [fx, fy] = [p.x - cx * CELL, p.y - cy * CELL];
    // Nothing outside the cells searched so far can be closer than this plus a cell per ring.
    const margin = Math.min(fx, CELL - fx, fy, CELL - fy);
    let best = Infinity;
    for (let ring = 0; ring <= FAR && best > margin + (ring - 1) * CELL; ring++) {
      for (let x = -ring; x <= ring; x++) {
        const edge = Math.abs(x) === ring;
        for (let y = -ring; y <= ring; y += edge || ring === 0 ? 1 : 2 * ring) {
          for (const { p: q, before, after } of cells.get(cellOf(cx + x, cy + y)) ?? []) {
            if (dist(p, q) - CELL < best) best = Math.min(best, toSegment(p, before, q), toSegment(p, q, after));
          }
        }
      }
    }
    return Math.min(best, FAR * CELL);
  };
}

/** Points to measure from, at least STEP apart: the contour is far denser than its shape calls for. */
function thin(points: Pt[]): Pt[] {
  const kept: Pt[] = [];
  for (const p of points) if (kept.length === 0 || dist(p, kept[kept.length - 1]) >= STEP) kept.push(p);
  return kept;
}

const farthest = (points: Pt[], to: Measure) => points.reduce((worst, p) => Math.max(worst, to(p)), 0);

const sources = new WeakMap<TraceResult, { probes: Pt[]; to: Measure }>();

function sourceOf(trace: TraceResult) {
  const known = sources.get(trace);
  if (known) return known;
  const tracks = trace.layers.flatMap((layer) => layer.paths);
  const source = { probes: tracks.flatMap((track) => thin(track.points)), to: distanceTo(tracks) };
  sources.set(trace, source);
  return source;
}

/**
 * The farthest any point of either outline is from the other one, in artboard units.
 * Never less than half a pixel of the upload, because nothing finer can be known.
 */
export function drift(trace: TraceResult, model: LogoModel): number {
  const source = sourceOf(trace);
  const tracks = model.layers.flatMap((layer) =>
    layer.loops.map((loop) => ({ points: sampleLoop(model, loop, STEP), closed: loop.closed })),
  );
  const worst = Math.max(
    farthest(source.probes, distanceTo(tracks)),
    farthest(tracks.flatMap((track) => track.points), source.to),
  );
  return Math.max(worst, (trace.pixelSize ?? 0) / 2);
}
