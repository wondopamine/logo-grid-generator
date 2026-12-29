import { penPaths, skeletonize, type PenPath, type Skeleton } from "./centerline";
import { boundsOf, pathLength, polylineData, resamplePath, signedArea, smoothPath, traceContours } from "./contour";
import { makeField, resampleField, signedDistance, type Field } from "./raster";
import { closeGaps, closeLongest, findRegions, regionField, regionOutline, type RegionMap } from "./regions";
import { separate, type Separated } from "./separate";
import {
  axisX,
  findAxis,
  findTilt,
  mirrorStray,
  symmetrize,
  upright,
  uprightField,
  type MirrorAxis,
  type Tilt,
} from "./symmetry";
import {
  ARTBOARD,
  ARTWORK_SIZE,
  TraceError,
  type Box,
  type Pt,
  type RasterImage,
  type SourceKind,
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
/** Pixels per artboard unit that coarse clean artwork is enlarged to. */
const ENLARGED = 1.25;

const NO_SHAPE =
  "There is no closed shape in this drawing to fill. Join the ends of the line, or switch to Line to use the pen stroke itself.";

/** As a share of the drawing's size. Anything wider is an area, and its middle line says nothing about its shape. */
const WIDEST_LINE = 0.25;
const NO_LINE = "We couldn't find a line to follow in this drawing. It looks like a filled shape, so try Solid instead.";

/** A stage's result, in upload pixels. */
interface Drawing {
  layers: { color: string; mode: "fill" | "stroke"; strokeWidth: number; paths: PenPath[] }[];
  /** What gets fitted to the artboard. Does not depend on which regions are switched on. */
  frame: Box;
  regions: { id: string; filled: boolean; outline: Pt[][] }[];
  mirror: { x: number; score: number; applied: boolean };
}

/** Image -> clean sub-pixel paths on the artboard. Throws TraceError when nothing usable is found. */
export function traceImage(image: RasterImage, options: TraceOptions): TraceResult {
  const ink = separate(image);
  const bench = new Workbench(ink, options.gapClose);
  const rough = ink.photo || bench.isHandDrawn();
  const detectedKind = rough ? bench.guessKind() : "solid";
  const kind = options.kind === "auto" ? detectedKind : options.kind;
  const drawing =
    kind === "line"
      ? traceLines(bench, options, rough)
      : kind === "outline"
        ? traceOutline(bench, options, rough)
        : traceSolid(bench, options, rough);
  return { kind, detectedKind, rough, ...placeOnArtboard(drawing, image) };
}

/** The ink at a common working size, with the analysis steps that several stages share. */
class Workbench {
  readonly ink: Separated;
  private readonly gapClose: number;
  /** Upload pixels per artboard unit. */
  readonly unit: number;
  /** All ink as one shape, DETAIL pixels per artboard unit, with an empty margin. */
  readonly cover: Field;
  private readonly x0: number;
  private readonly y0: number;
  /** Upload pixels per working pixel. */
  private readonly scale: number;
  private bones: Skeleton | null = null;
  private map: RegionMap | null = null;

  constructor(ink: Separated, gapClose: number) {
    this.ink = ink;
    this.gapClose = gapClose;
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

  get skeleton(): Skeleton {
    return (this.bones ??= skeletonize(this.cover));
  }

  get regions(): RegionMap {
    if (this.map) return this.map;
    const { graph, penWidth } = this.skeleton;
    const reach = this.gapClose * (0.2 * ARTWORK_SIZE * DETAIL + 3 * penWidth);
    return (this.map = findRegions(closeGaps(this.cover, graph, penWidth, reach), penWidth));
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
    for (const path of penPaths(this.cover, this.skeleton, 4).paths) {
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

  guessKind(): SourceKind {
    const { penWidth, maxWidth, graph } = this.skeleton;
    const { width, height, data } = this.cover;
    const [w, h] = [width - 2 * MARGIN, height - 2 * MARGIN];
    const size = Math.max(w, h);
    let area = 0;
    for (const v of data) area += v;
    if (maxWidth > size * 0.2 || (area > w * h * 0.42 && Math.min(w, h) > penWidth * 4)) return "solid";

    const { labels, regions } = this.regions;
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

/** White left between the strokes of a marker, as opposed to a hole that was drawn on purpose. */
const isSliver = (loop: Pt[], size: number) => (2 * Math.abs(signedArea(loop))) / pathLength(loop, true) < size * 0.02;

const closedPaths = (loops: Pt[][]): PenPath[] => loops.map((points) => ({ points, closed: true }));

interface Mirrored {
  axis: MirrorAxis;
  applied: boolean;
  tilt: Tilt;
  /** The signed distance the axis refers to: turned upright if mirroring is applied. */
  shape: () => Field;
}

const UPRIGHT: Tilt = { angle: 0, x: 0, y: 0 };

/**
 * Decides whether to mirror a hand drawing. On "auto" it has to stray from its
 * own mirror image no more than a shaky hand would. `inside` is positive in the shape.
 */
function judgeMirror(inside: Field, distance: () => Field, mode: TraceOptions["mirror"]): Mirrored {
  const asDrawn: Mirrored = { axis: findAxis(inside, 0), applied: false, tilt: UPRIGHT, shape: distance };
  if (mode === "off" || (mode === "auto" && asDrawn.axis.score < 0.75)) return asDrawn;
  const drawn = distance();
  const tilt = findTilt(drawn);
  const standing = uprightField(drawn, tilt);
  const axis = tilt.angle === 0 ? asDrawn.axis : findAxis(standing, 0);
  if (mode === "auto") {
    if (axis.score < 0.88) return asDrawn;
    const stray = mirrorStray(standing, traceContours(standing, 0).flat(), axis, 0.97);
    if (stray > ARTWORK_SIZE * DETAIL * 0.045) return asDrawn;
  }
  return { axis, applied: true, tilt, shape: () => standing };
}

function traceSolid(bench: Workbench, options: TraceOptions, rough: boolean): Drawing {
  const { ink, unit } = bench;
  const step = SPACING * unit;
  if (rough) {
    const shape = signedDistance(bench.cover);
    const size = ARTWORK_SIZE * DETAIL;
    const { axis, applied, shape: settled } = judgeMirror(shape, () => shape, options.mirror);
    const loops = traceContours(applied ? symmetrize(settled(), axis) : shape, 0);
    const largest = Math.max(...loops.map((l) => Math.abs(signedArea(l))));
    const mirrorX = axisX(axis);
    const paths = loops
      .filter((l) => Math.abs(signedArea(l)) > largest * 0.004 && !(signedArea(l) < 0 && isSliver(l, size)))
      .map((l) => smoothPath(resamplePath(l, true, SPACING * DETAIL, applied ? mirrorX : undefined), true, 5).map(bench.toUpload));
    return {
      layers: [{ color: ink.layers[0].color, mode: "fill", strokeWidth: 0, paths: closedPaths(paths) }],
      frame: boundsOf(paths),
      regions: [],
      mirror: { x: bench.toUpload({ x: mirrorX, y: 0 }).x, score: axis.score, applied },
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
  const axis = findAxis(all, 0.5);
  const contours = covers.map((cover) => traceContours(cover, 0.5));
  const distances = options.mirror === "on" || (options.mirror === "auto" && axis.score > SYMMETRIC) ? covers.map(signedDistance) : null;
  // Artwork that was built symmetric stays symmetric. Every part has to agree to within a pixel, or a small detail would be lost.
  const applied =
    distances !== null &&
    (options.mirror === "on" || distances.every((d, i) => mirrorStray(d, contours[i].flat(), axis, 1) < 1.2 * zoom));
  const mirrorX = place({ x: axisX(axis), y: 0 }).x;
  const layers = covers.map((_, i) => {
    const loops = applied ? traceContours(symmetrize(distances[i], axis), 0) : contours[i];
    const paths = loops
      .map((l) => l.map(place))
      .filter((l) => Math.abs(signedArea(l)) > 14 * unit * unit)
      .map((l) => {
        const even = resamplePath(l, true, step, applied ? mirrorX : undefined);
        // One source pixel spans several points here, so its stair steps can be told from corners.
        return zoom > 1 ? smoothPath(even, true, Math.round((1.6 * ink.step) / step), 0.22 * ink.step) : even;
      });
    return { color: ink.layers[i].color, mode: "fill" as const, strokeWidth: 0, paths: closedPaths(paths) };
  });
  return {
    layers: layers.filter((l) => l.paths.length > 0),
    frame: boundsOf(layers.flatMap((l) => l.paths.map((p) => p.points))),
    regions: [],
    mirror: { x: mirrorX, score: axis.score, applied },
  };
}

function traceOutline(bench: Workbench, options: TraceOptions, rough: boolean): Drawing {
  const { skeleton } = bench;
  // Already filled in: its edge is the outline.
  if (skeleton.penWidth > ARTWORK_SIZE * DETAIL * THICK) return traceSolid(bench, options, rough);
  let map = bench.regions;
  if (map.regions.length === 0) {
    const closed = closeLongest(bench.cover, skeleton.graph, skeleton.penWidth);
    if (closed) map = findRegions(closed, skeleton.penWidth);
  }
  if (map.regions.length === 0) {
    if (!rough || skeleton.maxWidth > ARTWORK_SIZE * DETAIL * THICK) return traceSolid(bench, options, rough);
    throw new TraceError(NO_SHAPE);
  }

  const everything = regionField(map, new Set(map.regions.map((r) => r.label)));
  const chosen = new Set(map.regions.filter((r) => options.regionFill[r.id] ?? r.solid).map((r) => r.label));
  const field = chosen.size === map.regions.length ? everything : regionField(map, chosen);
  const mirrored =
    chosen.size > 0
      ? judgeMirror(field, () => signedDistance(asCover(field)), options.mirror)
      : { axis: { sum: field.width - 1, score: 0 }, applied: false, tilt: UPRIGHT, shape: () => field };
  const { axis, applied, tilt } = mirrored;
  const mirrorX = axisX(axis);
  const outline = (loops: Pt[][]) =>
    loops
      .filter((l) => Math.abs(signedArea(l)) > skeleton.penWidth ** 2 * 2)
      .map((l) => smoothPath(resamplePath(l, true, SPACING * DETAIL, applied ? mirrorX : undefined), true, 5).map(bench.toUpload));
  const paths = outline(traceContours(applied ? symmetrize(mirrored.shape(), axis) : field, 0));
  const frame = () => {
    if (chosen.size === map.regions.length) return boundsOf(paths);
    const whole = applied ? symmetrize(uprightField(signedDistance(asCover(everything)), tilt), axis) : everything;
    return boundsOf(outline(traceContours(whole, 0)));
  };
  return {
    layers: [{ color: bench.ink.layers[0].color, mode: "fill", strokeWidth: 0, paths: closedPaths(paths) }],
    frame: frame(),
    regions: map.regions.map((r) => ({
      id: r.id,
      filled: chosen.has(r.label),
      outline: regionOutline(map, r.label).map((l) =>
        resamplePath(l, true, 3 * DETAIL).map((p) => bench.toUpload(applied ? upright(p, tilt) : p)),
      ),
    })),
    mirror: { x: bench.toUpload({ x: mirrorX, y: 0 }).x, score: axis.score, applied },
  };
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
  const drawn = penPaths(bench.cover, bench.skeleton, SPACING * DETAIL, gap);
  const { width, height } = boundsOf(drawn.paths.map((p) => p.points), drawn.width / 2);
  if (drawn.paths.length === 0 || drawn.width > WIDEST_LINE * Math.max(width, height)) throw new TraceError(NO_LINE);
  // Two thin lines hardly ever overlap, however alike they are. Judge and mirror the line
  // as a broad band instead and take the band's middle.
  const BAND = ARTWORK_SIZE * DETAIL * 0.022;
  const band = signedDistance(bench.cover);
  for (let i = 0; i < band.data.length; i++) band.data[i] += BAND;
  const mirrored = judgeMirror(band, () => band, options.mirror === "on" ? "on" : "off");
  let applied = mirrored.applied && mirrored.axis.score > 0.7;
  let { paths } = drawn;
  if (applied) {
    const cover = asCover(symmetrize(mirrored.shape(), mirrored.axis));
    const even = penPaths(cover, skeletonize(cover), SPACING * DETAIL, gap).paths;
    // Details smaller than the band melt together; then the drawing is better left as it is.
    const length = (list: PenPath[]) => list.reduce((sum, p) => sum + pathLength(p.points, p.closed), 0);
    applied = Math.abs(length(even) / length(paths) - 1) < 0.25;
    if (applied) paths = even;
  }
  const strokes = paths.map((p) => ({ points: p.points.map(bench.toUpload), closed: p.closed }));
  const strokeWidth = bench.lengthToUpload(drawn.width);
  return {
    layers: [{ color: bench.ink.layers[0].color, mode: "stroke", strokeWidth, paths: strokes }],
    frame: boundsOf(strokes.map((p) => p.points), strokeWidth / 2),
    regions: [],
    mirror: { x: bench.toUpload({ x: axisX(mirrored.axis), y: 0 }).x, score: mirrored.axis.score, applied },
  };
}

function placeOnArtboard(drawing: Drawing, image: RasterImage): Omit<TraceResult, "kind" | "detectedKind" | "rough"> {
  const { frame, mirror } = drawing;
  const k = ARTWORK_SIZE / Math.max(frame.width, frame.height);
  const cx = mirror.applied ? mirror.x : frame.x + frame.width / 2;
  const cy = frame.y + frame.height / 2;
  const place = (p: Pt): Pt => ({ x: ARTBOARD / 2 + (p.x - cx) * k, y: ARTBOARD / 2 + (p.y - cy) * k });
  const size = (p: PenPath) => (p.closed ? Math.abs(signedArea(p.points)) : pathLength(p.points, false));
  const layers = drawing.layers.map((layer, i) => ({
    id: `layer-${i}`,
    color: layer.color,
    mode: layer.mode,
    strokeWidth: layer.strokeWidth * k,
    paths: [...layer.paths]
      .sort((a, b) => size(b) - size(a))
      .map((p) => ({ points: p.points.map(place), closed: p.closed })),
  }));
  const origin = place({ x: 0, y: 0 });
  const painted = layers.flatMap((l) => l.paths.map((p) => p.points));
  const pad = Math.max(0, ...layers.map((l) => l.strokeWidth / 2));
  return {
    layers,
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
    mirror: { x: place({ x: mirror.x, y: 0 }).x, score: mirror.score, applied: mirror.applied },
  };
}
