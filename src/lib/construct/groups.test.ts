import { describe, expect, it } from "vitest";
import type { AddedOp, AddedShape } from "./combine";
import { blocksOf, isWaiting, moveInOrder, settleIntersect, tidy, ungroup, withCopies, without, type Stack } from "./groups";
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

  it("joins every loose shape it touches, with what was cut out of them", () => {
    const s = settleIntersect(stack(circle("a", 450), circle("far", 900), circle("x", 480, "cut"), circle("b", 550), circle("i", 500, "intersect")), "i", NOTHING);
    expect(layout(s)).toBe("far [a x b i]");
  });

  it("leaves a finished overlap alone when there is a loose shape to work on", () => {
    const s = settleIntersect(stack(circle("a", 450, "add", "g"), circle("b", 500, "intersect", "g"), circle("c", 520), circle("i", 560, "intersect")), "i", NOTHING);
    expect(layout(s)).toBe("[a b] [c i]");
  });

  it("works on the upload when it touches nothing that was added", () => {
    const s = settleIntersect(stack(circle("a", 900), circle("i", 500, "intersect")), "i", DISC);
    expect(layout(s)).toBe("a i");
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

  it("lets go of its shapes", () => {
    expect(layout(ungroup({ custom: [circle("z", 100), ...leaf], groups: {} }, "a"))).toBe("z a b");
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

  it("copies several shapes in their order", () => {
    const s = withCopies(stack(circle("added-1", 100), circle("added-2", 200), circle("added-3", 300, "cut")), new Set(["added-1", "added-3"]), (c) => c);
    expect(layout(s)).toBe("added-1 added-2 added-3 added-4 added-5");
    expect(s.custom.at(-1)!.op).toBe("cut");
  });
});
