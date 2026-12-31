import { beforeEach, describe, expect, it, vi } from "vitest";
import { lineS, ringWithDot, roundedSquare } from "./fixtures";
import { modelBounds } from "./path";
import { isEdited } from "./pipeline";
import { sceneOf } from "./scene";
import { chosen, findAdded, findCircle, useStudio, type NewShape } from "./store";
import { blank, rasterize, sketch } from "./test-raster";
import { PHI, type CircleShape, type RasterImage } from "./types";

const logo = rasterize(ringWithDot(), 500);
const pristine = useStudio.getState();

const state = () => useStudio.getState();
const load = (image: RasterImage, name = "logo.png") => state().open(async () => ({ name, image, url: "" }));
const circles = () =>
  Object.values(state().drawing!.run.model.shapes)
    .filter((s): s is CircleShape => s.kind === "circle")
    .sort((a, b) => a.r - b.r);
const tally = () => sceneOf(state().drawing!).tally;
const settled = () => vi.waitFor(() => expect(state().busy).toBeNull(), { timeout: 5000 });

beforeEach(async () => {
  useStudio.setState(pristine, true);
  await load(logo);
});

describe("opening an upload", () => {
  it("shows a clean logo as drawn, without an undo step", () => {
    expect(state().options.proportions.system).toBe("none");
    expect(state().original).toBe(0);
    expect(state().past).toHaveLength(0);
    expect(circles()).toHaveLength(3);
  });

  it("puts a sketch on the golden ratio over the faint original", async () => {
    useStudio.setState(pristine, true);
    await load(sketch(ringWithDot(), { size: 700 }), "photo.jpg");
    expect(state().drawing!.run.trace.rough).toBe(true);
    expect(state().options.proportions.system).toBe("golden");
    expect(state().original).toBeGreaterThan(0);
  });

  it("keeps the current drawing when a replacement is empty, and says why", async () => {
    const before = state().drawing;
    expect(await load(blank(200, "#ffffff"), "blank.png")).toBe(false);
    expect(state().drawing).toBe(before);
    expect(state().notice).toMatchObject({ tone: "error" });
    expect(state().busy).toBeNull();
  });

  it("can undo a replacement", async () => {
    const before = state().drawing;
    await load(rasterize(ringWithDot(), 300), "other.png");
    expect(state().drawing!.upload.name).toBe("other.png");
    state().undo();
    expect(state().drawing).toBe(before);
  });
});

describe("history", () => {
  it("records a drag as one step", () => {
    const [dot] = circles();
    state().beginDrag("Resize circle");
    for (let i = 1; i <= 8; i++) expect(state().dragShape(dot.id, { r: dot.r + i })).toBe(true);
    state().endGesture();
    expect(state().past).toHaveLength(1);
    expect(circles()[0].r).toBeCloseTo(dot.r + 8, 6);
    state().undo();
    expect(circles()[0].r).toBeCloseTo(dot.r, 6);
    state().redo();
    expect(circles()[0].r).toBeCloseTo(dot.r + 8, 6);
  });

  it("undoes a nudge without the drag before it", () => {
    state().openBlank();
    const id = state().addShape({ kind: "circle", cx: 500, cy: 500, r: 60 })!;
    state().beginDrag("Move circle");
    state().dragShape(id, { cx: 400 });
    state().endGesture();
    state().setShape(id, { cx: 399 }, "Move circle");
    state().setShape(id, { cx: 398 }, "Move circle");
    state().undo();
    expect(findCircle(state().drawing!, id)!.cx).toBe(400);
    state().undo();
    expect(findCircle(state().drawing!, id)!.cx).toBe(500);
  });

  it("says so when a setting drops hand edits, and only then", async () => {
    const [dot] = circles();
    state().setShape(dot.id, { cx: dot.cx + 20 }, "Move circle");
    state().setProportions({ system: "golden" });
    await settled();
    expect(state().notice).toBeNull();
    state().setDetail(0.9);
    await settled();
    expect(state().notice?.text).toMatch(/Undo brings them back/);
    state().setDetail(0.8);
    await settled();
    expect(state().notice).toBeNull();
  });

  it("does not guess the kind of source anew while gaps are being closed", async () => {
    expect(state().options.trace.kind).toBe("auto");
    const { kind } = state().drawing!.run.trace;
    state().setTrace({ gapClose: 0.1 }, true);
    await settled();
    expect(state().options.trace.kind).toBe(kind);
  });

  it("remembers which logo colour was picked and which one the theme put in", () => {
    state().setTheme("night");
    expect(state().drawing!.style).toMatchObject({ standIn: true });
    state().setStyle({ logoColor: "#ffffff" });
    expect(state().drawing!.style).toMatchObject({ logoColor: "#ffffff", standIn: false });
  });

  it("keeps a logo in one colour readable on every theme, until a colour is picked", () => {
    const colour = () => state().drawing!.style.logoColor;
    state().setTheme("white");
    state().setStyle({ logoColor: "#17181c", followsTheme: true });
    state().setTheme("night");
    expect(colour()).toBe("#edeef0");
    state().setTheme("paper");
    expect(colour()).toBe("#17181c");
    state().setStyle({ logoColor: "#123456" });
    state().setTheme("night");
    expect(colour()).toBe("#123456");
  });

  it("forgets a cancelled drag", () => {
    const before = state().drawing;
    const [dot] = circles();
    state().beginDrag("Resize circle");
    state().dragShape(dot.id, { r: dot.r + 20 });
    state().cancelGesture();
    expect(state().drawing).toBe(before);
    expect(state().past).toHaveLength(0);
  });

  it("records a slider gesture as one step and lands on its last value", async () => {
    for (const strength of [0.8, 0.6, 0.4]) state().setProportions({ strength }, true);
    expect(state().options.proportions.strength).toBe(0.4);
    state().endGesture();
    await settled();
    expect(state().past).toHaveLength(1);
    expect(state().drawing!.run.options.proportions.strength).toBe(0.4);
    state().undo();
    expect(state().options.proportions.strength).toBe(1);
  });

  it("keeps separate changes separate, even when the first is still being worked out", async () => {
    state().setProportions({ system: "golden" });
    state().setGuides({ axes: false });
    await settled();
    expect(state().past.map((e) => e.label)).toEqual(["Change proportions", "Change construction"]);
    state().undo();
    expect(state().drawing!.guides.axes).toBe(true);
    expect(state().options.proportions.system).toBe("golden");
  });

  it("brings hand edits back after a change that discarded them", async () => {
    const [dot] = circles();
    state().setShape(dot.id, { r: dot.r + 12 }, "Resize circle");
    state().setDetail(0.3);
    await settled();
    expect(circles()[0].r).not.toBeCloseTo(dot.r + 12, 1);
    state().undo();
    expect(circles()[0].r).toBeCloseTo(dot.r + 12, 6);
    expect(state().options.detail).toBeNull();
  });
});

describe("steps in the history", () => {
  it("keeps quick switches apart and runs a slider together", () => {
    const before = state().past.length;
    state().setGuides({ diagonals: true });
    state().setGuides({ axes: false });
    expect(state().past.length).toBe(before + 2);
    for (const lineWidth of [1.5, 2, 2.5]) state().setStyle({ lineWidth }, true);
    state().endGesture();
    expect(state().past.length).toBe(before + 3);
  });
});

describe("added circles and hidden guides", () => {
  it("lays the module grid under a logo that goes on the grid, and undoes both at once", async () => {
    const shown = () => state().drawing!.guides.modules;
    expect(shown()).toBe(false);
    state().setProportions({ system: "grid" });
    await settled();
    expect(shown()).toBe(true);
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(shown()).toBe(false);
    state().redo();
    state().setProportions({ system: "golden" });
    await settled();
    expect(shown()).toBe(false);
  });

  it("adds, edits, deletes and restores a circle", () => {
    state().addCircle({ x: 400, y: 400 }, 90);
    const id = state().selection!;
    state().setShape(id, { r: 120 }, "Resize circle");
    expect(state().drawing!.custom).toEqual([{ id, op: "add", kind: "circle", cx: 400, cy: 400, r: 120 }]);
    state().removeShape(id);
    expect(state().drawing!.custom).toEqual([]);
    expect(state().selection).toBeNull();
    state().undo();
    expect(state().drawing!.custom).toHaveLength(1);
  });

  it("hides a circle the logo needs instead of deleting it", () => {
    const [dot] = circles();
    state().select(dot.id);
    state().removeShape(dot.id);
    expect(state().drawing!.hidden.has(dot.id)).toBe(true);
    expect(circles()).toHaveLength(3);
  });

  it("walks radii along the golden scale", async () => {
    state().setProportions({ system: "golden" });
    await settled();
    const before = circles().at(-1)!;
    state().addCircle({ x: 500, y: 500 }, before.r);
    const id = state().selection!;
    state().stepSize(id, -1);
    expect(findCircle(state().drawing!, id)!.r / before.r).toBeCloseTo(0.618, 2);
  });
});

describe("the line of a line logo", () => {
  const width = () => state().drawing!.run.model.layers[0].strokeWidth;

  it("takes another width in one step, and keeps it when the outline is edited or put on a scale", async () => {
    await load(sketch(lineS(), { size: 600 }), "line.jpg");
    expect(state().drawing!.run.trace.kind).toBe("line");
    const traced = width();
    const steps = state().past.length;
    for (const w of [20, 25, 30]) state().setPenWidth(w, true);
    state().endGesture();
    await settled();
    expect(width()).toBe(30);
    expect(state().past).toHaveLength(steps + 1);
    const [small] = circles();
    state().setShape(small.id, { r: small.r + 2 }, "Resize circle");
    state().setProportions({ system: "grid" });
    await settled();
    expect(width()).toBe(30);
    expect(isEdited(state().drawing!.run)).toBe(true);
    for (let i = 0; i < 3; i++) state().undo();
    expect(width()).toBe(traced);
  });
});

describe("edits made on a scale", () => {
  it("say which one, until they are reset", async () => {
    const [dot] = circles();
    state().setShape(dot.id, { r: dot.r + 1 }, "Resize circle");
    expect(state().drawing!.run.editedOn).toBeUndefined();
    state().setProportions({ system: "golden" });
    await settled();
    expect(state().drawing!.run.editedOn).toBeUndefined();
    state().stepSize(dot.id, 1);
    state().setProportions({ system: "none" });
    await settled();
    expect(state().drawing!.run.editedOn).toBe("golden");
    state().resetEdits();
    expect(state().drawing!.run.editedOn).toBeUndefined();
    expect(circles()[0].r).toBeCloseTo(dot.r, 6);
  });
});

describe("designing on a blank grid", () => {
  const logoOf = () => sceneOf(state().drawing!).model;
  const area = () => {
    const { width, height } = modelBounds(logoOf());
    return [width, height].map((v) => Math.round(v * 100) / 100);
  };

  beforeEach(() => {
    useStudio.setState(pristine, true);
    state().openBlank();
  });

  it("starts empty with a scale to draw on, ready for the first circle", () => {
    expect(state().tool).toBe("circle");
    expect(logoOf().layers).toEqual([]);
    expect(state().drawing!.run.report.unit).toBeGreaterThan(0);
    expect(state().past).toHaveLength(0);
  });

  it("can be undone back to the upload it replaced", async () => {
    useStudio.setState(pristine, true);
    await load(logo);
    const before = state().drawing;
    state().openBlank();
    state().undo();
    expect(state().drawing).toBe(before);
    expect(state().options).toEqual(before!.run.options);
  });

  it("records drawing a shape, from press to release, as one step", () => {
    state().beginDrag("Add circle");
    const id = state().addShape({ kind: "circle", cx: 500, cy: 500, r: 10 })!;
    for (const r of [40, 80, 100]) state().dragShape(id, { r });
    state().endGesture();
    expect(state().past.map((e) => e.label)).toEqual(["Add circle"]);
    expect(area()).toEqual([200, 200]);
    state().undo();
    expect(area()).toEqual([0, 0]);
    expect(state().selection).toBeNull();
  });

  it("drops a cancelled shape and its selection", () => {
    state().beginDrag("Add circle");
    state().addShape({ kind: "circle", cx: 500, cy: 500, r: 10 });
    state().cancelGesture();
    expect(state().drawing!.custom).toEqual([]);
    expect(state().selection).toBeNull();
    expect(state().past).toHaveLength(0);
  });

  it("applies shapes in order, and lets that order change", () => {
    state().addShape({ kind: "circle", cx: 500, cy: 500, r: 100 });
    state().setOp("cut");
    const cut = state().selection!;
    expect(area()).toEqual([0, 0]);
    state().setOp("add");
    state().addShape({ kind: "rect", cx: 500, cy: 550, width: 400, height: 100, radius: 0, angle: 0 });
    state().setOp("cut");
    expect(area()).toEqual([200, 100]);
    state().reorder(state().selection!, -1);
    expect(state().drawing!.custom.map((c) => c.op)).toEqual(["cut", "add"]);
    expect(area()).toEqual([200, 200]);
    expect(cut).toBe("added-1");
  });

  it("counts only circles that are part of the logo", () => {
    state().addCircle({ x: 500, y: 500 }, 100);
    state().setOp("guide");
    expect(tally().circles.total).toBe(0);
    expect(sceneOf(state().drawing!).labels).toHaveProperty(state().selection!);
    state().setOp("add");
    expect(tally().circles).toEqual({ total: 1, sized: 1, placed: 1 });
  });

  it("copies and mirrors", () => {
    state().addShape({ kind: "circle", cx: 400, cy: 450, r: 30 });
    state().duplicate(state().selection!, true);
    expect(findCircle(state().drawing!, state().selection!)).toMatchObject({ id: "added-2", cx: 600, cy: 450, r: 30 });
    state().duplicate("added-1");
    expect(state().drawing!.custom.map((c) => c.id)).toEqual(["added-1", "added-3", "added-2"]);
  });

  it("does not mirror what is symmetric already", () => {
    state().addShape({ kind: "circle", cx: 500, cy: 300, r: 60 });
    state().duplicate("added-1", true);
    state().addShape({ kind: "rect", cx: 500, cy: 300, width: 60, height: 60, radius: 0, angle: Math.PI / 4 });
    state().duplicate("added-2", true);
    expect(state().drawing!.custom).toHaveLength(2);
    expect(state().notice?.tone).toBe("info");
    state().setShape("added-2", { angle: 0.3 }, "Turn rectangle");
    state().duplicate("added-2", true);
    expect(state().drawing!.custom).toHaveLength(3);
  });

  it("keeps the labels in place after an undo", () => {
    const ids = [[500, 520, 200], [430, 470, 30], [570, 470, 30], [500, 600, 75]].map(([cx, cy, r]) => state().addShape({ kind: "circle", cx, cy, r })!);
    const at = () => sceneOf(state().drawing!).guides.flatMap((g) => (g.type === "text" && g.shapeId === ids[0] ? [[Math.round(g.x), Math.round(g.y)]] : []))[0];
    const start = at();
    state().beginDrag("Move circle");
    // Right through the label of the large circle, so that it has to make way.
    for (let i = 0; i <= 40; i++) {
      state().dragShape(ids[3], { cx: 500 + i * 8, cy: 600 - i * 8 });
      at();
    }
    state().endGesture();
    expect(at()).not.toEqual(start);
    state().undo();
    expect(at()).toEqual(start);
    state().setShape(ids[3], { cx: 501 }, "Move circle");
    expect(at()).toEqual(start);
  });

  it("counts every shape in the list, a rectangle as one, whether or not its edge is left", async () => {
    state().setProportions({ system: "grid", divisions: 32 });
    await settled();
    state().addShape({ kind: "circle", cx: 500, cy: 500, r: 60 });
    state().addShape({ kind: "circle", cx: 500, cy: 500, r: 160 });
    state().addShape({ kind: "rect", cx: 500, cy: 700, width: 200, height: 80, radius: 13, angle: 0 });
    expect(tally()).toEqual({ circles: { total: 2, sized: 2, placed: 2 }, rects: { total: 1, sized: 1, placed: 1 } });
    state().setShape("added-2", { cx: 511, cy: 487 }, "Move circle");
    state().setShape("added-3", { angle: 0.4 }, "Turn rectangle");
    expect(tally()).toEqual({ circles: { total: 2, sized: 2, placed: 1 }, rects: { total: 1, sized: 1, placed: 0 } });
    state().snapToScale("added-2");
    expect(findCircle(state().drawing!, "added-2")).toMatchObject({ cx: 510, cy: 490, r: 160 });
    state().setShape("added-2", { r: 155 }, "Resize circle");
    expect(tally().circles).toEqual({ total: 2, sized: 1, placed: 1 });
  });

  it("steps from size to size, and stops where there is none", async () => {
    state().setProportions({ system: "grid", divisions: 32 });
    await settled();
    state().addShape({ kind: "circle", cx: 500, cy: 500, r: 24 });
    const r = () => findCircle(state().drawing!, "added-1")!.r;
    const seen = [];
    for (let i = 0; i < 4; i++) {
      state().stepSize("added-1", -1);
      seen.push(r());
    }
    expect(seen).toEqual([20, 10, 10, 10]);
    state().addShape({ kind: "rect", cx: 500, cy: 500, width: 40, height: 30, radius: 5, angle: 0 });
    state().stepSize("added-2", 1);
    expect(findAdded(state().drawing!, "added-2")).toMatchObject({ width: 60, height: 50, radius: 5 });
    for (let i = 0; i < 5; i++) state().stepSize("added-2", -1);
    expect(findAdded(state().drawing!, "added-2")).toMatchObject({ width: 20, height: 10 });
    state().setProportions({ system: "golden" });
    await settled();
    state().stepSize("added-2", 1);
    expect(findAdded(state().drawing!, "added-2")).toMatchObject({ width: 20 * PHI, height: 10 * PHI, radius: 5 * PHI });
  });

  it("counts a pill as one shape, and hides its round ends with the switch", () => {
    state().addShape({ kind: "rect", cx: 500, cy: 500, width: 294, height: 120, radius: 60, angle: 0 });
    state().addShape({ kind: "circle", cx: 500, cy: 200, r: 60 });
    expect(tally()).toMatchObject({ circles: { total: 1 }, rects: { total: 1 } });
    const drawn = () => sceneOf(state().drawing!).guides.filter((g) => g.type === "circle").length;
    expect(drawn()).toBe(3);
    state().setGuides({ circles: false });
    expect(drawn()).toBe(0);
  });

  it("names a size only when it is exact", () => {
    const { unit } = state().drawing!.run.report;
    const circle = (r: number): NewShape => ({ kind: "circle", cx: 500, cy: 500, r });
    const rect = (width: number, height: number): NewShape => ({ kind: "rect", cx: 500, cy: 500, width, height, radius: 0, angle: 0 });
    const labelled = (shape: NewShape) => {
      const id = state().addShape(shape)!;
      return sceneOf(state().drawing!).labels[id] ?? null;
    };
    expect(labelled(circle(unit * 1.618034 ** 2))).toBe("φ²");
    expect(labelled(circle(unit * 1.618034 ** 2 + 0.6))).toBeNull();
    expect(labelled(rect(300, 300))).toBe("1 : 1");
    expect(labelled(rect(300, 299))).toBeNull();
    expect(labelled(rect(100, 62))).toBeNull();
  });

  it("changes scale and grid without needing an image", async () => {
    state().addShape({ kind: "rect", cx: 500, cy: 500, width: 170, height: 100, radius: 0, angle: 0 });
    state().snapToScale("added-1");
    expect(sceneOf(state().drawing!).labels["added-1"]).toBe("1 : φ");
    state().setProportions({ system: "grid" });
    await settled();
    expect(state().drawing!.guides.modules).toBe(true);
    expect(sceneOf(state().drawing!).labels["added-1"]).toBeUndefined();
    state().snapToScale("added-1");
    expect(sceneOf(state().drawing!).labels["added-1"]).toMatch(/u$/);
    state().setProportions({ system: "golden" });
    await settled();
    expect(state().drawing!.guides.modules).toBe(true);
  });
});

describe("shapes on top of an upload", () => {
  it("cut into the traced logo, and survive an edit of the outline underneath", () => {
    const big = circles().at(-1)!;
    state().setOp("cut");
    state().addShape({ kind: "circle", cx: big.cx + big.r, cy: big.cy, r: 60 });
    const model = () => sceneOf(state().drawing!).model;
    expect(model().shapes).toHaveProperty("added-1");
    expect(circles()).toHaveLength(3);
    state().setShape(big.id, { r: big.r + 10 }, "Resize circle");
    expect(model().shapes[big.id]).toMatchObject({ r: expect.closeTo(big.r + 10, 6) });
    expect(model().shapes).toHaveProperty("added-1");
    state().resetEdits();
    expect(model().shapes[big.id]).toMatchObject({ r: expect.closeTo(big.r, 6) });
    expect(state().drawing!.custom).toHaveLength(1);
  });

  it("draw one guide per added circle, whole, even where the logo uses only part of it", () => {
    const big = circles().at(-1)!;
    state().setOp("cut");
    state().addShape({ kind: "circle", cx: big.cx + big.r, cy: big.cy, r: 60 });
    const drawn = sceneOf(state().drawing!).guides.filter((g) => g.type === "circle" && g.shapeId === "added-1");
    expect(drawn).toHaveLength(1);
    state().toggleHidden("added-1");
    expect(sceneOf(state().drawing!).guides.some((g) => g.type === "circle" && g.shapeId === "added-1")).toBe(false);
  });
});

describe("intersecting an upload", () => {
  it("crops the upload and leaves what was added elsewhere whole", () => {
    const box = () => modelBounds(sceneOf(state().drawing!).model);
    const { x, y, width } = box();
    state().addShape({ kind: "circle", cx: x - 100, cy: 500, r: 40 });
    state().select(null);
    state().setOp("intersect");
    state().addShape({ kind: "circle", cx: x + width / 2, cy: y, r: 100 });
    expect(box().x).toBeCloseTo(x - 140, 3);
    expect(box().x + box().width).toBeLessThan(x + width - 50);
    expect(state().drawing!.custom.map((c) => [c.op, c.group])).toEqual([["intersect", undefined], ["add", undefined]]);
  });
});

describe("overlaps", () => {
  const circle = (cx: number, cy = 500, r = 100): NewShape => ({ kind: "circle", cx, cy, r });
  const box = () => {
    const { x, y, width, height } = modelBounds(sceneOf(state().drawing!).model);
    return [x, y, x + width, y + height].map((v) => Math.round(v * 10) / 10);
  };
  /** As with a drawing tool in hand: nothing is selected, so it is about the next shape. */
  const nextOp = (op: "add" | "intersect") => {
    state().select(null);
    state().setOp(op);
  };
  /** Two circles of which only the common part is kept. */
  const leaf = (cx: number) => {
    nextOp("add");
    const a = state().addShape(circle(cx - 50))!;
    nextOp("intersect");
    const b = state().addShape(circle(cx + 50))!;
    return [a, b];
  };

  beforeEach(() => {
    useStudio.setState(pristine, true);
    state().openBlank();
  });

  it("lets two leaves stand side by side", () => {
    leaf(250);
    expect(box()).toEqual([200, 413.4, 300, 586.6]);
    leaf(750);
    expect(box()).toEqual([200, 413.4, 800, 586.6]);
    expect(state().drawing!.custom.map((c) => c.group)).toEqual(["overlap-1", "overlap-1", "overlap-2", "overlap-2"]);
  });

  it("mirrors a leaf as a whole", () => {
    const [a, b] = leaf(250);
    state().pick(null);
    state().pick(a);
    expect(chosen(state())).toEqual([a, b]);
    state().duplicate(chosen(state()), true);
    expect(box()).toEqual([200, 413.4, 800, 586.6]);
    expect(state().past.at(-1)!.label).toBe("Mirror overlap");
    expect(chosen(state())).toHaveLength(2);
    state().undo();
    expect(box()).toEqual([200, 413.4, 300, 586.6]);
  });

  it("wipes nothing out while an intersecting shape is on its way to what it is for", () => {
    leaf(250);
    nextOp("add");
    state().addShape(circle(700));
    nextOp("intersect");
    state().beginDrag("Add circle");
    const id = state().addShape(circle(850, 500, 5))!;
    expect(box()).toEqual([200, 400, 800, 600]);
    state().dragShape(id, { r: 100 });
    expect(box()).toEqual([200, 400, 800, 600].map((v, i) => (i === 1 ? 413.4 : i === 3 ? 586.6 : v)));
    state().dragShape(id, { r: 20 });
    expect(box()).toEqual([200, 400, 800, 600]);
    state().dragShape(id, { r: 100 });
    state().endGesture();
    expect(state().drawing!.custom.map((c) => c.group)).toEqual(["overlap-1", "overlap-1", "overlap-2", "overlap-2"]);
    state().undo();
    expect(state().drawing!.custom).toHaveLength(3);
  });

  it("can be cut out of the logo", () => {
    state().addShape({ kind: "rect", cx: 500, cy: 500, width: 600, height: 600, radius: 0, angle: 0 });
    nextOp("add");
    const a = state().addShape(circle(1100))!;
    nextOp("intersect");
    const b = state().addShape(circle(1200))!;
    state().select(a, [b]);
    state().setOp("cut");
    expect(box()).toEqual([200, 200, 800, 800]);
    state().setShapes({ [a]: { cx: 750 }, [b]: { cx: 850 } }, "Move shapes");
    const { layers } = sceneOf(state().drawing!).model;
    expect(layers.flatMap((l) => l.loops).flatMap((l) => l.segments).filter((s) => s.shape.startsWith("added-") && !s.shape.includes(":")).length).toBeGreaterThan(0);
    expect(state().op).toBe("intersect");
  });

  it("takes one shape out of the group with a second click", () => {
    const [a, b] = leaf(500);
    state().pick(null);
    state().pick(b);
    expect(chosen(state())).toEqual([b, a]);
    state().pick(b);
    expect(chosen(state())).toEqual([b]);
    state().pick(a);
    expect(chosen(state())).toEqual([a]);
  });

  it("selects several shapes one by one, moves them in one step and lets go of them again", () => {
    nextOp("add");
    const [a, b, c] = [200, 500, 800].map((x) => state().addShape(circle(x))!);
    state().pick(a);
    state().pick(c, true);
    expect(chosen(state())).toEqual([c, a]);
    const steps = state().past.length;
    state().setShapes({ [a]: { cx: 210 }, [c]: { cx: 810 } }, "Move shapes");
    expect(state().past.length).toBe(steps + 1);
    expect([a, b, c].map((id) => findCircle(state().drawing!, id)!.cx)).toEqual([210, 500, 810]);
    state().pick(c, true);
    expect(chosen(state())).toEqual([a]);
    state().removeShape([a, b]);
    expect(state().drawing!.custom.map((s) => s.id)).toEqual([c]);
  });

  it("puts what is left of an overlap on the centre line", () => {
    nextOp("add");
    const a = state().addShape(circle(200, 500, 100))!;
    nextOp("intersect");
    const b = state().addShape(circle(320, 500, 60))!;
    state().centre([a, b]);
    const [left, , right] = box();
    expect((left + right) / 2).toBeCloseTo(500, 1);
    expect(findCircle(state().drawing!, b)!.cx - findCircle(state().drawing!, a)!.cx).toBeCloseTo(120, 6);
  });

  it("grows by a golden step and stays golden", () => {
    const { unit } = state().drawing!.run.report;
    nextOp("add");
    const a = state().addShape(circle(400, 500, unit))!;
    const b = state().addShape(circle(600, 500, unit * 1.6180339887))!;
    state().stepSize([a, b], 1);
    expect([a, b].map((id) => sceneOf(state().drawing!).labels[id])).toEqual(["φ", "φ²"]);
  });

  it("stands on another shape and leaves it whole", () => {
    nextOp("add");
    state().addShape(circle(500, 600, 200));
    const [a, b] = [state().addShape(circle(530, 350, 80))!, "added-3"];
    nextOp("intersect");
    state().addShape(circle(610, 350, 80));
    expect(box()).toEqual([300, 280.7, 700, 800]);
    expect(state().drawing!.custom.map((c) => c.group)).toEqual([undefined, "overlap-1", "overlap-1"]);
    // Whatever the overlap does then, and wherever it goes, the shape beneath stays.
    state().select(a, [b]);
    state().removeShape([a, b]);
    expect(box()).toEqual([300, 400, 700, 800]);
  });

  it("keeps a cropped logo cropped while another overlap is made on it", () => {
    nextOp("add");
    state().addShape(circle(500, 500, 200));
    nextOp("intersect");
    const crop = state().addShape(circle(600, 500, 200))!;
    state().release(crop);
    expect(box()).toEqual([400, 306.4, 700, 693.6]);
    nextOp("add");
    state().addShape(circle(500, 200, 60));
    nextOp("intersect");
    state().addShape(circle(560, 200, 60));
    expect(box()).toEqual([400, 148, 700, 693.6]);
  });

  it("is made whichever of the two shapes is told to intersect, and whichever is moved over the other", () => {
    nextOp("add");
    const [a, b] = [state().addShape(circle(400, 500, 150))!, state().addShape(circle(550, 500, 150))!];
    state().select(a);
    state().setOp("intersect");
    expect(box()).toEqual([400, 370.1, 550, 629.9]);
    state().undo();
    state().setShape(b, { cx: 900 }, "Move circle");
    state().select(a);
    state().setOp("intersect");
    expect(box()).toEqual([750, 350, 1050, 650]);
    state().beginDrag("Move circle");
    state().dragShape(b, { cx: 550 });
    expect(box()).toEqual([400, 370.1, 550, 629.9]);
    state().dragShape(b, { cx: 890 });
    expect(box()).toEqual([740, 350, 1040, 650]);
    state().endGesture();
    expect(state().drawing!.custom.map((c) => c.group)).toEqual(["overlap-1", undefined]);
  });

  it("goes to the centre line by what it covers, also while it cuts", () => {
    const [a, b] = leaf(300);
    state().select(a, [b]);
    state().setOp("cut");
    state().centre([a, b]);
    state().setOp("add");
    expect(box()).toEqual([450, 413.4, 550, 586.6]);
  });

  it("is mirrored as a whole right after it was drawn", () => {
    leaf(250);
    state().duplicate(chosen(state()), true);
    expect(box()).toEqual([200, 413.4, 800, 586.6]);
    state().duplicate(chosen(state()), true);
    expect(state().drawing!.custom).toHaveLength(4);
    expect(state().notice!.text).toBe("The mirror image of this overlap is already there.");
  });

  it("mirrors a face without doubling what lies on the centre line", () => {
    nextOp("add");
    const head = state().addShape(circle(500, 500, 200))!;
    state().setOp("cut");
    state().select(null);
    state().setOp("cut");
    const eye = state().addShape(circle(420, 450, 30))!;
    state().duplicate([head, eye], true);
    expect(state().drawing!.custom.map((c) => c.cx)).toEqual([500, 420, 580]);
    expect(chosen(state())).toEqual(["added-3"]);
  });

  it("takes in more shapes when asked, and lets one of them go again", () => {
    nextOp("add");
    const [a, b, c] = [420, 500, 580].map((x) => state().addShape(circle(x))!);
    state().overlap([a, b]);
    expect(box()).toEqual([400, 400, 680, 600]);
    expect(chosen(state())).toEqual([a, b]);
    state().overlap([a, b, c]);
    expect(state().drawing!.custom.map((s) => [s.id, s.op])).toEqual([[c, "add"], [a, "add"], [b, "intersect"]]);
    expect(box()).toEqual([400, 408.3, 600, 591.7]);
    state().takeOut(c);
    expect(box()).toEqual([400, 400, 680, 600]);
    expect(chosen(state())).toEqual([c]);
    expect(state().past.slice(-3).map((e) => e.label)).toEqual(["Make overlap", "Make overlap", "Take shape out of an overlap"]);
  });

  it("turns as one to the angle that is asked for", () => {
    const [a, b] = leaf(500);
    state().turn([a, b], Math.PI / 2);
    // On end it was, and now it lies.
    expect(box()).toEqual([413.4, 450, 586.6, 550]);
    state().turn([a, b], 0);
    expect(box()).toEqual([450, 413.4, 550, 586.6]);
  });

  it("repeats a leaf around the centre into a flower that is the same all around", () => {
    const [a, b] = leaf(500);
    state().setShapes({ [a]: { cy: 350 }, [b]: { cy: 350 } }, "Move shapes");
    state().repeatAround([a], 4);
    expect(state().drawing!.custom).toHaveLength(8);
    expect(chosen(state())).toHaveLength(8);
    expect(box()).toEqual([263.4, 263.4, 736.6, 736.6]);
    // Asked again, all of it is there already.
    const steps = state().past.length;
    state().repeatAround([a, b], 2);
    expect(state().drawing!.custom).toHaveLength(8);
    expect(state().past).toHaveLength(steps);
    state().undo();
    expect(state().drawing!.custom).toHaveLength(2);
  });

  it("grows around the point it goes around, also with an odd number", () => {
    for (const count of [3, 5]) {
      state().openBlank();
      nextOp("add");
      const petal = state().addShape(circle(500, 330, 75))!;
      state().repeatAround([petal], count);
      state().stepSize(chosen(state()), 1);
      const { custom } = state().drawing!;
      for (const s of custom) expect(Math.hypot(s.cx - 500, s.cy - 500)).toBeCloseTo(170 * PHI, 3);
    }
  });

  it("looks the same in every copy, also where the copies cross its holes", () => {
    const [a, b] = leaf(500);
    state().setShapes({ [a]: { cy: 420 }, [b]: { cy: 420 } }, "Move shapes");
    state().select(null);
    state().setOp("cut");
    const hole = state().addShape(circle(500, 470, 20))!;
    state().overlap([a, b, hole]);
    expect(state().drawing!.custom.every((c) => c.group === "overlap-1")).toBe(true);
    state().repeatAround([a], 4);
    const { custom } = state().drawing!;
    expect(custom).toHaveLength(12);
    expect(custom.slice(-4).map((c) => [c.op, c.group])).toEqual(Array(4).fill(["cut", undefined]));
    expect(state().notice!.text).toMatch(/every copy looks the same/);
    state().undo();
    expect(state().drawing!.custom.every((c) => c.group === "overlap-1")).toBe(true);
  });

  it("does not start by itself where an intersecting shape was left lying over another shape", () => {
    nextOp("add");
    const big = state().addShape(circle(500, 500, 200))!;
    const small = state().addShape(circle(850, 500, 100))!;
    nextOp("intersect");
    const idle = state().addShape(circle(750, 500, 100))!;
    state().removeShape(small);
    const whole = [300, 300, 700, 700];
    expect(box()).toEqual(whole);
    const by = (dx: number, ...ids: string[]) => state().setShapes(Object.fromEntries(ids.map((id) => [id, { cx: findCircle(state().drawing!, id)!.cx + dx }])), "Move shapes");
    by(1, big, idle);
    by(-1, big);
    expect(box()).toEqual(whole);
    nextOp("intersect");
    state().addShape(circle(100, 100, 30));
    expect(box()).toEqual(whole);
    // Moved by itself, it is meant for what it is put over.
    by(-1, idle);
    expect(box()[0]).toBeGreaterThan(600);
  });

  it("gets to work when a shape that takes its size from the scale grows into it", () => {
    nextOp("add");
    const a = state().addShape(circle(400, 500, 100))!;
    nextOp("intersect");
    state().addShape(circle(610, 500, 100));
    expect(box()).toEqual([300, 400, 500, 600]);
    state().snapToScale(a);
    expect(findCircle(state().drawing!, a)!.r).toBeGreaterThan(110);
    expect(box()[0]).toBeCloseTo(510, 0);
  });

  it("adds no second circle on top of a twin in the same overlap", () => {
    nextOp("add");
    const [a, b] = [400, 600].map((x) => state().addShape(circle(x))!);
    nextOp("intersect");
    const i = state().addShape(circle(500, 500, 150))!;
    state().overlap([a, b, i]);
    for (const id of [a, i]) {
      state().duplicate(id, true);
      expect(state().drawing!.custom).toHaveLength(3);
    }
  });

  it("says what became of it when its last intersecting shape does something else", () => {
    const [a, b] = leaf(500);
    state().select(a, [b]);
    state().setOp("cut");
    state().select(b);
    state().setOp("add");
    expect(state().drawing!.custom.map((c) => c.op)).toEqual(["cut", "cut"]);
    expect(state().notice!.text).toMatch(/no overlap left.*cut out/);
  });

  it("counts no shape that is still waiting, and no square as golden", () => {
    nextOp("add");
    state().addShape(circle(300));
    state().addShape({ kind: "rect", cx: 500, cy: 200, width: 100, height: 100, radius: 0, angle: 0 });
    nextOp("intersect");
    state().addShape(circle(800));
    const { tally, working } = sceneOf(state().drawing!);
    expect([tally.circles.total, tally.rects.total, working.length]).toEqual([1, 0, 3]);
  });

  it("lets an intersecting shape loose on the whole logo when asked", () => {
    state().addShape(circle(200));
    const [a] = leaf(700);
    state().release(a);
    expect(state().drawing!.custom.every((c) => c.group === undefined)).toBe(true);
    expect(box()[0]).toBe(650);
  });
});

describe("what was found in use", () => {
  it("does not hide a new shape because an old one was hidden", () => {
    const id = state().addShape({ kind: "circle", cx: 200, cy: 200, r: 40 })!;
    state().toggleHidden(id);
    state().removeShape(id);
    expect(state().addShape({ kind: "circle", cx: 200, cy: 200, r: 40 })).toBe(id);
    expect(state().drawing!.hidden.has(id)).toBe(false);
  });

  it("undoes the moves of two shapes one at a time", () => {
    const [a, b] = [200, 800].map((cx) => state().addShape({ kind: "circle", cx, cy: 200, r: 40 })!);
    state().setShape(a, { cx: 210 }, "Move circle");
    state().setShape(b, { cx: 810 }, "Move circle");
    state().undo();
    expect([a, b].map((id) => findCircle(state().drawing!, id)!.cx)).toEqual([210, 800]);
  });

  it("records nothing for a drag that ends where it began", () => {
    const [dot] = circles();
    const { past } = state();
    state().beginDrag("Resize circle");
    state().dragShape(dot.id, { r: dot.r + 10 });
    state().dragShape(dot.id, { r: dot.r });
    state().endGesture();
    expect(state().past).toBe(past);
    const id = state().addShape({ kind: "circle", cx: 200, cy: 200, r: 40 })!;
    const steps = state().past.length;
    state().beginDrag("Move circle");
    state().dragShape(id, { cx: 300 });
    state().dragShape(id, { cx: 200 });
    state().endGesture();
    expect(state().past).toHaveLength(steps);
  });

  it("keeps hidden guides and the selection on the same circle when the upload is read again", async () => {
    const [dot, , ring] = circles();
    state().toggleHidden(ring.id);
    state().select(dot.id);
    state().setTrace({ mirror: "off" });
    await settled();
    state().setDetail(0.9);
    await settled();
    const { hidden, run } = state().drawing!;
    expect(hidden.size).toBe(1);
    expect(run.model.shapes[[...hidden][0]]).toMatchObject({ kind: "circle", r: expect.closeTo(ring.r, 0) });
    expect(findCircle(state().drawing!, state().selection!)!.r).toBeCloseTo(dot.r, 0);
  });

  it("does not take numbers that make no sense", () => {
    const id = state().addShape({ kind: "rect", cx: 500, cy: 500, width: 100, height: 100, radius: 0, angle: 0 })!;
    state().setShape(id, { width: 1e12 }, "Resize rectangle");
    const rect = findAdded(state().drawing!, id)!;
    expect(rect.kind === "rect" && rect.width).toBeLessThanOrEqual(10_000);
    expect(sceneOf(state().drawing!).guides.length).toBeGreaterThan(0);
  });

  it("calls a straight edge by its name when it stops", async () => {
    await load(rasterize(roundedSquare(), 500));
    const line = Object.values(state().drawing!.run.model.shapes).find((s) => s.kind === "line")!;
    state().setShape(line.id, { offset: -3000 }, "Move line");
    expect(state().notice?.text).toMatch(/edge stopped/);
  });

  it("says why a circle on the centre line of a mirrored logo does not move sideways", async () => {
    state().setTrace({ mirror: "on" });
    await settled();
    const { run } = state().drawing!;
    const [own] = run.model.pairs.find(([a, b]) => a === b && run.model.shapes[a].kind === "circle")!;
    const steps = state().past.length;
    state().setShape(own, { cx: 560 }, "Move circle");
    expect(state().notice?.text).toMatch(/Mirror/);
    expect(state().past).toHaveLength(steps);
  });
});
