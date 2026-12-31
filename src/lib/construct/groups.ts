/**
 * Overlaps: added shapes of which only what an intersecting shape covers is kept.
 * The list of added shapes stays flat. The members of a group stand next to each other in it.
 */
import { addedId, sameForm } from "./added";
import { combineShapes, type AddedOp, type AddedShape } from "./combine";
import type { LogoModel } from "./types";

/** What a user has added to a logo, in the order it is applied. */
export interface Stack {
  custom: AddedShape[];
  /** What each group as a whole does to the logo, where that is not "add". */
  groups: Readonly<Record<string, AddedOp>>;
}

const PREFIX = "overlap-";
const NOTHING: LogoModel = { shapes: {}, layers: [], mirrorX: null, pairs: [] };

/** The same shape on its own. */
export function loose<S extends AddedShape>(shape: S): S {
  const rest = { ...shape };
  delete rest.group;
  return rest;
}

/** What is stacked as one: a group, or a shape on its own. */
export function blocksOf(custom: readonly AddedShape[]): AddedShape[][] {
  const blocks: AddedShape[][] = [];
  for (const shape of custom) {
    const last = blocks.at(-1);
    if (shape.group && last?.[0].group === shape.group) last.push(shape);
    else blocks.push([shape]);
  }
  return blocks;
}

/** The shapes that `id` is stacked with, itself included. */
export const blockOf = (custom: readonly AddedShape[], id: string): AddedShape[] =>
  blocksOf(custom).find((block) => block.some((s) => s.id === id)) ?? [];

function freeName(prefix: (n: number) => string, taken: (name: string) => boolean): string {
  let n = 1;
  while (taken(prefix(n))) n++;
  return prefix(n);
}

export const freeId = (custom: readonly AddedShape[]): string => freeName(addedId, (id) => custom.some((s) => s.id === id));

const freeGroup = (custom: readonly AddedShape[]): string => freeName((n) => `${PREFIX}${n}`, (id) => custom.some((s) => s.group === id));

/** Without groups that have nothing left to keep a part of. Their shapes go on doing what the group did. */
export function tidy({ custom, groups }: Stack): Stack {
  const blocks = blocksOf(custom).map((block) => {
    const { group } = block[0];
    if (!group || block.some((s) => s.op === "intersect")) return block;
    return block.map((s) => ({ ...loose(s), op: s.op === "add" ? (groups[group] ?? "add") : s.op }));
  });
  const kept = new Set(blocks.map((block) => block[0].group));
  return { custom: blocks.flat(), groups: Object.fromEntries(Object.entries(groups).filter(([group]) => kept.has(group))) };
}

const leavesInk = (model: LogoModel, shapes: AddedShape[], groups: Stack["groups"] = {}): boolean =>
  combineShapes(model, shapes, { strokes: "outline", groups }).layers.some((layer) => layer.loops.length > 0);

/** An intersecting shape that has nothing to work on yet. It waits in a group of its own, so that it wipes out nothing. */
export const isWaiting = (custom: readonly AddedShape[], shape: AddedShape): boolean =>
  shape.op === "intersect" && shape.group !== undefined && !blockOf(custom, shape.id).some((s) => s.op === "add");

const opOf = ({ groups }: Stack, group: string): AddedOp => groups[group] ?? "add";

/** Whether an intersecting shape can keep a part of this: an added shape, or an overlap that is added as a whole. */
const isAdding = (stack: Stack, block: AddedShape[]): boolean =>
  block.some((s) => s.op === "add") && (block[0].group === undefined || opOf(stack, block[0].group) === "add");

/** What of these shapes takes something away from everything before it: cuts, also those in an overlap that is added, and overlaps that cut as a whole. */
const cutting = (stack: Stack, shapes: AddedShape[]): AddedShape[] =>
  shapes.flatMap((s) => {
    const whole = s.group === undefined ? "add" : opOf(stack, s.group);
    if (whole === "cut") return [s];
    return whole === "add" && s.op === "cut" ? [loose(s)] : [];
  });

/** The topmost of `blocks` that `shape` has something in common with. What was cut out since then is not in it. */
function hostOf(stack: Stack, shape: AddedShape, blocks: AddedShape[][]): AddedShape[] | undefined {
  return blocks.findLast((block) => {
    if (!isAdding(stack, block)) return false;
    const since = stack.custom.slice(stack.custom.findIndex((s) => s.id === block.at(-1)!.id) + 1);
    return leavesInk(NOTHING, [...block.map(loose), loose(shape), ...cutting(stack, since)], stack.groups);
  });
}

/**
 * Puts the intersecting shape into one group with what it works on. The group takes the place that
 * this had in the list, so that everything else goes on doing exactly what it did.
 */
function joined(stack: Stack, shape: AddedShape, host: AddedShape[]): Stack {
  const rest = stack.custom.filter((s) => s.id !== shape.id);
  const group = host[0].group ?? freeGroup(rest);
  const members = [...host, shape].map((s) => ({ ...s, group }));
  return tidy({ ...stack, custom: blocksOf(rest).flatMap((block) => (block[0].id === host[0].id ? members : block)) });
}

/**
 * Finds out what the intersecting shape `id` works on: the last thing it touches of what was added
 * before it, or else after it, or else the upload. For that it goes before everything that was added,
 * so that it takes nothing away from there.
 */
export function settleIntersect(stack: Stack, id: string, upload: LogoModel): Stack {
  const at = stack.custom.findIndex((s) => s.id === id);
  const shape = stack.custom[at];
  if (shape?.op !== "intersect") return stack;
  const host = hostOf(stack, shape, blocksOf(stack.custom.slice(0, at))) ?? hostOf(stack, shape, blocksOf(stack.custom.slice(at + 1)));
  if (host) return joined(stack, shape, host);
  const alone = loose(shape);
  const rest = stack.custom.toSpliced(at, 1);
  if (leavesInk(upload, [alone, ...cutting(stack, rest)], stack.groups)) return tidy({ ...stack, custom: [alone, ...rest] });
  return tidy({ ...stack, custom: stack.custom.with(at, { ...alone, group: freeGroup(rest) }) });
}

/**
 * The other way round: gives the added shapes with these ids to intersecting ones that were still waiting
 * for something to work on. Not those that lay under one all along, as `before` shows: it has left them alone so far.
 */
export function joinWaiting(stack: Stack, ids: readonly string[], before?: Stack): Stack {
  return stack.custom.reduce((now, shape) => {
    if (ids.includes(shape.id) || !isWaiting(now.custom, shape)) return now;
    const under = new Set(before && blocksOf(before.custom).filter((block) => hostOf(before, shape, [block])).flatMap((block) => block.map((s) => s.id)));
    const host = hostOf(now, shape, blocksOf(now.custom).filter((block) => block.some((s) => s.op === "add" && ids.includes(s.id) && !under.has(s.id))));
    return host ? joined(now, shape, host) : now;
  }, stack);
}

/** Takes the group of `id` apart. Its intersecting shapes come last, so that they work on the whole logo. */
export function ungroup(stack: Stack, id: string): Stack {
  const group = stack.custom.find((s) => s.id === id)?.group;
  if (!group) return stack;
  const free = stack.custom.map((s) => (s.group === group ? { ...loose(s), op: s.op === "add" ? opOf(stack, group) : s.op } : s));
  const last = new Set(stack.custom.filter((s) => s.group === group && s.op === "intersect").map((s) => s.id));
  return tidy({ ...stack, custom: [...free.filter((s) => !last.has(s.id)), ...free.filter((s) => last.has(s.id))] });
}

/** Whether a group is still one without this shape. */
export function canTakeOut(custom: readonly AddedShape[], shape: AddedShape): boolean {
  if (shape.group === undefined || shape.op === "intersect") return false;
  return blockOf(custom, shape.id).some((s) => s.op === "add" && s.id !== shape.id);
}

/** Puts one shape of a group on its own again. It goes on doing what the group did. */
export function takeOut(stack: Stack, id: string): Stack {
  const block = blockOf(stack.custom, id);
  const shape = block.find((s) => s.id === id);
  if (!shape || !canTakeOut(stack.custom, shape)) return stack;
  const own = { ...loose(shape), op: shape.op === "add" ? opOf(stack, shape.group!) : shape.op };
  return tidy({ ...stack, custom: blocksOf(stack.custom).flatMap((b) => (b[0].id === block[0].id ? [own, ...block.filter((s) => s !== shape)] : b)) });
}

/** The groups among the shapes with these ids, whole, and the shapes on their own. Guides are left out. */
function sorted(custom: readonly AddedShape[], ids: readonly string[]): { grouped: AddedShape[][]; single: AddedShape[] } {
  const blocks = blocksOf(custom).filter((block) => block.some((s) => ids.includes(s.id)));
  return { grouped: blocks.filter((b) => b[0].group !== undefined), single: blocks.flatMap((b) => (b[0].group === undefined && b[0].op !== "guide" ? b : [])) };
}

/**
 * What `overlap` would make of the shapes with these ids: a new overlap that keeps what they have in
 * common, or a larger one out of an overlap and shapes beside it. null when neither makes sense.
 */
export function overlapKind(custom: readonly AddedShape[], ids: readonly string[]): "common" | "into" | null {
  const { grouped, single } = sorted(custom, ids);
  if (single.some((s) => s.op === "intersect")) return null;
  if (grouped.length === 1 && single.length > 0) return "into";
  return grouped.length === 0 && single.filter((s) => s.op === "add").length > 1 ? "common" : null;
}

export function overlap(stack: Stack, ids: readonly string[]): Stack {
  const kind = overlapKind(stack.custom, ids);
  if (!kind) return stack;
  const { grouped, single } = sorted(stack.custom, ids);
  const first = single.find((s) => s.op === "add");
  const members =
    kind === "common"
      ? single.map((s) => (s.op === "add" && s !== first ? { ...s, op: "intersect" as const } : s))
      : // Only what comes before an intersecting shape is kept to it, and cuts work on what comes before them.
        [...single.filter((s) => s.op === "add"), ...grouped[0], ...single.filter((s) => s.op === "cut")];
  const group = grouped[0]?.[0].group ?? freeGroup(stack.custom);
  const gone = new Set(members.map((s) => s.id));
  // In the place of the earliest of them, so that what was cut out of it stays cut out.
  const at = stack.custom.findIndex((s) => gone.has(s.id));
  const custom = stack.custom.flatMap((s, i) => (i === at ? members.map((m) => ({ ...m, group })) : gone.has(s.id) ? [] : [s]));
  return tidy({ ...stack, custom });
}

export function without({ custom, groups }: Stack, ids: ReadonlySet<string>): Stack {
  return tidy({ groups, custom: custom.filter((s) => !ids.has(s.id)) });
}

function swapped<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/**
 * Moves a shape within its group, or with `whole` the group, or a shape on its own, past what is
 * stacked next to it. The same stack when there is nothing to go past.
 */
export function moveInOrder(stack: Stack, id: string, direction: 1 | -1, whole: boolean): Stack {
  const blocks = blocksOf(stack.custom);
  const at = blocks.findIndex((block) => block.some((s) => s.id === id));
  if (at < 0) return stack;
  const block = blocks[at];
  if (block.length > 1 && !whole) {
    const from = block.findIndex((s) => s.id === id);
    const to = from + direction;
    if (to < 0 || to >= block.length) return stack;
    return { ...stack, custom: blocks.with(at, swapped(block, from, to)).flat() };
  }
  const to = at + direction;
  return to < 0 || to >= blocks.length ? stack : { ...stack, custom: swapped(blocks, at, to).flat() };
}

/** Nothing but the common part of its shapes, whichever of them is the one that is added. */
const isCommonPart = (block: AddedShape[]) => block.length > 1 && block.filter((s) => s.op === "add").length === 1 && block.every((s) => s.op === "add" || s.op === "intersect");

/** Whether what `change` makes of a block, such as its mirror image, is there already: as the block itself, or as another one that does the same. */
export function hasImage(stack: Stack, block: AddedShape[], change: (shape: AddedShape) => AddedShape): boolean {
  const does = (b: AddedShape[]) => (b[0].group === undefined ? undefined : opOf(stack, b[0].group));
  const images = block.map(change);
  return blocksOf(stack.custom).some(
    (other) =>
      other.length === block.length &&
      does(other) === does(block) &&
      images.every((image) => other.some((s) => sameForm(s, image) && (s.op === image.op || (isCommonPart(block) && isCommonPart(other))))),
  );
}

/** Whether a copy of the chosen shapes of a block, changed by `change`, would only lie on what is there already. */
export function isThere(stack: Stack, block: AddedShape[], ids: ReadonlySet<string>, change: (shape: AddedShape) => AddedShape): boolean {
  const chosen = block.filter((s) => ids.has(s.id));
  if (chosen.length === block.length || needsAll(block, chosen, change)) return hasImage(stack, block, change);
  return chosen.every((s) => block.some((other) => other.op === s.op && sameForm(other, change(s))));
}

/**
 * An overlap cuts its holes into what was there before it, so where copies of it cross, a later one would fill
 * the holes of an earlier one. This puts cuts that reach a copy behind their overlap. There they do the same to it,
 * and go through all the copies alike.
 */
export function cutsBehind(stack: Stack, ids: ReadonlySet<string>, changes: ((shape: AddedShape) => AddedShape)[]): Stack {
  let moved = false;
  const custom = blocksOf(stack.custom).flatMap((block) => {
    const { group } = block[0];
    if (group === undefined || opOf(stack, group) !== "add" || !block.every((s) => ids.has(s.id))) return block;
    const last = block.findLastIndex((s) => s.op === "add");
    const cuts = block.filter((s, i) => s.op === "cut" && i > last);
    const rest = block.filter((s) => !cuts.includes(s));
    const reaches = (cut: AddedShape) => changes.some((change) => leavesInk(NOTHING, [...rest.map((s) => change(loose(s))), { ...loose(cut), op: "intersect" }]));
    if (!cuts.some(reaches)) return block;
    moved = true;
    return [...rest, ...cuts.map(loose)];
  });
  return moved ? { ...stack, custom } : stack;
}

/**
 * Copies of the shapes with these ids, changed by `change`. They are stacked on top of the originals, or
 * with `beside` each right after its own, so that a shape and its reflection meet the same cuts.
 */
export function withCopies(stack: Stack, ids: ReadonlySet<string>, change: (shape: AddedShape) => AddedShape, beside = false): Stack & { copies: string[] } {
  const all = [...stack.custom];
  const groups = { ...stack.groups };
  const copies: string[] = [];
  const copy = (shape: AddedShape, group: string | undefined): AddedShape => {
    const made = { ...change(loose(shape)), id: freeId(all), ...(group && { group }) };
    copies.push(made.id);
    all.push(made);
    return made;
  };
  const blocks: AddedShape[][] = [];
  const onTop: AddedShape[][] = [];
  let last = 0;
  for (const block of blocksOf(stack.custom)) {
    const chosen = block.filter((s) => ids.has(s.id));
    const { group } = block[0];
    if (chosen.length > 0 && chosen.length < block.length && !needsAll(block, chosen, change)) {
      // A part of a group goes on doing its work there.
      blocks.push(block.flatMap((s) => (chosen.includes(s) ? [s, copy(s, group)] : [s])));
      continue;
    }
    blocks.push(block);
    if (chosen.length === 0) continue;
    const own = group && freeGroup(all);
    if (group && own && group in groups) groups[own] = groups[group];
    (beside ? blocks : onTop).push(block.map((s) => copy(s, own)));
    last = blocks.length;
  }
  return { custom: [...blocks.slice(0, last), ...onTop, ...blocks.slice(last)].flat(), groups, copies };
}

/** A second intersecting shape can only take more away, and a copy that lies outside of the first one would not show. Then the whole group is meant. */
function needsAll(block: AddedShape[], chosen: AddedShape[], change: (shape: AddedShape) => AddedShape): boolean {
  if (chosen.some((s) => s.op === "intersect")) return true;
  const limits = block.filter((s) => s.op === "intersect").map(loose);
  return chosen.some((s) => s.op === "add") && !leavesInk(NOTHING, [...chosen.filter((s) => s.op === "add").map((s) => change(loose(s))), ...limits]);
}
