/** Splits a traced path into the fewest arcs and straight lines that explain it. */
import { Moments } from "./circle-fit";
import { clamp, dist, distanceToShape, intersect, midpoint, nearestOnShape, signedAngle, tangentAt } from "./geometry";
import { mirrorShape } from "./solver";
import type { Pt, Shape } from "./types";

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
  /** Distance the upload's pixels cannot tell, which a shape is never blamed for. */
  blur: number;
  /** Distance either side of a breakpoint that is not held against the shapes: corners arrive rounded. */
  trim: number;
  /** Length over which an average error of `tolerance` costs as much as one more shape. */
  patience: number;
  /** Below this turn a mirrored outline crosses its axis smoothly. */
  smoothAngle: number;
  /** Curves tighter than this are corners that the pen or the pixels have blunted. */
  grain: number;
  /** Outline to look at on either side to tell that it turns on the spot. 0 when no corner can be trusted to be one. */
  bite: number;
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
/** For an arc that glosses over a corner of the outline, however small: a square end is no round one. */
const CORNER_PRICE = 1;
const BLUNT_PRICE = 0.3;
/** For every grain by which a completed corner reaches further than the usual one and a half. */
const TIP_PRICE = 2;
const MOST_CANDIDATES = 560;
/** Turn in excess of its surroundings that makes a spot on the outline a corner. */
const SHARP = 0.5;
/** Corners nearer together than this many times the outline looked at to find one, on average, are noise. */
const CROWDED = 4;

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

/**
 * Whether two sides end a stroke instead of closing up in a tip. They run back past each other,
 * and `inside`, their distance at the other end of the shorter one, is much the same.
 */
export function isStrokeEnd(before: Side, after: Side, inside: number, { grain, tolerance }: Limits): boolean {
  const opposed = before.along.x * after.along.x + before.along.y * after.along.y < -0.7;
  const width = dist(before.at, after.at);
  return opposed && inside < 1.5 * width + 2 * tolerance && tipLength(before, after, tolerance) > 2 * grain;
}

interface Choice {
  cost: number;
  shape: PieceShape;
  dir: 1 | -1;
  onAxis: boolean;
}

/** One side of a corner: the spot on the shape nearest the outline, and the way the outline runs there. */
export interface Side {
  shape: Shape;
  at: Pt;
  along: Pt;
}

export function sideAt(shape: PieceShape, dir: 1 | -1, p: Pt): Side {
  const whole = { ...shape, id: "" } as Shape;
  return { shape: whole, at: nearestOnShape(whole, p), along: tangentAt(whole, dir, p) };
}

/** How far off the two sides of a corner meet when they are continued. Infinity for sides that never do, like those of a stroke. */
export function tipLength(before: Side, after: Side, slack: number): number {
  const [a, b] = [before.along, after.along];
  const [p, q] = [before.at, after.at];
  const meets = intersect(before.shape, after.shape);
  // Curves can just miss each other where the straight continuation of their ends meets.
  const cross = a.x * b.y - a.y * b.x;
  if (Math.abs(cross) > 1e-9) {
    const t = ((q.x - p.x) * b.y - (q.y - p.y) * b.x) / cross;
    meets.push({ x: p.x + t * a.x, y: p.y + t * a.y });
  }
  const ahead = (m: Pt) => (m.x - p.x) * a.x + (m.y - p.y) * a.y > -slack && (m.x - q.x) * b.x + (m.y - q.y) * b.y < slack;
  return meets.reduce((least, m) => (ahead(m) ? Math.min(least, dist(m, midpoint(p, q))) : least), Infinity);
}

/** Prices any stretch of a course as one arc or one line. */
class Pricer {
  private readonly moments: Moments;
  private readonly trim: number;
  readonly corners: number[];
  /** Corners before each sample. */
  private readonly passed: Uint16Array;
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
    this.corners = corners(course, limits);
    this.passed = new Uint16Array(course.xs.length + 1);
    const sharp = new Set(this.corners);
    for (let k = 0; k < course.xs.length; k++) this.passed[k + 1] = this.passed[k] + (sharp.has(k % course.n) ? 1 : 0);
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
    // A flat end has a corner on either side; a blunted tip is a single one. The shapes beside it may have hidden theirs in what is trimmed.
    if (this.cornersIn(i - this.trim, j + this.trim) > 1) return Infinity;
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

  /**
   * What it costs on top to complete the corner that `before` and `after` leave open between samples i and j.
   * Unlike the outline right beside a gap, the shapes tell a tip from the square end of a thin stroke, whose sides never meet.
   */
  completion(before: Choice | null, i: number, j: number, after: Choice | null): number {
    // On the axis the missing side is the reflection of the other one.
    const from = this.side(before, i) ?? this.reflect(this.side(after, j));
    const to = this.side(after, j) ?? this.reflect(this.side(before, i));
    if (!from || !to) return 0;
    return TIP_PRICE * Math.max(0, tipLength(from, to, this.limits.tolerance) / this.limits.grain - 1.5);
  }

  /**
   * The end of a thin stroke between two shapes that were left to hand over somewhere along it.
   * It is shorter than the outline that is allowed to go astray at a corner, so nothing else stands up for it.
   */
  strokeEnd(before: Piece | null, after: Piece | null): Piece | null {
    const { limits, axis } = this;
    // The loose end of a mirrored line has no other side to go across to.
    if ((!before && !axis?.start) || (!after && !axis?.end)) return null;
    const at = before ? before.to : after!.from;
    const a = this.side(before, at) ?? this.reflect(this.side(after, at));
    const b = this.side(after, at) ?? this.reflect(this.side(before, at));
    if (!a || !b) return null;
    const back = Math.min(...[before, after].map((side) => (side ? side.to - side.from : Infinity)));
    const inner = this.look(before ? at - back : at + back);
    const inside = before && after ? distanceToShape(after.shape as Shape, inner) : 2 * Math.abs(inner.x - this.axis!.x);
    if (!isStrokeEnd(a, b, inside, limits)) return null;
    const width = dist(a.at, b.at);
    if (width < 0.5 * limits.tolerance) return null;
    // Out along the stroke, and across it from one side to the other.
    const out = { x: a.along.x - b.along.x, y: a.along.y - b.along.y };
    const size = Math.hypot(out.x, out.y);
    const way = Math.sign(out.x * (b.at.y - a.at.y) - out.y * (b.at.x - a.at.x));
    const across = { x: (-out.y * way) / size, y: (out.x * way) / size };
    const astray = (piece: Piece, k: number) => distanceToShape(piece.shape as Shape, this.look(k)) > 0.2 * width;
    let from = at;
    let to = at;
    if (before) while (from > before.from + 2 && (from === at || astray(before, from))) from--;
    if (after) while (to < after.to - 2 && (to === at || astray(after, to))) to++;
    const reach = (k: number) => (this.look(k).x * out.x + this.look(k).y * out.y) / size;
    let tip = at;
    for (let k = from; k <= to; k++) if (reach(k) > reach(tip)) tip = k;
    const p = this.look(tip);
    const angle = Math.atan2(-across.x, across.y);
    const shape: PieceShape = { kind: "line", angle, offset: p.x * Math.cos(angle) + p.y * Math.sin(angle) };
    return { from, to, lead: 0, tail: 0, shape, dir: 1, ...(before && after ? {} : { onAxis: before ? ("end" as const) : ("start" as const) }) };
  }

  private side(of: { shape: PieceShape; dir: 1 | -1 } | null, k: number): Side | null {
    return of && sideAt(of.shape, of.dir, this.look(k));
  }

  private reflect(side: Side | null): Side | null {
    const { axis } = this;
    if (!axis || !side) return null;
    const { shape, at, along } = side;
    return { shape: mirrorShape(shape, axis.x), at: { x: 2 * axis.x - at.x, y: at.y }, along: { x: along.x, y: -along.y } };
  }

  /** Sharp corners of the outline among samples a to b. */
  private cornersIn(a: number, b: number): number {
    const lift = a < 0 && this.course.closed ? this.course.n : 0;
    const end = this.passed.length - 1;
    return this.passed[Math.min(b + lift + 1, end)] - this.passed[Math.max(a + lift, 0)];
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
    const tolerance = Math.min(limits.tolerance, Math.max(limits.slack * length, limits.blur));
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
      const cost = ARC_PRICE + flat + arc.mse * spread + penalty(worst / tolerance) + CORNER_PRICE * this.cornersIn(from + 1, to - 1);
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

/** Samples where the outline turns on the spot, which a tight curve does not: that turns as much a little further on. */
function corners({ xs, ys, n, step, closed }: Course, { bite }: Limits): number[] {
  const h = Math.round(bite / step);
  if (h < 2 || n < 4 * h) return [];
  const turns = Float64Array.from({ length: n }, (_, k) => {
    if (!closed && (k < h || k >= n - h)) return 0;
    const i = k < h ? k + n : k;
    return signedAngle(Math.atan2(ys[i + h] - ys[i], xs[i + h] - xs[i]) - Math.atan2(ys[i] - ys[i - h], xs[i] - xs[i - h]));
  });
  const found: number[] = [];
  turns.forEach((turn, k) => {
    const here = Math.abs(turn);
    if (here < SHARP) return;
    const beside = (by: number) => Math.max(0, turns[(k + by + n) % n] * Math.sign(turn));
    if (here - (beside(h) + beside(-h)) / 2 < SHARP) return;
    for (let by = 1; by <= h; by++) if (beside(by) > here || beside(-by) >= here) return;
    found.push(k);
  });
  // An outline that turns everywhere is a shaky one.
  return found.length * CROWDED * h > n ? [] : found;
}

const spacing = (course: Course, limits: Limits) => Math.max(1, Math.ceil(course.n / MOST_CANDIDATES), Math.round((0.75 * limits.trim) / course.step));

/** Dynamic programme over breakpoints [0 .. last] of an open course, or of a closed one opened at `origin`. */
function cheapest(course: Course, pricer: Pricer, origin: number, limits: Limits): Cuts {
  const last = course.closed ? course.n : course.n - 1;
  const every = spacing(course, limits);
  const marks = pricer.corners.map((k) => (k - origin + course.n) % course.n).filter((k) => k > 0 && k < last);
  for (let k = 0; k < last - every / 2 || k === 0; k += every) marks.push(k);
  marks.push(last);
  marks.sort((a, b) => a - b);
  // The short end of a thin stroke would fall between marks that are evenly spread, so corners have their own.
  marks.splice(0, marks.length, ...marks.filter((k, i) => k !== marks[i - 1]));
  const m = marks.length;
  /** Cheapest way to explain everything up to a mark, ending with a shape, and ending with a blunted corner after one. */
  const shaped = new Float64Array(m).fill(Infinity);
  const tipped = new Float64Array(m).fill(Infinity);
  /** The shape that ends at a mark, the mark it starts from, and whether a blunted corner comes before it. */
  const shapes = new Array<Choice | null>(m).fill(null);
  const back = new Int32Array(m);
  const afterTip = new Uint8Array(m);
  /** Where the blunted corner that ends at a mark starts. */
  const skip = new Int32Array(m).fill(-1);
  shaped[0] = 0;
  const shortest = Math.max(3, Math.round((limits.trim * 1.5) / course.step));
  const hopeless = (2.5 * limits.tolerance) ** 2;
  const reach = (2.6 * limits.grain) / course.step + every;
  for (let j = 1; j < m; j++) {
    let misses = 0;
    for (let i = j - 1; i >= 0; i--) {
      const before = Math.min(shaped[i], tipped[i]);
      if (marks[j] - marks[i] < shortest || !Number.isFinite(before)) continue;
      // One shape cannot close on itself with a corner; whole circles are recognised elsewhere.
      if (course.closed && i === 0 && j === m - 1) continue;
      const choice = pricer.price(origin + marks[i], origin + marks[j], shaped[j] - before);
      if (choice) {
        const completed = tipped[i] < shaped[i] ? tipped[i] + pricer.completion(shapes[skip[i]], origin + marks[skip[i]], origin + marks[i], choice) : Infinity;
        const tip = completed < shaped[i];
        const cost = (tip ? completed : shaped[i]) + choice.cost;
        if (cost < shaped[j]) {
          shaped[j] = cost;
          shapes[j] = choice;
          back[j] = i;
          afterTip[j] = tip ? 1 : 0;
        }
      }
      misses = pricer.lastError > hopeless ? misses + 1 : 0;
      if (misses > 12) break;
    }
    // A closed course opens where a shape starts, so a corner may end it but not begin it.
    for (let i = j - 1; i >= (course.closed ? 1 : 0) && marks[j] - marks[i] <= reach; i--) {
      const cost = shaped[i] + pricer.blunt(origin + marks[i], origin + marks[j]);
      if (cost < tipped[j]) {
        tipped[j] = cost;
        skip[j] = i;
      }
    }
  }
  const end = m - 1;
  if (!Number.isFinite(Math.min(shaped[end], tipped[end]))) return { at: [origin, origin + last], blunt: [false] };
  let tip = false;
  if (tipped[end] < shaped[end]) {
    let first: Choice | null = null;
    if (course.closed) for (let j = skip[end]; j > 0; j = afterTip[j] ? skip[back[j]] : back[j]) first = shapes[j];
    tip = !Number.isFinite(shaped[end]) || tipped[end] + pricer.completion(shapes[skip[end]], origin + marks[skip[end]], origin + marks[end], first) < shaped[end];
  }
  const at: number[] = [origin + last];
  const blunt: boolean[] = [];
  for (let j = end; j > 0; ) {
    if (tip) {
      j = skip[j];
      at.push(origin + marks[j]);
      blunt.push(true);
      if (j === 0) break;
    }
    tip = afterTip[j] === 1;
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
  return withEnds(pieces, pricer, course);
}

/** Close strokes whose sides were joined up directly. */
function withEnds(pieces: Piece[], pricer: Pricer, { closed, n }: Course): Piece[] {
  const out: Piece[] = [];
  const last = pieces.length - 1;
  if (last < 0) return pieces;
  if (!closed && !pieces[0].onAxis) {
    const end = pricer.strokeEnd(null, pieces[0]);
    if (end) {
      out.push(end);
      pieces[0] = { ...pieces[0], from: end.to, lead: 0 };
    }
  }
  pieces.forEach((piece, k) => {
    const wraps = k === last;
    const next = wraps ? out[0] : pieces[k + 1];
    let end: Piece | null = null;
    if (!wraps) end = pricer.strokeEnd(piece, next);
    else if (!closed) end = piece.onAxis ? null : pricer.strokeEnd(piece, null);
    else if (last > 0) end = pricer.strokeEnd(piece, { ...next, from: next.from + n, to: next.to + n });
    if (!end) {
      out.push(piece);
      return;
    }
    out.push({ ...piece, to: end.from, tail: 0 }, end);
    if (!wraps) pieces[k + 1] = { ...next, from: end.to, lead: 0 };
    else if (closed) out[0] = { ...next, from: end.to - n, lead: 0 };
  });
  return out;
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
