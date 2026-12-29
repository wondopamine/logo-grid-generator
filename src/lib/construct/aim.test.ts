import { describe, expect, it, vi } from "vitest";

import { confirmed, drawnCircle, drawnRect, moveCircle, moveRect, resizeCircle, resizeRect, snapContext, startAt, turnRect, type Keys } from "./aim";
import { toLocal } from "./added";
import type { AddedRect } from "./combine";
import { dist } from "./geometry";
import { hitRect, type Grip } from "./hit-test";
import { sceneOf } from "./scene";
import type { SnapContext, SnapHint } from "./snap";
import { useStudio } from "./store";
import { PHI, type CircleShape, type LogoModel } from "./types";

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
    // It passes well above the circle, so the two are level but do not touch.
    expect(hints).toMatchObject([{ kind: "aligned", shapeId: "a", from: { x: 500 }, to: { x: 500, y: 500 } }]);
    const beside = moveRect(rect, o, { x: -143, y: 175 }, ctx(), keys);
    expect(beside.hints).toMatchObject([{ kind: "tangent", shapeId: "a" }]);
  });

  it("can always go back to where it began", () => {
    // Four units from its start and six from the line through a's centre: too early to jump there.
    const c: CircleShape = { id: "c", kind: "circle", cx: 410, cy: 800, r: 30 };
    expect(moveCircle(c, false, o, { x: -4, y: 0 }, ctx(), keys)).toEqual({ patch: { cx: 406, cy: 800 }, hints: [] });
    expect(moveCircle(c, false, o, { x: 0, y: 0 }, ctx(), keys).patch).toEqual({ cx: 410, cy: 800 });
    expect(moveCircle(c, false, o, { x: -6, y: 0 }, ctx(), keys).patch).toEqual({ cx: 400, cy: 800 });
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

describe("resizing a circle", () => {
  const golden = (r: number) => 100 * PHI ** Math.round(Math.log(r / 100) / Math.log(PHI));
  const c: CircleShape = { id: "c", kind: "circle", cx: 900, cy: 900, r: 100 };
  const pull = (by: number, over: Partial<SnapContext>) => resizeCircle(c, { x: 1000, y: 900 }, { x: 1000 + by, y: 900 }, ctx({ shapes: [], snapRadius: golden, ...over }), keys).patch.r;

  it("goes from step to step when the scale is strict", () => {
    expect([20, 25, 32].map((by) => pull(by, { scaleTolerance: Infinity }).toFixed(1))).toEqual(["100.0", "100.0", "161.8"]);
  });

  it("lets go of the step it started on sooner than another one catches it", () => {
    expect(pull(3, { scaleTolerance: 14 })).toBeCloseTo(100, 9);
    expect(pull(6, { scaleTolerance: 14 })).toBeCloseTo(106, 9);
    expect(pull(50, { scaleTolerance: 14 })).toBeCloseTo(161.803, 3);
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
  const after = (over: Partial<CircleShape> = {}): LogoModel => ({ shapes: { a: { ...a, ...over } }, layers: [], mirrorX: null, pairs: [] });
  const kinds = (hint: SnapHint, circle: Partial<CircleShape>, model = after()) =>
    confirmed([hint], { id: "m", kind: "circle", cx: 400, cy: 500, r: 30, ...circle }, model, ctx()).map((h) => h.kind);

  it("are dropped when the solver stopped short or moved the target", () => {
    const hint: SnapHint = { kind: "concentric", shapeId: "a" };
    expect(kinds(hint, {})).toEqual(["concentric"]);
    expect(kinds(hint, { cy: 502 })).toEqual([]);
    expect(kinds(hint, {}, after({ cx: 401 }))).toEqual([]);
  });

  it("are dropped when the centre slid while the radius was reached", () => {
    const hint: SnapHint = { kind: "tangent", shapeId: "a" };
    expect(kinds(hint, { cx: 530, r: 30 })).toEqual(["tangent"]);
    expect(kinds(hint, { cx: 540, r: 30 })).toEqual([]);
    expect(kinds({ kind: "through-center", shapeId: "a" }, { cx: 430, r: 30 })).toEqual(["through-center"]);
    expect(kinds({ kind: "through-center", shapeId: "a" }, { cx: 465, r: 30 })).toEqual([]);
  });

  it("start at the circle as it is now, not as it was when the drag began", () => {
    const [hint] = confirmed([{ kind: "equal", shapeId: "a", from: o, to: o }], { ...a, id: "m", cx: 700 }, after(), ctx());
    expect(hint).toMatchObject({ from: { x: 700, y: 500 }, to: { x: 400, y: 500 } });
  });
});

describe("what a drawing offers to snap to", () => {
  const reach = { snap: 11, scale: 19 };
  const draw = (radius: number, from = { x: 500, y: 500 }) => {
    const { drawing } = useStudio.getState();
    return drawnCircle(from, { x: from.x + radius, y: from.y }, snapContext(drawing!, sceneOf(drawing!), null, reach), keys).shape as CircleShape;
  };
  const radii = Array.from({ length: 170 }, (_, i) => 20 + 2 * i);
  const systemIs = (system: "none" | "golden" | "grid") => {
    useStudio.getState().openBlank();
    useStudio.getState().setProportions({ system });
    return vi.waitFor(() => expect(useStudio.getState().busy).toBeNull());
  };

  it("gives every circle a golden size in the golden system", async () => {
    await systemIs("golden");
    const { unit } = useStudio.getState().drawing!.run.report;
    for (const r of radii) {
      const power = Math.log(draw(r).r / unit) / Math.log(PHI);
      expect(Math.abs(power - Math.round(power))).toBeLessThan(1e-9);
    }
  });

  it("gives every circle a place and size on the grid in the grid system", async () => {
    await systemIs("grid");
    const cell = 640 / 24;
    for (const r of radii) {
      const halves = (2 * draw(r).r) / cell;
      expect(Math.abs(halves - Math.round(halves))).toBeLessThan(1e-9);
      const { drawing } = useStudio.getState();
      const { at } = startAt("circle", { x: 300 + r, y: 700 - r * 0.7 }, snapContext(drawing!, sceneOf(drawing!), null, reach), keys);
      for (const v of [at.x, at.y]) expect(Math.abs((v - 500) / cell - Math.round((v - 500) / cell))).toBeLessThan(1e-9);
    }
  });

  it("follows the pointer without a system, apart from close to a grid line", async () => {
    await systemIs("none");
    const free = radii.filter((r) => draw(r).r === r).length;
    expect(free / radii.length).toBeGreaterThan(0.4);
  });

  it("says touching only when the outlines meet", async () => {
    await systemIs("none");
    const store = useStudio.getState();
    store.setGuides({ modules: false });
    store.addShape({ kind: "rect", cx: 300, cy: 570, width: 120, height: 140, radius: 0, angle: 0 });
    const { drawing } = useStudio.getState();
    const context = snapContext(drawing!, sceneOf(drawing!), null, reach);
    const c: CircleShape = { id: "c", kind: "circle", cx: 700, cy: 300, r: 46.7 };
    const said = (x: number, y: number) => moveCircle(c, true, { x: 700, y: 300 }, { x, y }, context, keys).hints.map((h) => h.kind);
    // Level with the top of the rectangle, first far to the right of it, then above it.
    expect(said(733, 451)).toEqual(["aligned"]);
    expect(said(330, 451)).toContain("tangent");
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

  it("leaves the middle of a thin bar and of a small shape for moving", () => {
    const bar = { ...rect, height: 18 };
    expect(hitRect(bar, { x: 670, y: 303 }, 10)).toBeNull();
    expect(hitRect(bar, { x: 670, y: 308 }, 10)?.grip).toEqual({ x: 0, y: 1 });
    expect(hitRect(bar, { x: 670, y: 317 }, 10)?.grip).toEqual({ x: 0, y: 1 });
    const small = { ...rect, width: 20, height: 20 };
    expect(hitRect(small, { x: 704, y: 303 }, 20)).toBeNull();
  });

  it("works in a turned frame", () => {
    const turned = { ...rect, angle: 0.8 };
    const p = spot(turned, 0, 1);
    expect(toLocal(turned, p).y).toBeCloseTo(40, 9);
    expect(hitRect(turned, p, 7)?.grip).toEqual({ x: 0, y: 1 });
  });
});
