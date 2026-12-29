/** Radii, straight edges and centres on a square module grid through the middle of the artboard. */
import { arcSpan, contactPoint, dist, distanceToShape, intersect, nearestOnShape, refreshJoints, segmentEnds, signedAngle, smoothGap } from "./geometry";
import { shapeLengths } from "./path";
import { attempt, circlesOf, isHurt, isParallel, persuade, sizesOf, smoothNeighbours, solvePart, twinsOf, uprightAxis, type Goal, type Part, type Piece } from "./parts";
import { halfModules, MIDDLE, moduleSize, nearestStep, onHalfLine, snapRadius } from "./scale";
import { lineSpans, mirrorShape } from "./solver";
import { CORNER_LENGTH, ROOM, shiftOf, strainOf, type Probe } from "./strain";
import type { CircleShape, Joint, LineShape, LogoModel, Loop, ProportionOptions, Pt, Segment, Shape } from "./types";

/** Edges on one upright or level line. */
interface Rail {
  piece: Piece;
  axis: "x" | "y";
  at: number;
  lines: { id: string; facing: 1 | -1 }[];
}

/** Closer edges than this belong together as the two sides of a stroke or gap. */
const WIDE = 100;
/** Halfway cases go inwards here too. Measured per unit of distance from the middle. */
const OUTWARDS = 2e-5;
/** What an edge on a half line costs, on the scale of `(shift / 100)²`: whole lines are preferred. */
const HALF_LINE = 0.01;
/** What it costs to leave no room for the snapped circle between two edges. */
const MISFIT = 1;

function railsOf(model: LogoModel): Rail[] {
  const lengths = shapeLengths(model);
  const spans = lineSpans(model);
  const rails: Rail[] = [];
  for (const line of Object.values(model.shapes)) {
    const span = spans?.[line.id];
    const axis = line.kind === "line" && span ? uprightAxis(line, span.half) : null;
    if (line.kind !== "line" || !span || !axis) continue;
    const at = span[axis];
    const facing = (axis === "x" ? Math.cos(line.angle) : Math.sin(line.angle)) > 0 ? 1 : -1;
    let rail = rails.find((r) => r.axis === axis && Math.abs(r.at - at) < 0.5);
    if (!rail) rails.push((rail = { piece: { ids: [], length: 0 }, axis, at, lines: [] }));
    rail.lines.push({ id: line.id, facing });
    rail.piece.ids.push(line.id);
    rail.piece.length += lengths[line.id] ?? 0;
  }
  return rails;
}

const onRail = (id: string, axis: "x" | "y", facing: 1 | -1, at: number): LineShape => ({
  id,
  kind: "line",
  angle: axis === "x" ? (facing > 0 ? 0 : Math.PI) : (facing * Math.PI) / 2,
  offset: facing * at,
});

/**
 * Put edges on grid lines. Neighbours are placed together, because the width
 * between two edges matters more than where exactly each one sits: a thin stem
 * may use a half line, and may never close up.
 *
 * `free` says which rails may move, `fits` the width a circle needs between two of them.
 */
function railsOnGrid(rails: Rail[], cell: number, free: (rail: Rail) => boolean, fits: (a: Rail, b: Rail) => number | null): Record<string, LineShape> {
  interface Place {
    at: number;
    cost: number;
    from: Place | null;
  }
  const edges: Record<string, LineShape> = {};
  for (const axis of ["x", "y"] as const) {
    const row = rails.filter((r) => r.axis === axis).sort((a, b) => a.at - b.at);
    let places: Place[] = [];
    row.forEach((rail, i) => {
      const nearest = Math.round(((rail.at - MIDDLE) * 2) / cell);
      const spots = free(rail)
        ? [-2, -1, 0, 1, 2].map((d) => {
            const at = MIDDLE + ((nearest + d) * cell) / 2;
            return { at, cost: ((at - rail.at) / 100) ** 2 + ((nearest + d) % 2 === 0 ? 0 : HALF_LINE) + OUTWARDS * Math.abs(at - MIDDLE) };
          })
        : [{ at: rail.at, cost: 0 }];
      const before = row[i - 1];
      const fit = before ? fits(before, rail) : null;
      places = spots.flatMap(({ at, cost }): Place[] => {
        if (!before) return [{ at, cost, from: null }];
        const gap = rail.at - before.at;
        let best: Place | null = null;
        for (const from of places) {
          const width = at - from.at;
          if (width <= 1e-6) continue;
          const loss = fit !== null || gap < WIDE ? ((width - (fit ?? gap)) / Math.max(gap, 8)) ** 2 : 0;
          const total = from.cost + cost + loss + (fit !== null && Math.abs(width - fit) > 1e-6 ? MISFIT : 0);
          if (!best || total < best.cost) best = { at, cost: total, from };
        }
        return best ? [best] : [];
      });
    });
    let place = places.reduce<Place | null>((a, b) => (a && a.cost <= b.cost ? a : b), null);
    for (let i = row.length - 1; i >= 0 && place; i--, place = place.from) {
      if (free(row[i])) for (const { id, facing } of row[i].lines) edges[id] = onRail(id, axis, facing, place.at);
    }
  }
  return edges;
}

/** A slanted edge between two other straight edges, as in a star or a triangle. */
interface Slant {
  piece: Piece;
  id: string;
  /** Its two corners in the order of its positive direction, and the edge it meets there. */
  corners: { at: Pt; other: string }[];
}

function slantsOf(model: LogoModel, rails: Rail[]): Slant[] {
  const lengths = shapeLengths(model);
  const upright = new Set(rails.flatMap((r) => r.piece.ids));
  const slants: Slant[] = [];
  const seen = new Set<string>();
  for (const loop of model.layers.flatMap((layer) => layer.loops)) {
    const n = loop.segments.length;
    loop.segments.forEach(({ shape: id, dir }, i) => {
      const [before, after] = [loop.joints[(i - 1 + n) % n], loop.joints[i]];
      if (seen.has(id)) slants.splice(0, slants.length, ...slants.filter((s) => s.id !== id));
      if (seen.has(id) || upright.has(id) || model.shapes[id].kind !== "line" || !loop.closed) return void seen.add(id);
      seen.add(id);
      const corners = [
        { at: { x: before.x, y: before.y }, other: loop.segments[(i - 1 + n) % n].shape },
        { at: { x: after.x, y: after.y }, other: loop.segments[(i + 1) % n].shape },
      ];
      if (corners.some((c) => model.shapes[c.other].kind !== "line")) return;
      slants.push({ piece: { ids: [id], length: lengths[id] ?? 0 }, id, corners: dir > 0 ? corners : corners.reverse() });
    });
  }
  return slants;
}

/** Slanted edges through grid or half points, wherever both edges of a corner can go there. */
function slantsOnGrid(model: LogoModel, slants: Slant[], rails: Record<string, LineShape>, cell: number, free: (id: string) => boolean): Record<string, LineShape> {
  const drawn = (id: string) => (model.shapes[id] as LineShape).angle;
  let moving = slants.filter((s) => free(s.id));
  for (;;) {
    const edges: Record<string, LineShape> = {};
    const corner = ({ at, other }: Slant["corners"][number]): Pt => {
      const rail = rails[other];
      if (!rail && !moving.some((s) => s.id === other)) return at;
      const upright = rail && Math.abs(Math.cos(rail.angle)) > 0.5;
      return {
        x: upright ? rail.offset * Math.cos(rail.angle) : onHalfLine(at.x, cell),
        y: rail && !upright ? rail.offset * Math.sin(rail.angle) : onHalfLine(at.y, cell),
      };
    };
    for (const { id, corners } of moving) {
      const [from, to] = corners.map(corner);
      const angle = Math.atan2(to.y - from.y, to.x - from.x) - Math.PI / 2;
      if (Math.hypot(to.x - from.x, to.y - from.y) > 1) edges[id] = { id, kind: "line", angle, offset: from.x * Math.cos(angle) + from.y * Math.sin(angle) };
    }
    // The two sides of a slanted stroke stay parallel, or stay where they are.
    const still = moving.filter(({ id }) =>
      edges[id] !== undefined &&
      slants.every((s) => !isParallel(drawn(id), drawn(s.id)) || isParallel(edges[id].angle, edges[s.id]?.angle ?? drawn(s.id))),
    );
    if (still.length === moving.length) return edges;
    moving = still;
  }
}

/** Edges that mirror each other move together or not at all. */
function pairUp(pieces: Piece[], twins: Map<string, string>): Piece[] {
  const merged: Piece[] = [];
  for (const piece of pieces) {
    const other = merged.find((m) => piece.ids.some((id) => m.ids.includes(twins.get(id)!)));
    if (other) {
      other.ids.push(...piece.ids);
      other.length += piece.length;
    } else merged.push({ ids: [...piece.ids], length: piece.length });
  }
  return merged;
}

export function planGrid(model: LogoModel, parts: Part[], options: ProportionOptions) {
  const cell = moduleSize(options);
  const circles = circlesOf(model);
  const rails = railsOf(model);
  const slants = slantsOf(model, rails);
  const beside = smoothNeighbours(model);
  const { mirrorX, pairs } = model;
  const sizes = sizesOf(model);
  const straights = pairUp([...rails, ...slants].map((r) => r.piece), twinsOf(model));
  const targets = new Map(sizes.map((s) => [s, snapRadius(s.r, options, cell)]));
  const goalFor = (kept: Piece[]): Goal => {
    const ids = new Set(kept.flatMap((p) => p.ids));
    const snapped = circles.filter((c) => ids.has(c.id));
    const radii = Object.fromEntries(sizes.filter((s) => kept.includes(s)).flatMap((s) => s.ids.map((id) => [id, targets.get(s)!])));
    const touches = (circle: CircleShape, rail: Rail) => rail.lines.some(({ id }) => beside.get(circle.id)?.has(id));
    const fits = (a: Rail, b: Rail) => {
      const between = snapped.find((c) => touches(c, a) && touches(c, b));
      return between ? 2 * radii[between.id] : null;
    };
    const edges = railsOnGrid(rails, cell, (rail) => ids.has(rail.piece.ids[0]), fits);
    Object.assign(edges, slantsOnGrid(model, slants, edges, cell, (id) => ids.has(id)));
    if (mirrorX !== null) {
      for (const [a, b] of pairs) if (edges[a] && edges[b]) edges[b] = mirrorShape(edges[a], mirrorX, b) as LineShape;
    }
    return { radii, edges };
  };
  const { kept, ...whole } = persuade(parts, [...sizes, ...straights], goalFor);
  let best = whole;
  for (const size of sizes.filter((s) => !kept.includes(s)).sort((a, b) => b.length - a.length)) {
    const half = halfModules(size.r, cell);
    if (half === null) continue;
    targets.set(size, half);
    const next = attempt(parts, [...kept, size], goalFor([...kept, size]));
    if (next.blame.length > 0) continue;
    kept.push(size);
    best = next;
  }
  const edges = new Set(Object.keys(best.goal.edges));
  const models = best.models.map((m, i) => {
    const part = parts[i];
    const here = (id: string) => part.model.shapes[id] !== undefined;
    const radii = sizes.flatMap(({ ids, r }): SharedRadius[] =>
      ids.every(here) ? [{ ids, r }] : ids.some(here) ? [{ ids: ids.filter(here), r, settled: best.goal.radii[ids[0]] ?? null }] : [],
    );
    return allOnGrid(part, centresOnGrid(part, m, edges, cell), radii, edges, options);
  });
  const onScale = models.flatMap(circlesOf).filter(({ r }) => Math.abs(r - nearestStep(r, options, cell)) < 1e-6);
  return { unit: cell, models, snapped: new Set(onScale.map((c) => c.id)) };
}

/** The grid or half point for `(x, y)`, then the others around it. */
function pointsAround(x: number, y: number, cell: number): Pt[] {
  const [nx, ny] = [onHalfLine(x, cell), onHalfLine(y, cell)];
  const step = (v: number, near: number) => near + ((v >= near ? 1 : -1) * cell) / 2;
  const [fx, fy] = [step(x, nx), step(y, ny)];
  const far = (p: Pt) => Math.hypot(p.x - x, p.y - y);
  return [{ x: nx, y: ny }, ...[{ x: fx, y: ny }, { x: nx, y: fy }, { x: fx, y: fy }].sort((a, b) => far(a) - far(b))];
}

/** Move centres to grid or half points one after the other, longest arcs first, as long as the outline can follow. */
function centresOnGrid(part: Part, start: LogoModel, edges: ReadonlySet<string>, cell: number): LogoModel {
  const { mirrorX, pairs } = part.model;
  const lengths = shapeLengths(part.model);
  const beside = smoothNeighbours(part.model);
  const radii = Object.fromEntries(circlesOf(start).map((c) => [c.id, c.r]));
  const fixed = new Set([...edges].filter((id) => start.shapes[id]));
  const twins = twinsOf(part.model);
  const twinOf = (id: string) => twins.get(id);
  const around = (id: string) => {
    const circle = start.shapes[id] as CircleShape;
    const all = circlesOf(start).filter((c) => Math.hypot(c.cx - circle.cx, c.cy - circle.cy) < 1e-3);
    return all.map((c) => c.id);
  };
  const place = (current: LogoModel, group: string[]): LogoModel | null => {
    const { cx, cy } = current.shapes[group[0]] as CircleShape;
    const centred = mirrorX !== null && pairs.some(([a, b]) => a === b && group.includes(a));
    const spots = pointsAround(cx, cy, cell).map(({ x, y }) => ({ x: centred ? cx : x, y }));
    if (Math.hypot(spots[0].x - cx, spots[0].y - cy) < 1e-6) return current;
    // Two touching circles on grid points would need a whole-number triangle between them.
    const members = group.flatMap((id) => [id, ...(twinOf(id) ? [twinOf(id)!] : [])]);
    if (members.some((id) => [...(beside.get(id) ?? [])].some((other) => fixed.has(other) && start.shapes[other].kind === "circle"))) return null;
    for (const { x, y } of spots) {
      const moved: Record<string, Shape> = {};
      for (const id of group) {
        const goal: CircleShape = { ...(current.shapes[id] as CircleShape), cx: x, cy: y };
        const twin = twinOf(id);
        moved[id] = goal;
        if (twin) moved[twin] = mirrorShape({ ...goal, r: (current.shapes[twin] as CircleShape).r }, mirrorX ?? MIDDLE, twin);
      }
      const pinned = new Set([...fixed, ...Object.keys(moved)]);
      const next = solvePart(part, refreshJoints({ ...current, shapes: { ...current.shapes, ...moved } }), { radii, pinned });
      if (next && !isHurt(strainOf(part.probes, next))) return next;
    }
    return null;
  };

  let current = start;
  for (const { id } of circlesOf(start).sort((a, b) => (lengths[b.id] ?? 0) - (lengths[a.id] ?? 0))) {
    if (fixed.has(id)) continue;
    const next = place(current, around(id)) ?? place(current, [id]);
    if (!next) continue;
    current = next;
    const settled = current.shapes[id] as CircleShape;
    // Whatever now shares this place, or mirrors it, is done as well.
    for (const other of circlesOf(current)) {
      if (other.id === twinOf(id) || Math.hypot(other.cx - settled.cx, other.cy - settled.cy) < 1e-9) fixed.add(other.id);
    }
  }
  return current;
}

/* ------------------------------------------------------------------ */
/* Radii and centres at the same time                                  */
/* ------------------------------------------------------------------ */

/** Most that the edge of a circle may typically shift for the sake of a centre, as a share of the room there is. A little less than hurts. */
const CLOSE = 0.17;
/** The same in artboard units, for where there is plenty of room. No corner shifts further either. */
const FAR = 8;
/** A circle off the grid is as bad as its share of the outline shifted by this much of its room. */
const OFF_GRID = 0.18;
/** The same for a radius of half modules, where a whole number would do as well. */
const HALF_RADIUS = 0.02;
/** Most that a radius may change, as a factor. The bend of an arc shows even where its edge hardly moves. */
const BEND = 1.25;
/** Choices of radius and place per circle, and how far from its best place one is looked for, in half modules. */
const RADII = 5;
const PLACES = 20;
const REACH = 8;
/** Drafts that are carried on from circle to circle, those looked at for it, and those worked out in the end. */
const DRAFTS = 30;
const CANDIDATES = 2 * DRAFTS;
const FINALS = 4;

/** Circles of one size. With `settled` other parts share it, so it is not up for a change; null: it is not on the scale. */
interface SharedRadius {
  ids: string[];
  r: number;
  settled?: number | null;
}

/** Circles around one centre and their mirror images, which can only move together. */
interface Cluster {
  members: { id: string; mirrored: boolean; size: number }[];
  onAxis: boolean;
}

/** Two neighbours along a loop. */
interface Meeting {
  layer: number;
  loop: number;
  index: number;
  joint: Joint;
  sides: [Segment, Segment];
  /** Angle of the middle of each arc, null for anything that is not one. */
  middles: [number | null, number | null];
}

/** The logo with some of its clusters decided. */
interface Draft {
  /** Per size. null: not on the scale. */
  radii: (number | null | undefined)[];
  /** Per cluster. null: not on the grid, it goes where its neighbours let it. */
  places: (Pt | null | undefined)[];
  model: LogoModel;
  /** Shapes that `model` has in their new place. */
  known: ReadonlySet<string>;
  cost: number;
}

const replaced = <T>(list: T[], at: number, value: T): T[] => list.map((v, i) => (i === at ? value : v));

/**
 * Looks for radii and centres that are on the grid together. One circle after the
 * other gets a radius and a place, and the most promising combinations are carried
 * on. Circles that touch smoothly have to be exactly a sum or a difference of
 * radii apart, which on a grid only some combinations are.
 */
class GridSearch {
  private readonly part: Part;
  private readonly start: LogoModel;
  private readonly radii: SharedRadius[];
  private readonly options: ProportionOptions;
  private readonly cell: number;
  private readonly circles: CircleShape[];
  private readonly axis: number;
  /** Edges that are not up for a change. */
  private readonly still: ReadonlySet<string>;
  private readonly total: number;
  private readonly own = new Map<string, { probes: Probe[]; weight: number }>();
  private readonly clusters: Cluster[] = [];
  private readonly clusterOf = new Map<string, number>();
  private readonly meetings = new Map<string, Meeting[]>();
  private readonly fitted = new Map<string, { circle: CircleShape; cost: number }>();
  private readonly spots = new Map<string, { at: Pt; cost: number }[]>();

  constructor(part: Part, start: LogoModel, radii: SharedRadius[], edges: ReadonlySet<string>, options: ProportionOptions) {
    this.part = part;
    this.start = start;
    this.radii = radii;
    this.options = options;
    this.cell = moduleSize(options);
    this.circles = circlesOf(part.model);
    this.axis = part.model.mirrorX ?? MIDDLE;
    this.still = new Set([...edges, ...part.anchors].filter((id) => start.shapes[id]));
    this.total = part.probes.reduce((sum, p) => sum + p.weight, 0);
    for (const id of Object.keys(part.model.shapes)) {
      const probes = part.probes.filter((p) => p.kind === "edge" && p.shapes[0] === id);
      this.own.set(id, { probes, weight: probes.reduce((sum, p) => sum + p.weight, 0) });
    }
    this.gatherClusters();
    this.gatherMeetings();
  }

  /** What a finished model is worth: its damage, and a price for every circle off the grid. */
  cost(model: LogoModel): number {
    const strain = strainOf(this.part.probes, model);
    if (isHurt(strain)) return Infinity;
    const halves = circlesOf(model).reduce((sum, c) => sum + this.oddness(c.r), 0);
    return strain.sum / strain.weight + halves + (this.countOff(model) * OFF_GRID ** 2) / this.circles.length;
  }

  countOff(model: LogoModel): number {
    const off = (v: number, on: number) => Math.abs(v - on) > 1e-4;
    return circlesOf(model).filter(
      ({ cx, cy, r }) => off(cx, onHalfLine(cx, this.cell)) || off(cy, onHalfLine(cy, this.cell)) || off(r, nearestStep(r, this.options, this.cell)),
    ).length;
  }

  /** The most promising combinations, best first. */
  drafts(): Draft[] {
    const choices = this.radii.map((size) => this.choicesFor(size));
    const still = Object.fromEntries([...this.still].map((id) => [id, this.start.shapes[id]]));
    const { model } = this.part;
    const nothing = { radii: this.radii.map(() => undefined), places: this.clusters.map(() => undefined), known: this.still, cost: 0 };
    let drafts: Draft[] = [{ ...nothing, model: { ...model, shapes: { ...model.shapes, ...still } } }];
    const order = this.order();
    order.forEach((g, k) => {
      const sizes = [...new Set(this.clusters[g].members.map((m) => m.size))];
      const withSize = (draft: Draft, size: number) =>
        draft.radii[size] !== undefined ? [draft] : choices[size].map(({ r, cost }) => ({ ...draft, radii: replaced(draft.radii, size, r), cost: draft.cost + cost }));
      const next = drafts
        .flatMap((draft) => sizes.reduce((ways, size) => ways.flatMap((way) => withSize(way, size)), [draft]))
        .flatMap((draft) => this.waysFor(draft, g))
        .sort((a, b) => a.cost - b.cost);
      const followed: Draft[] = [];
      for (let i = 0; i < next.length && followed.length < CANDIDATES; i++) {
        const draft = this.follow(next[i], g);
        if (draft) followed.push(draft);
      }
      drafts = this.distinct(followed.sort((a, b) => a.cost - b.cost), order.slice(k + 1)).slice(0, DRAFTS);
    });
    return drafts;
  }

  /** The finished model for a draft, with the solver placing whatever is not on the grid. */
  finish(draft: Draft): LogoModel | null {
    const radii = Object.fromEntries(this.circles.map(({ id }) => [id, this.radiusIn(draft, id)]));
    const pinned = new Set(Object.keys(draft.model.shapes).filter((id) => this.isFixed(id, draft)));
    return solvePart(this.part, refreshJoints(draft.model), { radii, pinned });
  }

  /* ---- reading the part ---- */

  private gatherClusters() {
    const { model, keep } = this.part;
    const twins = twinsOf(model);
    const centred = new Set(model.mirrorX === null ? [] : model.pairs.filter(([a, b]) => a === b).map(([a]) => a));
    for (const circle of this.circles) {
      if (this.clusterOf.has(circle.id)) continue;
      const cluster: Cluster = { members: [], onAxis: false };
      const queue = [{ id: circle.id, mirrored: false }];
      for (const { id, mirrored } of queue) {
        const known = cluster.members.find((m) => m.id === id);
        // A circle that is its own mirror image has to be on the axis.
        cluster.onAxis ||= centred.has(id) || (known !== undefined && known.mirrored !== mirrored);
        if (known) continue;
        cluster.members.push({ id, mirrored, size: this.sizeOf(id) });
        this.clusterOf.set(id, this.clusters.length);
        const twin = twins.get(id);
        if (twin) queue.push({ id: twin, mirrored: !mirrored });
        for (const [a, b] of keep.concentric) if (a === id || b === id) queue.push({ id: a === id ? b : a, mirrored });
      }
      this.clusters.push(cluster);
    }
  }

  private gatherMeetings() {
    const { layers, shapes } = this.part.model;
    const middleOf = (loop: Loop, i: number) => {
      const { shape, dir } = loop.segments[i];
      const circle = shapes[shape];
      const ends = segmentEnds(loop, i);
      if (circle.kind === "line" || !ends) return null;
      return Math.atan2(ends.from.y - circle.cy, ends.from.x - circle.cx) + (dir * arcSpan(circle, dir, ends.from, ends.to)) / 2;
    };
    layers.forEach((layer, l) =>
      layer.loops.forEach((loop, o) =>
        loop.joints.forEach((joint, index) => {
          const next = (index + 1) % loop.segments.length;
          const sides: Meeting["sides"] = [loop.segments[index], loop.segments[next]];
          if (sides[0].shape === sides[1].shape) return;
          const meeting: Meeting = { layer: l, loop: o, index, joint, sides, middles: [middleOf(loop, index), middleOf(loop, next)] };
          for (const { shape } of sides) this.meetings.set(shape, [...(this.meetings.get(shape) ?? []), meeting]);
        }),
      ),
    );
  }

  private sizeOf = (id: string) => this.radii.findIndex(({ ids }) => ids.includes(id));

  private idsOf = (g: number) => this.clusters[g].members.map((m) => m.id);

  private meetingsOf = (ids: Iterable<string>) => new Set([...ids].flatMap((id) => this.meetings.get(id) ?? []));

  private besides = (ids: Iterable<string>) => new Set([...this.meetingsOf(ids)].flatMap((m) => m.sides.map((s) => s.shape)));

  /** Clusters after each other along the outline, starting with the one that carries most of it. */
  private order(): number[] {
    const weight = (g: number) => this.idsOf(g).reduce((sum, id) => sum + this.own.get(id)!.weight, 0);
    const left = new Set(this.clusters.keys());
    const reached = new Set<number>();
    const order: number[] = [];
    while (left.size > 0) {
      const near = [...left].filter((g) => reached.has(g));
      const next = (near.length > 0 ? near : [...left]).reduce((a, b) => (weight(b) > weight(a) ? b : a));
      order.push(next);
      left.delete(next);
      for (const id of this.besides(this.idsOf(next))) if (this.clusterOf.has(id)) reached.add(this.clusterOf.get(id)!);
    }
    return order;
  }

  /** Of the drafts that leave the clusters still to come the same choices, only the best can win. */
  private distinct(drafts: Draft[], later: number[]): Draft[] {
    const ids = later.flatMap(this.idsOf);
    const front = [...new Set([...this.besides(this.besides(ids))].flatMap((id) => this.clusterOf.get(id) ?? []))];
    const sizes = [...new Set(later.flatMap((g) => this.clusters[g].members.map((m) => m.size)))];
    const seen = new Set<string>();
    return drafts.filter(({ places, radii }) => {
      const key = JSON.stringify([front.map((g) => places[g]), sizes.map((size) => radii[size])]);
      return !seen.has(key) && seen.add(key);
    });
  }

  /* ---- damage ---- */

  /** Damage along the stretch a shape carries, infinite when it is too much. */
  private damage(id: string, shift: (p: Probe) => number): number {
    const { probes, weight } = this.own.get(id)!;
    let [sum, square] = [0, 0];
    for (const p of probes) {
      const by = shift(p);
      sum += p.weight * Math.min(1, by / p.room) ** 2;
      square += p.weight * by ** 2;
      if (sum > CLOSE ** 2 * weight || square > FAR ** 2 * weight) return Infinity;
    }
    return sum / this.total;
  }

  private damageBy = (shape: Shape) => this.damage(shape.id, (p) => distanceToShape(shape, p.at));

  private cornerDamage(from: Pt, to: Pt): number {
    const shift = dist(from, to);
    return shift > FAR ? Infinity : (CORNER_LENGTH * (shift / ROOM) ** 2) / this.total;
  }

  private oddness = (r: number) => (Math.round((2 * r) / this.cell) % 2 ? HALF_RADIUS ** 2 / this.circles.length : 0);

  /** The circle of radius `r` that follows an arc best. */
  private fitOf(id: string, r: number): { circle: CircleShape; cost: number } {
    const key = `${id} ${r}`;
    const known = this.fitted.get(key);
    if (known) return known;
    const drawn = this.part.model.shapes[id] as CircleShape;
    let { cx, cy } = drawn;
    for (let round = 0; round < 4; round++) {
      let [xx, xy, yy, x, y] = [0, 0, 0, 0, 0];
      for (const { at, weight, room } of this.own.get(id)!.probes) {
        const d = dist(at, { x: cx, y: cy }) || 1;
        const [nx, ny, w] = [(at.x - cx) / d, (at.y - cy) / d, weight / room ** 2];
        xx += w * nx * nx;
        xy += w * nx * ny;
        yy += w * ny * ny;
        x += w * nx * (d - r);
        y += w * ny * (d - r);
      }
      // Short arcs hardly say where along them the centre is. There it stays near the one that was drawn.
      const pull = 1e-4 * (xx + yy) + 1e-12;
      [xx, yy, x, y] = [xx + pull, yy + pull, x + pull * (drawn.cx - cx), y + pull * (drawn.cy - cy)];
      const det = xx * yy - xy * xy;
      cx += (yy * x - xy * y) / det;
      cy += (xx * y - xy * x) / det;
    }
    const circle = { ...drawn, cx, cy, r };
    const fit = { circle, cost: this.damageBy(circle) };
    this.fitted.set(key, fit);
    return fit;
  }

  /* ---- choices ---- */

  private choicesFor({ ids, r, settled }: SharedRadius): { r: number | null; cost: number }[] {
    const half = this.cell / 2;
    const nearest = nearestStep(r, this.options, this.cell);
    const around = Array.from({ length: 13 }, (_, k) => (Math.round(r / half) + k - 6) * half).filter(
      (step) => step > 0 && nearestStep(step, this.options, this.cell) === step && (step === nearest || Math.max(step / r, r / step) < BEND),
    );
    const steps = settled === undefined ? around : settled === null ? [] : [settled];
    const choices = steps
      .map((step) => ({ r: step, cost: ids.reduce((sum, id) => sum + this.fitOf(id, step).cost + this.oddness(step), 0) }))
      .filter((c) => c.cost < Infinity)
      .sort((a, b) => a.cost - b.cost)
      .slice(0, RADII);
    return choices.length > 0 ? choices : [{ r: null, cost: 0 }];
  }

  /** Every place for a cluster, and none at all. */
  private waysFor(draft: Draft, g: number): Draft[] {
    const { members } = this.clusters[g];
    const nowhere = { ...draft, places: replaced(draft.places, g, null), cost: draft.cost + (members.length * OFF_GRID ** 2) / this.circles.length };
    if (members.some((m) => draft.radii[m.size] === null)) return [nowhere];
    const cost = draft.cost - members.reduce((sum, m) => sum + this.fitOf(m.id, draft.radii[m.size]!).cost, 0);
    const isPlacedBefore = (id: string) => this.clusterOf.has(id) && this.clusterOf.get(id) !== g && this.isFixed(id, draft);
    const near = [...this.meetingsOf(this.idsOf(g))].filter((m) => m.sides.some((s) => isPlacedBefore(s.shape)));
    const somewhere = this.placesFor(g, draft).map((place): Draft => {
      const shapes = { ...draft.model.shapes, ...this.circlesAt(g, place.at, draft) };
      const damage = near.reduce((sum, m) => sum + this.meetingDamage(m, shapes), place.cost);
      return { ...draft, places: replaced(draft.places, g, place.at), model: { ...draft.model, shapes }, cost: cost + damage };
    });
    return [...somewhere.filter((way) => way.cost < Infinity), nowhere];
  }

  /** Places on the grid for a cluster by itself, best first. */
  private placesFor(g: number, draft: Draft): { at: Pt; cost: number }[] {
    const { members, onAxis } = this.clusters[g];
    const key = `${g} ${members.map((m) => draft.radii[m.size])}`;
    const known = this.spots.get(key);
    if (known) return known;
    const { circle } = this.fitOf(members[0].id, draft.radii[members[0].size]!);
    const around = (v: number) => Array.from({ length: 2 * REACH + 1 }, (_, i) => onHalfLine(v, this.cell) + ((i - REACH) * this.cell) / 2);
    const isOwn = (id: string) => this.still.has(id) || this.clusterOf.get(id) === g;
    const fixed = [...this.meetingsOf(this.idsOf(g))].filter((m) => m.sides.every((s) => isOwn(s.shape)));
    const places = (onAxis ? [this.axis] : around(circle.cx))
      .flatMap((x) => around(circle.cy).map((y) => ({ x, y })))
      .flatMap((at) => {
        const circles = this.circlesAt(g, at, draft);
        let cost = 0;
        for (const id in circles) if ((cost += this.damageBy(circles[id])) === Infinity) return [];
        if (fixed.length > 0) {
          const shapes = { ...this.start.shapes, ...circles };
          for (const m of fixed) cost += this.meetingDamage(m, shapes);
        }
        return cost < Infinity ? [{ at, cost }] : [];
      })
      .sort((a, b) => a.cost - b.cost)
      .slice(0, PLACES);
    this.spots.set(key, places);
    return places;
  }

  private circlesAt(g: number, at: Pt, { radii }: Draft): Record<string, CircleShape> {
    const circles: Record<string, CircleShape> = {};
    for (const { id, mirrored, size } of this.clusters[g].members) {
      circles[id] = { id, kind: "circle", cx: mirrored ? 2 * this.axis - at.x : at.x, cy: at.y, r: radii[size]! };
    }
    return circles;
  }

  /* ---- neighbours ---- */

  /** Where two shapes meet, or null when they do not or an arc would turn inside out. */
  private meet({ joint, sides: [a, b], middles }: Meeting, shapes: Record<string, Shape>): Pt | null {
    const [one, two] = [shapes[a.shape], shapes[b.shape]];
    const touch = joint.kind === "smooth" ? contactPoint(one, a.dir, two, b.dir) : null;
    const spots = joint.kind === "corner" ? intersect(one, two) : touch ? [touch] : [];
    if (spots.length === 0) return null;
    const spot = spots.reduce((p, q) => (dist(q, joint) < dist(p, joint) ? q : p));
    const goesOn = (shape: Shape, middle: number | null, dir: number) =>
      shape.kind === "line" || middle === null || signedAngle(Math.atan2(spot.y - shape.cy, spot.x - shape.cx) - middle) * dir > 0;
    return goesOn(one, middles[0], a.dir) && goesOn(two, middles[1], -b.dir) ? spot : null;
  }

  /** Damage where two shapes meet that are both where they are going to stay. */
  private meetingDamage(meeting: Meeting, shapes: Record<string, Shape>): number {
    const { joint, sides: [a, b] } = meeting;
    if (joint.kind === "smooth" && Math.abs(smoothGap(shapes[a.shape], a.dir, shapes[b.shape], b.dir)) > 1e-6) return Infinity;
    const spot = this.meet(meeting, shapes);
    if (!spot) return Infinity;
    return joint.kind === "smooth" ? 0 : this.cornerDamage(joint, spot);
  }

  private isDecided(id: string, draft: Draft): boolean {
    const g = this.clusterOf.get(id);
    return g === undefined || draft.places[g] !== undefined;
  }

  private isFixed(id: string, draft: Draft): boolean {
    const g = this.clusterOf.get(id);
    return g === undefined ? this.still.has(id) : Boolean(draft.places[g]);
  }

  private radiusIn({ radii }: Draft, id: string): number {
    return radii[this.sizeOf(id)] ?? (this.start.shapes[id] as CircleShape).r;
  }

  /** Works out what became certain when cluster `g` was decided. null when the outline cannot follow. */
  private follow(draft: Draft, g: number): Draft | null {
    const ids = this.idsOf(g);
    const known = new Set(draft.known);
    const isKnown = (m: Meeting) => m.sides.every((s) => known.has(s.shape));
    const shapes = { ...draft.model.shapes };
    let { cost } = draft;
    const fresh = new Set(draft.places[g] ? ids : []);
    for (const id of new Set([...ids, ...this.besides(ids)])) {
      if (known.has(id) || fresh.has(id) || ![id, ...this.touching(id)].every((other) => this.isDecided(other, draft))) continue;
      const shape = this.settle(id, draft);
      if (!shape) return null;
      shapes[id] = shape;
      fresh.add(id);
      const isOffScale = shape.kind === "circle" && draft.radii[this.sizeOf(id)] === null;
      // The search cannot help a circle that is off the scale, so where it is now does not count against a draft.
      if (!isOffScale) cost += this.damageBy(shape) - (shape.kind === "circle" ? this.fitOf(id, shape.r).cost : 0);
    }
    for (const id of fresh) known.add(id);
    const met = [...this.meetingsOf(fresh)].filter(isKnown);
    const layers = draft.model.layers.map((layer) => ({ ...layer, loops: [...layer.loops] }));
    for (const m of met) {
      const fixed = m.sides.filter((s) => this.isFixed(s.shape, draft)).length;
      // Two that are both free have yet to find each other.
      if (fixed === 0 && m.joint.kind === "smooth") continue;
      const spot = this.meet(m, shapes);
      if (!spot) return null;
      if (fixed < 2 && m.joint.kind === "corner") cost += this.cornerDamage(m.joint, spot);
      const loop = layers[m.layer].loops[m.loop];
      layers[m.layer].loops[m.loop] = { ...loop, joints: replaced(loop.joints, m.index, { ...m.joint, ...spot }) };
    }
    const model = { ...draft.model, shapes, layers };
    // Next to a corner that moved, an arc can come out shorter than the stretch it stands for.
    for (const id of new Set(met.flatMap((m) => m.sides.map((s) => s.shape)))) {
      const around = this.meetings.get(id)!;
      if (this.still.has(id) || !around.every(isKnown) || around.every((m) => m.joint.kind === "smooth")) continue;
      cost += this.damage(id, (p) => shiftOf(p, model)) - this.damageBy(shapes[id]);
    }
    return cost < Infinity ? { ...draft, model, known, cost } : null;
  }

  /** Shapes that a shape runs into smoothly. */
  private touching = (id: string) =>
    (this.meetings.get(id) ?? []).flatMap(({ joint, sides: [a, b] }) => (joint.kind === "corner" ? [] : a.shape === id ? b.shape : a.shape));

  /** Where a shape that is not on the grid ends up between neighbours that stay where they are. null when it cannot reach them. */
  private settle(id: string, draft: Draft): Shape | null {
    const drawn = this.part.model.shapes[id];
    const held = (this.meetings.get(id) ?? []).flatMap(({ joint, sides: [a, b] }) => {
      const [me, other] = a.shape === id ? [a, b] : [b, a];
      return joint.kind === "smooth" && this.isFixed(other.shape, draft) ? [{ turn: me.dir * other.dir, shape: draft.model.shapes[other.shape] }] : [];
    });
    if (drawn.kind === "line") {
      const circles = held.flatMap(({ turn, shape }) => (shape.kind === "circle" ? [{ ...shape, r: turn * shape.r }] : []));
      return this.lineAlong(drawn, circles);
    }
    const r = this.radiusIn(draft, id);
    const { circle } = this.fitOf(id, r);
    if (held.length === 0) return circle;
    const [one, two] = held.map(({ turn, shape }): Shape =>
      shape.kind === "line" ? { ...shape, offset: shape.offset - turn * r } : { ...shape, r: Math.abs(shape.r - turn * r) },
    );
    const best = { x: circle.cx, y: circle.cy };
    const spots = two ? intersect(one, two) : [nearestOnShape(one, best)];
    if (spots.length === 0) return null;
    const { x, y } = spots.reduce((p, q) => (dist(q, best) < dist(p, best) ? q : p));
    return { ...circle, cx: x, cy: y };
  }

  /** The line that touches the circles beside it. A negative radius has it pass on the other side. */
  private lineAlong(drawn: LineShape, [p, q]: CircleShape[]): LineShape | null {
    const isSteady = this.part.keep.steady.has(drawn.id);
    if (!p || (!q && !isSteady)) return drawn;
    const turned = (angle: number) => Math.abs(signedAngle(angle - drawn.angle));
    let { angle } = drawn;
    if (q) {
      const lean = Math.acos((q.r - p.r) / Math.hypot(p.cx - q.cx, p.cy - q.cy));
      const along = Math.atan2(p.cy - q.cy, p.cx - q.cx);
      angle = turned(along + lean) < turned(along - lean) ? along + lean : along - lean;
      if (Number.isNaN(lean) || (isSteady && turned(angle) > 1e-6)) return null;
    }
    return { ...drawn, angle, offset: p.cx * Math.cos(angle) + p.cy * Math.sin(angle) + p.r };
  }
}

/** Get more circles onto the grid than one at a time would, unless that costs more of the outline than it is worth. */
function allOnGrid(part: Part, start: LogoModel, radii: SharedRadius[], edges: ReadonlySet<string>, options: ProportionOptions): LogoModel {
  const search = new GridSearch(part, start, radii, edges, options);
  const off = search.countOff(start);
  if (off === 0) return start;
  let [best, least] = [start, search.cost(start)];
  for (const draft of search.drafts().slice(0, FINALS)) {
    const model = search.finish(draft);
    if (!model || search.countOff(model) >= off) continue;
    const cost = search.cost(model);
    if (cost < least) [best, least] = [model, cost];
  }
  return best;
}
