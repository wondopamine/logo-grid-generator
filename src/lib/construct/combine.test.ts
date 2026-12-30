import { describe, expect, it } from "vitest";

import { addedLoop, combineShapes, type AddedCircle, type AddedOp, type AddedRect, type AddedShape } from "./combine";
import { lineS, ringWithDot, roundedSquare } from "./fixtures";
import { dist } from "./geometry";
import { layerPath, modelBounds, sampleLoop } from "./path";
import { seeded } from "./test-raster";
import { PHI, type LogoModel, type Pt } from "./types";

const EMPTY: LogoModel = { shapes: {}, layers: [], mirrorX: null, pairs: [] };
const circle = (id: string, op: AddedOp, cx: number, cy: number, r: number): AddedCircle => ({ id, kind: "circle", op, cx, cy, r });
const rect = (id: string, op: AddedOp, cx: number, cy: number, width: number, height = width, radius = 0, angle = 0): AddedRect => ({
  id, kind: "rect", op, cx, cy, width, height, radius, angle,
});

/** Signed area by sampling. Holes subtract because they run the other way. */
const area = (model: LogoModel) =>
  model.layers.reduce(
    (sum, layer) =>
      sum +
      layer.loops.reduce((s, loop) => {
        const p = sampleLoop(model, loop, 0.5);
        return s + p.reduce((acc, a, i) => acc + a.x * p[(i + 1) % p.length].y - p[(i + 1) % p.length].x * a.y, 0) / 2;
      }, 0),
    0,
  );

const shapeCount = (model: LogoModel) => model.layers.flatMap((l) => l.loops).map((l) => l.segments.length);

/** Distance from `p` to a chain of points. */
const distanceTo = (points: Pt[], closed: boolean, p: Pt) =>
  points.reduce((least, a, i) => {
    const b = points[i + 1] ?? (closed ? points[0] : a);
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const u = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.min(least, Math.hypot(p.x - a.x - u * dx, p.y - a.y - u * dy));
  }, Infinity);

/** Whether the first layer has ink at a point: fills by the even-odd rule, strokes with round caps and joins. */
const inkOf = (model: LogoModel, step = 1) => {
  const layer = model.layers[0];
  const loops = (layer?.loops ?? []).map((loop) => ({ closed: loop.closed, points: sampleLoop(model, loop, step) }));
  return (p: Pt) => {
    if (layer?.mode === "stroke") return loops.some(({ points, closed }) => distanceTo(points, closed, p) < layer.strokeWidth / 2);
    let inside = false;
    for (const { points } of loops) {
      points.forEach((a, i) => {
        const b = points[(i + 1) % points.length];
        if (a.y > p.y !== b.y > p.y && p.x < a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x)) inside = !inside;
      });
    }
    return inside;
  };
};

/** Signed distance from an added shape's outline, negative inside. */
const depth = (o: AddedShape, p: Pt): number => {
  const [dx, dy] = [p.x - o.cx, p.y - o.cy];
  if (o.kind === "circle") return Math.hypot(dx, dy) - o.r;
  const radius = Math.min(o.radius, o.width / 2, o.height / 2);
  const qx = Math.abs(dx * Math.cos(o.angle) + dy * Math.sin(o.angle)) - o.width / 2 + radius;
  const qy = Math.abs(dy * Math.cos(o.angle) - dx * Math.sin(o.angle)) - o.height / 2 + radius;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
};

const TURNS = Array.from({ length: 8 }, (_, k) => (k * Math.PI) / 4);

/** Middle, corners and extremes: the places designers line other shapes up with. */
const spots = (s: AddedShape): Pt[] =>
  s.kind === "circle"
    ? [{ x: s.cx, y: s.cy }, ...TURNS.map((a) => ({ x: s.cx + s.r * Math.cos(a), y: s.cy + s.r * Math.sin(a) }))]
    : [-1, 0, 1].flatMap((sx) => [-1, 0, 1].map((sy) => ({ x: s.cx + (sx * s.width) / 2, y: s.cy + (sy * s.height) / 2 })));

const oneOf = <T,>(random: () => number, from: readonly T[]): T => from[Math.floor(random() * from.length)];

/** A shape that shares a point, an edge or its whole outline with one of the others. */
const touching = (random: () => number, id: string, op: AddedOp, others: AddedShape[]): AddedShape => {
  const one = <T,>(from: readonly T[]): T => oneOf(random, from);
  const sizes = [80 / 3, 160 / 3, 80, 160, 28.854381998, 46.687370800100936, 75.54175279993271, 122.22912360003365];
  const last = others.length === 0 ? circle("", "add", 500, 500, 80) : one(others);
  const at = one(spots(last));
  const [w, h, a] = [one(sizes), one(sizes), one(TURNS)];
  const kind = random();
  if (kind < 0.12) return { ...last, id, op };
  if (kind < 0.55) return circle(id, op, at.x + w * Math.cos(a), at.y + w * Math.sin(a), w);
  return rect(id, op, at.x + (one([-1, 0, 1]) * w) / 2, at.y + (one([-1, 0, 1]) * h) / 2, w, h, one([0, 0, 999]));
};

describe("starting from nothing", () => {
  it("one added circle is the logo", () => {
    const model = combineShapes(EMPTY, [circle("a", "add", 500, 500, 200)]);
    expect(shapeCount(model)).toEqual([1]);
    expect(area(model)).toBeCloseTo(Math.PI * 200 ** 2, -2);
  });

  it("cutting a concentric circle makes a ring", () => {
    const model = combineShapes(EMPTY, [circle("a", "add", 500, 500, 200), circle("b", "cut", 500, 500, 120)]);
    expect(shapeCount(model)).toEqual([1, 1]);
    expect(area(model)).toBeCloseTo(Math.PI * (200 ** 2 - 120 ** 2), -2);
  });

  it("cutting an offset circle makes a crescent from exactly two circles", () => {
    const model = combineShapes(EMPTY, [circle("a", "add", 500, 500, 200), circle("b", "cut", 590, 500, 180)]);
    expect(shapeCount(model)).toEqual([2]);
    expect(Object.keys(model.shapes).sort()).toEqual(["a", "b"]);
  });

  it("a cut with nothing to cut leaves nothing", () => {
    expect(combineShapes(EMPTY, [circle("a", "cut", 500, 500, 50)]).layers).toEqual([]);
  });

  it("removing everything leaves no outline", () => {
    const model = combineShapes(EMPTY, [circle("a", "add", 500, 500, 100), circle("b", "cut", 500, 500, 200)]);
    expect(shapeCount(model)).toEqual([]);
    expect(layerPath(model, model.layers[0])).toBe("");
  });
});

describe("relations", () => {
  it("separate circles stay two loops, nested ones vanish into the larger", () => {
    expect(shapeCount(combineShapes(EMPTY, [circle("a", "add", 300, 500, 100), circle("b", "add", 700, 500, 100)]))).toEqual([1, 1]);
    expect(shapeCount(combineShapes(EMPTY, [circle("a", "add", 500, 500, 200), circle("b", "add", 520, 500, 50)]))).toEqual([1]);
  });

  it("intersect keeps the lens", () => {
    const model = combineShapes(EMPTY, [circle("a", "add", 450, 500, 200), circle("b", "intersect", 550, 500, 200)]);
    expect(shapeCount(model)).toEqual([2]);
    expect(modelBounds(model).width).toBeCloseTo(300, 6);
  });

  it("identical and touching circles do not break anything", () => {
    const twin = combineShapes(EMPTY, [circle("a", "add", 500, 500, 200), circle("b", "add", 500, 500, 200)]);
    expect(area(twin)).toBeCloseTo(Math.PI * 200 ** 2, -2);
    const gone = combineShapes(EMPTY, [circle("a", "add", 500, 500, 200), circle("b", "cut", 500, 500, 200)]);
    expect(area(gone)).toBeCloseTo(0, 0);
    const kiss = combineShapes(EMPTY, [circle("a", "add", 400, 500, 100), circle("b", "add", 600, 500, 100)]);
    expect(area(kiss)).toBeCloseTo(2 * Math.PI * 100 ** 2, -2);
    const innerKiss = combineShapes(EMPTY, [circle("a", "add", 500, 500, 200), circle("b", "cut", 600, 500, 100)]);
    expect(area(innerKiss)).toBeCloseTo(Math.PI * (200 ** 2 - 100 ** 2), -2);
  });
});

describe("shapes that touch", () => {
  const golden = [-2, -1, 0, 1, 2].map((k) => 46.687370800100936 * PHI ** k);
  const columns = [-3, -1, 0, 2, 4].map((k) => 500 + (k * 80) / 3);
  const directions = Array.from({ length: 8 }, (_, k) => (k * Math.PI) / 4);

  /** Every pair of sizes, in every direction, on a few columns of the grid. */
  const eachPair = (gap: (r: number, s: number) => number, check: (a: AddedCircle, b: AddedCircle) => void) => {
    for (const r of golden) for (const s of golden) for (const cx of columns) for (const turn of directions) {
      const d = gap(r, s);
      if (d > 1) check(circle("a", "add", cx, 500, r), circle("b", "add", cx + d * Math.cos(turn), 500 + d * Math.sin(turn), s));
    }
  };

  it("adds and cuts circles that touch from outside", () => {
    eachPair((r, s) => r + s, (a, b) => {
      const note = JSON.stringify([a, b]);
      expect(shapeCount(combineShapes(EMPTY, [a, b])), note).toEqual([1, 1]);
      expect(Object.keys(combineShapes(EMPTY, [a, { ...b, op: "cut" }]).shapes), note).toEqual(["a"]);
      expect(combineShapes(EMPTY, [a, { ...b, op: "intersect" }]).shapes, note).toEqual({});
    });
  });

  it("adds and cuts circles that touch from inside", () => {
    eachPair((r, s) => r - s, (a, b) => {
      const note = JSON.stringify([a, b]);
      expect(Object.keys(combineShapes(EMPTY, [a, b]).shapes), note).toEqual(["a"]);
      const crescent = combineShapes(EMPTY, [a, { ...b, op: "cut" }]);
      expect(crescent.layers[0].loops.map((l) => l.segments), note).toEqual([[{ shape: "a", dir: 1 }], [{ shape: "b", dir: -1 }]]);
      // Filling it again with the same circle leaves that circle and nothing of the cut.
      expect(shapeCount(combineShapes(EMPTY, [a, { ...b, op: "cut" }, { ...a, id: "c" }])), note).toEqual([1]);
    });
  });

  it("keeps a ball whose rim carries the corner of a stem", () => {
    const m = 80 / 3;
    for (let gx = -4; gx <= 4; gx++) {
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1]]) {
        const [cx, cy, r] = [500 + gx * m, 500 - 4 * m, 2 * m];
        const [px, py] = [cx + dx * r, cy + dy * r];
        const model = combineShapes(EMPTY, [
          rect("base", "add", px + m, py + 4 * m, 4 * m, 2 * m),
          circle("ball", "add", cx, cy, r),
          rect("stem", "add", px + m / 2, py + 1.5 * m, m, 3 * m),
        ]);
        const ink = inkOf(model);
        expect(ink({ x: cx + 1, y: cy - 1 }), JSON.stringify({ gx, dx, dy })).toBe(true);
        expect(ink({ x: px + m / 2, y: py + 2.5 * m })).toBe(true);
        // An arc that starts and ends in one place would be drawn as nothing.
        for (const loop of model.layers[0].loops) {
          if (loop.segments.length > 1) loop.joints.forEach((j, i) => expect(dist(j, loop.joints[(i + 1) % loop.joints.length])).toBeGreaterThan(1e-3));
        }
      }
    }
  });
});

describe("rectangles", () => {
  it("adds sharp, rounded and rotated ones", () => {
    expect(area(combineShapes(EMPTY, [rect("r", "add", 500, 500, 300, 200)]))).toBeCloseTo(60000, -1);
    const rounded = combineShapes(EMPTY, [rect("r", "add", 500, 500, 300, 200, 40)]);
    expect(area(rounded)).toBeCloseTo(60000 - (4 - Math.PI) * 1600, -1);
    expect(rounded.layers[0].loops[0].joints.every((j) => j.kind === "smooth")).toBe(true);
    const diamond = combineShapes(EMPTY, [rect("r", "add", 500, 500, 200, 200, 0, Math.PI / 4)]);
    expect(modelBounds(diamond).width).toBeCloseTo(200 * Math.SQRT2, 6);
  });

  it("a pill is two half circles and two lines", () => {
    const pill = combineShapes(EMPTY, [rect("r", "add", 500, 500, 400, 100, 50)]);
    expect(area(pill)).toBeCloseTo(300 * 100 + Math.PI * 2500, -1);
  });

  it("shares an edge cleanly", () => {
    const model = combineShapes(EMPTY, [rect("a", "add", 400, 500, 200), rect("b", "add", 600, 500, 200)]);
    expect(area(model)).toBeCloseTo(80000, -1);
    expect(shapeCount(model)).toEqual([4]);
    expect(model.layers[0].loops[0].joints).toHaveLength(4);
    expect(Object.keys(model.shapes)).toHaveLength(4);
  });

  it("names a joined edge after the longer part", () => {
    const model = combineShapes(EMPTY, [rect("short", "add", 400, 500, 100), rect("long", "add", 600, 500, 300, 100)]);
    expect(Object.keys(model.shapes).sort()).toEqual(["long:bottom", "long:right", "long:top", "short:left"]);
  });

  it("draws equal arcs as one", () => {
    const pill = combineShapes(EMPTY, [rect("r", "add", 500, 500, 400, 100, 999)]);
    expect(Object.values(pill.shapes).map((s) => s.kind).sort()).toEqual(["circle", "circle", "line", "line"]);
    expect(shapeCount(pill)).toEqual([4]);
    expect(shapeCount(combineShapes(EMPTY, [rect("r", "add", 500, 500, 100, 100, 50)]))).toEqual([1]);
    // A half disc on the end of a bar, both of the same height.
    const byHand = combineShapes(EMPTY, [rect("bar", "add", 500, 500, 300, 100), circle("end", "add", 650, 500, 50)]);
    expect(shapeCount(byHand)).toEqual([4]);
  });
});

describe("on an uploaded logo", () => {
  it("fills the ring's hole and cuts through its rim", () => {
    const ring = ringWithDot();
    const filled = combineShapes(ring, [circle("plug", "add", 500, 500, 200)]);
    expect(filled.layers[0].loops).toHaveLength(1);
    const cut = combineShapes(ring, [circle("bite", "cut", 260, 640, 70)]);
    expect(area(cut)).toBeLessThan(area(ring));
    expect(cut.shapes.bite).toBeDefined();
    expect(Object.keys(cut.shapes)).toHaveLength(4);
  });

  it("lists shapes in the order they came in", () => {
    const model = combineShapes(ringWithDot(), [circle("b", "cut", 260, 640, 70), circle("a", "cut", 740, 640, 70)]);
    expect(Object.keys(model.shapes)).toEqual(["outer", "inner", "dot", "b", "a"]);
  });

  it("guides change nothing", () => {
    const model = roundedSquare();
    expect(combineShapes(model, [circle("g", "guide", 500, 500, 100)])).toBe(model);
  });

  it("keeps the original's smooth joints smooth", () => {
    const cut = combineShapes(roundedSquare(), [circle("bite", "cut", 800, 500, 80)]);
    expect(cut.layers[0].loops[0].joints.filter((j) => j.kind === "smooth")).toHaveLength(8);
    expect(cut.layers[0].loops[0].joints.filter((j) => j.kind === "corner")).toHaveLength(2);
  });

  it("trims and extends the centre line of even-width strokes", () => {
    const cut = combineShapes(lineS(), [circle("gap", "cut", 500, 500, 60)], { strokes: "centre" });
    expect(cut.layers[0].mode).toBe("stroke");
    expect(cut.layers[0].loops).toHaveLength(2);
    expect(cut.layers[0].loops.every((l) => !l.closed)).toBe(true);
    const plus = combineShapes(lineS(), [circle("dot", "add", 500, 500, 60)]);
    expect(plus.layers[0].loops).toHaveLength(2);
  });
});

describe("cutting strokes", () => {
  const drawn = (width: number, loops: LogoModel["layers"][0]["loops"], shapes: LogoModel["shapes"]): LogoModel => ({
    ...EMPTY,
    shapes,
    layers: [{ id: "pen", color: "#123456", mode: "stroke", strokeWidth: width, loops }],
  });
  const bar = () =>
    drawn(20, [{ id: "bar", closed: false, segments: [{ shape: "l", dir: 1 }], joints: [], start: { x: 300, y: 500 }, end: { x: 700, y: 500 } }], {
      l: { id: "l", kind: "line", angle: -Math.PI / 2, offset: -500 },
    });

  it("removes exactly what the shape covers", () => {
    const model = combineShapes(bar(), [rect("gap", "cut", 500, 500, 60, 100)]);
    expect(model.layers[0]).toMatchObject({ id: "pen", color: "#123456", mode: "fill" });
    const ink = inkOf(model);
    expect([469.9, 470.1, 529.9, 530.1].map((x) => ink({ x, y: 500 }))).toEqual([true, false, false, true]);
    // The far ends keep their round caps, the cut ones are square.
    expect(area(model)).toBeCloseTo(340 * 20 + Math.PI * 100, -1);
    expect(shapeCount(model)).toEqual([4, 4]);
  });

  it("cuts along a stroke without reaching its middle", () => {
    const model = combineShapes(bar(), [rect("shave", "cut", 500, 480, 60, 34)]);
    const ink = inkOf(model);
    expect([496.9, 497.1].map((y) => ink({ x: 500, y }))).toEqual([false, true]);
    expect(area(model)).toBeCloseTo(400 * 20 + Math.PI * 100 - 60 * 7, -1);
  });

  it("bounds a curved stroke by circles around the same centre", () => {
    const model = combineShapes(lineS(), [circle("gap", "cut", 500, 500, 60)]);
    const radii = Object.values(model.shapes).flatMap((s) => (s.kind === "circle" ? [s.r] : []));
    expect([...new Set(radii)].sort((a, b) => a - b)).toEqual([20, 60, 130, 170]);
  });

  it("leaves strokes that nothing cuts into as they are", () => {
    for (const strokes of ["outline", "centre"] as const) {
      const far = combineShapes(lineS(), [circle("far", "cut", 100, 100, 50), circle("touching", "cut", 720, 350, 50), circle("all", "intersect", 500, 500, 450)], { strokes });
      expect(far.layers[0]).toEqual(lineS().layers[0]);
      const more = combineShapes(lineS(), [circle("dot", "add", 500, 500, 60)], { strokes });
      expect(more.layers[0]).toMatchObject({ mode: "stroke", strokeWidth: 40 });
    }
  });

  it("adds with the same pen after a cut", () => {
    const model = combineShapes(bar(), [rect("gap", "cut", 500, 500, 60, 100), circle("ring", "add", 500, 500, 100)]);
    const ink = inkOf(model);
    expect([385, 415, 500, 585].map((x) => ink({ x, y: 500 }))).toEqual([true, true, false, true]);
    expect([389.5, 390.5, 409.5, 410.5].map((up) => ink({ x: 500, y: up }))).toEqual([false, true, true, false]);
  });

  it("handles closed loops, sharp corners, crossings and curves tighter than the pen", () => {
    const line = (id: string, a: Pt, b: Pt) => {
      const angle = Math.atan2(b.y - a.y, b.x - a.x) - Math.PI / 2;
      return { id, kind: "line" as const, angle, offset: a.x * Math.cos(angle) + a.y * Math.sin(angle) };
    };
    // A bow tie: four corners and a crossing.
    const p = [{ x: 350, y: 400 }, { x: 650, y: 600 }, { x: 650, y: 400 }, { x: 350, y: 600 }];
    const tie = drawn(
      30,
      [{ id: "tie", closed: true, segments: p.map((_, i) => ({ shape: `t${i}`, dir: 1 })), joints: p.map((_, i) => ({ kind: "corner", ...p[(i + 1) % 4] })) }],
      Object.fromEntries(p.map((a, i) => [`t${i}`, line(`t${i}`, a, p[(i + 1) % 4])])),
    );
    // A hairpin that turns on a radius of 5 under a pen that reaches 12 to each side.
    const hairpin = drawn(
      24,
      [
        {
          id: "pin",
          closed: false,
          segments: [{ shape: "up", dir: 1 }, { shape: "bend", dir: 1 }, { shape: "down", dir: 1 }],
          joints: [{ kind: "smooth", x: 495, y: 400 }, { kind: "smooth", x: 505, y: 400 }],
          start: { x: 495, y: 600 },
          end: { x: 505, y: 520 },
        },
      ],
      {
        up: line("up", { x: 495, y: 600 }, { x: 495, y: 400 }),
        bend: { id: "bend", kind: "circle", cx: 500, cy: 400, r: 5 },
        down: line("down", { x: 505, y: 400 }, { x: 505, y: 520 }),
      },
    );
    const dot = drawn(24, [{ id: "dot", closed: true, segments: [{ shape: "o", dir: -1 }], joints: [] }], { o: { id: "o", kind: "circle", cx: 500, cy: 500, r: 8 } });
    const random = seeded(5);
    for (const model of [tie, hairpin, dot]) {
      const before = inkOf(model);
      for (const tool of [rect("t", "cut", 500, 500, 40, 300), circle("t", "cut", 500, 400, 12), circle("t", "intersect", 505, 505, 30), rect("t", "cut", 350, 400, 30, 30, 0, 0.4)]) {
        const cut = combineShapes(model, [tool]);
        const after = inkOf(cut, 0.25);
        for (let k = 0; k < 400; k++) {
          const at = { x: 330 + random() * 340, y: 380 + random() * 240 };
          if (Math.abs(depth(tool, at)) < 0.1 || model.layers[0].loops.some((l) => Math.abs(distanceTo(sampleLoop(model, l, 0.5), l.closed, at) - model.layers[0].strokeWidth / 2) < 0.1)) continue;
          const kept = tool.op === "cut" ? depth(tool, at) > 0 : depth(tool, at) < 0;
          expect(after(at), JSON.stringify({ loop: model.layers[0].loops[0].id, tool, at })).toBe(before(at) && kept);
        }
      }
    }
  });
});

describe("any arrangement", () => {
  it("survives shapes that share points, edges and circles with each other", () => {
    const random = seeded(11);
    for (let trial = 0; trial < 400; trial++) {
      const ops: AddedShape[] = [];
      for (let i = 0; i < 5; i++) ops.push(touching(random, `s${i}`, i === 0 ? "add" : oneOf(random, ["add", "add", "cut", "intersect"]), ops));
      const model = combineShapes(EMPTY, ops);
      const ink = inkOf(model);
      const probes = ops.flatMap((o) => spots(o).map((q) => ({ x: q.x + random() * 8 - 4, y: q.y + random() * 8 - 4 })));
      for (const p of probes) {
        if (ops.some((o) => Math.abs(depth(o, p)) < 0.2)) continue;
        const expected = ops.reduce((on, o) => (o.op === "add" ? on || depth(o, p) < 0 : on && depth(o, p) < 0 === (o.op === "intersect")), false);
        expect(ink(p), `trial ${trial}: ${JSON.stringify({ p, ops })}`).toBe(expected);
      }
    }
  });

  it("matches point-by-point boolean logic for random shapes, and every loop closes", () => {
    const random = seeded(42);
    const pick = (lo: number, hi: number) => lo + random() * (hi - lo);
    // Round numbers on purpose: shared centres, equal radii and tangencies are what designers make.
    const snap = (v: number) => Math.round(v / 40) * 40;
    for (let trial = 0; trial < 120; trial++) {
      const ops: AddedShape[] = Array.from({ length: 5 }, (_, i) => {
        const op: AddedOp = i === 0 ? "add" : random() < 0.55 ? "add" : random() < 0.8 ? "cut" : "intersect";
        return random() < 0.7
          ? circle(`c${i}`, op, snap(pick(320, 680)), snap(pick(320, 680)), snap(pick(60, 220)))
          : rect(`r${i}`, op, snap(pick(360, 640)), snap(pick(360, 640)), snap(pick(100, 320)), snap(pick(100, 320)), random() < 0.5 ? 0 : 40);
      });
      const model = combineShapes(EMPTY, ops);
      for (const loop of model.layers[0].loops) {
        const pts = sampleLoop(model, loop, 2);
        pts.forEach((p, i) => expect(dist(p, pts[(i + 1) % pts.length])).toBeLessThan(2.1));
      }
      const ink = inkOf(model);
      for (let k = 0; k < 60; k++) {
        const p = { x: pick(150, 850) + 0.137, y: pick(150, 850) + 0.271 };
        let expected = false;
        let nearEdge = false;
        for (const o of ops) {
          const d = depth(o, p);
          if (Math.abs(d) < 1.5) nearEdge = true;
          const inside = d < 0;
          expected = o.op === "add" ? expected || inside : o.op === "cut" ? expected && !inside : expected && inside;
        }
        if (!nearEdge) expect(ink(p), `trial ${trial}: ${JSON.stringify({ p, ops })}`).toBe(expected);
      }
    }
  });
});

describe("groups", () => {
  const inGroup = (group: string, ...shapes: AddedShape[]) => shapes.map((s): AddedShape => ({ ...s, group }));
  const outline = { strokes: "outline" } as const;
  const lens = 2 * 100 ** 2 * Math.acos(0.3) - 30 * Math.sqrt(4 * 100 ** 2 - 60 ** 2);
  const leaf = (group: string, cx: number, cy = 500) =>
    inGroup(group, circle(`${group}1`, "add", cx - 30, cy, 100), circle(`${group}2`, "intersect", cx + 30, cy, 100));

  /**
   * Whether there is ink at a point, by going through the list there. `holds` tells whether a shape, or its pen line, is on the point.
   * `drawn` does so for the edge of what an overlap comes to, on a logo that is drawn with a pen.
   */
  const inkAfter = (
    ops: AddedShape[],
    groups: Record<string, AddedOp>,
    before: boolean,
    holds: (o: AddedShape, asLine: boolean) => boolean,
    drawn?: (run: AddedShape[]) => boolean,
  ) => {
    let logo = before;
    for (let i = 0, end = 0; i < ops.length; i = end) {
      const { group } = ops[i];
      for (end = i + 1; group !== undefined && ops[end]?.group === group; ) end++;
      const run = ops.slice(i, end).filter((o) => o.op !== "guide");
      const whole = group === undefined ? "add" : (groups[group] ?? "add");
      if (run.length === 0 || whole === "guide") continue;
      const step = (on: boolean, o: AddedShape) => {
        const held = holds(o, o.op === "add" && whole === "add");
        return o.op === "add" ? on || held : on && held === (o.op === "intersect");
      };
      const own = drawn && group !== undefined && whole === "add" && run.some((o) => o.op === "intersect") ? drawn(run) : run.reduce(step, false);
      if (group === undefined) logo = run.reduce(step, logo);
      else if (whole === "add") logo = run.filter((o) => o.op === "cut").reduce(step, logo) || own;
      else logo = logo && own === (whole === "intersect");
    }
    return logo;
  };

  it("draws a pair of leaves", () => {
    const pair = [...leaf("a", 350), ...leaf("b", 650)];
    const model = combineShapes(EMPTY, pair);
    expect(shapeCount(model)).toEqual([2, 2]);
    expect(area(model)).toBeCloseTo(2 * lens, -1);
    expect(model.layers).toHaveLength(1);
    expect(Object.keys(model.shapes)).toEqual(["a1", "a2", "b1", "b2"]);
  });

  it("an intersect leaves everything before its group alone, a cut does not", () => {
    const crescent = [circle("c", "add", 500, 250, 100), circle("d", "cut", 540, 250, 80)];
    const both = combineShapes(EMPTY, [...crescent, ...leaf("a", 500, 600)]);
    expect(area(both)).toBeCloseTo(area(combineShapes(EMPTY, crescent)) + lens, -1);
    const through = combineShapes(EMPTY, [rect("r", "add", 500, 500, 600, 40), ...inGroup("a", circle("a1", "add", 500, 500, 100), circle("a2", "cut", 500, 500, 60), circle("a3", "intersect", 500, 500, 80))]);
    const ink = inkOf(through);
    expect([500, 550, 570, 590, 610].map((x) => ink({ x, y: 500 }))).toEqual([false, false, true, true, true]);
    expect([430, 410].map((y) => ink({ x: 500, y }))).toEqual([true, false]);
  });

  it("joins the outline of a group to the logo", () => {
    const halves = combineShapes(EMPTY, [rect("r", "add", 400, 500, 200), ...inGroup("a", circle("a1", "add", 500, 500, 100), rect("a2", "intersect", 600, 500, 200, 300))]);
    expect(Object.keys(halves.shapes).sort()).toEqual(["a1", "r:bottom", "r:left", "r:top"]);
    expect(shapeCount(halves)).toEqual([4]);
  });

  it("cuts, intersects or stands aside as a whole", () => {
    const base = rect("r", "add", 500, 500, 400);
    const model = (op: AddedOp) => combineShapes(EMPTY, [base, ...leaf("a", 500)], { ...outline, groups: { a: op } });
    expect(area(model("cut"))).toBeCloseTo(160000 - lens, -1);
    expect(shapeCount(model("cut"))).toEqual([4, 2]);
    expect(area(model("intersect"))).toBeCloseTo(lens, -1);
    expect(Object.keys(model("intersect").shapes)).toEqual(["a1", "a2"]);
    expect(model("guide")).toEqual(combineShapes(EMPTY, [base]));
    expect(area(model("add"))).toBeCloseTo(160000, -1);
  });

  it("a group of nothing but guides does nothing, whatever it is set to", () => {
    const logo = roundedSquare();
    const guides = inGroup("a", circle("g", "guide", 500, 500, 50), circle("h", "guide", 300, 300, 50));
    for (const op of ["guide", "add", "cut", "intersect"] as const) expect(combineShapes(logo, guides, { ...outline, groups: { a: op } })).toBe(logo);
    expect(combineShapes(logo, leaf("a", 500), { ...outline, groups: { a: "guide" } })).toBe(logo);
  });

  it("a cut or an intersect at the start of a group has nothing to work on", () => {
    const base = circle("c", "add", 500, 500, 100);
    const [first, second] = [circle("x", "intersect", 700, 500, 150), rect("y", "cut", 700, 500, 20)];
    expect(area(combineShapes(EMPTY, [base, ...inGroup("a", first, second)]))).toBeCloseTo(Math.PI * 100 ** 2, -1);
    expect(combineShapes(EMPTY, inGroup("a", first, second)).layers).toEqual([]);
    expect(combineShapes(EMPTY, leaf("a", 500), { ...outline, groups: { a: "cut" } }).layers).toEqual([]);
  });

  it("takes every unbroken run as a group of its own", () => {
    const [a1, a2] = leaf("a", 350);
    const [b1, b2] = leaf("a", 650);
    const model = combineShapes(EMPTY, [a1, a2, circle("g", "guide", 0, 0, 10), { ...b1, id: "b1" }, { ...b2, id: "b2" }]);
    expect(shapeCount(model)).toEqual([2, 2]);
  });

  it("without an intersect gives exactly what the list gives without the group", () => {
    const random = seeded(17);
    for (let trial = 0; trial < 60; trial++) {
      const ops: AddedShape[] = [];
      for (let i = 0; i < 6; i++) ops.push(touching(random, `s${i}`, i === 0 ? "add" : oneOf(random, ["add", "cut", "guide"]), ops));
      const grouped = ops.map((o, i) => (i < 2 ? o : { ...o, group: i < 4 ? "a" : "b" }));
      expect(combineShapes(EMPTY, grouped)).toEqual(combineShapes(EMPTY, ops));
      expect(combineShapes(lineS(), grouped)).toEqual(combineShapes(lineS(), ops));
    }
  });

  it("adds to the topmost layer and cuts through all of them", () => {
    const under = roundedSquare(300, 110);
    const two: LogoModel = { ...under, layers: [under.layers[0], { id: "top", color: "#ff0000", mode: "fill", strokeWidth: 0, loops: [] }] };
    const model = combineShapes(two, inGroup("a", circle("x", "add", 500, 500, 100), circle("y", "cut", 500, 500, 40), circle("z", "intersect", 520, 500, 100)));
    expect(model.layers.map(({ id, color }) => ({ id, color }))).toEqual([{ id: "layer-0", color: "#0090ff" }, { id: "top", color: "#ff0000" }]);
    expect(model.layers.map((l) => l.loops.flatMap((loop) => loop.segments.map((s) => s.shape)).filter((id) => "xyz".includes(id)).sort())).toEqual([["y"], ["x", "y", "z"]]);
  });

  it("matches point-by-point logic for any groups of shapes that touch", () => {
    const random = seeded(23);
    for (let trial = 0; trial < 1500; trial++) {
      const ops: AddedShape[] = [];
      let group: string | undefined;
      for (let i = 0; i < 7; i++) {
        if (random() < 0.4) group = oneOf(random, [undefined, "a", "b", "c", "d"]);
        ops.push({ ...touching(random, `s${i}`, i === 0 ? "add" : oneOf(random, ["add", "add", "add", "cut", "intersect", "intersect", "guide"]), ops), group });
      }
      const groups: Record<string, AddedOp> = { b: "cut", c: "intersect", d: oneOf(random, ["add", "guide"]) };
      const ink = inkOf(combineShapes(EMPTY, ops, { ...outline, groups }));
      for (const o of ops) {
        for (const q of spots(o)) {
          const p = { x: q.x + random() * 8 - 4, y: q.y + random() * 8 - 4 };
          if (ops.some((s) => Math.abs(depth(s, p)) < 0.2)) continue;
          expect(ink(p), `trial ${trial}: ${JSON.stringify({ p, groups, ops })}`).toBe(inkAfter(ops, groups, false, (s) => depth(s, p) < 0));
        }
      }
    }
  });

  describe("on a line logo", () => {
    const [outer, inner] = leaf("a", 500);
    const both = ["outline", "centre"] as const;
    const [logo] = lineS().layers[0].loops;
    const stretches = (model: LogoModel) => model.layers[0].loops.map(({ closed, segments }) => ({ closed, shapes: [...new Set(segments.map((s) => s.shape))].sort() }));

    it.each(both)("draws the whole edge of a leaf with the pen and leaves the lines before it alone (%s)", (strokes) => {
      const model = combineShapes(lineS(), [outer, inner], { strokes });
      expect(model.layers).toMatchObject([{ id: "layer-0", color: "#111111", mode: "stroke", strokeWidth: 40 }]);
      expect(model.layers[0].loops[0]).toEqual(logo);
      expect(stretches(model).slice(1)).toEqual([{ closed: true, shapes: ["a1", "a2"] }]);
      expect(model.layers[0].loops[1].joints.map(({ kind, x, y }) => [kind, x, Math.round(y)]).sort()).toEqual([["corner", 500, 405], ["corner", 500, 595]]);
      expect(Object.keys(model.shapes)).toEqual(["upper", "lower", "a1", "a2"]);
    });

    it("stays a pen line when the intersect takes nothing away", () => {
      const model = combineShapes(lineS(), inGroup("a", circle("dot", "add", 500, 500, 60), circle("all", "intersect", 500, 500, 90)));
      expect(model).toEqual(combineShapes(lineS(), [circle("dot", "add", 500, 500, 60)]));
    });

    it("draws with the pen as well when the drawing has dots above its lines", () => {
      const dot = combineShapes(EMPTY, [circle("dot", "add", 200, 200, 20)]);
      const dotted = (line: LogoModel): LogoModel => ({ ...line, shapes: { ...line.shapes, ...dot.shapes }, layers: [...line.layers, { ...dot.layers[0], id: "layer-1" }] });
      const lists = [[circle("c", "add", 500, 500, 90)], [circle("c", "add", 500, 500, 90), circle("h", "cut", 590, 500, 30)], [outer, inner], [circle("c", "add", 500, 500, 90), outer, inner]];
      for (const strokes of both) {
        for (const list of lists) {
          const { layers } = combineShapes(dotted(lineS()), list, { strokes });
          expect(layers).toEqual([...combineShapes(lineS(), list, { strokes }).layers, { ...dot.layers[0], id: "layer-1" }]);
        }
      }
    });

    it("draws a rectangle in common from its own sides", () => {
      const model = combineShapes(lineS(), inGroup("a", rect("r", "add", 500, 500, 200, 100), rect("s", "intersect", 560, 500, 200, 300)));
      expect(stretches(model).slice(1)).toEqual([{ closed: true, shapes: ["r:bottom", "r:right", "r:top", "s:left"] }]);
    });

    it("draws nothing for a group whose shapes have nothing in common", () => {
      for (const strokes of both) {
        expect(combineShapes(lineS(), inGroup("a", circle("x", "add", 300, 500, 50), circle("y", "intersect", 700, 500, 50)), { strokes })).toEqual(lineS());
        expect(combineShapes(lineS(), inGroup("a", inner), { strokes })).toEqual(lineS());
      }
    });

    it("the cuts of a group shape its area and go through the logo before it", () => {
      const hole = circle("h", "cut", 500, 500, 30);
      const group = inGroup("a", outer, hole, inner);
      const trimmed = combineShapes(lineS(), group, { strokes: "centre" });
      const alone = combineShapes(lineS(), [hole], { strokes: "centre" });
      expect(trimmed.layers[0]).toMatchObject({ mode: "stroke", strokeWidth: 40 });
      expect(trimmed.layers[0].loops.slice(0, 2)).toEqual(alone.layers[0].loops);
      expect(stretches(trimmed).slice(2)).toEqual([{ closed: true, shapes: ["a1", "a2"] }, { closed: true, shapes: ["h"] }]);
      // The hole is taken out of the logo first, then its own edge is drawn over it with the pen.
      const ink = inkOf(combineShapes(lineS(), group));
      expect([0, 5, 15, 45, 55].map((x) => ink({ x: 500 + x, y: 500 }))).toEqual([false, false, true, true, true]);
    });

    it("counts what comes after the last intersect to the area as well", () => {
      const more = inGroup("a", circle("m", "add", 580, 500, 60));
      const model = combineShapes(lineS(), [outer, inner, ...more], { strokes: "centre" });
      expect(stretches(model).slice(1)).toEqual([{ closed: true, shapes: ["a1", "a2", "m"] }]);
      const cut = combineShapes(lineS(), [outer, inner, ...inGroup("a", circle("n", "cut", 580, 500, 60))], { strokes: "centre" });
      expect(stretches(cut).at(-1)).toEqual({ closed: true, shapes: ["a1", "a2", "n"] });
    });

    it("goes on with the pen where the lines have become an area", () => {
      const model = combineShapes(lineS(), [circle("c", "cut", 600, 300, 60), outer, inner]);
      expect(model.layers[0]).toMatchObject({ mode: "fill", strokeWidth: 0 });
      const ink = inkOf(model);
      const across = [75, 85, 115, 125].map((r) => ({ x: 470 + r * Math.cos(Math.PI / 6), y: 500 + r / 2 }));
      expect(across.map(ink)).toEqual([false, true, true, false]);
    });

    it("can be cut and drawn again like any other line, with no two loops of the same name", () => {
      const two = inGroup("a", rect("r", "add", 500, 500, 400, 40), circle("k", "cut", 500, 500, 80), rect("s", "intersect", 500, 500, 300, 100));
      const model = combineShapes(lineS(), [...two, circle("last", "cut", 500, 520, 170), circle("p", "add", 500, 800, 20)], { strokes: "centre" });
      const ids = model.layers[0].loops.map((l) => l.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length).toBeGreaterThan(2);
    });

    it("a group that cuts removes its area, not a pen line", () => {
      const model = combineShapes(lineS(), leaf("a", 500, 500), { ...outline, groups: { a: "cut" } });
      const ink = inkOf(model);
      const before = inkOf(lineS());
      expect(before({ x: 500, y: 500 })).toBe(true);
      expect(ink({ x: 500, y: 500 })).toBe(false);
      expect([{ x: 640, y: 350 }, { x: 360, y: 650 }].map(ink)).toEqual([true, true]);
    });

    /** Points along the edge of the area that a group comes to: those of its outlines with ink on one side only. */
    const edgeOf = (run: AddedShape[]): Pt[] => {
      const inside = (p: Pt) => run.reduce((on, o) => (o.op === "add" ? on || depth(o, p) < 0 : on && depth(o, p) < 0 === (o.op === "intersect")), false);
      return run.flatMap((o) => {
        const { shapes, loop } = addedLoop(o);
        const points = sampleLoop({ ...EMPTY, shapes: Object.fromEntries(shapes.map((s) => [s.id, s])) }, loop, 0.5);
        return points.filter((p, i) => {
          const q = points[(i + 1) % points.length];
          const [x, y, length] = [(p.x + q.x) / 2, (p.y + q.y) / 2, dist(p, q)];
          const [nx, ny] = [((q.y - p.y) / length) * 0.01, ((p.x - q.x) / length) * 0.01];
          return inside({ x: x + nx, y: y + ny }) !== inside({ x: x - nx, y: y - ny });
        });
      });
    };

    it("matches point-by-point logic for any groups", () => {
      const random = seeded(29);
      const rim = sampleLoop(lineS(), lineS().layers[0].loops[0], 0.5);
      for (let trial = 0; trial < 150; trial++) {
        const ops: AddedShape[] = [];
        for (let i = 0; i < 5; i++) {
          const group = i < 1 ? undefined : i < 4 ? "a" : "b";
          ops.push({ ...touching(random, `s${i}`, oneOf(random, ["add", "add", "cut", "intersect"]), ops), group });
        }
        const groups: Record<string, AddedOp> = { a: oneOf(random, ["add", "add", "cut", "intersect"]) };
        const ink = inkOf(combineShapes(lineS(), ops, { ...outline, groups }));
        const overlaps = ["a", "b"].map((group) => ops.filter((o) => o.group === group)).map((run) => ({ run, rim: edgeOf(run) }));
        for (let k = 0; k < 40; k++) {
          const q = oneOf(random, [...ops.flatMap(spots), ...rim]);
          const p = { x: q.x + random() * 60 - 30, y: q.y + random() * 60 - 30 };
          const base = distanceTo(rim, false, p);
          const edges = overlaps.map(({ rim: points }) => points.reduce((least, r) => Math.min(least, dist(r, p)), Infinity));
          if (edges.some((off) => Math.abs(off - 20) < 0.3)) continue;
          if (Math.abs(base - 20) < 0.2 || ops.some((o) => Math.abs(depth(o, p)) < 0.2 || Math.abs(Math.abs(depth(o, p)) - 20) < 0.2)) continue;
          // Outside a corner `depth` rounds like the pen does; inside it is the distance to the nearest side.
          const holds = (o: AddedShape, asLine: boolean) => (asLine ? Math.abs(depth(o, p)) < 20 : depth(o, p) < 0);
          const expected = inkAfter(ops, groups, base < 20, holds, ([first]) => edges[overlaps.findIndex(({ run }) => run.includes(first))] < 20);
          expect(ink(p), `trial ${trial}: ${JSON.stringify({ p, groups, ops })}`).toBe(expected);
        }
      }
    });
  });
});
