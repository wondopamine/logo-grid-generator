/**
 * How each part of the construction drawing looks. The canvas and the SVG
 * exporter both read this file, so what is on screen is what gets exported.
 */
import type { GuideRole, ModelLayer, PresentationStyle } from "./types";

export interface GuideAttributes {
  stroke: string;
  strokeWidth: number;
  strokeOpacity: number;
  strokeDasharray?: string;
  fill: string;
  fillOpacity: number;
  fontSize?: number;
}

export interface LogoAttributes {
  fill: string;
  fillOpacity: number;
  stroke: string;
  strokeWidth: number;
  strokeOpacity: number;
}

/** Artboard units. buildGuides measures labels with it, so it does not follow the line width. */
export const LABEL_SIZE = 14;
/** Real family names first: vector editors take the first one literally. */
export const LABEL_FONT = "Menlo, Consolas, DejaVu Sans Mono, monospace";

/** Items whose key ends like this are the emphasised members of their role. */
export const MAJOR_SUFFIX = ":major";
/** Items whose key ends like this are the short line between a circle and its label. */
export const LEADER_SUFFIX = ":leader";

interface Weight {
  /** Multiples of the chosen line width and grid opacity. */
  width: number;
  opacity: number;
  dash?: number[];
}

// Three tiers: what the logo is made of, what explains its proportions, and faint helpers.
const WEIGHTS: Record<Exclude<GuideRole, "label">, Weight> = {
  circle: { width: 1, opacity: 1 },
  custom: { width: 1, opacity: 1 },
  spiral: { width: 1.5, opacity: 1 },
  center: { width: 1, opacity: 0.95 },
  line: { width: 0.9, opacity: 0.62 },
  golden: { width: 0.8, opacity: 0.6 },
  phi: { width: 0.8, opacity: 0.5, dash: [7, 5] },
  link: { width: 0.8, opacity: 0.65, dash: [2, 4] },
  extent: { width: 0.8, opacity: 0.5, dash: [6, 5] },
  axis: { width: 0.8, opacity: 0.5, dash: [16, 4, 2, 4] },
  diagonal: { width: 0.8, opacity: 0.38, dash: [3, 6] },
  module: { width: 0.5, opacity: 0.22 },
};

const MAJOR: Partial<Record<GuideRole, Weight>> = {
  module: { width: 0.7, opacity: 0.4 },
  golden: { width: 1.1, opacity: 0.9 },
};

const LEADER: Weight = { width: 0.7, opacity: 0.8 };

function weightOf(role: Exclude<GuideRole, "label">, key: string): Weight {
  return (key.endsWith(MAJOR_SUFFIX) && MAJOR[role]) || WEIGHTS[role];
}

/** `key` is the item's key. Pass it: major grid lines and label leaders are told apart by it. */
export function guideAttributes(role: GuideRole, style: PresentationStyle, key = ""): GuideAttributes {
  const leader = key.endsWith(LEADER_SUFFIX);
  if (role === "label" && !leader) {
    return {
      stroke: "none",
      strokeWidth: 0,
      strokeOpacity: 0,
      fill: style.gridColor,
      fillOpacity: style.gridOpacity,
      fontSize: LABEL_SIZE,
    };
  }
  const weight = role === "label" ? LEADER : weightOf(role, key);
  // Dashes keep their rhythm at hairline widths and grow with heavier lines.
  const scale = Math.max(1, style.lineWidth);
  return {
    stroke: style.gridColor,
    strokeWidth: style.lineWidth * weight.width,
    strokeOpacity: style.gridOpacity * weight.opacity,
    ...(weight.dash && { strokeDasharray: weight.dash.map((v) => Number((v * scale).toFixed(2))).join(" ") }),
    fill: "none",
    fillOpacity: 0,
  };
}

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

function channels(color: string): number[] | null {
  const match = HEX.exec(color);
  if (!match) return null;
  const digits = match[1].length === 3 ? match[1].replace(/./g, "$&$&") : match[1];
  return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16));
}

function mix(from: string, to: string, amount: number): string {
  const [a, b] = [channels(from), channels(to)];
  if (!a || !b) return from;
  return `#${a.map((v, i) => Math.round(v + (b[i] - v) * amount).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * One colour for a mark with several layers would turn stacked shapes into a
 * single blob, so upper layers step towards the background as tints instead.
 */
export function layerColor(layer: ModelLayer, style: PresentationStyle, index: number): string {
  if (!style.logoColor) return layer.color;
  return index === 0 ? style.logoColor : mix(style.logoColor, style.background ?? "#ffffff", index % 2 ? 0.55 : 0.25);
}

/** `index` is the layer's position in the model, bottom to top. */
export function logoAttributes(layer: ModelLayer, style: PresentationStyle, index: number): LogoAttributes {
  const color = layerColor(layer, style, index);
  const outline = Math.max(1.5, style.lineWidth * 2);
  const opacity = style.look === "hidden" ? 0 : 1;
  if (layer.mode === "stroke") {
    // The outline of a drawn line is its centre line, as in a vector editor's outline view.
    const thin = style.look === "outline";
    return {
      fill: "none",
      fillOpacity: 0,
      stroke: color,
      strokeWidth: thin ? outline : layer.strokeWidth,
      strokeOpacity: style.look === "tint" ? 0.2 : opacity,
    };
  }
  switch (style.look) {
    case "solid":
      return { fill: color, fillOpacity: 1, stroke: "none", strokeWidth: 0, strokeOpacity: 0 };
    case "tint":
      return { fill: color, fillOpacity: 0.16, stroke: color, strokeWidth: outline, strokeOpacity: 0.9 };
    case "outline":
      return { fill: "none", fillOpacity: 0, stroke: color, strokeWidth: outline, strokeOpacity: 1 };
    case "hidden":
      return { fill: "none", fillOpacity: 0, stroke: "none", strokeWidth: 0, strokeOpacity: 0 };
  }
}
