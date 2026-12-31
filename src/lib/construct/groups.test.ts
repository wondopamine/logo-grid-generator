import { describe, expect, it } from "vitest";
import { reflected } from "./added";
import type { AddedOp, AddedShape } from "./combine";
import { combineShapes } from "./combine";
import { blocksOf, canTakeOut, cutsBehind, hasImage, isThere, isWaiting, joinWaiting, moveInOrder, overlap, overlapKind, settleIntersect, takeOut, tidy, ungroup, withCopies, without, type Stack } from "./groups";
import { modelBounds } from "./path";
import type { LogoModel } from "./types";

const NOTHING: LogoModel = { shapes: {}, layers: [], mirrorX: null, pairs: [] };
const DISC: LogoModel = {
  shapes: { c1: { id: "c1", kind: "circle", cx: 500, cy: 500, r: 200 } },
  layers: [{ id: "l", color: "#111111", mode: "fill", strokeWidth: 0, loops: [{ id: "a", closed: true, segments: [{ shape: "c1", dir: 1 }], joints: [] }] }],
  mirrorX: null,
  pairs: [],
};

const circle = (id: string, cx: number, op: AddedOp = "add", group?: string): AddedShape => ({ id, kind: "circle", op, cx, cy: 500, r: 100, ...(group && { group }) });
const stack = (...custom: AddedShape[]): Stack => ({ custom, groups: {} });
/** "a b [c d]": the ids in order, with groups in brackets. */
const layout = ({ custom }: Stack) =>
  blocksOf(custom)
    .map((b) => (b[0].group ? `[${b.map((s) => s.id).join(" ")}]` : b[0].id))
    .join(" ");

describe("what an intersecting shape works on", () => {
  it("joins the shape it touches and leaves the rest alone", () => {
    const s = settleIntersect(stack(circle("a", 100), circle("b", 500), circle("i", 600, "intersect")), "i", NOTHING);
    expect(layout(s)).toBe("a [b i]");
  });

  it("takes the last shape it touches and leaves every other one, and all cuts, where they were", () => {
    const s = settleIntersect(stack(circle("a", 450), circle("b", 550), circle("x", 700, "cut"), circle("far", 900), circle("i", 500, "intersect")), "i", NOTHING);
    expect(layout(s)).toBe("a [b i] x far");
  });

  it("changes nothing but the shape it works on", () => {
    // A body with a hole and a dot in the hole, and a circle beside it that becomes a leaf.
    const small = (id: string, cx: number, r: number, op: AddedOp): AddedShape => ({ id, kind: "circle", op, cx, cy: 500, r });
    const start = [circle("body", 300), circle("leaf", 700), small("hole", 300, 40, "cut"), small("dot", 300, 15, "add")];
    const after = settleIntersect(stack(...start, circle("i", 780, "intersect")), "i", NOTHING);
    expect(layout(after)).toBe("body [leaf i] hole dot");
    const left = (shapes: AddedShape[]) => combineShapes(NOTHING, shapes, { strokes: "outline" }).layers[0].loops.length;
    expect(left(start)).toBe(4);
    expect(left(after.custom)).toBe(4);
    expect(layout(without(after, new Set(["leaf", "i"])))).toBe("body hole dot");
  });

  it("does not take in an intersecting shape that was told to work on the whole logo", () => {
    const s = settleIntersect(stack(circle("a", 450), circle("crop", 500, "intersect"), circle("i", 520, "intersect")), "i", NOTHING);
    expect(layout(s)).toBe("[a i] crop");
  });

  it("does not take a shape where it was cut away", () => {
    const hole: AddedShape = { id: "x", kind: "circle", op: "cut", cx: 550, cy: 500, r: 40 };
    const inside: AddedShape = { id: "i", kind: "circle", op: "intersect", cx: 550, cy: 500, r: 20 };
    expect(layout(settleIntersect(stack(circle("a", 550), hole, inside), "i", NOTHING))).toBe("a x [i]");
  });

  it("finds a shape that was drawn after it", () => {
    const s = settleIntersect(stack(circle("i", 500, "intersect"), circle("a", 100), circle("b", 550)), "i", NOTHING);
    expect(layout(s)).toBe("a [b i]");
  });

  it("is found by a shape that is drawn or moved over it while it waits", () => {
    const waiting = stack(circle("z", 480), circle("i", 500, "intersect", "overlap-1"), circle("a", 550));
    expect(layout(joinWaiting(waiting, ["a"]))).toBe("z [a i]");
    expect(joinWaiting(waiting, [])).toBe(waiting);
    // Only what was just changed counts, so that another change somewhere else does not set it off.
    expect(layout(joinWaiting(stack(...waiting.custom.slice(0, 2), circle("a", 900)), ["a"]))).toBe("z [i] a");
  });

  it("is not taken for what it lay over all along, nor for another intersecting shape", () => {
    const before = stack(circle("a", 550), circle("i", 500, "intersect", "overlap-1"));
    const moved = stack({ ...before.custom[0], cx: 551 }, before.custom[1]);
    expect(joinWaiting(moved, ["a"], before)).toBe(moved);
    const far = stack({ ...before.custom[0], cx: 900 }, before.custom[1]);
    expect(layout(joinWaiting(moved, ["a"], far))).toBe("[a i]");
    const next = stack(circle("i", 500, "intersect", "overlap-1"), circle("a", 550, "add", "g"), circle("b", 560, "intersect", "g"));
    expect(joinWaiting(next, ["b"])).toBe(next);
  });

  it("leaves a finished overlap alone when there is a loose shape to work on", () => {
    const s = settleIntersect(stack(circle("a", 450, "add", "g"), circle("b", 500, "intersect", "g"), circle("c", 520), circle("i", 560, "intersect")), "i", NOTHING);
    expect(layout(s)).toBe("[a b] [c i]");
  });

  it("works on the upload when it touches nothing that was added", () => {
    const s = settleIntersect(stack(circle("a", 900), circle("i", 500, "intersect")), "i", DISC);
    // Before the added shape, so that this one stays whole.
    expect(layout(s)).toBe("i a");
  });

  it("waits inside a hole, whatever cut it", () => {
    const hole = [circle("a", 450, "add", "g"), circle("b", 550, "intersect", "g")];
    const inside: AddedShape = { ...circle("i", 500, "intersect"), r: 10 } as AddedShape;
    for (const custom of [[circle("c", 500, "cut"), inside], [circle("body", 500), circle("c", 500, "cut"), inside]]) expect(layout(settleIntersect(stack(...custom), "i", DISC))).toMatch(/\[i\]$/);
    for (const custom of [[...hole, inside], [circle("body", 500), ...hole, inside]]) expect(layout(settleIntersect({ custom, groups: { g: "cut" } }, "i", DISC))).toMatch(/\[i\]$/);
    expect(layout(settleIntersect({ custom: [circle("body", 500), ...hole, inside], groups: { g: "guide" } }, "i", DISC))).toBe("[body i] [a b]");
  });

  it("takes an added shape before the upload beneath it", () => {
    const s = settleIntersect(stack(circle("a", 450), circle("i", 500, "intersect")), "i", DISC);
    expect(layout(s)).toBe("[a i]");
  });

  it("waits while it touches nothing at all, and wipes nothing out", () => {
    const s = settleIntersect(stack(circle("a", 100), circle("i", 900, "intersect")), "i", NOTHING);
    expect(layout(s)).toBe("a [i]");
    expect(isWaiting(s.custom, s.custom[1])).toBe(true);
    const moved = { ...s, custom: s.custom.map((c) => (c.id === "i" ? { ...c, cx: 150 } : c)) };
    const joined = settleIntersect(moved, "i", NOTHING);
    expect(layout(joined)).toBe("[a i]");
    expect(isWaiting(joined.custom, joined.custom[1])).toBe(false);
  });

  it("narrows a finished overlap when that is all it touches", () => {
    const s = settleIntersect(stack(circle("a", 450, "add", "g"), circle("b", 500, "intersect", "g"), circle("i", 520, "intersect")), "i", NOTHING);
    expect(layout(s)).toBe("[a b i]");
  });
});

describe("changing groups", () => {
  const leaf = [circle("a", 450, "add", "g"), circle("b", 500, "intersect", "g")];

  it("ends with its last intersecting shape, and the others go on doing what it did", () => {
    const s = tidy({ custom: [leaf[0], { ...leaf[1], op: "add" }], groups: { g: "cut" } });
    expect(layout(s)).toBe("a b");
    expect(s.custom.map((c) => c.op)).toEqual(["cut", "cut"]);
    expect(s.groups).toEqual({});
  });

  it("is over when the intersecting shape is deleted", () => {
    expect(layout(without({ custom: leaf, groups: {} }, new Set(["b"])))).toBe("a");
  });

  it("keeps an intersecting shape from wiping out the logo when its partner is deleted", () => {
    const s = without({ custom: [circle("z", 100), ...leaf], groups: {} }, new Set(["a"]));
    expect(layout(s)).toBe("z [b]");
  });

  it("lets go of its shapes, and what intersects comes last to work on the whole logo", () => {
    expect(layout(ungroup({ custom: [circle("z", 100), ...leaf], groups: {} }, "a"))).toBe("z a b");
    expect(layout(ungroup({ custom: [...leaf, circle("z", 100)], groups: {} }, "a"))).toBe("a z b");
  });

  it("lets go of one shape as long as something is left to intersect", () => {
    const s: Stack = { custom: [circle("z", 100), circle("c", 420, "add", "g"), ...leaf], groups: { g: "cut" } };
    expect(s.custom.map((c) => canTakeOut(s.custom, c))).toEqual([false, true, true, false]);
    const out = takeOut(s, "a");
    expect(layout(out)).toBe("z a [c b]");
    expect(out.custom[1].op).toBe("cut");
    expect(out.groups).toEqual({ g: "cut" });
    expect(takeOut({ custom: leaf, groups: {} }, "a").custom).toBe(leaf);
  });

  it("moves as a whole, and its shapes within it", () => {
    const s = stack(circle("z", 100), ...leaf, circle("y", 900));
    expect(layout(moveInOrder(s, "a", 1, true))).toBe("z y [a b]");
    expect(layout(moveInOrder(s, "a", 1, false))).toBe("z [b a] y");
    expect(moveInOrder(s, "a", -1, false)).toBe(s);
    expect(layout(moveInOrder(s, "z", 1, false))).toBe("[a b] z y");
    expect(moveInOrder(s, "z", -1, false)).toBe(s);
  });
});

describe("overlaps out of several shapes", () => {
  it("keeps what all of them have in common, in the place of the first", () => {
    const s = stack(circle("a", 450), circle("z", 100), circle("x", 470, "cut"), circle("b", 500), circle("c", 550));
    expect(overlapKind(s.custom, ["a", "b", "c"])).toBe("common");
    const made = overlap(s, ["a", "b", "c"]);
    expect(layout(made)).toBe("[a b c] z x");
    expect(made.custom.slice(0, 3).map((c) => c.op)).toEqual(["add", "intersect", "intersect"]);
    // From the left end of the last circle to the right end of the first.
    const { x, width } = modelBounds(combineShapes(NOTHING, made.custom.slice(0, 3), { strokes: "outline" }));
    expect([x, x + width].map(Math.round)).toEqual([450, 550]);
  });

  it("puts shapes into an overlap that is there", () => {
    const s: Stack = { custom: [circle("b", 500, "add", "g"), circle("i", 520, "intersect", "g"), circle("x", 480, "cut"), circle("a", 450)], groups: { g: "cut" } };
    expect(overlapKind(s.custom, ["b", "i", "a", "x"])).toBe("into");
    const made = overlap(s, ["b", "i", "a", "x"]);
    expect(layout(made)).toBe("[a b i x]");
    expect(made.groups).toEqual({ g: "cut" });
  });

  it("is not offered where it would make no sense", () => {
    const leaf = (n: number) => [circle(`a${n}`, 450, "add", `g${n}`), circle(`i${n}`, 500, "intersect", `g${n}`)];
    expect(overlapKind([circle("a", 450), circle("x", 470, "cut")], ["a", "x"])).toBeNull();
    expect(overlapKind([circle("a", 450), circle("g", 470, "guide")], ["a", "g"])).toBeNull();
    expect(overlapKind([circle("a", 450), circle("b", 470), circle("i", 470, "intersect")], ["a", "b", "i"])).toBeNull();
    expect(overlapKind([...leaf(1), ...leaf(2)], ["a1", "i1", "a2", "i2"])).toBeNull();
    expect(overlapKind(leaf(1), ["a1", "i1"])).toBeNull();
  });
});

describe("copies", () => {
  const leaf = [circle("added-1", 450, "add", "overlap-1"), circle("added-2", 500, "intersect", "overlap-1")];

  it("copies a group as a new group that does the same", () => {
    const s = withCopies({ custom: [...leaf, circle("added-3", 900)], groups: { "overlap-1": "cut" } }, new Set(["added-1", "added-2"]), (c) => ({ ...c, cy: 700 }));
    expect(layout(s)).toBe("[added-1 added-2] [added-4 added-5] added-3");
    expect(s.copies).toEqual(["added-4", "added-5"]);
    expect(s.groups).toEqual({ "overlap-1": "cut", "overlap-2": "cut" });
    expect(s.custom.map((c) => c.cy)).toEqual([500, 500, 700, 700, 500]);
  });

  it("copies one shape of a group into the same group", () => {
    const s = withCopies({ custom: leaf, groups: {} }, new Set(["added-1"]), (c) => c);
    expect(layout(s)).toBe("[added-1 added-3 added-2]");
  });

  it("copies the whole group when one shape of it could not show", () => {
    const over = (c: AddedShape): AddedShape => ({ ...c, cx: 1400 - c.cx });
    for (const id of ["added-1", "added-2"]) {
      const s = withCopies({ custom: leaf, groups: {} }, new Set([id]), over, true);
      expect(layout(s)).toBe("[added-1 added-2] [added-3 added-4]");
      expect(s.copies).toEqual(["added-3", "added-4"]);
    }
  });

  it("lays a mirror image right after its original, so that both meet the same cuts", () => {
    const eye: AddedShape = { id: "added-2", kind: "circle", op: "cut", cx: 460, cy: 500, r: 20 };
    const s = withCopies(stack(circle("added-1", 500), eye, circle("added-3", 900)), new Set(["added-2"]), (c) => ({ ...c, cx: 1000 - c.cx }), true);
    expect(layout(s)).toBe("added-1 added-2 added-4 added-3");
  });

  it("knows what has its mirror image already", () => {
    const s: Stack = { custom: [circle("a", 500), circle("b", 300), circle("c", 700), circle("d", 700, "cut"), ...leaf.map((c) => ({ ...c, cx: c.cx + 25 }))], groups: {} };
    const known = blocksOf(s.custom).map((block) => hasImage(s, block, (c) => reflected(c, 500)));
    // The cut on the right has nothing on the left that cuts. The overlap lies on the line, though neither of its circles does.
    expect(known).toEqual([true, true, true, false, true]);
  });

  it("knows a twin within an overlap, and that a copy of its intersecting shape would copy all of it", () => {
    const over = (c: AddedShape) => reflected(c, 475);
    const twins = stack(circle("a", 450, "add", "g"), circle("b", 500, "add", "g"), circle("i", 475, "intersect", "g"));
    expect(isThere(twins, twins.custom, new Set(["a"]), over)).toBe(true);
    expect(isThere(stack(...leaf), leaf, new Set(["added-2"]), over)).toBe(true);
    expect(isThere(twins, twins.custom, new Set(["a"]), (c) => reflected(c, 480))).toBe(false);
  });

  it("puts cuts behind an overlap when they reach a copy of it, and otherwise leaves them in it", () => {
    const hole: AddedShape = { id: "h", kind: "circle", op: "cut", group: "overlap-1", cx: 480, cy: 500, r: 20 };
    const s = stack(leaf[0], hole, leaf[1], circle("z", 900));
    const ids = new Set(["added-1", "added-2", "h"]);
    const by = (dx: number) => (c: AddedShape) => ({ ...c, cx: c.cx + dx });
    expect(layout(cutsBehind(s, ids, [by(300), by(60)]))).toBe("[added-1 added-2] h z");
    expect(cutsBehind(s, ids, [by(300)])).toBe(s);
    expect(cutsBehind({ ...s, groups: { "overlap-1": "cut" } }, ids, [by(60)]).custom).toBe(s.custom);
    // What is added after the cut would be cut as well.
    const filled = stack(leaf[0], hole, { ...leaf[0], id: "added-3" }, leaf[1]);
    expect(cutsBehind(filled, new Set([...ids, "added-3"]), [by(60)])).toBe(filled);
  });

  it("copies several shapes in their order", () => {
    const s = withCopies(stack(circle("added-1", 100), circle("added-2", 200), circle("added-3", 300, "cut")), new Set(["added-1", "added-3"]), (c) => c);
    expect(layout(s)).toBe("added-1 added-2 added-3 added-4 added-5");
    expect(s.custom.at(-1)!.op).toBe("cut");
  });
});
