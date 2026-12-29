import { describe, expect, it } from "vitest";

import { circleFits, circleOnScale, cornerRadius, fits, fromLocal, onScale, ownerOf, patchAdded, ratioLabel, rectLabel, reflected, toLocal } from "./added";
import { addedLoop, type AddedCircle, type AddedRect, type AddedShape } from "./combine";
import { DEFAULT_PROPORTIONS } from "./proportions";
import { seeded } from "./test-raster";
import { ARTWORK_SIZE, PHI, type CircleShape, type ProportionOptions } from "./types";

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

describe("snapping to the scale", () => {
  const upright: AddedRect = { ...rect, angle: 0, radius: 0, cx: 500, cy: 500 };
  const square: AddedRect = { ...upright, width: 8 * cell, height: 4 * cell };

  it("is done when size and place are on the grid", () => {
    expect(fits({ ...circle, cx: 500, cy: 500 + 2.5 * cell, r: 3.5 * cell }, grid, cell)).toBe(true);
    expect(fits({ ...circle, cx: 507, cy: 500, r: 3.5 * cell }, grid, cell)).toBe(false);
    expect(fits({ ...circle, cx: 500, cy: 500, r: 51 }, grid, cell)).toBe(false);
    expect(fits(square, grid, cell)).toBe(true);
    expect(fits({ ...square, cx: 503 }, grid, cell)).toBe(false);
    // The middle is on the grid here, but the upright sides are not.
    expect(fits({ ...square, width: 7.5 * cell }, grid, cell)).toBe(false);
    expect(fits({ ...square, cx: 500 + cell / 4, width: 7.5 * cell }, grid, cell)).toBe(true);
  });

  it("looks at the sides of a rectangle that is turned by a quarter, and at the size only of any other", () => {
    const standing = { ...square, cx: 500 + cell / 4, height: 3.5 * cell, angle: Math.PI / 2 };
    expect(fits(standing, grid, cell)).toBe(true);
    expect(fits({ ...standing, angle: 0 }, grid, cell)).toBe(false);
    expect(fits({ ...square, cx: 503, angle: 0.4 }, grid, cell)).toBe(true);
    expect(fits({ ...square, width: 163, angle: 0.4 }, grid, cell)).toBe(false);
  });

  it("minds the round corners, except those of a pill", () => {
    for (const [options, unit] of [[golden, 40], [grid, cell]] as const) {
      const body = { ...square, height: options === golden ? square.width / PHI : square.height };
      expect(fits({ ...body, radius: 23 }, options, unit)).toBe(false);
      expect(fits({ ...body, radius: unit }, options, unit)).toBe(true);
      expect(fits({ ...body, radius: 1000 }, options, unit)).toBe(true);
    }
  });

  it("puts the corners of a drawn rectangle on the golden scale as well", () => {
    const drawn = { ...upright, width: 214, height: 106, radius: 20 };
    const fitted = onScale(drawn, golden, 40) as AddedRect;
    expect([fitted.width, fitted.height, fitted.radius]).toEqual([214, expect.closeTo(214 / PHI, 9), expect.closeTo(40 / PHI, 9)]);
    // 32 would be nearest, but does not fit in.
    expect((onScale({ ...drawn, width: 100, height: 62, radius: 28 }, golden, 32) as AddedRect).radius).toBeCloseTo(32 / PHI, 9);
  });

  it("moves a shape no further than it has to", () => {
    expect(onScale({ ...circle, cx: 304, cy: 397, r: 52 }, grid, cell)).toMatchObject({ cx: 300, cy: 400, r: 50 });
    expect(onScale({ ...square, cx: 503, cy: 488 }, grid, cell)).toMatchObject({ cx: 500, cy: 490, width: 160, height: 80 });
    expect(onScale({ ...circle, cx: 304 }, golden, 40)).toMatchObject({ cx: 304, cy: 400 });
  });

  it("keeps what is in the middle there", () => {
    const fitted = onScale({ ...square, width: 7.4 * cell, height: 3.3 * cell, cy: 613 }, grid, cell);
    expect(fitted).toMatchObject({ cx: 500, width: 7 * cell, height: 3.5 * cell });
  });

  it("keeps a pill a pill and a sharp corner sharp", () => {
    expect(onScale({ ...upright, width: 171, height: 88, radius: 44 }, grid, cell)).toMatchObject({ height: 80, radius: 44 });
    expect(cornerRadius(onScale({ ...upright, width: 171, height: 93, radius: 46.5 }, grid, cell) as AddedRect)).toBe(50);
    expect(onScale({ ...upright, width: 171, height: 88 }, grid, cell)).toMatchObject({ radius: 0 });
  });

  it("leaves nothing to do for any shape", () => {
    const random = seeded(11);
    const between = (a: number, b: number) => a + (b - a) * random();
    for (let round = 0; round < 1500; round++) {
      const place = { id: "added-9", op: "add", cx: round % 5 ? between(0, 1000) : 500, cy: between(0, 1000) } as const;
      const [width, height] = [between(2, 700), between(2, round % 3 ? 700 : 30)];
      const angle = [0, Math.PI / 2, Math.PI, -Math.PI / 2, between(-3, 3)][round % 5];
      const shape: AddedShape =
        round % 4 === 0 ? { ...place, kind: "circle", r: between(2, 400) } : { ...place, kind: "rect", width, height, angle, radius: round % 7 ? between(0, Math.min(width, height)) : 0 };
      for (const options of [golden, { ...golden, halfSteps: true }, grid, { ...grid, divisions: 8 }, { ...grid, divisions: 24 }]) {
        const unit = options.system === "grid" ? ARTWORK_SIZE / options.divisions : between(5, 90);
        const snapped = onScale(shape, options, unit);
        expect(fits(snapped, options, unit)).toBe(true);
        if (options.system === "grid") expect(Math.hypot(snapped.cx - shape.cx, snapped.cy - shape.cy)).toBeLessThan(0.37 * unit);
        // Doing it twice changes nothing that shows.
        const again = onScale(snapped, options, unit);
        for (const [key, v] of Object.entries(snapped)) expect(again[key as keyof AddedShape]).toEqual(typeof v === "number" ? expect.closeTo(v, 1) : v);
      }
    }
  });

  it("has nothing to do without a scale", () => {
    expect(fits(rect, DEFAULT_PROPORTIONS, 0)).toBe(true);
    expect(fits(circle, golden, 0)).toBe(true);
  });
});

describe("a circle of the logo", () => {
  const traced: CircleShape = { id: "c1", kind: "circle", cx: 507, cy: 488, r: 51 };

  it("goes to the nearest step, and on the grid to the nearest place", () => {
    expect(circleOnScale(traced, grid, cell)).toEqual({ r: 50, cx: 510, cy: 490 });
    expect(circleOnScale(traced, golden, 50)).toEqual({ r: expect.closeTo(50, 9) });
    expect(circleOnScale(traced, DEFAULT_PROPORTIONS, 0)).toEqual({ r: 51 });
  });

  it("fits when both are there, give or take what tracing leaves", () => {
    expect(circleFits(traced, grid, cell)).toBe(false);
    expect(circleFits({ ...traced, r: 50 }, grid, cell)).toBe(false);
    expect(circleFits({ ...traced, ...circleOnScale(traced, grid, cell) }, grid, cell)).toBe(true);
    expect(circleFits({ ...traced, cx: 510.3, cy: 490, r: 50.2 }, grid, cell)).toBe(true);
    expect(circleFits(traced, golden, 50)).toBe(false);
    expect(circleFits({ ...traced, r: 50.2 }, golden, 50)).toBe(true);
    expect(circleFits(traced, DEFAULT_PROPORTIONS, 0)).toBe(true);
  });
});
