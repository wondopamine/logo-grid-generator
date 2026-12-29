import { beforeEach, describe, expect, it, vi } from "vitest";
import { ringWithDot } from "./fixtures";
import { modelBounds } from "./path";
import { sceneOf } from "./scene";
import { findCircle, useStudio } from "./store";
import { blank, rasterize, sketch } from "./test-raster";
import type { CircleShape, RasterImage } from "./types";

const logo = rasterize(ringWithDot(), 500);
const pristine = useStudio.getState();

const state = () => useStudio.getState();
const load = (image: RasterImage, name = "logo.png") => state().open(async () => ({ name, image, url: "" }));
const circles = () =>
  Object.values(state().drawing!.run.model.shapes)
    .filter((s): s is CircleShape => s.kind === "circle")
    .sort((a, b) => a.r - b.r);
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
    state().stepRadius(id, -1);
    expect(findCircle(state().drawing!, id)!.r / before.r).toBeCloseTo(0.618, 2);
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
    expect(sceneOf(state().drawing!).report.total).toBe(0);
    expect(sceneOf(state().drawing!).labels).toHaveProperty(state().selection!);
    state().setOp("add");
    expect(sceneOf(state().drawing!).report).toMatchObject({ total: 1, onScale: 1 });
  });

  it("copies and mirrors", () => {
    state().addShape({ kind: "circle", cx: 400, cy: 450, r: 30 });
    state().duplicate(state().selection!, true);
    expect(findCircle(state().drawing!, state().selection!)).toMatchObject({ id: "added-2", cx: 600, cy: 450, r: 30 });
    state().duplicate("added-1");
    expect(state().drawing!.custom.map((c) => c.id)).toEqual(["added-1", "added-3", "added-2"]);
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
