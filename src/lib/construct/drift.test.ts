import { describe, expect, it } from "vitest";
import { drift } from "./drift";
import { ringWithDot } from "./fixtures";
import { sampleLoop } from "./path";
import type { LogoModel, TraceResult } from "./types";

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

  it("does not claim more than the upload's pixels can show", () => {
    expect(drift(traceOf(model, 0, 12), model)).toBe(6);
  });
});
