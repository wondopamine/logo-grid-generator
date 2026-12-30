import { describe, expect, it } from "vitest";
import { defaultDetail, fitTrace } from "./fit";
import { lineS, ringWithDot, roundedSquare } from "./fixtures";
import { dist, distanceToShape, intersect, nearestOnShape, smoothGap } from "./geometry";
import { maxDeviation, sampleLoop } from "./path";
import { editShape, mirrorShape, solveModel } from "./solver";
import { seeded } from "./test-raster";
import { PHI, type CircleShape, type FitResult, type LineShape, type LogoModel, type Pt, type TracedPath, type TraceResult } from "./types";

type Path = { points: Pt[]; closed: boolean };

/* ---- drawing outlines ------------------------------------------------ */

/** Evenly spaced points like the tracer's, `shift` (0..1) of the way round from the original start. */
function evenly({ points, closed }: Path, shift = 0, step = 1.6): Path {
  const ring = closed ? [...points, points[0]] : points;
  const at = [0];
  for (let i = 1; i < ring.length; i++) at.push(at[i - 1] + dist(ring[i - 1], ring[i]));
  const length = at[at.length - 1];
  const count = Math.round(length / step);
  const sample = (s: number): Pt => {
    let i = 1;
    while (i < ring.length - 1 && at[i] < s) i++;
    const t = (s - at[i - 1]) / (at[i] - at[i - 1] || 1);
    return { x: ring[i - 1].x + (ring[i].x - ring[i - 1].x) * t, y: ring[i - 1].y + (ring[i].y - ring[i - 1].y) * t };
  };
  return {
    closed,
    points: Array.from({ length: closed ? count : count + 1 }, (_, k) => sample(closed ? ((k / count + shift) % 1) * length : (k / count) * length)),
  };
}

const outlines = (model: LogoModel): Path[] =>
  model.layers.flatMap((l) => l.loops.map((loop) => ({ points: sampleLoop(model, loop, 0.5), closed: loop.closed })));

const arc = (cx: number, cy: number, r: number, from: number, to: number): Pt[] => {
  const n = Math.max(2, Math.ceil(Math.abs(to - from) * r));
  return Array.from({ length: n }, (_, i) => {
    const a = from + ((to - from) * i) / n;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
};

const polygon = (corners: Pt[]): Path => ({ points: corners, closed: true });

/** An outline that follows circles from crossing to crossing: [cx, cy, r, direction] in order of travel. */
function fromCircles(list: [number, number, number, 1 | -1][], near: Pt[]): Path {
  const shapes = list.map(([cx, cy, r], i): CircleShape => ({ id: `${i}`, kind: "circle", cx, cy, r }));
  const joints = shapes.map((s, i) => {
    const crossings = intersect(s, shapes[(i + 1) % shapes.length]);
    return crossings.reduce((a, b) => (dist(a, near[i]) < dist(b, near[i]) ? a : b));
  });
  const points = shapes.flatMap((s, i) => {
    const angle = (p: Pt) => Math.atan2(p.y - s.cy, p.x - s.cx);
    const from = angle(joints[(i - 1 + joints.length) % joints.length]);
    const dir = list[i][3];
    const span = (((angle(joints[i]) - from) * dir) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    return arc(s.cx, s.cy, s.r, from, from + dir * span);
  });
  return { points, closed: true };
}

const parametric = (at: (t: number) => Pt): Path => ({ points: Array.from({ length: 4000 }, (_, i) => at((i / 4000) * 2 * Math.PI)), closed: true });

/* ---- disturbing them -------------------------------------------------- */

function noisy(path: Path, size: number, seed = 5): Path {
  const random = seeded(seed);
  return { ...path, points: path.points.map((p) => ({ x: p.x + (2 * random() - 1) * size, y: p.y + (2 * random() - 1) * size })) };
}

/** The slow drift of a hand, up to `size` units off, in step with itself where the path closes. */
function wobbly(path: Path, size: number, seed = 3): Path {
  const random = seeded(seed);
  const waves = [2, 3, 5, 8, 13, 21].map((k) => ({ k, a: 1 / (1 + k / 5), px: random() * 6.28, py: random() * 6.28 }));
  const total = waves.reduce((sum, w) => sum + w.a, 0);
  const n = path.points.length;
  return {
    ...path,
    points: path.points.map((p, i) => {
      const t = (i / n) * 2 * Math.PI;
      const off = (phase: "px" | "py") => (size / total) * waves.reduce((sum, w) => sum + w.a * Math.sin(w.k * t + w[phase]), 0);
      return { x: p.x + off("px"), y: p.y + off("py") };
    }),
  };
}

/* ---- traces and checks ------------------------------------------------ */

function traceOf(paths: TracedPath[], options: { rough?: boolean; mirrorX?: number } = {}): TraceResult {
  const open = paths.some((p) => !p.closed);
  const box = { x: 0, y: 0, width: 1000, height: 1000 };
  return {
    kind: open ? "line" : "solid",
    detectedKind: open ? "line" : "solid",
    rough: options.rough ?? false,
    layers: [{ id: "layer-0", color: "#123456", mode: open ? "stroke" : "fill", strokeWidth: open ? 24 : 0, paths }],
    regions: [],
    bounds: box,
    imageBox: box,
    mirror: { x: options.mirrorX ?? 500, score: options.mirrorX === undefined ? 0 : 1, applied: options.mirrorX !== undefined },
  };
}

const circles = (model: LogoModel) =>
  Object.values(model.shapes)
    .filter((s): s is CircleShape => s.kind === "circle")
    .sort((a, b) => b.r - a.r);
const lines = (model: LogoModel) => Object.values(model.shapes).filter((s): s is LineShape => s.kind === "line");
const radii = (model: LogoModel) => circles(model).map((c) => c.r);
const kinds = (model: LogoModel) => model.layers.flatMap((l) => l.loops.flatMap((loop) => loop.joints.map((j) => j.kind)));

/** What has to hold for every fitted model, whatever was drawn. */
function expectSound({ model, evidence }: FitResult) {
  for (const loop of model.layers.flatMap((l) => l.loops)) {
    const n = loop.segments.length;
    expect(loop.joints).toHaveLength(loop.closed ? (n === 1 ? 0 : n) : n - 1);
    expect(evidence[loop.id]).toHaveLength(n);
    for (const points of evidence[loop.id]) {
      expect(points.length).toBeGreaterThan(0);
      expect(points.length).toBeLessThanOrEqual(40);
    }
    if (!loop.closed) for (const end of [loop.start, loop.end]) expect(Number.isFinite(end!.x + end!.y)).toBe(true);
    loop.joints.forEach((joint, i) => {
      const a = loop.segments[i];
      const b = loop.segments[(i + 1) % n];
      const [sa, sb] = [model.shapes[a.shape], model.shapes[b.shape]];
      if (joint.kind === "smooth") expect(Math.abs(smoothGap(sa, a.dir, sb, b.dir))).toBeLessThan(1e-3);
      expect(Math.max(distanceToShape(sa, joint), distanceToShape(sb, joint))).toBeLessThan(1e-3);
    });
  }
  for (const shape of Object.values(model.shapes)) {
    for (const v of Object.values(shape)) if (typeof v === "number") expect(Number.isFinite(v)).toBe(true);
  }
}

/** Largest distance from the drawn outline to the nearest edge of the model. */
function farthest(model: LogoModel, paths: Path[]): number {
  const edges = model.layers.flatMap((l) => l.loops.flatMap((loop) => sampleLoop(model, loop, 1)));
  let worst = 0;
  for (const { points } of paths) {
    for (let i = 0; i < points.length; i += 9) worst = Math.max(worst, Math.min(...edges.map((q) => dist(points[i], q))));
  }
  return worst;
}

function fit(paths: Path[], options: { rough?: boolean; mirrorX?: number; detail?: number } = {}): FitResult {
  const trace = traceOf(paths, options);
  const result = fitTrace(trace, { detail: options.detail ?? defaultDetail(trace) });
  expectSound(result);
  return result;
}

function expectRadii(model: LogoModel, expected: number[], share: number) {
  const found = radii(model);
  expect(found).toHaveLength(expected.length);
  [...expected].sort((a, b) => b - a).forEach((r, i) => expect(Math.abs(found[i] / r - 1)).toBeLessThan(share));
}

/* ----------------------------------------------------------------------- */

const RING = [300, 300 / PHI, 300 / PHI ** 2];

describe("fitTrace on logos built from circles and lines", () => {
  it.each([
    ["perfect", 0, 0.001],
    ["slightly noisy", 0.3, 0.005],
  ])("recovers the fixtures from %s paths", (_, noise, share) => {
    const read = (model: LogoModel) => fit(outlines(model).map((p) => noisy(evenly(p), noise)));

    const ring = read(ringWithDot());
    expectRadii(ring.model, RING, share);
    expect(lines(ring.model)).toHaveLength(0);
    // The dot bites into both loops, but it is one circle.
    expect(ring.model.layers[0].loops.map((l) => l.segments.length)).toEqual([2, 2]);

    const square = read(roundedSquare());
    expectRadii(square.model, [110, 110, 110, 110], share);
    expect(lines(square.model)).toHaveLength(4);
    expect(kinds(square.model)).toEqual(Array(8).fill("smooth"));

    const S = read(lineS());
    expectRadii(S.model, [150, 150], share);
    expect(kinds(S.model)).toEqual(["smooth"]);
    const { start, end } = S.model.layers[0].loops[0];
    expect(dist(start!, { x: 650, y: 350 })).toBeLessThan(1);
    expect(dist(end!, { x: 350, y: 650 })).toBeLessThan(1);
  });

  it("finds the same shapes wherever the tracer happened to start", () => {
    const square = outlines(roundedSquare())[0];
    const reference = radii(fit([evenly(square)]).model);
    for (const shift of [0.07, 0.125, 0.31, 0.5, 0.83]) {
      const { model } = fit([evenly(square, shift)]);
      expect(lines(model)).toHaveLength(4);
      radii(model).forEach((r, i) => expect(r).toBeCloseTo(reference[i], 1));
    }
  });

  it("keeps a small real rounding, and does not invent one where a corner was only blunted", () => {
    for (const radius of [15, 20, 40]) {
      const { model } = fit(outlines(roundedSquare(300, radius)).map((p) => noisy(evenly(p, 0.05), 0.2)));
      expectRadii(model, Array(4).fill(radius), 0.05);
      expect(lines(model)).toHaveLength(4);
    }
    const blunted = fit(outlines(roundedSquare(300, 3)).map((p) => noisy(evenly(p, 0.05), 0.15)));
    expect(circles(blunted.model)).toHaveLength(0);
    expect(lines(blunted.model)).toHaveLength(4);
    expect(kinds(blunted.model)).toEqual(Array(4).fill("corner"));
  });

  it("straightens up edges that are level within the noise", () => {
    const { model } = fit(outlines(roundedSquare()).map((p) => noisy(evenly(p), 0.3)));
    for (const { angle } of lines(model)) expect(Math.abs(Math.sin(2 * angle))).toBeLessThan(1e-9);
    // Equal corners are equal, not merely similar.
    expect(radii(model)[0]).toBeCloseTo(radii(model)[3], 6);
  });
});

describe("fitTrace on other shapes", () => {
  it("rebuilds a bird from its overlapping circles", () => {
    // Head, belly, tail feather and the hollow back, travelled clockwise.
    const parts: [number, number, number, 1 | -1][] = [
      [620, 330, 120, 1],
      [470, 440, 300, 1],
      [240, 420, 110, 1],
      [420, 130, 250, -1],
    ];
    const outline = fromCircles(parts, [{ x: 740, y: 320 }, { x: 175, y: 500 }, { x: 215, y: 310 }, { x: 510, y: 360 }]);
    const { model } = fit([noisy(evenly(outline), 0.2)]);
    expect(lines(model)).toHaveLength(0);
    expectRadii(model, parts.map((c) => c[2]), 0.01);
    expect(kinds(model)).toEqual(Array(4).fill("corner"));
  });

  it("builds a drop from one circle and two tangent sides", () => {
    // Tangents from (500, 180) to a circle of 200 around (500, 600).
    const half = Math.acos(200 / 420);
    const outline: Path = { points: [{ x: 500, y: 180 }, ...arc(500, 600, 200, -Math.PI / 2 + half, 1.5 * Math.PI - half)], closed: true };
    const { model } = fit([noisy(evenly(outline), 0.2)]);
    expectRadii(model, [200], 0.003);
    expect(lines(model)).toHaveLength(2);
    expect(kinds(model).sort()).toEqual(["corner", "smooth", "smooth"]);
  });

  it.each([
    { waist: 160, edges: 10 },
    // In a regular pentagram every edge lines up with another one.
    { waist: 320 / PHI ** 2, edges: 5 },
  ])("keeps a star sharp and sees which edges line up: $edges lines", ({ waist, edges }) => {
    const corners = Array.from({ length: 10 }, (_, i) => {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const r = i % 2 ? waist : 320;
      return { x: 500 + r * Math.cos(a), y: 500 + r * Math.sin(a) };
    });
    const { model } = fit([noisy(evenly(polygon(corners)), 0.2)]);
    expect(circles(model)).toHaveLength(0);
    expect(lines(model)).toHaveLength(edges);
    const joints = model.layers[0].loops[0].joints;
    for (const c of corners) expect(Math.min(...joints.map((j) => dist(j, c)))).toBeLessThan(1);
  });

  it("approximates curves that are no circles with few smooth arcs", () => {
    const power = (v: number) => Math.sign(v) * Math.abs(v) ** 0.5;
    const superellipse = parametric((t) => ({ x: 500 + 320 * power(Math.cos(t)), y: 500 + 320 * power(Math.sin(t)) }));
    const ellipse = parametric((t) => ({ x: 500 + 320 * Math.cos(t), y: 500 + 210 * Math.sin(t) }));
    for (const curve of [superellipse, ellipse]) {
      const outline = evenly(curve);
      const { model } = fit([outline]);
      expect(Object.keys(model.shapes).length).toBeLessThanOrEqual(12);
      expect(new Set(kinds(model))).toEqual(new Set(["smooth"]));
      expect(farthest(model, [outline])).toBeLessThan(2);
      expect(farthest(fit([outline], { detail: 0.7 }).model, [outline])).toBeLessThan(1);
    }
  });

  it("reads letters: an E has twelve straight edges, a D two and an arc for each of its outlines", () => {
    const E = [[300, 180], [700, 180], [700, 280], [420, 280], [420, 450], [650, 450], [650, 550], [420, 550], [420, 720], [700, 720], [700, 820], [300, 820]];
    const letter = fit([noisy(evenly(polygon(E.map(([x, y]) => ({ x, y })))), 0.2)]).model;
    expect(circles(letter)).toHaveLength(0);
    expect(letter.layers[0].loops[0].segments).toHaveLength(12);
    // Edges on one line are one line: the stem's inner edge appears twice, the arms' ends in two pairs.
    expect(lines(letter).length).toBeLessThan(12);

    const bowl = (r: number, left: number): Path => ({ points: [{ x: left, y: 500 - r }, ...arc(500, 500, r, -Math.PI / 2, Math.PI / 2), { x: 500, y: 500 + r }, { x: left, y: 500 + r }], closed: true });
    const D = fit([evenly(bowl(320, 250)), { ...evenly(bowl(210, 360)), points: evenly(bowl(210, 360)).points.reverse() }]).model;
    expectRadii(D, [320, 210], 0.002);
    expect(D.layers[0].loops.map((l) => l.segments.length)).toEqual([4, 4]);
    // Both bowls are drawn from one centre.
    const [a, b] = circles(D);
    expect(Math.hypot(a.cx - b.cx, a.cy - b.cy)).toBeLessThan(1e-6);
  });
});

describe("fitTrace on thin parts", () => {
  const joints = (model: LogoModel) => model.layers.flatMap((l) => l.loops.flatMap((loop) => loop.joints));
  /** Every corner that was drawn is a corner of the model, and there are no others. */
  function expectCorners(model: LogoModel, corners: Pt[], within: number) {
    const found = joints(model);
    expect(found).toHaveLength(corners.length);
    for (const p of corners) expect(Math.min(...found.map((q) => dist(p, q)))).toBeLessThan(within);
  }
  const box = (x: number, y: number, width: number, height: number): Pt[] => [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ];
  const turned = (points: Pt[], angle: number): Pt[] =>
    points.map(({ x, y }) => ({
      x: 500 + (x - 500) * Math.cos(angle) - (y - 500) * Math.sin(angle),
      y: 500 + (x - 500) * Math.sin(angle) + (y - 500) * Math.cos(angle),
    }));

  it.each([2, 3, 4, 5, 6, 8, 12, 20])("keeps both square ends of bars %i units wide", (width) => {
    for (const shift of [0, 0.13, 0.3]) {
      const bars = [box(200, 300, 600, width), box(300, 400, width, 300), turned(box(500, 420, width, 260), 0.6)];
      const { model } = fit(bars.map((bar) => evenly(polygon(bar), shift)));
      expect(circles(model)).toHaveLength(0);
      expectCorners(model, bars.flat(), 1.2);
    }
  });

  it.each([3, 8])("keeps the arms and stem of a T that are %i units thin, on its mirror axis too", (width) => {
    const half = width / 2;
    const corners: Pt[] = [
      { x: 350, y: 300 },
      { x: 650, y: 300 },
      { x: 650, y: 300 + width },
      { x: 500 + half, y: 300 + width },
      { x: 500 + half, y: 700 },
      { x: 500 - half, y: 700 },
      { x: 500 - half, y: 300 + width },
      { x: 350, y: 300 + width },
    ];
    for (const mirrorX of [undefined, 500]) {
      const { model } = fit([evenly(polygon(corners), 0.21)], { mirrorX });
      expect(circles(model)).toHaveLength(0);
      expectCorners(model, corners, 1.2);
    }
  });

  it("keeps both edges of a thin ring, and of a thin slot", () => {
    for (const width of [2, 4, 8]) {
      const ring = [300, 300 - width].map((r) => evenly({ points: arc(500, 500, r, 0, 2 * Math.PI), closed: true }));
      expectRadii(fit(ring).model, [300, 300 - width], 0.002);
      const slot = box(300, 500, 400, width);
      expectCorners(fit([polygon(box(200, 300, 600, 400)), polygon(slot)].map((q) => evenly(q))).model, [...box(200, 300, 600, 400), ...slot], 1.2);
    }
  });

  it("leaves a flat apex flat, and completes one the pixels have blunted", () => {
    const flat: Pt[] = [
      { x: 495, y: 200 },
      { x: 505, y: 200 },
      { x: 640, y: 700 },
      { x: 360, y: 700 },
    ];
    expectCorners(fit([evenly(polygon(flat), 0.4)]).model, flat, 1.2);

    // A star whose tips stop two units wide.
    const star = Array.from({ length: 8 }, (_, i) => {
      const r = i % 2 === 0 ? 300 : 90;
      return { x: 500 + r * Math.cos((i * Math.PI) / 4), y: 500 + r * Math.sin((i * Math.PI) / 4) };
    });
    const blunted = star.flatMap((p, i) =>
      i % 2 === 1
        ? [p]
        : [star[(i + 7) % 8], star[i + 1]].map((q) => {
            const t = 3 / dist(p, q);
            return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t };
          }),
    );
    expectCorners(fit([evenly(polygon(blunted))]).model, star, 1.5);
  });
});

describe("fitTrace on small lettering", () => {
  const at = (x: number, y: number): Pt => ({ x, y });
  // Twenty units high, drawn three units thick, like the tagline under a large mark.
  const LETTERS: Record<string, Pt[]> = {
    i: [at(0, 0), at(3, 0), at(3, 20), at(0, 20)],
    n: [at(0, 0), at(3, 0), ...arc(7.5, 7.5, 7.5, Math.PI + 0.93, 2 * Math.PI), at(15, 7.5), at(15, 20), at(12, 20), ...arc(7.5, 7.5, 4.5, 0, -Math.PI), at(3, 7.5), at(3, 20), at(0, 20)],
    t: [at(4, 0), at(7, 0), at(7, 5), at(11, 5), at(11, 8), at(7, 8), at(7, 20), at(4, 20), at(4, 8), at(0, 8), at(0, 5), at(4, 5)],
    seven: [at(0, 0), at(13, 0), at(13, 3), at(5, 20), at(2, 20), at(9.5, 3), at(0, 3)],
  };
  /** As the tracer hands them over, with corners that the pixels have blunted. */
  const traced = (letter: Pt[], x: number): Path => {
    const { points } = evenly(polygon(letter.map((p) => ({ x: x + p.x, y: 500 + p.y }))), 0, 0.5);
    const mean = (of: number[]) => of.reduce((sum, v) => sum + v, 0) / of.length;
    return {
      closed: true,
      points: points.map((_, i) => {
        const near = [-3, -2, -1, 0, 1, 2, 3].map((k) => points.at((i + k) % points.length)!);
        return { x: mean(near.map((p) => p.x)), y: mean(near.map((p) => p.y)) };
      }),
    };
  };
  const word = Object.values(LETTERS).map((letter, i) => traced(letter, 300 + 30 * i));
  /** The farthest that an outline is from its letter, or its letter from it. */
  const farthest = (model: LogoModel) => {
    const [drawn, wanted] = [model.layers[0].loops.map((loop) => sampleLoop(model, loop, 0.25)), word.map((path) => path.points)];
    const past = (from: Pt[][], to: Pt[][]) => Math.max(...from.map((points, i) => Math.max(...points.map((p) => Math.min(...to[i].map((q) => dist(p, q)))))));
    return Math.max(past(drawn, wanted), past(wanted, drawn));
  };

  it.each([
    [0, 3],
    ...[0.35, 0.5, 0.65, 0.8, 1].map((detail) => [detail, 2]),
  ])("draws no spikes at a Detail of %d", (detail, most) => {
    const { model } = fitTrace({ ...traceOf(word), pixelSize: 1 }, { detail });
    expect(model.layers[0].loops).toHaveLength(word.length);
    // A corner that the pixels have blunted lies about half a unit out.
    expect(farthest(model)).toBeLessThan(most);
  });

  it("keeps the smallest parts, however little Detail is asked for", () => {
    const dash = evenly(polygon([at(300, 500), at(314, 500), at(314, 501.4), at(300, 501.4)]), 0, 0.4);
    // A dot as the tracer read it from four pixels.
    const speck = polygon([at(452.97, 787.6), at(454.28, 786.82), at(455.79, 787.05), at(456.78, 788.12), at(456.66, 789.63), at(455.32, 790.38), at(453.8, 790.24), at(452.89, 789.14)]);
    const { model } = fitTrace({ ...traceOf([dash, speck]), pixelSize: 1 }, { detail: 0 });
    expect(model.layers[0].loops).toHaveLength(2);
    model.layers[0].loops.forEach((loop, i) => {
      const { points } = [dash, speck][i];
      const past = sampleLoop(model, loop, 0.25).map((p) => Math.min(...points.map((q) => dist(p, q))));
      expect(Math.max(...past)).toBeLessThan(1);
    });
  });

  it("completes the tips of large shapes as far as ever", () => {
    // A needle that the pixels lose 14 units before its tip, where it is a third of a unit thick.
    const needle = [at(200, 499.84), at(700, 494), at(700, 506), at(200, 500.16)];
    const { model } = fit([evenly(polygon(needle))]);
    const [{ joints }] = model.layers[0].loops;
    expect(joints).toHaveLength(3);
    expect(Math.min(...joints.map((j) => j.x))).toBeCloseTo(186.3, 0);
  });
});

describe("fitTrace on hand drawings", () => {
  it("still finds the three circles of a ring drawn with a wobble", () => {
    for (const seed of [1, 2, 3, 4]) {
      const { model } = fit(outlines(ringWithDot()).map((p, i) => wobbly(evenly(p), 5, 10 * seed + i)), { rough: true });
      expect(lines(model)).toHaveLength(0);
      expectRadii(model, RING, 0.03);
    }
  });

  it("follows an open stroke with a single smooth S", () => {
    const { model } = fit([wobbly(evenly(outlines(lineS())[0]), 5)], { rough: true });
    expect(model.layers[0].loops[0].closed).toBe(false);
    expectRadii(model, [150, 150], 0.05);
    expect(kinds(model)).toEqual(["smooth"]);
  });

  it("keeps a thin pen line whole when its two edges are traced", () => {
    const edge = (offset: number) =>
      evenly(
        parametric((t) => {
          const r = 200 + offset + 5 * Math.sin(7 * t) + 3 * Math.sin(13 * t);
          return { x: 500 + r * Math.cos(t), y: 500 + r * Math.sin(t) };
        }),
      );
    const inside = edge(-4);
    const { model } = fit([edge(4), { ...inside, points: inside.points.reverse() }], { rough: true, detail: 0.1 });
    const [outer, inner] = model.layers[0].loops.map((loop) => sampleLoop(model, loop, 2));
    const widths = outer.map((p) => Math.min(...inner.map((q) => dist(p, q))));
    expect(Math.min(...widths)).toBeGreaterThan(4);
    expect(Math.max(...widths)).toBeLessThan(12);
  });

  it("reads a line the same with a dot beside it", () => {
    const line = wobbly(evenly(outlines(lineS())[0]), 5);
    const trace = traceOf([line], { rough: true });
    const dot = evenly({ points: arc(850, 300, 4, 0, 2 * Math.PI), closed: true }, 0, 0.8);
    const dotted: TraceResult = { ...trace, layers: [...trace.layers, { id: "layer-1", color: "#123456", mode: "fill", strokeWidth: 0, paths: [dot] }] };
    const [alone, beside] = [trace, dotted].map((t) => fitTrace(t, { detail: 0.6 }).model);
    expect(beside.layers[0]).toEqual(alone.layers[0]);
    expect(beside.layers[1].loops).toHaveLength(1);
  });

  it("completes a tip the pen has blunted, but not when asked to follow it exactly", () => {
    const r = 602.5;
    const { points } = evenly(fromCircles([[500, 420 + r, r, 1], [500, 580 - r, r, 1]], [{ x: 800, y: 500 }, { x: 200, y: 500 }]));
    const blunted = evenly({
      closed: true,
      points: points.map((_, i) => {
        const near = Array.from({ length: 25 }, (_, k) => points.at((i + k - 12) % points.length)!);
        return { x: near.reduce((sum, p) => sum + p.x, 0) / 25, y: near.reduce((sum, p) => sum + p.y, 0) / 25 };
      }),
    });
    const past = (detail: number) => {
      const { model } = fit([blunted], { rough: true, detail });
      return Math.max(...sampleLoop(model, model.layers[0].loops[0], 0.5).map((p) => Math.min(...blunted.points.map((q) => dist(p, q)))));
    };
    expect(past(0.5)).toBeGreaterThan(7);
    expect(past(1)).toBeLessThan(5);
  });

  it("uses more shapes as the detail goes up and never strays past the tolerance", () => {
    const blob = parametric((t) => {
      const r = 240 + 45 * Math.sin(3 * t + 1) + 22 * Math.sin(5 * t) + 9 * Math.sin(11 * t + 2);
      return { x: 500 + r * Math.cos(t), y: 500 + r * Math.sin(t) };
    });
    const at = (detail: number) => fit([evenly(blob)], { rough: true, detail });
    const [low, high] = [at(0.1), at(0.9)];
    expect(Object.keys(low.model.shapes).length).toBeLessThan(Object.keys(high.model.shapes).length);
    expect(maxDeviation(low.model, low.evidence)).toBeLessThan(24);
    expect(maxDeviation(high.model, high.evidence)).toBeLessThan(5);
  });
});

describe("fitTrace with a mirror axis", () => {
  const heart = (): Path => {
    const right = fromCircles([[390, 380, 130, 1], [610, 380, 130, 1], [330, 380, 410, 1], [670, 380, 410, 1]], [{ x: 500, y: 310 }, { x: 740, y: 380 }, { x: 500, y: 755 }, { x: 260, y: 380 }]);
    return right;
  };

  function expectMirrored(model: LogoModel) {
    expect(model.mirrorX).toBe(500);
    const paired = new Set(model.pairs.flat());
    expect(Object.keys(model.shapes).filter((id) => !paired.has(id))).toEqual([]);
    for (const [a, b] of model.pairs) {
      const [twin, other] = [mirrorShape(model.shapes[a], 500), model.shapes[b]];
      if (twin.kind === "circle" && other.kind === "circle") {
        expect(Math.hypot(twin.cx - other.cx, twin.cy - other.cy)).toBeLessThan(1e-9);
        expect(Math.abs(twin.r - other.r)).toBeLessThan(1e-9);
      } else {
        for (const p of [{ x: 0, y: 0 }, { x: 1000, y: 1000 }]) expect(distanceToShape(other, nearestOnShape(twin, p))).toBeLessThan(1e-8);
      }
    }
  }

  it("makes a wobbly heart exactly symmetric", () => {
    const { model } = fit([wobbly(evenly(heart()), 4)], { rough: true, mirrorX: 500 });
    expectMirrored(model);
    expect(circles(model)).toHaveLength(4);
    expect(circles(model)[2].r / 130).toBeCloseTo(1, 1);
  });

  it("centres what crosses the axis, and pairs up what stands beside it", () => {
    const bar = evenly(outlines(roundedSquare(120, 40))[0], 0.4);
    const dot = (cx: number): Path => evenly({ points: arc(cx, 500, 60, 0, 2 * Math.PI), closed: true });
    const { model } = fit([noisy(bar, 0.3, 1), noisy(dot(250), 0.3, 2), noisy(dot(750), 0.3, 3)], { mirrorX: 500 });
    expectMirrored(model);
    expect(model.layers[0].loops).toHaveLength(3);
    expect(circles(model)).toHaveLength(6);
    expect(lines(model)).toHaveLength(4);
  });

  it("keeps an open stroke across the axis open and symmetric", () => {
    const arch: Path = { points: arc(500, 520, 220, -Math.PI - 0.3, 0.3), closed: false };
    const { model } = fit([wobbly(evenly(arch), 4)], { rough: true, mirrorX: 500 });
    expectMirrored(model);
    const { start, end, closed } = model.layers[0].loops[0];
    expect(closed).toBe(false);
    expect(start!.x + end!.x).toBeCloseTo(1000, 6);
    expect(start!.y).toBeCloseTo(end!.y, 6);
  });

  it("ends both legs of an open line at the same height", () => {
    const leg = Array.from({ length: 240 }, (_, i) => ({ x: 280, y: 760 - i }));
    const across = ({ x, y }: Pt) => ({ x: 1000 - x, y });
    for (const seed of [1, 2, 3]) {
      const left = wobbly(evenly({ points: [...leg, ...arc(500, 520, 220, -Math.PI, -Math.PI / 2)], closed: false }), 3, seed).points.filter((p) => p.x < 499.5);
      const { model } = fit([{ points: [...left, ...left.map(across).reverse()], closed: false }], { rough: true, mirrorX: 500 });
      expectMirrored(model);
      const { start, end } = model.layers[0].loops[0];
      expect(end!.x).toBeCloseTo(1000 - start!.x, 6);
      expect(end!.y).toBeCloseTo(start!.y, 6);
      expect(dist(start!, left[0])).toBeLessThan(5);
    }
  });
});

describe("fitted models downstream", () => {
  it("can be edited and solved against their evidence", () => {
    const { model, evidence } = fit(outlines(ringWithDot()).concat(outlines(roundedSquare(60, 20))).map((p) => noisy(evenly(p), 0.3)));
    for (const c of circles(model)) {
      const result = editShape(model, c.id, { cx: c.cx + 5, cy: c.cy - 4 });
      expect(result.ok).toBe(true);
      expect(result.gap).toBeLessThan(1e-3);
    }
    const snapped = solveModel(model, { evidence, radii: Object.fromEntries(circles(model).map((c) => [c.id, Math.round(c.r / 10) * 10])) });
    expect(snapped.ok).toBe(true);
    for (const c of circles(snapped.model)) expect(c.r % 10).toBe(0);
  });

  it("take radii on the golden scale exactly, with every joint still closed", () => {
    const ellipse = parametric((t) => ({ x: 500 + 320 * Math.cos(t), y: 500 + 210 * Math.sin(t) }));
    for (const paths of [outlines(ringWithDot()), outlines(roundedSquare(300, 90)), outlines(lineS()), [ellipse]]) {
      const { model, evidence } = fit(paths.map((p) => evenly(p)));
      const unit = circles(model)[0].r;
      const golden = Object.fromEntries(circles(model).map((c) => [c.id, unit * PHI ** Math.round(Math.log(c.r / unit) / Math.log(PHI))]));
      const result = solveModel(model, { evidence, radii: golden });
      expect(result.ok).toBe(true);
      expectSound({ model: result.model, evidence });
      for (const c of circles(result.model)) expect(c.r).toBe(golden[c.id]);
    }
  });

  it("never list one circle twice in a row", () => {
    for (const detail of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
      const { model } = fit([evenly(parametric((t) => ({ x: 500 + 320 * Math.cos(t), y: 500 + 312 * Math.sin(t) })))], { detail });
      for (const loop of model.layers[0].loops) {
        loop.joints.forEach((_, i) => {
          const [a, b] = [loop.segments[i], loop.segments[(i + 1) % loop.segments.length]].map((s) => model.shapes[s.shape]);
          if (a.kind === "circle" && b.kind === "circle") expect(Math.hypot(a.cx - b.cx, a.cy - b.cy) + Math.abs(a.r - b.r)).toBeGreaterThan(1e-3);
        });
      }
    }
  });

  describe("on one circle", () => {
    /** A disc with a bite taken out by a smaller one, and what of the smaller one sticks out. A hand drew the rim of the second `slip` units further in. */
    const parts = (slip: number): Path[] => {
      const crossings = [{ x: 600, y: 215 }, { x: 780, y: 395 }];
      return [
        fromCircles([[500, 500, 300, 1], [690, 290, 118, -1]], crossings),
        fromCircles([[500, 500, 300 - slip, -1], [690, 290, 118, 1]], crossings),
      ].map((p) => evenly(p));
    };
    it("share it as one shape, wherever they are", () => {
      for (const slip of [0, 6, 9, -9]) {
        const { model } = fit(parts(slip), { rough: true });
        const [{ id, r }, next] = circles(model);
        expect(r / 300).toBeCloseTo(1, 1);
        expect(next.r).toBeLessThan(150);
        expect(model.layers[0].loops.map((loop) => loop.segments.some((s) => s.shape === id))).toEqual([true, true]);
      }
    });

    it("share it on both sides of a mirror axis", () => {
      for (const slip of [0, 12, 16]) {
        const left = parts(slip).map((path) => ({ ...path, points: path.points.map((p) => ({ x: 0.5 * p.x, y: 0.5 * p.y + 250 })) }));
        const right = left.map((path) => ({ ...path, points: path.points.map((p) => ({ x: 1000 - p.x, y: p.y })).reverse() }));
        const { model } = fit([...left, ...right], { rough: true, mirrorX: 500 });
        const large = circles(model).filter((c) => c.r > 100);
        expect(large).toHaveLength(2);
        expect(model.pairs.filter((pair) => large.every(({ id }) => pair.includes(id)))).toHaveLength(1);
      }
    });
  });

  it("does not modify the trace", () => {
    const trace = traceOf(outlines(ringWithDot()).map((p) => evenly(p)));
    const copy = structuredClone(trace);
    fitTrace(trace, { detail: 0.6 });
    expect(trace).toEqual(copy);
  });
});

describe("fitTrace on awkward input", () => {
  const p = { x: 233, y: 233 };

  it("survives paths too small or too degenerate to be a shape", () => {
    const paths: Path[] = [
      { points: [], closed: true },
      { points: [p], closed: true },
      { points: [p, p, p, p], closed: true },
      { points: [p, p, p], closed: false },
      { points: [p, { x: 233.5, y: 233 }, p], closed: true },
      { points: [p, { x: 240, y: 233 }, { x: 260, y: 233 }], closed: true },
      { points: [p, { x: 300, y: 260 }], closed: false },
      { points: Array.from({ length: 200 }, (_, i) => ({ x: 300 + 3 * (i < 100 ? i : 200 - i), y: 400 })), closed: true },
    ];
    for (const mirrorX of [undefined, 500]) {
      for (const rough of [false, true]) {
        for (const path of paths) fit([path], { rough, mirrorX });
        expect(fit([...paths, ...outlines(ringWithDot()).map((q) => evenly(q))], { rough }).model.layers[0].loops.length).toBeGreaterThanOrEqual(2);
      }
    }
    expect(fitTrace({ ...traceOf([]), layers: [] }, { detail: 0.5 }).model.layers).toEqual([]);
  });

  it("closes every outline of random scribbles at any detail", () => {
    const random = seeded(99);
    for (let round = 0; round < 40; round++) {
      const size = 30 + 250 * random();
      const corners = Array.from({ length: 4 + Math.floor(8 * random()) }, () => ({ x: 500 + (random() - 0.5) * 2 * size, y: 500 + (random() - 0.5) * 2 * size }));
      const path = evenly({ points: corners, closed: round % 4 !== 0 });
      fit([round % 2 ? noisy(path, 1, round) : path], { rough: round % 3 === 0, detail: random(), mirrorX: round % 5 === 0 ? 500 : undefined });
    }
  });

  it("reads tiny dots", () => {
    const { model } = fit([evenly({ points: arc(300, 300, 8, 0, 2 * Math.PI), closed: true }, 0, 0.8), evenly({ points: arc(700, 700, 300, 0, 2 * Math.PI), closed: true })]);
    expectRadii(model, [300, 8], 0.02);
  });
});
