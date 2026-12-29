import { clamp, dist, lineNormal, signedAngle } from "./geometry";
import { inkMap, placeLabels, type LabelObstacles, type LabelRequest } from "./guide-labels";
import { LEADER_SUFFIX, MAJOR_SUFFIX } from "./guide-style";
import { modelBounds, num, shapeLengths } from "./path";
import { goldenPower, ON_SCALE } from "./scale";
import {
  ARTBOARD,
  ARTWORK_SIZE,
  PHI,
  type Box,
  type CircleShape,
  type GuideCircle,
  type GuideItem,
  type GuideRole,
  type GuideSettings,
  type LineShape,
  type LogoModel,
  type ProportionOptions,
  type ProportionReport,
  type Pt,
  type Shape,
} from "./types";

export const DEFAULT_GUIDES: GuideSettings = {
  circles: true,
  maxCircles: 14,
  lines: true,
  centers: true,
  links: false,
  axes: true,
  extents: true,
  diagonals: false,
  goldenRect: false,
  goldenSpiral: false,
  phiCircles: false,
  modules: false,
  labels: true,
};

export interface GuideInput {
  model: LogoModel;
  settings: GuideSettings;
  /** Circles the user added by hand. Always drawn whole, whatever part of them the logo uses. */
  custom: GuideCircle[];
  /** Added shapes that are not circles, as path data. */
  outlines?: { id: string; d: string }[];
  /** Shapes the user has switched off in the list. */
  hidden: ReadonlySet<string>;
  proportions: ProportionOptions;
  report: ProportionReport;
  /** Where the centre axes cross. The middle of the artwork when left out. */
  centre?: Pt;
  /** What was drawn just before. Labels keep their places in it instead of hopping about during a drag. */
  previous?: readonly GuideItem[];
}

/** Circles flatter than this read as slightly bent lines and only add noise. */
const MAX_RADIUS = ARTBOARD * 1.2;
/** Straight edges shorter than this do not earn a line across the whole artboard. Slanted ones cut across everything, so they have to be longer. */
const MIN_EDGE = ARTWORK_SIZE * 0.06;
const MIN_SLANTED_EDGE = ARTWORK_SIZE * 0.2;
const MAX_LINK = ARTWORK_SIZE * 0.75;
const GOLDEN_LEVELS = 7;
const PHI_STEPS = 5;
/** Below this module size a grid is a grey wash; only its major lines are drawn. */
const MIN_MODULE = 6;
const MAJOR_EVERY = 4;
const CROSS = 5;

/* ------------------------------------------------------------------ */
/* Which shapes are worth drawing                                      */
/* ------------------------------------------------------------------ */

const sameCircle = (a: CircleShape, b: CircleShape) =>
  Math.abs(a.r - b.r) < 1.5 && Math.hypot(a.cx - b.cx, a.cy - b.cy) < 1.5;

/** Signed distance of the artboard's centre from a line, for comparing lines where they matter. */
const centreOffset = (l: LineShape) => l.offset - (Math.cos(l.angle) + Math.sin(l.angle)) * (ARTBOARD / 2);

/** Do two lines, whichever way they run, look like one? `slack` widens what counts, for lines that need not be there. */
function sameLine(a: LineShape, b: LineShape, slack = 1): boolean {
  const turn = Math.abs(signedAngle(a.angle - b.angle));
  const opposed = turn > Math.PI / 2;
  if ((opposed ? Math.PI - turn : turn) > 0.01 * slack) return false;
  return Math.abs(centreOffset(a) - (opposed ? -1 : 1) * centreOffset(b)) < 2 * slack;
}

/**
 * The `limit` shapes that carry the most outline. Near-duplicates count as one
 * shape, represented (and hidden) by whichever comes first in the model. The
 * result keeps model order, so nothing is reordered while the user drags.
 */
function strongest<T extends Shape>(
  shapes: T[],
  lengths: Record<string, number>,
  same: (a: T, b: T) => boolean,
  limit: number,
  pairs: LogoModel["pairs"],
  hidden: ReadonlySet<string>,
): T[] {
  const all: { shape: T; length: number }[] = [];
  for (const shape of shapes) {
    const length = lengths[shape.id] ?? 0;
    if (length <= 0) continue;
    const twin = all.find((g) => same(g.shape, shape));
    if (twin) twin.length += length;
    else all.push({ shape, length });
  }
  const groups = all.filter((g) => !hidden.has(g.shape.id));
  if (groups.length <= limit) return groups.map((g) => g.shape);
  const kept = [...groups].sort((a, b) => b.length - a.length).slice(0, Math.max(0, limit));
  const ids = new Set(kept.map((g) => g.shape.id));
  // Half of a mirrored pair looks like a mistake, so the last place stays empty instead.
  const last = kept.at(-1)?.shape.id;
  const partner = pairs.find((p) => last !== undefined && p.includes(last))?.find((id) => id !== last);
  if (last && partner && kept.length > 2 && !ids.has(partner) && groups.some((g) => g.shape.id === partner)) {
    ids.delete(last);
  }
  return groups.filter((g) => ids.has(g.shape.id)).map((g) => g.shape);
}

/** Does the circle's outline pass through the artboard at all? */
function onArtboard({ cx, cy, r }: GuideCircle): boolean {
  const near = Math.hypot(cx - clamp(cx, 0, ARTBOARD), cy - clamp(cy, 0, ARTBOARD));
  const far = Math.hypot(Math.max(cx, ARTBOARD - cx), Math.max(cy, ARTBOARD - cy));
  return near < r && r < far;
}

/* ------------------------------------------------------------------ */
/* Straight guides                                                     */
/* ------------------------------------------------------------------ */

interface Straight {
  key: string;
  role: GuideRole;
  shape: LineShape;
  ends: [Pt, Pt];
  shapeId?: string;
}

/** The part of an infinite line inside the artboard, with both ends exactly on its border. */
export function clipToArtboard(line: LineShape): [Pt, Pt] | null {
  const n = lineNormal(line);
  const hits: Pt[] = [];
  const add = (x: number, y: number) => {
    if (x < 0 || x > ARTBOARD || y < 0 || y > ARTBOARD) return;
    if (hits.every((h) => dist(h, { x, y }) > 1e-6)) hits.push({ x, y });
  };
  for (const edge of [0, ARTBOARD]) {
    if (Math.abs(n.y) > 1e-9) add(edge, (line.offset - n.x * edge) / n.y);
    if (Math.abs(n.x) > 1e-9) add((line.offset - n.y * edge) / n.x, edge);
  }
  return hits.length === 2 ? [hits[0], hits[1]] : null;
}

const vertical = (x: number): LineShape => ({ id: "", kind: "line", angle: 0, offset: x });
const horizontal = (y: number): LineShape => ({ id: "", kind: "line", angle: Math.PI / 2, offset: y });
/** Through `p`, with its normal at `angle`. */
const through = (p: Pt, angle: number): LineShape => ({
  id: "",
  kind: "line",
  angle,
  offset: p.x * Math.cos(angle) + p.y * Math.sin(angle),
});

/** Centres of circles that touch, either directly or through one straight edge between them. */
function linkedCentres(model: LogoModel): [string, string][] {
  const found = new Map<string, [string, string]>();
  const add = (a: string, b: string) => {
    if (a === b) return;
    const pair: [string, string] = a < b ? [a, b] : [b, a];
    found.set(pair.join("~"), pair);
  };
  for (const layer of model.layers) {
    for (const { closed, segments, joints } of layer.loops) {
      const n = segments.length;
      const isCircle = (i: number) => model.shapes[segments[i % n].shape].kind === "circle";
      joints.forEach((joint, i) => {
        if (!isCircle(i)) return;
        if (isCircle(i + 1)) add(segments[i].shape, segments[(i + 1) % n].shape);
        else if ((closed || i + 2 < n) && isCircle(i + 2)) {
          const next = joints[(i + 1) % joints.length];
          if (joint.kind === "smooth" && next.kind === "smooth") add(segments[i].shape, segments[(i + 2) % n].shape);
        }
      });
    }
  }
  return [...found.values()];
}

/* ------------------------------------------------------------------ */
/* Golden rectangle and spiral                                         */
/* ------------------------------------------------------------------ */

/**
 * A golden rectangle centred on the artwork and enclosing it. When the artwork
 * is so close to square that the rectangle would leave the artboard, it spans
 * the artwork's longer side instead, so that all of it stays in the picture.
 */
export function goldenRectangle(bounds: Box): Box {
  const { width: w, height: h } = bounds;
  // The bias keeps round logos from flipping orientation at the slightest edit.
  const portrait = h > w * 1.05;
  let long = portrait ? Math.max(h, w * PHI) : Math.max(w, h * PHI);
  if (long > ARTBOARD) long = Math.max(w, h);
  const width = portrait ? long / PHI : long;
  const height = portrait ? long : long / PHI;
  return { x: bounds.x + (w - width) / 2, y: bounds.y + (h - height) / 2, width, height };
}

interface GoldenCut {
  square: Box;
  /** The line that cuts the square off, as a box without thickness. */
  cut: Box;
  /** Centre, start and end of the quarter circle in the square. Its radius is the square's side. */
  centre: Pt;
  from: Pt;
  to: Pt;
}

/** Peels squares off a golden rectangle, turning clockwise. The quarter circles in them join up to the golden spiral. */
function goldenCuts(rect: Box): GoldenCut[] {
  let { x, y, width: w, height: h } = rect;
  const cuts: GoldenCut[] = [];
  const first = w >= h ? 0 : 1;
  for (let level = 0; level < GOLDEN_LEVELS; level++) {
    const s = Math.min(w, h);
    const side = (first + level) % 4; // left, top, right, bottom
    const square = { x: side === 2 ? x + w - s : x, y: side === 3 ? y + h - s : y, width: s, height: s };
    const [l, t, r, b] = [square.x, square.y, square.x + s, square.y + s];
    const corners = [{ x: l, y: b }, { x: l, y: t }, { x: r, y: t }, { x: r, y: b }];
    const upright = side % 2 === 0;
    cuts.push({
      square,
      cut: { x: side === 0 ? r : l, y: side === 1 ? b : t, width: upright ? 0 : s, height: upright ? s : 0 },
      from: corners[side],
      to: corners[(side + 2) % 4],
      centre: corners[(side + 3) % 4],
    });
    if (side === 0) x += s;
    if (side === 1) y += s;
    if (upright) w -= s;
    else h -= s;
  }
  return cuts;
}

/**
 * Radius of the largest golden ring: half the artwork, or on a golden scale the
 * largest of its steps that fits in there, so that the rings meet the logo's own circles.
 */
function outerRing(half: number, { system }: ProportionOptions, { unit }: ProportionReport): number {
  if (system !== "golden" || !(unit > 0)) return half;
  return unit * PHI ** Math.floor(goldenPower(half * (1 + ON_SCALE), unit));
}

/* ------------------------------------------------------------------ */

/** Minor and major lines of a square grid through the artboard's centre, as one path each. */
function moduleGrid(size: number): { minor: string; major: string } {
  let minor = "";
  let major = "";
  if (!Number.isFinite(size) || size <= 0) return { minor, major };
  const reach = Math.floor(ARTBOARD / 2 / size);
  for (let i = -reach; i <= reach; i++) {
    const v = num(ARTBOARD / 2 + i * size);
    const d = `M${v} 0V${ARTBOARD}M0 ${v}H${ARTBOARD}`;
    if (i % MAJOR_EVERY === 0) major += d;
    else if (size >= MIN_MODULE) minor += d;
  }
  return { minor, major };
}

const at = (p: Pt) => `${num(p.x)} ${num(p.y)}`;

/** The four sides of a box, each as a box without thickness. */
const sides = ({ x, y, width, height }: Box): Box[] => [
  { x, y, width, height: 0 },
  { x, y: y + height, width, height: 0 },
  { x, y, width: 0, height },
  { x: x + width, y, width: 0, height },
];

/** Everything drawn over the logo, in paint order. The canvas and the exporter both render this list. */
export function buildGuides(input: GuideInput): GuideItem[] {
  const { model, settings, custom, outlines = [], hidden, proportions, report, centre: crossing, previous } = input;
  const items: GuideItem[] = [];
  const bounds = modelBounds(model);
  const empty = bounds.width <= 0 && bounds.height <= 0;
  const centre = empty
    ? { x: ARTBOARD / 2, y: ARTBOARD / 2 }
    : { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  const middle = crossing ?? { x: model.mirrorX ?? centre.x, y: centre.y };

  const added = new Set(custom.map((c) => c.id));
  const shapes = Object.values(model.shapes).filter((s) => !added.has(s.id));
  const lengths = shapeLengths(model);
  const circles = strongest(
    shapes.filter((s): s is CircleShape => s.kind === "circle" && s.r <= MAX_RADIUS && onArtboard(s)),
    lengths,
    sameCircle,
    settings.maxCircles,
    model.pairs,
    hidden,
  );
  const extra = custom.filter((c) => !hidden.has(c.id));

  const straights: Straight[] = [];
  const addStraight = (key: string, role: GuideRole, shape: LineShape, shapeId?: string) => {
    // A helper that falls on (or right next to) an edge of the logo adds nothing.
    if (role !== "line" && straights.some((s) => sameLine(s.shape, shape, 2.5))) return;
    const ends = clipToArtboard(shape);
    if (ends) straights.push({ key, role, shape, ends, shapeId });
  };
  if (settings.lines) {
    // Lines cross the whole artboard and crowd it sooner than circles do, so they get half the
    // number, or whatever the circles leave over in a logo made of straight edges.
    const limit = Math.max(Math.ceil(settings.maxCircles / 2), settings.maxCircles - (settings.circles ? circles.length : 0));
    const isLevel = (l: LineShape) => Math.abs(Math.sin(2 * l.angle)) < 0.02;
    const edges = shapes.filter(
      (s): s is LineShape => s.kind === "line" && (lengths[s.id] ?? 0) >= (isLevel(s) ? MIN_EDGE : MIN_SLANTED_EDGE),
    );
    const same = (a: LineShape, b: LineShape) => sameLine(a, b, 2);
    for (const l of strongest(edges, lengths, same, limit, model.pairs, hidden)) addStraight(`line:${l.id}`, "line", l, l.id);
  }
  if (settings.extents && !empty) {
    addStraight("extent:left", "extent", vertical(bounds.x));
    addStraight("extent:right", "extent", vertical(bounds.x + bounds.width));
    addStraight("extent:top", "extent", horizontal(bounds.y));
    addStraight("extent:bottom", "extent", horizontal(bounds.y + bounds.height));
  }
  if (settings.axes) {
    addStraight("axis:vertical", "axis", vertical(middle.x));
    addStraight("axis:horizontal", "axis", horizontal(middle.y));
  }
  if (settings.diagonals) {
    addStraight("diagonal:down", "diagonal", through(crossing ?? centre, -Math.PI / 4));
    addStraight("diagonal:up", "diagonal", through(crossing ?? centre, Math.PI / 4));
  }

  if (settings.modules) {
    const { minor, major } = moduleGrid(ARTWORK_SIZE / proportions.divisions);
    if (minor) items.push({ type: "path", key: "module", role: "module", d: minor });
    if (major) items.push({ type: "path", key: `module${MAJOR_SUFFIX}`, role: "module", d: major });
  }
  // Helpers were added last but belong underneath.
  for (const { key, role, ends, shapeId } of [...straights].reverse()) {
    const [a, b] = ends;
    items.push({ type: "line", key, role, x1: a.x, y1: a.y, x2: b.x, y2: b.y, ...(shapeId && { shapeId }) });
  }

  const phi: GuideCircle[] = [];
  if (settings.phiCircles && !empty) {
    const outer = outerRing(Math.max(bounds.width, bounds.height) / 2, proportions, report);
    for (let k = 0; k < PHI_STEPS; k++) phi.push({ id: `phi:${k}`, cx: centre.x, cy: centre.y, r: outer / PHI ** k });
  }
  for (const { id, cx, cy, r } of phi) items.push({ type: "circle", key: id, role: "phi", cx, cy, r });

  const frame = goldenRectangle(bounds);
  const cuts = empty ? [] : goldenCuts(frame);
  if (settings.goldenRect && !empty) {
    const inner = cuts.map(({ cut: c }) => `M${at(c)}${c.width ? `H${num(c.x + c.width)}` : `V${num(c.y + c.height)}`}`).join("");
    const outer = `M${at(frame)}H${num(frame.x + frame.width)}V${num(frame.y + frame.height)}H${num(frame.x)}Z`;
    items.push({ type: "path", key: "golden", role: "golden", d: inner });
    items.push({ type: "path", key: `golden${MAJOR_SUFFIX}`, role: "golden", d: outer });
  }

  if (settings.circles) {
    for (const { id, cx, cy, r } of circles) {
      items.push({ type: "circle", key: `circle:${id}`, role: "circle", cx, cy, r, shapeId: id });
    }
  }
  for (const { id, cx, cy, r } of extra) {
    items.push({ type: "circle", key: `custom:${id}`, role: "custom", cx, cy, r, shapeId: id });
  }
  for (const { id, d } of outlines) {
    if (!hidden.has(id)) items.push({ type: "path", key: `custom:${id}`, role: "custom", d });
  }
  if (settings.goldenSpiral && !empty) {
    const arcs = cuts.map(({ square: { width: r }, to }) => `A${num(r)} ${num(r)} 0 0 1 ${at(to)}`).join("");
    items.push({ type: "path", key: "spiral", role: "spiral", d: `M${at(cuts[0].from)}${arcs}` });
  }

  // Circles with (almost) the same centre share one cross.
  const crosses: GuideCircle[] = [];
  const crossOf = new Map<string, GuideCircle>();
  for (const c of [...circles, ...extra]) {
    let cross = crosses.find((o) => Math.hypot(o.cx - c.cx, o.cy - c.cy) < CROSS);
    if (!cross) crosses.push((cross = c));
    crossOf.set(c.id, cross);
  }
  if (settings.links) {
    const links = new Map<string, [GuideCircle, GuideCircle]>();
    for (const [a, b] of linkedCentres(model)) {
      const [from, to] = [crossOf.get(a), crossOf.get(b)];
      if (!from || !to || from === to || Math.hypot(from.cx - to.cx, from.cy - to.cy) > MAX_LINK) continue;
      links.set([from.id, to.id].sort().join("~"), [from, to]);
    }
    for (const [key, [a, b]] of [...links].slice(0, settings.maxCircles)) {
      items.push({ type: "line", key: `link:${key}`, role: "link", x1: a.cx, y1: a.cy, x2: b.cx, y2: b.cy });
    }
  }
  if (settings.centers) {
    for (const { id, cx, cy, r } of crosses) {
      const arm = Math.min(CROSS, r / 6);
      const d = `M${num(cx - arm)} ${num(cy)}H${num(cx + arm)}M${num(cx)} ${num(cy - arm)}V${num(cy + arm)}`;
      items.push({ type: "path", key: `center:${id}`, role: "center", d });
    }
  }

  if (settings.labels) {
    const drawn = [...(settings.circles ? circles : []), ...extra];
    const requests = drawn.map((circle): LabelRequest => ({
      key: `label:${circle.id}`,
      shapeId: circle.id,
      text: report.labels[circle.id] ?? `R ${Math.round(circle.r)}`,
      circle,
    }));
    const obstacles: LabelObstacles = {
      circles: [...drawn, ...phi],
      lines: straights.map(({ shape }) => ({ nx: Math.cos(shape.angle), ny: Math.sin(shape.angle), offset: shape.offset })),
      bars: settings.goldenRect && !empty ? [...sides(frame), ...cuts.map((c) => c.cut)] : [],
      arcs: settings.goldenSpiral
        ? cuts.map(({ square, centre: c }) => ({ square, circle: { id: "", cx: c.x, cy: c.y, r: square.width } }))
        : [],
      points: settings.centers ? crosses.map((c) => ({ x: c.cx, y: c.cy })) : [],
      covered: inkMap(model),
      centre,
    };
    const labels = placeLabels(requests, obstacles, previous);
    for (const { key, shapeId, leader } of labels) {
      if (!leader) continue;
      const { from, to } = leader;
      items.push({ type: "line", key: `${key}${LEADER_SUFFIX}`, role: "label", x1: from.x, y1: from.y, x2: to.x, y2: to.y, shapeId });
    }
    for (const { key, shapeId, text, x, y, anchor } of labels) {
      items.push({ type: "text", key, role: "label", x, y, text, anchor, shapeId });
    }
  }
  return items;
}
