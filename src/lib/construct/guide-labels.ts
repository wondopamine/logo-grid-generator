/** Places one radius label per circle where it can be read: off the logo, clear of lines and other labels. */
import { clamp } from "./geometry";
import { LABEL_SIZE } from "./guide-style";
import { sampleLoop } from "./path";
import { ARTBOARD, type Box, type GuideCircle, type LogoModel, type Pt } from "./types";

export interface LabelRequest {
  key: string;
  shapeId: string;
  text: string;
  circle: GuideCircle;
}

export interface LabelObstacles {
  circles: GuideCircle[];
  /** Straight guides as "n.p = offset" with a unit normal. */
  lines: { nx: number; ny: number; offset: number }[];
  /** Lines of the golden rectangle, as boxes without thickness. */
  bars: Box[];
  /** The golden spiral: circles that are only drawn inside a square. */
  arcs: { circle: GuideCircle; square: Box }[];
  points: Pt[];
  covered: (x: number, y: number) => boolean;
  /** Where labels should lean away from. */
  centre: Pt;
}

export interface PlacedLabel extends LabelRequest {
  /** Baseline position. */
  x: number;
  y: number;
  anchor: "start" | "middle" | "end";
  box: Box;
  leader?: { from: Pt; to: Pt };
}

/** Clear space kept between a label and its circle, and between labels. */
const GAP = 5;
const MARGIN = 6;
const LEADER = 22;
const STEP = Math.PI / 12;

/** Monospace metrics. Digits stand on the baseline; a phi reaches below it. */
function textSize(text: string): { width: number; ascent: number; descent: number } {
  return {
    width: Array.from(text).length * 0.6 * LABEL_SIZE,
    ascent: 0.73 * LABEL_SIZE,
    descent: text.includes("φ") ? 0.22 * LABEL_SIZE : 0,
  };
}

/** The space a label takes up, from the attributes of its text item. */
export function labelBox(x: number, y: number, text: string, anchor: "start" | "middle" | "end"): Box {
  const { width, ascent, descent } = textSize(text);
  const left = anchor === "start" ? x : anchor === "end" ? x - width : x - width / 2;
  return { x: left, y: y - ascent, width, height: ascent + descent };
}

export const boxesOverlap = (a: Box, b: Box, gap = 0) =>
  a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;

function outlineCrosses(c: GuideCircle, box: Box, gap: number): boolean {
  const dx = Math.abs(c.cx - (box.x + box.width / 2));
  const dy = Math.abs(c.cy - (box.y + box.height / 2));
  const hw = box.width / 2 + gap;
  const hh = box.height / 2 + gap;
  const near = Math.hypot(Math.max(0, dx - hw), Math.max(0, dy - hh));
  return near <= c.r && c.r <= Math.hypot(dx + hw, dy + hh);
}

/** Where a label may sit relative to its circle, and how much less we like it than the first choice. */
const SPOTS = [
  { reach: GAP, inside: false, cost: 0 },
  { reach: GAP, inside: true, cost: 2 },
  { reach: LEADER, inside: false, cost: 3.5 },
];

/** How badly a label box (centre `m`, half size `half`) is disturbed by what is already drawn. */
function clutter(box: Box, m: Pt, half: Pt, own: GuideCircle, obstacles: LabelObstacles): number {
  const { covered, circles, lines, bars, arcs, points } = obstacles;
  let cost = 0;
  if (covered(m.x, m.y)) cost += 4;
  if (covered(box.x, m.y)) cost += 3;
  if (covered(box.x + box.width, m.y)) cost += 3;
  for (const c of circles) if (c.id !== own.id && outlineCrosses(c, box, 2)) cost += 6;
  for (const l of lines) {
    const off = Math.abs(l.nx * m.x + l.ny * m.y - l.offset);
    if (off <= Math.abs(l.nx) * half.x + Math.abs(l.ny) * half.y + 2) cost += 5;
  }
  for (const bar of bars) if (boxesOverlap(box, bar, 2)) cost += 5;
  for (const { circle, square } of arcs) if (boxesOverlap(box, square) && outlineCrosses(circle, box, 2)) cost += 6;
  for (const p of points) {
    if (Math.abs(p.x - m.x) < half.x + 6 && Math.abs(p.y - m.y) < half.y + 6) cost += 5;
  }
  return cost;
}

/**
 * Greedy, in the order given. Every cost is either a yes/no obstacle or grows
 * slowly with the distance from the preferred angle, so labels hold still (or
 * glide) while a circle is being dragged instead of hopping around.
 */
export function placeLabels(requests: LabelRequest[], obstacles: LabelObstacles): PlacedLabel[] {
  const placed: PlacedLabel[] = [];
  for (const request of requests) {
    const { circle, text } = request;
    const { width, ascent, descent } = textSize(text);
    const half = { x: width / 2, y: (ascent + descent) / 2 };
    // Lean outwards. A circle sitting on the centre has no outwards, so it eases over to the upper right.
    const dx = circle.cx - obstacles.centre.x;
    const dy = circle.cy - obstacles.centre.y;
    const ease = 0.3 * Math.max(0, circle.r - 2.5 * Math.hypot(dx, dy)) + 1e-6;
    const lean = Math.atan2(dy - ease, dx + ease);
    // Turning upwards first keeps the labels of a mirrored pair mirrored too.
    const up = Math.cos(lean) < 0 ? 1 : -1;
    // Large circles need finer steps or every candidate may miss the artboard.
    const step = clamp(60 / circle.r, STEP / 6, STEP);
    let best: PlacedLabel | null = null;
    let bestCost = Infinity;

    for (let i = 0; i <= 2 * Math.floor(Math.PI / step); i++) {
      // One step away on either side of the preferred angle, then two, and so on.
      const turn = Math.ceil(i / 2) * (i % 2 ? up : -up) * step;
      const turnCost = (Math.abs(turn) / STEP) * 0.25 + (i % 2 ? 0 : 0.01);
      if (turnCost >= bestCost) break;
      const ux = Math.cos(lean + turn);
      const uy = Math.sin(lean + turn);
      const extent = Math.abs(ux) * half.x + Math.abs(uy) * half.y;

      for (const { reach, inside, cost: spotCost } of SPOTS) {
        const base = turnCost + spotCost;
        const d = circle.r + (inside ? -1 : 1) * (reach + extent);
        if (base >= bestCost || d < 0) continue;
        const m = { x: circle.cx + ux * d, y: circle.cy + uy * d };
        const box = { x: m.x - half.x, y: m.y - half.y, width, height: ascent + descent };
        if (box.x < MARGIN || box.x + box.width > ARTBOARD - MARGIN) continue;
        if (box.y < MARGIN || box.y + box.height > ARTBOARD - MARGIN) continue;
        if (placed.some((other) => boxesOverlap(box, other.box, GAP))) continue;
        const cost = base + clutter(box, m, half, circle, obstacles);
        if (cost >= bestCost) continue;

        const side = inside ? -ux : ux;
        const anchor = side > 0.5 ? "start" : side < -0.5 ? "end" : "middle";
        const on = (distance: number) => ({ x: circle.cx + ux * distance, y: circle.cy + uy * distance });
        bestCost = cost;
        best = {
          ...request,
          x: anchor === "start" ? box.x : anchor === "end" ? box.x + box.width : m.x,
          y: box.y + ascent,
          anchor,
          box,
          leader: reach > GAP ? { from: on(circle.r), to: on(circle.r + reach - 3) } : undefined,
        };
      }
    }
    if (best) placed.push(best);
  }
  return placed;
}

const CELL = 10;
const CELLS = ARTBOARD / CELL;

/** Coarse map of where the logo is inked, cheap enough to rebuild on every drag step. */
export function inkMap(model: LogoModel): (x: number, y: number) => boolean {
  const cells = new Uint8Array(CELLS * CELLS);
  const mark = (x: number, y: number) => {
    const col = Math.floor(x / CELL);
    const row = Math.floor(y / CELL);
    if (col >= 0 && col < CELLS && row >= 0 && row < CELLS) cells[row * CELLS + col] = 1;
  };
  for (const layer of model.layers) {
    const paths = layer.loops.map((loop) => sampleLoop(model, loop, CELL));
    if (layer.mode === "stroke") {
      const reach = layer.strokeWidth / 2;
      for (const p of paths.flat()) {
        for (let dy = -reach; dy <= reach; dy += CELL / 2) {
          for (let dx = -reach; dx <= reach; dx += CELL / 2) mark(p.x + dx, p.y + dy);
        }
      }
      continue;
    }
    const crossings: number[][] = Array.from({ length: CELLS }, () => []);
    for (const path of paths) {
      path.forEach((a, i) => {
        const b = path[(i + 1) % path.length];
        const [top, bottom] = a.y < b.y ? [a, b] : [b, a];
        const first = Math.max(0, Math.ceil(top.y / CELL - 0.5));
        for (let row = first; row < CELLS && (row + 0.5) * CELL < bottom.y; row++) {
          const y = (row + 0.5) * CELL;
          crossings[row].push(top.x + ((y - top.y) / (bottom.y - top.y)) * (bottom.x - top.x));
        }
      });
    }
    crossings.forEach((xs, row) => {
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        for (let x = Math.max(0, Math.ceil(xs[k] / CELL - 0.5)); x < CELLS && (x + 0.5) * CELL < xs[k + 1]; x++) {
          mark((x + 0.5) * CELL, (row + 0.5) * CELL);
        }
      }
    });
  }
  return (x, y) => {
    const col = Math.floor(x / CELL);
    const row = Math.floor(y / CELL);
    return col >= 0 && col < CELLS && row >= 0 && row < CELLS && cells[row * CELLS + col] === 1;
  };
}
