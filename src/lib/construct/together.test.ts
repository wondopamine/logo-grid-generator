import { describe, expect, it } from "vitest";
import type { AddedShape } from "./combine";
import { balanceOf, inkMiddle, leanOf, turned } from "./together";

const circle = (cx: number, cy: number, r: number, op: AddedShape["op"] = "add"): AddedShape => ({ id: `${op}-${cx}`, kind: "circle", op, cx, cy, r });
/** A leaf that is not the same on both sides. */
const leaf = [circle(400, 500, 200), circle(560, 440, 90, "intersect")];

describe("several shapes as one", () => {
  it("have their middle where their ink is", () => {
    const { x, y } = inkMiddle([circle(400, 500, 100), circle(500, 500, 100, "intersect")]);
    expect([x, y]).toEqual([expect.closeTo(450, 6), expect.closeTo(500, 6)]);
  });

  it("balance at a point that stays in place while they turn about it", () => {
    const start = balanceOf(leaf);
    let shapes = leaf;
    for (let i = 0; i < 24; i++) shapes = shapes.map((s) => turned(s, balanceOf(shapes), Math.PI / 12));
    const end = balanceOf(shapes);
    expect([end.x, end.y]).toEqual([expect.closeTo(start.x, 3), expect.closeTo(start.y, 3)]);
    expect([shapes[1].cx, shapes[1].cy]).toEqual([expect.closeTo(560, 3), expect.closeTo(440, 3)]);
  });

  it("balance in the middle of a circle, and of a rectangle that is turned", () => {
    expect(balanceOf([circle(300, 200, 50)])).toEqual({ x: expect.closeTo(300, 6), y: expect.closeTo(200, 6) });
    const rect: AddedShape = { id: "r", kind: "rect", op: "add", cx: 300, cy: 200, width: 100, height: 40, radius: 10, angle: 0.4 };
    expect(balanceOf([rect])).toEqual({ x: expect.closeTo(300, 6), y: expect.closeTo(200, 6) });
  });

  it("lean the way their middles lie, and turn by exactly the angle that is asked for", () => {
    expect(leanOf([circle(400, 500, 100), circle(500, 600, 100)])).toBeCloseTo(Math.PI / 4, 9);
    expect(leanOf([circle(400, 500, 100), circle(400, 500, 50)])).toBeNull();
    expect(leanOf([circle(500, 500, 100), circle(400, 500 - 1e-13, 100)])).toBe(Math.PI);
    const by = leaf.map((s) => turned(s, { x: 100, y: 100 }, 0.3));
    expect(leanOf(by)! - leanOf(leaf)!).toBeCloseTo(0.3, 9);
  });
});
