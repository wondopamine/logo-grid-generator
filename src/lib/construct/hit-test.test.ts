import { describe, expect, it } from "vitest";
import { ringWithDot, roundedSquare } from "./fixtures";
import { hitShapes, shapeOutline, wholeCircles } from "./hit-test";
import type { GuideItem } from "./types";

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
