/** Splits a traced path into the fewest arcs and straight lines that explain it. */
import { Moments } from "./circle-fit";
import { clamp, signedAngle } from "./geometry";
import type { Pt } from "./types";

/** A path resampled to even steps. */
export interface Course {
  xs: Float64Array;
  ys: Float64Array;
  /** Number of distinct samples. A closed course is stored twice over, so stretches may run past `n`. */
  n: number;
  /** Distance between samples. */
  step: number;
  closed: boolean;
}

export interface Limits {
  /** Accepted distance between outline and shape. */
  tolerance: number;
  /** The same as a share of a stretch's length, which is what counts for short ones. */
  slack: number;
  /** Distance either side of a breakpoint that is not held against the shapes: corners arrive rounded. */
  trim: number;
  /** Length over which an average error of `tolerance` costs as much as one more shape. */
  patience: number;
  /** Below this turn a mirrored outline crosses its axis smoothly. */
  smoothAngle: number;
  /** Curves tighter than this are corners that the pen or the pixels have blunted. */
  grain: number;
}

export type PieceShape =
  | { kind: "circle"; cx: number; cy: number; r: number }
  | { kind: "line"; angle: number; offset: number };

/** Samples [from, to] of a course, explained by one shape travelled in direction `dir`. */
export interface Piece {
  from: number;
  to: number;
  /** Samples at either end that belong to a blunted corner rather than to the shape. */
  lead: number;
  tail: number;
  shape: PieceShape;
  dir: 1 | -1;
  /** The piece straddles the mirror axis at this end and is centred on it. */
  onAxis?: "start" | "end";
}

const LINE_PRICE = 0.75;
/** A line this short says little more than an arc does, and must not flatten small roundings. */
const SHORT_LINE_PRICE = 0.98;
const ARC_PRICE = 1;
const BLUNT_PRICE = 0.3;
const MOST_CANDIDATES = 560;

export function makeCourse(points: Pt[], closed: boolean, step: number): Course {
  const count = points.length;
  const total = closed ? count : count - 1;
  const at = new Float64Array(total + 1);
  for (let i = 0; i < total; i++) {
    const a = points[i];
    const b = points[(i + 1) % count];
    at[i + 1] = at[i] + Math.hypot(b.x - a.x, b.y - a.y);
  }
  const length = at[total];
  const intervals = Math.max(closed ? 12 : 4, Math.round(length / step));
  const n = closed ? intervals : intervals + 1;
  const size = closed ? n * 2 : n;
  const xs = new Float64Array(size);
  const ys = new Float64Array(size);
  let i = 0;
  for (let k = 0; k < n; k++) {
    const s = (length * k) / intervals;
    while (i < total - 1 && at[i + 1] < s) i++;
    const gap = at[i + 1] - at[i];
    const t = gap > 0 ? clamp((s - at[i]) / gap, 0, 1) : 0;
    const a = points[i];
    const b = points[(i + 1) % count];
    xs[k] = a.x + (b.x - a.x) * t;
    ys[k] = a.y + (b.y - a.y) * t;
  }
  if (closed) {
    xs.copyWithin(n, 0, n);
    ys.copyWithin(n, 0, n);
  }
  return { xs, ys, n, step: length / intervals, closed };
}

/** What lies at the ends of an open course that is half of a mirrored one. */
export interface AxisEnds {
  x: number;
  start: boolean;
  end: boolean;
}

interface Choice {
  cost: number;
  shape: PieceShape;
  dir: 1 | -1;
  onAxis: boolean;
}

/** Prices any stretch of a course as one arc or one line. */
class Pricer {
  private readonly moments: Moments;
  private readonly trim: number;
  /** Mean squared error of the better shape in the last call, for pruning. */
  lastError = 0;

  private readonly course: Course;
  private readonly limits: Limits;
  private readonly axis?: AxisEnds;

  constructor(course: Course, limits: Limits, axis?: AxisEnds) {
    this.course = course;
    this.limits = limits;
    this.axis = axis;
    this.moments = new Moments(course.xs, course.ys, axis?.x);
    this.trim = Math.round(limits.trim / course.step);
  }

  /** Cheapest explanation of samples [i, j], or null when it cannot beat `budget`. */
  price(i: number, j: number, budget = Infinity): Choice | null {
    const { course, axis } = this;
    const last = course.n - 1;
    const atStart = !course.closed && i === 0;
    const atEnd = !course.closed && j === last;
    const trim = Math.min(this.trim, Math.floor((j - i) * 0.25));
    const plainStart = atStart && !axis?.start;
    const plainEnd = atEnd && !axis?.end;
    this.lastError = Infinity;
    let best = this.pick(i + (plainStart ? 0 : trim), j - (plainEnd ? 0 : trim), i, j, false, budget);
    const straddles = axis && ((atStart && axis.start) || (atEnd && axis.end));
    if (straddles) {
      if (best && this.meetsAxisSmoothly(best, atStart && axis.start ? i : j)) best = null;
      const from = atStart && axis.start ? i : i + trim;
      const to = atEnd && axis.end ? j : j - trim;
      const centred = this.pick(from, to, i, j, true, Math.min(budget, best?.cost ?? Infinity));
      if (centred) best = centred;
    }
    return best;
  }

  /** A shape running level into the axis would meet its own reflection smoothly, so it has to be centred instead. */
  private meetsAxisSmoothly(choice: Choice, at: number): boolean {
    const { xs, ys } = this.course;
    const { shape } = choice;
    const slope = shape.kind === "line" ? Math.cos(shape.angle) : (xs[at] - shape.cx) / Math.hypot(xs[at] - shape.cx, ys[at] - shape.cy);
    return Math.abs(slope) < Math.sin(this.limits.smoothAngle);
  }

  /**
   * Price of leaving samples [i, j] unexplained because they are the blunted tip
   * of a corner: the outline has to turn there faster than any deliberate curve.
   */
  blunt(i: number, j: number): number {
    const { course, limits, axis } = this;
    const end = course.n - 1;
    let from = i;
    let to = j;
    if (!course.closed) {
      if (i === 0 && !axis?.start) return Infinity;
      if (j === end && !axis?.end) return Infinity;
      // At the axis the other half of the tip is the reflection of this one.
      if (i === 0) from = -j;
      if (j === end) to = 2 * end - i;
    }
    const length = (to - from) * course.step;
    if (length > 2.6 * limits.grain) return Infinity;
    const window = Math.max(2, Math.round((0.8 * limits.grain) / course.step));
    const before = this.heading(from - window, from);
    const after = this.heading(to, to + window);
    const sign = Math.sign(signedAngle(after - before));
    // Each window sees the turn up to its middle, so take off what the curves beside the tip turn by themselves.
    const bend = Math.max(0, sign * signedAngle(before - this.heading(from - 2 * window, from - window)));
    const bow = Math.max(0, sign * signedAngle(this.heading(to + window, to + 2 * window) - after));
    const turn = Math.abs(signedAngle(after - before)) - (bend + bow) / 2;
    // A margin, because the ends of a true rounding pass for straight.
    if (turn < 0.6 || turn * limits.grain < length + 0.4 * window * course.step) return Infinity;
    // Continue both sides to where they would meet. Sides that hardly converge are a stroke's end, not a tip.
    const p = this.look(from);
    const q = this.look(to);
    const width = Math.hypot(q.x - p.x, q.y - p.y);
    if (turn > 3.05 || (width / 2) * Math.tan(turn / 2) > 1.2 * limits.grain) return Infinity;
    return BLUNT_PRICE + (0.1 * length) / limits.grain;
  }

  private heading(a: number, b: number): number {
    const p = this.look(a);
    const q = this.look(b);
    return Math.atan2(q.y - p.y, q.x - p.x);
  }

  /** Sample k, continued past the ends by wrapping round, reflecting about the axis, or standing still. */
  private look(k: number): Pt {
    const { course, axis } = this;
    const { xs, ys, n } = course;
    if (course.closed) {
      const i = ((k % n) + n) % n;
      return { x: xs[i], y: ys[i] };
    }
    const end = n - 1;
    const i = clamp(k < 0 ? -k : k > end ? 2 * end - k : k, 0, end);
    if (k < 0 && axis?.start) return { x: 2 * axis.x - xs[i], y: ys[i] };
    if (k > end && axis?.end) return { x: 2 * axis.x - xs[i], y: ys[i] };
    const j = clamp(k, 0, end);
    return { x: xs[j], y: ys[j] };
  }

  private pick(from: number, to: number, i: number, j: number, mirrored: boolean, budget: number): Choice | null {
    const { course, limits, moments } = this;
    const { xs, ys, step } = course;
    const count = moments.select(from, to + 1, mirrored);
    if (count < 2) return null;
    const length = (j - i) * step;
    const tolerance = Math.min(limits.tolerance, limits.slack * length);
    const spread = length / (limits.patience * limits.tolerance * limits.tolerance);
    const jump = Math.max(1, Math.floor((to - from) / 18));
    let best: Choice | null = null;

    const lineError = mirrored ? moments.levelLine().mse : moments.lineError();
    let least = budget;
    // The largest distance is at least the average one, which bounds the price from below for free.
    const floor = (mse: number) => penalty(Math.sqrt(mse) / tolerance) + mse * spread;
    const short = clamp(1.5 - length / (4 * limits.grain), 0, 1);
    const linePrice = LINE_PRICE + (SHORT_LINE_PRICE - LINE_PRICE) * short;
    if (linePrice + floor(lineError) < least) {
      const line = mirrored ? moments.levelLine() : moments.line();
      let worst = 0;
      for (let k = from; ; k = Math.min(k + jump, to)) {
        worst = Math.max(worst, Math.abs(xs[k] * line.nx + ys[k] * line.ny - line.offset));
        if (k === to) break;
      }
      const cost = linePrice + penalty(worst / tolerance) + lineError * spread;
      if (cost < least) {
        // Travel along the line's positive direction by choice of normal, so `dir` is always +1.
        const ahead = (xs[to] - xs[from]) * -line.ny + (ys[to] - ys[from]) * line.nx;
        const flip = ahead < 0 ? -1 : 1;
        best = {
          cost,
          shape: { kind: "line", angle: Math.atan2(line.ny * flip, line.nx * flip), offset: line.offset * flip },
          dir: 1,
          onAxis: mirrored,
        };
        least = cost;
      }
    }

    const arc = count >= 4 ? moments.circle() : null;
    const arcError = arc?.mse ?? Infinity;
    if (arc && ARC_PRICE + floor(arc.mse) < least) {
      let worst = 0;
      for (let k = from; ; k = Math.min(k + jump, to)) {
        const dx = xs[k] - arc.cx;
        const dy = ys[k] - arc.cy;
        worst = Math.max(worst, Math.abs(Math.sqrt(dx * dx + dy * dy) - arc.r));
        if (k === to) break;
      }
      // Very flat arcs are awkward to draw with, so they have to earn their place.
      const flat = 0.25 * Math.max(0, Math.log2(arc.r / 1000));
      const cost = ARC_PRICE + flat + arc.mse * spread + penalty(worst / tolerance);
      if (cost < least) {
        const sweep = this.sweep(arc, from, to, jump);
        const travelled = (to - from) * step;
        // The points have to run along the circle, not just lie on it.
        const honest = Math.abs(Math.abs(sweep) * arc.r - travelled) < 0.2 * travelled + 2 * tolerance;
        if (honest && Math.abs(sweep) < 6.2) {
          best = { cost, shape: { kind: "circle", cx: arc.cx, cy: arc.cy, r: arc.r }, dir: sweep >= 0 ? 1 : -1, onAxis: mirrored };
        }
      }
    }
    this.lastError = Math.min(this.lastError, lineError, arcError);
    return best;
  }

  /** Signed angle travelled about the circle's centre. */
  private sweep({ cx, cy }: { cx: number; cy: number }, from: number, to: number, jump: number): number {
    const { xs, ys } = this.course;
    let total = 0;
    let x = xs[from] - cx;
    let y = ys[from] - cy;
    for (let k = from; k < to; ) {
      k = Math.min(k + jump, to);
      const nx = xs[k] - cx;
      const ny = ys[k] - cy;
      total += Math.atan2(x * ny - y * nx, x * nx + y * ny);
      x = nx;
      y = ny;
    }
    return total;
  }
}

/** Nearly free inside the tolerance, dearer than an extra shape soon after it. */
const penalty = (u: number) => 0.2 * u * u + (u > 1 ? 9 * (u - 1) : 0);

/** Consecutive stretches of a course: breakpoints, and for each stretch whether it is a blunted corner. */
interface Cuts {
  at: number[];
  blunt: boolean[];
}

const spacing = (course: Course, limits: Limits) => Math.max(1, Math.ceil(course.n / MOST_CANDIDATES), Math.round((0.75 * limits.trim) / course.step));

/** Dynamic programme over breakpoints [0 .. last] of an open course, or of a closed one opened at `origin`. */
function cheapest(course: Course, pricer: Pricer, origin: number, limits: Limits): Cuts {
  const last = course.closed ? course.n : course.n - 1;
  const every = spacing(course, limits);
  const marks: number[] = [];
  for (let k = 0; k < last; k += every) marks.push(k);
  if (marks.length > 1 && last - marks[marks.length - 1] < every / 2) marks.pop();
  marks.push(last);
  const m = marks.length;
  /** Cheapest way to explain everything up to a mark, ending with a shape, and ending with either. */
  const shaped = new Float64Array(m).fill(Infinity);
  const any = new Float64Array(m).fill(Infinity);
  const back = new Int32Array(m);
  const skip = new Int32Array(m).fill(-1);
  shaped[0] = any[0] = 0;
  const shortest = Math.max(3, Math.round((limits.trim * 1.5) / course.step));
  const hopeless = (2.5 * limits.tolerance) ** 2;
  const reach = Math.ceil((2.6 * limits.grain) / (course.step * every));
  for (let j = 1; j < m; j++) {
    let misses = 0;
    for (let i = j - 1; i >= 0; i--) {
      if (marks[j] - marks[i] < shortest || !Number.isFinite(any[i])) continue;
      // One shape cannot close on itself with a corner; whole circles are recognised elsewhere.
      if (course.closed && i === 0 && j === m - 1) continue;
      const choice = pricer.price(origin + marks[i], origin + marks[j], shaped[j] - any[i]);
      if (choice && any[i] + choice.cost < shaped[j]) {
        shaped[j] = any[i] + choice.cost;
        back[j] = i;
      }
      misses = pricer.lastError > hopeless ? misses + 1 : 0;
      if (misses > 12) break;
    }
    any[j] = shaped[j];
    for (let i = Math.max(0, j - reach); i < j; i++) {
      const cost = shaped[i] + pricer.blunt(origin + marks[i], origin + marks[j]);
      if (cost < any[j]) {
        any[j] = cost;
        skip[j] = i;
      }
    }
  }
  const at: number[] = [origin + last];
  const blunt: boolean[] = [];
  if (!Number.isFinite(any[m - 1])) return { at: [origin, origin + last], blunt: [false] };
  for (let j = m - 1; j > 0; ) {
    if (skip[j] >= 0) {
      j = skip[j];
      at.push(origin + marks[j]);
      blunt.push(true);
      if (j === 0) break;
    }
    j = back[j];
    at.push(origin + marks[j]);
    blunt.push(false);
  }
  return { at: at.reverse(), blunt: blunt.reverse() };
}

/** Nudge breakpoints sample by sample. */
function polish(cuts: Cuts, pricer: Pricer, course: Course, limits: Limits): Cuts {
  const at = [...cuts.at];
  const { blunt } = cuts;
  const count = blunt.length;
  const cost = (a: number, b: number, k: number) => {
    if (blunt[k]) return b > a ? pricer.blunt(a, b) : Infinity;
    return b - a < 3 ? Infinity : (pricer.price(a, b)?.cost ?? Infinity);
  };
  for (let sweep = 0; sweep < 3; sweep++) {
    let moved = false;
    for (let k = course.closed ? 0 : 1; k < count; k++) {
      const before = k === 0 ? at[count - 1] - course.n : at[k - 1];
      const after = at[k + 1];
      // Keep every stretch inside the doubled arrays.
      const lift = before < 0 ? course.n : 0;
      const drop = after > 2 * course.n - 1 ? course.n : 0;
      const total = (to: number) => cost(before + lift, to + lift, k === 0 ? count - 1 : k - 1) + cost(to - drop, after - drop, k);
      let now = total(at[k]);
      for (let by = spacing(course, limits) * 2; by >= 1; by = Math.floor(by / 2)) {
        for (const to of [at[k] - by, at[k] + by]) {
          if (to <= before || to >= after || to < 0 || (k === 0 && to >= course.n)) continue;
          const then = total(to);
          if (then < now - 1e-9) {
            now = then;
            at[k] = to;
            moved = true;
          }
        }
      }
      if (k === 0) at[count] = at[0] + course.n;
    }
    if (!moved) break;
  }
  return { at, blunt };
}

/** Stretches as shapes. Blunted corners are shared out between the shapes either side. */
function toPieces({ at, blunt }: Cuts, pricer: Pricer, course: Course): Piece[] | null {
  const pieces: Piece[] = [];
  const count = blunt.length;
  for (let k = 0; k < count; k++) {
    if (blunt[k]) continue;
    const choice = pricer.price(at[k], at[k + 1]);
    if (!choice) return null;
    const wide = (b: number) => (blunt[b] ? at[b + 1] - at[b] : 0);
    const before = wide((k - 1 + count) % count);
    const after = wide((k + 1) % count);
    // Only a tip on the mirror axis comes first or last on an open course; its other half is a reflection.
    const lead = !course.closed && k < 2 ? (k === 0 ? 0 : before) : Math.round(before / 2);
    const tail = !course.closed && k > count - 3 ? (k === count - 1 ? 0 : after) : after - Math.round(after / 2);
    pieces.push({
      from: at[k] - lead,
      to: at[k + 1] + tail,
      lead,
      tail,
      shape: choice.shape,
      dir: choice.dir,
      ...(choice.onAxis ? { onAxis: k === 0 ? ("start" as const) : ("end" as const) } : {}),
    });
  }
  return pieces;
}

/** How abruptly the outline changes between two pieces: a corner beats any change of curvature. */
function abruptness(a: Piece, b: Piece, p: Pt): number {
  const heading = ({ shape, dir }: Piece) =>
    shape.kind === "line" ? shape.angle + Math.PI / 2 : Math.atan2(p.y - shape.cy, p.x - shape.cx) + (dir * Math.PI) / 2;
  const bend = ({ shape, dir }: Piece) => (shape.kind === "line" ? 0 : dir / shape.r);
  return Math.abs(signedAngle(heading(a) - heading(b))) + 10 * Math.abs(bend(a) - bend(b));
}

/** Fewest pieces that explain the course. A closed course gives the same answer wherever it starts. */
export function segmentCourse(course: Course, limits: Limits, axis?: AxisEnds): Piece[] | null {
  const pricer = new Pricer(course, limits, axis);
  let cuts = polish(cheapest(course, pricer, 0, limits), pricer, course, limits);
  if (!course.closed) return toPieces(cuts, pricer, course);
  // The first pass was forced to break at sample 0. Open the loop at its clearest breakpoint and go again.
  for (let pass = 0; pass < 2; pass++) {
    const pieces = toPieces(cuts, pricer, course);
    if (!pieces || pieces.length === 0) return null;
    let origin = 0;
    let most = -1;
    pieces.forEach((piece, k) => {
      const next = pieces[(k + 1) % pieces.length];
      const at = (next.from + next.lead) % course.n;
      const here = abruptness(piece, next, { x: course.xs[at], y: course.ys[at] });
      if (here > most) {
        most = here;
        origin = at;
      }
    });
    if (pass > 0 && origin === cuts.at[0]) break;
    cuts = polish(cheapest(course, pricer, origin, limits), pricer, course, limits);
  }
  return toPieces(cuts, pricer, course);
}
