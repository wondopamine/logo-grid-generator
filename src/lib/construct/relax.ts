/**
 * The least-squares engine under fitting and editing.
 *
 * Shapes are pulled towards targets (outline points, or their current values)
 * while tangency and other relations are enforced exactly. Every pull concerns
 * one shape only, so its curvature matrix is a 3 x 3 block, and the relations
 * are solved through their (small) Schur complement. Relations may be redundant.
 */
import { clamp } from "./geometry";
import type { CircleShape, LineShape, Shape } from "./types";

/** Outline points a shape should pass through; `weight` applies to each point. */
export interface PointPull {
  points: Float64Array;
  weight: number;
}

/** Quadratic pull towards given values. For lines `a` is the angle and `b` the offset at the pivot. */
export interface ValuePull {
  value: Shape;
  /** Circle: centre x. Line: direction. */
  a: number;
  /** Circle: centre y. Line: offset. */
  b: number;
  /** Circle: radius. */
  c: number;
}

export type Relation =
  | { type: "tangent"; a: string; da: 1 | -1; b: string; db: 1 | -1 }
  /** Two circles touching at a prescribed normal: one row per axis, `n` is the normal's component. Linear, so always solvable. */
  | { type: "touch"; a: string; da: 1 | -1; b: string; db: 1 | -1; axis: 0 | 1; n: number }
  | { type: "cross"; a: string; b: string }
  | { type: "equal-radius" | "same-x" | "same-y"; a: string; b: string };

export interface RelaxProblem {
  shapes: Record<string, Shape>;
  /** Which values may move. Circle: x, y, r. Line: angle, offset. Missing = nothing. */
  free: Record<string, [boolean, boolean, boolean]>;
  mirrorX: number | null;
  pairs: [string, string][];
  relations: Relation[];
  points?: Record<string, PointPull[]>;
  values?: Record<string, ValuePull[]>;
  /** Where along a line its offset is measured, and half the length that matters. */
  spans?: Record<string, { x: number; y: number; half: number }>;
  maxIterations?: number;
  /** Stop once steps are smaller than this; what is left is only closing the joints. */
  precision?: number;
}

export interface RelaxResult {
  shapes: Record<string, Shape>;
  /** Worst violation of any relation, in artboard units. */
  gap: number;
}

/** Crossing shapes stay at least this far from merely touching. */
const CROSS_MARGIN = 0.02;
const CLOSED = 1e-9;

interface Row {
  /** Shape indices and the gradient over their raw values. */
  s0: number;
  s1: number;
  g: Float64Array;
  value: number;
  inequality: boolean;
}

interface Block {
  owner: number;
  twin: number;
  /** Raw value index of each free variable, and its sign in the twin. */
  vars: number[];
  twinSign: number[];
}

export function relax(problem: RelaxProblem): RelaxResult {
  const engine = new Engine(problem);
  return engine.run(problem.maxIterations ?? 60, problem.precision ?? 1e-6);
}

class Engine {
  private readonly ids: string[];
  private readonly index = new Map<string, number>();
  private readonly source: Shape[];
  private readonly isLine: boolean[];
  /** Raw values: circle cx, cy, r; line angle * half, offset at pivot, unused. */
  private raw: Float64Array;
  private readonly pivot: { x: number; y: number; half: number }[];
  private readonly blocks: Block[] = [];
  private readonly blockOf: Int32Array;
  private readonly rows: Row[] = [];
  private readonly relations: Relation[];
  /** Which way round two touching circles sit; fixed so the contact cannot jump across. */
  private readonly side: number[] = [];
  private readonly points: PointPull[][];
  private readonly values: { target: Float64Array; w: [number, number, number] }[][];
  /** Per block: 3 x 3 curvature, its inverse and the gradient. */
  private h: Float64Array;
  private readonly inv: Float64Array;
  private grad: Float64Array;

  constructor(problem: RelaxProblem) {
    this.ids = Object.keys(problem.shapes);
    this.ids.forEach((id, i) => this.index.set(id, i));
    this.source = this.ids.map((id) => problem.shapes[id]);
    this.isLine = this.source.map((s) => s.kind === "line");
    this.pivot = this.ids.map((id) => {
      const span = problem.spans?.[id];
      return { x: span?.x ?? 500, y: span?.y ?? 500, half: Math.max(span?.half ?? 100, 4) };
    });
    this.blockOf = new Int32Array(this.ids.length).fill(-1);
    this.buildBlocks(problem);
    this.raw = new Float64Array(this.ids.length * 3);
    this.source.forEach((s, i) => this.write(this.raw, i, s));
    this.points = this.ids.map((id) => problem.points?.[id] ?? []);
    this.values = this.ids.map((id, i) =>
      (problem.values?.[id] ?? []).map((pull) => {
        const target = new Float64Array(3);
        this.write(target, 0, pull.value, i);
        return { target, w: [pull.a, pull.b, pull.c] as [number, number, number] };
      }),
    );
    // Relations between shapes that cannot move are checked at the end but never solved for.
    this.relations = problem.relations;
    for (const rel of this.relations) {
      this.side.push(rel.type === "tangent" ? this.sideOf(rel) : 0);
    }
    this.h = new Float64Array(this.blocks.length * 9);
    this.inv = new Float64Array(this.blocks.length * 9);
    this.grad = new Float64Array(this.blocks.length * 3);
  }

  private buildBlocks(problem: RelaxProblem) {
    const { mirrorX } = problem;
    const twins = new Map<string, string>();
    if (mirrorX !== null) {
      for (const [a, b] of problem.pairs) {
        twins.set(a, b);
        twins.set(b, a);
      }
    }
    const none: [boolean, boolean, boolean] = [false, false, false];
    this.ids.forEach((id, i) => {
      if (this.blockOf[i] >= 0) return;
      const twinId = twins.get(id);
      const twin = twinId !== undefined && twinId !== id ? (this.index.get(twinId) ?? -1) : -1;
      let free = problem.free[id] ?? none;
      if (twin >= 0) {
        const other = problem.free[twinId!] ?? none;
        free = [free[0] && other[0], free[1] && other[1], free[2] && other[2]];
        if (this.isLine[i]) {
          const p = this.pivot[i];
          this.pivot[twin] = { x: 2 * mirrorX! - p.x, y: p.y, half: p.half };
        }
      } else if (twinId === id) {
        // Centred on the axis: a circle keeps its x, a level line its angle, an upright one everything.
        const level = this.isLine[i] && Math.abs(Math.sin((this.source[i] as LineShape).angle)) > 0.5;
        free = this.isLine[i] ? [false, free[1] && level, false] : [false, free[1], free[2]];
      }
      const vars = [0, 1, 2].filter((v) => free[v] && !(this.isLine[i] && v === 2));
      if (vars.length === 0) return;
      const block = this.blocks.length;
      this.blocks.push({ owner: i, twin, vars, twinSign: vars.map((v) => (v === 0 ? -1 : 1)) });
      this.blockOf[i] = block;
      if (twin >= 0) this.blockOf[twin] = block;
    });
  }

  private write(raw: Float64Array, slot: number, s: Shape, pivotOf = slot) {
    if (s.kind === "circle") {
      raw[slot * 3] = s.cx;
      raw[slot * 3 + 1] = s.cy;
      raw[slot * 3 + 2] = s.r;
      return;
    }
    const p = this.pivot[pivotOf];
    raw[slot * 3] = s.angle * p.half;
    raw[slot * 3 + 1] = s.offset - p.x * Math.cos(s.angle) - p.y * Math.sin(s.angle);
  }

  private read(raw: Float64Array, i: number): Shape {
    const s = this.source[i];
    if (this.blockOf[i] < 0) return s;
    if (s.kind === "circle") {
      return { id: s.id, kind: "circle", cx: raw[i * 3], cy: raw[i * 3 + 1], r: raw[i * 3 + 2] } satisfies CircleShape;
    }
    const p = this.pivot[i];
    const angle = raw[i * 3] / p.half;
    return { id: s.id, kind: "line", angle, offset: raw[i * 3 + 1] + p.x * Math.cos(angle) + p.y * Math.sin(angle) };
  }

  private sideOf(rel: Extract<Relation, { type: "tangent" }>): number {
    const a = this.source[this.index.get(rel.a)!];
    const b = this.source[this.index.get(rel.b)!];
    if (a.kind !== "circle" || b.kind !== "circle") return 1;
    return rel.da * a.r - rel.db * b.r >= 0 ? 1 : -1;
  }

  /** Signed violation of a relation and its gradient over the raw values of both shapes. */
  private evaluate(raw: Float64Array, k: number, row: Row, wantGradient: boolean) {
    const rel = this.relations[k];
    const i = this.index.get(rel.a)!;
    const j = this.index.get(rel.b)!;
    const g = row.g;
    if (wantGradient) g.fill(0);
    row.s0 = i;
    row.s1 = j;
    row.inequality = rel.type === "cross";
    if (rel.type === "equal-radius" || rel.type === "same-x" || rel.type === "same-y") {
      const v = rel.type === "equal-radius" ? 2 : rel.type === "same-x" ? 0 : 1;
      row.value = raw[i * 3 + v] - raw[j * 3 + v];
      if (wantGradient) {
        g[v] = 1;
        g[3 + v] = -1;
      }
      return;
    }
    if (rel.type === "touch") {
      row.value = raw[i * 3 + rel.axis] - raw[j * 3 + rel.axis] + (rel.da * raw[i * 3 + 2] - rel.db * raw[j * 3 + 2]) * rel.n;
      if (wantGradient) {
        g[rel.axis] = 1;
        g[2] = rel.da * rel.n;
        g[3 + rel.axis] = -1;
        g[5] = -rel.db * rel.n;
      }
      return;
    }
    if (!this.isLine[i] && !this.isLine[j]) {
      const dx = raw[i * 3] - raw[j * 3];
      const dy = raw[i * 3 + 1] - raw[j * 3 + 1];
      const d = Math.hypot(dx, dy);
      const ux = d > 1e-9 ? dx / d : 1;
      const uy = d > 1e-9 ? dy / d : 0;
      const ra = raw[i * 3 + 2];
      const rb = raw[j * 3 + 2];
      let sign = 1;
      let ga: number;
      let gb: number;
      if (rel.type === "tangent") {
        const side = this.side[k];
        ga = -side * rel.da;
        gb = side * rel.db;
        row.value = d + ga * ra + gb * rb;
      } else {
        // Room left before the circles separate, or before one swallows the other.
        const apart = ra + rb - d;
        const inside = d - Math.abs(ra - rb);
        if (apart < inside) {
          sign = -1;
          ga = 1;
          gb = 1;
          row.value = apart;
        } else {
          ga = ra > rb ? -1 : 1;
          gb = -ga;
          row.value = inside;
        }
      }
      if (wantGradient) {
        g[0] = sign * ux;
        g[1] = sign * uy;
        g[2] = ga;
        g[3] = -sign * ux;
        g[4] = -sign * uy;
        g[5] = gb;
      }
      return;
    }
    if (this.isLine[i] && this.isLine[j]) {
      // Straight lines cross unless they are parallel; nothing to push against here.
      const turn = Math.abs(Math.sin(raw[i * 3] / this.pivot[i].half - raw[j * 3] / this.pivot[j].half));
      row.value = rel.type === "cross" ? turn * 100 : 0;
      return;
    }
    const li = this.isLine[i] ? i : j;
    const ci = this.isLine[i] ? j : i;
    const lo = this.isLine[i] ? 0 : 3;
    const co = 3 - lo;
    const p = this.pivot[li];
    const angle = raw[li * 3] / p.half;
    const nx = Math.cos(angle);
    const ny = Math.sin(angle);
    const rx = raw[ci * 3] - p.x;
    const ry = raw[ci * 3 + 1] - p.y;
    /** Signed distance from the line to the centre. */
    const s = nx * rx + ny * ry - raw[li * 3 + 1];
    const sAngle = (-ny * rx + nx * ry) / p.half;
    const r = raw[ci * 3 + 2];
    let ks: number;
    if (rel.type === "tangent") {
      const dl = this.isLine[i] ? rel.da : rel.db;
      const dc = this.isLine[i] ? rel.db : rel.da;
      ks = -dl;
      row.value = -dl * s - dc * r;
      if (wantGradient) g[co + 2] = -dc;
    } else {
      ks = s > 0 ? -1 : 1;
      row.value = r - Math.abs(s);
      if (wantGradient) g[co + 2] = 1;
    }
    if (wantGradient) {
      g[lo] = ks * sAngle;
      g[lo + 1] = -ks;
      g[co] = ks * nx;
      g[co + 1] = ks * ny;
    }
  }

  /** Pull energy; also fills in its curvature and gradient. */
  private energy(raw: Float64Array, h: Float64Array, grad: Float64Array): number {
    let total = 0;
    const H = new Float64Array(6);
    const G = new Float64Array(3);
    h.fill(0);
    grad.fill(0);
    for (let b = 0; b < this.blocks.length; b++) {
      const block = this.blocks[b];
      for (const i of block.twin >= 0 ? [block.owner, block.twin] : [block.owner]) {
        H.fill(0);
        G.fill(0);
        total += this.shapeEnergy(raw, i, H, G);
        const flip = i === block.twin ? -1 : 1;
        const full = [H[0], H[1] * flip, H[2] * flip, H[1] * flip, H[3], H[4], H[2] * flip, H[4], H[5]];
        const gv = [G[0] * flip, G[1], G[2]];
        block.vars.forEach((v, row) => {
          grad[b * 3 + row] += gv[v];
          block.vars.forEach((w, col) => {
            h[b * 9 + row * 3 + col] += full[v * 3 + w];
          });
        });
      }
    }
    return total;
  }

  private shapeEnergy(raw: Float64Array, i: number, H: Float64Array, G: Float64Array): number {
    let total = 0;
    const p0 = raw[i * 3];
    const p1 = raw[i * 3 + 1];
    const p2 = raw[i * 3 + 2];
    for (const { target, w } of this.values[i]) {
      const d0 = p0 - target[0];
      const d1 = p1 - target[1];
      const d2 = this.isLine[i] ? 0 : p2 - target[2];
      total += 0.5 * (w[0] * d0 * d0 + w[1] * d1 * d1 + w[2] * d2 * d2);
      G[0] += w[0] * d0;
      G[1] += w[1] * d1;
      G[2] += w[2] * d2;
      H[0] += w[0];
      H[3] += w[1];
      H[5] += w[2];
    }
    if (this.points[i].length === 0) return total;
    const line = this.isLine[i];
    const pivot = this.pivot[i];
    const nx = line ? Math.cos(p0 / pivot.half) : 0;
    const ny = line ? Math.sin(p0 / pivot.half) : 0;
    for (const { points, weight } of this.points[i]) {
      for (let k = 0; k < points.length; k += 2) {
        let e: number;
        let j0: number;
        let j1: number;
        let j2: number;
        if (line) {
          const dx = points[k] - pivot.x;
          const dy = points[k + 1] - pivot.y;
          e = nx * dx + ny * dy - p1;
          j0 = (-ny * dx + nx * dy) / pivot.half;
          j1 = -1;
          j2 = 0;
        } else {
          const dx = points[k] - p0;
          const dy = points[k + 1] - p1;
          const d = Math.sqrt(dx * dx + dy * dy) || 1e-9;
          e = d - p2;
          j0 = -dx / d;
          j1 = -dy / d;
          j2 = -1;
        }
        total += 0.5 * weight * e * e;
        G[0] += weight * e * j0;
        G[1] += weight * e * j1;
        G[2] += weight * e * j2;
        H[0] += weight * j0 * j0;
        H[1] += weight * j0 * j1;
        H[2] += weight * j0 * j2;
        H[3] += weight * j1 * j1;
        H[4] += weight * j1 * j2;
        H[5] += weight * j2 * j2;
      }
    }
    return total;
  }

  private invertBlocks(damping: number) {
    for (let b = 0; b < this.blocks.length; b++) {
      const n = this.blocks[b].vars.length;
      const o = b * 9;
      const h = this.h;
      let scale = 0;
      for (let v = 0; v < n; v++) scale = Math.max(scale, h[o + v * 4]);
      // A value nobody pulls on still needs some inertia.
      const add = Math.max(scale, 1e-6) * damping;
      const m00 = h[o] + add;
      const inv = this.inv;
      if (n === 1) {
        inv[o] = 1 / m00;
        continue;
      }
      const m01 = h[o + 1];
      const m11 = h[o + 4] + add;
      if (n === 2) {
        const det = m00 * m11 - m01 * m01;
        inv[o] = m11 / det;
        inv[o + 1] = inv[o + 3] = -m01 / det;
        inv[o + 4] = m00 / det;
        continue;
      }
      const m02 = h[o + 2];
      const m12 = h[o + 5];
      const m22 = h[o + 8] + add;
      const c00 = m11 * m22 - m12 * m12;
      const c01 = m02 * m12 - m01 * m22;
      const c02 = m01 * m12 - m02 * m11;
      const det = m00 * c00 + m01 * c01 + m02 * c02;
      inv[o] = c00 / det;
      inv[o + 1] = inv[o + 3] = c01 / det;
      inv[o + 2] = inv[o + 6] = c02 / det;
      inv[o + 4] = (m00 * m22 - m02 * m02) / det;
      inv[o + 5] = inv[o + 7] = (m01 * m02 - m00 * m12) / det;
      inv[o + 8] = (m00 * m11 - m01 * m01) / det;
    }
  }

  /** Violation that counts: equality rows in full, crossing rows only when too shallow. */
  private violation(row: Row): number {
    return row.inequality ? Math.max(0, CROSS_MARGIN - row.value) : Math.abs(row.value);
  }

  run(maxIterations: number, precision: number): RelaxResult {
    const count = this.relations.length;
    for (let k = 0; k < count; k++) {
      this.rows.push({ s0: 0, s1: 0, g: new Float64Array(6), value: 0, inequality: false });
    }
    // Rows projected onto block variables: at most two blocks of three.
    const bA = new Int32Array(count);
    const bB = new Int32Array(count);
    const J = new Float64Array(count * 6);
    const scratch: Row = { s0: 0, s1: 0, g: new Float64Array(6), value: 0, inequality: false };
    let penalty = 0;
    const merit = (raw: Float64Array, cached: boolean) => {
      let bad = 0;
      for (let k = 0; k < count; k++) {
        if (!cached) this.evaluate(raw, k, scratch, false);
        bad += this.violation(cached ? this.rows[k] : scratch);
      }
      return bad;
    };

    let damping = 1e-6;
    const step = new Float64Array(this.blocks.length * 3);
    let trial: Float64Array = new Float64Array(this.raw.length);
    let idle = 0;
    let closing = false;
    // What is worked out for a step that is taken serves as the start of the next one.
    let ahead: { h: Float64Array; grad: Float64Array } = { h: new Float64Array(this.h.length), grad: new Float64Array(this.grad.length) };
    let energy = this.energy(this.raw, this.h, this.grad);
    for (let iter = 0; iter < maxIterations && this.blocks.length > 0; iter++) {
      // Without pulls a step is the shortest way to closed joints, which converges at once.
      if (closing) this.grad.fill(0);
      for (let k = 0; k < count; k++) {
        this.evaluate(this.raw, k, this.rows[k], true);
        this.project(k, bA, bB, J);
      }
      const bad = merit(this.raw, true);
      let accepted = false;
      let size = 0;
      let reached = 0;
      for (let attempt = 0; attempt < 8 && !accepted; attempt++) {
        this.invertBlocks(damping);
        const push = this.direction(bA, bB, J, step);
        penalty = Math.max(penalty, 1.5 * push);
        size = this.limit(step);
        this.move(trial, step);
        const nextBad = merit(trial, false);
        const before = energy + penalty * bad;
        reached = this.energy(trial, ahead.h, ahead.grad);
        const after = reached + penalty * nextBad;
        if (Number.isFinite(after) && after <= before + 1e-12 * Math.abs(before) + 1e-15) accepted = true;
        // Close to the solution round-off hides the last bit of progress; closing the gap decides.
        else if (Number.isFinite(after) && nextBad < 0.5 * bad && size < 10 * precision) accepted = true;
        else damping = Math.min(damping * 12, 1e6);
      }
      if (!accepted) break;
      [this.raw, trial] = [trial, this.raw];
      const last = { h: this.h, grad: this.grad };
      this.h = ahead.h;
      this.grad = ahead.grad;
      ahead = last;
      energy = reached;
      damping = Math.max(damping / 6, 1e-9);
      const now = merit(this.raw, false);
      if (size < precision || closing) {
        if (now < CLOSED * count) break;
        closing = true;
      }
      idle = now > CLOSED && now > bad * 0.98 && size < 1e-5 ? idle + 1 : 0;
      if (idle > 3) break;
    }

    let gap = 0;
    for (let k = 0; k < count; k++) {
      this.evaluate(this.raw, k, scratch, false);
      gap = Math.max(gap, scratch.inequality ? Math.max(0, -scratch.value) : Math.abs(scratch.value));
    }
    const shapes: Record<string, Shape> = {};
    this.ids.forEach((id, i) => {
      shapes[id] = this.read(this.raw, i);
    });
    return { shapes, gap: Number.isFinite(gap) ? gap : Infinity };
  }

  /** Fold a relation's gradient over shape values into its blocks' free variables. */
  private project(k: number, bA: Int32Array, bB: Int32Array, J: Float64Array) {
    const row = this.rows[k];
    let a = this.blockOf[row.s0];
    let b = this.blockOf[row.s1];
    J.fill(0, k * 6, k * 6 + 6);
    const fold = (shape: number, block: number, from: number, into: number) => {
      if (block < 0) return;
      const { vars, twin, twinSign } = this.blocks[block];
      for (let v = 0; v < vars.length; v++) {
        const sign = shape === twin ? twinSign[v] : 1;
        J[k * 6 + into + v] += sign * row.g[from + vars[v]];
      }
    };
    fold(row.s0, a, 0, 0);
    fold(row.s1, b, 3, a === b ? 0 : 3);
    if (a === b) b = -1;
    if (a < 0 && b >= 0) {
      J.copyWithin(k * 6, k * 6 + 3, k * 6 + 6);
      J.fill(0, k * 6 + 3, k * 6 + 6);
      a = b;
      b = -1;
    }
    bA[k] = a;
    bB[k] = b;
  }

  /** Newton step for pulls plus relations. Returns the largest multiplier, i.e. how hard relations push back. */
  private direction(bA: Int32Array, bB: Int32Array, J: Float64Array, step: Float64Array): number {
    const count = this.rows.length;
    const nb = this.blocks.length;
    const { inv, grad } = this;
    // Free step, ignoring relations.
    const loose = new Float64Array(nb * 3);
    for (let b = 0; b < nb; b++) {
      for (let v = 0; v < 3; v++) {
        loose[b * 3 + v] = -(inv[b * 9 + v * 3] * grad[b * 3] + inv[b * 9 + v * 3 + 1] * grad[b * 3 + 1] + inv[b * 9 + v * 3 + 2] * grad[b * 3 + 2]);
      }
    }
    // Each row's effect on the variables: inv * gradient.
    const K = new Float64Array(count * 6);
    const slope = new Float64Array(count);
    for (let k = 0; k < count; k++) {
      for (let half = 0; half < 2; half++) {
        const b = half ? bB[k] : bA[k];
        if (b < 0) continue;
        const o = k * 6 + half * 3;
        for (let v = 0; v < 3; v++) {
          K[o + v] = inv[b * 9 + v * 3] * J[o] + inv[b * 9 + v * 3 + 1] * J[o + 1] + inv[b * 9 + v * 3 + 2] * J[o + 2];
          slope[k] += J[o + v] * loose[b * 3 + v];
        }
      }
    }
    const active: number[] = [];
    const inactive: number[] = [];
    for (let k = 0; k < count; k++) {
      if (bA[k] < 0) continue;
      const row = this.rows[k];
      if (!row.inequality || row.value + slope[k] < CROSS_MARGIN) active.push(k);
      else inactive.push(k);
    }

    let lambda: Float64Array = new Float64Array(0);
    for (let round = 0; round < 4; round++) {
      lambda = this.multipliers(active, bA, bB, J, K, slope);
      step.set(loose);
      active.forEach((k, a) => {
        for (let half = 0; half < 2; half++) {
          const b = half ? bB[k] : bA[k];
          if (b < 0) continue;
          for (let v = 0; v < 3; v++) step[b * 3 + v] -= K[k * 6 + half * 3 + v] * lambda[a];
        }
      });
      // A crossing never pulls shapes together less than they already want, and may wake up late.
      const drop = active.findIndex((k, a) => this.rows[k].inequality && lambda[a] > 1e-12);
      const wake = inactive.findIndex((k) => {
        let s = this.rows[k].value;
        for (let half = 0; half < 2; half++) {
          const b = half ? bB[k] : bA[k];
          if (b >= 0) for (let v = 0; v < 3; v++) s += J[k * 6 + half * 3 + v] * step[b * 3 + v];
        }
        return s < CROSS_MARGIN * 0.5;
      });
      if (wake >= 0) active.push(...inactive.splice(wake, 1));
      else if (drop >= 0) active.splice(drop, 1);
      else break;
    }
    let most = 0;
    for (const l of lambda) most = Math.max(most, Math.abs(l));
    return Number.isFinite(most) ? most : 0;
  }

  private multipliers(active: number[], bA: Int32Array, bB: Int32Array, J: Float64Array, K: Float64Array, slope: Float64Array) {
    const n = active.length;
    const S = new Float64Array(n * n);
    const touching: number[][] = Array.from({ length: this.blocks.length }, () => []);
    active.forEach((k, a) => {
      touching[bA[k]].push(a * 2);
      if (bB[k] >= 0) touching[bB[k]].push(a * 2 + 1);
    });
    for (const list of touching) {
      for (const p of list) {
        const a = p >> 1;
        const oa = active[a] * 6 + (p & 1) * 3;
        for (const q of list) {
          const b = q >> 1;
          if (b > a) continue;
          const ob = active[b] * 6 + (q & 1) * 3;
          S[a * n + b] += J[oa] * K[ob] + J[oa + 1] * K[ob + 1] + J[oa + 2] * K[ob + 2];
        }
      }
    }
    const rhs = new Float64Array(n);
    active.forEach((k, a) => {
      const row = this.rows[k];
      rhs[a] = (row.inequality ? row.value - CROSS_MARGIN : row.value) + slope[k];
    });
    // Scale to unit diagonal; the nudge keeps redundant relations solvable.
    const unit = new Float64Array(n);
    for (let a = 0; a < n; a++) unit[a] = S[a * n + a] > 0 ? 1 / Math.sqrt(S[a * n + a]) : 0;
    for (let a = 0; a < n; a++) for (let b = 0; b <= a; b++) S[a * n + b] *= unit[a] * unit[b];
    for (let a = 0; a < n; a++) {
      S[a * n + a] += 1e-11;
      rhs[a] *= unit[a];
    }
    // Relations mostly touch their neighbours, so every row starts with zeros, and those stay zero.
    const first = new Int32Array(n);
    for (let a = 0; a < n; a++) {
      const row = a * n;
      while (first[a] < a && S[row + first[a]] === 0) first[a]++;
      for (let b = first[a]; b < a; b++) {
        const other = b * n;
        let sum = S[row + b];
        for (let c = Math.max(first[a], first[b]); c < b; c++) sum -= S[row + c] * S[other + c];
        S[row + b] = sum / S[other + b];
      }
      let sum = S[row + a];
      for (let c = first[a]; c < a; c++) sum -= S[row + c] * S[row + c];
      S[row + a] = Math.sqrt(Math.max(sum, 1e-11));
    }
    for (let a = 0; a < n; a++) {
      let sum = rhs[a];
      for (let c = first[a]; c < a; c++) sum -= S[a * n + c] * rhs[c];
      rhs[a] = sum / S[a * n + a];
    }
    for (let a = n - 1; a >= 0; a--) {
      rhs[a] /= S[a * n + a];
      for (let c = first[a]; c < a; c++) rhs[c] -= S[a * n + c] * rhs[a];
    }
    for (let a = 0; a < n; a++) rhs[a] *= unit[a];
    return rhs;
  }

  /** Keep a step from leaping: radii change by at most half, lines turn at most a third of a radian. */
  private limit(step: Float64Array): number {
    let shrink = 1;
    let size = 0;
    this.blocks.forEach((block, b) => {
      const i = block.owner;
      block.vars.forEach((v, slot) => {
        const by = Math.abs(step[b * 3 + slot]);
        size = Math.max(size, by);
        let cap: number;
        if (this.isLine[i]) cap = v === 0 ? this.pivot[i].half / 3 : 150;
        else cap = v === 2 ? this.raw[i * 3 + 2] / 2 : Math.max(150, this.raw[i * 3 + 2] / 2);
        if (by > cap) shrink = Math.min(shrink, cap / by);
      });
    });
    if (shrink < 1) for (let k = 0; k < step.length; k++) step[k] *= shrink;
    return clamp(size * shrink, 0, Infinity);
  }

  private move(into: Float64Array, step: Float64Array) {
    into.set(this.raw);
    this.blocks.forEach((block, b) => {
      block.vars.forEach((v, slot) => {
        const by = step[b * 3 + slot];
        into[block.owner * 3 + v] += by;
        if (block.twin >= 0) into[block.twin * 3 + v] += by * block.twinSign[slot];
      });
    });
  }
}
