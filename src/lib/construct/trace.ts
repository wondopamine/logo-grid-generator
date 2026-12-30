import { penPaths, skeletonize, type PenPath, type Skeleton } from "./centerline";
import { boundsOf, pathLength, polylineData, resamplePath, signedArea, smoothPath, traceContours } from "./contour";
import { LEAST_PART } from "./flat-ink";
import { components, makeField, resampleField, signedDistance, type Field } from "./raster";
import {
  attachedSolids,
  closeGaps,
  closeLongest,
  countLooseLines,
  findRegions,
  gatherParts,
  isCompact,
  patchesOf,
  placeNames,
  regionField,
  regionOutline,
  splitSolids,
  takeParts,
  type PenDrawing,
  type RegionMap,
  type SolidPart,
} from "./regions";
import { separate, type Separated } from "./separate";
import {
  axisX,
  findAxis,
  findTilt,
  foldAxis,
  foldedContours,
  foldedParts,
  mirrorStray,
  pairParts,
  reflectLines,
  symmetrize,
  upright,
  uprightField,
  type Half,
  type MirrorAxis,
  type Tilt,
} from "./symmetry";
import {
  ARTBOARD,
  ARTWORK_SIZE,
  TraceError,
  type Box,
  type LeftOut,
  type Pt,
  type RasterImage,
  type SourceKind,
  type TracedLayer,
  type TraceOptions,
  type TraceResult,
} from "./types";

export const DEFAULT_TRACE_OPTIONS: TraceOptions = { kind: "auto", gapClose: 0.35, mirror: "auto", regionFill: {} };

/** Distance between traced points, in artboard units. */
const SPACING = 1.6;
/** Pixels per artboard unit where drawings are analysed. */
const DETAIL = 1;
/** Overlap with its mirror image from which clean artwork may have been built symmetric. */
const SYMMETRIC = 0.985;
/** Empty pixels kept around the ink, so that lines drawn to close a gap can bulge outwards. */
const MARGIN = 24;
/** Lines thicker than this share of the artwork are shapes, not outlines. */
const THICK = 0.12;
/** Artboard units. Halves of clean artwork that differ by less look the same to the eye. */
const NEARLY = 4;
/** Artboard units squared. A smaller solid part has no shape that could be told. */
const LEAST_SOLID = 14;
/** As a share of the drawing's size. With something this wide filled in, the drawing is made of areas and not of lines. */
const LARGEST_DOT = 0.3;
/** As a share of the largest part. Smaller ones are placed one by one when a drawing is evened out. */
const SMALL_PART = 0.05;
/** As a share of the artwork's size. Halves that a hand meant to be alike stray no more than this from each other. */
const SHAKY = 0.045;
/** Pixels per artboard unit that coarse clean artwork is enlarged to. */
const ENLARGED = 1.25;

const NO_SHAPE =
  "There is no closed shape in this drawing to fill. Join the ends of the line, or switch to Line to use the pen stroke itself.";

/** As a share of the drawing's size. Anything wider is an area, and its middle line says nothing about its shape. */
const WIDEST_LINE = 0.25;
const nothingIn = (half: Half) => `There is nothing in the ${half} half of this artwork to mirror.`;
const NO_LINE = "We couldn't find a line to follow in this drawing. It looks like a filled shape, so try Solid instead.";

/** A stage's result, in upload pixels. */
interface Drawing {
  layers: TracedLayer[];
  /** The same as they were before mirroring, if there was any. */
  source?: TracedLayer[];
  /** What gets fitted to the artboard. Does not depend on which regions are switched on. */
  frame: Box;
  /** See TraceResult. Here a count can be 0. */
  leftOut?: LeftOut;
  regions: { id: string; filled: boolean; outline: Pt[][] }[];
  mirror: TraceResult["mirror"];
}

/** Image -> clean sub-pixel paths on the artboard. Throws TraceError when nothing usable is found. */
export function traceImage(image: RasterImage, options: TraceOptions): TraceResult {
  const { bench, rough } = read(image);
  const detectedKind = rough ? bench.guessKind(options.gapClose) : "solid";
  const kind = options.kind === "auto" ? detectedKind : options.kind;
  const drawing =
    kind === "line"
      ? traceLines(bench, options, rough)
      : kind === "outline"
        ? traceOutline(bench, options, rough)
        : traceSolid(bench, options, rough);
  return { kind, detectedKind, rough, ...placeOnArtboard(drawing, image) };
}

interface Reading {
  bench: Workbench;
  rough: boolean;
}

/** What is known of the latest image, whichever way its ink is to be read. */
let latest = new WeakMap<RasterImage, Reading>();

function read(image: RasterImage): Reading {
  const known = latest.get(image);
  if (known) return known;
  const ink = separate(image);
  const bench = new Workbench(ink);
  const reading = { bench, rough: ink.photo || bench.isHandDrawn() };
  latest = new WeakMap([[image, reading]]);
  return reading;
}

/** The ink at a common working size, with the analysis steps that several stages share. */
class Workbench {
  readonly ink: Separated;
  /** Upload pixels per artboard unit. */
  readonly unit: number;
  /** All ink as one shape, DETAIL pixels per artboard unit, with an empty margin. */
  readonly cover: Field;
  /** Upload pixels per working pixel. */
  readonly scale: number;
  private readonly x0: number;
  private readonly y0: number;
  private pen: { drawing: PenDrawing; skeleton: Skeleton } | null = null;
  private map: { gapClose: number; regions: RegionMap } | null = null;

  constructor(ink: Separated) {
    this.ink = ink;
    const union = ink.layers.slice(1).reduce((all, layer) => {
      const data = all.data.slice();
      layer.cover.data.forEach((v, i) => v > data[i] && (data[i] = v));
      return { ...all, data };
    }, ink.layers[0].cover);
    const side = Math.max(union.width, union.height);
    this.unit = (side * ink.step) / ARTWORK_SIZE;
    const k = (ARTWORK_SIZE * DETAIL) / side;
    const margin = MARGIN / k;
    this.cover = resampleField(
      union,
      -margin,
      -margin,
      Math.ceil(union.width * k + 2 * MARGIN),
      Math.ceil(union.height * k + 2 * MARGIN),
      k,
    );
    this.scale = ink.step / k;
    this.x0 = ink.x0 - margin * ink.step;
    this.y0 = ink.y0 - margin * ink.step;
  }

  /** Working pixels -> upload pixels. */
  readonly toUpload = (p: Pt): Pt => ({ x: this.x0 + p.x * this.scale, y: this.y0 + p.y * this.scale });
  readonly lengthToUpload = (v: number) => v * this.scale;

  private get read() {
    if (this.pen) return this.pen;
    const whole = skeletonize(this.cover);
    const drawing = splitSolids(this.cover, whole, LEAST_SOLID * DETAIL * DETAIL);
    return (this.pen = { drawing, skeleton: drawing.solids.length > 0 ? skeletonize(drawing.lines) : whole });
  }

  /** The ink, taken for a pen drawing: its lines, and the parts that were filled in. */
  get drawing(): PenDrawing {
    return this.read.drawing;
  }

  /** Of the lines alone. */
  get skeleton(): Skeleton {
    return this.read.skeleton;
  }

  regions(gapClose: number): RegionMap {
    if (this.map?.gapClose !== gapClose) {
      const { graph, penWidth } = this.skeleton;
      const reach = gapClose * (0.2 * ARTWORK_SIZE * DETAIL + 3 * penWidth);
      this.map = { gapClose, regions: findRegions(closeGaps(this.drawing.lines, graph, penWidth, reach), penWidth) };
    }
    return this.map.regions;
  }

  /**
   * Clean graphics have stretches of true arc or straight line; a hand wobbles
   * everywhere. Only judged on drawings made of long thin lines.
   */
  isHandDrawn(): boolean {
    let area = 0;
    for (const v of this.cover.data) area += v;
    if (area > (ARTWORK_SIZE * DETAIL) ** 2 * 0.16) return false;
    const { penWidth, maxWidth } = this.skeleton;
    const size = ARTWORK_SIZE * DETAIL;
    if (maxWidth > size * 0.07 || penWidth > size * 0.04) return false;
    const WINDOW = 120 * DETAIL;
    // Coarse uploads are a little uneven themselves.
    const sourcePixel = this.ink.step / this.scale;
    const tolerance = 0.07 * Math.max(DETAIL, sourcePixel * 0.6);
    let total = 0;
    let windows = 0;
    let arcs = 0;
    for (const path of penPaths(this.drawing.lines, this.skeleton, 4).paths) {
      const length = pathLength(path.points, path.closed);
      total += length;
      const span = Math.round(WINDOW / 4);
      for (let i = 0; i + span < path.points.length; i += 6) {
        windows++;
        if (arcResidual(path.points.slice(i, i + span + 1)) < tolerance) arcs++;
      }
    }
    return windows >= 5 && windows * 24 > total * 0.7 && arcs < windows * 0.1;
  }

  /** Whether something is filled in that is too large for a dot. */
  hasArea(): boolean {
    return this.drawing.solids.some((part) => part.width > ARTWORK_SIZE * DETAIL * LARGEST_DOT);
  }

  guessKind(gapClose: number): SourceKind {
    const { penWidth, maxWidth, graph } = this.skeleton;
    const { width, height, data } = this.drawing.lines;
    const [w, h] = [width - 2 * MARGIN, height - 2 * MARGIN];
    const size = Math.max(w, h);
    let area = 0;
    for (const v of data) area += v;
    if (this.hasArea()) return "solid";
    if (maxWidth > size * 0.2 || (area > w * h * 0.42 && Math.min(w, h) > penWidth * 4)) return "solid";

    const { labels, regions } = this.regions(gapClose);
    const enclosed = regions.reduce((sum, r) => sum + r.area, 0);
    if (enclosed < w * h * 0.06) return "line";
    // Lines that touch no enclosed region are strokes in their own right.
    let loose = 0;
    let all = 0;
    const reach = penWidth * 0.9 + 1;
    for (const edge of graph.edges) {
      for (const p of edge.points) {
        all++;
        const touches = [0, 1, 2, 3, 4, 5, 6, 7].some((k) => {
          const x = Math.floor(p.x + Math.cos((k * Math.PI) / 4) * reach);
          const y = Math.floor(p.y + Math.sin((k * Math.PI) / 4) * reach);
          return x >= 0 && y >= 0 && x < width && y < height && labels[y * width + x] > 0;
        });
        if (!touches) loose++;
      }
    }
    return loose > all * 0.3 ? "line" : "outline";
  }
}

/** RMS distance of points from their best circle (or line). */
function arcResidual(points: Pt[]): number {
  const n = points.length;
  const a = points[0];
  const b = points[n - 1];
  const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const ux = (b.x - a.x) / l;
  const uy = (b.y - a.y) / l;
  // In the chord's frame a shallow arc is a parabola up to a tiny error; fit v = c0 + c1 u + c2 (u^2 + v^2).
  const m = [0, 0, 0, 0, 0, 0];
  const r = [0, 0, 0];
  const rows = points.map((p) => {
    const u = ((p.x - a.x) * ux + (p.y - a.y) * uy) / l - 0.5;
    const v = ((p.y - a.y) * ux - (p.x - a.x) * uy) / l;
    const q = u * u + v * v;
    m[0] += 1; m[1] += u; m[2] += q; m[3] += u * u; m[4] += u * q; m[5] += q * q;
    r[0] += v; r[1] += v * u; r[2] += v * q;
    return { u, v, q };
  });
  const c00 = m[3] * m[5] - m[4] * m[4];
  const c01 = m[2] * m[4] - m[1] * m[5];
  const c02 = m[1] * m[4] - m[2] * m[3];
  const det = m[0] * c00 + m[1] * c01 + m[2] * c02;
  if (Math.abs(det) < 1e-12) return 0;
  const c11 = m[0] * m[5] - m[2] * m[2];
  const c12 = m[1] * m[2] - m[0] * m[4];
  const c22 = m[0] * m[3] - m[1] * m[1];
  const c0 = (c00 * r[0] + c01 * r[1] + c02 * r[2]) / det;
  const c1 = (c01 * r[0] + c11 * r[1] + c12 * r[2]) / det;
  const c2 = (c02 * r[0] + c12 * r[1] + c22 * r[2]) / det;
  const error = rows.reduce((s, { u, v, q }) => s + (v - c0 - c1 * u - c2 * q) ** 2, 0);
  return Math.sqrt(error / n) * l;
}

const meanWidth = (loop: Pt[]) => (2 * Math.abs(signedArea(loop))) / pathLength(loop, true);

/** Points each way that the edge of a drawing is smoothed over. */
const SMOOTHING = 5;

/** The edge of something drawn by hand, evenly spaced and without its roughest bumps. */
function softly(loop: Pt[], middle?: number): Pt[] {
  const points = resamplePath(loop, true, SPACING * DETAIL, middle);
  // On the edge of a dot that is a good part of the way round, and would flatten it.
  return smoothPath(points, true, Math.min(SMOOTHING, Math.floor(points.length / 9)));
}

/** White left between the strokes of a marker, as opposed to a hole that was drawn on purpose. */
const isSliver = (loop: Pt[], size: number) => meanWidth(loop) < size * 0.02;

const fillLayer = (color: string, loops: Pt[][], index = 0): TracedLayer => ({
  id: `layer-${index}`,
  color,
  mode: "fill",
  strokeWidth: 0,
  paths: loops.map((points) => ({ points, closed: true })),
});

interface Mirrored {
  axis: MirrorAxis;
  applied: boolean;
  /** The half that was copied over. Null when nothing was, or when both were evened out. */
  kept: Half | null;
  /** How far the drawing was turned upright first. */
  tilt: Tilt;
  /** The outlines of this drawing, or of another on the same sheet, once it is mirrored. */
  contours: (drawing: Field) => Pt[][];
  /** The same for its small solid parts, given as coverage. */
  dots: (parts: Field) => Pt[][];
}

const UPRIGHT: Tilt = { angle: 0, x: 0, y: 0 };

const AS_DRAWN: Omit<Mirrored, "axis"> = {
  applied: false,
  kept: null,
  tilt: UPRIGHT,
  contours: (drawing) => traceContours(drawing, 0),
  dots: (parts) => traceContours(parts, 0.5),
};

/** The half to keep if the artwork has to be folded. */
const halfOf = (mode: TraceOptions["mirror"]): Half => (mode === "right" ? "right" : "left");

/** Whether artwork is mirrored that is not nearly symmetric. */
const isTold = (mode: TraceOptions["mirror"]) => mode === "on" || mode === "right";

const mirrorResult = (x: number, axis: MirrorAxis, applied: boolean, kept: Half | null): TraceResult["mirror"] => ({
  x,
  score: axis.score,
  applied,
  reflected: kept !== null,
  ...(kept ? { kept } : {}),
});

/** Stands a drawing upright and averages its halves. `distance` turns a drawing into signed distances. */
function evenOut(drawn: Field, distance: (drawing: Field) => Field, best: MirrorAxis): { axis: MirrorAxis; tilt: Tilt; standing: Field; even: (drawing: Field) => Field } {
  const flat = distance(drawn);
  const tilt = findTilt(flat);
  const standing = uprightField(flat, tilt);
  const axis = tilt.angle === 0 ? best : findAxis(standing, 0);
  const even = (drawing: Field) => symmetrize(drawing === drawn ? standing : uprightField(distance(drawing), tilt), axis);
  return { axis, tilt, standing, even };
}

/** Evens out the small parts of a drawing. Null when they are not symmetric at all, like an eye on one side only. */
function evenDots(parts: Field, { axis, tilt }: { axis: MirrorAxis; tilt: Tilt }): Field | null {
  return pairParts(uprightField(signedDistance(parts), tilt), axis, SHAKY * ARTWORK_SIZE * DETAIL);
}

/** Folds a drawing and its small parts, both about the same axis. */
const folded = (axis: MirrorAxis, kept: Half): Mirrored => ({
  axis,
  applied: true,
  kept,
  tilt: UPRIGHT,
  contours: (drawing) => foldedContours(drawing, 0, axis, kept),
  dots: (parts) => foldedParts(parts, axis, kept),
});

/**
 * Decides whether and how to mirror a hand drawing, which is positive in the shape. A drawing
 * that strays from its own mirror image no more than a shaky hand would is evened out.
 * Anything else is left alone, or folded if the user asks for a mirrored logo anyway.
 * `parts` are the small solid parts of the same drawing.
 */
function judgeMirror(drawn: Field, distance: (drawing: Field) => Field, mode: TraceOptions["mirror"], parts: Field | null): Mirrored {
  const best = findAxis(drawn, 0);
  const asDrawn: Mirrored = { ...AS_DRAWN, axis: best };
  if (mode === "off") return asDrawn;
  if (best.score >= 0.75) {
    const near = evenOut(drawn, distance, best);
    const stray = () => mirrorStray(near.standing, traceContours(near.standing, 0).flat(), near.axis, 0.97);
    if (near.axis.score >= 0.88 && stray() <= ARTWORK_SIZE * DETAIL * SHAKY && (!parts || evenDots(parts, near))) {
      const dots = (cover: Field) => traceContours(evenDots(cover, near) ?? uprightField(signedDistance(cover), near.tilt), 0);
      return { ...near, applied: true, kept: null, contours: (drawing) => traceContours(near.even(drawing), 0), dots };
    }
  }
  if (!isTold(mode)) return asDrawn;
  return folded(foldAxis(drawn, [drawn], 0, best, halfOf(mode)), halfOf(mode));
}

function traceSolid(bench: Workbench, options: TraceOptions, rough: boolean): Drawing {
  const { ink, unit } = bench;
  if (rough) {
    // Small parts beside a large shape hardly count when it is evened out, and would be lost.
    // Dashes are not among them: compression leaves rows of those along the edge of a dark table.
    const patches = patchesOf(bench.cover);
    const most = SMALL_PART * Math.max(...patches.areas);
    const isDot = (part: SolidPart) => part.area < most && part.area >= LEAST_SOLID * DETAIL * DETAIL && isCompact(part);
    const { rest, parts } = takeParts(bench.cover, patches, Infinity, isDot);
    const small = parts.length > 0 ? gatherParts(parts, rest.width, rest.height) : null;
    const shape = signedDistance(rest);
    const mirrored = judgeMirror(shape, (drawing) => drawing, options.mirror, small);
    const { axis, applied, kept } = mirrored;
    const mirrorX = axisX(axis);
    const draw = ({ contours, dots }: Pick<Mirrored, "contours" | "dots">, middle?: number) => {
      const size = ARTWORK_SIZE * DETAIL;
      const loops = contours(shape);
      const least = 0.004 * Math.max(...loops.map((l) => Math.abs(signedArea(l))));
      // A dot beside a large shape was drawn, a speck of white inside one was not.
      const isDrawn = (area: number) => area > Math.min(least, (0.014 * size) ** 2);
      const edges = loops.filter((l) => (signedArea(l) > 0 ? isDrawn(signedArea(l)) : -signedArea(l) > least && !isSliver(l, size)));
      return [...edges, ...(small ? dots(small) : [])].map((l) => softly(l, middle).map(bench.toUpload));
    };
    const paths = draw(mirrored, applied ? mirrorX : undefined);
    const { color } = ink.layers[0];
    return {
      layers: [fillLayer(color, paths)],
      source: applied ? [fillLayer(color, draw(AS_DRAWN))] : undefined,
      frame: boundsOf(paths),
      regions: [],
      mirror: mirrorResult(bench.toUpload({ x: mirrorX, y: 0 }).x, axis, applied, kept),
    };
  }

  // Clean art: read the edge straight off the original pixels unless they are very coarse.
  const { width, height } = ink.layers[0].cover;
  const density = Math.max(width, height) / ARTWORK_SIZE;
  const zoom = density < 0.6 ? ENLARGED / density : 1;
  const pad = zoom > 1 ? 3 : 0;
  const covers = ink.layers.map(({ cover }) =>
    zoom > 1
      ? resampleField(cover, -pad, -pad, Math.ceil((width + 2 * pad) * zoom), Math.ceil((height + 2 * pad) * zoom), zoom)
      : cover,
  );
  const place = (p: Pt): Pt => ({ x: ink.x0 + (p.x / zoom - pad) * ink.step, y: ink.y0 + (p.y / zoom - pad) * ink.step });
  const all = makeField(covers[0].width, covers[0].height);
  for (const c of covers) c.data.forEach((v, i) => v > all.data[i] && (all.data[i] = v));
  const best = findAxis(all, 0.5);
  const contours = covers.map((cover) => traceContours(cover, 0.5));
  const told = isTold(options.mirror);
  const half = halfOf(options.mirror);
  const distances = told || (options.mirror === "auto" && best.score > SYMMETRIC) ? covers.map(signedDistance) : null;
  // Artwork that was built symmetric stays symmetric. Every part has to agree to within a pixel, or a small detail would be lost.
  // Told to mirror, what differs by no more than the eye can see is evened out as well.
  const leeway = Math.max(1.2, told ? NEARLY * density : 0) * zoom;
  const near = distances !== null && distances.every((d, i) => mirrorStray(d, contours[i].flat(), best, 1) < leeway);
  const reflected = told && !near;
  const applied = near || reflected;
  const axis = reflected ? foldAxis(all, covers, 0.5, best, half) : best;
  const mirrorX = place({ x: axisX(axis), y: 0 }).x;
  const mirrored = (i: number) =>
    reflected ? foldedContours(covers[i], 0.5, axis, half) : distances && near ? traceContours(symmetrize(distances[i], axis), 0) : contours[i];

  // Thin tips break up into crumbs, which are not parts of their own.
  const isPart = (l: Pt[]) => {
    const area = Math.abs(signedArea(l)) / (zoom * zoom);
    return area * ink.step * ink.step > 14 * unit * unit || (area >= LEAST_PART && meanWidth(l) / zoom >= 1.3);
  };
  const step = SPACING * unit;
  const outline = (loops: Pt[][], middle?: number) =>
    loops
      .filter(isPart)
      .map((l) => {
        const even = resamplePath(l.map(place), true, step, middle);
        // One source pixel spans several points here, so its stair steps can be told from corners.
        return zoom > 1 ? smoothPath(even, true, Math.round((1.6 * ink.step) / step), 0.22 * ink.step) : even;
      });
  const draw = (loopsOf: (i: number) => Pt[][], middle?: number) =>
    ink.layers.map(({ color }, i) => fillLayer(color, outline(loopsOf(i), middle), i)).filter((l) => l.paths.length > 0);
  const layers = draw(mirrored, applied ? mirrorX : undefined);
  const { specks } = ink.layers[0];
  const parts = contours.flatMap((loops) => loops.filter(isPart));
  const leftOut = { specks: specks && specks.beyond + countWithout(all, parts, specks.least * zoom * zoom), strips: specks?.strips };
  return {
    layers,
    leftOut,
    source: applied ? draw((i) => contours[i]) : undefined,
    frame: boundsOf(layers.flatMap((l) => l.paths.map((p) => p.points))),
    regions: [],
    mirror: mirrorResult(mirrorX, axis, applied, reflected ? half : null),
  };
}

/** Separate patches of ink of at least `least` pixels that none of the loops goes around. */
function countWithout(cover: Field, loops: Pt[][], least: number): number {
  const { width, height, data } = cover;
  const { labels, areas } = components(width, height, (i) => data[i] > 0.25, true);
  const traced = new Set<number>();
  for (const [{ x, y }] of loops) {
    // One of the pixels around a point of the edge is ink.
    for (const v of [Math.floor(y - 0.5), Math.ceil(y - 0.5)]) {
      for (const u of [Math.floor(x - 0.5), Math.ceil(x - 0.5)]) if (u >= 0 && v >= 0 && u < width && v < height) traced.add(labels[v * width + u]);
    }
  }
  return areas.filter((area, id) => id > 0 && area >= least && !traced.has(id)).length;
}

function traceOutline(bench: Workbench, options: TraceOptions, rough: boolean): Drawing {
  const { skeleton } = bench;
  // Already filled in: its edge is the outline.
  if (skeleton.penWidth > ARTWORK_SIZE * DETAIL * THICK || (!rough && bench.hasArea())) return traceSolid(bench, options, rough);
  let map = bench.regions(options.gapClose);
  if (map.regions.length === 0) {
    const closed = closeLongest(bench.drawing.lines, skeleton.graph, skeleton.penWidth);
    if (closed) map = findRegions(closed, skeleton.penWidth);
  }
  if (map.regions.length === 0) {
    if (!rough || skeleton.maxWidth > ARTWORK_SIZE * DETAIL * THICK) return traceSolid(bench, options, rough);
    throw new TraceError(NO_SHAPE);
  }

  const everything = regionField(map, new Set(map.regions.map((r) => r.label)));
  const chosen = new Set(map.regions.filter((r) => options.regionFill[r.id] ?? r.solid).map((r) => r.label));
  const field = chosen.size === map.regions.length ? everything : regionField(map, chosen);
  const { width, height } = field;
  // By their place on the sheet, which does not depend on the areas around them.
  const name = placeNames("d", { x: 0, y: 0 }, ARTWORK_SIZE * DETAIL);
  const solids = bench.drawing.solids.map((part) => {
    const within = chosen.has(map.labels[Math.floor(part.heart.y) * width + Math.floor(part.heart.x)]);
    // On white it is ink. In a shape that is filled it can only be seen as a hole, like an eye.
    const id = name(part.heart);
    return { ...part, id, within, filled: options.regionFill[id] ?? !within };
  });
  const seen = solids.filter(({ filled, within }) => filled !== within);
  const gather = (parts: SolidPart[]) => (parts.length > 0 ? gatherParts(parts, width, height) : null);
  const small = gather(seen);
  const mode = chosen.size > 0 ? options.mirror : "off";
  const mirrored = judgeMirror(field, (drawing) => signedDistance(asCover(drawing)), mode, small);
  const { axis, applied, kept, tilt } = mirrored;
  const mirrorX = axisX(axis);
  const draw = ({ contours, dots }: Pick<Mirrored, "contours" | "dots">, areas: Field, parts: Field | null, middle?: number) => {
    const edges = contours(areas).filter((l) => Math.abs(signedArea(l)) > skeleton.penWidth ** 2 * 2);
    const spots = parts ? dots(parts).map((l) => (isInside(l[0], edges) ? [...l].reverse() : l)) : [];
    return [...edges, ...spots].map((l) => softly(l, middle).map(bench.toUpload));
  };
  const middle = applied ? mirrorX : undefined;
  const paths = draw(mirrored, field, small, middle);
  const isAll = chosen.size === map.regions.length && seen.length === solids.length;
  const attached = attachedSolids(bench.drawing.lines, skeleton);
  const { color } = bench.ink.layers[0];
  const region = (id: string, filled: boolean, loops: Pt[][]) => ({
    id,
    filled,
    outline: loops.map((l) => resamplePath(l, true, 3 * DETAIL).map((p) => bench.toUpload(upright(p, tilt)))),
  });
  return {
    layers: [fillLayer(color, paths)],
    source: applied ? [fillLayer(color, draw(AS_DRAWN, field, small))] : undefined,
    frame: boundsOf(isAll ? paths : draw(mirrored, everything, gather(solids), middle)),
    regions: [
      ...map.regions.map((r) => region(r.id, chosen.has(r.label), regionOutline(map, r.label))),
      ...solids.map((part) => region(part.id, part.filled, traceContours(part.cover, 0.5).map((l) => l.map((p) => ({ x: p.x + part.x, y: p.y + part.y }))))),
    ],
    mirror: mirrorResult(bench.toUpload({ x: mirrorX, y: 0 }).x, axis, applied, kept),
    leftOut: {
      specks: specksOf(bench),
      solids: attached.round.length + attached.others,
      lines: countLooseLines(map, bench.drawing.lines, skeleton),
    },
  };
}

/** Whether a point lies in what these loops paint. */
function isInside({ x, y }: Pt, loops: Pt[][]): boolean {
  let inside = false;
  for (const loop of loops) {
    loop.forEach((b, i) => {
      const a = loop[(i || loop.length) - 1];
      if (a.y > y !== b.y > y && x < a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y)) inside = !inside;
    });
  }
  return inside;
}

/** Separate parts of clean artwork that were too small to keep in a pen drawing. */
function specksOf(bench: Workbench): number {
  const { specks } = bench.ink.layers[0];
  if (!specks) return 0;
  // Areas in pixels of the upload.
  const size = (bench.scale / bench.ink.step) ** 2;
  return specks.beyond + bench.drawing.crumbs.filter((area) => area * size >= specks.least).length;
}

/** A field that is 0 at the edge and roughly a distance next to it, as 0..1 coverage. */
function asCover(field: Field): Field {
  const out = makeField(field.width, field.height);
  field.data.forEach((v, i) => (out.data[i] = Math.min(1, Math.max(0, v + 0.5))));
  return out;
}

function traceLines(bench: Workbench, options: TraceOptions, rough: boolean): Drawing {
  // A hand that stops just short of its starting point meant to close the loop; a clean graphic means its gaps.
  const gap = rough ? ARTWORK_SIZE * DETAIL * 0.03 : 0;
  const { lines, solids } = bench.drawing;
  const attached = attachedSolids(lines, bench.skeleton);
  const under = attached.round.length > 0 ? gatherParts(attached.round, lines.width, lines.height) : null;
  const drawn = penPaths(lines, bench.skeleton, SPACING * DETAIL, gap, under);
  const { width, height } = boundsOf(drawn.paths.map((p) => p.points), drawn.width / 2);
  if (drawn.paths.length === 0 || drawn.width > WIDEST_LINE * Math.max(width, height)) throw new TraceError(NO_LINE);
  const parts = [...solids, ...attached.round];
  const small = parts.length > 0 ? gatherParts(parts, lines.width, lines.height) : null;
  const mirrored = isTold(options.mirror) ? mirrorLines(lines, drawn.paths, bench.skeleton.penWidth, gap, small, halfOf(options.mirror)) : null;
  const strokeWidth = bench.lengthToUpload(drawn.width);
  const { color } = bench.ink.layers[0];
  const layersOf = (paths: PenPath[], dots: Pt[][], middle?: number): TracedLayer[] => [
    { id: "layer-0", color, mode: "stroke", strokeWidth, paths: paths.map((p) => ({ points: p.points.map(bench.toUpload), closed: p.closed })) },
    ...(dots.length > 0 ? [fillLayer(color, dots.map((l) => softly(l, middle).map(bench.toUpload)), 1)] : []),
  ];
  const asDrawn = layersOf(drawn.paths, small ? traceContours(small, 0.5) : []);
  const layers = mirrored ? layersOf(mirrored.paths, mirrored.dots, axisX(mirrored.axis)) : asDrawn;
  const axis = mirrored?.axis ?? findAxis(bandOf(lines), 0);
  const boxes = layers.map((l) => boundsOf(l.paths.map((p) => p.points), l.strokeWidth / 2)).filter((box) => box.width > 0);
  return {
    layers,
    source: mirrored ? asDrawn : undefined,
    frame: boundsOf(boxes.map((box) => [box, { x: box.x + box.width, y: box.y + box.height }])),
    regions: [],
    mirror: mirrorResult(bench.toUpload({ x: axisX(axis), y: 0 }).x, axis, mirrored !== null, mirrored?.kept ?? null),
    leftOut: { specks: specksOf(bench), solids: attached.others },
  };
}

/**
 * Two thin lines hardly ever overlap, however alike they are. This is the line as a broad
 * band, to be judged and evened out in its place.
 */
function bandOf(cover: Field): Field {
  const WIDTH = ARTWORK_SIZE * DETAIL * 0.022;
  const band = signedDistance(cover);
  for (let i = 0; i < band.data.length; i++) band.data[i] += WIDTH;
  return band;
}

interface MirroredLines {
  paths: PenPath[];
  /** Edges of the solid parts. */
  dots: Pt[][];
  axis: MirrorAxis;
  kept: Half | null;
}

function mirrorLines(cover: Field, paths: PenPath[], pen: number, gap: number, small: Field | null, half: Half): MirroredLines {
  const band = bandOf(cover);
  const best = findAxis(band, 0);
  const near = evenOut(band, (drawing) => drawing, best);
  const dots = small && evenDots(small, near);
  if (near.axis.score > 0.7 && (dots || !small)) {
    const evened = asCover(near.even(band));
    const middles = penPaths(evened, skeletonize(evened), SPACING * DETAIL, gap).paths;
    // Details smaller than the band melt together, and then its middle says little about the drawing.
    const length = (list: PenPath[]) => list.reduce((sum, p) => sum + pathLength(p.points, p.closed), 0);
    if (Math.abs(length(middles) / length(paths) - 1) < 0.25) return { paths: middles, dots: dots ? traceContours(dots, 0) : [], axis: near.axis, kept: null };
  }
  const axis = foldAxis(band, [band], 0, best, half);
  const x = axisX(axis);
  const halves = reflectLines(paths, x, pen, half).map(({ points, closed }) => ({ points: resamplePath(points, closed, SPACING * DETAIL, closed ? x : undefined), closed }));
  return { paths: halves, dots: small ? foldedParts(small, axis, half) : [], axis, kept: half };
}

/** Without what is zero, or nothing at all when it all is. */
function missing(leftOut: LeftOut = {}): { leftOut?: LeftOut } {
  const counts = Object.entries(leftOut).filter(([, count]) => count);
  return counts.length > 0 ? { leftOut: Object.fromEntries(counts) } : {};
}

function placeOnArtboard(drawing: Drawing, image: RasterImage): Omit<TraceResult, "kind" | "detectedKind" | "rough"> {
  const { frame, mirror } = drawing;
  if (!(Math.max(frame.width, frame.height) > 0) && mirror.kept) throw new TraceError(nothingIn(mirror.kept));
  const k = ARTWORK_SIZE / Math.max(frame.width, frame.height);
  const cx = mirror.applied ? mirror.x : frame.x + frame.width / 2;
  const cy = frame.y + frame.height / 2;
  const place = (p: Pt): Pt => ({ x: ARTBOARD / 2 + (p.x - cx) * k, y: ARTBOARD / 2 + (p.y - cy) * k });
  const size = (p: PenPath) => (p.closed ? Math.abs(signedArea(p.points)) : pathLength(p.points, false));
  const placeLayer = (layer: TracedLayer): TracedLayer => ({
    ...layer,
    strokeWidth: layer.strokeWidth * k,
    paths: [...layer.paths]
      .sort((a, b) => size(b) - size(a))
      .map((p) => ({ points: p.points.map(place), closed: p.closed })),
  });
  const layers = drawing.layers.map(placeLayer);
  const origin = place({ x: 0, y: 0 });
  const painted = layers.flatMap((l) => l.paths.map((p) => p.points));
  const pad = Math.max(0, ...layers.map((l) => l.strokeWidth / 2));
  return {
    layers,
    ...(drawing.source ? { source: drawing.source.map(placeLayer) } : {}),
    ...missing(drawing.leftOut),
    regions: drawing.regions.map((r) => {
      const loops = r.outline.map((l) => l.map(place));
      return {
        id: r.id,
        filled: r.filled,
        d: loops.map((l) => polylineData(l, true)).join(""),
        area: loops.reduce((sum, l) => sum + signedArea(l), 0),
      };
    }),
    bounds: painted.length > 0 ? boundsOf(painted, pad) : { x: 0, y: 0, width: 0, height: 0 },
    imageBox: { x: origin.x, y: origin.y, width: image.width * k, height: image.height * k },
    pixelSize: k,
    mirror: { ...mirror, x: place({ x: mirror.x, y: 0 }).x },
  };
}
