import type { CircleShape, LineShape, LogoModel, Loop, Pt, Segment, Shape } from "./types";

export const TAU = Math.PI * 2;

export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const midpoint = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Wrap to [0, 2pi). */
export function wrapAngle(a: number): number {
  const w = a % TAU;
  return w < 0 ? w + TAU : w;
}

/** Wrap to (-pi, pi]. */
export function signedAngle(a: number): number {
  const w = wrapAngle(a);
  return w > Math.PI ? w - TAU : w;
}

export const lineNormal = (l: LineShape): Pt => ({ x: Math.cos(l.angle), y: Math.sin(l.angle) });

/** Signed distance from the line, positive on the side its normal points to. */
export function lineDistance(l: LineShape, p: Pt): number {
  return p.x * Math.cos(l.angle) + p.y * Math.sin(l.angle) - l.offset;
}

/** Unit travel direction along `shape` at (or nearest to) `p`. */
export function tangentAt(shape: Shape, dir: 1 | -1, p: Pt): Pt {
  if (shape.kind === "line") {
    return { x: -Math.sin(shape.angle) * dir, y: Math.cos(shape.angle) * dir };
  }
  const a = Math.atan2(p.y - shape.cy, p.x - shape.cx);
  return { x: -Math.sin(a) * dir, y: Math.cos(a) * dir };
}

export function nearestOnShape(shape: Shape, p: Pt): Pt {
  if (shape.kind === "line") {
    const d = lineDistance(shape, p);
    return { x: p.x - d * Math.cos(shape.angle), y: p.y - d * Math.sin(shape.angle) };
  }
  const dx = p.x - shape.cx;
  const dy = p.y - shape.cy;
  const d = Math.hypot(dx, dy);
  if (d < 1e-9) return { x: shape.cx + shape.r, y: shape.cy };
  return { x: shape.cx + (dx / d) * shape.r, y: shape.cy + (dy / d) * shape.r };
}

/** Unsigned distance from `p` to the shape's outline. */
export function distanceToShape(shape: Shape, p: Pt): number {
  return shape.kind === "line"
    ? Math.abs(lineDistance(shape, p))
    : Math.abs(Math.hypot(p.x - shape.cx, p.y - shape.cy) - shape.r);
}

/** All crossing points of two shapes (0, 1 or 2). */
export function intersect(a: Shape, b: Shape): Pt[] {
  if (a.kind === "line" && b.kind === "line") {
    const na = lineNormal(a);
    const nb = lineNormal(b);
    const det = na.x * nb.y - na.y * nb.x;
    if (Math.abs(det) < 1e-9) return [];
    return [
      {
        x: (a.offset * nb.y - b.offset * na.y) / det,
        y: (na.x * b.offset - nb.x * a.offset) / det,
      },
    ];
  }
  if (a.kind === "circle" && b.kind === "circle") {
    const dx = b.cx - a.cx;
    const dy = b.cy - a.cy;
    const d = Math.hypot(dx, dy);
    if (d < 1e-9) return [];
    const along = (d * d + a.r * a.r - b.r * b.r) / (2 * d);
    const h2 = a.r * a.r - along * along;
    if (h2 < 0) return [];
    const h = Math.sqrt(h2);
    const mx = a.cx + (dx * along) / d;
    const my = a.cy + (dy * along) / d;
    if (h < 1e-9) return [{ x: mx, y: my }];
    return [
      { x: mx - (dy * h) / d, y: my + (dx * h) / d },
      { x: mx + (dy * h) / d, y: my - (dx * h) / d },
    ];
  }
  const line = (a.kind === "line" ? a : b) as LineShape;
  const circle = (a.kind === "circle" ? a : b) as CircleShape;
  const n = lineNormal(line);
  const d = lineDistance(line, { x: circle.cx, y: circle.cy });
  const h2 = circle.r * circle.r - d * d;
  if (h2 < 0) return [];
  const h = Math.sqrt(h2);
  const fx = circle.cx - d * n.x;
  const fy = circle.cy - d * n.y;
  if (h < 1e-9) return [{ x: fx, y: fy }];
  return [
    { x: fx - n.y * h, y: fy + n.x * h },
    { x: fx + n.y * h, y: fy - n.x * h },
  ];
}

/**
 * How far two directed shapes are from being tangent with matching travel
 * directions. 0 = perfectly smooth handover. Signed, differentiable.
 *
 * With s = dir * r, travelling smoothly from one circle to the next means both
 * share the contact point c + s*n for one unit normal n, hence
 * |c1 - c2| = |s1 - s2|. A line is the limit of an infinite circle, giving
 * dirLine * (offset - n.c) = s.
 */
export function smoothGap(a: Shape, da: 1 | -1, b: Shape, db: 1 | -1): number {
  if (a.kind === "circle" && b.kind === "circle") {
    return Math.hypot(a.cx - b.cx, a.cy - b.cy) - Math.abs(da * a.r - db * b.r);
  }
  if (a.kind === "line" && b.kind === "line") {
    // Two lines can only be "smooth" when they coincide.
    return Math.abs(signedAngle(a.angle + (da < 0 ? Math.PI : 0) - b.angle - (db < 0 ? Math.PI : 0)));
  }
  const [line, dl, circle, dc] =
    a.kind === "line" ? [a, da, b as CircleShape, db] : [b as LineShape, db, a as CircleShape, da];
  const n = lineNormal(line);
  return dl * (line.offset - n.x * circle.cx - n.y * circle.cy) - dc * circle.r;
}

/** The point where two tangent directed shapes touch (best compromise if they are slightly apart). */
export function contactPoint(a: Shape, da: 1 | -1, b: Shape, db: 1 | -1): Pt | null {
  if (a.kind === "circle" && b.kind === "circle") {
    const sa = da * a.r;
    const sb = db * b.r;
    const d = Math.hypot(a.cx - b.cx, a.cy - b.cy);
    if (d < 1e-9 || Math.abs(sb - sa) < 1e-9) return null;
    const sign = sb > sa ? 1 : -1;
    const nx = ((a.cx - b.cx) / d) * sign;
    const ny = ((a.cy - b.cy) / d) * sign;
    return midpoint(
      { x: a.cx + sa * nx, y: a.cy + sa * ny },
      { x: b.cx + sb * nx, y: b.cy + sb * ny },
    );
  }
  if (a.kind === "line" && b.kind === "line") return null;
  const [line, dl, circle, dc] =
    a.kind === "line" ? [a, da, b as CircleShape, db] : [b as LineShape, db, a as CircleShape, da];
  const n = lineNormal(line);
  const s = dc * circle.r * dl;
  const onCircle = { x: circle.cx + s * n.x, y: circle.cy + s * n.y };
  return midpoint(onCircle, nearestOnShape(line, onCircle));
}

/** Closest approach of two shapes that do not cross. */
export function closestApproach(a: Shape, b: Shape, hint: Pt): Pt {
  let pa = nearestOnShape(a, hint);
  let pb = nearestOnShape(b, pa);
  for (let i = 0; i < 12; i++) {
    pa = nearestOnShape(a, pb);
    pb = nearestOnShape(b, pa);
  }
  return midpoint(pa, pb);
}

/** Angle travelled along a circle from `from` to `to` in direction `dir`, in [0, 2pi). */
export function arcSpan(circle: CircleShape, dir: 1 | -1, from: Pt, to: Pt): number {
  const a0 = Math.atan2(from.y - circle.cy, from.x - circle.cx);
  const a1 = Math.atan2(to.y - circle.cy, to.x - circle.cx);
  return wrapAngle((a1 - a0) * dir);
}

/** The two joints (or open ends) a segment runs between. null for a lone full circle. */
export function segmentEnds(loop: Loop, index: number): { from: Pt; to: Pt } | null {
  const n = loop.segments.length;
  if (loop.closed) {
    if (n === 1) return null;
    return { from: loop.joints[(index - 1 + n) % n], to: loop.joints[index] };
  }
  const from = index === 0 ? loop.start : loop.joints[index - 1];
  const to = index === n - 1 ? loop.end : loop.joints[index];
  return from && to ? { from, to } : null;
}

/** Where joint sits for the current shapes, staying near its previous position. */
export function resolveJoint(
  shapes: Record<string, Shape>,
  a: Segment,
  b: Segment,
  previous: { kind: "smooth" | "corner"; x: number; y: number },
): Pt {
  const sa = shapes[a.shape];
  const sb = shapes[b.shape];
  if (previous.kind === "smooth") {
    const touch = contactPoint(sa, a.dir, sb, b.dir);
    if (touch) return touch;
  }
  const crossings = intersect(sa, sb);
  if (crossings.length > 0) {
    return crossings.reduce((best, p) => (dist(p, previous) < dist(best, previous) ? p : best));
  }
  return closestApproach(sa, sb, previous);
}

/** Recompute every joint and open end from the current shapes. */
export function refreshJoints(model: LogoModel): LogoModel {
  return {
    ...model,
    layers: model.layers.map((layer) => ({
      ...layer,
      loops: layer.loops.map((loop) => {
        const n = loop.segments.length;
        const joints = loop.joints.map((joint, i) => ({
          ...resolveJoint(model.shapes, loop.segments[i], loop.segments[(i + 1) % n], joint),
          kind: joint.kind,
        }));
        const next: Loop = { ...loop, joints };
        if (!loop.closed) {
          if (loop.start) next.start = nearestOnShape(model.shapes[loop.segments[0].shape], loop.start);
          if (loop.end) next.end = nearestOnShape(model.shapes[loop.segments[n - 1].shape], loop.end);
        }
        return next;
      }),
    })),
  };
}
