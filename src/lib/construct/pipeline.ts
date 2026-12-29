/** Runs the stages in order and redoes only the ones whose inputs changed. */
import { defaultDetail, fitTrace } from "./fit";
import { sampleSegment } from "./path";
import { applyProportions, describeProportions } from "./proportions";
import { traceImage } from "./trace";
import { ARTBOARD, ARTWORK_SIZE } from "./types";
import type {
  Evidence,
  FitResult,
  LogoModel,
  ProportionOptions,
  ProportionReport,
  RasterImage,
  TraceOptions,
  TraceResult,
} from "./types";

export interface PipelineOptions {
  trace: TraceOptions;
  /** null follows the engine's own suggestion for this upload. */
  detail: number | null;
  proportions: ProportionOptions;
  /** How thick the lines of a line logo are, in artboard units. null or missing leaves them as traced. */
  penWidth?: number | null;
}

export interface PipelineRun {
  /** null for a drawing started from nothing. */
  image: RasterImage | null;
  options: PipelineOptions;
  trace: TraceResult;
  /** The value `options.detail` resolved to. */
  detail: number;
  /** What the machine made of the upload. Never edited by hand. */
  fit: FitResult;
  /** What the proportion stage starts from: `fit`, or the outline as last edited by hand. */
  base: FitResult;
  /** The scale that an edit by hand was made on. The sizes it had there are part of `base` since. */
  editedOn?: "golden" | "grid";
  model: LogoModel;
  report: ProportionReport;
}

const EVIDENCE_STEP = 4;

function sameRegions(a: Record<string, boolean>, b: Record<string, boolean>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}

export function sameTraceOptions(a: TraceOptions, b: TraceOptions): boolean {
  return a.kind === b.kind && a.gapClose === b.gapClose && a.mirror === b.mirror && sameRegions(a.regionFill, b.regionFill);
}

function sameProportions(a: ProportionOptions, b: ProportionOptions): boolean {
  return a.system === b.system && a.strength === b.strength && a.halfSteps === b.halfSteps && a.divisions === b.divisions;
}

const EMPTY_FIT: FitResult = { model: { shapes: {}, layers: [], mirrorX: null, pairs: [] }, evidence: {} };
const MARGIN = (ARTBOARD - ARTWORK_SIZE) / 2;
const EMPTY_BOX = { x: MARGIN, y: MARGIN, width: ARTWORK_SIZE, height: ARTWORK_SIZE };
const EMPTY_TRACE: TraceResult = {
  kind: "solid",
  detectedKind: "solid",
  rough: false,
  layers: [],
  regions: [],
  bounds: EMPTY_BOX,
  imageBox: EMPTY_BOX,
  mirror: { x: ARTBOARD / 2, score: 0, applied: false },
};

/** A drawing without an upload: no outline of its own, only the scale that added shapes are measured on. */
function runEmpty(options: PipelineOptions): PipelineRun {
  const { model } = EMPTY_FIT;
  const report = describeProportions(model, options.proportions);
  return { image: null, options, trace: EMPTY_TRACE, detail: 0, fit: EMPTY_FIT, base: EMPTY_FIT, model, report };
}

const REMEMBERED = 8;
/** What was lately made of each image and each trace, newest first, so that going back to a setting is instant. */
const traces = new WeakMap<RasterImage, { options: TraceOptions; trace: TraceResult }[]>();
const fits = new WeakMap<TraceResult, { detail: number; fit: FitResult }[]>();

/** The entry of `key` that matches, moved to the front, or else a new one. */
function recall<K extends object, T>(memory: WeakMap<K, T[]>, key: K, matches: (entry: T) => boolean, make: () => T): T {
  const entries = memory.get(key) ?? [];
  const entry = entries.find(matches) ?? make();
  memory.set(key, [entry, ...entries.filter((e) => e !== entry)].slice(0, REMEMBERED));
  return entry;
}

const traceOf = (image: RasterImage, options: TraceOptions) =>
  recall(
    traces,
    image,
    (entry) => sameTraceOptions(entry.options, options),
    () => ({ options, trace: traceImage(image, options) }),
  ).trace;

const fitOf = (trace: TraceResult, detail: number) =>
  recall(
    fits,
    trace,
    (entry) => entry.detail === detail,
    () => ({ detail, fit: fitTrace(trace, { detail }) }),
  ).fit;

/** A width, or the layers to take it from by name. */
type Pen = number | { id: string; strokeWidth: number }[];

const penOf = (options: PipelineOptions) => options.penWidth ?? null;

function withPen(model: LogoModel, pen: Pen): LogoModel {
  const widthOf = (id: string) => (typeof pen === "number" ? pen : pen.find((l) => l.id === id)?.strokeWidth);
  return { ...model, layers: model.layers.map((l) => (l.mode === "stroke" ? { ...l, strokeWidth: widthOf(l.id) ?? l.strokeWidth } : l)) };
}

const redraw = (fit: FitResult, pen: Pen): FitResult => ({ ...fit, model: withPen(fit.model, pen) });

/** The proportion stage. It leaves a width that was asked for as it is. */
function proportioned(base: FitResult, options: PipelineOptions) {
  const pen = penOf(options);
  const { model, report } = applyProportions(base, options.proportions);
  return { model: pen === null ? model : withPen(model, pen), report };
}

/** Another pen and nothing else, so that a shape edited by hand stays where it is. */
function changePen(run: PipelineRun, pen: number | null): PipelineRun {
  const fit = redraw(run.fit, pen ?? run.trace.layers);
  const drawn = pen ?? applyProportions(fit, run.options.proportions).model.layers;
  const base = isEdited(run) ? redraw(run.base, drawn) : fit;
  return { ...run, options: { ...run.options, penWidth: pen }, fit, base, model: withPen(run.model, drawn) };
}

/** Throws TraceError when the upload holds nothing usable. */
export function runPipeline(image: RasterImage | null, options: PipelineOptions, previous?: PipelineRun | null): PipelineRun {
  if (!image) return runEmpty(options);
  const pen = penOf(options);
  const same = previous?.image === image && sameTraceOptions(previous.options.trace, options.trace) ? previous : null;
  const trace = same?.trace ?? traceOf(image, options.trace);
  const detail = options.detail ?? defaultDetail(trace);
  if (same?.detail === detail) {
    const before = penOf(same.options) === pen ? same : changePen(same, pen);
    if (sameProportions(before.options.proportions, options.proportions)) return { ...before, options };
    return { ...before, options, ...proportioned(before.base, options) };
  }
  const fitted = fitOf(trace, detail);
  const fit = pen === null ? fitted : redraw(fitted, pen);
  return { image, options, trace, detail, fit, base: fit, ...proportioned(fit, options) };
}

/** The outline of a model, as if it had just been traced. */
export function outlineEvidence(model: LogoModel): Evidence {
  const evidence: Evidence = {};
  for (const layer of model.layers) {
    for (const loop of layer.loops) {
      evidence[loop.id] = loop.segments.map((_, i) => sampleSegment(model, loop, i, EVIDENCE_STEP));
    }
  }
  return evidence;
}

/** Labels for a model that changed without going through the proportion stage. The scale itself stays put. */
export function relabel(run: PipelineRun, model: LogoModel): PipelineRun {
  const report = describeProportions(model, run.options.proportions, run.report.unit || undefined);
  return { ...run, model, report };
}

/** Make a hand-edited model the starting point for every later proportion change. */
export function adoptEdit(run: PipelineRun, model: LogoModel): PipelineRun {
  const { system, strength } = run.options.proportions;
  const editedOn = system !== "none" && strength > 0 ? system : run.editedOn;
  return { ...relabel(run, model), base: { model, evidence: outlineEvidence(model) }, editedOn };
}

export const isEdited = (run: PipelineRun): boolean => run.base !== run.fit;

/** Back to what the machine made of the upload, in the current proportion system. */
export function dropEdits(run: PipelineRun): PipelineRun {
  return { ...run, base: run.fit, editedOn: undefined, ...proportioned(run.fit, run.options) };
}
