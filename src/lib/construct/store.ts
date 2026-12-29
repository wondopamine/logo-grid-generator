/** Everything the editor knows, and the history of the drawing. */
import { create } from "zustand";
import { ARTWORK_SIZE, PHI, TraceError } from "./types";
import { addedId, asCircle, isSymmetric, onScale, patchAdded, reflected, type AddedPatch } from "./added";
import { NEW_LAYER_COLOR, type AddedOp, type AddedShape } from "./combine";
import { DEFAULT_GUIDES } from "./guides";
import { adoptEdit, dropEdits, isEdited, relabel, runPipeline, type PipelineOptions, type PipelineRun } from "./pipeline";
import { DEFAULT_PROPORTIONS, snapRadius } from "./proportions";
import { reshape } from "./reshape";
import { nearestStep } from "./scale";
import { centreOf } from "./scene";
import { applyTheme, defaultStyle, THEMES } from "./themes";
import { DEFAULT_TRACE_OPTIONS } from "./trace";
import type {
  CircleShape,
  GuideSettings,
  LogoModel,
  PresentationStyle,
  ProportionOptions,
  RasterImage,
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
export interface Drawing {
  upload: Upload;
  run: PipelineRun;
  /** Shapes the user added, in the order they are applied to the logo. */
  custom: AddedShape[];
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
export type NewShape = AddedShape extends infer S ? (S extends AddedShape ? Omit<S, "id" | "op"> : never) : never;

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
  setProportions: (patch: Partial<ProportionOptions>, live?: boolean) => void;
  toggleRegion: (id: string) => void;
  resetEdits: () => void;

  /** Bracket a drag. Everything between the two is one step in the history. */
  beginDrag: (label: string) => void;
  endGesture: () => void;
  cancelGesture: () => void;
  /** Returns false when the outline could not follow. */
  dragShape: (id: string, patch: ShapePatch | AddedPatch) => boolean;
  setShape: (id: string, patch: ShapePatch | AddedPatch, label: string) => void;
  stepRadius: (id: string, direction: 1 | -1) => void;

  /** Adds a shape that does what `op` says and selects it. Part of the open gesture, if there is one. */
  addShape: (shape: NewShape) => string | null;
  /** Adds a circle with its radius on the scale. */
  addCircle: (at: { x: number; y: number }, r: number) => void;
  /** What a shape does to the logo: the selected one if the user added it, and every one drawn from now on. */
  setOp: (op: AddedOp) => void;
  snapToScale: (id: string) => void;
  /** With `mirrored`, the copy lands on the other side of the centre line. */
  duplicate: (id: string, mirrored?: boolean) => void;
  /** Later shapes act on what the earlier ones left. */
  reorder: (id: string, direction: 1 | -1) => void;
  /** Deletes an added circle, or hides one the logo is built from. */
  removeShape: (id: string) => void;
  toggleHidden: (id: string) => void;
  setGuides: (patch: Partial<GuideSettings>, live?: boolean) => void;
  setStyle: (patch: Partial<PresentationStyle>, live?: boolean) => void;
  setTheme: (id: string) => void;

  undo: () => void;
  redo: () => void;

  select: (id: string | null) => void;
  setHover: (id: string | null) => void;
  setTool: (tool: Tool) => void;
  setSnapping: (snapping: boolean) => void;
  setOriginal: (opacity: number) => void;
  setComparing: (comparing: boolean) => void;
  notify: (text: string, tone?: Notice["tone"]) => void;
  dismissNotice: () => void;
}

const HISTORY_LIMIT = 200;
/** Repeated key presses and slider nudges this close together count as one step. */
const MERGE_MS = 800;
const MIN_RADIUS = 2;
const ORIGINAL_UNDER_SKETCH = 0.3;
/** Far enough for a copy to be seen beside its original. */
const COPY_OFFSET = 20;

const STYLE_LABELS: Record<Exclude<keyof PresentationStyle, "standIn">, string> = {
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

const exists = (drawing: Drawing, id: string | null) =>
  id !== null && (id in drawing.run.model.shapes || drawing.custom.some((c) => c.id === id));

/** Something that reads the upload again starts from a fresh outline. */
const EDITS_LOST = "This reads your upload again, so the changes you made to its outline are gone. Undo brings them back.";

const round = (v: number) => Math.round(v * 10) / 10;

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
    hidden: new Set(),
    guides: { ...DEFAULT_GUIDES, modules: true },
    style: defaultStyle([NEW_LAYER_COLOR], "solid"),
  };
}

export const useStudio = create<StudioState>()((set, get) => {
  let gesture: Gesture | null = null;
  let cancelRun: (() => void) | null = null;
  let lastCost = 0;
  let lastStep = { label: "", at: 0 };
  let opening = 0;

  const patchDrawing = (patch: Partial<Drawing>) => {
    const { drawing } = get();
    if (drawing) set({ drawing: { ...drawing, ...patch } });
  };

  const remember = (label: string, before: Drawing, repeats = false) => {
    set((s) => ({ past: [...s.past, { label, drawing: before }].slice(-HISTORY_LIMIT), future: [] }));
    lastStep = { label: repeats ? label : "", at: Date.now() };
  };

  const closeGesture = () => {
    const open = gesture;
    gesture = null;
    const { drawing } = get();
    if (!open || !drawing || drawing === open.before) return;
    if (open.reshaped) patchDrawing({ run: adoptEdit(drawing.run, drawing.run.model) });
    remember(open.label, open.before, open.repeats);
  };

  /** Bring the drawing up to date with the options. On failure the options go back to what is on screen. */
  const recompute = () => {
    cancelRun?.();
    cancelRun = null;
    const { drawing, options, selection } = get();
    if (!drawing) return;
    const started = performance.now();
    try {
      const run = runPipeline(drawing.upload.image, options, drawing.run);
      const next = { ...drawing, run };
      const lost = isEdited((gesture?.before ?? drawing).run) && !isEdited(run);
      set({ drawing: next, busy: null, notice: lost ? { text: EDITS_LOST, tone: "info" } : null, selection: exists(next, selection) ? selection : null });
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

  const begin = (label: string, merge = false) => {
    if (gesture && !gesture.closing && gesture.label === label) return;
    settle();
    const { drawing, past } = get();
    if (!drawing) return;
    let before = drawing;
    const last = past[past.length - 1];
    if (merge && last?.label === label && lastStep.label === label && Date.now() - lastStep.at < MERGE_MS) {
      before = last.drawing;
      set({ past: past.slice(0, -1) });
    }
    gesture = { label, before, origin: drawing.run.model, reshaped: false, repeats: merge, closing: false };
  };

  const end = () => {
    if (!gesture) return;
    if (cancelRun) gesture.closing = true;
    else closeGesture();
  };

  const change = (label: string, live: boolean, apply: () => void) => {
    if (!get().drawing) return;
    // Only sliders and repeated keys run together. Two switches flipped in a row are two steps.
    begin(label, live);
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
    const { drawing, selection } = get();
    const stack = get()[from];
    const entry = stack[stack.length - 1];
    if (!drawing || !entry) return;
    lastStep = { label: "", at: 0 };
    const other = from === "past" ? "future" : "past";
    set((s) => ({
      ...({ [from]: stack.slice(0, -1), [other]: [...s[other], { label: entry.label, drawing }] } as Pick<StudioState, "past" | "future">),
      drawing: entry.drawing,
      options: entry.drawing.run.options,
      selection: exists(entry.drawing, selection) ? selection : null,
      hover: null,
      notice: null,
      status: `${verb}: ${entry.label}`,
    }));
  };

  /** One hand edit, applied to the model on screen. */
  const move = (id: string, patch: ShapePatch | AddedPatch): boolean => {
    const { drawing } = get();
    if (!drawing || !gesture) return false;
    if (findAdded(drawing, id)) {
      patchDrawing({ custom: drawing.custom.map((c) => (c.id === id ? patchAdded(c, patch) : c)) });
      return true;
    }
    const result = reshape(gesture.origin, drawing.run.model, id, patch as ShapePatch);
    if (result.model !== drawing.run.model) {
      gesture.reshaped = true;
      patchDrawing({ run: relabel(drawing.run, result.model) });
    }
    return result.ok;
  };

  const freeId = (drawing: Drawing): string => {
    let n = 1;
    while (findAdded(drawing, addedId(n))) n++;
    return addedId(n);
  };

  /** Put `shape` after `after`, or last, and select it. */
  const insert = (label: string, shape: AddedShape, after?: string) => {
    const place = () => {
      const { custom } = get().drawing!;
      const at = after ? custom.findIndex((c) => c.id === after) + 1 : custom.length;
      patchDrawing({ custom: [...custom.slice(0, at), shape, ...custom.slice(at)] });
    };
    if (gesture && !gesture.closing) place();
    else change(label, false, place);
    set({ selection: shape.id, hover: null, tool: "select" });
  };

  const nameOf = (shape: AddedShape) => (shape.kind === "circle" ? "circle" : "rectangle");

  return {
    drawing: null,
    options: START_OPTIONS,
    busy: null,
    notice: null,
    status: "",
    past: [],
    future: [],
    selection: null,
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
      const { selection } = get();
      set({ drawing: before, options: before.run.options, busy: null, selection: exists(before, selection) ? selection : null });
    },
    dragShape: move,
    setShape: (id, patch, label) => {
      change(label, true, () => {
        if (!move(id, patch)) {
          set({ notice: { tone: "info", text: "The outline can't stretch that far, so the circle stopped where it still holds together." } });
        } else if (get().notice?.tone === "info") {
          set({ notice: null });
        }
      });
      end();
    },
    stepRadius: (id, direction) => {
      const { drawing, options, setShape } = get();
      const circle = drawing && findCircle(drawing, id);
      if (!circle) return;
      const { unit } = drawing.run.report;
      let r = Math.max(MIN_RADIUS, circle.r + direction);
      if (options.proportions.system !== "none" && unit > 0) {
        // Walk outwards until the scale hands back a different step.
        for (let probe = circle.r * (direction > 0 ? 1.02 : 0.98); probe > MIN_RADIUS && probe < ARTWORK_SIZE * 4; probe *= direction > 0 ? 1.02 : 0.98) {
          const step = snapRadius(probe, options.proportions, unit);
          if ((step - circle.r) * direction > 0.01) {
            r = step;
            break;
          }
        }
      }
      setShape(id, { r }, "Resize circle");
    },

    addShape: (added) => {
      const { drawing, op } = get();
      if (!drawing) return null;
      const shape: AddedShape = { ...added, id: freeId(drawing), op };
      insert(`Add ${nameOf(shape)}`, shape);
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
      set({ op });
      const shape = drawing && findAdded(drawing, selection);
      if (!shape || shape.op === op) return;
      change("Change what a shape does", false, () =>
        patchDrawing({ custom: get().drawing!.custom.map((c) => (c.id === shape.id ? { ...c, op } : c)) }),
      );
    },
    snapToScale: (id) => {
      const { drawing, options, setShape } = get();
      const { unit } = drawing?.run.report ?? { unit: 0 };
      const added = drawing && findAdded(drawing, id);
      if (added) {
        change("Snap to scale", false, () =>
          patchDrawing({ custom: get().drawing!.custom.map((c) => (c.id === id ? onScale(c, options.proportions, unit) : c)) }),
        );
        return;
      }
      const circle = drawing && findCircle(drawing, id);
      if (circle) setShape(id, { r: nearestStep(circle.r, options.proportions, unit) }, "Snap to scale");
    },
    duplicate: (id, mirrored = false) => {
      const { drawing } = get();
      const shape = drawing && findAdded(drawing, id);
      if (!shape) return;
      // The line that is drawn on the canvas, and that shapes snap to.
      const { x: axis } = centreOf(drawing.run);
      if (mirrored && isSymmetric(shape, axis)) {
        set({ notice: { tone: "info", text: "This shape is already the same on both sides of the centre line." } });
        return;
      }
      settle();
      const copy = mirrored
        ? reflected(shape, axis)
        : { ...shape, cx: shape.cx + COPY_OFFSET, cy: shape.cy + COPY_OFFSET };
      insert(mirrored ? `Mirror ${nameOf(shape)}` : `Duplicate ${nameOf(shape)}`, { ...copy, id: freeId(drawing) }, id);
      set({ status: mirrored ? "Mirrored copy added" : "Copy added" });
    },
    reorder: (id, direction) => {
      const { drawing } = get();
      if (!drawing) return;
      const from = drawing.custom.findIndex((c) => c.id === id);
      const to = from + direction;
      if (from < 0 || to < 0 || to >= drawing.custom.length) return;
      const custom = [...drawing.custom];
      [custom[from], custom[to]] = [custom[to], custom[from]];
      change("Change order", false, () => patchDrawing({ custom }));
    },
    removeShape: (id) => {
      const { drawing, toggleHidden } = get();
      if (!drawing) return;
      const added = findAdded(drawing, id);
      if (!added) {
        if (!drawing.hidden.has(id)) toggleHidden(id);
        set({ selection: null });
        return;
      }
      settle();
      change(`Delete ${nameOf(added)}`, false, () => patchDrawing({ custom: get().drawing!.custom.filter((c) => c.id !== id) }));
      set({ selection: null, hover: null, status: `${added.kind === "circle" ? "Circle" : "Rectangle"} deleted` });
    },
    toggleHidden: (id) => {
      const { drawing } = get();
      if (!drawing) return;
      const hidden = new Set(drawing.hidden);
      if (!hidden.delete(id)) hidden.add(id);
      change(hidden.has(id) ? "Hide guide" : "Show guide", false, () => patchDrawing({ hidden }));
    },
    setGuides: (patch, live = false) =>
      change("Change construction", live, () => patchDrawing({ guides: { ...get().drawing!.guides, ...patch } })),
    setStyle: (patch, live = false) =>
      change(STYLE_LABELS[Object.keys(patch)[0] as keyof typeof STYLE_LABELS], live, () =>
        // A colour that is picked is meant, even when a theme would have used the same one.
        patchDrawing({ style: { ...get().drawing!.style, ...("logoColor" in patch && { standIn: false }), ...patch } }),
      ),
    setTheme: (id) => {
      const theme = THEMES.find((t) => t.id === id);
      const { drawing } = get();
      if (!theme || !drawing) return;
      change("Change theme", false, () => patchDrawing({ style: applyTheme(drawing.style, theme, logoColors(drawing.run.model)) }));
    },

    undo: () => travel("past", "Undid"),
    redo: () => travel("future", "Redid"),

    select: (selection) => set({ selection }),
    setHover: (hover) => {
      if (get().hover !== hover) set({ hover });
    },
    setTool: (tool) => set({ tool, hover: null, ...(tool !== "select" && { selection: null }) }),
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
