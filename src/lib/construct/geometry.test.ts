import { describe, expect, it } from "vitest";

import { lineS, ringWithDot, roundedSquare } from "./fixtures";
import { contactPoint, dist, intersect, refreshJoints, smoothGap, tangentAt } from "./geometry";
import { layerPath, modelBounds, sampleLoop, shapeLengths } from "./path";
import type { LogoModel } from "./types";

const every = (model: LogoModel, check: (i: number, loop: LogoModel["layers"][0]["loops"][0]) => void) =>
  model.layers.forEach((l) => l.loops.forEach((loop) => loop.joints.forEach((_, i) => check(i, loop))));

describe("smooth joints", () => {
  it.each([
    ["rounded square", roundedSquare()],
    ["S line", lineS()],
  ])("%s: gap is zero, contact is the joint, travel directions agree", (_, model) => {
    every(model, (i, loop) => {
      const a = loop.segments[i];
      const b = loop.segments[(i + 1) % loop.segments.length];
      const [sa, sb] = [model.shapes[a.shape], model.shapes[b.shape]];
      expect(smoothGap(sa, a.dir, sb, b.dir)).toBeCloseTo(0, 9);
      const p = contactPoint(sa, a.dir, sb, b.dir)!;
      expect(dist(p, loop.joints[i])).toBeLessThan(1e-9);
      const [ta, tb] = [tangentAt(sa, a.dir, p), tangentAt(sb, b.dir, p)];
      expect(ta.x * tb.x + ta.y * tb.y).toBeCloseTo(1, 9);
    });
  });
});

describe("refreshJoints", () => {
  it("leaves a consistent model where it is", () => {
    for (const model of [ringWithDot(), roundedSquare(), lineS()]) {
      const next = refreshJoints(model);
      every(next, (i, loop) => {
        const before = model.layers[0].loops.find((l) => l.id === loop.id)!.joints[i];
        expect(dist(loop.joints[i], before)).toBeLessThan(1e-9);
      });
    }
  });

  it("follows a crossing when its circle moves", () => {
    const model = ringWithDot();
    const dot = { ...model.shapes.dot, cx: 700 } as (typeof model.shapes)["dot"];
    const next = refreshJoints({ ...model, shapes: { ...model.shapes, dot } });
    const joint = next.layers[0].loops[0].joints[0];
    expect(intersect(next.shapes.outer, dot).some((p) => dist(p, joint) < 1e-9)).toBe(true);
    expect(dist(joint, model.layers[0].loops[0].joints[0])).toBeLessThan(40);
  });
});

describe("paths", () => {
  it("emits only true arcs and lines, closed", () => {
    expect(layerPath(roundedSquare(), roundedSquare().layers[0])).toMatch(/^M[\d. -]+(?:[LA][\d. -]+)+Z$/);
    expect(layerPath(lineS(), lineS().layers[0])).not.toContain("Z");
  });

  it("samples stay on the outline and close up", () => {
    const model = roundedSquare(300, 110);
    const points = sampleLoop(model, model.layers[0].loops[0], 2);
    points.forEach((p, i) => expect(dist(p, points[(i + 1) % points.length])).toBeLessThan(2.01));
    const perimeter = points.reduce((sum, p, i) => sum + dist(p, points[(i + 1) % points.length]), 0);
    expect(perimeter).toBeCloseTo(4 * (600 - 220) + 2 * Math.PI * 110, 0);
  });

  it("goes the long way round the ring, not across the dot", () => {
    const model = ringWithDot();
    const lengths = shapeLengths(model);
    expect(lengths.outer).toBeGreaterThan(300 * Math.PI * 1.5);
    expect(lengths.inner).toBeGreaterThan((300 / 1.618) * Math.PI * 1.4);
    expect(lengths.dot).toBeLessThan(2 * Math.PI * 114.6);
  });

  it("measures bounds from arcs actually drawn", () => {
    const b = modelBounds(roundedSquare(300, 110));
    expect([b.x, b.y, b.width, b.height].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([200, 200, 600, 600]);
    const s = modelBounds(lineS());
    expect(s.y).toBeCloseTo(180, 6);
    expect(s.height).toBeCloseTo(640, 6);
  });
});
