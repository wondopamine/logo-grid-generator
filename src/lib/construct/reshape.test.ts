import { describe, expect, it } from "vitest";
import { lineS, ringWithDot, roundedSquare } from "./fixtures";
import { dist, distanceToShape } from "./geometry";
import { sampleSegment } from "./path";
import { reshape } from "./reshape";
import type { CircleShape, Joint, LogoModel, Shape, ShapePatch } from "./types";

const circle = (model: LogoModel, id: string) => model.shapes[id] as CircleShape;

function outline(shapes: Shape[], joints: Joint[], mirror?: Pick<LogoModel, "mirrorX" | "pairs">): LogoModel {
  const segments = shapes.map((s) => ({ shape: s.id, dir: 1 as const }));
  return {
    shapes: Object.fromEntries(shapes.map((s) => [s.id, s])),
    mirrorX: null,
    pairs: [],
    ...mirror,
    layers: [{ id: "layer-0", color: "#111111", mode: "fill", strokeWidth: 0, loops: [{ id: "rim", closed: true, segments, joints }] }],
  };
}

/** A drop: a circle and two large arcs that run on from it and meet in a tip. */
function drop(): LogoModel {
  const [R, r, reach] = [956, 226, 683];
  const top = 853 - Math.sqrt((R - r) ** 2 - reach ** 2);
  const touch = { x: 500 - (reach * r) / (R - r), y: top + ((top - 853) * r) / (R - r) };
  return outline(
    [
      { id: "right", kind: "circle", cx: 500 - reach, cy: 853, r: R },
      { id: "bowl", kind: "circle", cx: 500, cy: top, r },
      { id: "left", kind: "circle", cx: 500 + reach, cy: 853, r: R },
    ],
    [
      { kind: "smooth", x: 1000 - touch.x, y: touch.y },
      { kind: "smooth", ...touch },
      { kind: "corner", x: 500, y: 853 - Math.sqrt(R ** 2 - reach ** 2) },
    ],
    { mirrorX: 500, pairs: [["left", "right"], ["bowl", "bowl"]] },
  );
}

/** A dome of two nested circles that touch at the upper right, cut off by a level edge. */
function dome(): LogoModel {
  const [x, y] = [0.5, -Math.sqrt(3) / 2];
  const small: CircleShape = { id: "small", kind: "circle", cx: 500 + 80 * x, cy: 500 + 80 * y, r: 120 };
  return outline(
    [{ id: "large", kind: "circle", cx: 500, cy: 500, r: 200 }, small, { id: "base", kind: "line", angle: Math.PI / 2, offset: 500 }],
    [
      { kind: "smooth", x: 500 + 200 * x, y: 500 + 200 * y },
      { kind: "corner", x: small.cx + Math.sqrt(small.r ** 2 - (500 - small.cy) ** 2), y: 500 },
      { kind: "corner", x: 300, y: 500 },
    ],
  );
}

/** A heart: at either side three ever larger circles that run into each other, from the lobe to the tip. */
function heart(): LogoModel {
  /** The larger circle that `c` touches from inside, `by` larger and towards `angle`, and where they touch. */
  const beyond = (c: CircleShape, id: string, by: number, angle: number) => {
    const [x, y] = [Math.cos(angle), Math.sin(angle)];
    const next: CircleShape = { id, kind: "circle", cx: c.cx + by * x, cy: c.cy + by * y, r: c.r + by };
    return { next, joint: { kind: "smooth" as const, x: c.cx - c.r * x, y: c.cy - c.r * y } };
  };
  const lobe: CircleShape = { id: "lobe", kind: "circle", cx: 656, cy: 358, r: 164 };
  const cheek = beyond(lobe, "cheek", 226, -3.0882);
  const side = beyond(cheek.next, "side", 470, -2.5291);
  const twin = (c: CircleShape): CircleShape => ({ ...c, id: `${c.id}-left`, cx: 1000 - c.cx });
  const opposite = (j: Joint): Joint => ({ ...j, x: 1000 - j.x });
  const middle = (c: CircleShape, sign: number): Joint => ({ kind: "corner", x: 500, y: c.cy + sign * Math.sqrt(c.r ** 2 - (500 - c.cx) ** 2) });
  const right = [lobe, cheek.next, side.next];
  return outline(
    [...right, ...right.map(twin).reverse()],
    [cheek.joint, side.joint, middle(side.next, 1), opposite(side.joint), opposite(cheek.joint), middle(lobe, -1)],
    { mirrorX: 500, pairs: right.map((c) => [c.id, `${c.id}-left`]) },
  );
}

/** A bar with a round bite out of its top edge that goes most of the way through. */
function bitten(): LogoModel {
  const model = outline(
    [
      { id: "top", kind: "line", angle: -Math.PI / 2, offset: -300 },
      { id: "right", kind: "line", angle: 0, offset: 900 },
      { id: "bottom", kind: "line", angle: Math.PI / 2, offset: 700 },
      { id: "left", kind: "line", angle: Math.PI, offset: -100 },
      { id: "bite", kind: "circle", cx: 500, cy: 440, r: 180 },
    ],
    [],
  );
  const [loop] = model.layers[0].loops;
  const corner = (x: number, y: number): Joint => ({ kind: "corner", x, y });
  const half = Math.sqrt(180 ** 2 - 140 ** 2);
  const [top, right, bottom, left] = loop.segments;
  loop.segments = [top, right, bottom, left, { ...top }, { shape: "bite", dir: -1 }];
  loop.joints = [corner(900, 300), corner(900, 700), corner(100, 700), corner(100, 300), corner(500 - half, 300), corner(500 + half, 300)];
  return model;
}

/** Two discs side by side on one layer. */
function discs(gap: number): LogoModel {
  const model = outline([{ id: "a", kind: "circle", cx: 400 - gap / 2, cy: 500, r: 100 }], []);
  const [layer] = model.layers;
  model.shapes.b = { id: "b", kind: "circle", cx: 600 + gap / 2, cy: 500, r: 100 };
  layer.loops.push({ id: "other", closed: true, segments: [{ shape: "b", dir: 1 }], joints: [] });
  return model;
}

/**
 * How far the edges of the outline moved sideways, at most. Where a tip went
 * does not tell much: it shoots along when the edges that meet there are nearly
 * parallel, however little they move.
 */
function sway(before: LogoModel, after: LogoModel): number {
  const loops = after.layers.flatMap((l) => l.loops);
  return Math.max(
    ...loops.flatMap((loop) => loop.segments.flatMap((s, i) => sampleSegment(after, loop, i, 20).map((p) => distanceToShape(before.shapes[s.shape], p)))),
  );
}

/** Drags in small steps and returns the largest leap of a joint in any of them. */
function drag(start: LogoModel, id: string, at: (t: number) => ShapePatch, length: number) {
  const step = 2;
  let shown = start;
  let leap = 0;
  let ok = true;
  for (let t = step; t <= length; t += step) {
    const next = reshape(start, shown, id, at(t));
    next.model.layers[0].loops[0].joints.forEach((joint, i) => {
      leap = Math.max(leap, dist(joint, shown.layers[0].loops[0].joints[i]));
    });
    shown = next.model;
    ok = next.ok;
  }
  return { model: shown, leap, ok };
}

describe("reshape", () => {
  it.each<[string, LogoModel, string, number[]]>([
    ["a lobe", heart(), "lobe", [20, 60]],
    ["the side of a heart", heart(), "side", [-20, 20]],
    ["the bowl of a drop", drop(), "bowl", [-60, -20, 20, 60]],
    ["a corner of a square", roundedSquare(), "ne", [-60, -20, 20, 60]],
    ["half an S", lineS(), "upper", [-60, 60]],
    ["a dot in a ring", ringWithDot(), "dot", [-20, 20]],
  ])("keeps the edge of %s under the pointer while it is resized", (_, start, id, pulls) => {
    const { cx, cy, r } = circle(start, id);
    for (const by of pulls) {
      const { model, ok } = reshape(start, start, id, { r: r + by });
      expect(ok).toBe(true);
      expect(circle(model, id)).toMatchObject({ cx, cy, r: r + by });
    }
  });

  it("keeps straight edges level and upright, and other corners as round as they were", () => {
    const start = roundedSquare();
    const { model } = reshape(start, start, "ne", { r: 150 });
    expect(model.shapes.top).toMatchObject({ angle: -Math.PI / 2, offset: expect.closeTo(-160, 6) });
    expect(model.shapes.right).toMatchObject({ angle: 0, offset: expect.closeTo(840, 6) });
    for (const id of ["nw", "se", "sw"]) expect(circle(model, id).r).toBe(110);
  });

  it("lets a resized circle slide where it would come loose otherwise, and no further", () => {
    const start = ringWithDot();
    const before = circle(start, "dot");
    const { model, ok } = reshape(start, start, "dot", { r: before.r - 40 });
    expect(ok).toBe(true);
    const slid = dist({ x: before.cx, y: before.cy }, { x: circle(model, "dot").cx, y: circle(model, "dot").cy });
    expect(slid).toBeGreaterThan(1);
    expect(slid).toBeLessThan(3);
  });

  it("gets past the point where two edges only just meet", () => {
    // At a radius of 156 the two lobes touch each other in the middle.
    const start = heart();
    for (const r of [157, 156, 155, 140]) {
      const { model, ok } = reshape(start, start, "lobe", { r });
      expect(ok).toBe(true);
      expect(circle(model, "lobe").r).toBe(r);
    }
  });

  it("has the same answer ready while a drag rests on one size", () => {
    const start = roundedSquare();
    const once = reshape(start, start, "ne", { r: 150 });
    expect(reshape(start, once.model, "ne", { r: 150 }).model).toBe(once.model);
    expect(circle(reshape(start, once.model, "ne", { r: 151 }).model, "ne").r).toBe(151);
    expect(circle(reshape(start, once.model, "nw", { r: 151 }).model, "ne").r).toBe(110);
    const elsewhere = roundedSquare(200);
    expect(circle(reshape(elsewhere, elsewhere, "nw", { r: 151 }).model, "nw").cx).toBeCloseTo(410, 9);
  });

  it("restores the start when the drag returns to it", () => {
    const start = ringWithDot();
    let shown = start;
    for (const r of [118, 126, 135, 126, 118, circle(start, "dot").r]) {
      const next = reshape(start, shown, "dot", { r });
      expect(next.ok).toBe(true);
      shown = next.model;
    }
    for (const id of Object.keys(start.shapes)) {
      expect(circle(shown, id).cx).toBeCloseTo(circle(start, id).cx, 4);
      expect(circle(shown, id).r).toBeCloseTo(circle(start, id).r, 4);
    }
  });

  it("goes as far as the outline allows, then stays there", () => {
    const start = ringWithDot();
    const { model, ok } = reshape(start, start, "dot", { cx: 1500, cy: -400 });
    expect(ok).toBe(false);
    const dot = circle(model, "dot");
    expect(dot.cx).toBeGreaterThan(685);
    // The dot still overlaps the hole it bites into; past that the outline would fall apart.
    expect(Math.hypot(dot.cx - 500, dot.cy - 500)).toBeLessThan(dot.r + circle(model, "inner").r + 1);
  });

  it("does not leap when neighbours run out of room and other shapes have to give way", () => {
    const narrower = drag(drop(), "right", (t) => ({ cx: 500 - 683 - t, cy: 853 }), 80);
    expect(narrower.ok).toBe(true);
    expect(narrower.leap).toBeLessThan(45);
    const fuller = drag(drop(), "bowl", (t) => ({ r: 226 + t }), 80);
    expect(fuller.ok).toBe(true);
    expect(fuller.leap).toBeLessThan(45);
  });

  it("does not turn the outline inside out when a circle shrinks below the one nested in it", () => {
    const { model, leap } = drag(dome(), "large", (t) => ({ r: 200 - t }), 110);
    expect(leap).toBeLessThan(25);
    expect(circle(model, "large").r).toBeLessThan(125);
    expect(circle(model, "small").r).toBeCloseTo(120, 6);
  });

  it("refuses a radius that cannot exist without touching the drawing", () => {
    const start = roundedSquare();
    const { model, ok } = reshape(start, start, "ne", { r: Number.NaN });
    expect(ok).toBe(false);
    expect(circle(model, "ne").r).toBeCloseTo(110, 6);
  });

  it.each<[string, string, (t: number, start: CircleShape) => ShapePatch]>([
    ["a lobe that shrinks", "lobe", (t, c) => ({ r: c.r - t })],
    ["a lobe that grows", "lobe", (t, c) => ({ r: c.r + t })],
    ["a cheek dragged outwards", "cheek", (t, c) => ({ cx: c.cx + t, cy: c.cy })],
    ["a cheek dragged inwards", "cheek", (t, c) => ({ cx: c.cx - t, cy: c.cy })],
    ["a side that shrinks", "side", (t, c) => ({ r: c.r - t })],
  ])("moves the outline of a heart as steadily as the pointer: %s", (_, id, at) => {
    const start = heart();
    const step = 2;
    let shown = start;
    let leap = 0;
    for (let t = step; t <= 80; t += step) {
      const { model } = reshape(start, shown, id, at(t, circle(start, id)));
      leap = Math.max(leap, sway(shown, model));
      shown = model;
    }
    expect(leap).toBeLessThan(10);
  });

  it("gets to the same outline however fast the pointer moved", () => {
    const start = heart();
    const { r } = circle(start, "lobe");
    for (const goal of [20, 45, 80]) {
      const once = reshape(start, start, "lobe", { r: r - goal }).model;
      let shown = start;
      for (let t = 1; t <= goal; t++) shown = reshape(start, shown, "lobe", { r: r - t }).model;
      expect(sway(once, shown)).toBeLessThan(0.01);
      // And back again in one go.
      const back = reshape(start, shown, "lobe", { r });
      expect(back.ok).toBe(true);
      expect(sway(start, back.model)).toBeLessThan(0.01);
    }
  });

  it("stops before the outline crosses itself", () => {
    const start = bitten();
    // At a radius of 260 the bite comes out at the bottom.
    expect(reshape(start, start, "bite", { r: 255 }).ok).toBe(true);
    const { model, ok } = reshape(start, start, "bite", { r: 280 });
    expect(ok).toBe(false);
    expect(circle(model, "bite").r).toBeGreaterThan(259.9);
    expect(circle(model, "bite").r).toBeLessThan(260.001);
  });

  it("stops before one outline crosses another of its layer", () => {
    const start = discs(20);
    const { model, ok } = reshape(start, start, "a", { cx: 450, cy: 500 });
    expect(ok).toBe(false);
    expect(circle(model, "a").cx).toBeGreaterThan(409.9);
    expect(circle(model, "a").cx).toBeLessThan(410.001);
  });

  it("lets pen lines cross, which harms nothing", () => {
    const filled = discs(20);
    const start = { ...filled, layers: filled.layers.map((layer) => ({ ...layer, mode: "stroke" as const, strokeWidth: 10 })) };
    const { model, ok } = reshape(start, start, "a", { cx: 450, cy: 500 });
    expect(ok).toBe(true);
    expect(circle(model, "a").cx).toBeCloseTo(450, 6);
  });

  it("keeps a drawing editable that arrives with outlines crossing", () => {
    const start = discs(-40);
    const moved = reshape(start, start, "a", { cx: 450, cy: 520 });
    expect(moved.ok).toBe(true);
    expect(circle(moved.model, "a")).toMatchObject({ cx: 450, cy: 520, r: 100 });
    expect(reshape(start, start, "a", { r: 70 }).ok).toBe(true);
  });
});
