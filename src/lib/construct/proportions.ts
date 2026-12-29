/** Puts a fitted logo on a scale, golden or modular, and reads how a logo sits on one. */
import { clamp } from "./geometry";
import { goldenUnit, planGolden } from "./golden";
import { planGrid } from "./grid";
import { byRatio, circlesOf, evenly, joinParts, partway, splitParts, type Part } from "./parts";
import { EXACT, isPlaced, moduleSize, radiusLabel, snapRadius } from "./scale";
import { probeOutline } from "./strain";
import type { CircleShape, FitResult, LogoModel, ProportionOptions, ProportionReport, ProportionResult } from "./types";

export { snapRadius } from "./scale";

export const DEFAULT_PROPORTIONS: ProportionOptions = { system: "none", strength: 1, halfSteps: false, divisions: 24 };

/** The logo fully on its scale. */
interface Plan {
  unit: number;
  parts: Part[];
  /** One finished model per part. */
  models: LogoModel[];
  /** Circles whose radius the scale decides. The others could not follow. */
  snapped: ReadonlySet<string>;
}

/** Plans depend on everything but the strength, so its slider does not have to work them out again. */
const plans = new WeakMap<LogoModel, Map<string, Plan>>();

function planFor(model: LogoModel, options: ProportionOptions): Plan {
  const key = options.system === "golden" ? `golden ${options.halfSteps}` : `grid ${options.divisions}`;
  const known = plans.get(model) ?? new Map<string, Plan>();
  plans.set(model, known);
  let plan = known.get(key);
  if (!plan) {
    const probes = probeOutline(model);
    const parts = splitParts(model, probes);
    plan = { parts, ...(options.system === "golden" ? planGolden(model, parts, probes, options) : planGrid(model, parts, options)) };
    known.set(key, plan);
  }
  return plan;
}

function strokeOnScale(width: number, options: ProportionOptions, unit: number): number {
  if (options.system === "golden") return snapRadius(width, options, unit);
  return Math.max(1, Math.round((2 * width) / unit)) * (unit / 2);
}

/** Snap a fitted logo to the golden ratio or to a module grid. */
export function applyProportions(fit: FitResult, options: ProportionOptions): ProportionResult {
  const drawn = fit.model;
  if (options.system === "none") return { model: drawn, report: describeProportions(drawn, options) };
  const { unit, parts, models, snapped } = planFor(drawn, options);
  const t = clamp(options.strength, 0, 1);
  if (t === 0) return { model: drawn, report: describeProportions(drawn, options, unit) };
  const mixSize = options.system === "golden" ? byRatio : evenly;
  const moved = joinParts(drawn, parts, models.map((to, i) => partway(parts[i], to, snapped, t, mixSize)));
  const layers = moved.layers.map((layer) =>
    layer.mode === "stroke" && layer.strokeWidth > 0
      ? { ...layer, strokeWidth: mixSize(layer.strokeWidth, strokeOnScale(layer.strokeWidth, options, unit), t) }
      : layer,
  );
  const model = { ...moved, layers };
  return { model, report: describeProportions(model, options, unit) };
}

/** Two shapes can lie on one circle, like the corners at the end of a pill. It is one circle to look at, and counts once. */
export function distinctCircles(circles: readonly CircleShape[]): CircleShape[] {
  const seen: CircleShape[] = [];
  for (const c of circles) {
    if (!seen.some((s) => Math.abs(s.r - c.r) < EXACT && Math.hypot(s.cx - c.cx, s.cy - c.cy) < EXACT)) seen.push(c);
  }
  return seen;
}

/**
 * Read a model's radii in the given system without changing it. `unit` fixes the
 * scale; omit to find the best one. `drawn` tells shapes placed by hand from traced
 * ones, whose sizes keep a small remainder. `counts` can leave circles out of the
 * numbers, such as the corners of a rectangle, which is one shape.
 */
export function describeProportions(
  model: LogoModel,
  options: ProportionOptions,
  unit?: number,
  drawn?: (id: string) => boolean,
  counts: (id: string) => boolean = () => true,
): ProportionReport {
  const { system } = options;
  const scale = system === "none" ? 0 : (unit ?? (system === "grid" ? moduleSize(options) : goldenUnit(model, options)));
  const circles = circlesOf(model);
  const labels: Record<string, string> = {};
  const placed: Record<string, boolean> = {};
  for (const circle of circles) {
    const label = radiusLabel(circle.r, options, scale, drawn?.(circle.id));
    if (label !== null) labels[circle.id] = label;
    placed[circle.id] = isPlaced(circle, options, scale, drawn?.(circle.id));
  }
  const distinct = distinctCircles(circles.filter((c) => counts(c.id)));
  const onScale = system === "none" ? [] : distinct.filter((c) => labels[c.id] !== undefined);
  return { unit: scale, labels, placed, onScale: onScale.length, centred: onScale.filter((c) => placed[c.id]).length, total: distinct.length };
}
