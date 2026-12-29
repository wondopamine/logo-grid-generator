/**
 * Overlaps: added shapes of which only what an intersecting shape covers is kept.
 * The list of added shapes stays flat. The members of a group stand next to each other in it.
 */
import { addedId } from "./added";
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
function loose<S extends AddedShape>(shape: S): S {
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

const leavesInk = (model: LogoModel, shapes: AddedShape[]): boolean =>
  combineShapes(model, shapes).layers.some((layer) => layer.loops.length > 0);

/** An intersecting shape that has nothing to work on yet. It waits in a group of its own, so that it wipes out nothing. */
export const isWaiting = (custom: readonly AddedShape[], shape: AddedShape): boolean =>
  shape.op === "intersect" && shape.group !== undefined && !blockOf(custom, shape.id).some((s) => s.op === "add");

/**
 * Finds out what the intersecting shape `id` works on: the loose shapes it touches, or else
 * the upload with everything on it, or else the topmost group it touches. Groups count as finished.
 */
export function settleIntersect(stack: Stack, id: string, upload: LogoModel): Stack {
  const at = stack.custom.findIndex((s) => s.id === id);
  const shape = stack.custom[at];
  if (shape?.op !== "intersect") return stack;
  const alone = loose(shape);
  const before = blocksOf(stack.custom.slice(0, at));
  const after = stack.custom.slice(at + 1);
  const touches = (block: AddedShape[]) => leavesInk(NOTHING, [...block.map(loose), alone]);
  const isLoose = ([first]: AddedShape[]) => !first.group;

  const first = before.findIndex((block) => isLoose(block) && block[0].op === "add" && touches(block));
  if (first >= 0) {
    // What was cut out of those shapes since then stays cut out of them.
    const joins = (block: AddedShape[], i: number) =>
      i >= first && isLoose(block) && (block[0].op === "add" ? touches(block) : block[0].op !== "guide");
    const group = freeGroup(stack.custom.filter((s) => s.id !== id));
    const members = [...before.filter(joins).flat(), alone].map((s) => ({ ...s, group }));
    return tidy({ ...stack, custom: [...before.filter((b, i) => !joins(b, i)).flat(), ...members, ...after] });
  }
  if (leavesInk(upload, [alone])) return tidy({ ...stack, custom: [...before.flat(), alone, ...after] });
  const host = before.findLast((block) => !isLoose(block) && (stack.groups[block[0].group!] ?? "add") === "add" && touches(block));
  if (host) {
    const joined = before.flatMap((block) => (block === host ? [...block, { ...alone, group: host[0].group }] : block));
    return tidy({ ...stack, custom: [...joined, ...after] });
  }
  const group = freeGroup(stack.custom.filter((s) => s.id !== id));
  return tidy({ ...stack, custom: [...before.flat(), { ...alone, group }, ...after] });
}

/** Every member of the group of `id` for itself again, so that an intersecting one works on the whole logo. */
export function ungroup({ custom, groups }: Stack, id: string): Stack {
  const group = custom.find((s) => s.id === id)?.group;
  if (!group) return { custom, groups };
  const op = groups[group] ?? "add";
  return tidy({ groups, custom: custom.map((s) => (s.group === group ? { ...loose(s), op: s.op === "add" ? op : s.op } : s)) });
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

/** Copies of the shapes with these ids, changed by `change` and stacked on top of the originals. A whole group gives a new group. */
export function withCopies(stack: Stack, ids: ReadonlySet<string>, change: (shape: AddedShape) => AddedShape): Stack & { copies: string[] } {
  const copies: string[] = [];
  const groups = { ...stack.groups };
  let custom = stack.custom;
  let last = -1;
  const made: AddedShape[] = [];
  const copy = (shape: AddedShape, group: string | undefined): AddedShape => {
    const id = freeId([...custom, ...made]);
    copies.push(id);
    return { ...change(loose(shape)), id, ...(group && { group }) };
  };
  for (const block of blocksOf(stack.custom)) {
    const chosen = block.filter((s) => ids.has(s.id));
    if (chosen.length === 0) continue;
    const { group } = block[0];
    if (group && chosen.length < block.length) {
      // A part of a group goes on doing its work there.
      for (const shape of chosen) {
        const at = custom.findIndex((s) => s.id === shape.id) + 1;
        custom = [...custom.slice(0, at), copy(shape, group), ...custom.slice(at)];
      }
      continue;
    }
    const own = group && freeGroup([...custom, ...made]);
    if (group && own && group in groups) groups[own] = groups[group];
    for (const shape of chosen) made.push(copy(shape, own));
    last = custom.findIndex((s) => s.id === block.at(-1)!.id);
  }
  return { custom: [...custom.slice(0, last + 1), ...made, ...custom.slice(last + 1)], groups, copies };
}
