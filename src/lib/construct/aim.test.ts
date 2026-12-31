import { describe, expect, it, vi } from "vitest";

import { confirmed, drawnCircle, drawnRect, moveCircle, moveRect, moveTogether, resizeCircle, resizeRect, snapContext, startAt, turnRect, type Keys } from "./aim";
import { toLocal } from "./added";
import { addedLoop, type AddedRect, type AddedShape } from "./combine";
import { ringWithDot, roundedSquare } from "./fixtures";
import { dist } from "./geometry";
import { hitRect, type Grip } from "./hit-test";
import { sampleLoop } from "./path";
import { relabel } from "./pipeline";
import { sceneOf } from "./scene";
import type { SnapContext, SnapHint } from "./snap";
import { findCircle, useStudio, type NewShape } from "./store";
import { PHI, type CircleShape, type LogoModel, type ProportionOptions } from "./types";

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

const systemIs = (system: ProportionOptions["system"]) => {
  useStudio.getState().openBlank();
  useStudio.getState().setProportions({ system });
  return vi.waitFor(() => expect(useStudio.getState().busy).toBeNull());
};
const drawingNow = () => useStudio.getState().drawing!;
const reach = { snap: 11, scale: 19 };
const contextFor = (moving: Parameters<typeof snapContext>[2], zoom = 1) =>
  snapContext(drawingNow(), sceneOf(drawingNow()), moving, { snap: reach.snap / zoom, scale: reach.scale / zoom });
const box = (cx: number, cy: number, width: number, height: number, radius = 0, angle = 0): NewShape => ({ kind: "rect", cx, cy, width, height, radius, angle });

/**
 * How far a circle is from touching a shape: what the nearest and the furthest points
 * of the other outline, seen from the middle of the circle, miss its rim by.
 */
function missedBy(c: Pick<CircleShape, "cx" | "cy" | "r">, other: AddedShape): number {
  const { shapes, loop } = addedLoop(other);
  const model: LogoModel = { shapes: Object.fromEntries(shapes.map((s) => [s.id, s])), layers: [], mirrorX: null, pairs: [] };
  const off = sampleLoop(model, loop, 0.2).map((p) => dist(p, { x: c.cx, y: c.cy }) - c.r);
  const turns = off.filter((v, i) => (off.at(i - 1)! - v) * (off[(i + 1) % off.length] - v) >= 0);
  return Math.min(...turns.map(Math.abs));
}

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

  it.each([1, 2, 3, -1])("stops on the grid and at other shapes after %i quarter turns as it did before", (quarters) => {
    const angle = (quarters * Math.PI) / 2;
    const swap = quarters % 2 !== 0;
    const lying = { ...rect, radius: 15, angle: 0 };
    // The same rectangle on screen, with its sides named differently.
    const turned = { ...lying, angle, width: swap ? 80 : 120, height: swap ? 120 : 80 };
    for (const context of [ctx({ module: 40, strictGrid: true }), ctx({ shapes: [{ ...a, cx: 850, cy: 330 }] })]) {
      for (const grip of grips) {
        const local = { x: Math.round(grip.x * Math.cos(angle) + grip.y * Math.sin(angle)), y: Math.round(grip.y * Math.cos(angle) - grip.x * Math.sin(angle)) } as Grip;
        const from = spot(lying, grip.x, grip.y);
        const to = { x: from.x + 18, y: from.y + 23 };
        const [was, is] = [resizeRect(lying, grip, from, to, context, keys), resizeRect(turned, local, from, to, context, keys)];
        const [width, height] = swap ? [is.patch.height, is.patch.width] : [is.patch.width, is.patch.height];
        for (const key of ["cx", "cy"] as const) expect(is.patch[key]).toBeCloseTo(was.patch[key], 9);
        expect([width, height].map((v) => v.toFixed(6))).toEqual([was.patch.width, was.patch.height].map((v) => v.toFixed(6)));
        expect(is.hints.map((h) => h.kind)).toEqual(was.hints.map((h) => h.kind));
      }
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
  const draw = (radius: number, from = { x: 500, y: 500 }) =>
    drawnCircle(from, { x: from.x + radius, y: from.y }, contextFor(null), keys).shape as CircleShape;
  const radii = Array.from({ length: 170 }, (_, i) => 20 + 2 * i);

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
      const { at } = startAt("circle", { x: 300 + r, y: 700 - r * 0.7 }, contextFor(null), keys);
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
    store.addShape(box(300, 570, 120, 140));
    const context = contextFor(null);
    const c: CircleShape = { id: "c", kind: "circle", cx: 700, cy: 300, r: 46.7 };
    const said = (x: number, y: number) => moveCircle(c, true, { x: 700, y: 300 }, { x, y }, context, keys).hints.map((h) => h.kind);
    // Level with the top of the rectangle, first far to the right of it, then above it.
    expect(said(733, 451)).toEqual(["aligned"]);
    expect(said(330, 451)).toContain("tangent");
  });
});

describe("round corners", () => {
  const disc: CircleShape = { id: "added-1", kind: "circle", cx: 300, cy: 430, r: 75 };
  const kindsAt = (hints: SnapHint[]) => hints.map((h) => h.kind);
  const setUp = async (...shapes: NewShape[]) => {
    await systemIs("none");
    useStudio.getState().setGuides({ modules: false, axes: false });
    for (const shape of shapes) useStudio.getState().addShape(shape);
    return drawingNow().custom;
  };

  it("say touching only when they do, and can be brought to touch", async () => {
    const [, moving] = await setUp({ kind: "circle", cx: 300, cy: 430, r: 75 }, box(560, 500, 200, 200, 80));
    const context = contextFor(moving.id);
    let touched = 0;
    for (let x = -120; x <= -40; x += 4) {
      for (let y = -140; y <= 60; y += 5) {
        const { patch, hints } = moveRect(moving as AddedRect, o, { x, y }, context, keys);
        if (!kindsAt(hints).includes("tangent")) continue;
        expect(missedBy(disc, { ...moving, ...patch } as AddedRect)).toBeLessThan(0.01);
        // The corner reaches the circle where neither of the two sides does.
        const level = Math.abs(patch.cy - disc.cy) <= 20 || Math.abs(patch.cx - disc.cx) <= 20;
        if (!level) touched++;
      }
    }
    expect(touched).toBeGreaterThan(20);
  });

  it("let the end of a pill rest against a circle, whichever way the pill points", async () => {
    for (const angle of [0, 0.6, Math.PI / 2]) {
      const [, pill] = await setUp({ kind: "circle", cx: 300, cy: 430, r: 75 }, box(700, 700, 240, 60, 30, angle));
      const end = { x: 700 - 90 * Math.cos(angle), y: 700 - 90 * Math.sin(angle) };
      // The middle of its round end goes to four units too far from the circle, down to the right.
      const to = { x: 300 + 109 * Math.cos(0.7), y: 430 + 109 * Math.sin(0.7) };
      const { patch, hints } = moveRect(pill as AddedRect, end, to, contextFor(pill.id), keys);
      expect(kindsAt(hints)).toContain("tangent");
      expect(missedBy(disc, { ...pill, ...patch } as AddedRect)).toBeLessThan(0.01);
    }
  });

  it("are something for circles to touch", async () => {
    const [rounded] = await setUp(box(300, 500, 200, 200, 80));
    const context = contextFor(null);
    let onCorner = 0;
    for (let k = 0; k < 90; k++) {
      const a = (k * Math.PI) / 180;
      const from = { x: 320 + 160 * Math.cos(a), y: 520 + 160 * Math.sin(a) };
      const moved = moveCircle({ id: "c", kind: "circle", cx: 800, cy: 800, r: 75 }, true, { x: 800, y: 800 }, from, context, keys);
      const drawn = drawnCircle(from, { x: from.x - 76, y: from.y }, context, keys);
      for (const { circle, hints } of [
        { circle: { ...moved.patch, r: 75 }, hints: moved.hints },
        { circle: drawn.shape as CircleShape, hints: drawn.hints },
      ]) {
        if (!kindsAt(hints).includes("tangent")) continue;
        expect(missedBy(circle, rounded)).toBeLessThan(0.01);
        if (hints.some((h) => h.shapeId?.includes("corner"))) onCorner++;
      }
    }
    expect(onCorner).toBeGreaterThan(100);
  });

  it("make the side that is pulled shorter too", async () => {
    const [, rounded] = await setUp({ kind: "circle", cx: 600, cy: 430, r: 75 }, box(400, 500, 200, 200, 80));
    const context = contextFor(rounded.id);
    const pull = (r: AddedShape) => resizeRect(r as AddedRect, { x: 1, y: 0 }, { x: 500, y: 500 }, { x: 523, y: 500 }, context, keys);
    expect(pull(rounded).patch.width).toBeCloseTo(225, 9);
    expect(kindsAt(pull(rounded).hints)).toEqual(["aligned"]);
    expect(kindsAt(pull({ ...rounded, radius: 20 } as AddedShape).hints)).toEqual(["tangent"]);
  });
});

describe("golden sizes", () => {
  const isGolden = (r: number) => {
    const power = Math.log(r / drawingNow().run.report.unit) / Math.log(PHI);
    return Math.abs(power - Math.round(power)) < 1e-9;
  };
  const shapes = [{ kind: "circle", cx: 400, cy: 500, r: 100 }, box(630, 360, 140, 120), box(250, 250, 160, 90, 45, 0.4)] as NewShape[];

  it("are left only for what a circle really touches, or for the size of another one", async () => {
    await systemIs("golden");
    for (const shape of shapes) useStudio.getState().addShape(shape);
    const { custom } = drawingNow();
    const context = contextFor(null);
    let touching = 0;
    for (const from of [{ x: 500, y: 660 }, { x: 640, y: 560 }, { x: 300, y: 300 }, { x: 450, y: 700 }]) {
      for (let r = 14; r <= 330; r += 2) {
        const circle = drawnCircle(from, { x: from.x + r, y: from.y }, context, keys).shape as CircleShape;
        if (isGolden(circle.r) || Math.abs(circle.r - 100) < 1e-9) continue;
        expect(Math.min(...custom.map((s) => missedBy(circle, s)))).toBeLessThan(0.01);
        touching++;
      }
    }
    expect(touching).toBeGreaterThan(20);
  });

  it("are not lost by pulling a little at a circle that has another size", async () => {
    await systemIs("golden");
    const { unit } = drawingNow().run.report;
    const c: CircleShape = { id: "c", kind: "circle", cx: 800, cy: 800, r: unit * 1.2 };
    for (let by = -40; by <= 40; by += 1) {
      const { r } = resizeCircle(c, { x: 800 + c.r, y: 800 }, { x: 800 + c.r + by, y: 800 }, contextFor(null), keys).patch;
      expect(r === c.r || isGolden(r)).toBe(true);
    }
  });
});

describe("the smallest size", () => {
  it("is still a golden one, and nothing it merely ran into", async () => {
    await systemIs("golden");
    const c: CircleShape = { id: "c", kind: "circle", cx: 500, cy: 500, r: 40 };
    const { r } = resizeCircle(c, { x: 540, y: 500 }, { x: 500, y: 500 }, contextFor(null), keys).patch;
    expect(r).toBeGreaterThanOrEqual(2);
    const power = Math.log(r / drawingNow().run.report.unit) / Math.log(PHI);
    expect(power).toBeCloseTo(Math.round(power), 9);
    // The side would come to rest one unit short of the one that stays.
    const near = ctx({ shapes: [{ ...a, cx: 541, cy: 300 }] });
    expect(resizeRect(rect, { x: 1, y: 0 }, { x: 760, y: 300 }, { x: 638, y: 300 }, near, keys)).toMatchObject({ patch: { width: 2 }, hints: [] });
  });
});

describe("resizing a circle of an uploaded logo", () => {
  const upload = async (model: LogoModel, system: ProportionOptions["system"]) => {
    await systemIs(system);
    const { run } = drawingNow();
    const fresh = relabel({ ...run, report: { ...run.report, unit: 0 } }, model);
    useStudio.setState({ drawing: { ...drawingNow(), run: fresh } });
  };
  /** Drags the rim of `id` through all these distances from where it began. */
  const drag = (id: string, distances: number[], how = keys, zoom = 1) => {
    const store = useStudio.getState();
    const start = findCircle(drawingNow(), id)!;
    store.beginDrag("Resize circle");
    const context = contextFor(id, zoom);
    const steps = distances.map((by) => {
      const { patch, hints } = resizeCircle(start, { x: start.cx + start.r, y: start.cy }, { x: start.cx + start.r + by, y: start.cy }, context, how);
      const followed = store.dragShape(id, patch);
      const { run } = drawingNow();
      const circle = findCircle(drawingNow(), id)!;
      return { by, wanted: start.r + by, r: circle.r, followed, hints: confirmed(hints, circle, run.model, context).map((h) => h.kind) };
    });
    store.cancelGesture();
    return steps;
  };
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  it("goes from one golden size to the next like a circle that was drawn, where the outline can follow", async () => {
    await upload(ringWithDot(), "golden");
    const dot = 300 / PHI ** 2;
    const steps = drag("dot", range(Math.ceil(dot / PHI - dot), Math.floor(dot * PHI - dot)));
    const sizes = new Set(steps.map(({ r }) => r.toFixed(3)));
    expect([...sizes]).toEqual([dot / PHI, dot, dot * PHI].map((r) => r.toFixed(3)));
    expect(steps.every(({ hints }) => hints.includes("scale"))).toBe(true);
  });

  it("follows the pointer where the outline cannot reach the next size", async () => {
    await upload(ringWithDot(), "golden");
    // At 57 the dot no longer reaches through the ring, and the next golden size below 70.8 is 43.8.
    const steps = drag("dot", range(-56, -51), keys, 2);
    for (const { r, wanted } of steps) expect(r).toBeCloseTo(wanted, 6);
  });

  it("never stops at a size without saying why", async () => {
    for (const system of ["none", "golden", "grid"] as const) {
      for (const [model, ids] of [[ringWithDot(), ["dot", "inner", "outer"]], [roundedSquare(), ["ne"]]] as [LogoModel, string[]][]) {
        await upload(model, system);
        useStudio.getState().addShape({ kind: "circle", cx: 640, cy: 300, r: 40 });
        for (const id of ids) {
          for (const { r, wanted, by, followed, hints } of drag(id, range(-60, 60))) {
            const start = wanted - by;
            const free = Math.abs(r - wanted) < 1e-6 || Math.abs(r - start) < 1e-6;
            if (followed && !free) expect(hints).not.toEqual([]);
          }
        }
      }
    }
  });

  it("follows the pointer with alt", async () => {
    await upload(ringWithDot(), "golden");
    for (const { r, wanted } of drag("dot", [-20, -3, 4, 31], free)) expect(r).toBeCloseTo(wanted, 9);
  });
});

describe("several shapes that move as one", () => {
  it("do not snap to each other, nor to what the solver takes along", async () => {
    await systemIs("none");
    const store = useStudio.getState();
    const ids = [box(300, 300, 100, 80, 20), { kind: "circle", cx: 600, cy: 300, r: 50 } as NewShape, box(500, 700, 60, 60)].map((shape) => store.addShape(shape)!);
    const known = (moving: string | string[] | null) => {
      const { shapes, points, corners } = contextFor(moving);
      return new Set([...shapes, ...points!, ...corners!.map((c) => c.arc)].map((s) => s.id.split(":")[0]));
    };
    expect(known(null)).toEqual(new Set(ids));
    expect(known(ids[0])).toEqual(new Set(ids.slice(1)));
    expect(known([ids[0]])).toEqual(new Set(ids.slice(1)));
    expect(known(ids.slice(0, 2))).toEqual(new Set([ids[2]]));
    expect(known(ids)).toEqual(new Set());
  });

  describe("find the centre lines by the middle of the whole", () => {
    const held: CircleShape = { id: "h", kind: "circle", cx: 300, cy: 330, r: 100 };
    /** Of a leaf that has another circle to its right. */
    const middle = { x: 360, y: 330 };
    const center = { x: 500, y: 500 };
    const by = (dx: number, dy: number, k = keys, over: Partial<SnapContext> = {}) => moveTogether(held, middle, o, { x: dx, y: dy }, ctx({ shapes: [], center, ...over }), k);
    const words = ({ hints }: { hints: SnapHint[] }) => hints.map((h) => h.kind);

    it("from both sides, across and down", () => {
      for (const off of [-7, 0, 7]) {
        const { patch, hints } = by(140 + off, 60);
        expect(patch).toEqual({ cx: 440, cy: 390 });
        expect(hints).toEqual([{ kind: "axis", from: { x: 500, y: 390 }, to: center }]);
        expect(by(60, 170 + off).patch).toEqual({ cx: 360, cy: 500 });
        expect(by(140 + off, 170 - off).patch).toEqual({ cx: 440, cy: 500 });
      }
      // The middle of the one that is held means nothing.
      expect(by(203, 60)).toEqual({ patch: { cx: 503, cy: 390 }, hints: [] });
    });

    it("and touch something on the way there", () => {
      const { patch, hints } = by(143, 96, keys, { shapes: [{ ...a, cx: 640, cy: 430 }] });
      expect(patch.cx).toBeCloseTo(440, 9);
      expect(patch.cy).toBeCloseTo(430, 9);
      expect(hints.map((h) => h.kind)).toEqual(["axis", "tangent", "aligned"]);
    });

    it("not by the side of a rectangle", () => {
      const rect: AddedRect = { id: "added-9", op: "add", kind: "rect", cx: 300, cy: 330, width: 100, height: 60, radius: 0, angle: 0 };
      const to = (dx: number) => moveTogether(rect, middle, o, { x: dx, y: 60 }, ctx({ shapes: [], center }), keys);
      expect(to(143)).toMatchObject({ patch: { cx: 440, cy: 390 }, hints: [{ kind: "axis" }] });
      expect(to(193)).toEqual({ patch: { cx: 493, cy: 390 }, hints: [] });
      expect(to(93)).toEqual({ patch: { cx: 393, cy: 390 }, hints: [] });
    });

    it("unless told not to, or on a grid with places of its own", () => {
      expect(by(143, 60, free)).toEqual({ patch: { cx: 443, cy: 390 }, hints: [] });
      expect(by(143, 60, straight).patch).toEqual({ cx: 440, cy: 330 });
      expect(by(60, 143, straight).patch.cx).toBe(300);
      const grid = { module: 40, strictGrid: true };
      expect(by(143, 60, keys, grid).patch).toEqual({ cx: 460, cy: 380 });
      expect(words(by(143, 60, keys, grid))).toEqual(["grid", "grid"]);
      expect(words(moveTogether(held, { x: 340, y: 330 }, o, { x: 163, y: 60 }, ctx({ shapes: [], center, ...grid }), keys))).toEqual(["axis", "grid", "grid"]);
    });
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
