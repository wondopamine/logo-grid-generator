import { describe, expect, it } from "vitest";
import { fitTrace } from "./fit";
import { lineS, ringWithDot, roundedSquare } from "./fixtures";
import { dist, distanceToShape, intersect, refreshJoints, smoothGap } from "./geometry";
import { sampleLoop } from "./path";
import { applyProportions, describeProportions, distinctCircles, snapRadius } from "./proportions";
import { nearestStep, stepFrom } from "./scale";
import { mirrorShape, solveModel } from "./solver";
import { seeded } from "./test-raster";
import { PHI, type CircleShape, type LineShape, type LogoModel, type ProportionOptions, type Pt, type Shape, type TraceResult } from "./types";

/* ---- systems --------------------------------------------------------- */

const golden: ProportionOptions = { system: "golden", strength: 1, halfSteps: false, divisions: 24 };
const halves: ProportionOptions = { ...golden, halfSteps: true };
const grid: ProportionOptions = { ...golden, system: "grid" };
const none: ProportionOptions = { ...golden, system: "none" };
const CELL = 640 / 24;

const apply = (model: LogoModel, options: ProportionOptions) => applyProportions({ model, evidence: {} }, options);

/* ---- logos ----------------------------------------------------------- */

type Entry = [x: number, y: number, r: number];

/** A shape with straight edges and rounded corners, as designers draw them. Radius 0 is a sharp corner. */
function rounded(corners: Entry[]): LogoModel {
  const n = corners.length;
  const shapes: Record<string, Shape> = {};
  const edge = (i: number) => {
    const [a, b] = [corners[(i + n) % n], corners[(i + 1) % n]];
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.PI / 2;
    const id = `e${(i + n) % n}`;
    return { id, kind: "line" as const, angle, offset: a[0] * Math.cos(angle) + a[1] * Math.sin(angle) };
  };
  const segments: { shape: string; dir: 1 | -1 }[] = [];
  const joints: LogoModel["layers"][0]["loops"][0]["joints"] = [];
  corners.forEach(([x, y, r], i) => {
    const [before, after] = [edge(i - 1), edge(i)];
    shapes[after.id] = after;
    if (r > 0) {
      const turn = Math.sign(Math.sin(after.angle - before.angle)) as 1 | -1;
      const half = Math.atan2(Math.sin(after.angle - before.angle), Math.cos(after.angle - before.angle)) / 2;
      const middle = before.angle + half;
      const away = (turn * r) / Math.cos(half);
      const [cx, cy] = [x - away * Math.cos(middle), y - away * Math.sin(middle)];
      const id = `c${i}`;
      shapes[id] = { id, kind: "circle", cx, cy, r };
      const touch = (angle: number) => ({ kind: "smooth" as const, x: cx + turn * r * Math.cos(angle), y: cy + turn * r * Math.sin(angle) });
      joints.push(touch(before.angle));
      segments.push({ shape: id, dir: turn });
      joints.push(touch(after.angle));
    } else joints.push({ kind: "corner", x, y });
    segments.push({ shape: after.id, dir: 1 });
  });
  // Built from the joint in front of the first corner; a loop counts them from behind its first segment.
  const model: LogoModel = {
    shapes,
    mirrorX: null,
    pairs: [],
    layers: [{ id: "layer-0", color: "#111111", mode: "fill", strokeWidth: 0, loops: [{ id: `rim`, closed: true, segments, joints: [...joints.slice(1), joints[0]] }] }],
  };
  return refreshJoints(model);
}

/** Several shapes in one logo. */
function together(...models: LogoModel[]): LogoModel {
  return {
    ...models[0],
    shapes: Object.assign({}, ...models.map((m) => m.shapes)),
    layers: [{ ...models[0].layers[0], loops: models.flatMap((m) => m.layers[0].loops) }],
  };
}

const disc = (id: string, cx: number, cy: number, r: number, dir: 1 | -1 = 1): LogoModel => ({
  shapes: { [id]: { id, kind: "circle", cx, cy, r } },
  mirrorX: null,
  pairs: [],
  layers: [{ id: "layer-0", color: "#111111", mode: "fill", strokeWidth: 0, loops: [{ id: `${id}-rim`, closed: true, segments: [{ shape: id, dir }], joints: [] }] }],
});

/** Two lobes that cross on the mirror axis, each running on into a flat side. The cusp moves fast when the lobes change size. */
function heart(): LogoModel {
  const [r, side] = [168, 640];
  const lobe: CircleShape = { id: "left", kind: "circle", cx: 342, cy: 430, r };
  const tip = { x: 500, y: 800 };
  const centres = intersect({ ...lobe, r: side - r }, { id: "", kind: "circle", cx: tip.x, cy: tip.y, r: side });
  const { x, y } = centres.reduce((a, b) => (a.x > b.x ? a : b));
  const flank: CircleShape = { id: "left-side", kind: "circle", cx: x, cy: y, r: side };
  const reach = r / (side - r);
  const touch = { x: lobe.cx - (x - lobe.cx) * reach, y: lobe.cy - (y - lobe.cy) * reach };
  const cusp = { x: 500, y: lobe.cy - Math.sqrt(r * r - (500 - lobe.cx) ** 2) };
  const shapes: Shape[] = [lobe, mirrorShape(lobe, 500, "right"), mirrorShape(flank, 500, "right-side"), flank];
  return {
    shapes: Object.fromEntries(shapes.map((s) => [s.id, s])),
    mirrorX: 500,
    pairs: [["left", "right"], ["left-side", "right-side"]],
    layers: [
      {
        id: "layer-0",
        color: "#111111",
        mode: "fill",
        strokeWidth: 0,
        loops: [
          {
            id: "rim",
            closed: true,
            segments: shapes.map(({ id }) => ({ shape: id, dir: 1 })),
            joints: [
              { kind: "corner", ...cusp },
              { kind: "smooth", x: 1000 - touch.x, y: touch.y },
              { kind: "corner", ...tip },
              { kind: "smooth", ...touch },
            ],
          },
        ],
      },
    ],
  };
}

/** A letter u: an even stem with round caps, bent round a bowl. */
function letterU(stem: number, inner: number): LogoModel {
  const [left, top, middle] = [300, 250, 560];
  const outer = inner + 2 * stem;
  const xs = [left, left + stem, left + stem + inner, left + outer];
  const upright = (id: string, x: number, facing: 1 | -1): Shape => ({ id, kind: "line", angle: facing > 0 ? 0 : Math.PI, offset: facing * x });
  const circle = (id: string, cx: number, cy: number, r: number): Shape => ({ id, kind: "circle", cx, cy, r });
  const shapes = [
    upright("a", xs[0], -1),
    circle("cap-left", left + stem / 2, top, stem / 2),
    upright("b", xs[1], 1),
    circle("inner", left + outer / 2, middle, inner / 2),
    upright("c", xs[2], -1),
    circle("cap-right", xs[3] - stem / 2, top, stem / 2),
    upright("d", xs[3], 1),
    circle("outer", left + outer / 2, middle, outer / 2),
  ];
  const at = [[xs[0], top], [xs[1], top], [xs[1], middle], [xs[2], middle], [xs[2], top], [xs[3], top], [xs[3], middle], [xs[0], middle]];
  return {
    shapes: Object.fromEntries(shapes.map((s) => [s.id, s])),
    mirrorX: null,
    pairs: [],
    layers: [
      {
        id: "layer-0",
        color: "#111111",
        mode: "fill",
        strokeWidth: 0,
        loops: [
          {
            id: "u",
            closed: true,
            segments: shapes.map((s) => ({ shape: s.id, dir: s.id === "inner" ? -1 : 1 })),
            joints: at.map(([x, y]) => ({ kind: "smooth", x, y })),
          },
        ],
      },
    ],
  };
}

/** The ring with every radius wrong by up to 5%, each its own way. */
function sloppyRing(): LogoModel {
  const model = ringWithDot();
  const radii = { outer: 300 * 1.05, inner: (300 / PHI) * 0.96, dot: (300 / PHI ** 2) * 1.04 };
  const solved = solveModel(model, { radii });
  expect(solved.ok).toBe(true);
  return solved.model;
}

/** Badge that is the same on both sides, with corners in two sizes and a hole. */
function badge(): LogoModel {
  const rim = rounded([[230, 200, 97], [770, 200, 97], [690, 760, 61], [310, 760, 61]]);
  return {
    ...together(rim, disc("hole", 500, 430, 118, -1)),
    mirrorX: 500,
    pairs: [["c0", "c1"], ["c2", "c3"], ["e1", "e3"], ["e0", "e0"], ["e2", "e2"], ["hole", "hole"]],
  };
}

function tracedScribble(random: () => number): { model: LogoModel } {
  const size = 60 + 260 * random();
  const at = () => ({ x: 500 + (random() - 0.5) * 2 * size, y: 500 + (random() - 0.5) * 2 * size });
  const corners = Array.from({ length: 4 + Math.floor(7 * random()) }, at);
  const closed = random() > 0.3;
  const ring = closed ? [...corners, corners[0]] : corners;
  const points: Pt[] = ring.slice(1).flatMap((b, i) => {
    const a = ring[i];
    const steps = Math.max(1, Math.round(dist(a, b) / 2));
    return Array.from({ length: steps }, (_, k) => ({ x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps }));
  });
  const box = { x: 0, y: 0, width: 1000, height: 1000 };
  const trace: TraceResult = {
    kind: closed ? "solid" : "line",
    detectedKind: closed ? "solid" : "line",
    rough: random() > 0.5,
    layers: [{ id: "layer-0", color: "#123456", mode: closed ? "fill" : "stroke", strokeWidth: closed ? 0 : 5 + 40 * random(), paths: [{ points, closed }] }],
    regions: [],
    bounds: box,
    imageBox: box,
    mirror: { x: 500, score: 0, applied: random() > 0.7 },
  };
  return fitTrace(trace, { detail: random() });
}

/** Rounded polygons, discs and rings of any size, not chosen to suit any scale. */
function randomLogo(random: () => number): LogoModel {
  const between = (a: number, b: number) => a + (b - a) * random();
  const n = 3 + Math.floor(4 * random());
  const size = between(60, 320);
  const corners = Array.from({ length: n }, (_, i): Entry => {
    const a = ((i + between(-0.25, 0.25)) / n) * 2 * Math.PI;
    return [500 + size * Math.cos(a), 500 + size * Math.sin(a), random() > 0.25 ? size * between(0.02, 0.22) : 0];
  });
  const hole = size * between(0.05, 0.3);
  return together(rounded(corners), disc("hole", 500, 500, hole, -1), disc("dot", 500, 500, hole * between(0.2, 0.9)));
}

/* ---- checks ---------------------------------------------------------- */

const circles = (model: LogoModel) => Object.values(model.shapes).filter((s): s is CircleShape => s.kind === "circle");
const radius = (model: LogoModel, id: string) => (model.shapes[id] as CircleShape).r;
const line = (model: LogoModel, id: string) => model.shapes[id] as LineShape;
const loopsOf = (model: LogoModel) => model.layers.flatMap((l) => l.loops);

/** Checks the outline itself: every joint on both of its shapes, every smooth one tangent, every number finite. */
function expectSound(model: LogoModel) {
  for (const loop of loopsOf(model)) {
    loop.joints.forEach((joint, i) => {
      const [a, b] = [loop.segments[i], loop.segments[(i + 1) % loop.segments.length]];
      const [sa, sb] = [model.shapes[a.shape], model.shapes[b.shape]];
      if (joint.kind === "smooth") expect(Math.abs(smoothGap(sa, a.dir, sb, b.dir))).toBeLessThan(1e-3);
      expect(distanceToShape(sa, joint)).toBeLessThan(1e-3);
      expect(distanceToShape(sb, joint)).toBeLessThan(1e-3);
    });
    if (loop.start) expect(distanceToShape(model.shapes[loop.segments[0].shape], loop.start)).toBeLessThan(1e-3);
    if (loop.end) expect(distanceToShape(model.shapes[loop.segments[loop.segments.length - 1].shape], loop.end)).toBeLessThan(1e-3);
  }
  for (const shape of Object.values(model.shapes)) {
    for (const v of Object.values(shape)) if (typeof v === "number") expect(Number.isFinite(v)).toBe(true);
  }
  for (const layer of model.layers) expect(layer.strokeWidth).toBeGreaterThanOrEqual(0);
}

/** Largest distance between two outlines, either way round. */
function shift(a: LogoModel, b: LogoModel): number {
  const apart = (p: Pt, line: Pt[], closed: boolean) => {
    let best = Infinity;
    for (let i = closed ? 0 : 1; i < line.length; i++) {
      const [u, v] = [line[(i || line.length) - 1], line[i]];
      const [dx, dy] = [v.x - u.x, v.y - u.y];
      const t = Math.min(1, Math.max(0, ((p.x - u.x) * dx + (p.y - u.y) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, (p.x - u.x - t * dx) ** 2 + (p.y - u.y - t * dy) ** 2);
    }
    return Math.sqrt(best);
  };
  return Math.max(
    ...loopsOf(a).flatMap((loop, i) => {
      const [p, q] = [sampleLoop(a, loop, 6), sampleLoop(b, loopsOf(b)[i], 6)];
      return [...p.map((at) => apart(at, q, loop.closed)), ...q.map((at) => apart(at, p, loop.closed))];
    }),
  );
}

/** How far a number is from the nearest whole one. */
const offWhole = (v: number) => Math.abs(v - Math.round(v));
const power = (ratio: number) => Math.log(ratio) / Math.log(PHI);

function expectGoldenRatios(model: LogoModel, step = 1) {
  for (const a of circles(model)) for (const b of circles(model)) expect(offWhole(power(a.r / b.r) / step)).toBeLessThan(1e-6);
}

const LOGOS: [string, () => LogoModel][] = [
  ["a ring with a dot", ringWithDot],
  ["a sloppy ring", sloppyRing],
  ["a rounded square", roundedSquare],
  ["a rounded square with odd corners", () => rounded([[190, 190, 40], [810, 190, 130], [810, 810, 75], [190, 810, 200]])],
  ["a mirrored badge", badge],
  ["a letter u", () => letterU(61, 143)],
  ["a line", lineS],
];

/* ---------------------------------------------------------------------- */

describe("golden proportions", () => {
  it("recognises a logo that is golden already and leaves it alone", () => {
    for (const options of [golden, halves]) {
      const { model, report } = apply(ringWithDot(), options);
      expect(report).toMatchObject({ onScale: 3, total: 3, labels: { dot: "1", inner: "φ", outer: "φ²" } });
      expect(report.unit).toBeCloseTo(300 / PHI ** 2, 6);
      expect(shift(ringWithDot(), model)).toBeLessThan(0.5);
      expectSound(model);
    }
  });

  it("corrects radii that are off by 5% to exact powers of phi", () => {
    const drawn = sloppyRing();
    expect(describeProportions(drawn, golden).onScale).toBeLessThan(3);
    const { model, report } = apply(drawn, golden);
    expect(report).toMatchObject({ onScale: 3, total: 3, labels: { dot: "1", inner: "φ", outer: "φ²" } });
    expectGoldenRatios(model);
    expectSound(model);
    expect(shift(drawn, model)).toBeLessThan(20);
  });

  it("corrects tangent corners without opening a joint", () => {
    const drawn = rounded([[190, 190, 105], [810, 190, 105 * PHI * 1.05], [810, 810, 105], [190, 810, 105 * PHI * 0.95]]);
    const { model, report } = apply(drawn, golden);
    expect(report).toMatchObject({ onScale: 4, total: 4, labels: { c0: "1", c1: "φ", c2: "1", c3: "φ" } });
    expectGoldenRatios(model);
    expectSound(model);
    expect(shift(drawn, model)).toBeLessThan(8);
  });

  it("uses steps of √φ when half steps are allowed", () => {
    const drawn = together(disc("a", 300, 500, 100), disc("b", 620, 500, 100 * Math.sqrt(PHI) * 1.01));
    const { model, report } = apply(drawn, halves);
    expect(report.labels).toEqual({ a: "√φ", b: "φ" });
    expectGoldenRatios(model, 0.5);
    expect(shift(drawn, model)).toBeLessThan(2);
    // Whole steps have to bend the drawing much further.
    expect(shift(drawn, apply(drawn, golden).model)).toBeGreaterThan(8);
  });

  it("does not close up a thin ring", () => {
    const drawn = together(disc("outer", 500, 500, 320), disc("inner", 500, 500, 290, -1));
    const { model, report } = apply(drawn, golden);
    expect(radius(model, "outer") - radius(model, "inner")).toBeGreaterThan(20);
    expect(radius(model, "outer") - radius(model, "inner")).toBeLessThan(40);
    expect(shift(drawn, model)).toBeLessThan(6);
    // Both cannot be on the scale, and the report says so.
    expect(report).toMatchObject({ onScale: 1, total: 2 });
    expect(Object.keys(report.labels)).toHaveLength(1);
  });

  it("keeps a bent stroke even, though not both of its sides can be on the scale", () => {
    const { model, report } = apply(letterU(62, 158), golden);
    const [inner, outer, left, right] = ["inner", "outer", "cap-left", "cap-right"].map((id) => model.shapes[id] as CircleShape);
    expect(Math.hypot(inner.cx - outer.cx, inner.cy - outer.cy)).toBeLessThan(0.01);
    expect(outer.r - inner.r).toBeCloseTo(2 * left.r, 1);
    expect(left.r).toBeCloseTo(right.r, 6);
    expect(report.onScale).toBe(3);
  });

  it("keeps as many circles on the scale as geometry allows", () => {
    // Caps, inside and outside of the bowl cannot all be golden: two stems and the gap between them add up to the width.
    const { model, report } = apply(letterU(61, 143), golden);
    expect(report).toMatchObject({ onScale: 3, total: 4 });
    expectSound(model);
    expect(shift(letterU(61, 143), model)).toBeLessThan(5);
  });

  it("changes nothing where there is no circle", () => {
    const triangle = rounded([[500, 180, 0], [820, 800, 0], [180, 800, 0]]);
    const { model, report } = apply(triangle, golden);
    expect(shift(triangle, model)).toBe(0);
    expect(report).toMatchObject({ labels: {}, onScale: 0, total: 0 });
    expect(report.unit).toBeGreaterThan(0);
  });
});

describe("grid proportions", () => {
  it("puts radii, centres and edges on the grid", () => {
    const drawn = rounded([[203, 201, 105], [797, 201, 105], [797, 799, 105], [203, 799, 105]]);
    const { model, report } = apply(drawn, grid);
    expect(report).toMatchObject({ onScale: 4, total: 4, labels: { c0: "4u", c1: "4u", c2: "4u", c3: "4u" } });
    expect(report.unit).toBeCloseTo(CELL, 9);
    for (const c of circles(model)) {
      expect(offWhole(c.r / CELL)).toBeLessThan(1e-6);
      expect(offWhole((2 * (c.cx - 500)) / CELL)).toBeLessThan(1e-6);
      expect(offWhole((2 * (c.cy - 500)) / CELL)).toBeLessThan(1e-6);
    }
    for (const id of ["e0", "e1", "e2", "e3"]) {
      const { angle, offset } = line(model, id);
      const at = offset * (Math.cos(angle) + Math.sin(angle));
      expect(offWhole((at - 500) / CELL)).toBeLessThan(1e-6);
    }
    expectSound(model);
    expect(shift(drawn, model)).toBeLessThan(CELL);
  });

  it("puts free circles on grid points and lets small ones use half modules", () => {
    const drawn = together(disc("big", 341, 512, 170), disc("small", 655, 484, 38));
    const { model, report } = apply(drawn, grid);
    expect(report.labels).toEqual({ big: "6u", small: "1½u" });
    for (const c of circles(model)) for (const v of [c.cx, c.cy]) expect(offWhole((2 * (v - 500)) / CELL)).toBeLessThan(1e-6);
  });

  it("falls back on half modules for circles that cannot follow to a whole one", () => {
    const { model, report } = apply(heart(), grid);
    expect(report.labels).toEqual({ left: "6½u", right: "6½u", "left-side": "24u", "right-side": "24u" });
    expectSound(model);
    expect(shift(heart(), model)).toBeLessThan(CELL / 2);
  });

  it.each<[string, () => LogoModel, number, number]>([
    ["a sloppy ring", sloppyRing, 24, 6],
    ["a line", lineS, 24, 8],
    ["a heart", heart, 32, 6],
  ])("finds radii and centres that are on the grid together: %s", (_, logo, divisions, most) => {
    const drawn = logo();
    const { model, report } = apply(drawn, { ...grid, divisions });
    const total = circles(drawn).length;
    expect(report).toMatchObject({ onScale: total, centred: total, total });
    for (const c of circles(model)) for (const v of [c.cx, c.cy]) expect(offWhole((2 * (v - 500) * divisions) / 640)).toBeLessThan(1e-6);
    expectSound(model);
    expect(shift(drawn, model)).toBeLessThan(most);
  });

  it("leaves a centre off the grid rather than bend the logo out of shape, and says so", () => {
    const { model, report } = apply(heart(), grid);
    expect(report).toMatchObject({ onScale: 4, centred: 2, total: 4 });
    expect(report.placed).toEqual({ left: true, right: true, "left-side": false, "right-side": false });
    expect(shift(heart(), model)).toBeLessThan(CELL / 2);
  });

  it("puts the corners of a triangle on the grid", () => {
    const drawn = rounded([[500, 176, 0], [822, 806, 0], [178, 806, 0]]);
    const { model } = apply(drawn, grid);
    for (const joint of loopsOf(model)[0].joints) {
      expect(offWhole((2 * (joint.x - 500)) / CELL)).toBeLessThan(1e-6);
      expect(offWhole((2 * (joint.y - 500)) / CELL)).toBeLessThan(1e-6);
    }
    expect(shift(drawn, model)).toBeLessThan(CELL);
  });

  it("follows the number of divisions", () => {
    for (const divisions of [8, 12, 16, 32, 64]) {
      const { model, report } = apply(roundedSquare(), { ...grid, divisions });
      expect(report.unit).toBeCloseTo(640 / divisions, 9);
      expect(report.onScale).toBe(4);
      expectSound(model);
      expect(shift(roundedSquare(), model)).toBeLessThan(640 / divisions);
    }
  });
});

describe("in every system", () => {
  const systems: [string, ProportionOptions][] = [["golden", golden], ["golden half steps", halves], ["grid", grid], ["coarse grid", { ...grid, divisions: 12 }]];

  it.each(LOGOS)("keeps the outline of %s closed at any strength", (_, logo) => {
    const drawn = logo();
    for (const [, options] of systems) {
      for (const strength of [0.1, 0.35, 0.6, 0.85, 1]) expectSound(apply(drawn, { ...options, strength }).model);
    }
  });

  it.each(LOGOS)("leaves %s unchanged at no strength", (_, logo) => {
    for (const [, options] of systems) expect(apply(logo(), { ...options, strength: 0 }).model).toEqual(logo());
  });

  it.each(LOGOS)("changes %s evenly with strength", (_, logo) => {
    for (const [, options] of systems) {
      const drawn = logo();
      const full = shift(drawn, apply(drawn, options).model);
      let previous = drawn;
      for (let k = 1; k <= 20; k++) {
        const { model } = apply(drawn, { ...options, strength: k / 20 });
        // Twice the average step is as uneven as it gets.
        expect(shift(previous, model)).toBeLessThan(0.05 + full / 10);
        previous = model;
      }
    }
  });

  it.each(systems)("keeps equal circles equal: %s", (_, options) => {
    for (const strength of [0.4, 1]) {
      const { model } = apply(roundedSquare(300, 103), { ...options, strength });
      const [first, ...others] = circles(model);
      for (const c of others) expect(c.r).toBeCloseTo(first.r, 6);
    }
  });

  it.each(systems)("keeps both sides of a mirrored logo alike: %s", (_, options) => {
    for (const strength of [0.3, 1]) {
      const { model } = apply(badge(), { ...options, strength });
      expectSound(model);
      expect(model.mirrorX).toBe(500);
      for (const [a, b] of model.pairs) {
        const image = mirrorShape(model.shapes[a], 500);
        const twin = model.shapes[b];
        if (image.kind === "circle" && twin.kind === "circle") {
          expect(Math.hypot(image.cx - twin.cx, image.cy - twin.cy) + Math.abs(image.r - twin.r)).toBeLessThan(1e-6);
        } else if (image.kind === "line" && twin.kind === "line") {
          expect(Math.abs(Math.sin(image.angle - twin.angle))).toBeLessThan(1e-9);
          expect(Math.abs(image.offset - twin.offset)).toBeLessThan(1e-6);
        }
      }
    }
  });

  it.each(systems)("keeps upright edges upright: %s", (_, options) => {
    const drawn = letterU(61, 143);
    for (const strength of [0.5, 1]) {
      const { model } = apply(drawn, { ...options, strength });
      for (const s of Object.values(model.shapes)) if (s.kind === "line") expect(Math.abs(Math.sin(2 * s.angle))).toBeLessThan(1e-6);
    }
  });

  it.each(systems)("keeps the open ends of a line near where the pen stopped: %s", (_, options) => {
    const [before, after] = [lineS(), apply(lineS(), options).model].map((m) => loopsOf(m)[0]);
    expect(dist(before.start!, after.start!)).toBeLessThan(CELL);
    expect(dist(before.end!, after.end!)).toBeLessThan(CELL);
  });

  it.each(systems)("does not touch its input: %s", (_, options) => {
    const drawn = sloppyRing();
    const copy = structuredClone(drawn);
    apply(drawn, options);
    expect(drawn).toEqual(copy);
  });

  it.each(systems)("gives the same answer whichever strength came first: %s", (_, options) => {
    const warm = sloppyRing();
    apply(warm, { ...options, strength: 0.2 });
    apply(warm, options);
    expect(apply(warm, { ...options, strength: 0.7 })).toEqual(apply(sloppyRing(), { ...options, strength: 0.7 }));
  });
});

describe("line width", () => {
  it("lands on the scale with the circles", () => {
    const { model, report } = apply(lineS(), golden);
    expect(offWhole(power(model.layers[0].strokeWidth / report.unit))).toBeLessThan(1e-6);
    expect(model.layers[0].strokeWidth / 40).toBeGreaterThan(1 / PHI);
    expect(model.layers[0].strokeWidth / 40).toBeLessThan(PHI);
    expect(apply(lineS(), grid).model.layers[0].strokeWidth).toBeCloseTo(1.5 * CELL, 9);
  });

  it("follows the strength", () => {
    const widths = [0, 0.25, 0.5, 0.75, 1].map((strength) => apply(lineS(), { ...golden, strength }).model.layers[0].strokeWidth);
    expect(widths[0]).toBe(40);
    for (let i = 1; i < widths.length; i++) expect(widths[i] / widths[i - 1]).toBeCloseTo((widths[4] / 40) ** 0.25, 9);
  });
});

describe("random logos", () => {
  const check = (model: LogoModel, options: ProportionOptions) => {
    const { model: moved, report } = apply(model, options);
    expectSound(moved);
    // Two that end up in one place are one circle.
    const distinct = distinctCircles(circles(moved));
    expect(report.total).toBe(distinct.length);
    expect(report.onScale).toBe(distinct.filter((c) => report.labels[c.id]).length);
    expect(report.centred).toBe(distinct.filter((c) => report.labels[c.id] && report.placed[c.id]).length);
    expect(report.unit).toBeGreaterThan(0);
    return { moved, report };
  };
  const systems = [golden, halves, grid, { ...grid, divisions: 9 }, { ...golden, strength: 0.6 }, { ...grid, strength: 0.6 }];

  it("never come out broken, and rarely far from the scale", () => {
    const random = seeded(2024);
    let on = 0;
    let total = 0;
    for (let round = 0; round < 40; round++) {
      const model = randomLogo(random);
      expectSound(model);
      for (const options of systems) check(model, options);
      const { moved, report } = check(model, golden);
      on += report.onScale;
      total += report.total;
      expect(shift(model, moved)).toBeLessThan(45);
    }
    expect(on / total).toBeGreaterThan(0.85);
  });

  it("never come out broken when fitted to scribbles", () => {
    const random = seeded(77);
    for (let round = 0; round < 30; round++) {
      const { model } = tracedScribble(random);
      for (const options of systems) check(model, options);
    }
  });
});

describe("describeProportions", () => {
  it("reads any model on a fixed scale and names no circle that is off it", () => {
    const unit = 300 / PHI ** 2;
    const model = together(disc("a", 500, 500, unit * PHI ** 3), disc("b", 500, 500, unit * PHI * 1.004), disc("c", 500, 500, unit * 1.2), disc("d", 500, 500, unit / PHI));
    expect(describeProportions(model, golden, unit)).toEqual({ unit, labels: { a: "φ³", b: "φ", d: "1/φ" }, placed: { a: true, b: true, c: true, d: true }, onScale: 3, centred: 3, total: 4 });
  });

  it("writes half steps with a root", () => {
    const steps = [-0.5, 0, 0.5, 1, 1.5, 2, 2.5, 10];
    const model = together(...steps.map((k, i) => disc(`${i}`, 500, 500, 50 * PHI ** k)));
    expect(Object.values(describeProportions(model, halves, 50).labels)).toEqual(["1/√φ", "1", "√φ", "φ", "φ√φ", "φ²", "φ²√φ", "φ¹⁰"]);
  });

  it("counts modules on a grid", () => {
    const model = together(...[0.5, 1, 1.5, 2, 2.5, 7, 7.2].map((k, i) => disc(`${i}`, 500, 500, k * CELL)));
    expect(describeProportions(model, grid)).toMatchObject({ labels: { 0: "½u", 1: "1u", 2: "1½u", 3: "2u", 4: "2½u", 5: "7u" }, onScale: 6, total: 7 });
  });

  it("does not take a large circle for one on the grid because it is near some half module", () => {
    const model = together(...[12.5, 30.1, 30.5, 31].map((k, i) => disc(`${i}`, 500, 500, k * CELL)));
    expect(describeProportions(model, grid).labels).toEqual({ 3: "31u" });
  });

  it("gives plain radii when no system is chosen", () => {
    const model = together(disc("a", 500, 500, 185.4), disc("b", 500, 500, 20));
    expect(describeProportions(model, none)).toEqual({ unit: 0, labels: { a: "R 185", b: "R 20" }, placed: { a: true, b: true }, onScale: 0, centred: 0, total: 2 });
    expect(apply(model, none).model).toBe(model);
  });

  it("does not take a circle for one on the grid because its radius is", () => {
    const model = together(disc("low", 511, 487, 6 * CELL), disc("near", 511, 489.9, 6 * CELL), disc("middle", 500, 500, 6 * CELL), disc("half", 500 - 1.5 * CELL, 500 + 4 * CELL, 100));
    const report = describeProportions(model, grid);
    expect(report).toMatchObject({ onScale: 3, centred: 1, total: 4 });
    expect(report.placed).toEqual({ low: false, near: false, middle: true, half: true });
    // The other systems have no places.
    expect(describeProportions(model, golden, 6 * CELL)).toMatchObject({ onScale: 3, centred: 3, placed: { low: true, near: true } });
  });

  it("allows a traced centre the same small remainder as a traced radius, and a drawn one none", () => {
    const model = disc("a", 500 + 0.015 * CELL, 500, 6 * CELL);
    expect(describeProportions(model, grid).centred).toBe(1);
    expect(describeProportions(model, grid, undefined, () => true)).toMatchObject({ onScale: 1, centred: 0, placed: { a: false } });
  });

  it("leaves circles out of the count that are counted elsewhere", () => {
    const model = together(disc("a", 500, 500, 100 * PHI), disc("corner", 300, 300, 20), disc("b", 500, 500, 117));
    const report = describeProportions(model, golden, 100, undefined, (id) => id !== "corner");
    expect(report).toMatchObject({ onScale: 1, centred: 1, total: 2 });
    expect(Object.keys(report.placed)).toEqual(["a", "corner", "b"]);
    // A corner on the same circle does not hide one that does count.
    const covered = together(disc("corner", 500, 500, 100), disc("a", 500, 500, 100));
    expect(describeProportions(covered, golden, 100, undefined, (id) => id !== "corner")).toMatchObject({ onScale: 1, total: 1 });
  });

  it("finds the scale by itself", () => {
    const { unit, onScale } = describeProportions(ringWithDot(), golden);
    expect(unit).toBeCloseTo(300 / PHI ** 2, 6);
    expect(onScale).toBe(3);
  });

  it("works for a model that has circles but no outline", () => {
    const bare = { ...ringWithDot(), layers: [] };
    expect(describeProportions(bare, golden)).toMatchObject({ onScale: 3, total: 3 });
    expect(describeProportions({ ...bare, shapes: {} }, golden)).toMatchObject({ labels: {}, onScale: 0, total: 0 });
  });
});

describe("snapRadius", () => {
  it("finds the nearest step of each scale", () => {
    expect(snapRadius(105, golden, 100)).toBeCloseTo(100, 9);
    expect(snapRadius(140, golden, 100)).toBeCloseTo(100 * PHI, 9);
    expect(snapRadius(66, golden, 100)).toBeCloseTo(100 / PHI, 9);
    expect(snapRadius(130, halves, 100)).toBeCloseTo(100 * Math.sqrt(PHI), 9);
    expect(snapRadius(96, grid, 20)).toBe(100);
    expect(snapRadius(31, grid, 20)).toBe(30);
    expect(snapRadius(1, grid, 20)).toBe(10);
  });

  it("leaves a snapped radius where it is", () => {
    for (const options of [golden, halves, grid]) {
      for (const r of [3, 17, 61, 144, 390]) {
        const once = snapRadius(r, options, 20);
        expect(snapRadius(once, options, 20)).toBeCloseTo(once, 9);
      }
    }
  });

  it("does nothing without a scale", () => {
    expect(snapRadius(123.4, none, 100)).toBe(123.4);
    expect(snapRadius(123.4, golden, 0)).toBe(123.4);
  });
});

describe("stepFrom", () => {
  const walk = (r: number, direction: 1 | -1, options: ProportionOptions, unit: number, most = 20) => {
    const steps: number[] = [];
    for (let next = stepFrom(r, direction, options, unit); next !== null && steps.length < most; next = stepFrom(next, direction, options, unit)) steps.push(next);
    return steps;
  };

  it("goes up and down the golden scale", () => {
    expect(stepFrom(100, 1, golden, 100)).toBeCloseTo(100 * PHI, 9);
    expect(stepFrom(100, -1, golden, 100)).toBeCloseTo(100 / PHI, 9);
    expect(stepFrom(100, 1, halves, 100)).toBeCloseTo(100 * Math.sqrt(PHI), 9);
    expect(stepFrom(120, 1, golden, 100)).toBeCloseTo(100 * PHI, 9);
    expect(stepFrom(120, -1, golden, 100)).toBeCloseTo(100, 9);
  });

  it("counts half modules up to ten and whole ones from there", () => {
    expect(walk(9 * 20, 1, grid, 20, 5)).toEqual([190, 200, 220, 240, 260]);
    expect(walk(12 * 20, -1, grid, 20, 5)).toEqual([220, 200, 190, 180, 170]);
    expect(stepFrom(20 * 10.3, -1, grid, 20)).toBe(200);
    expect(stepFrom(20 * 10.3, 1, grid, 20)).toBe(220);
  });

  it("ends at the smallest step instead of leaving the scale", () => {
    expect(walk(80, -1, { ...grid, divisions: 8 }, 80)).toEqual([40]);
    expect(stepFrom(3, -1, grid, 20)).toBeNull();
    expect(stepFrom(3, 1, grid, 20)).toBe(10);
    expect(stepFrom(2.6, -1, golden, 2.6)).toBeNull();
    expect(walk(100, -1, golden, 100).at(-1)).toBeGreaterThan(2);
  });

  it("starts a circle that reads as being on a step from there", () => {
    expect(stepFrom(100.3, -1, golden, 100)).toBeCloseTo(100 / PHI, 9);
    expect(stepFrom(99.7, 1, golden, 100)).toBeCloseTo(100 * PHI, 9);
    expect(stepFrom(100.3, 1, grid, 20)).toBe(110);
  });

  it("has nowhere to go without a scale", () => {
    expect(stepFrom(100, 1, none, 0)).toBeNull();
    expect(stepFrom(100, 1, golden, 0)).toBeNull();
  });

  it("always gives a step of the scale, and none in between is left out", () => {
    const random = seeded(5);
    for (let round = 0; round < 400; round++) {
      const options = [golden, halves, grid][round % 3];
      const unit = 5 + 60 * random();
      const r = 2 + 500 * random() ** 2;
      const up = stepFrom(r, 1, options, unit)!;
      expect(up).toBeGreaterThan(r);
      expect(nearestStep(up, options, unit)).toBeCloseTo(up, 9);
      const back = stepFrom(up, -1, options, unit);
      if (back !== null) expect(back).toBeLessThanOrEqual(r * 1.005 + 0.02 * unit);
    }
  });
});
