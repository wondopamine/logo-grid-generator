/** Places one radius label per circle where it can be read: off the logo, clear of lines and other labels. */
import { clamp } from "./geometry";
import { LABEL_SIZE } from "./guide-style";
import { sampleLoop } from "./path";
import { ARTBOARD, type Box, type GuideCircle, type GuideItem, type LogoModel, type Pt } from "./types";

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

/** Clearance at which a line begins to disturb a label. */
const CLEAR = 2;
/** The same for a label that is already there: a line has to run into it. */
const HELD = -1;
/** A label that has to move looks for more room, or what pushed it away would soon do so again. */
const ROOMY = 12;
/** What a move has to gain, on the scale of `clutter`: one end of the label comes off the logo. */
const WORTH = 3;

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

/** A place next to a circle. It goes along when the circle moves or grows. */
interface Spot {
  /** Direction from the circle's centre. */
  ux: number;
  uy: number;
  reach: number;
  inside: boolean;
  anchor: PlacedLabel["anchor"];
}

interface Seat {
  spot: Spot;
  middle: Pt;
  box: Box;
}

/** The label at a spot, or null when it would leave the artboard. */
function seatAt({ circle, text }: LabelRequest, spot: Spot): Seat | null {
  const { ux, uy, reach, inside } = spot;
  const { width, ascent, descent } = textSize(text);
  const half = { x: width / 2, y: (ascent + descent) / 2 };
  const d = circle.r + (inside ? -1 : 1) * (reach + (Math.abs(ux) * half.x + Math.abs(uy) * half.y));
  if (d < 0) return null;
  const middle = { x: circle.cx + ux * d, y: circle.cy + uy * d };
  const box = { x: middle.x - half.x, y: middle.y - half.y, width, height: ascent + descent };
  if (box.x < MARGIN || box.x + box.width > ARTBOARD - MARGIN) return null;
  if (box.y < MARGIN || box.y + box.height > ARTBOARD - MARGIN) return null;
  return { spot, middle, box };
}

function labelAt(request: LabelRequest, { spot: { ux, uy, reach, anchor }, middle, box }: Seat): PlacedLabel {
  const { circle, text } = request;
  const on = (distance: number) => ({ x: circle.cx + ux * distance, y: circle.cy + uy * distance });
  return {
    ...request,
    x: anchor === "start" ? box.x : anchor === "end" ? box.x + box.width : middle.x,
    y: box.y + textSize(text).ascent,
    anchor,
    box,
    leader: reach > GAP ? { from: on(circle.r), to: on(circle.r + reach - 3) } : undefined,
  };
}

/** How badly a label is disturbed by what is already drawn. `gap` is how near a line may come; below zero it has to run into the label. */
function clutter({ middle: m, box }: Seat, own: GuideCircle, obstacles: LabelObstacles, gap: number): number {
  const { covered, circles, lines, bars, arcs, points } = obstacles;
  const half = { x: box.width / 2, y: box.height / 2 };
  const inset = CLEAR - gap;
  let cost = 0;
  if (covered(m.x, m.y)) cost += 4;
  if (covered(box.x + inset, m.y)) cost += 3;
  if (covered(box.x + box.width - inset, m.y)) cost += 3;
  for (const c of circles) if (c.id !== own.id && outlineCrosses(c, box, gap)) cost += 6;
  for (const l of lines) {
    const off = Math.abs(l.nx * m.x + l.ny * m.y - l.offset);
    if (off <= Math.abs(l.nx) * half.x + Math.abs(l.ny) * half.y + gap) cost += 5;
  }
  for (const bar of bars) if (boxesOverlap(box, bar, gap)) cost += 5;
  for (const { circle, square } of arcs) if (boxesOverlap(box, square) && outlineCrosses(circle, box, gap)) cost += 6;
  const near = gap + 4;
  for (const p of points) {
    if (Math.abs(p.x - m.x) < half.x + near && Math.abs(p.y - m.y) < half.y + near) cost += 5;
  }
  return cost;
}

/** The best place for a label that keeps away from the boxes in `taken`. */
function findSeat(request: LabelRequest, obstacles: LabelObstacles, taken: Box[], gap: number): Seat | null {
  const { circle } = request;
  // Lean outwards. A circle sitting on the centre has no outwards, so it eases over to the upper right.
  const dx = circle.cx - obstacles.centre.x;
  const dy = circle.cy - obstacles.centre.y;
  const ease = 0.3 * Math.max(0, circle.r - 2.5 * Math.hypot(dx, dy)) + 1e-6;
  const lean = Math.atan2(dy - ease, dx + ease);
  // Turning upwards first keeps the labels of a mirrored pair mirrored too.
  const up = Math.cos(lean) < 0 ? 1 : -1;
  // Large circles need finer steps or every candidate may miss the artboard.
  const step = clamp(60 / circle.r, STEP / 6, STEP);
  let best: Seat | null = null;
  let bestCost = Infinity;

  for (let i = 0; i <= 2 * Math.floor(Math.PI / step); i++) {
    // One step away on either side of the preferred angle, then two, and so on.
    const turn = Math.ceil(i / 2) * (i % 2 ? up : -up) * step;
    const turnCost = (Math.abs(turn) / STEP) * 0.25 + (i % 2 ? 0 : 0.01);
    if (turnCost >= bestCost) break;
    const ux = Math.cos(lean + turn);
    const uy = Math.sin(lean + turn);

    for (const { reach, inside, cost: spotCost } of SPOTS) {
      const base = turnCost + spotCost;
      if (base >= bestCost) continue;
      const side = inside ? -ux : ux;
      const seat = seatAt(request, { ux, uy, reach, inside, anchor: side > 0.5 ? "start" : side < -0.5 ? "end" : "middle" });
      if (!seat || taken.some((other) => boxesOverlap(seat.box, other, GAP))) continue;
      const cost = base + clutter(seat, circle, obstacles, gap);
      if (cost >= bestCost) continue;
      bestCost = cost;
      best = seat;
    }
  }
  return best;
}

interface Remembered {
  spot: Spot;
  circle: GuideCircle;
}

/** Where the labels of an earlier drawing sat, by circle. */
function spotsIn(items: readonly GuideItem[]): Map<string, Remembered> {
  const circles = new Map<string, GuideCircle>();
  const spots = new Map<string, Remembered>();
  for (const item of items) if (item.type === "circle" && item.shapeId) circles.set(item.shapeId, { ...item, id: item.shapeId });
  for (const item of items) {
    if (item.type !== "text" || !item.shapeId) continue;
    const circle = circles.get(item.shapeId);
    if (!circle) continue;
    const box = labelBox(item.x, item.y, item.text, item.anchor);
    const dx = box.x + box.width / 2 - circle.cx;
    const dy = box.y + box.height / 2 - circle.cy;
    const d = Math.hypot(dx, dy) || 1;
    const [ux, uy] = [dx / d, dy / d];
    const extent = (Math.abs(ux) * box.width + Math.abs(uy) * box.height) / 2;
    const reach = Math.abs(d - circle.r) - extent > (GAP + LEADER) / 2 ? LEADER : GAP;
    spots.set(circle.id, { circle, spot: { ux, uy, reach, inside: d < circle.r, anchor: item.anchor } });
  }
  return spots;
}

/**
 * Greedy, in the order given. The best spot depends on yes/no obstacles, so the
 * slightest change can put it on the other side of the circle. A label found in
 * `previous`, the drawing shown just before, therefore keeps its place on its
 * circle until something runs into it, and only then looks for the best spot.
 */
export function placeLabels(requests: LabelRequest[], obstacles: LabelObstacles, previous: readonly GuideItem[] = []): PlacedLabel[] {
  const before = spotsIn(previous);
  const placed = new Map<LabelRequest, Seat>();
  const taken: Box[] = [];
  const settle = (request: LabelRequest, seat: Seat) => {
    placed.set(request, seat);
    taken.push(seat.box);
  };
  const isFree = ({ box }: Seat) => !taken.some((other) => boxesOverlap(box, other, CLEAR));

  // A circle that stands still keeps its label ahead of one on the move, and both ahead of a new one.
  const rank = ({ circle: { id, cx, cy, r } }: LabelRequest) => {
    const was = before.get(id)?.circle;
    if (!was) return 2;
    return Math.hypot(cx - was.cx, cy - was.cy) + Math.abs(r - was.r) < 0.5 ? 0 : 1;
  };
  const waiting: { request: LabelRequest; old: Seat | null; mess: number }[] = [];
  for (const request of [...requests].sort((a, b) => rank(a) - rank(b))) {
    const spot = before.get(request.circle.id)?.spot;
    const seat = spot ? seatAt(request, spot) : null;
    const old = seat && isFree(seat) ? seat : null;
    const mess = old ? clutter(old, request.circle, obstacles, HELD) : 0;
    if (old && mess === 0) settle(request, old);
    else waiting.push({ request, old, mess });
  }
  waiting.forEach(({ request, old, mess }, i) => {
    // The others may yet have to stay where they are, so their places are not up for grabs.
    const reserved = waiting.slice(i + 1).flatMap((w) => (w.old ? [w.old.box] : []));
    const messAt = (seat: Seat) => clutter(seat, request.circle, obstacles, CLEAR);
    let seat = findSeat(request, obstacles, [...taken, ...reserved], CLEAR);
    if (!seat && reserved.length > 0) seat = findSeat(request, obstacles, taken, CLEAR);
    if (old && isFree(old) && (!seat || mess - messAt(seat) < WORTH)) seat = old;
    else if (seat && before.size > 0) {
      const roomy = findSeat(request, obstacles, [...taken, ...reserved], ROOMY);
      if (roomy && messAt(roomy) <= messAt(seat)) seat = roomy;
    }
    if (seat) settle(request, seat);
  });
  return requests.flatMap((request) => {
    const seat = placed.get(request);
    return seat ? [labelAt(request, seat)] : [];
  });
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
