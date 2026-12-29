import { describe, expect, it } from "vitest";
import { ringWithDot, roundedSquare } from "./fixtures";
import { dist } from "./geometry";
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
});
