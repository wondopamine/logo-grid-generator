import { describe, expect, it } from "vitest";

import { dist } from "./geometry";
import { snapCenter, snapResize, type SnapContext } from "./snap";
import { PHI, type CircleShape, type LineShape } from "./types";

const a: CircleShape = { id: "a", kind: "circle", cx: 400, cy: 500, r: 100 };
const b: CircleShape = { id: "b", kind: "circle", cx: 640, cy: 420, r: 60 };
const floor: LineShape = { id: "floor", kind: "line", angle: Math.PI / 2, offset: 700 };
const ctx = (over: Partial<SnapContext> = {}): SnapContext => ({ shapes: [a, b, floor], tolerance: 8, ...over });

describe("moving a circle", () => {
  it("leaves it alone when nothing is near", () => {
    expect(snapCenter({ x: 470, y: 300 }, 30, ctx())).toEqual({ x: 470, y: 300, hints: [] });
  });

  it("locks onto another centre first", () => {
    const s = snapCenter({ x: 404, y: 497 }, 50, ctx());
    expect([s.x, s.y, s.hints[0].kind, s.hints[0].shapeId]).toEqual([400, 500, "concentric", "a"]);
  });

  it("makes circles touch exactly, outside and inside", () => {
    const outside = snapCenter({ x: 400 - 90, y: 500 - 118 }, 50, ctx({ shapes: [a] }));
    expect(dist(outside, { x: 400, y: 500 })).toBeCloseTo(150, 9);
    expect(outside.hints.map((h) => h.kind)).toEqual(["tangent"]);
    const inside = snapCenter({ x: 440, y: 540 }, 40, ctx({ shapes: [a] }));
    expect(dist(inside, { x: 400, y: 500 })).toBeCloseTo(60, 9);
  });

  it("satisfies two conditions at once: tangent to both neighbours", () => {
    const r = 60;
    const target = snapCenter({ x: 516, y: 390 }, r, ctx({ tolerance: 12 }));
    const kinds = target.hints.filter((h) => h.kind === "tangent").map((h) => h.shapeId).sort();
    expect(kinds).toEqual(["a", "b"]);
    expect(dist(target, { x: a.cx, y: a.cy })).toBeCloseTo(a.r + r, 6);
    expect(dist(target, { x: b.cx, y: b.cy })).toBeCloseTo(b.r + r, 6);
  });

  it("rests on a line while aligned with a centre", () => {
    const s = snapCenter({ x: 403, y: 666 }, 30, ctx());
    expect(s.x).toBeCloseTo(400, 9);
    expect(s.y).toBeCloseTo(670, 9);
    expect(s.hints.map((h) => h.kind).sort()).toEqual(["aligned", "tangent"]);
  });

  it("falls back to the grid, with a weaker pull", () => {
    const s = snapCenter({ x: 223, y: 261 }, 10, ctx({ shapes: [], module: 40 }));
    expect([s.x, s.y].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([220, 260]);
    expect(snapCenter({ x: 227, y: 267 }, 10, ctx({ shapes: [], module: 40 })).hints).toEqual([]);
  });
});

describe("resizing a circle", () => {
  it("prefers the proportion scale and says what it hit", () => {
    const snapRadius = (r: number) => 100 * PHI ** Math.round(Math.log(r / 100) / Math.log(PHI));
    const s = snapResize({ x: 200, y: 200 }, 165, ctx({ snapRadius }));
    expect(s.r).toBeCloseTo(161.803, 3);
    expect(s.hints[0].kind).toBe("scale");
  });

  it("stops where it touches a neighbour", () => {
    const s = snapResize({ x: 640, y: 600 }, 97, ctx());
    expect(s.r).toBeCloseTo(100, 9);
    expect(s.hints.map((h) => h.kind)).toContain("tangent");
    expect(snapResize({ x: 200, y: 200 }, 77, ctx()).hints).toEqual([]);
  });
});
