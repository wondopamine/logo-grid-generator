import { describe, expect, it } from "vitest";

import { cornerRadius, fromLocal, onScale, ownerOf, patchAdded, ratioLabel, rectLabel, reflected, toLocal } from "./added";
import { addedLoop, type AddedCircle, type AddedRect } from "./combine";
import { DEFAULT_PROPORTIONS } from "./proportions";
import { ARTWORK_SIZE, PHI, type ProportionOptions } from "./types";

const circle: AddedCircle = { id: "added-1", op: "add", kind: "circle", cx: 300, cy: 400, r: 50 };
const rect: AddedRect = { id: "added-2", op: "add", kind: "rect", cx: 300, cy: 400, width: 200, height: 100, radius: 10, angle: 0.4 };
const golden: ProportionOptions = { ...DEFAULT_PROPORTIONS, system: "golden" };
const grid: ProportionOptions = { ...DEFAULT_PROPORTIONS, system: "grid", divisions: 32 };
const cell = ARTWORK_SIZE / 32;

describe("added shapes", () => {
  it("own their sides and corners, and leave the logo's shapes alone", () => {
    for (const part of addedLoop(rect).shapes) expect(ownerOf(part.id)).toBe("added-2");
    expect(ownerOf("c4")).toBe("c4");
    expect(ownerOf("c4:x")).toBe("c4:x");
  });

  it("take only the fields they have, and never collapse", () => {
    expect(patchAdded(circle, { r: -5, width: 90 })).toEqual({ ...circle, r: 2 });
    expect(patchAdded(rect, { width: 0, r: 40 })).toEqual({ ...rect, width: 2 });
    expect(patchAdded(rect, { angle: Math.PI * 2.5 })).toMatchObject({ angle: expect.closeTo(Math.PI / 2, 9) });
  });

  it("remember the corner radius while the sides are too short for it", () => {
    const thin = patchAdded({ ...rect, radius: 40 }, { height: 20 });
    expect(cornerRadius(thin as AddedRect)).toBe(10);
    expect(cornerRadius(patchAdded(thin, { height: 100 }) as AddedRect)).toBe(40);
  });

  it("go into a turned frame and back", () => {
    const p = { x: 371, y: 222 };
    const back = fromLocal(rect, toLocal(rect, p));
    expect([back.x, back.y]).toEqual([expect.closeTo(p.x, 9), expect.closeTo(p.y, 9)]);
  });

  it("mirror about an axis, turned the other way, and come back unchanged", () => {
    const twin = reflected(rect, 500);
    expect(twin).toMatchObject({ cx: 700, cy: 400, angle: expect.closeTo(-0.4, 9) });
    expect(reflected(twin, 500)).toMatchObject({ cx: 300, angle: expect.closeTo(0.4, 9) });
  });
});

describe("how rectangles read", () => {
  it("names only true golden proportions", () => {
    expect(ratioLabel(100, 100)).toBe("1 : 1");
    expect(ratioLabel(100, 100 * PHI)).toBe("1 : φ");
    expect(ratioLabel(100 * PHI ** 2, 100)).toBe("1 : φ²");
    expect(ratioLabel(160, 100)).toBeNull();
    expect(rectLabel({ ...rect, width: 160 }, golden, 40)).toBeNull();
  });

  it("counts modules on a grid", () => {
    expect(rectLabel({ ...rect, width: 6 * cell, height: 2.5 * cell }, grid, cell)).toBe("6 × 2½u");
    expect(rectLabel({ ...rect, width: 6.2 * cell, height: 2 * cell }, grid, cell)).toBeNull();
  });

  it("puts any shape on its scale, where it then has a label", () => {
    const fitted = onScale({ ...rect, width: 170, height: 100 }, golden, 40) as AddedRect;
    expect([fitted.width, fitted.height]).toEqual([170, expect.closeTo(170 / PHI, 9)]);
    const tall = onScale({ ...rect, width: 100, height: 255 }, golden, 40) as AddedRect;
    expect([tall.height, tall.height / tall.width]).toEqual([255, expect.closeTo(PHI ** 2, 9)]);
    const squared = onScale({ ...rect, width: 133, height: 71 }, grid, cell) as AddedRect;
    expect(rectLabel(squared, grid, cell)).not.toBeNull();
    expect((onScale(circle, golden, 40) as AddedCircle).r).toBeCloseTo(40, 9);
    expect(onScale(rect, DEFAULT_PROPORTIONS, 0)).toBe(rect);
  });
});
