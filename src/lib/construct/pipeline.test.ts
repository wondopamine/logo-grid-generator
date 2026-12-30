import { beforeAll, describe, expect, it } from "vitest";
import { combineShapes, type AddedShape } from "./combine";
import { drift } from "./drift";
import { buildLogoSvg } from "./export-svg";
import { lineS, ringWithDot, roundedSquare } from "./fixtures";
import { dist } from "./geometry";
import { buildGuides, DEFAULT_GUIDES } from "./guides";
import { adoptEdit, dropEdits, isEdited, relabel, runPipeline, type PipelineOptions, type PipelineRun } from "./pipeline";
import { DEFAULT_PROPORTIONS } from "./proportions";
import { editShape } from "./solver";
import { rasterize, sketch, strokePolyline } from "./test-raster";
import { defaultStyle } from "./themes";
import { DEFAULT_TRACE_OPTIONS } from "./trace";
import { ARTWORK_SIZE, PHI, TraceError, type CircleShape, type LogoModel, type ProportionSystem, type RasterImage, type TraceOptions } from "./types";

const image = rasterize(ringWithDot(), 600);
const options: PipelineOptions = { trace: DEFAULT_TRACE_OPTIONS, detail: null, proportions: DEFAULT_PROPORTIONS };

const circles = (model: LogoModel) =>
  Object.values(model.shapes)
    .filter((s): s is CircleShape => s.kind === "circle")
    .sort((a, b) => b.r - a.r);

/** Radii as shares of the largest one, which do not depend on how the artwork was scaled. */
const ratios = (model: LogoModel) => circles(model).map((c) => c.r / circles(model)[0].r);

let first: PipelineRun;
beforeAll(() => {
  first = runPipeline(image, options);
});

describe("runPipeline", () => {
  it("rebuilds the circles a logo was drawn with", () => {
    const [ring, hole, dot] = ratios(first.model);
    expect(ring).toBe(1);
    expect(hole).toBeCloseTo(0.618, 2);
    expect(dot).toBeCloseTo(0.382, 2);
  });

  it("does not trace again when only the detail changes", () => {
    const next = runPipeline(image, { ...options, detail: 0.2 }, first);
    expect(next.trace).toBe(first.trace);
    expect(next.detail).toBe(0.2);
  });

  it("does not fit again when only the proportions change", () => {
    const next = runPipeline(image, { ...options, proportions: { ...DEFAULT_PROPORTIONS, system: "golden" } }, first);
    expect(next.trace).toBe(first.trace);
    expect(next.fit).toBe(first.fit);
    expect(next.report.onScale).toBeGreaterThanOrEqual(3);
  });

  it("starts over for another image", () => {
    expect(runPipeline({ ...image }, options, first).trace).not.toBe(first.trace);
  });

  it("reports an empty image as a TraceError", () => {
    const blank = { width: 200, height: 200, data: new Uint8ClampedArray(200 * 200 * 4).fill(255) };
    expect(() => runPipeline(blank, options)).toThrow(TraceError);
  });
});

describe("going back to a setting", () => {
  it("costs nothing, whatever was tried in between", () => {
    const upload = { ...image };
    const start = runPipeline(upload, options);
    const outline = runPipeline(upload, { ...options, trace: { ...options.trace, kind: "line" } }, start);
    const coarse = runPipeline(upload, { ...options, detail: 0.2 }, outline);
    const back = runPipeline(upload, options, coarse);
    expect(coarse.trace).toBe(start.trace);
    expect(back.trace).toBe(start.trace);
    expect(back.fit).toBe(start.fit);
    expect(runPipeline(upload, options).fit).toBe(start.fit);
  });

  it("tells emptied areas apart", () => {
    const upload = { ...image };
    const filling = (regionFill: Record<string, boolean>) => runPipeline(upload, { ...options, trace: { ...options.trace, regionFill } }).trace;
    const emptied = filling({ a: false });
    expect(filling({ a: true })).not.toBe(emptied);
    expect(filling({})).not.toBe(emptied);
    expect(filling({ a: false })).toBe(emptied);
  });

  it("tells the halves apart that a mirrored logo can be made of", () => {
    const upload = { ...image };
    const mirrored = (mirror: TraceOptions["mirror"], previous?: PipelineRun) => runPipeline(upload, { ...options, trace: { ...options.trace, mirror } }, previous);
    const left = mirrored("on");
    const right = mirrored("right", left);
    expect(left.trace.mirror).toMatchObject({ reflected: true, kept: "left" });
    expect(right.trace.mirror).toMatchObject({ reflected: true, kept: "right" });
    expect(mirrored("on", right).trace).toBe(left.trace);
    expect(mirrored("right").trace).toBe(right.trace);
  });

  it("remembers the last few results only", () => {
    const upload = { ...image };
    const start = runPipeline(upload, options);
    for (let i = 0; i < 12; i++) runPipeline(upload, { ...options, detail: i / 100 });
    const back = runPipeline(upload, options);
    expect(back.trace).toBe(start.trace);
    expect(back.fit).not.toBe(start.fit);
  });
});

describe("pen width", () => {
  const upload = sketch(lineS(), { size: 500 });
  const golden: PipelineOptions = { ...options, proportions: { ...DEFAULT_PROPORTIONS, system: "golden" } };
  const widths = (model: LogoModel) => model.layers.map((l) => l.strokeWidth);
  let plain: PipelineRun;
  beforeAll(() => {
    plain = runPipeline(upload, options);
  });

  it("replaces the traced one everywhere, without tracing or fitting again", () => {
    expect(plain.trace.kind).toBe("line");
    const run = runPipeline(upload, { ...options, penWidth: 30 }, plain);
    expect(run.trace).toBe(plain.trace);
    expect(run.fit.model.shapes).toBe(plain.fit.model.shapes);
    for (const model of [run.model, run.base.model, run.fit.model]) expect(widths(model)).toEqual([30]);
    expect(isEdited(run)).toBe(false);
    expect(widths(plain.model)).toEqual(widths(plain.fit.model));
    expect(widths(runPipeline(upload, { ...options, penWidth: 30 }).model)).toEqual([30]);
  });

  it("goes back to the traced one", () => {
    const run = runPipeline(upload, { ...options, penWidth: 30 }, plain);
    const back = runPipeline(upload, { ...options, penWidth: null }, run);
    expect(back.model).toEqual(plain.model);
    expect(back.fit).toEqual(plain.fit);
    expect(isEdited(back)).toBe(false);
  });

  it("is exactly what was asked for in a proportion system too", () => {
    const scaled = runPipeline(upload, golden, plain);
    const run = runPipeline(upload, { ...golden, penWidth: 31.7 }, scaled);
    expect(widths(run.model)).toEqual([31.7]);
    expect(run.model.shapes).toEqual(scaled.model.shapes);
    expect(widths(dropEdits(run).model)).toEqual([31.7]);
    expect(widths(relabel(run, run.model).model)).toEqual([31.7]);
    const softer = { ...golden, penWidth: 31.7, proportions: { ...golden.proportions, strength: 0.4 } };
    expect(widths(runPipeline(upload, softer, run).model)).toEqual([31.7]);
    expect(runPipeline(upload, golden, run).model).toEqual(scaled.model);
  });

  it("changes without touching what was edited by hand", () => {
    const scaled = runPipeline(upload, { ...golden, penWidth: 30 }, plain);
    const [circle] = circles(scaled.model);
    const edited = adoptEdit(scaled, editShape(scaled.model, circle.id, { r: circle.r * 1.05 }).model);
    expect(widths(edited.base.model)).toEqual([30]);
    const thinner = runPipeline(upload, { ...golden, penWidth: 12 }, edited);
    expect(isEdited(thinner)).toBe(true);
    expect(thinner.model.shapes).toEqual(edited.model.shapes);
    for (const model of [thinner.model, thinner.base.model, thinner.fit.model]) expect(widths(model)).toEqual([12]);
    expect(widths(dropEdits(thinner).model)).toEqual([12]);
    const asTraced = runPipeline(upload, golden, thinner);
    expect(asTraced.model.shapes).toEqual(edited.model.shapes);
    expect(widths(asTraced.model)).toEqual(widths(runPipeline(upload, golden, plain).model));
  });

  it("means nothing to filled shapes", () => {
    expect(runPipeline(image, { ...options, penWidth: 30 }, first).model).toEqual(first.model);
  });
});

describe("a pen line with a solid dot", () => {
  const upload = sketch(lineS(), { size: 500 });
  strokePolyline(upload, [{ x: 420, y: 90 }, { x: 420, y: 90 }], false, 24, [44, 44, 50]);
  let run: PipelineRun;
  beforeAll(() => {
    run = runPipeline(upload, options);
  });
  const modes = (model: LogoModel) => model.layers.map((l) => l.mode);

  it("has the dot as a filled circle on top of the line, in the same colour", () => {
    expect(run.trace.kind).toBe("line");
    expect(modes(run.model)).toEqual(["stroke", "fill"]);
    expect(run.model.layers[1].color).toBe(run.model.layers[0].color);
    expect(run.model.layers[1].loops).toMatchObject([{ closed: true, segments: [{}] }]);
    expect(drift(run.trace, run.model)).toBeLessThan(8);
  });

  it("takes a pen width for the line alone", () => {
    const thick = runPipeline(upload, { ...options, penWidth: 40 }, run);
    expect(thick.model.layers.map((l) => l.strokeWidth)).toEqual([40, 0]);
    expect(thick.model.layers[1].loops).toEqual(run.model.layers[1].loops);
  });

  it.each(["none", "golden", "grid"] as const)("exports both in this system: %s", (system) => {
    const { model, report } = runPipeline(upload, { ...options, proportions: { ...DEFAULT_PROPORTIONS, system } }, run);
    expect(modes(model)).toEqual(["stroke", "fill"]);
    if (system !== "none") expect(report.onScale).toBe(report.total);
    const style = defaultStyle(model.layers.map((l) => l.color), "solid");
    const guides = buildGuides({ model, settings: DEFAULT_GUIDES, custom: [], hidden: new Set(), proportions: { ...DEFAULT_PROPORTIONS, system }, report });
    const paths = [...buildLogoSvg({ model, guides, style, content: "logo", crop: "artboard" }).matchAll(/<path id="logo[^>]*>/g)].map(([tag]) => /fill="none"/.test(tag));
    expect(paths).toEqual([true, false]);
  });

  it("can be cut into and added to like any logo", () => {
    const { cx, cy } = run.model.shapes[run.model.layers[1].loops[0].segments[0].shape] as CircleShape;
    const circle = (op: "add" | "cut", r: number): AddedShape => ({ id: op, kind: "circle", op, cx, cy, r });
    expect(combineShapes(run.model, [circle("cut", 60)], { strokes: "centre" }).layers.flatMap((l) => (l.mode === "fill" ? l.loops : []))).toEqual([]);
    const grown = combineShapes(run.model, [circle("add", 60)], { strokes: "centre" });
    expect(modes(grown)).toEqual(["stroke", "fill"]);
    expect(grown.layers[1].loops).toHaveLength(1);
  });
});

describe("hand edits", () => {
  it("are kept however long ago the upload was read", () => {
    const upload = { ...image };
    const start = runPipeline(upload, options);
    const edited = adoptEdit(start, start.model);
    for (let i = 0; i < 10; i++) runPipeline(upload, { ...options, trace: { ...options.trace, regionFill: { [i]: true } } });
    const next = runPipeline(upload, { ...options, proportions: { ...DEFAULT_PROPORTIONS, system: "golden" } }, edited);
    expect(next.trace).toBe(start.trace);
    expect(isEdited(next)).toBe(true);
  });

  const edit = (run: PipelineRun, r: number) => {
    const dot = circles(run.model).at(-1)!;
    const result = editShape(run.model, dot.id, { r });
    expect(result.ok).toBe(true);
    return { id: dot.id, run: adoptEdit(run, result.model) };
  };

  it("survive a change of proportion system", () => {
    const before = circles(first.model).at(-1)!.r;
    const { id, run } = edit(first, before * 1.25);
    expect(isEdited(run)).toBe(true);
    const golden = runPipeline(image, { ...options, proportions: { ...DEFAULT_PROPORTIONS, system: "golden", strength: 0 } }, run);
    const back = runPipeline(image, options, golden);
    expect((back.model.shapes[id] as CircleShape).r).toBeCloseTo(before * 1.25, 1);
  });

  it("are dropped by a new detail and by a reset", () => {
    const { run } = edit(first, circles(first.model).at(-1)!.r * 1.25);
    expect(isEdited(runPipeline(image, { ...options, detail: 0.3 }, run))).toBe(false);
    const reset = dropEdits(run);
    expect(isEdited(reset)).toBe(false);
    expect(ratios(reset.model)).toEqual(ratios(first.model));
  });
});

describe("from pixels to a finished SVG", () => {
  const cases = {
    ring: rasterize(ringWithDot(), 900, "#ffffff"),
    square: rasterize(roundedSquare(), 900),
    ringSketch: sketch(ringWithDot(), { size: 900 }),
    lineSketch: sketch(lineS(), { size: 900 }),
  };
  const MODULE = ARTWORK_SIZE / DEFAULT_PROPORTIONS.divisions;

  const drawn = new Map<RasterImage, PipelineRun>();
  const build = (upload: RasterImage, system: ProportionSystem) => {
    const run = drawn.get(upload) ?? runPipeline(upload, options);
    drawn.set(upload, run);
    return runPipeline(upload, { ...options, proportions: { ...DEFAULT_PROPORTIONS, system } }, run);
  };

  const svgOf = ({ model, options: { proportions }, report }: PipelineRun, content: "logo" | "both" = "logo") =>
    buildLogoSvg({
      model,
      guides: buildGuides({ model, settings: DEFAULT_GUIDES, custom: [], hidden: new Set(), proportions, report }),
      style: defaultStyle(model.layers.map((l) => l.color), "solid"),
      content,
      crop: "artboard",
    });

  /** Only what the file says: the radii its curves are drawn with. */
  const drawnRadii = (svg: string) => {
    const paths = [...svg.matchAll(/<path id="logo[^>]* d="([^"]+)"/g)].map((m) => m[1]).join("");
    expect(paths).not.toMatch(/[CQSNe]/);
    return [...new Set([...paths.matchAll(/A([\d.]+) \1 /g)].map((m) => Number(m[1])))].sort((a, b) => b - a);
  };

  /** Share of the ink that lands beside `truth`, which is 600 units wide and gets blown up like any upload. */
  const misplaced = (model: LogoModel, truth: LogoModel) => {
    const scale = ARTWORK_SIZE / 600;
    const grown = structuredClone(truth);
    const move = <T extends { x: number; y: number }>(p: T): T => ({ ...p, x: 500 + (p.x - 500) * scale, y: 500 + (p.y - 500) * scale });
    for (const shape of Object.values(grown.shapes)) {
      if (shape.kind === "line") {
        const middle = 500 * (Math.cos(shape.angle) + Math.sin(shape.angle));
        shape.offset = middle + (shape.offset - middle) * scale;
      } else {
        const { x, y } = move({ x: shape.cx, y: shape.cy });
        Object.assign(shape, { cx: x, cy: y, r: shape.r * scale });
      }
    }
    for (const layer of grown.layers) for (const loop of layer.loops) loop.joints = loop.joints.map(move);
    const [a, b] = [model, grown].map((m) => rasterize(m, 500).data);
    let [off, ink] = [0, 0];
    for (let i = 3; i < a.length; i += 4) {
      off += Math.abs(a[i] - b[i]);
      ink += b[i];
    }
    return off / ink;
  };

  it("redraws a clean logo as it is", () => {
    const run = build(cases.ring, "none");
    expect(run.trace.rough).toBe(false);
    expect(misplaced(run.model, ringWithDot())).toBeLessThan(0.005);
    expect(misplaced(build(cases.square, "none").model, roundedSquare())).toBeLessThan(0.005);
    expect(drawnRadii(svgOf(run))).toHaveLength(3);
  });

  it.each(["ring", "ringSketch"] as const)("puts every radius on the golden scale: %s", (name) => {
    const run = build(cases[name], "golden");
    expect(run.report).toMatchObject({ onScale: 3, total: 3 });
    const [ring, hole, dot] = drawnRadii(svgOf(run));
    expect(ring / hole).toBeCloseTo(PHI, 3);
    expect(hole / dot).toBeCloseTo(PHI, 3);
    // A hand that wobbles by 5 units puts about 4% of the ink beside the line. The scale adds next to nothing.
    const asDrawn = misplaced(build(cases[name], "none").model, ringWithDot());
    expect(asDrawn).toBeLessThan(0.05);
    expect(misplaced(run.model, ringWithDot())).toBeLessThan(asDrawn + 0.01);
    for (const label of ["1", "φ", "φ²"]) expect(svgOf(run, "both")).toContain(`>${label}</text>`);
  });

  it("puts radii and straight edges on whole modules", () => {
    const run = build(cases.square, "grid");
    expect(run.report).toMatchObject({ onScale: 4, total: 4 });
    const [radius, ...others] = drawnRadii(svgOf(run));
    expect(others).toEqual([]);
    expect(radius / MODULE).toBeCloseTo(Math.round(radius / MODULE), 3);
    const edges = Object.values(run.model.shapes).filter((s) => s.kind === "line");
    expect(edges).toHaveLength(4);
    for (const { angle, offset } of edges) {
      const fromCentre = offset - 500 * (Math.cos(angle) + Math.sin(angle));
      expect(fromCentre / MODULE).toBeCloseTo(Math.round(fromCentre / MODULE), 6);
    }
  });

  it("turns a wobbly pen line into one open stroke of two tangent circles", () => {
    const run = build(cases.lineSketch, "golden");
    expect(run.trace).toMatchObject({ rough: true, kind: "line" });
    const [layer] = run.model.layers;
    expect(layer).toMatchObject({ mode: "stroke", loops: [{ closed: false, joints: [{ kind: "smooth" }] }] });
    const [a, b] = circles(run.model);
    expect(dist({ x: a.cx, y: a.cy }, { x: b.cx, y: b.cy })).toBeCloseTo(a.r + b.r, 3);
    expect(run.report).toMatchObject({ onScale: 2, total: 2 });
    expect(svgOf(run)).toMatch(/d="M[^MZ]+" fill="none"/);
  });

  it("keeps every outline closed in every system", () => {
    for (const upload of [cases.ring, cases.square, cases.ringSketch]) {
      for (const system of ["none", "golden", "grid"] as const) {
        const { model } = build(upload, system);
        for (const loop of model.layers.flatMap((l) => l.loops)) {
          loop.joints.forEach((joint, i) => {
            const next = loop.segments[(i + 1) % loop.segments.length];
            for (const segment of [loop.segments[i], next]) {
              const shape = model.shapes[segment.shape];
              const off =
                shape.kind === "circle"
                  ? dist(joint, { x: shape.cx, y: shape.cy }) - shape.r
                  : joint.x * Math.cos(shape.angle) + joint.y * Math.sin(shape.angle) - shape.offset;
              expect(Math.abs(off)).toBeLessThan(1e-3);
            }
          });
        }
      }
    }
  });
});
