import { describe, expect, it } from "vitest";
import { signedArea } from "./contour";
import { lineS, ringWithDot, roundedSquare } from "./fixtures";
import { dist, refreshJoints } from "./geometry";
import { sampleLoop } from "./path";
import { makeField } from "./raster";
import { blank, rasterize, seeded, sketch, strokePolyline } from "./test-raster";
import { DEFAULT_TRACE_OPTIONS, traceImage } from "./trace";
import { ARTWORK_SIZE, TraceError, type LogoModel, type Pt, type RasterImage, type TraceOptions, type TraceResult } from "./types";

const trace = (image: RasterImage, options: Partial<TraceOptions> = {}) =>
  traceImage(image, { ...DEFAULT_TRACE_OPTIONS, ...options });

/** Several tests look at the same few drawings. */
function once<T>(make: () => T): () => T {
  let made: { value: T } | null = null;
  return () => (made ??= { value: make() }).value;
}

const pathsOf = (t: TraceResult) => t.layers.flatMap((l) => l.paths);

interface Curve {
  points: Pt[];
  closed: boolean;
}

function distanceTo(p: Pt, { points, closed }: Curve): number {
  let best = Infinity;
  for (let i = closed ? 0 : 1; i < points.length; i++) {
    const a = points[(i || points.length) - 1];
    const b = points[i];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2);
  }
  return Math.sqrt(best);
}

/** How far the trace and the model it was drawn from are apart, in artboard units, both ways. */
function compare(model: LogoModel, t: TraceResult) {
  const k = t.imageBox.width / 1000;
  const place = (p: Pt) => ({ x: t.imageBox.x + p.x * k, y: t.imageBox.y + p.y * k });
  const loops = model.layers.flatMap((l) => l.loops);
  const truth = loops.map((loop) => ({ closed: loop.closed, points: sampleLoop(model, loop, 2).map(place) }));
  const corners = loops.flatMap((l) => l.joints.filter((j) => j.kind === "corner").map(place));
  const edge: number[] = [];
  const corner: number[] = [];
  const measure = (from: Curve[], to: Curve[]) => {
    for (const p of from.flatMap((c) => c.points)) {
      const gap = Math.min(...to.map((c) => distanceTo(p, c)));
      (corners.some((c) => dist(c, p) < 6) ? corner : edge).push(gap);
    }
  };
  measure(pathsOf(t), truth);
  measure(truth, pathsOf(t));
  return {
    mean: edge.reduce((a, b) => a + b, 0) / edge.length,
    max: Math.max(...edge),
    corner: Math.max(0, ...corner),
  };
}

/** Largest distance between the artwork and its own mirror image. */
function asymmetry(t: TraceResult) {
  const paths = pathsOf(t);
  return Math.max(
    ...paths.flatMap((c) => c.points.map((p) => Math.min(...paths.map((o) => distanceTo({ x: 2 * t.mirror.x - p.x, y: p.y }, o))))),
  );
}

function errorFrom(run: () => unknown): Error {
  try {
    run();
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected this to throw");
}

/** Set the pixels inside a shape, without antialiasing. */
function paint(img: RasterImage, inside: (x: number, y: number) => boolean, color: [number, number, number]) {
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) if (inside(x + 0.5, y + 0.5)) img.data.set([...color, 255], (y * img.width + x) * 4);
  }
  return img;
}

const SHEET = 700;

/** Someone tracing these points by hand with a dark pen on flat paper. */
function drawn(shapes: { at: (turn: number) => Pt; closed?: boolean; pen?: number }[], wobble = 4): RasterImage {
  const image = blank(SHEET, "#efeae0");
  const k = SHEET / 1000;
  const random = seeded(3);
  for (const { at, closed = true, pen = 8 } of shapes) {
    const phase = Array.from({ length: 6 }, () => random() * 6.28);
    let length = 0;
    const points = Array.from({ length: 501 }, (_, i) => {
      const p = at(i / 500);
      if (i) length += dist(p, at((i - 1) / 500));
      const sway = (o: number) =>
        (Math.sin(length / 47 + phase[o]) + 0.7 * Math.sin(length / 109 + phase[o + 1]) + 0.35 * Math.sin(length / 15 + phase[o + 2])) / 2.05;
      return { x: (p.x + wobble * sway(0)) * k, y: (p.y + wobble * sway(3)) * k };
    });
    strokePolyline(image, points, closed, pen * k, [42, 42, 48]);
  }
  return image;
}

/** The same picture on paper with a grain, as in a photo. */
function photographed(image: RasterImage): RasterImage {
  const random = seeded(9);
  for (let i = 0; i < image.data.length; i++) if (i % 4 < 3) image.data[i] *= 1 + (random() - 0.5) * 0.06;
  return image;
}

const sum = (count: number, of: (i: number) => number) => {
  let total = 0;
  for (let i = 0; i < count; i++) total += of(i);
  return total;
};

/** What JPEG does to a picture: colour at half the size, and coarse steps for the waves that each block of 8 by 8 is made of. */
function compressed(image: RasterImage, quality: number): RasterImage {
  const { width, height, data } = image;
  const wave = Array.from({ length: 64 }, (_, i) => (i < 8 ? Math.SQRT1_2 : 1) * 0.5 * Math.cos((((i % 8) * 2 + 1) * (i >> 3) * Math.PI) / 16));
  // Along the rows and turned over, so that twice does the columns as well.
  const toWaves = (from: number[]) => from.map((_, i) => sum(8, (x) => from[(i % 8) * 8 + x] * wave[(i >> 3) * 8 + x]));
  const fromWaves = (from: number[]) => from.map((_, i) => sum(8, (u) => from[(i % 8) * 8 + u] * wave[u * 8 + (i >> 3)]));
  const coarse = quality < 50 ? 50 / quality : 2 - quality / 50;
  const fromColor = [[0.299, 0.587, 0.114], [-0.169, -0.331, 0.5], [0.5, -0.419, -0.081]];
  const toColor = [[1, 0, 1.402], [1, -0.344, -0.714], [1, 1.772, 0]];
  const planes = fromColor.map((mix, c) => {
    const cell = c ? 2 : 1;
    const plane = makeField(Math.ceil(width / cell), Math.ceil(height / cell));
    const inside = (x: number, y: number) => Math.min(plane.height - 1, y) * plane.width + Math.min(plane.width - 1, x);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        plane.data[inside(Math.floor(x / cell), Math.floor(y / cell))] += sum(3, (k) => mix[k] * data[(y * width + x) * 4 + k]) / cell ** 2;
      }
    }
    for (let y = 0; y < plane.height; y += 8) {
      for (let x = 0; x < plane.width; x += 8) {
        const at = Array.from({ length: 64 }, (_, i) => inside(x + (i % 8), y + (i >> 3)));
        const steps = toWaves(toWaves(at.map((i) => plane.data[i]))).map((v, i) => {
          const step = Math.max(1, coarse * (c ? 20 : 12) * (1 + 0.6 * ((i % 8) + (i >> 3))));
          return Math.round(v / step) * step;
        });
        fromWaves(fromWaves(steps)).forEach((v, i) => (plane.data[at[i]] = v));
      }
    }
    // Blended back to full size, as browsers do.
    return (x: number, y: number) => {
      const [u, v] = [(x + 0.5) / cell - 0.5, (y + 0.5) / cell - 0.5];
      return sum(4, (k) => {
        const [i, j] = [Math.floor(u) + (k & 1), Math.floor(v) + (k >> 1)];
        return (1 - Math.abs(u - i)) * (1 - Math.abs(v - j)) * plane.data[inside(Math.max(0, i), Math.max(0, j))];
      });
    };
  });
  const out = new Uint8ClampedArray(data);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = planes.map((plane) => plane(x, y));
      toColor.forEach((mix, k) => (out[(y * width + x) * 4 + k] = sum(3, (c) => mix[c] * color[c])));
    }
  }
  return { width, height, data: out };
}

const ringSketch = once(() => sketch(ringWithDot(), { size: 700 }));
const tracedRing = once(() => trace(ringSketch()));
const tracedHeart = once(() => trace(heart()));

const circleAt = (cx: number, cy: number, r: number) => (turn: number) => ({
  x: cx + r * Math.cos(turn * Math.PI * 2),
  y: cy + r * Math.sin(turn * Math.PI * 2),
});

function heart(tilt = 0): RasterImage {
  const at = (turn: number) => {
    const a = turn * Math.PI * 2;
    const x = 16 * Math.sin(a) ** 3 * 18;
    const y = -(13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)) * 18;
    return { x: 500 + x * Math.cos(tilt) - y * Math.sin(tilt), y: 480 + x * Math.sin(tilt) + y * Math.cos(tilt) };
  };
  return drawn([{ at }]);
}

describe("clean artwork", () => {
  it.each([
    ["transparent", null],
    ["white", "#ffffff"],
  ])("follows the edge to a fraction of a unit on a %s background", (_, background) => {
    for (const model of [ringWithDot(), roundedSquare()]) {
      const t = trace(rasterize(model, 1000, background));
      expect(t).toMatchObject({ kind: "solid", detectedKind: "solid", rough: false });
      expect(pathsOf(t)).toHaveLength(model.layers[0].loops.length);
      const off = compare(model, t);
      expect(off.mean).toBeLessThan(0.1);
      expect(off.max).toBeLessThan(0.35);
      expect(off.corner).toBeLessThan(1);
    }
  });

  it("stays close for small uploads", () => {
    const off = compare(ringWithDot(), trace(rasterize(ringWithDot(), 200)));
    expect(off.mean).toBeLessThan(0.35);
    expect(off.max).toBeLessThan(1);
  });

  it("reads white artwork, on transparency and on black", () => {
    const model = ringWithDot();
    model.layers[0].color = "#ffffff";
    for (const background of [null, "#000000"]) {
      const t = trace(rasterize(model, 300, background));
      expect(t.layers.map((l) => l.color)).toEqual(["#ffffff"]);
      expect(compare(model, t).mean).toBeLessThan(0.2);
    }
  });

  it("ignores compression noise and specks", () => {
    const random = seeded(5);
    const image = rasterize(roundedSquare(), 500, "#ffffff");
    for (let i = 0; i < image.data.length; i++) if (i % 4 < 3) image.data[i] += (random() - 0.5) * 14;
    paint(image, (x, y) => Math.hypot(x - 40, y - 40) < 3 || Math.hypot(x - 460, y - 60) < 2, [20, 20, 20]);
    const t = trace(image);
    expect(pathsOf(t)).toHaveLength(1);
    expect(compare(roundedSquare(), t).max).toBeLessThan(1);
  });

  it("finds a large filled shape on unevenly lit, grainy paper", () => {
    const random = seeded(5);
    const image = rasterize(roundedSquare(), 600, "#f0ece2");
    for (let y = 0; y < 600; y++) {
      for (let x = 0; x < 600; x++) {
        const o = (y * 600 + x) * 4;
        const shade = 1 - 0.25 * (x / 600) + (random() - 0.5) * 0.06;
        for (let c = 0; c < 3; c++) image.data[o + c] *= shade;
      }
    }
    const t = trace(image);
    expect(t).toMatchObject({ kind: "solid", rough: true });
    expect(compare(roundedSquare(), t).max).toBeLessThan(2);
  });

  it("stacks colours so that a layer runs on underneath the ones above it", () => {
    const image = blank(600, "#ffffff");
    paint(image, (x, y) => x > 100 && x < 500 && y > 100 && y < 500, [18, 58, 122]);
    paint(image, (x, y) => Math.hypot(x - 300, y - 300) < 90, [255, 198, 43]);
    const { layers } = trace(image);
    expect(layers.map((l) => l.color)).toEqual(["#123a7a", "#ffc62b"]);
    // No hole in the square: nothing shows through if the disc is moved.
    expect(layers.map((l) => l.paths.length)).toEqual([1, 1]);
  });

  it("turns a gradient into one average colour", () => {
    const image = rasterize(roundedSquare(), 500);
    for (let y = 0; y < 500; y++) {
      for (let x = 0; x < 500; x++) image.data.set([40 + y * 0.4, 60, 240 - y * 0.4], (y * 500 + x) * 4);
    }
    const t = trace(image);
    expect(t.layers).toHaveLength(1);
    const [r, , b] = [1, 3, 5].map((i) => parseInt(t.layers[0].color.slice(i, i + 2), 16));
    expect(Math.abs(r - 140)).toBeLessThan(15);
    expect(Math.abs(b - 140)).toBeLessThan(15);
  });
});

const INK: [number, number, number] = [20, 20, 20];

/** A round solid spot. All in pixels. */
const dot = (image: RasterImage, x: number, y: number, width: number, color = INK) => strokePolyline(image, [{ x, y }, { x, y }], false, width, color);

describe("small parts", () => {
  /** A large disc on white with something small beside it. */
  const besideDisc = (size: number, draw: (image: RasterImage) => void) => {
    const image = blank(size, "#ffffff");
    strokePolyline(image, [{ x: size * 0.4, y: size * 0.55 }, { x: size * 0.4, y: size * 0.55 }], false, size * 0.7, INK);
    draw(image);
    return image;
  };
  it("keeps a dot a few pixels wide outside the main shape", () => {
    const t = trace(besideDisc(1000, (image) => dot(image, 940, 100, 8)));
    expect(pathsOf(t)).toHaveLength(2);
    expect(t.leftOut).toBeUndefined();
    const k = t.imageBox.width / 1000;
    const [, { points }] = pathsOf(t);
    const box = { x: Math.min(...points.map((p) => p.x)), width: Math.max(...points.map((p) => p.x)) - Math.min(...points.map((p) => p.x)) };
    expect((box.x - t.imageBox.x) / k).toBeCloseTo(936, 0);
    expect(box.width / k).toBeCloseTo(8, 0);
  });

  it("keeps a registered mark, with the letter inside its ring", () => {
    const t = trace(
      besideDisc(1000, (image) => {
        const ring = Array.from({ length: 60 }, (_, i) => ({ x: 900 + 12 * Math.cos((i / 60) * Math.PI * 2), y: 120 + 12 * Math.sin((i / 60) * Math.PI * 2) }));
        strokePolyline(image, ring, true, 2, INK);
        strokePolyline(image, [{ x: 897, y: 126 }, { x: 897, y: 114 }, { x: 902, y: 114 }, { x: 902, y: 120 }, { x: 897, y: 120 }], false, 2, INK);
        strokePolyline(image, [{ x: 899, y: 120 }, { x: 904, y: 126 }], false, 2, INK);
      }),
    );
    // The disc, the ring's two edges, the letter and the hole in it.
    expect(pathsOf(t)).toHaveLength(5);
    expect(t.leftOut).toBeUndefined();
  });

  it("keeps the dots of small letters", () => {
    const t = trace(
      besideDisc(1200, (image) => {
        for (const x of [950, 1000, 1050]) paint(image, (u, v) => Math.abs(u - x) < 2 && ((v > 600 && v < 624) || (v > 591 && v < 595)), INK);
      }),
    );
    expect(pathsOf(t)).toHaveLength(7);
  });

  it("keeps a small part in its own colour", () => {
    const image = besideDisc(1000, (it) => dot(it, 940, 100, 10, [220, 30, 40]));
    dot(image, 400, 550, 10, [250, 200, 0]);
    const t = trace(image);
    expect(t.layers.map((l) => [l.color, l.paths.length]).sort()).toEqual([["#141414", 1], ["#dc1e28", 1], ["#fac800", 1]]);
  });

  it("says how many it had to leave out", () => {
    const t = trace(besideDisc(1000, (image) => [100, 200, 300].forEach((y) => paint(image, (u, v) => Math.abs(u - 940) < 1 && Math.abs(v - y) < 1, INK))));
    expect(pathsOf(t)).toHaveLength(1);
    expect(t.leftOut).toEqual({ specks: 3 });
    expect(trace(rasterize(ringWithDot(), 300)).leftOut).toBeUndefined();
  });

  it("does not call dust on paper a part", () => {
    const image = sketch(ringWithDot(), { size: 700 });
    for (const [x, y] of [[60, 80], [640, 90], [350, 350], [80, 600]]) dot(image, x, y, 4, [60, 60, 60]);
    const t = trace(image);
    expect(t.rough).toBe(true);
    expect(pathsOf(t)).toHaveLength(2);
    expect(t.leftOut).toBeUndefined();
  });

  it("keeps a small filled dot beside a large filled shape on paper", () => {
    const random = seeded(9);
    const image = besideDisc(1000, (it) => dot(it, 900, 150, 26));
    for (let i = 0; i < image.data.length; i++) if (i % 4 < 3) image.data[i] = image.data[i] * 0.85 * (1 + (random() - 0.5) * 0.08);
    for (let y = 0; y < 1000; y++) for (let x = 0; x < 1000; x++) for (let c = 0; c < 3; c++) image.data[(y * 1000 + x) * 4 + c] *= 1 - 0.2 * (x / 1000);
    const t = trace(image);
    expect(t).toMatchObject({ kind: "solid", rough: true });
    expect(pathsOf(t)).toHaveLength(2);
  });
});

describe("thin bands in a second colour", () => {
  const circle = Array.from({ length: 240 }, (_, i) => ({ x: 350.3 + 250 * Math.cos((i / 120) * Math.PI), y: 350 + 250 * Math.sin((i / 120) * Math.PI) }));
  /** A pink disc of radius 250. */
  const disc = () => {
    const image = blank(700, "#ffffff");
    dot(image, 350.3, 350, 500, [255, 136, 136]);
    return image;
  };
  const outlined = (width: number) => {
    const image = disc();
    strokePolyline(image, circle, true, width, [0, 0, 255]);
    return image;
  };
  /** From the leftmost to the rightmost point of each path, in pixels of the upload. */
  const widths = (t: TraceResult) =>
    t.layers.map((l) => l.paths.map(({ points }) => (Math.max(...points.map((p) => p.x)) - Math.min(...points.map((p) => p.x))) / t.pixelSize!));

  it.each([1.5, 2, 2.5, 3, 4])("keeps an outline %d pixels thick", (width) => {
    const t = trace(outlined(width));
    // The line lies on top of the disc: two shapes of nearly the same size would be evened out later.
    expect(t.layers.map((l) => l.color)).toEqual(["#ff8888", "#0000ff"]);
    const [[body], [outer, inner]] = widths(t);
    expect(t.layers[1].paths).toHaveLength(2);
    expect(Math.abs(body - (500 + width))).toBeLessThan(0.8);
    expect(Math.abs(outer - (500 + width))).toBeLessThan(0.8);
    expect(Math.abs(outer - inner - 2 * width)).toBeLessThan(0.8);
    expect(t.leftOut).toBeUndefined();
  });

  it("keeps a line across a shape", () => {
    const image = disc();
    strokePolyline(image, [{ x: 200, y: 280 }, { x: 500, y: 420 }], false, 2, [20, 20, 90]);
    const t = trace(image);
    expect(t.layers.map((l) => [l.color, l.paths.length])).toEqual([["#ff8888", 1], ["#14145a", 1]]);
    expect(t.leftOut).toBeUndefined();
  });

  it("counts one that is too thin to be drawn", () => {
    const t = trace(outlined(0.8));
    expect(t.layers.map((l) => l.color)).toEqual(["#ff8888"]);
    expect(t.leftOut).toEqual({ strips: 1 });
  });

  const threeColors = () => {
    const image = disc();
    dot(image, 480, 350, 300, [30, 60, 160]);
    dot(image, 200, 350, 120, [250, 200, 0]);
    return image;
  };

  it("does not take the soft edge between two colours for one", () => {
    const t = trace(threeColors());
    expect(t.layers).toHaveLength(3);
    expect(t.leftOut).toBeUndefined();
  });

  it.each([90, 75])("keeps an outline in a file that was compressed to %d", (quality) => {
    const t = trace(compressed(outlined(3), quality));
    expect(t.rough).toBe(false);
    expect(t.layers).toHaveLength(2);
    const [[body], [outer, inner]] = widths(t);
    expect(Math.abs(body - 503)).toBeLessThan(1.5);
    expect(Math.abs(outer - inner - 6)).toBeLessThan(1.5);
  });

  it.each([75, 50, 35])("does not take what compression to %d leaves along an edge for one", (quality) => {
    const bars = blank(700, "#5a5ad6");
    for (const x of [100, 251, 402, 553]) paint(bars, (px, py) => px > x && px < x + 71 && py > 60 && py < 640, [255, 255, 255]);
    for (const [image, colors] of [[threeColors(), 3], [bars, 1]] as const) {
      const t = trace(compressed(image, quality));
      expect(t.rough).toBe(false);
      expect(t.layers).toHaveLength(colors);
      expect(t.leftOut).toBeUndefined();
    }
  });
});

describe("solid parts of a sketch", () => {
  const PEN_INK: [number, number, number] = [44, 44, 50];
  const place = (t: TraceResult, x: number, y: number) => ({ x: t.imageBox.x + x * t.pixelSize!, y: t.imageBox.y + y * t.pixelSize! });
  /** The closed path that goes around this spot most tightly. */
  const around = (paths: TraceResult["layers"][number]["paths"], c: Pt) =>
    paths
      .filter(({ points }) => Math.min(...points.map((p) => p.x)) < c.x && Math.max(...points.map((p) => p.x)) > c.x && Math.min(...points.map((p) => p.y)) < c.y && Math.max(...points.map((p) => p.y)) > c.y)
      .sort((a, b) => Math.abs(signedArea(a.points)) - Math.abs(signedArea(b.points)))[0];
  /** That a path is the edge of a dot of this width, all in pixels of the upload. */
  const expectDot = (t: TraceResult, paths: TraceResult["layers"][number]["paths"], x: number, y: number, width: number) => {
    const centre = place(t, x, y);
    const radii = around(paths, centre).points.map((p) => dist(p, centre) / t.pixelSize!);
    expect(Math.max(...radii)).toBeLessThan(width / 2 + 1);
    expect(Math.min(...radii)).toBeGreaterThan(width / 2 - 1);
  };
  const withDot = (image: RasterImage, x: number, y: number, width: number) => {
    dot(image, x, y, width, PEN_INK);
    return image;
  };
  const cup = () => ({ at: circleAt(500, 500, 260) });

  it("adds an eye to an outline as a filled loop with the edge of its ink", () => {
    const plain = tracedRing();
    // In the white middle of the ring.
    const t = trace(withDot(sketch(ringWithDot(), { size: 700 }), 330, 370, 40));
    expect(t.kind).toBe("outline");
    expect(pathsOf(t)).toHaveLength(pathsOf(plain).length + 1);
    expectDot(t, pathsOf(t), 330, 370, 40);
    expect(t.leftOut).toBeUndefined();
  });

  it("cuts an eye out of a shape that is filled, and lets it be switched like any area", () => {
    const image = withDot(drawn([cup()]), 380, 330, 30);
    const t = trace(image);
    expect(t.kind).toBe("outline");
    expect(t.regions.map((r) => r.filled)).toEqual([true, false]);
    expect(pathsOf(t)).toHaveLength(2);
    expect(signedArea(pathsOf(t)[1].points)).toBeLessThan(0);
    expectDot(t, pathsOf(t), 380, 330, 30);
    const [body, eye] = t.regions;
    expect(pathsOf(trace(image, { regionFill: { [eye.id]: true } }))).toHaveLength(1);
    // With the body left open, the eye is what there is to see.
    const open = trace(image, { regionFill: { [body.id]: false } });
    expect(pathsOf(open)).toHaveLength(1);
    expectDot(open, pathsOf(open), 380, 330, 30);
    expect(open.imageBox).toEqual(t.imageBox);
  });

  it.each([
    ["wider than the pen", 36],
    ["as wide as the pen", 15],
  ])("keeps the dot of a line drawing as a filled shape: %s", (_, width) => {
    const image = () => sketch(lineS(), { pen: 20, wobble: 3, size: 700 });
    const plain = trace(image());
    const t = trace(withDot(image(), 560, 120, width));
    expect(t.kind).toBe("line");
    expect(t.layers.map((l) => [l.mode, l.paths.length])).toEqual([["stroke", 1], ["fill", 1]]);
    expect(t.layers[1]).toMatchObject({ color: t.layers[0].color, strokeWidth: 0 });
    expectDot(t, t.layers[1].paths, 560, 120, width);
    const width0 = (r: TraceResult) => r.layers[0].strokeWidth / r.pixelSize!;
    expect(width0(t)).toBeCloseTo(width0(plain), 1);
    expect(t.leftOut).toBeUndefined();
  });

  it("does not take a drawing for a filled shape because of a large eye", () => {
    const t = trace(withDot(drawn([cup()]), 350, 350, 110));
    expect(t.detectedKind).toBe("outline");
    expect(pathsOf(t)).toHaveLength(2);
  });

  it("evens out a pair of eyes, each as large as it was drawn", () => {
    const image = withDot(withDot(drawn([cup()]), 290, 300, 20), 402, 309, 20);
    const t = trace(image);
    expect(t.mirror.applied).toBe(true);
    expect(pathsOf(t)).toHaveLength(3);
    expect(asymmetry(t)).toBeLessThan(0.3);
    for (const { points } of pathsOf(t).slice(1)) expect(Math.sqrt((-signedArea(points) * 4) / Math.PI) / t.pixelSize!).toBeCloseTo(20, 0);
  });

  it("never mirrors a single dot away", () => {
    const image = withDot(heart(), 560, 120, 24);
    const t = trace(image);
    expect(t.mirror.applied).toBe(false);
    expect(pathsOf(t)).toHaveLength(2);
    // Told to mirror, it is copied with its half, or gone with it.
    expect(pathsOf(trace(image, { mirror: "right" }))).toHaveLength(3);
    expect(pathsOf(trace(image, { mirror: "on" }))).toHaveLength(1);
    const marker = withDot(paperDisc(), 630, 90, 14);
    expect(trace(marker).mirror.applied).toBe(false);
    expect(pathsOf(trace(marker))).toHaveLength(2);
  });

  it("does not leave the rim of a dot that belongs to the other half", () => {
    // Drawn just left of the axis, so that a sliver of it reaches over.
    const image = withDot(sketch(ringWithDot(), { size: 700 }), 334, 370, 44);
    expect(pathsOf(trace(image, { mirror: "on" }))).toHaveLength(3);
    const right = trace(image, { mirror: "right" });
    expect(pathsOf(right)).toHaveLength(2);
  });

  it("copies the dots of the half that is kept in a line drawing", () => {
    const image = withDot(sketch(lineS(), { pen: 20, wobble: 3, size: 700 }), 560, 120, 30);
    const right = trace(image, { mirror: "right" });
    expect(right.layers.map((l) => l.mode)).toEqual(["stroke", "fill"]);
    expect(right.layers[1].paths).toHaveLength(2);
    const left = trace(image, { mirror: "on" });
    expect(left.layers.map((l) => l.mode)).toEqual(["stroke"]);
    expect(left.source!.map((l) => l.mode)).toEqual(["stroke", "fill"]);
  });

  /** A marker disc on grainy paper. */
  const paperDisc = () => photographed(withDot(blank(700, "#dad7cc"), 340, 360, 420));

  it("keeps a small dot beside a marker drawing if it is clearly inked, and drops dust", () => {
    expect(trace(paperDisc())).toMatchObject({ kind: "solid", rough: true });
    const t = trace(withDot(paperDisc(), 630, 90, 9));
    expect(pathsOf(t)).toHaveLength(2);
    expectDot(t, pathsOf(t), 630, 90, 9);
    expect(pathsOf(trace(withDot(paperDisc(), 630, 90, 3)))).toHaveLength(1);
    const pale = paperDisc();
    dot(pale, 630, 90, 9, [150, 148, 140]);
    expect(pathsOf(trace(pale))).toHaveLength(1);
  });

  it("does not take the crumbs that compression leaves along an edge for dots", () => {
    const image = blank(700, "#dad7cc");
    // A faint line that is dark enough here and there.
    strokePolyline(image, [{ x: 640, y: 80 }, { x: 640, y: 640 }], false, 5, [142, 140, 134]);
    for (let y = 80; y < 640; y += 40) strokePolyline(image, [{ x: 640, y }, { x: 641, y: y + 10 }], false, 2, PEN_INK);
    const t = trace(photographed(withDot(image, 340, 360, 420)));
    expect(t).toMatchObject({ kind: "solid", rough: true });
    expect(pathsOf(t)).toHaveLength(1);
  });

  it("counts a solid part that hangs on to the outline", () => {
    const t = trace(withDot(sketch(roundedSquare(), { size: 700 }), 350, 140, 44));
    expect(t.kind).toBe("outline");
    expect(t.leftOut).toEqual({ solids: 1 });
  });
});

describe("lines that enclose nothing", () => {
  const leaf = [
    { at: (turn: number) => ({ x: 200 + 600 * turn, y: 500 - 220 * Math.sin(Math.PI * turn) }), closed: false },
    { at: (turn: number) => ({ x: 200 + 600 * turn, y: 500 + 220 * Math.sin(Math.PI * turn) }), closed: false },
  ];
  const vein = { at: (turn: number) => ({ x: 200 + 450 * turn, y: 500 }), closed: false };
  const sideVein = { at: (turn: number) => ({ x: 420 + 90 * turn, y: 500 - 120 * turn }), closed: false };
  const stem = { at: (turn: number) => ({ x: 800 + 130 * turn, y: 500 + 60 * turn }), closed: false };

  it("counts those that a filled outline leaves out", () => {
    expect(trace(drawn(leaf), { kind: "outline" }).leftOut).toBeUndefined();
    expect(trace(drawn([...leaf, vein]), { kind: "outline" }).leftOut).toEqual({ lines: 1 });
    expect(trace(drawn([...leaf, vein, sideVein]), { kind: "outline" }).leftOut).toEqual({ lines: 2 });
    expect(trace(drawn([...leaf, stem]), { kind: "outline" }).leftOut).toEqual({ lines: 1 });
    // Read as lines, all of it is there.
    expect(trace(drawn([...leaf, vein]), { kind: "line" }).leftOut).toBeUndefined();
  });

  it("says nothing of a line that divides a shape", () => {
    const divide = { at: (turn: number) => ({ x: 200 + 600 * turn, y: 500 }), closed: false };
    expect(trace(drawn([...leaf, divide]), { kind: "outline" }).leftOut).toBeUndefined();
    expect(tracedRing().leftOut).toBeUndefined();
  });
});

describe("reading an upload again", () => {
  const upload = sketch(ringWithDot(), { size: 320 });

  it("gives the same whatever was asked for before", () => {
    const settings: Partial<TraceOptions>[] = [{ gapClose: 0.9 }, { kind: "solid" }, { kind: "line" }, {}];
    const fresh = settings.map((s) => trace({ ...upload }, s));
    for (const i of [3, 1, 2, 0, 3]) expect(trace(upload, settings[i])).toEqual(fresh[i]);
  });

  it("does not start from the pixels every time", () => {
    const image = { ...upload };
    trace(image);
    // Nothing would be found in an empty image.
    const emptied = Object.assign(image, { data: new Uint8ClampedArray(image.data.length).fill(255) });
    expect(pathsOf(trace(emptied, { kind: "solid" })).length).toBeGreaterThan(0);
  });
});

describe("placement on the artboard", () => {
  it("centres the artwork and says where the upload lies", () => {
    const image = rasterize(roundedSquare(150), 700);
    const t = trace(image);
    expect(Math.max(t.bounds.width, t.bounds.height)).toBeCloseTo(ARTWORK_SIZE, 3);
    expect(t.bounds.x + t.bounds.width / 2).toBeCloseTo(500, 3);
    expect(t.bounds.y + t.bounds.height / 2).toBeCloseTo(500, 3);
    expect(t.imageBox.width / t.imageBox.height).toBeCloseTo(1, 6);
    expect(t.pixelSize).toBeCloseTo(t.imageBox.width / 700, 6);
  });

  it("gives even points, no repeated first point, outer edges clockwise and holes the other way", () => {
    for (const t of [trace(rasterize(ringWithDot(), 700)), tracedRing()]) {
      const [outer, hole] = pathsOf(t);
      expect(signedArea(outer.points)).toBeGreaterThan(-signedArea(hole.points));
      expect(signedArea(hole.points)).toBeLessThan(0);
      for (const { points } of [outer, hole]) {
        points.forEach((p, i) => {
          const step = dist(p, points[(i + 1) % points.length]);
          expect(step).toBeGreaterThan(1);
          expect(step).toBeLessThan(2.1);
        });
      }
    }
  });
});

describe("outline sketches", () => {
  it("runs down the middle of the pen line", () => {
    const WOBBLE = 5;
    for (const model of [ringWithDot(), roundedSquare()]) {
      const t = trace(sketch(model, { wobble: WOBBLE, size: 700 }), { mirror: "off" });
      expect(t).toMatchObject({ kind: "outline", rough: true });
      expect(compare(model, t).max).toBeLessThan(WOBBLE + 1.5);
    }
  });

  it("bridges a gap once gapClose allows it, and only then calls it an outline", () => {
    const small = sketch(roundedSquare(), { gap: 40, size: 500 });
    const large = sketch(roundedSquare(), { gap: 130, size: 500 });
    expect(trace(small).kind).toBe("outline");
    expect(trace(small, { gapClose: 0 }).detectedKind).toBe("line");
    expect(trace(large).detectedKind).toBe("line");
    expect(trace(large, { gapClose: 1 }).kind).toBe("outline");
  });

  it("offers each enclosed region, filled by nesting, with stable ids", () => {
    const image = ringSketch();
    const t = tracedRing();
    expect(t.regions.map((r) => r.filled)).toEqual([true, false]);
    expect(t.regions.every((r) => r.d.startsWith("M") && r.d.endsWith("Z") && r.area > 1000)).toBe(true);
    const [ring, hole] = t.regions;

    const filled = trace(image, { regionFill: { [hole.id]: true } });
    expect(filled.regions.map((r) => [r.id, r.filled])).toEqual([[ring.id, true], [hole.id, true]]);
    expect(pathsOf(filled)).toHaveLength(1);
    expect(filled.imageBox).toEqual(t.imageBox);

    const swapped = trace(image, { regionFill: { [ring.id]: false, [hole.id]: true } });
    expect(pathsOf(swapped)).toHaveLength(1);
    expect(signedArea(pathsOf(swapped)[0].points)).toBeGreaterThan(0);
    expect(swapped.imageBox).toEqual(t.imageBox);
  });

  it("fills overlapping circles as one shape without a seam", () => {
    const t = trace(drawn([{ at: circleAt(400, 500, 220) }, { at: circleAt(600, 500, 220) }]));
    expect(t.kind).toBe("outline");
    expect(t.regions).toHaveLength(3);
    expect(t.regions.every((r) => r.filled)).toBe(true);
    expect(pathsOf(t)).toHaveLength(1);
  });

  it("falls back to the edge of the ink when there is nothing to fill in", () => {
    const t = trace(rasterize(roundedSquare(), 400), { kind: "outline" });
    expect(compare(roundedSquare(), t).max).toBeLessThan(0.5);
  });
});

describe("line drawings", () => {
  it("finds the centreline, its full length and its width", () => {
    const model = lineS();
    const clean = trace(rasterize(model, 600), { kind: "line" });
    const drawn = trace(sketch(model, { pen: 20, wobble: 3, size: 600 }));
    expect(clean).toMatchObject({ kind: "line", detectedKind: "solid", rough: false });
    expect(drawn).toMatchObject({ kind: "line", rough: true });
    const width = (t: TraceResult) => t.layers[0].strokeWidth / (t.imageBox.width / 1000);
    expect(width(clean) / model.layers[0].strokeWidth).toBeCloseTo(1, 1);
    expect(width(drawn) / 20).toBeCloseTo(1, 1);
    for (const t of [clean, drawn]) expect(pathsOf(t).map((p) => p.closed)).toEqual([false]);
    expect(compare(model, clean).max).toBeLessThan(1.5);
    expect(compare(model, drawn).max).toBeLessThan(4.5);
  });

  it("goes straight on where the line crosses itself", () => {
    // A ribbon: up, around, and down again across its own beginning.
    const at = (turn: number) => {
      const u = 2.8 * turn - 1.4;
      return { x: 500 + 300 * u * (u * u - 1), y: 250 + 250 * u * u };
    };
    const t = trace(drawn([{ at, closed: false, pen: 14 }]));
    expect(t.kind).toBe("line");
    expect(pathsOf(t).map((p) => p.closed)).toEqual([false]);
    const k = t.imageBox.width / 1000;
    const { points } = pathsOf(t)[0];
    const ends = [points[0], points[points.length - 1]];
    for (const turn of [0, 1]) {
      const p = { x: t.imageBox.x + at(turn).x * k, y: t.imageBox.y + at(turn).y * k };
      expect(Math.min(...ends.map((e) => dist(e, p)))).toBeLessThan(8);
    }
  });

  it("closes an outline that stops short of the corner another line starts from", () => {
    // A leaf drawn from its tip and round again, but not quite back to it, and its vein.
    const tip = { x: 180, y: 820 };
    const side = (bulge: number) => (turn: number) => ({
      x: tip.x + 640 * turn + bulge * Math.sin(Math.PI * turn),
      y: tip.y - 640 * turn + bulge * Math.sin(Math.PI * turn),
    });
    const outline = (turn: number) => (turn < 0.5 ? side(200)(turn * 2) : side(-200)(2 - turn * 2));
    const image = drawn([{ at: (turn) => outline(turn * 0.992), closed: false }, { at: (turn) => ({ x: tip.x + 430 * turn, y: tip.y - 430 * turn }), closed: false }], 2);
    const t = trace(photographed(image), { kind: "line" });
    expect(pathsOf(t).map((p) => p.closed)).toEqual([true, false]);
    const [rim, vein] = pathsOf(t);
    const corner = { x: t.imageBox.x + (tip.x * t.imageBox.width) / 1000, y: t.imageBox.y + (tip.y * t.imageBox.height) / 1000 };
    expect(distanceTo(corner, rim)).toBeLessThan(6);
    const ends = [vein.points[0], vein.points[vein.points.length - 1]];
    expect(Math.min(...ends.map((e) => distanceTo(e, rim)))).toBeLessThan(1);
  });

  it("keeps a closed stroke closed, also when the pen stopped just short", () => {
    for (const gap of [0, 12]) {
      expect(pathsOf(trace(sketch(roundedSquare(), { gap, size: 500 }), { kind: "line" })).map((p) => p.closed)).toEqual([true]);
    }
  });
});

describe("mirroring", () => {
  it("evens out a nearly symmetric drawing exactly", () => {
    const t = tracedHeart();
    expect(t.mirror.applied).toBe(true);
    expect(t.mirror.x).toBeCloseTo(500, 6);
    expect(t.bounds.x + t.bounds.width / 2).toBeCloseTo(500, 1);
    expect(asymmetry(t)).toBeLessThan(0.1);
    expect(asymmetry(trace(heart(), { mirror: "off" }))).toBeGreaterThan(1);
  });

  it("stands a leaning drawing upright first", () => {
    const [straight, leaning] = [tracedHeart(), trace(heart(0.08))];
    expect(leaning.mirror.applied).toBe(true);
    const [a, b] = [pathsOf(straight)[0], pathsOf(leaning)[0]];
    expect(Math.max(...b.points.map((p) => distanceTo(p, a)))).toBeLessThan(6);
  });

  it("keeps artwork symmetric that was built that way, down to its smallest detail", () => {
    const square = trace(rasterize(roundedSquare(), 300));
    expect(square.mirror.applied).toBe(true);
    expect(asymmetry(square)).toBeLessThan(0.1);
    // One corner a little tighter: hardly any area, but not a mistake.
    const odd = roundedSquare();
    odd.shapes.ne = { id: "ne", kind: "circle", cx: 710, cy: 290, r: 90 };
    const kept = trace(rasterize(refreshJoints(odd), 300));
    expect(kept.mirror.score).toBeGreaterThan(0.99);
    expect(kept.mirror.applied).toBe(false);
  });

  it("leaves asymmetric drawings and artwork as they are unless told to", () => {
    expect(tracedRing().mirror.applied).toBe(false);
    expect(trace(rasterize(ringWithDot(), 300)).mirror.applied).toBe(false);
    const forced = trace(rasterize(ringWithDot(), 300), { mirror: "on" });
    expect(forced.mirror.applied).toBe(true);
    expect(asymmetry(forced)).toBeLessThan(0.1);
  });

  describe("artwork that is not symmetric", () => {
    /** Nothing of the left half may move, and the right half has to be its mirror image. */
    const expectReflected = (t: TraceResult) => {
      expect(t.mirror).toMatchObject({ applied: true, reflected: true });
      expect(asymmetry(t)).toBeLessThan(0.1);
      const upload = t.source!.flatMap((l) => l.paths);
      const left = pathsOf(t).flatMap((path) => path.points.filter((p) => p.x < t.mirror.x - 2));
      expect(left.length).toBeGreaterThan(50);
      expect(Math.max(...left.map((p) => Math.min(...upload.map((o) => distanceTo(p, o)))))).toBeLessThan(0.5);
    };

    it("gets its left half copied over: a ring loses the bite on its right", () => {
      const t = trace(rasterize(ringWithDot(), 300), { mirror: "on" });
      expectReflected(t);
      const radii = pathsOf(t).map(({ points }) => points.map((p) => dist(p, { x: 500, y: 500 })));
      expect(radii).toHaveLength(2);
      for (const list of radii) expect(Math.max(...list) - Math.min(...list)).toBeLessThan(1.5);
    });

    it("gets its left half copied over: an apple with a bite and a leaf, a diagonal leaf", () => {
      const disc = (x: number, y: number, cx: number, cy: number, r: number) => Math.hypot(x - cx, y - cy) < r;
      const apple = paint(
        blank(600, "#ffffff"),
        (x, y) => (disc(x, y, 300, 340, 180) && !disc(x, y, 490, 320, 70)) || (disc(x, y, 300, 60, 90) && disc(x, y, 390, 150, 90)),
        [20, 20, 20],
      );
      const leaf = paint(blank(600, "#ffffff"), (x, y) => disc(x, y, 200, 400, 300) && disc(x, y, 400, 200, 300), [20, 120, 60]);
      for (const image of [apple, leaf]) expectReflected(trace(image, { mirror: "on" }));
      // The left half of the diagonal leaf, twice: one shape without a gap or a sliver down the middle.
      expect(pathsOf(trace(leaf, { mirror: "on" }))).toHaveLength(1);
    });

    it("keeps every colour of the left half", () => {
      const image = blank(400, "#ffffff");
      paint(image, (x, y) => x > 40 && x < 180 && y > 100 && y < 300, [200, 30, 30]);
      paint(image, (x, y) => x > 220 && x < 360 && y > 100 && y < 300, [30, 30, 200]);
      const t = trace(image, { mirror: "on" });
      expect(t.layers.map((l) => l.color)).toEqual(["#c81e1e"]);
      expect(pathsOf(t)).toHaveLength(2);
      expect(t.source!.map((l) => l.color).sort()).toEqual(["#1e1ec8", "#c81e1e"]);
    });

    it("mirrors about the body when something sticks out on one side", () => {
      // A cup with its handle on the right.
      const image = paint(
        blank(600, "#ffffff"),
        (x, y) => (x > 100 && x < 400 && y > 150 && y < 450) || (x >= 400 && x < 480 && y > 250 && y < 350),
        [20, 20, 20],
      );
      const t = trace(image, { mirror: "on" });
      expectReflected(t);
      expect(t.bounds.width / t.bounds.height).toBeCloseTo(1, 1);
    });

    it("leaves no sliver where something on the right begins just left of the middle", () => {
      const image = paint(
        blank(600, "#ffffff"),
        (x, y) => (x > 100 && x < 500 && y > 300 && y < 500) || (x > 297 && x < 420 && y > 100 && y <= 300),
        [20, 20, 20],
      );
      const t = trace(image, { mirror: "on" });
      expectReflected(t);
      expect(t.bounds.width / t.bounds.height).toBeCloseTo(2, 1);
      // A thin mast that stands in the middle is not a sliver.
      const mast = paint(
        blank(600, "#ffffff"),
        (x, y) => (x > 100 && x < 500 && y > 400 && y < 500) || (x > 297 && x < 303 && y > 100 && y <= 400) || (x > 303 && x < 420 && y > 100 && y < 200),
        [20, 20, 20],
      );
      expect(trace(mast, { mirror: "on" }).bounds.width / trace(mast, { mirror: "on" }).bounds.height).toBeCloseTo(1, 1);
    });

    it("works on sketches and on single lines", () => {
      const ring = trace(ringSketch(), { mirror: "on" });
      expectReflected(ring);
      expect(pathsOf(ring)).toHaveLength(2);
      const line = trace(sketch(lineS(), { size: 600, wobble: 3 }), { mirror: "on" });
      expect(line.kind).toBe("line");
      expectReflected(line);
      // Drawn through the axis in one go, not as two strokes that touch there.
      for (const { points, closed } of pathsOf(line)) if (!closed) for (const end of [points[0], points.at(-1)!]) expect(Math.abs(end.x - line.mirror.x)).toBeGreaterThan(5);
    });

    it("gets its right half copied over instead when asked to", () => {
      const cases: [RasterImage, Partial<TraceOptions>][] = [
        [rasterize(ringWithDot(), 300), {}],
        [ringSketch(), {}],
        [ringSketch(), { kind: "solid" }],
        [sketch(lineS(), { size: 600, wobble: 3 }), {}],
      ];
      for (const [image, options] of cases) {
        const t = trace(image, { ...options, mirror: "right" });
        expect(t.mirror).toMatchObject({ applied: true, reflected: true, kept: "right" });
        expect(asymmetry(t)).toBeLessThan(0.1);
        const upload = t.source!.flatMap((l) => l.paths);
        const right = pathsOf(t).flatMap((path) => path.points.filter((p) => p.x > t.mirror.x + 2));
        expect(right.length).toBeGreaterThan(50);
        expect(Math.max(...right.map((p) => Math.min(...upload.map((o) => distanceTo(p, o)))))).toBeLessThan(0.5);
      }
      expect(trace(rasterize(ringWithDot(), 300), { mirror: "on" }).mirror.kept).toBe("left");
    });

    it("gives the same as the left half of its mirror image", () => {
      const image = rasterize(ringWithDot(), 301);
      const flipped = { ...image, data: image.data.slice() };
      for (let y = 0; y < 301; y++) for (let x = 0; x < 301; x++) flipped.data.set(image.data.subarray((y * 301 + x) * 4, (y * 301 + x) * 4 + 4), (y * 301 + 300 - x) * 4);
      const [right, left] = [trace(image, { mirror: "right" }), trace(flipped, { mirror: "on" })];
      expect(pathsOf(right)).toHaveLength(pathsOf(left).length);
      // The fold lies on whole or half pixels, which are a unit wide here.
      for (const { points } of pathsOf(right)) for (const p of points) expect(Math.min(...pathsOf(left).map((o) => distanceTo(p, o)))).toBeLessThan(1);
    });

    it("names the half that has nothing in it", () => {
      // A wedge on one side, and on the other a hair too thin to become a part of the logo.
      const lopsided = (mirrored: boolean) =>
        paint(
          blank(1000, "#ffffff"),
          (x, y) => {
            const u = mirrored ? 1000 - x : x;
            return (u > 700 && u < 900 && y > 300 && y < 300 + (u - 700)) || (u > 100 && u < 101 && y > 400 && y < 412);
          },
          INK,
        );
      expect(errorFrom(() => trace(lopsided(false), { mirror: "on" })).message).toMatch(/nothing in the left half/);
      expect(errorFrom(() => trace(lopsided(true), { mirror: "right" })).message).toMatch(/nothing in the right half/);
      expect(trace(lopsided(false), { mirror: "right" }).mirror.kept).toBe("right");
    });

    it("only evens out what is nearly symmetric", () => {
      expect(tracedHeart().mirror.reflected).toBeFalsy();
      for (const mirror of ["on", "right"] as const) {
        expect(trace(heart(), { mirror }).layers).toEqual(tracedHeart().layers);
        expect(trace(heart(), { mirror }).mirror.kept).toBeUndefined();
      }
    });
  });

  it("remembers what the upload looked like", () => {
    const [plain, even] = [trace(heart(), { mirror: "off" }), tracedHeart()];
    expect(plain.source).toBeUndefined();
    // The two are placed a little differently on the artboard, so compare them where they lie on the upload.
    const onUpload = (t: TraceResult, p: Pt) => ({ x: (p.x - t.imageBox.x) / t.imageBox.width, y: (p.y - t.imageBox.y) / t.imageBox.height });
    const [a, b] = [plain.layers[0].paths[0], even.source![0].paths[0]];
    expect(b.points).toHaveLength(a.points.length);
    b.points.forEach((p, i) => expect(dist(onUpload(even, p), onUpload(plain, a.points[i]))).toBeLessThan(1e-9));
  });
});

it("is quick enough to follow a slider", () => {
  const image = sketch(ringWithDot(), { size: 1000 });
  const start = performance.now();
  trace(image);
  // About 0.4 s on its own; the slack is for busy machines.
  expect(performance.now() - start).toBeLessThan(2500);
});

describe("unusable uploads", () => {
  it.each([
    ["transparent", blank(300, null)],
    ["one flat colour", blank(300, "#e8e4da")],
    ["tiny", blank(2, "#000000")],
  ])("explains what to upload instead: %s", (_, image) => {
    const error = errorFrom(() => trace(image));
    expect(error).toBeInstanceOf(TraceError);
    expect(error.message).toMatch(/Try one/);
  });

  it("rejects noise", () => {
    const random = seeded(11);
    const image = blank(400, "#ffffff");
    for (let y = 0; y < 400; y++) {
      for (let x = 0; x < 400; x++) {
        const cell = Math.sin(Math.floor(x / 9) * 12.9 + Math.floor(y / 9) * 78.2) * 43758.5;
        const v = (cell - Math.floor(cell)) * 200 + random() * 55;
        image.data.set([v, 255 - v, (v * 3) % 255, 255], (y * 400 + x) * 4);
      }
    }
    expect(errorFrom(() => trace(image))).toBeInstanceOf(TraceError);
  });

  it("says so when a filled shape has no line to follow", () => {
    const fatRing = sketch(roundedSquare(150, 150), { size: 400, pen: 260, wobble: 2 });
    for (const image of [rasterize(roundedSquare(), 400), fatRing]) {
      const error = errorFrom(() => trace(image, { kind: "line" }));
      expect(error).toBeInstanceOf(TraceError);
      expect(error.message).toMatch(/Solid/);
    }
  });
});
