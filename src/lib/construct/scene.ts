/** What a drawing looks like: the one description that the canvas, the lists and the exports share. */
import { buildGuides } from "./guides";
import { describeProportions } from "./proportions";
import type { PipelineRun } from "./pipeline";
import type { Drawing } from "./store";
import type { GuideCircle, GuideItem, LogoModel, Shape } from "./types";

export interface Scene {
  model: LogoModel;
  guides: GuideItem[];
  /** Circle id -> its radius in the current system. Added circles included. */
  labels: Record<string, string>;
  /** A proportion system is on, so a circle without a label is off its scale. */
  scaled: boolean;
}

function addedLabels(run: PipelineRun, circles: GuideCircle[]): Record<string, string> {
  if (circles.length === 0 || run.options.proportions.system === "none") return {};
  const shapes: Record<string, Shape> = Object.fromEntries(circles.map((c) => [c.id, { ...c, kind: "circle" }]));
  const stand = { shapes, layers: [], mirrorX: null, pairs: [] };
  return describeProportions(stand, run.options.proportions, run.report.unit || undefined).labels;
}

const scenes = new WeakMap<Drawing, Scene>();

export function sceneOf(drawing: Drawing): Scene {
  const known = scenes.get(drawing);
  if (known) return known;
  const { run, custom, hidden, guides: settings } = drawing;
  const { model } = run;
  const labels = { ...run.report.labels, ...addedLabels(run, custom) };
  const scene: Scene = {
    model,
    labels,
    scaled: run.options.proportions.system !== "none" && run.report.unit > 0,
    guides: buildGuides({
      model,
      settings,
      custom,
      hidden,
      proportions: run.options.proportions,
      report: { ...run.report, labels },
    }),
  };
  scenes.set(drawing, scene);
  return scene;
}
