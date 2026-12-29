import { describe, expect, it } from "vitest";

import { combineShapes, type AddedCircle, type AddedOp, type AddedRect, type AddedShape } from "./combine";
import { lineS, ringWithDot, roundedSquare } from "./fixtures";
import { dist } from "./geometry";
import { layerPath, modelBounds, sampleLoop } from "./path";
import { seeded } from "./test-raster";
import type { LogoModel, Pt } from "./types";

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

const insidePolygons = (model: LogoModel, p: Pt) => {
  let inside = false;
  for (const loop of model.layers[0]?.loops ?? []) {
    const pts = sampleLoop(model, loop, 1);
    pts.forEach((a, i) => {
      const b = pts[(i + 1) % pts.length];
      if (a.y > p.y !== b.y > p.y && p.x < a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x)) inside = !inside;
    });
  }
  return inside;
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
    expect(model.layers[0].loops).toHaveLength(1);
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

  it("guides change nothing", () => {
    const model = roundedSquare();
    expect(combineShapes(model, [circle("g", "guide", 500, 500, 100)])).toBe(model);
  });

  it("keeps the original's smooth joints smooth", () => {
    const cut = combineShapes(roundedSquare(), [circle("bite", "cut", 800, 500, 80)]);
    expect(cut.layers[0].loops[0].joints.filter((j) => j.kind === "smooth")).toHaveLength(8);
    expect(cut.layers[0].loops[0].joints.filter((j) => j.kind === "corner")).toHaveLength(2);
  });

  it("trims and extends even-width strokes", () => {
    const cut = combineShapes(lineS(), [circle("gap", "cut", 500, 500, 60)]);
    expect(cut.layers[0].loops).toHaveLength(2);
    expect(cut.layers[0].loops.every((l) => !l.closed)).toBe(true);
    const plus = combineShapes(lineS(), [circle("dot", "add", 500, 500, 60)]);
    expect(plus.layers[0].loops).toHaveLength(2);
  });
});

describe("any arrangement", () => {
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
      for (let k = 0; k < 60; k++) {
        const p = { x: pick(150, 850) + 0.137, y: pick(150, 850) + 0.271 };
        let expected = false;
        let nearEdge = false;
        for (const o of ops) {
          let d: number;
          if (o.kind === "circle") d = Math.hypot(p.x - o.cx, p.y - o.cy) - o.r;
          else {
            const radius = Math.min(o.radius, o.width / 2, o.height / 2);
            const qx = Math.abs(p.x - o.cx) - o.width / 2 + radius;
            const qy = Math.abs(p.y - o.cy) - o.height / 2 + radius;
            d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
          }
          if (Math.abs(d) < 1.5) nearEdge = true;
          const inside = d < 0;
          expected = o.op === "add" ? expected || inside : o.op === "cut" ? expected && !inside : expected && inside;
        }
        if (!nearEdge) expect(insidePolygons(model, p), `trial ${trial}: ${JSON.stringify({ p, ops })}`).toBe(expected);
      }
    }
  });
});
