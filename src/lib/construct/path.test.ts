import { describe, expect, it } from "vitest";

import { addedLoop, type AddedShape } from "./combine";
import { arcSpan, dist, TAU } from "./geometry";
import { layerPath, loopPath, sampleLoop } from "./path";
import { seeded } from "./test-raster";
import type { CircleShape, LogoModel, Loop, ModelLayer, Pt } from "./types";

const modelOf = (c: CircleShape): LogoModel => ({ shapes: { [c.id]: c }, layers: [], mirrorX: null, pairs: [] });

/** Centre and extent of every arc in a path, worked out from its ends and radius as a browser does. */
function arcsIn(d: string) {
  const [start, ...rest] = d.replace(/^M|Z$/g, "").split("A");
  let from: Pt = { x: Number(start.split(" ")[0]), y: Number(start.split(" ")[1]) };
  return rest.map((part) => {
    const [r, , , large, sweep, x, y] = part.split(" ").map(Number);
    const half = Math.hypot(x - from.x, y - from.y) / 2;
    const radius = Math.max(r, half);
    const off = (Math.sqrt(radius ** 2 - half ** 2) * (large === sweep ? -1 : 1)) / (2 * half);
    const centre = { x: (from.x + x) / 2 - (y - from.y) * off, y: (from.y + y) / 2 + (x - from.x) * off };
    from = { x, y };
    return { centre, radius, turn: 2 * Math.asin(Math.min(1, half / radius)) };
  });
}

describe("arcs in SVG paths", () => {
  const random = seeded(3);
  const some = (): CircleShape => ({ id: "c", kind: "circle", cx: 400 + random() * 200, cy: 400 + random() * 200, r: 20 + random() * 300 });

  it("full circles are as high as they are wide", () => {
    for (let k = 0; k < 2000; k++) {
      const c = some();
      const loop: Loop = { id: "l", closed: true, segments: [{ shape: "c", dir: random() < 0.5 ? 1 : -1 }], joints: [] };
      const arcs = arcsIn(loopPath(modelOf(c), loop));
      expect(arcs.reduce((sum, a) => sum + a.turn, 0)).toBeCloseTo(TAU, 3);
      for (const { centre, radius } of arcs) {
        expect(Math.hypot(centre.x - c.cx, centre.y - c.cy), JSON.stringify(c)).toBeLessThan(0.003);
        expect(Math.abs(radius - c.r)).toBeLessThan(0.001);
      }
    }
  });

  it("arcs of any length stay on their circle", () => {
    for (let k = 0; k < 2000; k++) {
      const c = some();
      const dir = random() < 0.5 ? 1 : -1;
      const a = random() * TAU;
      const span = k % 2 === 0 ? Math.PI * (0.9 + 0.2 * random()) : TAU - 10 ** (-3 * random());
      const at = (angle: number): Pt => ({ x: c.cx + c.r * Math.cos(angle), y: c.cy + c.r * Math.sin(angle) });
      const loop: Loop = { id: "l", closed: false, segments: [{ shape: "c", dir }], joints: [], start: at(a), end: at(a + dir * span) };
      const arcs = arcsIn(loopPath(modelOf(c), loop));
      expect(arcs.reduce((sum, arc) => sum + arc.turn, 0)).toBeCloseTo(span, 3);
      for (const { centre } of arcs) expect(Math.hypot(centre.x - c.cx, centre.y - c.cy), JSON.stringify({ c, span })).toBeLessThan(0.003);
    }
  });
});

describe("pen lines that turn tighter than the pen", () => {
  const PEN = 17.2;
  const model = (shape: AddedShape): LogoModel => {
    const { shapes, loop } = addedLoop(shape);
    const layer: ModelLayer = { id: "pen", color: "#111111", mode: "stroke", strokeWidth: PEN, loops: [loop] };
    return { shapes: Object.fromEntries(shapes.map((s) => [s.id, s])), layers: [layer], mirrorX: null, pairs: [] };
  };
  const circle = (r: number): AddedShape => ({ id: "c", kind: "circle", op: "add", cx: 50, cy: 50, r });
  const rect = (width: number, height: number, radius: number): AddedShape => ({ id: "r", kind: "rect", op: "add", cx: 50, cy: 50, width, height, radius, angle: 0.3 });

  /**
   * The outlines a renderer fills for a stroked path, by the non-zero rule: both sides of every
   * subpath, with a half circle on the ends of an open one. For smooth paths, where joins do not matter.
   */
  function strokeOutlines(d: string): Pt[][] {
    return d.split("M").slice(1).flatMap((part) => {
      const closed = part.endsWith("Z");
      const steps = part.replace("Z", "").split(/(?=[AL])/);
      const beside: [left: Pt, right: Pt][] = [];
      let p: Pt = { x: Number(steps[0].split(" ")[0]), y: Number(steps[0].split(" ")[1]) };
      let heading = 0;
      const first: number[] = [];
      const put = (at: Pt, angle: number) => {
        const [nx, ny] = [(-Math.sin(angle) * PEN) / 2, (Math.cos(angle) * PEN) / 2];
        beside.push([{ x: at.x + nx, y: at.y + ny }, { x: at.x - nx, y: at.y - ny }]);
        first.push(angle);
        heading = angle;
      };
      for (const step of steps.slice(1)) {
        const values = step.slice(1).split(" ").map(Number);
        const to = { x: values[values.length - 2], y: values[values.length - 1] };
        if (step[0] === "L") {
          const angle = Math.atan2(to.y - p.y, to.x - p.x);
          put(p, angle);
          put(to, angle);
        } else {
          const [r, , , , sweep] = values;
          const half = dist(p, to) / 2;
          const off = (Math.sqrt(Math.max(0, r * r - half * half)) * (sweep ? 1 : -1)) / (2 * half);
          const c: CircleShape = { id: "", kind: "circle", cx: (p.x + to.x) / 2 - (to.y - p.y) * off, cy: (p.y + to.y) / 2 + (to.x - p.x) * off, r };
          const dir = sweep ? 1 : -1;
          const a0 = Math.atan2(p.y - c.cy, p.x - c.cx);
          const span = arcSpan(c, dir, p, to);
          for (let k = 0; k <= 24; k++) {
            const a = a0 + (dir * span * k) / 24;
            put({ x: c.cx + r * Math.cos(a), y: c.cy + r * Math.sin(a) }, a + (dir * Math.PI) / 2);
          }
        }
        p = to;
      }
      const left = beside.map(([l]) => l);
      const right = beside.map(([, r]) => r).reverse();
      if (closed) return [left, right];
      const cap = (l: Pt, r: Pt, angle: number) =>
        Array.from({ length: 24 }, (_, k) => {
          const a = angle + Math.PI / 2 - (Math.PI * (k + 1)) / 25;
          return { x: (l.x + r.x) / 2 + (Math.cos(a) * PEN) / 2, y: (l.y + r.y) / 2 + (Math.sin(a) * PEN) / 2 };
        });
      return [[...left, ...cap(left[left.length - 1], right[0], heading), ...right, ...cap(right[right.length - 1], left[0], first[0] + Math.PI)]];
    });
  }

  const painted = (outlines: Pt[][], p: Pt): boolean => {
    let turns = 0;
    for (const points of outlines) {
      points.forEach((a, i) => {
        const b = points[(i + 1) % points.length];
        if (a.y > p.y === b.y > p.y || p.x > a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x)) return;
        turns += b.y > a.y ? 1 : -1;
      });
    }
    return turns !== 0;
  };

  it("are painted wherever the pen goes and nowhere else", () => {
    const shapes = [
      ...[1, 3.378, 4, 8, 8.7, 12].map(circle),
      ...[[6, 6], [8, 6], [12, 10], [16, 16], [16, 6], [30, 6], [24, 14], [17, 40]].flatMap(([w, h]) => [1, 2.5, 999].map((radius) => rect(w, h, radius))),
    ];
    for (const shape of shapes) {
      const drawn = model(shape);
      const outlines = strokeOutlines(layerPath(drawn, drawn.layers[0]));
      const middle = sampleLoop(drawn, drawn.layers[0].loops[0], 0.4);
      for (let y = 20.3; y < 80; y += 1.7) {
        for (let x = 20.3; x < 80; x += 1.7) {
          const away = Math.min(...middle.map((m) => dist(m, { x, y })));
          if (Math.abs(away - PEN / 2) > 0.1) expect(painted(outlines, { x, y }), JSON.stringify({ shape, x, y })).toBe(away < PEN / 2);
        }
      }
    }
  });

  it("stay in one piece where the lines next to the bend cover it", () => {
    const pieces = (shape: AddedShape) => layerPath(model(shape), model(shape).layers[0]).split("M").length - 1;
    expect([circle(4), circle(12), rect(60, 40, 5)].map(pieces)).toEqual([1, 1, 1]);
  });

  it("closes only circles that have a hole", () => {
    const path = (r: number) => layerPath(model(circle(r)), model(circle(r)).layers[0]);
    expect(path(12)).toMatch(/Z$/);
    expect(path(8.5)).not.toMatch(/Z/);
    const filled = model(circle(4));
    expect(layerPath(filled, { ...filled.layers[0], mode: "fill", strokeWidth: 0 })).toMatch(/Z$/);
  });
});
