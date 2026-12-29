import { describe, expect, it } from "vitest";

import { confirmed, drawnCircle, drawnRect, moveCircle, moveRect, resizeRect, startAt, turnRect, type Keys } from "./aim";
import { toLocal } from "./added";
import type { AddedRect } from "./combine";
import { dist } from "./geometry";
import { hitRect, type Grip } from "./hit-test";
import type { SnapContext } from "./snap";
import { PHI, type CircleShape } from "./types";

const keys: Keys = { free: false, straight: false };
const free: Keys = { free: true, straight: false };
const straight: Keys = { free: false, straight: true };
const a: CircleShape = { id: "a", kind: "circle", cx: 400, cy: 500, r: 100 };
const ctx = (over: Partial<SnapContext> = {}): SnapContext => ({ shapes: [a], tolerance: 8, ...over });
const rect: AddedRect = { id: "added-1", op: "add", kind: "rect", cx: 700, cy: 300, width: 120, height: 80, radius: 0, angle: 0 };
const o = { x: 0, y: 0 };

/** Where a point of the rectangle is, as shares of half its size. */
const spot = (r: AddedRect, x: number, y: number) => {
  const [c, s] = [Math.cos(r.angle), Math.sin(r.angle)];
  const [u, v] = [(x * r.width) / 2, (y * r.height) / 2];
  return { x: r.cx + u * c - v * s, y: r.cy + u * s + v * c };
};

describe("moving", () => {
  it("lets an added circle touch another one, but not one the solver holds", () => {
    const c: CircleShape = { id: "c", kind: "circle", cx: 700, cy: 380, r: 50 };
    const to = { x: -178, y: 32 };
    const own = moveCircle(c, true, o, to, ctx(), keys);
    expect(dist({ x: own.patch.cx, y: own.patch.cy }, { x: 400, y: 500 })).toBeCloseTo(150, 9);
    expect(own.hints[0].kind).toBe("tangent");
    expect(moveCircle(c, false, o, to, ctx(), keys)).toEqual({ patch: { cx: 522, cy: 412 }, hints: [] });
    expect(moveCircle(c, true, o, to, ctx(), free)).toEqual({ patch: { cx: 522, cy: 412 }, hints: [] });
  });

  it("keeps to one direction with shift, and still lines up along it", () => {
    const { patch, hints } = moveCircle({ ...a, id: "c", cx: 700, cy: 333 }, true, o, { x: -297, y: 40 }, ctx(), straight);
    expect(patch).toEqual({ cx: 400, cy: 333 });
    expect(hints.map((h) => h.kind)).toEqual(["aligned"]);
  });

  it("lines a box up by its sides", () => {
    // Its left side comes to 497, next to the circle's right edge at 500.
    const { patch, hints } = moveRect(rect, o, { x: -143, y: 40 }, ctx(), keys);
    expect(patch).toEqual({ cx: 560, cy: 340 });
    expect(hints).toMatchObject([{ kind: "tangent", shapeId: "a", from: { x: 500 }, to: { x: 500, y: 500 } }]);
  });

  it("swaps the sides of a box on its end", () => {
    const { patch } = moveRect({ ...rect, angle: Math.PI / 2 }, o, { x: -163, y: 57 }, ctx(), keys);
    expect(patch.cx).toBeCloseTo(540, 9);
  });

  it("gives a box the same centre as a circle", () => {
    const { patch, hints } = moveRect(rect, o, { x: -297, y: 204 }, ctx(), keys);
    expect(patch).toEqual({ cx: 400, cy: 500 });
    expect(hints.map((h) => h.kind)).toEqual(["concentric"]);
  });
});

describe("resizing a rectangle", () => {
  const grips = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((y) => ({ x, y }) as Grip)).filter((g) => g.x || g.y);

  it.each(grips)("keeps the opposite side still when pulled at %o, whatever the angle", (grip) => {
    for (const angle of [0, 0.5, -2, Math.PI / 2]) {
      const before = { ...rect, angle };
      const from = spot(before, grip.x, grip.y);
      const { patch } = resizeRect(before, grip, from, { x: from.x + 23, y: from.y - 17 }, ctx(), free);
      const after = { ...before, ...patch };
      const [p, q] = [spot(before, -grip.x, -grip.y), spot(after, -grip.x, -grip.y)];
      expect(dist(p, q)).toBeLessThan(1e-9);
      if (!grip.x) expect(after.width).toBe(before.width);
      if (!grip.y) expect(after.height).toBe(before.height);
    }
  });

  it("does not turn inside out", () => {
    const from = spot(rect, 1, 1);
    const { patch } = resizeRect(rect, { x: 1, y: 1 }, from, { x: 100, y: 0 }, ctx(), free);
    expect([patch.width, patch.height]).toEqual([2, 2]);
    expect([patch.cx - 1, patch.cy - 1]).toEqual([640, 260]);
  });

  it("stops at the golden rectangle, also when turned", () => {
    for (const angle of [0, 0.7]) {
      const r = { ...rect, angle };
      const from = spot(r, 1, 0);
      const c = { x: Math.cos(angle), y: Math.sin(angle) };
      const { patch, hints } = resizeRect(r, { x: 1, y: 0 }, from, { x: from.x + 6 * c.x, y: from.y + 6 * c.y }, ctx(), keys);
      expect(patch.width / 80).toBeCloseTo(PHI, 9);
      expect(hints).toEqual([{ kind: "ratio", ratio: PHI }]);
    }
  });

  it("keeps its proportion with shift", () => {
    const from = spot(rect, 1, 1);
    const { patch } = resizeRect(rect, { x: 1, y: 1 }, from, { x: from.x + 60, y: from.y + 3 }, ctx(), straight);
    expect(patch.width / patch.height).toBeCloseTo(1.5, 9);
    expect(patch.width).toBeCloseTo(180, 9);
  });

  it("turns in steps of 15 degrees when close to one", () => {
    const at = (deg: number) => ({ x: 700 + 100 * Math.sin((deg * Math.PI) / 180), y: 300 - 100 * Math.cos((deg * Math.PI) / 180) });
    const degrees = (deg: number, k: Keys) => (turnRect(rect, at(deg), k).patch.angle * 180) / Math.PI;
    expect(degrees(46.5, keys)).toBeCloseTo(45, 9);
    expect(degrees(38, keys)).toBeCloseTo(38, 9);
    expect(degrees(46.5, free)).toBeCloseTo(46.5, 9);
    expect(degrees(38, straight)).toBeCloseTo(45, 9);
  });
});

describe("drawing", () => {
  it("starts a circle on a centre and a box on an edge", () => {
    expect(startAt("circle", { x: 403, y: 498 }, ctx(), keys).at).toEqual({ x: 400, y: 500 });
    expect(startAt("rect", { x: 503, y: 398 }, ctx(), keys).at).toEqual({ x: 500, y: 400 });
    expect(startAt("rect", { x: 503, y: 398 }, ctx(), free).at).toEqual({ x: 503, y: 398 });
  });

  it("grows a circle from its centre until it touches", () => {
    const { shape, hints } = drawnCircle({ x: 700, y: 500 }, { x: 503, y: 500 }, ctx(), keys);
    expect(shape).toMatchObject({ cx: 700, cy: 500, r: 200 });
    expect(hints.map((h) => h.kind)).toContain("tangent");
  });

  it("draws in every direction, squares with shift, golden rectangles by itself", () => {
    const from = { x: 700, y: 300 };
    expect(drawnRect(from, { x: 640, y: 250 }, ctx(), free).shape).toMatchObject({ cx: 670, cy: 275, width: 60, height: 50 });
    expect(drawnRect(from, { x: 640, y: 290 }, ctx(), straight).shape).toMatchObject({ cx: 670, cy: 270, width: 60, height: 60 });
    const { shape, hints } = drawnRect(from, { x: 800, y: 360 }, ctx(), keys);
    expect(shape).toMatchObject({ width: 100, height: expect.closeTo(100 / PHI, 9) });
    expect(hints).toEqual([{ kind: "ratio", ratio: PHI }]);
  });

  it("prefers a ratio over the nearest grid line, and an edge over both", () => {
    const g = ctx({ shapes: [], module: 20 });
    const { shape } = drawnRect({ x: 500, y: 500 }, { x: 601, y: 562.5 }, g, keys);
    expect(shape).toMatchObject({ width: 100, height: expect.closeTo(100 / PHI, 9) });
    const edge = drawnRect({ x: 500, y: 300 }, { x: 601, y: 397 }, ctx({ module: 20 }), keys);
    expect(edge.shape).toMatchObject({ width: 100, height: 100 });
  });
});

describe("hints on the logo's own circles", () => {
  const model = { shapes: { a }, layers: [], mirrorX: null, pairs: [] };
  const hints = [{ kind: "concentric" as const, shapeId: "a" }];
  const got: CircleShape = { id: "m", kind: "circle", cx: 400, cy: 500, r: 30 };

  it("are dropped when the solver stopped short or moved the target", () => {
    expect(confirmed(hints, { cx: 400, cy: 500 }, got, [a], model)).toEqual(hints);
    expect(confirmed(hints, { cx: 400, cy: 500 }, { ...got, cy: 502 }, [a], model)).toEqual([]);
    expect(confirmed(hints, { cx: 400, cy: 500 }, got, [a], { ...model, shapes: { a: { ...a, cx: 401 } } })).toEqual([]);
  });
});

describe("picking up a rectangle", () => {
  it("tells sides, corners and the inside apart", () => {
    const grip = (x: number, y: number) => hitRect(rect, { x, y }, 7)?.grip;
    expect(grip(760, 300)).toEqual({ x: 1, y: 0 });
    expect(grip(701, 257)).toEqual({ x: 0, y: -1 });
    expect(grip(642, 343)).toEqual({ x: -1, y: 1 });
    expect(grip(700, 300)).toBeUndefined();
    expect(grip(780, 300)).toBeUndefined();
  });

  it("works in a turned frame", () => {
    const turned = { ...rect, angle: 0.8 };
    const p = spot(turned, 0, 1);
    expect(toLocal(turned, p).y).toBeCloseTo(40, 9);
    expect(hitRect(turned, p, 7)?.grip).toEqual({ x: 0, y: 1 });
  });
});
