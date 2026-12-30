/**
 * Shared data model for the construction engine.
 *
 * The central idea: a logo is not an image with circles drawn over it. A logo
 * IS an ordered chain of circles and straight lines. Every edge of the artwork
 * is an arc of a `CircleShape` or a stretch of a `LineShape`, so moving a
 * construction circle moves the logo.
 *
 * Coordinates: everything lives on a 1000 x 1000 artboard, y pointing down
 * (same as SVG). The artwork's bounding box is centred on the artboard and its
 * longer side is `ARTWORK_SIZE` units, whatever the upload's pixel size was.
 */

export const ARTBOARD = 1000;
export const ARTWORK_SIZE = 640;
export const PHI = (1 + Math.sqrt(5)) / 2;

export interface Pt {
  x: number;
  y: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Structurally compatible with the DOM's ImageData, but usable in tests. */
export interface RasterImage {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel. */
  data: Uint8ClampedArray;
}

/* ------------------------------------------------------------------ */
/* Stage 1: image -> clean paths                                       */
/* ------------------------------------------------------------------ */

/**
 * How the ink in the upload is meant to be read.
 * - solid:   a filled mark. The edge of the ink is the edge of the logo.
 * - outline: a pen drawing of a shape's edge. The middle of the pen line is the
 *            edge of the logo, and the enclosed regions are filled.
 * - line:    the pen line itself is the logo, redrawn at one even width.
 */
export type SourceKind = "solid" | "outline" | "line";

export interface TraceOptions {
  kind: SourceKind | "auto";
  /** 0..1. How large a break in a drawn outline is bridged. Outline only. */
  gapClose: number;
  /**
   * Left/right mirror symmetry. "auto" applies it to near-symmetric sketches and to exactly symmetric artwork.
   * "on" and "right" apply it to anything: what is not nearly symmetric gets its left half copied over to the
   * right, or with "right" its right half to the left.
   */
  mirror: "auto" | "on" | "right" | "off";
  /** Outline only: user overrides of which enclosed regions are filled. */
  regionFill: Record<string, boolean>;
}

export interface TracedPath {
  /** Dense, evenly spaced, sub-pixel accurate. A closed path does not repeat its first point. */
  points: Pt[];
  closed: boolean;
}

export interface TracedLayer {
  id: string;
  /** CSS hex colour sampled from the upload, e.g. "#1da1f2". */
  color: string;
  mode: "fill" | "stroke";
  /** Artboard units. 0 for fill layers. */
  strokeWidth: number;
  /** Fill layers are painted with the even-odd rule. */
  paths: TracedPath[];
}

export interface TracedRegion {
  /** Stable for the same upload and gapClose value. */
  id: string;
  filled: boolean;
  /** SVG path data in artboard units, for hit testing and hover. */
  d: string;
  area: number;
}

/** How many things the upload shows that are not in the layers, by what they are. Nothing in it is ever 0. */
export interface LeftOut {
  /** Separate parts of clean artwork that are only a few pixels wide. */
  specks?: number;
  /** Solid parts of a sketch that hang on to its lines. */
  solids?: number;
  /** Outline only: pen lines that enclose nothing, like the vein of a leaf. They can lie inside a shape or stick out of it. */
  lines?: number;
  /** Thin bands of another colour along the edge of the logo, or across it. */
  strips?: number;
}

export interface TraceResult {
  kind: SourceKind;
  /** What "auto" resolved to for this upload, whether or not it was used. */
  detectedKind: SourceKind;
  /** True for hand-drawn input: later stages use looser tolerances. */
  rough: boolean;
  /** Painted bottom to top. A line drawing can have a fill layer on top, with the dots and other solid parts in it. */
  layers: TracedLayer[];
  /** Outline mode only; empty otherwise. Solid parts of the drawing are among them. */
  regions: TracedRegion[];
  /** Artwork bounding box in artboard units. */
  bounds: Box;
  /** Where the original upload sits on the artboard, for drawing it underneath. */
  imageBox: Box;
  /** Artboard units per upload pixel. Later stages do not trust detail finer than this. */
  pixelSize?: number;
  /**
   * `score` is 0..1 mirror overlap about the vertical axis at `x`.
   * `reflected`: one half was copied over, where a nearly symmetric drawing only has its halves evened out.
   * `kept` says which one, and is only there when `reflected` is true.
   */
  mirror: { x: number; score: number; applied: boolean; reflected?: boolean; kept?: "left" | "right" };
  /** What the upload shows, wherever `layers` differ from it because they were mirrored. Matched to `layers` by id. */
  source?: TracedLayer[];
  /** What of the upload is missing in `layers`, other than for being mirrored. Not there when nothing is. */
  leftOut?: LeftOut;
}

/** Thrown with a message that can be shown to the user as is. */
export class TraceError extends Error {}

/* ------------------------------------------------------------------ */
/* Stage 2: paths -> circles and lines                                 */
/* ------------------------------------------------------------------ */

export interface CircleShape {
  id: string;
  kind: "circle";
  cx: number;
  cy: number;
  r: number;
}

/**
 * The infinite line of points p with p.n = offset, where n = (cos angle, sin angle).
 * Its positive travel direction is n rotated by +90 degrees: (-sin angle, cos angle).
 */
export interface LineShape {
  id: string;
  kind: "line";
  angle: number;
  offset: number;
}

export type Shape = CircleShape | LineShape;

/**
 * One edge of the logo.
 * dir +1 travels a circle with increasing atan2 angle (clockwise on screen,
 * SVG sweep-flag 1) or a line along its positive direction; -1 is the reverse.
 */
export interface Segment {
  shape: string;
  dir: 1 | -1;
}

/**
 * Where one segment hands over to the next.
 * smooth: the two shapes are tangent here. corner: they cross.
 */
export interface Joint {
  kind: "smooth" | "corner";
  x: number;
  y: number;
}

export interface Loop {
  id: string;
  closed: boolean;
  segments: Segment[];
  /**
   * joints[i] sits between segments[i] and segments[i + 1].
   * Closed loops wrap, so there are as many joints as segments, except that a
   * lone full circle has none. Open paths have one joint fewer than segments.
   */
  joints: Joint[];
  /** Open paths only. */
  start?: Pt;
  end?: Pt;
}

export interface ModelLayer {
  id: string;
  color: string;
  mode: "fill" | "stroke";
  strokeWidth: number;
  loops: Loop[];
}

/** Treated as immutable: every operation returns a new model. */
export interface LogoModel {
  shapes: Record<string, Shape>;
  layers: ModelLayer[];
  /** When set, `pairs` are kept mirrored about this x. A pair [a, a] is centred on it. */
  mirrorX: number | null;
  pairs: [string, string][];
}

/** Points of the source path that each segment stands for: loop id -> segment index -> points. */
export type Evidence = Record<string, Pt[][]>;

export interface FitOptions {
  /** 0..1. Low = few large simple arcs, high = follow every wobble. */
  detail: number;
}

export interface FitResult {
  model: LogoModel;
  evidence: Evidence;
}

/* ------------------------------------------------------------------ */
/* Stage 3: proportions                                                */
/* ------------------------------------------------------------------ */

/**
 * none:   radii exactly as fitted.
 * golden: radii snapped to unit * phi^k.
 * grid:   radii and centres snapped to a square module grid.
 */
export type ProportionSystem = "none" | "golden" | "grid";

export interface ProportionOptions {
  system: ProportionSystem;
  /** 0..1. Blends every radius from as-drawn to fully snapped. */
  strength: number;
  /** Golden only: also allow half steps, phi^(k/2). Closer to the drawing, less strict. */
  halfSteps: boolean;
  /** Grid only: how many modules span ARTWORK_SIZE. */
  divisions: number;
}

export interface ProportionReport {
  /** Radius that phi^0 stands for, or the module size for "grid". 0 for "none". */
  unit: number;
  /** Circle id -> how its radius reads in this system, e.g. "φ³" or "6u". */
  labels: Record<string, string>;
  /** Circle id -> whether its centre is on lines or half lines of the grid both ways. Always true in the other systems, which have no places. */
  placed: Record<string, boolean>;
  /** Circles whose radius is on the scale (within 0.5%). */
  onScale: number;
  /** Those of them whose centre is on the grid too. In the other systems the same as `onScale`. */
  centred: number;
  /** Circles that were counted. */
  total: number;
}

export interface ProportionResult {
  model: LogoModel;
  report: ProportionReport;
}

/* ------------------------------------------------------------------ */
/* Editing                                                             */
/* ------------------------------------------------------------------ */

export type ShapePatch =
  | { cx?: number; cy?: number; r?: number }
  | { angle?: number; offset?: number };

export interface SolveResult {
  model: LogoModel;
  /** False when the shapes can no longer form the logo's outline. Keep the last good model. */
  ok: boolean;
  /** Largest remaining gap at any joint, in artboard units. */
  gap: number;
}

/* ------------------------------------------------------------------ */
/* Construction drawing                                                */
/* ------------------------------------------------------------------ */

export interface GuideCircle {
  id: string;
  cx: number;
  cy: number;
  r: number;
}

export interface GuideSettings {
  /** The circles the logo is built from. */
  circles: boolean;
  /** Draw only the N circles that carry the most of the outline. */
  maxCircles: number;
  /** The straight edges, extended across the artboard. */
  lines: boolean;
  /** Small crosses at circle centres. */
  centers: boolean;
  /** Straight links between the centres of touching circles. */
  links: boolean;
  /** Horizontal and vertical centre axes. */
  axes: boolean;
  /** Horizontal and vertical lines touching the artwork's extremes. */
  extents: boolean;
  diagonals: boolean;
  /** Golden rectangle around the artwork, subdivided. */
  goldenRect: boolean;
  goldenSpiral: boolean;
  /** Concentric circles at phi steps from the artwork's centre. */
  phiCircles: boolean;
  /** Square module grid. */
  modules: boolean;
  /** Radius labels on circles. */
  labels: boolean;
}

export type GuideRole =
  | "circle"
  | "custom"
  | "phi"
  | "line"
  | "center"
  | "link"
  | "axis"
  | "extent"
  | "diagonal"
  | "golden"
  | "spiral"
  | "module"
  | "label";

export type GuideItem =
  | { type: "circle"; key: string; role: GuideRole; cx: number; cy: number; r: number; shapeId?: string }
  | { type: "line"; key: string; role: GuideRole; x1: number; y1: number; x2: number; y2: number; shapeId?: string }
  | { type: "path"; key: string; role: GuideRole; d: string }
  | { type: "text"; key: string; role: GuideRole; x: number; y: number; text: string; anchor: "start" | "middle" | "end"; shapeId?: string };

export type LogoLook = "solid" | "tint" | "outline" | "hidden";

export interface PresentationStyle {
  /** null = transparent. */
  background: string | null;
  gridColor: string;
  /** null = the colours of the upload. */
  logoColor: string | null;
  /** The theme put `logoColor` in because the logo's own colours would vanish on it. It is not part of the logo. */
  standIn?: boolean;
  /** The logo is meant to have one colour, and which one is left to the theme. */
  followsTheme?: boolean;
  look: LogoLook;
  lineWidth: number;
  /** 0..1 */
  gridOpacity: number;
}
