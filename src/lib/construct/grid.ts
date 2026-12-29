/** Radii, straight edges and centres on a square module grid through the middle of the artboard. */
import { refreshJoints } from "./geometry";
import { shapeLengths } from "./path";
import { attempt, circlesOf, isHurt, isParallel, persuade, sizesOf, smoothNeighbours, solvePart, twinsOf, uprightAxis, type Goal, type Part, type Piece } from "./parts";
import { halfModules, moduleSize, snapRadius } from "./scale";
import { lineSpans, mirrorShape } from "./solver";
import { strainOf } from "./strain";
import { ARTBOARD, type CircleShape, type LineShape, type LogoModel, type ProportionOptions, type Pt, type Shape } from "./types";

const MIDDLE = ARTBOARD / 2;

/** Halfway cases go towards the middle, so that both sides of a symmetric logo take the same turn. */
const TOWARDS_MIDDLE = 0.02;

/** The grid or half line for `v`. */
function onHalves(v: number, cell: number): number {
  const halves = Math.round((Math.abs(v - MIDDLE) * 2) / cell - TOWARDS_MIDDLE);
  return MIDDLE + (Math.sign(v - MIDDLE) * halves * cell) / 2;
}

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
        x: upright ? rail.offset * Math.cos(rail.angle) : onHalves(at.x, cell),
        y: rail && !upright ? rail.offset * Math.sin(rail.angle) : onHalves(at.y, cell),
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
  return {
    unit: cell,
    models: best.models.map((m, i) => centresOnGrid(parts[i], m, edges, cell)),
    snapped: new Set(Object.keys(best.goal.radii)),
  };
}

/** The grid or half point for `(x, y)`, then the others around it. */
function pointsAround(x: number, y: number, cell: number): Pt[] {
  const [nx, ny] = [onHalves(x, cell), onHalves(y, cell)];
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
