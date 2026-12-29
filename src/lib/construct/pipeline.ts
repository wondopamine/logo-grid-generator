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

/** Throws TraceError when the upload holds nothing usable. */
export function runPipeline(image: RasterImage | null, options: PipelineOptions, previous?: PipelineRun | null): PipelineRun {
  if (!image) return runEmpty(options);
  const before = previous?.image === image ? previous : null;
  const trace = before && sameTraceOptions(before.options.trace, options.trace) ? before.trace : traceImage(image, options.trace);
  const detail = options.detail ?? defaultDetail(trace);
  const fit = before && before.trace === trace && before.detail === detail ? before.fit : fitTrace(trace, { detail });
  const base = before && before.fit === fit ? before.base : fit;
  if (before && before.base === base && sameProportions(before.options.proportions, options.proportions)) {
    return { ...before, options };
  }
  return { image, options, trace, detail, fit, base, ...applyProportions(base, options.proportions) };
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
  return { ...relabel(run, model), base: { model, evidence: outlineEvidence(model) } };
}

export const isEdited = (run: PipelineRun): boolean => run.base !== run.fit;

/** Back to what the machine made of the upload, in the current proportion system. */
export function dropEdits(run: PipelineRun): PipelineRun {
  return { ...run, base: run.fit, ...applyProportions(run.fit, run.options.proportions) };
}
