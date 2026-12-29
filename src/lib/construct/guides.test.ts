import { describe, expect, it } from "vitest";

import { combineShapes } from "./combine";
import { lineS, ringWithDot, roundedSquare } from "./fixtures";
import { arcSpan, refreshJoints } from "./geometry";
import { boxesOverlap, labelBox } from "./guide-labels";
import { buildGuides, clipToArtboard, DEFAULT_GUIDES, goldenRectangle, type GuideInput } from "./guides";
import { modelBounds, shapeLengths } from "./path";
import {
  ARTBOARD,
  ARTWORK_SIZE,
  PHI,
  type CircleShape,
  type GuideItem,
  type GuideRole,
  type GuideSettings,
  type LineShape,
  type LogoModel,
  type Pt,
} from "./types";

const OFF: GuideSettings = {
  circles: false,
  maxCircles: 14,
  lines: false,
  centers: false,
  links: false,
  axes: false,
  extents: false,
  diagonals: false,
  goldenRect: false,
  goldenSpiral: false,
  phiCircles: false,
  modules: false,
  labels: false,
};
const ALL = Object.fromEntries(Object.entries(OFF).map(([k, v]) => [k, v === false ? true : v])) as unknown as GuideSettings;

const guides = (model: LogoModel, settings: Partial<GuideSettings>, rest: Partial<GuideInput> = {}) =>
  buildGuides({
    model,
    settings: { ...OFF, ...settings },
    custom: [],
    hidden: new Set(),
    proportions: { system: "none", strength: 1, halfSteps: false, divisions: 24 },
    report: { unit: 0, labels: {}, placed: {}, onScale: 0, centred: 0, total: 0 },
    ...rest,
  });

const ofRole = (items: GuideItem[], role: GuideRole) => items.filter((i) => i.role === role);
const lines = (items: GuideItem[]) => items.filter((i) => i.type === "line");
const circles = (items: GuideItem[]) => items.filter((i) => i.type === "circle");
const texts = (items: GuideItem[]) => items.filter((i) => i.type === "text");
const paths = (items: GuideItem[]) => items.filter((i) => i.type === "path");
const onBorder = (x: number, y: number) =>
  Math.min(Math.abs(x), Math.abs(x - ARTBOARD), Math.abs(y), Math.abs(y - ARTBOARD)) < 1e-9 &&
  Math.min(x, y) >= 0 &&
  Math.max(x, y) <= ARTBOARD;

/** Many circles of all sizes: a chain of arcs over `n` points around the centre. */
function daisy(n: number): LogoModel {
  const at = (i: number): Pt => {
    const a = (i / n) * Math.PI * 2;
    const r = 230 + 60 * Math.sin(i * 2.4);
    return { x: 500 + r * Math.cos(a), y: 500 + r * Math.sin(a) };
  };
  const shapes: LogoModel["shapes"] = {};
  const joints = [];
  const segments = [];
  for (let i = 0; i < n; i++) {
    const [p, q] = [at(i), at(i + 1)];
    const half = Math.hypot(q.x - p.x, q.y - p.y) / 2;
    const r = half * (1.05 + (i % 5) * 0.8);
    const reach = Math.sqrt(r * r - half * half);
    const id = `c${i}`;
    shapes[id] = {
      id,
      kind: "circle",
      cx: (p.x + q.x) / 2 - ((q.y - p.y) / (2 * half)) * reach,
      cy: (p.y + q.y) / 2 + ((q.x - p.x) / (2 * half)) * reach,
      r,
    };
    segments.push({ shape: id, dir: 1 as const });
    joints.push({ kind: "corner" as const, ...q });
  }
  const loops = [{ id: "rim", closed: true, segments, joints }];
  return { shapes, mirrorX: null, pairs: [], layers: [{ id: "layer-0", color: "#111111", mode: "fill", strokeWidth: 0, loops }] };
}

const withShape = (model: LogoModel, shape: LogoModel["shapes"][string]): LogoModel =>
  refreshJoints({ ...model, shapes: { ...model.shapes, [shape.id]: shape } });

describe("structural circles", () => {
  it("draws the logo's own circles at full size", () => {
    const model = ringWithDot();
    const drawn = circles(guides(model, { circles: true }));
    expect(drawn.map((c) => c.shapeId)).toEqual(["outer", "inner", "dot"]);
    for (const c of drawn) expect(c).toMatchObject({ role: "circle", ...{ r: (model.shapes[c.shapeId!] as CircleShape).r } });
  });

  it("keeps the ones that carry the most outline", () => {
    const drawn = circles(guides(ringWithDot(), { circles: true, maxCircles: 2 }));
    expect(drawn.map((c) => c.shapeId)).toEqual(["outer", "inner"]);
    expect(circles(guides(daisy(30), { circles: true, maxCircles: 9 }))).toHaveLength(9);
    expect(circles(guides(daisy(30), { circles: true, maxCircles: 0 }))).toHaveLength(0);
  });

  it("skips hidden, unused, nearly flat and invisible circles", () => {
    const model = daisy(6);
    model.shapes.unused = { id: "unused", kind: "circle", cx: 500, cy: 500, r: 50 };
    model.shapes.c1 = { ...model.shapes.c1, r: 1300 } as CircleShape;
    model.shapes.c2 = { ...model.shapes.c2, cx: 3000 } as CircleShape;
    const drawn = circles(guides(model, { circles: true }, { hidden: new Set(["c0"]) }));
    expect(drawn.map((c) => c.shapeId)).toEqual(["c3", "c4", "c5"]);
  });

  it("draws the same circle once even when several edges fitted it separately", () => {
    const model = ringWithDot();
    model.shapes.again = { ...(model.shapes.dot as CircleShape), id: "again", cx: 685.4 };
    model.layers[0].loops[1].segments[1] = { shape: "again", dir: 1 };
    expect(circles(guides(model, { circles: true })).map((c) => c.shapeId)).toEqual(["outer", "inner", "dot"]);
    // Hiding the circle on screen must not reveal its twin underneath.
    const left = circles(guides(model, { circles: true }, { hidden: new Set(["dot"]) }));
    expect(left.map((c) => c.shapeId)).toEqual(["outer", "inner"]);
  });

  it("never keeps one half of a mirrored pair", () => {
    const model = daisy(8);
    const lengths = shapeLengths(model);
    const [first, second, third, fourth] = Object.keys(lengths).sort((x, y) => lengths[y] - lengths[x]);
    const drawn = (pairs: LogoModel["pairs"]) =>
      circles(guides({ ...model, pairs }, { circles: true, maxCircles: 3 })).map((c) => c.shapeId).sort();
    expect(drawn([])).toEqual([first, second, third].sort());
    expect(drawn([[fourth, third]])).toEqual([first, second].sort());
    expect(drawn([[first, second]])).toEqual([first, second, third].sort());
  });

  it("always shows circles added by hand", () => {
    const custom = [{ id: "mine", cx: 300, cy: 300, r: 40 }];
    const drawn = circles(guides(ringWithDot(), { maxCircles: 0 }, { custom }));
    expect(drawn).toEqual([{ type: "circle", key: "custom:mine", role: "custom", cx: 300, cy: 300, r: 40, shapeId: "mine" }]);
  });
});

describe("straight guides", () => {
  it("extends the logo's straight edges from border to border", () => {
    const drawn = lines(guides(roundedSquare(), { lines: true }));
    expect(drawn.map((l) => l.shapeId).sort()).toEqual(["bottom", "left", "right", "top"]);
    for (const l of drawn) {
      expect(onBorder(l.x1, l.y1) && onBorder(l.x2, l.y2)).toBe(true);
      expect(Math.hypot(l.x2 - l.x1, l.y2 - l.y1)).toBeCloseTo(ARTBOARD, 9);
    }
  });

  it("clips slanted lines exactly and drops those that miss", () => {
    for (const angle of [0.3, 1.1, 2, 2.9, 4.4, Math.PI / 4]) {
      const line: LineShape = { id: "l", kind: "line", angle, offset: 520 * Math.cos(angle) + 410 * Math.sin(angle) };
      const ends = clipToArtboard(line)!;
      for (const p of ends) {
        expect(onBorder(p.x, p.y)).toBe(true);
        expect(p.x * Math.cos(angle) + p.y * Math.sin(angle)).toBeCloseTo(line.offset, 9);
      }
      expect(Math.hypot(ends[0].x - ends[1].x, ends[0].y - ends[1].y)).toBeGreaterThan(900);
    }
    expect(clipToArtboard({ id: "l", kind: "line", angle: 0, offset: 1200 })).toBeNull();
  });

  it("merges edges on the same line, whichever way they run", () => {
    const model = roundedSquare();
    // The bottom edge now lies on the top one, travelling back.
    model.shapes.bottom = { id: "bottom", kind: "line", angle: Math.PI / 2, offset: 200.5 };
    expect(lines(guides(model, { lines: true })).map((l) => l.shapeId).sort()).toEqual(["left", "right", "top"]);
  });

  it("gives straight edges the room that circles leave", () => {
    const model = roundedSquare();
    const count = (settings: Partial<GuideSettings>) => ofRole(guides(model, { lines: true, ...settings }), "line").length;
    expect(count({ circles: true, maxCircles: 4 })).toBe(2);
    expect(count({ circles: true, maxCircles: 7 })).toBe(4);
    expect(count({ circles: false, maxCircles: 4 })).toBe(4);
  });

  it("touches the artwork's extremes", () => {
    for (const model of [ringWithDot(), roundedSquare(), lineS()]) {
      const b = modelBounds(model);
      const [left, right, top, bottom] = ["left", "right", "top", "bottom"].map(
        (side) => lines(guides(model, { extents: true })).find((l) => l.key === `extent:${side}`)!,
      );
      expect(left.x1).toBeCloseTo(b.x, 9);
      expect(right.x1).toBeCloseTo(b.x + b.width, 9);
      expect(top.y1).toBeCloseTo(b.y, 9);
      expect(bottom.y1).toBeCloseTo(b.y + b.height, 9);
      for (const l of [left, right, top, bottom]) expect(Math.hypot(l.x2 - l.x1, l.y2 - l.y1)).toBeCloseTo(ARTBOARD, 9);
    }
  });

  it("does not draw a helper on top of an edge of the logo", () => {
    expect(ofRole(guides(roundedSquare(), { extents: true, lines: true }), "extent")).toHaveLength(0);
    // Nor right beside one that is a hair off.
    const tilted = withShape(roundedSquare(), { id: "top", kind: "line", angle: -Math.PI / 2 + 0.008, offset: -196 });
    const top = ofRole(guides(tilted, { extents: true, lines: true }), "extent").filter((i) => i.key === "extent:top");
    expect(top).toHaveLength(0);
  });

  it("runs axes and diagonals through the artwork's centre", () => {
    const b = modelBounds(ringWithDot());
    const drawn = lines(guides(ringWithDot(), { axes: true, diagonals: true }));
    expect(drawn).toHaveLength(4);
    const [cx, cy] = [b.x + b.width / 2, b.y + b.height / 2];
    for (const l of drawn) {
      const cross = (l.x2 - l.x1) * (cy - l.y1) - (l.y2 - l.y1) * (cx - l.x1);
      expect(cross / Math.hypot(l.x2 - l.x1, l.y2 - l.y1)).toBeCloseTo(0, 6);
    }
    const mirrored = lines(guides({ ...ringWithDot(), mirrorX: 480 }, { axes: true }));
    expect(mirrored.find((l) => l.key === "axis:vertical")).toMatchObject({ x1: 480, x2: 480 });
  });
});

describe("centres and links", () => {
  it("marks concentric circles once", () => {
    expect(ofRole(guides(ringWithDot(), { centers: true }), "center").map((c) => c.key)).toEqual(["center:outer", "center:dot"]);
  });

  it("links circles that touch, directly or along one straight edge", () => {
    const [link] = lines(guides(lineS(), { links: true }));
    expect(link).toMatchObject({ x1: 500, x2: 500, key: "link:lower~upper" });
    expect(Math.abs(link.y1 - link.y2)).toBe(300);
    expect(lines(guides(roundedSquare(), { links: true }))).toHaveLength(4);
    expect(lines(guides(ringWithDot(), { links: true }))).toHaveLength(1);
  });

  it("leaves out long links and keeps the number down", () => {
    expect(lines(guides(roundedSquare(400, 100), { links: true }))).toHaveLength(0);
    expect(lines(guides(daisy(30), { links: true, maxCircles: 12 })).length).toBeLessThanOrEqual(12);
  });
});

describe("golden ratio", () => {
  const parse = (d: string) => (d.match(/-?[\d.]+/g) ?? []).map(Number);

  it("encloses the artwork in a golden rectangle that follows its orientation", () => {
    for (const [model, wide] of [[roundedSquare(), true], [lineS(), false]] as const) {
      const b = modelBounds(model);
      const g = goldenRectangle(b);
      expect(Math.max(g.width, g.height) / Math.min(g.width, g.height)).toBeCloseTo(PHI, 9);
      expect(g.width > g.height).toBe(wide);
      expect(g.x).toBeLessThanOrEqual(b.x + 1e-9);
      expect(g.y).toBeLessThanOrEqual(b.y + 1e-9);
      expect(g.x + g.width).toBeGreaterThanOrEqual(b.x + b.width - 1e-9);
      expect(g.y + g.height).toBeGreaterThanOrEqual(b.y + b.height - 1e-9);
    }
  });

  it("stays on the artboard for every artwork shape", () => {
    for (let ratio = 0.2; ratio < 5; ratio *= 1.03) {
      const width = ratio >= 1 ? ARTWORK_SIZE : ARTWORK_SIZE * ratio;
      const height = ratio >= 1 ? ARTWORK_SIZE / ratio : ARTWORK_SIZE;
      const g = goldenRectangle({ x: 500 - width / 2, y: 500 - height / 2, width, height });
      expect(Math.min(g.x, g.y)).toBeGreaterThanOrEqual(0);
      expect(Math.max(g.x + g.width, g.y + g.height)).toBeLessThanOrEqual(ARTBOARD);
      expect(Math.max(g.width / g.height, g.height / g.width)).toBeCloseTo(PHI, 9);
    }
  });

  it.each([
    ["wide", roundedSquare()],
    ["tall", lineS()],
  ])("draws a continuous, smooth spiral inside the %s rectangle", (_, model) => {
    const [spiral] = paths(guides(model, { goldenSpiral: true }));
    const g = goldenRectangle(modelBounds(model));
    const [sx, sy, ...rest] = parse(spiral.d.replace(/A/g, " "));
    let from = { x: sx, y: sy };
    let heading: Pt | null = null;
    let previous = 0;
    const count = rest.length / 7;
    expect(count).toBeGreaterThanOrEqual(6);
    for (let i = 0; i < count; i++) {
      const [r, ry, , large, sweep, x, y] = rest.slice(i * 7, i * 7 + 7);
      expect([ry, large, sweep]).toEqual([r, 0, 1]);
      const to = { x, y };
      // A quarter turn clockwise: the chord is r * sqrt 2 and the centre sits to its right.
      expect(Math.hypot(x - from.x, y - from.y)).toBeCloseTo(r * Math.SQRT2, 1);
      const centre = { x: (from.x + x) / 2 - (y - from.y) / 2, y: (from.y + y) / 2 + (x - from.x) / 2 };
      expect(arcSpan({ id: "", kind: "circle", cx: centre.x, cy: centre.y, r }, 1, from, to)).toBeCloseTo(Math.PI / 2, 2);
      const tangent = (p: Pt) => ({ x: -(p.y - centre.y) / r, y: (p.x - centre.x) / r });
      if (heading) {
        const t = tangent(from);
        expect(t.x * heading.x + t.y * heading.y).toBeCloseTo(1, 3);
        expect(previous / r).toBeCloseTo(PHI, 1);
      }
      heading = tangent(to);
      previous = r;
      expect(x).toBeGreaterThanOrEqual(g.x - 0.01);
      expect(x).toBeLessThanOrEqual(g.x + g.width + 0.01);
      expect(y).toBeGreaterThanOrEqual(g.y - 0.01);
      expect(y).toBeLessThanOrEqual(g.y + g.height + 0.01);
      from = to;
    }
    expect(Math.max(g.width, g.height) / parse(spiral.d)[2]).toBeCloseTo(PHI, 3);
  });

  it("steps concentric circles by phi", () => {
    const drawn = circles(guides(ringWithDot(), { phiCircles: true }));
    expect(drawn[0].r).toBeCloseTo(modelBounds(ringWithDot()).width / 2, 9);
    for (let i = 1; i < drawn.length; i++) expect(drawn[i - 1].r / drawn[i].r).toBeCloseTo(PHI, 9);
  });

  describe("rings on a golden scale", () => {
    const golden = { system: "golden" as const, strength: 1, halfSteps: false, divisions: 24 };
    const rings = (unit: number, proportions: GuideInput["proportions"] = golden) =>
      circles(guides(ringWithDot(), { phiCircles: true }, { proportions, report: { unit, labels: {}, placed: {}, onScale: 0, centred: 0, total: 3 } })).map((c) => c.r);
    const half = modelBounds(ringWithDot()).width / 2;

    it("are steps of that scale, from the largest that fits in the logo down", () => {
      for (const unit of [46.7, 20, 71.3, 300, 0.9]) {
        const drawn = rings(unit);
        expect(drawn).toHaveLength(5);
        for (const r of drawn) {
          const power = Math.log(r / unit) / Math.log(PHI);
          expect(power).toBeCloseTo(Math.round(power), 9);
        }
        for (let i = 1; i < drawn.length; i++) expect(drawn[i - 1] / drawn[i]).toBeCloseTo(PHI, 9);
        expect(drawn[0]).toBeLessThanOrEqual(half * 1.005);
        expect(drawn[0] * PHI).toBeGreaterThan(half * 1.005);
      }
    });

    it("run along a circle that spans the logo, even when it is a hair larger", () => {
      expect(rings(half / PHI ** 3)[0]).toBeCloseTo(half, 9);
      expect(rings((half * 1.002) / PHI ** 3)[0]).toBeCloseTo(half * 1.002, 9);
      expect(rings((half * 1.02) / PHI ** 3)[0]).toBeCloseTo((half * 1.02) / PHI, 9);
    });

    it("divide the logo's longer side when there is no such scale", () => {
      const plain = [0, 1, 2, 3, 4].map((k) => half / PHI ** k);
      for (const drawn of [rings(0), rings(46.7, { ...golden, system: "grid" }), rings(0, { ...golden, system: "none" })]) {
        drawn.forEach((r, k) => expect(r).toBeCloseTo(plain[k], 9));
      }
    });
  });
});

describe("module grid", () => {
  const proportions = { system: "grid" as const, strength: 1, halfSteps: false, divisions: 16 };
  const verticals = (d: string) => [...d.matchAll(/M([\d.]+) 0V/g)].map((m) => Number(m[1]));

  it("covers the artboard with modules through its centre, every fourth one major", () => {
    const [minor, major] = paths(guides(ringWithDot(), { modules: true }, { proportions }));
    expect(major.key).toBe("module:major");
    const all = [...verticals(minor.d), ...verticals(major.d)].sort((a, b) => a - b);
    expect(all).toHaveLength(25);
    all.slice(1).forEach((x, i) => expect(x - all[i]).toBeCloseTo(ARTWORK_SIZE / 16, 2));
    expect(verticals(major.d)).toEqual([20, 180, 340, 500, 660, 820, 980]);
  });

  it("falls back to major lines when modules are tiny, and to nothing without a size", () => {
    const tiny = paths(guides(ringWithDot(), { modules: true }, { proportions: { ...proportions, divisions: 200 } }));
    expect(tiny.map((p) => p.key)).toEqual(["module:major"]);
    expect(guides(ringWithDot(), { modules: true }, { proportions: { ...proportions, divisions: 0 } })).toEqual([]);
  });
});

describe("labels", () => {
  const models: [string, LogoModel][] = [
    ["ring", ringWithDot()],
    ["rounded square", roundedSquare()],
    ["S line", lineS()],
    ["30 circles", daisy(30)],
  ];

  it.each(models)("%s: on the artboard, apart from each other, next to their own circle", (_, model) => {
    const items = guides(model, { ...DEFAULT_GUIDES, maxCircles: 30 });
    const labels = texts(items);
    expect(labels).toHaveLength(ofRole(items, "circle").length);
    const boxes = labels.map((t) => labelBox(t.x, t.y, t.text, t.anchor));
    boxes.forEach((box, i) => {
      expect(Math.min(box.x, box.y)).toBeGreaterThanOrEqual(0);
      expect(Math.max(box.x + box.width, box.y + box.height)).toBeLessThanOrEqual(ARTBOARD);
      for (const other of boxes.slice(i + 1)) expect(boxesOverlap(box, other)).toBe(false);
      const c = model.shapes[labels[i].shapeId!] as CircleShape;
      const gap = Math.abs(Math.hypot(box.x + box.width / 2 - c.cx, box.y + box.height / 2 - c.cy) - c.r);
      expect(gap).toBeLessThan(45);
    });
  });

  it("reads the proportion report, else the radius", () => {
    const report = { unit: 100, labels: { outer: "φ³" }, placed: {}, onScale: 1, centred: 1, total: 3 };
    const labels = texts(guides(ringWithDot(), { circles: true, labels: true }, { report }));
    expect(labels.map((t) => t.text)).toEqual(["φ³", "R 185", "R 115"]);
  });

  it("keeps clear of the logo when there is room", () => {
    // Everything outside the square is free, so no label has to sit on the ink.
    for (const t of texts(guides(roundedSquare(), DEFAULT_GUIDES))) {
      const b = labelBox(t.x, t.y, t.text, t.anchor);
      const [x, y] = [b.x + b.width / 2 - 500, b.y + b.height / 2 - 500];
      const corner = Math.hypot(Math.max(0, Math.abs(x) - 190), Math.max(0, Math.abs(y) - 190));
      expect(corner).toBeGreaterThan(110);
    }
  });

  it("puts labels of mirrored circles in mirrored places", () => {
    const at = Object.fromEntries(texts(guides(roundedSquare(), DEFAULT_GUIDES)).map((t) => [t.shapeId, labelBox(t.x, t.y, t.text, t.anchor)]));
    expect(at.nw.x + at.nw.width / 2 - 500).toBeCloseTo(500 - (at.ne.x + at.ne.width / 2), 4);
    expect(at.nw.y).toBeCloseTo(at.ne.y, 4);
  });
});

describe("labels from one drawing to the next", () => {
  const EMPTY: LogoModel = { shapes: {}, layers: [], mirrorX: null, pairs: [] };
  type Circle = GuideInput["custom"][number];
  /** A drawing made of circles on a blank artboard. */
  const drawn = (custom: Circle[], previous?: GuideItem[], settings: Partial<GuideSettings> = DEFAULT_GUIDES) => {
    const model = combineShapes(EMPTY, custom.map((c) => ({ ...c, kind: "circle", op: "add" })));
    return guides(model, settings, { custom, centre: { x: 500, y: 500 }, previous });
  };
  const spots = (items: GuideItem[]) =>
    new Map(texts(items).map((t) => {
      const box = labelBox(t.x, t.y, t.text, t.anchor);
      return [t.shapeId!, { box, x: box.x + box.width / 2, y: box.y + box.height / 2 }];
    }));
  const still: Circle[] = [
    { id: "head", cx: 500, cy: 540, r: 197.8 },
    { id: "left", cx: 360, cy: 390, r: 46.7 },
    { id: "right", cx: 640, cy: 390, r: 46.7 },
  ];
  /** Drag a fourth circle from the lower left to the upper right, past the others. */
  const drag = (remember: boolean) => {
    const frames: GuideItem[][] = [];
    for (let i = 0; i <= 300; i++) {
      const moving = { id: "moving", cx: 240 + (520 * i) / 300, cy: 760 - (460 * i) / 300, r: 75.5 };
      frames.push(drawn([...still, moving], remember ? frames.at(-1) : undefined));
    }
    return frames.map(spots);
  };
  const jumps = (frames: ReturnType<typeof spots>[], id: string) =>
    frames.slice(1).filter((now, i) => Math.hypot(now.get(id)!.x - frames[i].get(id)!.x, now.get(id)!.y - frames[i].get(id)!.y) > 1).length;

  it("hold still while another circle is dragged past, and move once when it runs into them", () => {
    const frames = drag(true);
    const count = still.map((c) => jumps(frames, c.id));
    expect(Math.max(...count)).toBeLessThanOrEqual(2);
    // Without the drawing before to go by, they hop about.
    const afresh = drag(false);
    const before = still.reduce((sum, c) => sum + jumps(afresh, c.id), 0);
    expect(count.reduce((a, b) => a + b)).toBeLessThan(before / 5);
  });

  it("never overlap or leave the artboard on the way", () => {
    for (const frame of drag(true)) {
      const boxes = [...frame.values()].map((s) => s.box);
      expect(boxes).toHaveLength(4);
      boxes.forEach((box, i) => {
        expect(Math.min(box.x, box.y)).toBeGreaterThanOrEqual(0);
        expect(Math.max(box.x + box.width, box.y + box.height)).toBeLessThanOrEqual(ARTBOARD);
        for (const other of boxes.slice(i + 1)) expect(boxesOverlap(box, other)).toBe(false);
      });
    }
  });

  it("do not go back when what pushed them away has gone", () => {
    const [head] = still;
    const only = { ...DEFAULT_GUIDES, extents: false, axes: false };
    const alone = drawn([head], undefined, only);
    const home = spots(alone).get("head")!;
    // Comes in from the right until its edge has crossed the label, and leaves the same way.
    const path = [...Array(41).keys()].map((i) => 160 - 4 * Math.min(i, 40 - i));
    let items = drawn([head, { id: "visitor", cx: home.x + path[0], cy: home.y, r: 100 }], alone, only);
    const seen = [spots(items)];
    for (const away of path) {
      items = drawn([head, { id: "visitor", cx: home.x + away, cy: home.y, r: 100 }], items, only);
      seen.push(spots(items));
    }
    expect(seen[0].get("head")!.x).toBeCloseTo(home.x, 6);
    expect(jumps(seen, "head")).toBe(1);
  });

  it("go along with their own circle", () => {
    const model = ringWithDot();
    const dot = model.shapes.dot as CircleShape;
    const settings = { circles: true, labels: true };
    let items = guides(model, settings);
    const from = spots(items).get("dot")!;
    for (let i = 1; i <= 30; i++) items = guides(withShape(model, { ...dot, cx: dot.cx + i, cy: dot.cy - i }), settings, { previous: items });
    const to = spots(items).get("dot")!;
    expect(to.x - from.x).toBeCloseTo(30, 6);
    expect(to.y - from.y).toBeCloseTo(-30, 6);
  });

  it("have settled after one drawing", () => {
    for (const model of [ringWithDot(), roundedSquare(), lineS(), daisy(30)]) {
      const once = guides(model, { ...ALL, maxCircles: 30 });
      const twice = guides(model, { ...ALL, maxCircles: 30 }, { previous: once });
      expect(twice.map((i) => i.key)).toEqual(once.map((i) => i.key));
      const [a, b] = [spots(once), spots(twice)];
      for (const [id, spot] of a) expect(Math.hypot(b.get(id)!.x - spot.x, b.get(id)!.y - spot.y)).toBeLessThan(1e-6);
    }
  });
});

describe("buildGuides as a whole", () => {
  const input = (model: LogoModel) => guides(model, { ...ALL, maxCircles: 30 }, { custom: [{ id: "mine", cx: 300, cy: 700, r: 60 }] });

  it("gives every item its own key", () => {
    for (const model of [ringWithDot(), roundedSquare(), lineS(), daisy(30)]) {
      const keys = input(model).map((i) => i.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it("keeps keys and paint order while a circle is dragged", () => {
    const model = ringWithDot();
    const dot = model.shapes.dot as CircleShape;
    const stable = (m: LogoModel) => input(m).map((i) => i.key).filter((k) => !k.endsWith(":leader"));
    const before = stable(model);
    for (let i = 1; i <= 20; i++) {
      expect(stable(withShape(model, { ...dot, cx: dot.cx - i, cy: dot.cy + i / 2, r: dot.r + i / 4 }))).toEqual(before);
    }
  });

  it("draws nothing by itself, and copes with an empty model", () => {
    expect(guides(ringWithDot(), {})).toEqual([]);
    const empty: LogoModel = { shapes: {}, layers: [], mirrorX: null, pairs: [] };
    for (const item of guides(empty, ALL)) expect(JSON.stringify(item)).not.toMatch(/null|NaN/);
  });

  it("is fast enough to run on every pointer move", () => {
    const model = daisy(30);
    for (let i = 0; i < 20; i++) input(model);
    const start = performance.now();
    for (let i = 0; i < 50; i++) input(model);
    // Around 0.5 ms on a laptop; the limit leaves room for a busy machine.
    expect((performance.now() - start) / 50).toBeLessThan(5);
  });
});
