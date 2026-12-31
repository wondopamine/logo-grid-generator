/** Everything the editor knows, and the history of the drawing. */
import { create } from "zustand";
import { ARTBOARD, ARTWORK_SIZE, PHI, TraceError } from "./types";
import { asCircle, circleOnScale, isSymmetric, onScale, patchAdded, reflected, type AddedPatch } from "./added";
import { NEW_LAYER_COLOR, type AddedOp, type AddedShape } from "./combine";
import { clamp } from "./geometry";
import { blockOf, blocksOf, cutsBehind, freeId, hasImage, isThere, isWaiting, joinWaiting, loose, moveInOrder, overlap, overlapKind, settleIntersect, takeOut, tidy, ungroup, withCopies, without, type Stack } from "./groups";
import { DEFAULT_GUIDES } from "./guides";
import { adoptEdit, dropEdits, isEdited, relabel, runPipeline, type PipelineOptions, type PipelineRun } from "./pipeline";
import { DEFAULT_PROPORTIONS, snapRadius } from "./proportions";
import { reshape } from "./reshape";
import { EXACT, goldenStep, stepFrom } from "./scale";
import { centreOf } from "./scene";
import { applyTheme, defaultStyle, THEMES } from "./themes";
import { balanceOf, inkMiddle, leanOf, turned } from "./together";
import { DEFAULT_TRACE_OPTIONS } from "./trace";
import type {
  CircleShape,
  GuideSettings,
  LogoModel,
  PresentationStyle,
  ProportionOptions,
  RasterImage,
  Shape,
  ShapePatch,
  TraceOptions,
} from "./types";

export interface Upload {
  name: string;
  /** null for a drawing started from a blank grid. */
  image: RasterImage | null;
  /** Shows the same pixels as `image`. Empty without one. */
  url: string;
}

/** The undoable part of the state. */
export interface Drawing extends Stack {
  upload: Upload;
  run: PipelineRun;
  /** Shapes whose guides are switched off. */
  hidden: ReadonlySet<string>;
  guides: GuideSettings;
  style: PresentationStyle;
}

interface Entry {
  label: string;
  drawing: Drawing;
}

interface Gesture {
  label: string;
  /** What is changed, if that is one shape or a few. */
  about: string;
  before: Drawing;
  /** The outline as it was when this drag or key press began. */
  origin: LogoModel;
  /** The outline was changed by hand, so it becomes the base for later stages. */
  reshaped: boolean;
  /** The same change made again right away counts as part of this one. Never true of a drag. */
  repeats: boolean;
  /** Waiting for a scheduled run before it can be written to the history. */
  closing: boolean;
}

export interface Notice {
  text: string;
  tone: "error" | "info";
}

export type DrawTool = "circle" | "rect";
export type Tool = "select" | "regions" | DrawTool;

/** An added shape before it has a name. */
export type NewShape = AddedShape extends infer S ? (S extends AddedShape ? Omit<S, "id" | "op" | "group"> : never) : never;

/** Added shape id -> what changes about it. */
export type AddedPatches = Readonly<Record<string, AddedPatch>>;

export interface StudioState {
  drawing: Drawing | null;
  /** What the controls show. The drawing catches up a moment later. */
  options: PipelineOptions;
  busy: "reading" | "updating" | null;
  notice: Notice | null;
  /** Spoken to screen readers. */
  status: string;
  past: Entry[];
  future: Entry[];
  selection: string | null;
  /** Added shapes that are selected together with `selection`. */
  also: readonly string[];
  /** Every click adds to the selection, for hands without a Shift key. */
  gathering: boolean;
  hover: string | null;
  tool: Tool;
  /** What the next shape does to the logo. */
  op: AddedOp;
  /** Dragged shapes stop at tangents, centres, the grid and the scale. */
  snapping: boolean;
  /** Opacity of the upload beneath the drawing, 0..1. */
  original: number;
  comparing: boolean;

  open: (load: () => Promise<Upload>) => Promise<boolean>;
  openBlank: () => void;
  setTrace: (patch: Partial<TraceOptions>, live?: boolean) => void;
  setDetail: (detail: number, live?: boolean) => void;
  /** Thickness of the lines of a line logo. null takes it from the upload. */
  setPenWidth: (width: number | null, live?: boolean) => void;
  setProportions: (patch: Partial<ProportionOptions>, live?: boolean) => void;
  toggleRegion: (id: string) => void;
  resetEdits: () => void;

  /** Bracket a drag. Everything between the two is one step in the history. */
  beginDrag: (label: string) => void;
  endGesture: () => void;
  cancelGesture: () => void;
  /** Returns false when the outline could not follow. */
  dragShape: (id: string, patch: ShapePatch | AddedPatch) => boolean;
  /** The same for several added shapes at once. */
  dragShapes: (patches: AddedPatches) => void;
  setShape: (id: string, patch: ShapePatch | AddedPatch, label: string) => void;
  setShapes: (patches: AddedPatches, label: string) => void;
  /** One shape goes to the next size. Several grow or shrink together. */
  stepSize: (ids: Ids, direction: 1 | -1) => void;

  /** Adds a shape that does what `op` says and selects it. Part of the open gesture, if there is one. */
  addShape: (shape: NewShape) => string | null;
  /** Adds a circle with its radius on the scale. */
  addCircle: (at: { x: number; y: number }, r: number) => void;
  /** What a shape does to the logo: the selected one or group if the user added it, and every one drawn from now on. */
  setOp: (op: AddedOp) => void;
  /** Takes the overlap apart that `id` belongs to, so that its intersecting shapes work on the whole logo. */
  release: (id: string) => void;
  /** Takes one shape out of its overlap. */
  takeOut: (id: string) => void;
  /** Keeps what these shapes have in common, or puts them into the overlap that is among them. */
  overlap: (ids: Ids) => void;
  snapToScale: (id: string) => void;
  /** With `mirrored`, the copy lands on the other side of the centre line. */
  duplicate: (ids: Ids, mirrored?: boolean) => void;
  /** Moves shapes sideways until what is left of them sits on the centre line. */
  centre: (ids: Ids) => void;
  /** Turns shapes as one until the middle of the second lies this way from that of the first. */
  turn: (ids: Ids, angle: number) => void;
  /** Repeats shapes around the centre of the drawing until there are `count` of them, evenly spread. */
  repeatAround: (ids: Ids, count: number) => void;
  /** Later shapes act on what the earlier ones left. `whole` moves the group that `id` belongs to. */
  reorder: (id: string, direction: 1 | -1, whole?: boolean) => void;
  /** Deletes added shapes, or hides a circle the logo is built from. */
  removeShape: (ids: Ids) => void;
  /** Hides the guides of these shapes, or shows them if all of them are hidden. */
  toggleHidden: (ids: Ids) => void;
  setGuides: (patch: Partial<GuideSettings>, live?: boolean) => void;
  setStyle: (patch: Partial<PresentationStyle>, live?: boolean) => void;
  setTheme: (id: string) => void;

  undo: () => void;
  redo: () => void;

  select: (id: string | null, also?: readonly string[]) => void;
  /** A click on a shape. The first one on a group takes all of it, the next one the shape itself. `more` adds to the selection or takes away from it. */
  pick: (id: string | null, more?: boolean) => void;
  setHover: (id: string | null) => void;
  setGathering: (gathering: boolean) => void;
  setTool: (tool: Tool) => void;
  setSnapping: (snapping: boolean) => void;
  setOriginal: (opacity: number) => void;
  setComparing: (comparing: boolean) => void;
  notify: (text: string, tone?: Notice["tone"]) => void;
  dismissNotice: () => void;
}

type Ids = string | readonly string[];

const HISTORY_LIMIT = 200;
/** Repeated key presses and slider nudges this close together count as one step. */
const MERGE_MS = 800;
const MIN_RADIUS = 2;
/** Bounds for what is typed. Beyond them there is nothing to see, only work for the browser. */
const FARTHEST = 5 * ARTBOARD;
const LARGEST = 10 * ARTBOARD;
const ORIGINAL_UNDER_SKETCH = 0.3;
/** Far enough for a copy to be seen beside its original. */
const COPY_OFFSET = 20;
/** Artboard units. Less than any readout shows. */
const UNSEEN = 1e-3;
/** How far a circle may shift and still be taken for the same one. */
const SAME_PLACE = 8;
/** How much several shapes grow or shrink at a time when there is no scale to go by. */
const FREE_STEP = 1.05;

const STYLE_LABELS: Record<Exclude<keyof PresentationStyle, "standIn" | "followsTheme">, string> = {
  background: "Change background",
  gridColor: "Change grid colour",
  logoColor: "Change logo colour",
  look: "Change look",
  lineWidth: "Change line weight",
  gridOpacity: "Change grid strength",
};

const START_OPTIONS: PipelineOptions = { trace: DEFAULT_TRACE_OPTIONS, detail: null, proportions: DEFAULT_PROPORTIONS };

/** The logo's own colours. Shapes drawn from nothing start out in the default ink. */
export const logoColors = (model: LogoModel): string[] =>
  model.layers.length > 0 ? [...new Set(model.layers.map((layer) => layer.color))] : [NEW_LAYER_COLOR];

export const isBlank = (drawing: Drawing): boolean => drawing.upload.image === null;

export const findAdded = (drawing: Drawing, id: string | null): AddedShape | null =>
  drawing.custom.find((c) => c.id === id) ?? null;

/** The circle with this id, whether the logo is built from it or the user added it. */
export function findCircle(drawing: Drawing, id: string): CircleShape | null {
  const added = findAdded(drawing, id);
  if (added) return asCircle(added);
  const shape = drawing.run.model.shapes[id];
  return shape?.kind === "circle" ? shape : null;
}

const exists = (drawing: Drawing, id: string) => id in drawing.run.model.shapes || drawing.custom.some((c) => c.id === id);

/** Everything that is selected, the shape that leads first. */
export const chosen = ({ selection, also }: Pick<StudioState, "selection" | "also">): string[] => (selection === null ? [] : [selection, ...also]);

/** The group that is selected as a whole, and nothing else with it. */
export function chosenGroup(drawing: Drawing, ids: readonly string[]): string | null {
  if (ids.length < 2) return null;
  const block = blockOf(drawing.custom, ids[0]);
  return block.length === ids.length && block.every((s) => ids.includes(s.id)) ? (block[0].group ?? null) : null;
}

/** A circle that mirror symmetry holds on the centre line. It cannot move sideways. */
export const isOnAxis = ({ run }: Drawing, id: string): boolean => run.model.mirrorX !== null && run.model.pairs.some(([a, b]) => a === id && b === id);

/** Sizes and places that make sense, whatever was asked for. */
function limited<P extends object>(patch: P): P {
  const limits: Record<string, [number, number]> = {
    ...Object.fromEntries(["cx", "cy", "offset"].map((key) => [key, [-FARTHEST, FARTHEST]])),
    ...Object.fromEntries(["r", "width", "height", "radius"].map((key) => [key, [0, LARGEST]])),
  };
  return Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, limits[key] && value !== undefined ? clamp(value, ...limits[key]) : value])) as P;
}

/** Whether two pieces of plain data say the same, up to what no one could see. */
function alike(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < UNSEEN;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (a instanceof Set && b instanceof Set) return a.size === b.size && [...a].every((v) => b.has(v));
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && alike(a[k as keyof typeof a], b[k as keyof typeof b]));
}

const isSame = (a: Drawing, b: Drawing): boolean =>
  a.upload === b.upload &&
  (["custom", "groups", "hidden", "guides", "style"] as const).every((part) => alike(a[part], b[part])) &&
  alike(a.run.options, b.run.options) &&
  alike(a.run.model, b.run.model);

/** The shape of `after` that took the place of `shape` when the upload was read again, if one did. */
function successor(shape: Shape | undefined, after: LogoModel): string[] {
  if (!shape) return [];
  const apart = (other: Shape): number => {
    if (shape.kind === "circle" && other.kind === "circle") return Math.max(Math.hypot(shape.cx - other.cx, shape.cy - other.cy), Math.abs(shape.r - other.r));
    if (shape.kind === "line" && other.kind === "line") return Math.max(Math.abs(shape.offset - other.offset), Math.abs(shape.angle - other.angle) * SAME_PLACE);
    return Infinity;
  };
  const near = Object.values(after.shapes).map((s) => ({ id: s.id, d: apart(s) })).sort((a, b) => a.d - b.d)[0];
  return near && near.d < SAME_PLACE ? [near.id] : [];
}

/** Something that reads the upload again starts from a fresh outline. */
const EDITS_LOST = "This reads your upload again, so the changes you made to its outline are gone. Undo brings them back.";

const round = (v: number) => Math.round(v * 10) / 10;

/** Copies of these shapes should all look the same, also where they cross. A pen draws the edge of a cut too, so on a line logo the cuts stay in their overlap. */
const forCopies = (drawing: Drawing, ids: ReadonlySet<string>, changes: ((shape: AddedShape) => AddedShape)[]): Stack =>
  drawing.run.model.layers.some((layer) => layer.mode === "stroke") ? drawing : cutsBehind(drawing, ids, changes);
const CUTS_BEHIND: Notice = { tone: "info", text: "The cuts now follow their overlaps in the list, so that every copy looks the same." };

const turnedPatch = (shape: AddedShape): AddedPatch => ({ cx: shape.cx, cy: shape.cy, ...(shape.kind === "rect" && { angle: shape.angle }) });

/** Lets the browser draw the busy state before the main thread is taken up. */
function afterPaint(run: () => void, wait = 0): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (typeof requestAnimationFrame !== "function") {
    timer = setTimeout(run, wait);
    return () => clearTimeout(timer);
  }
  const frame = requestAnimationFrame(() => {
    timer = setTimeout(run, wait);
  });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}

/** First reading of an upload, with the defaults that suit what it turned out to be. */
function firstDrawing(upload: Upload): Drawing {
  const plain = runPipeline(upload.image, START_OPTIONS);
  const rough = plain.trace.rough;
  const run = rough
    ? runPipeline(upload.image, { ...START_OPTIONS, proportions: { ...DEFAULT_PROPORTIONS, system: "golden" } }, plain)
    : plain;
  return {
    upload,
    run,
    custom: [],
    groups: {},
    hidden: new Set(),
    guides: DEFAULT_GUIDES,
    style: defaultStyle(logoColors(run.model), rough ? "tint" : "solid"),
  };
}

function blankDrawing(): Drawing {
  return {
    upload: { name: "Untitled", image: null, url: "" },
    run: runPipeline(null, { ...START_OPTIONS, proportions: { ...DEFAULT_PROPORTIONS, system: "golden" } }),
    custom: [],
    groups: {},
    hidden: new Set(),
    guides: { ...DEFAULT_GUIDES, modules: true },
    style: defaultStyle([NEW_LAYER_COLOR], "solid"),
  };
}

/** Filled areas can only be chosen while there are some. */
const toolFor = (tool: Tool, { run }: Drawing): Tool => (tool === "regions" && (run.trace.kind !== "outline" || run.trace.regions.length === 0) ? "select" : tool);

export const useStudio = create<StudioState>()((set, get) => {
  let gesture: Gesture | null = null;
  let cancelRun: (() => void) | null = null;
  let lastCost = 0;
  let lastStep = { label: "", about: "", at: 0 };
  let opening = 0;

  const patchDrawing = (patch: Partial<Drawing>) => {
    const { drawing } = get();
    if (drawing) set({ drawing: { ...drawing, ...patch } });
  };

  /** What is still selected once `drawing` is on screen. */
  const selectedIn = (drawing: Drawing): Pick<StudioState, "selection" | "also"> => {
    const [selection = null, ...also] = chosen(get()).filter((id) => exists(drawing, id));
    return { selection, also };
  };

  const remember = (label: string, before: Drawing, about = "", repeats = false) => {
    set((s) => ({ past: [...s.past, { label, drawing: before }].slice(-HISTORY_LIMIT), future: [] }));
    lastStep = { label: repeats ? label : "", about, at: Date.now() };
  };

  const closeGesture = () => {
    const open = gesture;
    gesture = null;
    const { drawing } = get();
    if (!open || !drawing || drawing === open.before) return;
    // Back where it began: nothing happened, and undo should not say so.
    if (isSame(drawing, open.before)) {
      set({ drawing: open.before });
      return;
    }
    if (open.reshaped) patchDrawing({ run: adoptEdit(drawing.run, drawing.run.model) });
    remember(open.label, open.before, open.about, open.repeats);
  };

  /** Bring the drawing up to date with the options. On failure the options go back to what is on screen. */
  const recompute = () => {
    cancelRun?.();
    cancelRun = null;
    const { drawing, options, selection, also, tool } = get();
    if (!drawing) return;
    const started = performance.now();
    try {
      const run = runPipeline(drawing.upload.image, options, drawing.run);
      const anew = run.fit !== drawing.run.fit;
      // Reading the upload again names its circles anew, so what was said about one goes to the circle in its place.
      const follow = (id: string) => (anew && id in drawing.run.model.shapes ? successor(drawing.run.model.shapes[id], run.model) : [id]);
      const next = { ...drawing, run, hidden: anew ? new Set([...drawing.hidden].flatMap(follow)) : drawing.hidden };
      const lost = isEdited((gesture?.before ?? drawing).run) && !isEdited(run);
      set({ drawing: next, busy: null, notice: lost ? { text: EDITS_LOST, tone: "info" } : null, selection: selection && (follow(selection)[0] ?? null), also: selection ? also : [], tool: toolFor(tool, next) });
      set(selectedIn(next));
    } catch (error) {
      set({
        options: drawing.run.options,
        busy: null,
        notice: {
          tone: "error",
          text: `${error instanceof TraceError ? error.message : "That setting doesn't work for this image."} Nothing was changed.`,
        },
      });
      closeGesture();
    }
    lastCost = performance.now() - started;
    if (gesture?.closing) closeGesture();
  };

  /** Finish anything still pending, so that the next step starts from a settled drawing. */
  const settle = () => {
    if (cancelRun) recompute();
    closeGesture();
  };

  const begin = (label: string, about = "", merge = false) => {
    if (gesture && !gesture.closing && gesture.label === label && gesture.about === about) return;
    settle();
    const { drawing, past } = get();
    if (!drawing) return;
    let before = drawing;
    const last = past[past.length - 1];
    if (merge && last?.label === label && lastStep.label === label && lastStep.about === about && Date.now() - lastStep.at < MERGE_MS) {
      before = last.drawing;
      set({ past: past.slice(0, -1) });
    }
    gesture = { label, about, before, origin: drawing.run.model, reshaped: false, repeats: merge, closing: false };
  };

  const end = () => {
    if (!gesture) return;
    if (cancelRun) gesture.closing = true;
    else closeGesture();
  };

  const change = (label: string, live: boolean, apply: () => void, about = "") => {
    if (!get().drawing) return;
    // Only sliders and repeated keys run together. Two switches flipped in a row are two steps.
    begin(label, about, live);
    apply();
    if (!live) end();
  };

  /** Heavy stages run one at a time and always on the newest options, leaving time to draw in between. */
  const setOptions = (label: string, live: boolean, options: PipelineOptions, guides?: Partial<GuideSettings>) =>
    change(label, live, () => {
      set({ options });
      if (guides) patchDrawing({ guides: { ...get().drawing!.guides, ...guides } });
      if (cancelRun) return;
      set({ busy: "updating" });
      cancelRun = afterPaint(recompute, Math.min(120, lastCost / 2));
    });

  const travel = (from: "past" | "future", verb: string) => {
    if (gesture) settle();
    const { drawing } = get();
    const stack = get()[from];
    const entry = stack[stack.length - 1];
    if (!drawing || !entry) return;
    lastStep = { label: "", about: "", at: 0 };
    const other = from === "past" ? "future" : "past";
    set((s) => ({
      ...({ [from]: stack.slice(0, -1), [other]: [...s[other], { label: entry.label, drawing }] } as Pick<StudioState, "past" | "future">),
      drawing: entry.drawing,
      options: entry.drawing.run.options,
      ...selectedIn(entry.drawing),
      tool: toolFor(s.tool, entry.drawing),
      hover: null,
      notice: null,
      status: `${verb}: ${entry.label}`,
    }));
  };

  const moveAdded = (patches: AddedPatches) => {
    const { drawing } = get();
    if (!drawing || !gesture) return;
    const custom = drawing.custom.map((c) => (patches[c.id] ? patchAdded(c, limited(patches[c.id])) : c));
    const { custom: start, groups } = gesture.before;
    const old = new Map(start.map((s) => [s.id, s]));
    // An intersecting shape looks for what it works on while it is drawn, and for as long as it has not found anything.
    const seeking = custom.filter((s) => s.op === "intersect" && (!old.has(s.id) || isWaiting(start, old.get(s.id)!)));
    if (seeking.length === 0) {
      patchDrawing({ custom });
      return;
    }
    // Always from the overlaps there were at the start, so that passing over a shape leaves no trace.
    const now = new Map(custom.map((s) => [s.id, s]));
    const asBefore = ({ id, group }: AddedShape): AddedShape => ({ ...loose(now.get(id)!), ...(group && { group }) });
    const list = [...start.map(asBefore), ...custom.filter((s) => !old.has(s.id)).map(loose)];
    const moved = Object.keys(patches);
    // One that moves along with other shapes is not being put over anything.
    const own = moved.some((id) => now.get(id)?.op === "add") ? [] : seeking.filter((s) => moved.includes(s.id));
    const settled = own.reduce((stack, s) => settleIntersect(stack, s.id, drawing.run.model), { custom: list, groups } as Stack);
    patchDrawing(joinWaiting(settled, moved, gesture.before));
  };

  /** One hand edit, applied to the model on screen. */
  const move = (id: string, patch: ShapePatch | AddedPatch): boolean => {
    const { drawing } = get();
    if (!drawing || !gesture) return false;
    if (findAdded(drawing, id)) {
      moveAdded({ [id]: patch as AddedPatch });
      return true;
    }
    const result = reshape(gesture.origin, drawing.run.model, id, limited(patch as ShapePatch));
    if (result.model !== drawing.run.model) {
      gesture.reshaped = true;
      const run = relabel(drawing.run, result.model);
      patchDrawing({ run: { ...run, base: { ...run.base, model: result.model } } });
    }
    return result.ok;
  };

  const nameOf = (shape: AddedShape) => (shape.kind === "circle" ? "circle" : "rectangle");

  /** The added shapes among `ids`, and what to call them together. */
  const addedAmong = (drawing: Drawing, ids: Ids): { shapes: AddedShape[]; name: string } => {
    const wanted = new Set([ids].flat());
    const shapes = drawing.custom.filter((c) => wanted.has(c.id));
    return { shapes, name: shapes.length === 1 ? nameOf(shapes[0]) : chosenGroup(drawing, shapes.map((s) => s.id)) ? "overlap" : "shapes" };
  };

  return {
    drawing: null,
    options: START_OPTIONS,
    busy: null,
    notice: null,
    status: "",
    past: [],
    future: [],
    selection: null,
    also: [],
    gathering: false,
    hover: null,
    tool: "select",
    op: "add",
    snapping: true,
    original: 0,
    comparing: false,

    openBlank: () => {
      opening++;
      settle();
      const next = blankDrawing();
      const before = get().drawing;
      if (before) remember("Start a blank grid", before);
      set({
        drawing: next,
        options: next.run.options,
        busy: null,
        notice: null,
        selection: null,
        also: [],
        hover: null,
        tool: "circle",
        op: "add",
        original: 0,
        status: "Blank grid ready. Draw a circle to begin.",
      });
    },
    open: async (load) => {
      const ticket = ++opening;
      settle();
      set({ busy: "reading", notice: null, status: "Reading your image" });
      try {
        const upload = await load();
        await new Promise<void>((resolve) => afterPaint(resolve));
        if (ticket !== opening) return false;
        const next = firstDrawing(upload);
        const before = get().drawing;
        if (before) remember("Replace image", before);
        const circles = Object.values(next.run.model.shapes).filter((s) => s.kind === "circle").length;
        set({
          drawing: next,
          options: next.run.options,
          busy: null,
          selection: null,
          also: [],
          hover: null,
          tool: "select",
          original: next.run.trace.rough ? ORIGINAL_UNDER_SKETCH : 0,
          status: `${upload.name} is ready, built from ${circles} circles`,
        });
        return true;
      } catch (error) {
        if (ticket !== opening) return false;
        set({
          busy: null,
          notice: { tone: "error", text: error instanceof TraceError ? error.message : "Something went wrong while reading this image. Try another file." },
        });
        return false;
      }
    },

    setTrace: (patch, live = false) => {
      const { drawing, options } = get();
      const label = "kind" in patch ? "Change source type" : "gapClose" in patch ? "Close gaps" : "mirror" in patch ? "Mirror" : "Filled areas";
      const trace = { ...options.trace, ...patch };
      // Closing gaps is about an outline. Guessing anew on every step could take that away in the middle of a drag.
      if ("gapClose" in patch && trace.kind === "auto" && drawing) trace.kind = drawing.run.trace.kind;
      setOptions(label, live, { ...options, trace });
    },
    setDetail: (detail, live = false) => setOptions("Change detail", live, { ...get().options, detail }),
    setPenWidth: (penWidth, live = false) => setOptions("Change line thickness", live, { ...get().options, penWidth }),
    setProportions: (patch, live = false) => {
      const { options } = get();
      const label = "system" in patch ? "Change proportions" : "strength" in patch ? "Change strength" : "divisions" in patch ? "Change divisions" : "Half steps";
      const { system } = options.proportions;
      // The squares come and go with the system that is built on them.
      const blank = get().drawing?.upload.image === null;
      const guides = !blank && patch.system && patch.system !== system && [patch.system, system].includes("grid") ? { modules: patch.system === "grid" } : undefined;
      setOptions(label, live, { ...options, proportions: { ...options.proportions, ...patch } }, guides);
    },
    toggleRegion: (id) => {
      const { drawing, options, setTrace } = get();
      const region = drawing?.run.trace.regions.find((r) => r.id === id);
      if (!region) return;
      const filled = options.trace.regionFill[id] ?? region.filled;
      setTrace({ regionFill: { ...options.trace.regionFill, [id]: !filled } });
    },
    resetEdits: () => {
      settle();
      const { drawing } = get();
      if (!drawing || !isEdited(drawing.run)) return;
      change("Reset edits", false, () => patchDrawing({ run: dropEdits(drawing.run) }));
    },

    beginDrag: (label) => begin(label),
    endGesture: end,
    cancelGesture: () => {
      if (!gesture) return;
      const { before } = gesture;
      gesture = null;
      cancelRun?.();
      cancelRun = null;
      set({ drawing: before, options: before.run.options, busy: null, ...selectedIn(before) });
    },
    dragShape: move,
    dragShapes: moveAdded,
    setShape: (id, patch, label) => {
      const { drawing } = get();
      if (!drawing) return;
      const thing = findCircle(drawing, id) ? "circle" : "edge";
      const held = "cx" in patch && patch.cx !== undefined && isOnAxis(drawing, id) && Math.abs(patch.cx - drawing.run.model.mirrorX!) > EXACT;
      const apply = () => {
        const ok = move(id, patch);
        if (held) set({ notice: { tone: "info", text: "Mirror keeps this circle on the centre line. It can only move up and down." } });
        else if (!ok) set({ notice: { tone: "info", text: `The outline can't stretch that far, so the ${thing} stopped where it still holds together.` } });
        else if (get().notice?.tone === "info") set({ notice: null });
      };
      change(label, true, apply, id);
      end();
    },
    setShapes: (patches, label) => {
      change(label, true, () => moveAdded(patches), Object.keys(patches).join(" "));
      end();
    },
    stepSize: (ids, direction) => {
      const { drawing, options, setShape, setShapes } = get();
      if (!drawing) return;
      const { shapes } = addedAmong(drawing, ids);
      if (shapes.length > 1) {
        const { system } = options.proportions;
        if (system === "grid") {
          set({ notice: { tone: "info", text: "On the grid, shapes can only be resized one at a time: growing together would take them off it." } });
          return;
        }
        const factor = (system === "golden" ? PHI ** goldenStep(options.proportions) : FREE_STEP) ** direction;
        const middle = balanceOf(shapes);
        if (shapes.some((s) => (s.kind === "circle" ? s.r : Math.min(s.width, s.height)) * factor < MIN_RADIUS)) return;
        const grown = (s: AddedShape): AddedPatch => ({
          cx: middle.x + (s.cx - middle.x) * factor,
          cy: middle.y + (s.cy - middle.y) * factor,
          ...(s.kind === "circle" ? { r: s.r * factor } : { width: s.width * factor, height: s.height * factor, radius: s.radius * factor }),
        });
        setShapes(Object.fromEntries(shapes.map((s) => [s.id, grown(s)])), "Resize shapes");
        return;
      }
      const { unit } = drawing.run.report;
      const { proportions } = options;
      const scaled = proportions.system !== "none" && unit > 0;
      const [rect] = shapes;
      if (rect?.kind === "rect") {
        const { width, height, radius } = rect;
        // Half a module on every side keeps the sides on the grid. Any other size grows in proportion.
        const factor = (scaled ? PHI ** goldenStep(proportions) : FREE_STEP) ** direction;
        const patch =
          scaled && proportions.system === "grid"
            ? { width: width + direction * unit, height: height + direction * unit }
            : { width: width * factor, height: height * factor, radius: radius * factor };
        if (Math.min(patch.width, patch.height) >= (scaled && proportions.system === "grid" ? unit / 2 - EXACT : MIN_RADIUS)) setShape(rect.id, patch, "Resize rectangle");
        return;
      }
      const circle = findCircle(drawing, [ids].flat()[0]);
      const r = circle && (scaled ? stepFrom(circle.r, direction, proportions, unit) : Math.max(MIN_RADIUS, circle.r + direction));
      if (circle && r !== null && r <= LARGEST) setShape(circle.id, { r }, "Resize circle");
    },

    addShape: (added) => {
      const { drawing, op } = get();
      if (!drawing) return null;
      const shape: AddedShape = { ...added, id: freeId(drawing.custom), op };
      const place = () => {
        const { custom, groups, run } = get().drawing!;
        patchDrawing(joinWaiting(settleIntersect({ custom: [...custom, shape], groups }, shape.id, run.model), [shape.id]));
      };
      if (gesture && !gesture.closing) place();
      else change(`Add ${nameOf(shape)}`, false, place);
      set({ selection: shape.id, also: [], hover: null, tool: "select" });
      set({ status: `${shape.kind === "circle" ? "Circle" : "Rectangle"} added` });
      return shape.id;
    },
    addCircle: (at, r) => {
      const { drawing, options, addShape } = get();
      if (!drawing) return;
      const { unit } = drawing.run.report;
      const radius = unit > 0 ? snapRadius(r, options.proportions, unit) : round(r);
      addShape({ kind: "circle", cx: round(at.x), cy: round(at.y), r: radius });
    },
    setOp: (op) => {
      const { drawing, selection } = get();
      const ids = chosen(get());
      const group = drawing && chosenGroup(drawing, ids);
      if (group) {
        const { [group]: old = "add", ...others } = drawing.groups;
        if (old !== op) change("Change what an overlap does", false, () => patchDrawing({ groups: op === "add" ? others : { ...others, [group]: op } }));
        return;
      }
      set({ op });
      const shape = drawing && ids.length === 1 && findAdded(drawing, selection);
      if (!shape || shape.op === op) return;
      change("Change what a shape does", false, () => {
        const { custom, groups, run } = get().drawing!;
        const stack = { custom: custom.map((c) => (c.id === shape.id ? { ...c, op } : c)), groups };
        // Within a group it already has something to work on.
        patchDrawing(op === "intersect" && !shape.group ? settleIntersect(stack, shape.id, run.model) : joinWaiting(tidy(stack), [shape.id]));
      });
      const now = findAdded(get().drawing!, shape.id)?.op;
      if (now !== op) set({ notice: { tone: "info", text: `Without Intersect there is no overlap left. Its shapes are on their own again and ${now === "cut" ? "each is cut out" : "stay guides"}.` } });
    },
    release: (id) => {
      const { drawing } = get();
      if (!drawing || !findAdded(drawing, id)?.group) return;
      change("Take overlap apart", false, () => patchDrawing(ungroup(get().drawing!, id)));
      set({ selection: id, also: [], notice: { tone: "info", text: "Intersect now keeps only what lies inside it of everything drawn before it." } });
    },
    takeOut: (id) => {
      const { drawing } = get();
      const next = drawing && takeOut(drawing, id);
      if (!next || next === drawing) return;
      change("Take shape out of an overlap", false, () => patchDrawing({ custom: next.custom, groups: next.groups }));
      set({ selection: id, also: [] });
    },
    overlap: (ids) => {
      settle();
      const { drawing } = get();
      const list = [ids].flat();
      if (!drawing || !overlapKind(drawing.custom, list)) return;
      const { custom, groups } = overlap(drawing, list);
      change("Make overlap", false, () => patchDrawing({ custom, groups }));
      const [first, ...others] = blockOf(custom, list.find((id) => findAdded(drawing, id)?.op !== "guide")!).map((s) => s.id);
      set({ selection: first, also: others, gathering: false, status: "Overlap made" });
    },
    snapToScale: (id) => {
      const { drawing, options, setShape } = get();
      const { unit } = drawing?.run.report ?? { unit: 0 };
      const added = drawing && findAdded(drawing, id);
      if (added) {
        change("Snap to scale", false, () => moveAdded({ [id]: onScale(added, options.proportions, unit) }));
        return;
      }
      const circle = drawing && findCircle(drawing, id);
      if (!circle) return;
      const { cx, ...rest } = circleOnScale(circle, options.proportions, unit);
      // Mirror holds some on the centre line, wherever that is.
      setShape(id, cx === undefined || isOnAxis(drawing, id) ? rest : { cx, ...rest }, "Snap to scale");
    },
    duplicate: (ids, mirrored = false) => {
      settle();
      const { drawing } = get();
      if (!drawing) return;
      const { shapes, name } = addedAmong(drawing, ids);
      if (shapes.length === 0) return;
      // The line that is drawn on the canvas, and that shapes snap to.
      const { x: axis } = centreOf(drawing.run);
      const wanted = new Set(shapes.map((s) => s.id));
      const image = (s: AddedShape): AddedShape => (mirrored ? reflected(s, axis) : { ...s, cx: s.cx + COPY_OFFSET, cy: s.cy + COPY_OFFSET });
      if (mirrored) {
        // What has its reflection already would only be doubled.
        for (const block of blocksOf(drawing.custom)) if (isThere(drawing, block, wanted, image)) for (const { id } of block) wanted.delete(id);
        if (wanted.size === 0) {
          const one = name !== "shapes";
          const same = shapes.every((s) => isSymmetric(s, axis));
          set({ notice: { tone: "info", text: same ? `${one ? `This ${name} is` : "These shapes are"} already the same on both sides of the centre line.` : `The mirror image of ${one ? `this ${name}` : "these shapes"} is already there.` } });
          return;
        }
      }
      const from = mirrored ? forCopies(drawing, wanted, [image]) : drawing;
      const { copies, ...stack } = withCopies(from, wanted, image, mirrored);
      change(`${mirrored ? "Mirror" : "Duplicate"} ${name}`, false, () => patchDrawing({ custom: stack.custom, groups: stack.groups }));
      if (from !== drawing) set({ notice: CUTS_BEHIND });
      set({ selection: copies[0], also: copies.slice(1), hover: null, tool: "select", status: mirrored ? "Mirrored copy added" : "Copy added" });
    },
    centre: (ids) => {
      settle();
      const { drawing } = get();
      if (!drawing) return;
      const { shapes, name } = addedAmong(drawing, ids);
      if (shapes.length === 0) return;
      const shift = centreOf(drawing.run).x - inkMiddle(shapes).x;
      if (Math.abs(shift) < UNSEEN) return;
      change(`Centre ${name}`, false, () => moveAdded(Object.fromEntries(shapes.map((s) => [s.id, { cx: s.cx + shift }]))));
    },
    turn: (ids, angle) => {
      const { drawing, setShapes } = get();
      if (!drawing) return;
      const { shapes, name } = addedAmong(drawing, ids);
      const lean = leanOf(shapes);
      if (lean === null) return;
      const about = balanceOf(shapes);
      setShapes(Object.fromEntries(shapes.map((s) => [s.id, turnedPatch(turned(s, about, angle - lean))])), `Turn ${name}`);
    },
    repeatAround: (ids, count) => {
      settle();
      const { drawing } = get();
      if (!drawing) return;
      // An overlap goes around as a whole.
      const wanted = new Set(addedAmong(drawing, ids).shapes.flatMap((s) => blockOf(drawing.custom, s.id)).map((s) => s.id));
      const centre = centreOf(drawing.run);
      const turns = Array.from({ length: count - 1 }, (_, i) => (s: AddedShape) => turned(s, centre, (2 * Math.PI * (i + 1)) / count));
      const from = forCopies(drawing, wanted, turns);
      const blocks = blocksOf(from.custom).filter((block) => wanted.has(block[0].id));
      if (blocks.length === 0) return;
      const all = blocks.flat().map((s) => s.id);
      let stack = from;
      for (const next of turns) {
        // What looks the same from there would only be doubled.
        const fresh = blocks.filter((block) => !hasImage(stack, block, next)).flat();
        if (fresh.length === 0) continue;
        const { copies, ...more } = withCopies(stack, new Set(fresh.map((s) => s.id)), next, true);
        stack = more;
        all.push(...copies);
      }
      if (stack === from) {
        set({ notice: { tone: "info", text: "This is already the same all the way around the centre." } });
        return;
      }
      const { custom, groups } = stack;
      change("Repeat around the centre", false, () => patchDrawing({ custom, groups }));
      if (from !== drawing) set({ notice: CUTS_BEHIND });
      set({ selection: all[0], also: all.slice(1), hover: null, tool: "select", status: `${all.length - blocks.flat().length} shapes added` });
    },
    reorder: (id, direction, whole = false) => {
      const { drawing } = get();
      if (!drawing) return;
      const { custom } = moveInOrder(drawing, id, direction, whole);
      if (custom !== drawing.custom) change("Change order", false, () => patchDrawing({ custom }));
    },
    removeShape: (ids) => {
      settle();
      const { drawing, toggleHidden } = get();
      if (!drawing) return;
      const { shapes, name } = addedAmong(drawing, ids);
      if (shapes.length === 0) {
        const [id] = [ids].flat();
        if (id !== undefined && !drawing.hidden.has(id)) toggleHidden(id);
        set({ selection: null, also: [] });
        return;
      }
      const gone = new Set(shapes.map((s) => s.id));
      change(`Delete ${name}`, false, () => patchDrawing({ ...without(drawing, gone), hidden: new Set([...drawing.hidden].filter((id) => !gone.has(id))) }));
      set({ selection: null, also: [], hover: null, status: `${name[0].toUpperCase()}${name.slice(1)} deleted` });
    },
    toggleHidden: (ids) => {
      const { drawing } = get();
      if (!drawing) return;
      const list = [ids].flat();
      const hidden = new Set(drawing.hidden);
      const show = list.every((id) => hidden.has(id));
      for (const id of list) {
        if (show) hidden.delete(id);
        else hidden.add(id);
      }
      change(show ? "Show guide" : "Hide guide", false, () => patchDrawing({ hidden }));
    },
    setGuides: (patch, live = false) =>
      change("Change construction", live, () => patchDrawing({ guides: { ...get().drawing!.guides, ...patch } })),
    setStyle: (patch, live = false) =>
      change(STYLE_LABELS[Object.keys(patch)[0] as keyof typeof STYLE_LABELS], live, () =>
        // A colour that is picked is meant, even when a theme would have used the same one.
        patchDrawing({ style: { ...get().drawing!.style, ...("logoColor" in patch && { standIn: false, followsTheme: false }), ...patch } }),
      ),
    setTheme: (id) => {
      const theme = THEMES.find((t) => t.id === id);
      const { drawing } = get();
      if (!theme || !drawing) return;
      change("Change theme", false, () => patchDrawing({ style: applyTheme(drawing.style, theme, logoColors(drawing.run.model)) }));
    },

    undo: () => travel("past", "Undid"),
    redo: () => travel("future", "Redid"),

    select: (selection, also = []) => set({ selection, also }),
    pick: (id, more = false) => {
      const { drawing, gathering } = get();
      const held = chosen(get());
      if (id === null || !drawing) {
        if (!more) set({ selection: null, also: [], gathering: false });
        return;
      }
      const block = blockOf(drawing.custom, id).map((s) => s.id);
      if ((more || gathering) && block.length > 0) {
        const others = held.filter((h) => findAdded(drawing, h) && !block.includes(h));
        const [selection = null, ...also] = block.every((b) => held.includes(b)) ? others : [id, ...block.filter((b) => b !== id), ...others];
        set({ selection, also });
        return;
      }
      const whole = !block.some((b) => held.includes(b));
      set({ selection: id, also: whole ? block.filter((b) => b !== id) : [] });
    },
    setHover: (hover) => {
      if (get().hover !== hover) set({ hover });
    },
    setGathering: (gathering) => set({ gathering }),
    setTool: (tool) => set({ tool, hover: null, gathering: false, ...(tool !== "select" && { selection: null, also: [] }) }),
    setSnapping: (snapping) => set({ snapping }),
    setOriginal: (original) => set({ original }),
    setComparing: (comparing) => set({ comparing }),
    notify: (text, tone = "info") => set({ notice: { text, tone } }),
    dismissNotice: () => set({ notice: null }),
  };
});

/** A comfortable first size for an added circle. */
export const FIRST_CIRCLE = ARTWORK_SIZE / PHI ** 3;
/** The longer side of a rectangle placed with a single click. */
export const FIRST_RECT = ARTWORK_SIZE / PHI ** 2;
