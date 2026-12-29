import { describe, expect, it } from "vitest";
import { drift, shift } from "./drift";
import { lineS, ringWithDot } from "./fixtures";
import { sampleLoop } from "./path";
import { ARTWORK_SIZE, type LineShape, type LogoModel, type Loop, type TraceResult } from "./types";

/** A perfect tracing of `model`, moved sideways by `dx`. */
function traceOf(model: LogoModel, dx = 0, pixelSize = 0): TraceResult {
  return {
    layers: model.layers.map((layer) => ({
      ...layer,
      paths: layer.loops.map((loop) => ({
        points: sampleLoop(model, loop, 1).map((p) => ({ x: p.x + dx, y: p.y })),
        closed: loop.closed,
      })),
    })),
    pixelSize,
  } as unknown as TraceResult;
}

/** A rectangle, from its corner at `x`, `y`. */
interface Bar {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Filled rectangles in one layer. One inside another is a hole. */
function bars(list: Bar[]): LogoModel {
  const shapes: Record<string, LineShape> = {};
  const loops = list.map(({ x, y, width, height }, k): Loop => {
    const line = (side: string, angle: number, offset: number) => {
      const id = `${k}-${side}`;
      shapes[id] = { id, kind: "line", angle, offset };
      return id;
    };
    const corner = (cx: number, cy: number) => ({ kind: "corner" as const, x: cx, y: cy });
    return {
      id: `${k}`,
      closed: true,
      // A line of angle 0 runs down when travelled forwards, one of a quarter turn runs left.
      segments: [
        { shape: line("top", Math.PI / 2, y), dir: -1 },
        { shape: line("right", 0, x + width), dir: 1 },
        { shape: line("bottom", Math.PI / 2, y + height), dir: 1 },
        { shape: line("left", 0, x), dir: -1 },
      ],
      joints: [corner(x + width, y), corner(x + width, y + height), corner(x, y + height), corner(x, y)],
    };
  });
  return { shapes, mirrorX: null, pairs: [], layers: [{ id: "layer-0", color: "#111111", mode: "fill", strokeWidth: 0, loops }] };
}

describe("drift", () => {
  const model = ringWithDot();

  it("is nothing for a drawing that matches its upload", () => {
    expect(drift(traceOf(model), model)).toBeLessThan(0.05);
  });

  it("measures how far the outline has moved", () => {
    expect(drift(traceOf(model, 7), model)).toBeCloseTo(7, 0);
  });

  it("notices a part that is missing from either side", () => {
    const [layer] = model.layers;
    const partial = { ...model, layers: [{ ...layer, loops: layer.loops.slice(0, 1) }] };
    expect(drift(traceOf(model), partial)).toBeGreaterThan(20);
    expect(drift(traceOf(partial), model)).toBeGreaterThan(20);
  });

  describe("on thin parts", () => {
    const stem = (width: number): Bar => ({ x: 500 - width / 2, y: 200, width, height: 600 });
    const foot: Bar = { x: 300, y: 820, width: 400, height: 60 };

    it.each([2, 6, 12])("measures a stem %i units wide like anything else", (width) => {
      const model = bars([stem(width), foot]);
      expect(drift(traceOf(model), model)).toBeLessThan(0.05);
      expect(drift(traceOf(model, 1.5), model)).toBeCloseTo(1.5, 1);
      expect(drift(traceOf(bars([stem(width + 3), foot])), model)).toBeCloseTo(1.5, 1);
    });

    it.each([2, 6, 12])("notices that a stem %i units wide is gone or has no width left", (width) => {
      const upload = traceOf(bars([stem(width), foot]));
      expect(drift(upload, bars([foot]))).toBeGreaterThan(500);
      expect(drift(upload, bars([stem(0), foot]))).toBeGreaterThan(500);
      // Nor may the drawing have one that the upload has not.
      expect(drift(traceOf(bars([foot])), bars([stem(width), foot]))).toBeGreaterThan(500);
    });

    it("notices one missing from a stack of thin bars", () => {
      const stack = [0, 1, 2].map((k): Bar => ({ x: 300, y: 400 + 7 * k, width: 400, height: 4 }));
      expect(drift(traceOf(bars(stack)), bars(stack.slice(0, 2)))).toBeGreaterThanOrEqual(7);
    });

    it("notices a thin slot that has been filled in", () => {
      const plate: Bar = { x: 200, y: 300, width: 600, height: 400 };
      const slot: Bar = { x: 300, y: 498, width: 400, height: 4 };
      const upload = traceOf(bars([plate, slot]));
      expect(drift(upload, bars([plate, slot]))).toBeLessThan(0.05);
      expect(drift(upload, bars([plate]))).toBeGreaterThan(150);
      expect(drift(upload, bars([plate, { ...slot, y: 500, height: 0 }]))).toBeGreaterThan(150);
    });

    it("is the size of the logo when nothing of it is left", () => {
      const upload = traceOf(bars([stem(4)]));
      expect(drift(upload, bars([stem(0)]))).toBe(ARTWORK_SIZE);
      expect(drift(upload, bars([]))).toBe(ARTWORK_SIZE);
    });
  });

  it("does not take a part of another colour for the one that is missing", () => {
    const [whole] = bars([{ x: 300, y: 300, width: 200, height: 200 }]).layers;
    const model = bars([{ x: 300, y: 300, width: 200, height: 200 }]);
    const two = { ...model, layers: [whole, { ...whole, id: "layer-1", color: "#ff0000" }] };
    expect(drift(traceOf(two), two)).toBeLessThan(0.05);
    expect(drift(traceOf(two), { ...two, layers: [whole, { ...two.layers[1], loops: [] }] })).toBeGreaterThan(100);
  });

  it("measures against the upload as it was before mirroring", () => {
    const before = traceOf(bars([{ x: 300, y: 300, width: 400, height: 400 }, { x: 600, y: 200, width: 60, height: 40 }]));
    const mirrored = bars([{ x: 300, y: 300, width: 400, height: 400 }]);
    expect(drift({ ...traceOf(mirrored), source: before.layers }, mirrored)).toBeGreaterThan(50);
  });

  it("compares layers by name, because mirroring can remove one altogether", () => {
    const model = bars([{ x: 300, y: 300, width: 200, height: 200 }]);
    const [whole] = model.layers;
    const gone = traceOf(bars([{ x: 600, y: 300, width: 100, height: 100 }])).layers[0];
    const top = { ...model, layers: [{ ...whole, id: "layer-1" }] };
    const trace = traceOf(top);
    expect(drift({ ...trace, source: trace.layers }, top)).toBeLessThan(0.05);
    expect(drift({ ...trace, source: [gone, ...trace.layers] }, top)).toBe(ARTWORK_SIZE);
  });

  it("counts what a line has gained or lost in width", () => {
    const line = lineS();
    const thicker = { ...line, layers: line.layers.map((l) => ({ ...l, strokeWidth: l.strokeWidth + 30 })) };
    expect(drift(traceOf(line), line)).toBeLessThan(0.1);
    expect(drift(traceOf(line), thicker)).toBeCloseTo(15, 0);
    expect(drift(traceOf(thicker), line)).toBeCloseTo(15, 0);
  });

  it("does not claim more than the upload's pixels can show", () => {
    expect(drift(traceOf(model, 0, 12), model)).toBe(6);
  });
});

describe("shift", () => {
  const before = bars([{ x: 200, y: 200, width: 300, height: 100 }]);

  it("is nothing for an outline that stayed where it was", () => {
    expect(shift(before, before)).toBe(0);
    expect(shift(before, structuredClone(before))).toBe(0);
    expect(shift(lineS(), structuredClone(lineS()))).toBe(0);
  });

  it("is how far an edge moved, however little", () => {
    for (const by of [0.1, 4, 25]) expect(shift(before, bars([{ x: 200, y: 200, width: 300 + by, height: 100 }]))).toBeCloseTo(by, 6);
    expect(shift(bars([{ x: 200, y: 200, width: 325, height: 100 }]), before)).toBeCloseTo(25, 6);
  });

  it("counts half of what a line got thicker", () => {
    const thick = structuredClone(lineS());
    thick.layers[0].strokeWidth += 10;
    expect(shift(lineS(), thick)).toBeCloseTo(5, 6);
  });
});
