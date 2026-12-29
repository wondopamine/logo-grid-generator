/** Working with the shapes a designer adds: their parts, their measures and their copies. */
import { addedLoop, type AddedRect, type AddedShape } from "./combine";
import { segmentEnds, signedAngle } from "./geometry";
import { loopPath } from "./path";
import { EXACT, goldenPower, nearestStep, superscript } from "./scale";
import { PHI, type CircleShape, type LineShape, type LogoModel, type ProportionOptions, type Pt } from "./types";

const PREFIX = "added-";

export const addedId = (n: number): string => `${PREFIX}${n}`;

/**
 * The added shape that a shape of the finished model belongs to, or the id itself.
 * Sides and corners of a rectangle are shapes of their own there, named "added-1:top" and so on.
 */
export const ownerOf = (id: string): string => (id.startsWith(PREFIX) ? id.split(":")[0] : id);

/** True for an added shape, and for the sides and corners it is made of. */
export const isAdded = (id: string): boolean => id.startsWith(PREFIX);

/** Everything a patch can change on an added shape. Fields the shape does not have are ignored. */
export interface AddedPatch {
  cx?: number;
  cy?: number;
  r?: number;
  width?: number;
  height?: number;
  radius?: number;
  angle?: number;
}

const MIN_SIDE = 2;

export function patchAdded(shape: AddedShape, patch: AddedPatch): AddedShape {
  const cx = patch.cx ?? shape.cx;
  const cy = patch.cy ?? shape.cy;
  if (shape.kind === "circle") return { ...shape, cx, cy, r: Math.max(MIN_SIDE, patch.r ?? shape.r) };
  const width = Math.max(MIN_SIDE, patch.width ?? shape.width);
  const height = Math.max(MIN_SIDE, patch.height ?? shape.height);
  return {
    ...shape,
    cx,
    cy,
    width,
    height,
    // Kept as asked for even while the sides are too short for it, so that it is back once they grow again.
    radius: Math.max(0, patch.radius ?? shape.radius),
    angle: signedAngle(patch.angle ?? shape.angle),
  };
}

/** The corner radius that fits, which can be less than the one asked for. */
export const cornerRadius = ({ radius, width, height }: AddedRect): number => Math.min(radius, width / 2, height / 2);

/** From the artboard into the rectangle's own upright frame, with its middle at zero. */
export function toLocal(rect: AddedRect, p: Pt): Pt {
  const [dx, dy] = [p.x - rect.cx, p.y - rect.cy];
  const [cos, sin] = [Math.cos(rect.angle), Math.sin(rect.angle)];
  return { x: dx * cos + dy * sin, y: dy * cos - dx * sin };
}

export function fromLocal(rect: AddedRect, p: Pt): Pt {
  const [cos, sin] = [Math.cos(rect.angle), Math.sin(rect.angle)];
  return { x: rect.cx + p.x * cos - p.y * sin, y: rect.cy + p.x * sin + p.y * cos };
}

/** A small model that holds nothing but this shape. */
function alone(shape: AddedShape): LogoModel {
  const { shapes, loop } = addedLoop(shape);
  return {
    shapes: Object.fromEntries(shapes.map((s) => [s.id, s])),
    layers: [{ id: shape.id, color: "#000000", mode: "fill", strokeWidth: 0, loops: [loop] }],
    mirrorX: null,
    pairs: [],
  };
}

/** SVG path of the whole shape, whatever is left of it in the logo. */
export function addedPath(shape: AddedShape): string {
  const model = alone(shape);
  return loopPath(model, model.layers[0].loops[0]);
}

/** The straight sides of a rectangle, from corner to corner. */
export function sidesOf(rect: AddedRect): { line: LineShape; ends: [Pt, Pt] }[] {
  const { shapes, loop } = addedLoop(rect);
  return loop.segments.flatMap(({ shape }, i) => {
    const line = shapes.find((s) => s.id === shape);
    const ends = segmentEnds(loop, i);
    return line?.kind === "line" && ends ? [{ line, ends: [ends.from, ends.to] as [Pt, Pt] }] : [];
  });
}

export const asCircle = (shape: AddedShape): CircleShape | null =>
  shape.kind === "circle" ? { id: shape.id, kind: "circle", cx: shape.cx, cy: shape.cy, r: shape.r } : null;

/** How many golden steps the longer side is above the shorter one, to the nearest whole step. */
const ratioSteps = (width: number, height: number) => Math.round(goldenPower(Math.max(width, height), Math.min(width, height)));

/** The proportion between two sides, when it is a power of phi. A square counts: it is the power zero. */
export function ratioLabel(width: number, height: number): string | null {
  const steps = ratioSteps(width, height);
  if (Math.abs(Math.max(width, height) / PHI ** steps - Math.min(width, height)) > EXACT) return null;
  return `1 : ${steps === 0 ? 1 : `φ${steps === 1 ? "" : superscript(steps)}`}`;
}

const modules = (length: number, unit: number): string | null => {
  const halves = Math.round((2 * length) / unit);
  if (halves < 1 || Math.abs(length - (halves * unit) / 2) > EXACT) return null;
  return `${Math.floor(halves / 2) || ""}${halves % 2 ? "½" : ""}`;
};

/** How a rectangle reads in the current system, or null when it does not fit in. */
export function rectLabel({ width, height }: AddedRect, { system }: ProportionOptions, unit: number): string | null {
  if (system === "none") return null;
  if (system === "golden") return ratioLabel(width, height);
  const [w, h] = [modules(width, unit), modules(height, unit)];
  return w && h ? `${w} × ${h}u` : null;
}

/** The same shape with its size on the scale. */
export function onScale(shape: AddedShape, options: ProportionOptions, unit: number): AddedShape {
  if (options.system === "none" || !(unit > 0)) return shape;
  if (shape.kind === "circle") return { ...shape, r: nearestStep(shape.r, options, unit) };
  if (options.system === "grid") {
    return { ...shape, width: nearestStep(shape.width, options, unit), height: nearestStep(shape.height, options, unit) };
  }
  // The longer side stays and the shorter one goes to the nearest golden proportion.
  const long = Math.max(shape.width, shape.height);
  const short = long / PHI ** ratioSteps(shape.width, shape.height);
  return shape.width >= shape.height ? { ...shape, width: long, height: short } : { ...shape, width: short, height: long };
}

/** Whether a reflection of `shape` about `x` would land on the shape itself. */
export function isSymmetric(shape: AddedShape, x: number): boolean {
  if (Math.abs(shape.cx - x) > EXACT) return false;
  // A rectangle looks the same after half a turn, a square after a quarter.
  const turns = shape.kind === "rect" ? (2 * shape.angle) / (Math.abs(shape.width - shape.height) < EXACT ? Math.PI / 2 : Math.PI) : 0;
  return Math.abs(turns - Math.round(turns)) < 1e-4;
}

/** Reflected left to right about the upright line at `x`. */
export function reflected(shape: AddedShape, x: number): AddedShape {
  const cx = 2 * x - shape.cx;
  return shape.kind === "circle" ? { ...shape, cx } : { ...shape, cx, angle: signedAngle(-shape.angle) };
}

export function contains(shape: AddedShape, p: Pt): boolean {
  if (shape.kind === "circle") return Math.hypot(p.x - shape.cx, p.y - shape.cy) <= shape.r;
  const q = toLocal(shape, p);
  return Math.abs(q.x) <= shape.width / 2 && Math.abs(q.y) <= shape.height / 2;
}

export const areaOf = (shape: AddedShape): number =>
  shape.kind === "circle" ? Math.PI * shape.r ** 2 : shape.width * shape.height;
