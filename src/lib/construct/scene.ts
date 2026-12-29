/** What a drawing looks like: the one description that the canvas, the lists and the exports share. */
import { addedPath, asCircle, ownerOf, rectLabel } from "./added";
import { combineShapes, type AddedShape } from "./combine";
import { buildGuides } from "./guides";
import { modelBounds } from "./path";
import { describeProportions } from "./proportions";
import type { PipelineRun } from "./pipeline";
import type { Drawing } from "./store";
import { ARTBOARD, type CircleShape, type GuideItem, type LogoModel, type ProportionReport, type Pt } from "./types";

export interface Scene {
  /** The finished logo: the traced outline with every added shape applied. */
  model: LogoModel;
  guides: GuideItem[];
  /** Shape id -> how its size reads in the current system. Added shapes included. */
  labels: Record<string, string>;
  /** The proportions of the finished logo. Shapes that are only guides do not count. */
  report: ProportionReport;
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
  const { labels } = describeProportions(stand, proportions, run.report.unit || undefined);
  for (const shape of added) {
    const label = shape.kind === "rect" ? rectLabel(shape, proportions, run.report.unit) : null;
    if (label) labels[shape.id] = label;
  }
  return labels;
}

function centreOf({ model }: PipelineRun): Pt {
  const { x, y, width, height } = modelBounds(model);
  if (width <= 0 && height <= 0) return { x: ARTBOARD / 2, y: ARTBOARD / 2 };
  return { x: model.mirrorX ?? x + width / 2, y: y + height / 2 };
}

const scenes = new WeakMap<Drawing, Scene>();

export function sceneOf(drawing: Drawing): Scene {
  const known = scenes.get(drawing);
  if (known) return known;
  const { run, custom, hidden, guides: settings } = drawing;
  const model = combineShapes(run.model, custom);
  const report = model === run.model ? run.report : describeProportions(model, run.options.proportions, run.report.unit || undefined);
  const labels = { ...report.labels, ...addedLabels(run, custom) };
  const centre = centreOf(run);
  // Hiding a rectangle hides its sides and corners with it.
  const parts = Object.keys(model.shapes).filter((id) => ownerOf(id) !== id && hidden.has(ownerOf(id)));
  const scene: Scene = {
    model,
    labels,
    report,
    scaled: run.options.proportions.system !== "none" && run.report.unit > 0,
    centre,
    guides: buildGuides({
      model,
      settings,
      custom: custom.map(asCircle).filter((c) => c !== null),
      outlines: custom.flatMap((c) => (c.kind === "rect" ? [{ id: c.id, d: addedPath(c) }] : [])),
      hidden: parts.length > 0 ? new Set([...hidden, ...parts]) : hidden,
      proportions: run.options.proportions,
      report: { ...report, labels },
      centre,
    }),
  };
  scenes.set(drawing, scene);
  return scene;
}
