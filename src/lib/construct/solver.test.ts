import { describe, expect, it } from "vitest";
import { lineS, ringWithDot, roundedSquare } from "./fixtures";
import { arcSpan, dist, distanceToShape, segmentEnds, smoothGap } from "./geometry";
import { sampleLoop } from "./path";
import { editShape, mirrorShape, solveModel } from "./solver";
import type { CircleShape, Evidence, LineShape, LogoModel, Pt, Segment, Shape, ShapePatch } from "./types";

const circle = (model: LogoModel, id: string) => model.shapes[id] as CircleShape;
const line = (model: LogoModel, id: string) => model.shapes[id] as LineShape;

/** Checks the outline itself, independently of what the solver reports about it. */
function expectSound(model: LogoModel) {
  for (const loop of model.layers.flatMap((l) => l.loops)) {
    const n = loop.segments.length;
    loop.joints.forEach((joint, i) => {
      const a = loop.segments[i];
      const b = loop.segments[(i + 1) % n];
      const [sa, sb] = [model.shapes[a.shape], model.shapes[b.shape]];
      if (joint.kind === "smooth") expect(Math.abs(smoothGap(sa, a.dir, sb, b.dir))).toBeLessThan(1e-3);
      expect(distanceToShape(sa, joint)).toBeLessThan(1e-3);
      expect(distanceToShape(sb, joint)).toBeLessThan(1e-3);
    });
  }
  for (const shape of Object.values(model.shapes)) {
    for (const v of Object.values(shape)) if (typeof v === "number") expect(Number.isFinite(v)).toBe(true);
  }
}

/** How far each shape moved or grew. Lines are compared by where they pass nearest to the artboard's centre. */
function change(before: LogoModel, after: LogoModel, id: string): number {
  const [a, b] = [before.shapes[id], after.shapes[id]];
  if (a.kind === "circle" && b.kind === "circle") return Math.max(Math.hypot(a.cx - b.cx, a.cy - b.cy), Math.abs(a.r - b.r));
  if (a.kind !== "line" || b.kind !== "line") return Infinity;
  const off = (l: LineShape) => l.offset - 500 * Math.cos(l.angle) - 500 * Math.sin(l.angle);
  return Math.max(Math.abs(off(a) - off(b)), 300 * Math.abs(Math.sin(a.angle - b.angle)));
}

const changed = (before: LogoModel, after: LogoModel, tolerance = 1e-6) =>
  Object.keys(before.shapes)
    .filter((id) => change(before, after, id) > tolerance)
    .sort();

const evidenceOf = (model: LogoModel): Evidence =>
  Object.fromEntries(
    model.layers.flatMap((l) =>
      l.loops.map((loop) => {
        const points = sampleLoop(model, loop, 6);
        const owner = (p: Pt) => loop.segments.reduce((best, s, i) => (gapTo(i, p) < gapTo(best, p) - 1e-9 ? i : best), 0);
        const gapTo = (i: number, p: Pt) => distanceToShape(model.shapes[loop.segments[i].shape], p);
        const parts: Pt[][] = loop.segments.map(() => []);
        points.forEach((p) => parts[owner(p)].push(p));
        return [loop.id, parts];
      }),
    ),
  );

function perturbed(model: LogoModel, size: number): LogoModel {
  const shapes = Object.entries(model.shapes).map(([id, s], i): [string, Shape] => [
    id,
    s.kind === "circle"
      ? { ...s, cx: s.cx + size * Math.sin(7 * i + 1), cy: s.cy + size * Math.cos(3 * i), r: s.r + size * Math.sin(5 * i + 2) }
      : { ...s, offset: s.offset + size * Math.sin(5 * i), angle: s.angle + (size / 300) * Math.sin(i + 1) },
  ]);
  return { ...model, shapes: Object.fromEntries(shapes) };
}

/** A zigzag ring with every corner rounded: `corners` circles and as many lines, all smooth. */
function cog(corners: number, radius: number): LogoModel {
  const at = (i: number): Pt => {
    const a = (i / corners) * 2 * Math.PI;
    const r = i % 2 ? 240 : 310;
    return { x: 500 + r * Math.cos(a), y: 500 + r * Math.sin(a) };
  };
  const shapes: Record<string, Shape> = {};
  const segments: Segment[] = [];
  const travel = (i: number) => {
    const [p, q] = [at(i), at(i + 1)];
    const d = dist(p, q);
    return { x: (q.x - p.x) / d, y: (q.y - p.y) / d };
  };
  for (let i = 0; i < corners; i++) {
    const p = at(i);
    const t = travel(i);
    const before = travel(i - 1);
    const turn = Math.sign(before.x * t.y - before.y * t.x) as 1 | -1;
    // The corner's centre is `radius` to the inner side of both of its lines.
    const half = Math.acos(before.x * t.x + before.y * t.y) / 2;
    const middle = { x: before.x - t.x, y: before.y - t.y };
    const scale = -radius / Math.cos(half) / Math.hypot(middle.x, middle.y);
    shapes[`c${i}`] = { id: `c${i}`, kind: "circle", cx: p.x + middle.x * scale, cy: p.y + middle.y * scale, r: radius };
    shapes[`l${i}`] = { id: `l${i}`, kind: "line", angle: Math.atan2(-t.x, t.y), offset: p.x * t.y - p.y * t.x };
    segments.push({ shape: `c${i}`, dir: turn }, { shape: `l${i}`, dir: 1 });
  }
  const rough = segments.map((_, k) => at((k + 1) >> 1));
  const joints = rough.map((p) => ({ kind: "smooth" as const, ...p }));
  const loop = { id: "rim", closed: true, segments, joints };
  const model: LogoModel = { shapes, mirrorX: null, pairs: [], layers: [{ id: "layer-0", color: "#000", mode: "fill", strokeWidth: 0, loops: [loop] }] };
  // Let the solver put the joints where the shapes touch.
  return solveModel(model).model;
}

/** An upright stem with a half round at either end. */
function capsule(r = 100): LogoModel {
  const smooth = (x: number, y: number) => ({ kind: "smooth" as const, x, y });
  const segments = ["top", "right", "bottom", "left"].map((shape): Segment => ({ shape, dir: 1 }));
  const joints = [smooth(500 + r, 300), smooth(500 + r, 700), smooth(500 - r, 700), smooth(500 - r, 300)];
  return {
    ...roundedSquare(),
    shapes: {
      top: { id: "top", kind: "circle", cx: 500, cy: 300, r },
      right: { id: "right", kind: "line", angle: 0, offset: 500 + r },
      bottom: { id: "bottom", kind: "circle", cx: 500, cy: 700, r },
      left: { id: "left", kind: "line", angle: Math.PI, offset: r - 500 },
    },
    layers: [{ id: "layer-0", color: "#111111", mode: "fill", strokeWidth: 0, loops: [{ id: "stem", closed: true, segments, joints }] }],
  };
}

describe("solveModel", () => {
  it("closes every smooth joint of shapes that were knocked out of place", () => {
    for (const model of [roundedSquare(), lineS(), cog(16, 20)]) {
      const result = solveModel(perturbed(model, 3));
      expect(result.ok).toBe(true);
      expect(result.gap).toBeLessThan(1e-6);
      expectSound(result.model);
    }
  });

  it("finds the original again from the source outline", () => {
    for (const model of [roundedSquare(), lineS(), ringWithDot()]) {
      const result = solveModel(perturbed(model, 4), { evidence: evidenceOf(model) });
      expect(result.ok).toBe(true);
      for (const id of Object.keys(model.shapes)) expect(change(model, result.model, id)).toBeLessThan(0.05);
    }
  });

  it("leaves a model that already fits alone", () => {
    for (const model of [roundedSquare(), lineS(), ringWithDot()]) expect(changed(model, solveModel(model).model, 1e-9)).toEqual([]);
  });

  it("holds given radii exactly and moves centres rather than edges", () => {
    const model = roundedSquare();
    const radii = { ne: 70, nw: 180, se: 120, sw: 110 };
    const result = solveModel(model, { radii });
    expect(result.ok).toBe(true);
    for (const [id, r] of Object.entries(radii)) expect(circle(result.model, id).r).toBe(r);
    expect(changed(model, result.model)).toEqual(["ne", "nw", "se"]);
    expect(circle(result.model, "ne").cx).toBeCloseTo(730, 6);
    expectSound(result.model);
  });

  it("holds radii and still follows the outline", () => {
    const model = roundedSquare();
    const result = solveModel(model, { radii: { ne: 100, nw: 100, se: 100, sw: 100 }, evidence: evidenceOf(model) });
    expect(result.ok).toBe(true);
    for (const id of ["ne", "nw", "se", "sw"]) expect(circle(result.model, id).r).toBe(100);
    for (const id of ["top", "right", "bottom", "left"]) expect(change(model, result.model, id)).toBeLessThan(1.5);
  });

  it("goes to preferred centres where tangency allows it, and near them where it does not", () => {
    const S = lineS();
    const free = solveModel(S, { radii: { upper: 150, lower: 150 }, centers: { upper: { x: 520, y: 340 }, lower: { x: 520, y: 640 } } });
    expect(free.ok).toBe(true);
    expect(circle(free.model, "upper").cx).toBeCloseTo(520, 3);
    expect(circle(free.model, "lower").cy).toBeCloseTo(640, 3);

    const apart = solveModel(S, { radii: { upper: 150, lower: 150 }, centers: { upper: { y: 340 }, lower: { y: 660 } } });
    expect(apart.ok).toBe(true);
    expect(apart.gap).toBeLessThan(1e-6);
    expect(circle(apart.model, "lower").cy - circle(apart.model, "upper").cy).toBeCloseTo(300, 5);
  });

  it("moves straight edges to bring the centres beside them onto a grid", () => {
    const model = roundedSquare();
    const centers = { ne: { x: 680, y: 320 }, nw: { x: 320, y: 320 }, se: { x: 680, y: 680 }, sw: { x: 320, y: 680 } };
    for (const evidence of [undefined, evidenceOf(model)]) {
      const result = solveModel(model, { radii: { ne: 120, nw: 120, se: 120, sw: 120 }, centers, evidence });
      expect(result.ok).toBe(true);
      expectSound(result.model);
      for (const [id, { x, y }] of Object.entries(centers)) expect(Math.hypot(circle(result.model, id).cx - x, circle(result.model, id).cy - y)).toBeLessThan(0.1);
    }
  });

  it("leaves the direction free that no centre was asked for", () => {
    const { model } = solveModel(lineS(), { radii: { upper: 150, lower: 120 }, centers: { upper: { x: 530 } } });
    expect(circle(model, "upper").cx).toBeCloseTo(530, 1);
    expect(circle(model, "upper").cy).toBeGreaterThan(355);
  });

  it("only touches what it may", () => {
    const model = roundedSquare();
    const off: LogoModel = { ...model, shapes: { ...model.shapes, ne: { ...circle(model, "ne"), r: 118 } } };
    expect(changed(off, solveModel(off, { free: new Set(["ne"]) }).model)).toEqual(["ne"]);
    const pinned = solveModel(off, { pinned: new Set(["ne"]) });
    expect(pinned.ok).toBe(true);
    expect(pinned.model.shapes.ne).toEqual(off.shapes.ne);
    expectSound(pinned.model);
  });

  it("turns neighbours into one circle when they are given the same size", () => {
    // A pebble of four arcs, all curving the same way: with one radius for all it can only be a circle.
    const shapes: Record<string, Shape> = {
      e: { id: "e", kind: "circle", cx: 540, cy: 500, r: 200 },
      s: { id: "s", kind: "circle", cx: 500, cy: 470, r: 250 },
      w: { id: "w", kind: "circle", cx: 460, cy: 500, r: 200 },
      n: { id: "n", kind: "circle", cx: 500, cy: 530, r: 250 },
    };
    const joints = [[660, 660], [340, 660], [340, 340], [660, 340]].map(([x, y]) => ({ kind: "smooth" as const, x, y }));
    const loop = { id: "rim", closed: true, segments: ["e", "s", "w", "n"].map((shape) => ({ shape, dir: 1 as const })), joints };
    const pebble: LogoModel = { shapes, mirrorX: null, pairs: [], layers: [{ id: "layer-0", color: "#000", mode: "fill", strokeWidth: 0, loops: [loop] }] };
    const start = solveModel(pebble).model;
    const result = solveModel(start, { radii: { e: 220, s: 220, w: 220, n: 220 } });
    expect(result.ok).toBe(true);
    expectSound(result.model);
    for (const id of ["s", "w", "n"]) expect(Math.hypot(circle(result.model, id).cx - circle(result.model, "e").cx, circle(result.model, id).cy - circle(result.model, "e").cy)).toBeLessThan(1e-6);
  });

  it("does not claim success when nothing is free to close a gap", () => {
    const off = perturbed(roundedSquare(), 5);
    const result = solveModel(off, { pinned: new Set(Object.keys(off.shapes)) });
    expect(result.ok).toBe(false);
    expect(result.gap).toBeGreaterThan(0.1);
  });

  it("keeps pairs exact mirror images", () => {
    const model: LogoModel = { ...roundedSquare(), mirrorX: 500, pairs: [["ne", "nw"], ["se", "sw"], ["right", "left"], ["top", "top"], ["bottom", "bottom"]] };
    const result = solveModel(perturbed(model, 3));
    expect(result.ok).toBe(true);
    for (const [a, b] of [["ne", "nw"], ["se", "sw"]]) {
      const twin = mirrorShape(circle(result.model, a), 500) as CircleShape;
      const other = circle(result.model, b);
      expect(Math.hypot(twin.cx - other.cx, twin.cy - other.cy)).toBeLessThan(1e-9);
      expect(twin.r).toBeCloseTo(other.r, 9);
    }
    expect(Math.abs(Math.cos(line(result.model, "top").angle))).toBeLessThan(1e-9);
  });

  it("takes the joints along when a twin is put back opposite its partner", () => {
    const { shapes, layers } = roundedSquare();
    const corner = (x: number, y: number) => ({ kind: "corner" as const, x, y });
    const loop = {
      id: "rim",
      closed: true,
      segments: ["top", "right", "bottom", "left"].map((shape): Segment => ({ shape, dir: 1 })),
      joints: [corner(800, 200), corner(800, 800), corner(198, 800), corner(198, 200)],
    };
    const left: LineShape = { id: "left", kind: "line", angle: Math.PI, offset: -198 };
    const square: LogoModel = {
      shapes: { top: shapes.top, right: shapes.right, bottom: shapes.bottom, left },
      layers: [{ ...layers[0], loops: [loop] }],
      mirrorX: 500,
      pairs: [["right", "left"]],
    };
    const result = solveModel(square);
    expect(result.ok).toBe(true);
    expect(line(result.model, "left").offset).toBeCloseTo(-200, 9);
    expectSound(result.model);
  });

  it("slides steady edges but never turns them", () => {
    const steady = new Set(["left", "right"]);
    const stem = (a: number, b: number) => solveModel(capsule(), { radii: { top: a, bottom: b }, steady });
    const even = stem(80, 80);
    expect(even.ok).toBe(true);
    expectSound(even.model);
    for (const id of steady) expect(line(even.model, id).angle).toBe(line(capsule(), id).angle);
    // Ends of different size need a tapered stem.
    expect(solveModel(capsule(), { radii: { top: 90, bottom: 110 } }).ok).toBe(true);
    expect(stem(90, 110).ok).toBe(false);
  });

  it("gives circles that belong together one centre", () => {
    const model = ringWithDot();
    const off: LogoModel = { ...model, shapes: { ...model.shapes, inner: { ...circle(model, "inner"), cx: 506, cy: 497 } } };
    const apart = solveModel(off, { radii: { inner: 180 } }).model;
    expect(circle(apart, "inner").cx).toBeCloseTo(506, 6);
    const result = solveModel(off, { radii: { inner: 180 }, concentric: [["outer", "inner"]] });
    expect(result.ok).toBe(true);
    expectSound(result.model);
    expect(Math.hypot(circle(result.model, "inner").cx - circle(result.model, "outer").cx, circle(result.model, "inner").cy - circle(result.model, "outer").cy)).toBeLessThan(1e-6);
  });
});

describe("editShape", () => {
  const edits: [string, LogoModel, string, ShapePatch, string[]][] = [
    ["a corner that grows pushes its two edges out", roundedSquare(), "ne", { r: 150 }, ["ne", "nw", "right", "se", "top"]],
    ["dragging a corner takes its two edges along", roundedSquare(), "ne", { cx: 720, cy: 330 }, ["ne", "nw", "right", "se", "top"]],
    ["moving an edge slides the two corners on it", roundedSquare(), "top", { offset: -150 }, ["ne", "nw", "top"]],
    ["resizing one half of an S leaves the size of the other", lineS(), "upper", { r: 200 }, ["lower", "upper"]],
    ["dragging one half of an S brings the other along", lineS(), "upper", { cx: 560, cy: 340 }, ["lower", "upper"]],
    ["moving a dot only cuts the ring elsewhere", ringWithDot(), "dot", { cx: 700, cy: 300 }, ["dot"]],
    ["resizing a hole leaves the ring alone", ringWithDot(), "inner", { r: 220 }, ["inner"]],
  ];

  it.each(edits)("%s", (_, model, id, patch, expected) => {
    const result = editShape(model, id, patch);
    expect(result.ok).toBe(true);
    expect(result.gap).toBeLessThan(1e-3);
    expectSound(result.model);
    expect(changed(model, result.model).filter((s) => !expected.includes(s))).toEqual([]);
    for (const [key, value] of Object.entries(patch)) expect(result.model.shapes[id][key as "id"]).toBeCloseTo(value, 9);
    for (const other of Object.keys(model.shapes)) {
      const [a, b] = [model.shapes[other], result.model.shapes[other]];
      if (other !== id && a.kind === "circle" && b.kind === "circle") expect(Math.abs(a.r - b.r)).toBeLessThan(1e-6);
    }
  });

  it("does not change the model it was given", () => {
    const model = roundedSquare();
    const copy = structuredClone(model);
    editShape(model, "ne", { cx: 720, cy: 330 });
    expect(model).toEqual(copy);
  });

  it("follows a long drag in small steps back to where it started", () => {
    let model = roundedSquare();
    const path = Array.from({ length: 80 }, (_, k) => ({ cx: 690 + 60 * Math.sin((k / 40) * Math.PI), cy: 310 - 60 * Math.sin((k / 40) * Math.PI) }));
    for (const patch of [...path, { cx: 690, cy: 310 }]) {
      const result = editShape(model, "ne", patch);
      expect(result.ok).toBe(true);
      model = result.model;
    }
    expect(changed(roundedSquare(), model, 1e-3)).toEqual([]);
  });

  it("gives the same answer for one big move as for many small ones", () => {
    const target = { cx: 760, cy: 260 };
    const once = editShape(roundedSquare(), "ne", target).model;
    let model = roundedSquare();
    for (let k = 1; k <= 14; k++) model = editShape(model, "ne", { cx: 690 + 5 * k, cy: 310 - (50 / 14) * k }).model;
    expect(changed(once, model, 0.01)).toEqual([]);
  });

  it.each<[string, LogoModel, string, ShapePatch]>([
    ["a corner larger than anything that can be drawn", roundedSquare(), "ne", { r: 30000 }],
    ["a corner dragged past its opposite", roundedSquare(), "ne", { cx: 200, cy: 310 }],
    ["an edge pushed through the far side", roundedSquare(), "top", { offset: -900 }],
    ["a radius of nothing", roundedSquare(), "ne", { r: 0 }],
    ["a negative radius", lineS(), "upper", { r: -20 }],
    ["not a number", roundedSquare(), "ne", { cx: NaN }],
    ["a dot dragged off its ring", ringWithDot(), "dot", { cx: 900, cy: 100 }],
    ["a hole dragged away from the dot that cuts into it", ringWithDot(), "inner", { cx: 250, cy: 750 }],
  ])("refuses %s", (_, model, id, patch) => {
    expect(editShape(model, id, patch).ok).toBe(false);
  });

  it("gives goals next to each other outlines next to each other", () => {
    const start = capsule();
    let before = start;
    for (let t = 0.5; t <= 150; t += 0.5) {
      const result = editShape(start, "top", { cx: 500 + t, cy: 300 + t / 3 });
      expect(result.ok).toBe(true);
      expectSound(result.model);
      expect(changed(before, result.model, 2)).toEqual([]);
      before = result.model;
    }
  });

  it("moves the mirrored twin along", () => {
    const model: LogoModel = { ...roundedSquare(), mirrorX: 500, pairs: [["ne", "nw"], ["se", "sw"], ["right", "left"], ["top", "top"], ["bottom", "bottom"]] };
    const result = editShape(model, "ne", { cx: 710, cy: 300, r: 130 });
    expect(result.ok).toBe(true);
    expectSound(result.model);
    expect(circle(result.model, "nw")).toMatchObject({ r: 130 });
    expect(circle(result.model, "nw").cx).toBeCloseTo(290, 9);
    expect(circle(result.model, "nw").cy).toBeCloseTo(300, 9);
    const left = mirrorShape(line(result.model, "right"), 500) as LineShape;
    expect(Math.sin(left.angle - line(result.model, "left").angle)).toBeCloseTo(0, 9);
    expect(left.offset).toBeCloseTo(line(result.model, "left").offset, 6);
  });

  it("keeps arcs running the short way round", () => {
    const { model } = editShape(roundedSquare(), "ne", { cx: 720, cy: 330 });
    const loop = model.layers[0].loops[0];
    loop.segments.forEach((segment, i) => {
      const shape = model.shapes[segment.shape];
      const ends = segmentEnds(loop, i)!;
      if (shape.kind === "circle") expect(arcSpan(shape, segment.dir, ends.from, ends.to)).toBeLessThan(Math.PI);
    });
  });

  it("stays fast enough to run on every pointer move", () => {
    const fastest = (model: LogoModel) => {
      const c = circle(model, "c4");
      let best = Infinity;
      for (let k = 0; k < 12; k++) {
        const start = performance.now();
        const result = editShape(model, "c4", { cx: c.cx + 3 + k * 0.1, cy: c.cy - 2 });
        best = Math.min(best, performance.now() - start);
        expect(result.ok).toBe(true);
      }
      return best;
    };
    expect(Object.keys(cog(75, 6).shapes)).toHaveLength(150);
    expect(fastest(cog(15, 20))).toBeLessThan(8);
    expect(fastest(cog(75, 6))).toBeLessThan(16);
  });
});
