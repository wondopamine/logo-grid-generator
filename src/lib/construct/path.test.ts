import { describe, expect, it } from "vitest";

import { TAU } from "./geometry";
import { loopPath } from "./path";
import { seeded } from "./test-raster";
import type { CircleShape, LogoModel, Loop, Pt } from "./types";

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
