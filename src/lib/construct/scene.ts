/** What a drawing looks like: the one description that the canvas, the lists and the exports share. */
import { addedPath, asCircle, isAdded, isOnLines, ownerOf, rectLabel } from "./added";
import { combineShapes, type AddedShape } from "./combine";
import { isWaiting } from "./groups";
import { buildGuides } from "./guides";
import { modelBounds } from "./path";
import { describeProportions, distinctCircles } from "./proportions";
import { EXACT } from "./scale";
import type { PipelineRun } from "./pipeline";
import type { Drawing } from "./store";
import { ARTBOARD, type CircleShape, type GuideItem, type LogoModel, type ProportionReport, type Pt } from "./types";

/** A rectangle is one shape, whatever its corners measure. */
interface Tally {
  total: number;
  /** Of a size that is on the scale. For a rectangle that means its two sides. */
  sized: number;
  /** Of these, the ones that are in a place of the grid as well. The same number for a scale without places. */
  placed: number;
}

export interface Scene {
  /** The finished logo: the traced outline with every added shape applied. */
  model: LogoModel;
  /**
   * The same with every line reduced to its middle, which is what guides are drawn for
   * and drags take hold of. Differs from `model` only where a line logo was cut.
   */
  skeleton: LogoModel;
  guides: GuideItem[];
  /** Shape id -> how its size reads in the current system. Added shapes included, and those that others cover. */
  labels: Record<string, string>;
  /** How much of the logo is on the scale. Shapes that are only guides do not count. */
  tally: { circles: Tally; rects: Tally };
  /** Added shapes that do something to the logo. */
  working: AddedShape[];
  /** A proportion system is on, so a circle without a label is off its scale. */
  scaled: boolean;
  /** Middle of the composition. It stays put while shapes are added around it. */
  centre: Pt;
}

/** How added shapes read, whether or not any of their edge is left in the logo. */
function addedLabels(run: PipelineRun, added: AddedShape[]): Record<string, string> {
  const { proportions } = run.options;
  if (added.length === 0 || proportions.system === "none") return {};
  const circles = added.map(asCircle).filter((c): c is CircleShape => c !== null);
  const stand = { shapes: Object.fromEntries(circles.map((c) => [c.id, c])), layers: [], mirrorX: null, pairs: [] };
  const { labels } = describeProportions(stand, proportions, run.report.unit || undefined, () => true);
  for (const shape of added) {
    const label = shape.kind === "rect" ? rectLabel(shape, proportions, run.report.unit) : null;
    if (label) labels[shape.id] = label;
  }
  return labels;
}

/** Shapes that the list has and that are part of the logo, including those that a later one covers. */
function tallyOf({ options, report }: PipelineRun, skeleton: LogoModel, own: ProportionReport, working: AddedShape[], labels: Record<string, string>): Scene["tally"] {
  const traced = distinctCircles(Object.values(skeleton.shapes).filter((s): s is CircleShape => s.kind === "circle" && !isAdded(s.id)));
  const sized = traced.filter((c) => own.labels[c.id] !== undefined);
  const count = (kind: AddedShape["kind"]): Tally => {
    // A square is 1 : 1, which is a step of the scale but no golden proportion. It is left out of that count.
    const shapes = working.filter((s) => s.kind === kind && !(options.proportions.system === "golden" && s.kind === "rect" && Math.abs(s.width - s.height) <= EXACT));
    const fitting = shapes.filter((s) => labels[s.id] !== undefined);
    return { total: shapes.length, sized: fitting.length, placed: fitting.filter((s) => isOnLines(s, options.proportions, report.unit)).length };
  };
  const added = count("circle");
  return {
    circles: { total: traced.length + added.total, sized: sized.length + added.sized, placed: sized.filter((c) => own.placed[c.id]).length + added.placed },
    rects: count("rect"),
  };
}

/** The middle of the logo as uploaded, or of the artboard. */
export function centreOf({ model }: PipelineRun): Pt {
  const { x, y, width, height } = modelBounds(model);
  if (width <= 0 && height <= 0) return { x: ARTBOARD / 2, y: ARTBOARD / 2 };
  return { x: model.mirrorX ?? x + width / 2, y: y + height / 2 };
}

/** Whether the guide of an added shape is on screen. */
export const isShown = ({ hidden, guides }: Drawing, shape: AddedShape): boolean =>
  !hidden.has(shape.id) && (shape.kind === "circle" ? guides.circles : guides.lines);

const scenes = new WeakMap<Drawing, Scene>();
/** What was on screen last. Labels keep their places from one drawing to the next. */
let shown: { upload: Drawing["upload"]; guides: GuideItem[] } | null = null;

export function sceneOf(drawing: Drawing): Scene {
  const scene = scenes.get(drawing) ?? build(drawing);
  scenes.set(drawing, scene);
  shown = { upload: drawing.upload, guides: scene.guides };
  return scene;
}

function build(drawing: Drawing): Scene {
  const { run, custom, groups, hidden, guides: settings } = drawing;
  const model = combineShapes(run.model, custom, { strokes: "outline", groups });
  const lines = run.model.layers.some((layer) => layer.mode === "stroke");
  const skeleton = lines ? combineShapes(run.model, custom, { strokes: "centre", groups }) : model;
  const report = skeleton === run.model ? run.report : describeProportions(skeleton, run.options.proportions, run.report.unit || undefined, isAdded);
  // A circle keeps its name when something else covers it.
  const labels = { ...run.report.labels, ...report.labels, ...addedLabels(run, custom) };
  const working = custom.filter((c) => c.op !== "guide" && (c.group === undefined || groups[c.group] !== "guide"));
  const centre = centreOf(run);
  // Hiding a rectangle hides its sides and corners with it.
  const parts = Object.keys(skeleton.shapes).filter((id) => ownerOf(id) !== id && hidden.has(ownerOf(id)));
  return {
    model,
    skeleton,
    labels,
    tally: tallyOf(run, skeleton, report, working.filter((s) => !isWaiting(custom, s)), labels),
    working,
    scaled: run.options.proportions.system !== "none" && run.report.unit > 0,
    centre,
    guides: buildGuides({
      model: skeleton,
      settings,
      custom: settings.circles ? custom.map(asCircle).filter((c) => c !== null) : [],
      outlines: settings.lines ? custom.flatMap((c) => (c.kind === "rect" ? [{ id: c.id, d: addedPath(c) }] : [])) : [],
      hidden: parts.length > 0 ? new Set([...hidden, ...parts]) : hidden,
      proportions: run.options.proportions,
      report: { ...report, labels },
      centre,
      previous: shown?.upload === drawing.upload ? shown.guides : undefined,
    }),
  };
}
