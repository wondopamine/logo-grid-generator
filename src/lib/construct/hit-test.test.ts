import { describe, expect, it } from "vitest";
import { addedLoop, combineShapes, type AddedShape } from "./combine";
import { ringWithDot, roundedSquare } from "./fixtures";
import { hitShapes, shapeOutline, touchInLogo, wholeCircles } from "./hit-test";
import type { GuideItem, LogoModel } from "./types";

const model = ringWithDot();
const ring: GuideItem = { type: "circle", key: "circle:outer", role: "circle", cx: 500, cy: 500, r: 300, shapeId: "outer" };

describe("hitShapes", () => {
  it("finds a circle by the edge of the logo it draws, even when its guide is not shown", () => {
    expect(hitShapes({ x: 203, y: 500 }, model, [], [], 6)[0]).toMatchObject({ id: "outer", part: "rim" });
  });

  it("only offers the hidden part of a circle where its guide is drawn", () => {
    // Inside the dot, on the ring's full circle but not on the outline.
    const p = { x: 500 + 300 * Math.cos(-Math.PI / 4), y: 500 + 300 * Math.sin(-Math.PI / 4) };
    expect(hitShapes(p, model, [], [], 6).map((h) => h.id)).not.toContain("outer");
    expect(hitShapes(p, model, [ring], [], 6)[0].id).toBe("outer");
  });

  it("sorts overlapping rims by how near they are", () => {
    const near = { id: "a", kind: "circle" as const, cx: 100, cy: 100, r: 50 };
    const far = { id: "b", kind: "circle" as const, cx: 100, cy: 100, r: 54 };
    expect(hitShapes({ x: 151, y: 100 }, model, [], [far, near], 6).map((h) => h.id)).toEqual(["a", "b"]);
  });

  it("finds straight edges, but not beyond their ends", () => {
    const square = roundedSquare();
    expect(hitShapes({ x: 500, y: 203 }, square, [], [], 6)[0]).toMatchObject({ id: "top", part: "line" });
    expect(hitShapes({ x: 120, y: 200 }, square, [], [], 6)).toEqual([]);
  });

  it("returns nothing in empty space", () => {
    expect(hitShapes({ x: 500, y: 500 }, model, [ring], [], 6)).toEqual([]);
  });
});

describe("shapeOutline", () => {
  it("covers every stretch a shared circle draws", () => {
    expect(shapeOutline(model, "dot").match(/M/g)).toHaveLength(2);
    expect(shapeOutline(model, "outer").match(/M/g)).toHaveLength(1);
  });
});

describe("circles that read as shapes", () => {
  it("come smallest first, without those that only lend the logo a curve", () => {
    const radii = wholeCircles(ringWithDot()).map((c) => c.r);
    expect(radii).toHaveLength(3);
    expect(radii).toEqual([...radii].sort((a, b) => a - b));
    expect(wholeCircles(roundedSquare())).toEqual([]);
  });
});

describe("shapes that touch", () => {
  const NOTHING: LogoModel = { shapes: {}, layers: [], mirrorX: null, pairs: [] };
  const round = (id: string, cx: number, cy: number, r: number, op: AddedShape["op"] = "add", group?: string): AddedShape => ({ id, kind: "circle", op, cx, cy, r, ...(group && { group }) });
  const bar = (id: string, cx: number, cy: number, width: number, height: number, op: AddedShape["op"] = "add"): AddedShape => ({ id, kind: "rect", op, cx, cy, width, height, radius: 0, angle: 0 });
  const touch = (custom: AddedShape[], one: string, other: string) => {
    const parts = (id: string) => addedLoop(custom.find((s) => s.id === id)!).shapes;
    return touchInLogo(combineShapes(NOTHING, custom, { strokes: "outline" }), parts(one), parts(other));
  };

  it("do so in the logo where both of them are an edge of it", () => {
    expect(touch([round("added-1", 300, 500, 100), round("added-2", 450, 500, 50)], "added-1", "added-2")).toBe(true);
    expect(touch([round("added-1", 300, 500, 100), bar("added-2", 450, 500, 100, 40)], "added-1", "added-2")).toBe(true);
    expect(touch([round("added-1", 300, 500, 100), round("added-2", 480, 500, 50)], "added-1", "added-2")).toBe(false);
  });

  it("do not where one of them was cut away, or is hidden in another", () => {
    // The right half is gone, and with it the point where the two would meet.
    const cut = bar("added-9", 500, 500, 300, 400, "cut");
    expect(touch([round("added-1", 300, 500, 200), cut, round("added-2", 550, 500, 50)], "added-1", "added-2")).toBe(false);
    expect(touch([round("added-1", 300, 500, 200), cut, bar("added-2", 600, 500, 200, 40)], "added-2", "added-1")).toBe(false);
    expect(touch([round("added-1", 300, 500, 60), round("added-9", 320, 500, 200), round("added-2", 410, 500, 50)], "added-2", "added-1")).toBe(false);
  });

  it("do not where only the construction of an overlap reaches the other", () => {
    const custom = [round("added-1", 240, 500, 60), round("added-2", 400, 500, 100, "add", "overlap-1"), round("added-3", 500, 500, 100, "intersect", "overlap-1")];
    expect(touch(custom, "added-2", "added-1")).toBe(false);
    expect(touch(custom.slice(0, 2), "added-2", "added-1")).toBe(true);
  });
});
