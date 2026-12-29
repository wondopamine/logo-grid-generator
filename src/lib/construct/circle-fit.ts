/** Least-squares circles and lines over any stretch of a point sequence in constant time. */
import type { Pt } from "./types";

/** Radii past this are indistinguishable from straight lines on the artboard. */
export const MAX_RADIUS = 6000;

export interface ArcFit {
  cx: number;
  cy: number;
  r: number;
  /** Mean squared distance of the points from the circle (first order). */
  mse: number;
}

export interface LineFit {
  /** Unit normal and offset: p.n = offset. */
  nx: number;
  ny: number;
  offset: number;
  mse: number;
}

/**
 * Prefix sums of the moments up to fourth order. Any stretch [from, to) is then
 * summarised without touching its points, which is what makes an exhaustive
 * search over breakpoints affordable.
 */
export class Moments {
  private readonly sums: Float64Array[];
  private readonly ox: number;
  private readonly oy: number;
  /** Central moments of the last stretch selected. */
  private n = 0;
  private mx = 0;
  private my = 0;
  private xx = 0;
  private xy = 0;
  private yy = 0;
  private xz = 0;
  private yz = 0;
  private zz = 0;

  /** Pass `axis` to make fits symmetric about x = axis available. */
  constructor(xs: Float64Array, ys: Float64Array, axis?: number) {
    const count = xs.length;
    let ox = 0;
    let oy = 0;
    for (let i = 0; i < count; i++) {
      ox += xs[i] / count;
      oy += ys[i] / count;
    }
    ox = axis ?? ox;
    this.ox = ox;
    this.oy = oy;
    this.sums = Array.from({ length: 8 }, () => new Float64Array(count + 1));
    for (let i = 0; i < count; i++) {
      const x = xs[i] - ox;
      const y = ys[i] - oy;
      const z = x * x + y * y;
      const terms = [x, y, x * x, x * y, y * y, x * z, y * z, z * z];
      for (let k = 0; k < 8; k++) this.sums[k][i + 1] = this.sums[k][i] + terms[k];
    }
  }

  /**
   * Choose the points [from, to) for the fits below. With `mirrored`, their
   * reflections about the axis count too, so the fits come out centred on it.
   */
  select(from: number, to: number, mirrored = false): number {
    const n = to - from;
    this.n = n;
    if (n < 2) return n;
    const s = this.sums;
    const mx = mirrored ? 0 : (s[0][to] - s[0][from]) / n;
    const my = (s[1][to] - s[1][from]) / n;
    const exx = (s[2][to] - s[2][from]) / n;
    const exy = mirrored ? 0 : (s[3][to] - s[3][from]) / n;
    const eyy = (s[4][to] - s[4][from]) / n;
    const exz = mirrored ? 0 : (s[5][to] - s[5][from]) / n;
    const eyz = (s[6][to] - s[6][from]) / n;
    const ezz = (s[7][to] - s[7][from]) / n;
    const m2 = mx * mx + my * my;
    const ez = exx + eyy;
    this.mx = mx;
    this.my = my;
    this.xx = exx - mx * mx;
    this.xy = exy - mx * my;
    this.yy = eyy - my * my;
    this.xz = exz - 2 * mx * exx - 2 * my * exy + 2 * m2 * mx - mx * ez;
    this.yz = eyz - 2 * mx * exy - 2 * my * eyy + 2 * m2 * my - my * ez;
    this.zz =
      ezz - 3 * m2 * m2 + 4 * mx * mx * exx + 4 * my * my * eyy + 8 * mx * my * exy + 2 * m2 * ez - 4 * mx * exz - 4 * my * eyz;
    return n;
  }

  /** Mean squared distance of the best straight line. */
  lineError(): number {
    const { xx, xy, yy } = this;
    return Math.max(0, (xx + yy) / 2 - Math.hypot((xx - yy) / 2, xy));
  }

  /** The level line through the chosen points. */
  levelLine(): LineFit {
    return { nx: 0, ny: 1, offset: this.my + this.oy, mse: Math.max(0, this.yy) };
  }

  line(): LineFit {
    const { xx, xy, yy } = this;
    const along = 0.5 * Math.atan2(2 * xy, xx - yy);
    const nx = -Math.sin(along);
    const ny = Math.cos(along);
    return { nx, ny, offset: nx * (this.mx + this.ox) + ny * (this.my + this.oy), mse: this.lineError() };
  }

  /**
   * Taubin's algebraic circle fit (Newton form by Chernov). Unlike the plain
   * algebraic fit it does not shrink short, noisy arcs.
   */
  circle(): ArcFit | null {
    if (this.n < 3) return null;
    const { xx, xy, yy, xz, yz } = this;
    const z = xx + yy;
    const cov = xx * yy - xy * xy;
    const varZ = this.zz - z * z;
    const a3 = 4 * z;
    const a2 = -3 * z * z - this.zz;
    const a1 = varZ * z + 4 * cov * z - xz * xz - yz * yz;
    const a0 = xz * (xz * yy - yz * xy) + yz * (yz * xx - xz * xy) - varZ * cov;
    let x = 0;
    let y = a0;
    for (let i = 0; i < 20; i++) {
      const slope = a1 + x * (2 * a2 + 3 * a3 * x);
      if (slope === 0) break;
      const next = x - y / slope;
      if (!Number.isFinite(next) || next === x) break;
      const value = a0 + next * (a1 + next * (a2 + next * a3));
      if (Math.abs(value) >= Math.abs(y)) break;
      x = next;
      y = value;
    }
    const det = x * x - x * z + cov;
    if (det === 0) return null;
    const cx = (xz * (yy - x) - yz * xy) / det / 2;
    const cy = (yz * (xx - x) - xz * xy) / det / 2;
    const r = Math.sqrt(cx * cx + cy * cy + z);
    if (!(r < MAX_RADIUS)) return null;
    return { cx: cx + this.mx + this.ox, cy: cy + this.my + this.oy, r, mse: Math.max(0, x) };
  }
}

/** Moments of loose points, ready for a fit through all of them. */
export function momentsOf(points: Pt[]): Moments {
  const moments = new Moments(Float64Array.from(points, (p) => p.x), Float64Array.from(points, (p) => p.y));
  moments.select(0, points.length);
  return moments;
}

/** The circle through three points, or null when they are in line. */
export function circleThrough(a: Pt, b: Pt, c: Pt): ArcFit | null {
  const bx = b.x - a.x;
  const by = b.y - a.y;
  const cx = c.x - a.x;
  const cy = c.y - a.y;
  const det = 2 * (bx * cy - by * cx);
  if (Math.abs(det) < 1e-9) return null;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (cy * b2 - by * c2) / det;
  const uy = (bx * c2 - cx * b2) / det;
  const r = Math.hypot(ux, uy);
  return r < MAX_RADIUS ? { cx: a.x + ux, cy: a.y + uy, r, mse: 0 } : null;
}
