/** Colour presets for the drawing, and the choices that keep a logo and its grid readable on them. */
import type { PresentationStyle } from "./types";

export interface Theme {
  id: string;
  name: string;
  background: string;
  /** Stand-in for logo colours that would vanish on this background. */
  ink: string;
  /** Grid colours to choose from, favourite first. */
  grid: string[];
  /** Colours for the selection and its handles, favourite first. */
  accents: string[];
}

export const THEMES: Theme[] = [
  { id: "paper", name: "Paper", background: "#f7f5f0", ink: "#17181c", grid: ["#2b6cf0", "#e0483e", "#12805c"], accents: ["#e8590c", "#7048e8"] },
  { id: "night", name: "Night", background: "#111113", ink: "#edeef0", grid: ["#bdee63", "#4aa3ff", "#ff6b5e"], accents: ["#ffb224", "#ff7ac6"] },
  { id: "blueprint", name: "Blueprint", background: "#123a78", ink: "#ffffff", grid: ["#cfe3ff", "#7cc0ff", "#ffd166"], accents: ["#ffd23f", "#ff9ed2"] },
  { id: "white", name: "White", background: "#ffffff", ink: "#17181c", grid: ["#e0483e", "#2b6cf0", "#12805c"], accents: ["#2b6cf0", "#e8590c"] },
];

const READABLE = 1.9;

/** How far apart in OKLab two colours have to be for a hairline of one to show on the other. */
const DISTINCT = 0.25;

function linearRgb(hex: string): number[] {
  return [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
}

function luminance(hex: string): number {
  const [r, g, b] = linearRgb(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function oklab(hex: string): number[] {
  const [r, g, b] = linearRgb(hex);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Difference as the eye sees it, hue included: red and blue of equal brightness are far apart. */
function difference(a: string, b: string): number {
  const [p, q] = [oklab(a), oklab(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export const themeOf = (style: PresentationStyle): Theme =>
  THEMES.find((theme) => theme.background === style.background) ??
  (contrast(style.background ?? "#ffffff", "#ffffff") < 4 ? THEMES[0] : THEMES[1]);

/** The first of `options` that shows on every one of `grounds`, or else the one that shows best. */
function distinct(options: string[], grounds: string[]): string {
  const worst = (color: string) => Math.min(...grounds.map((ground) => difference(color, ground)));
  return options.find((color) => worst(color) >= DISTINCT) ?? options.reduce((a, b) => (worst(b) > worst(a) ? b : a));
}

/** Colour of the selection: never mistakable for the grid around it. */
export const accentOf = (style: PresentationStyle): string => {
  const theme = themeOf(style);
  return distinct(theme.accents, [style.background ?? theme.background, style.gridColor]);
};

/** The logo in its own colours, or in a stand-in where those would vanish. */
export function inOwnColors(theme: Theme, colors: string[]): Pick<PresentationStyle, "logoColor" | "standIn"> {
  const readable = colors.every((c) => contrast(c, theme.background) >= READABLE);
  return { logoColor: readable ? null : theme.ink, standIn: !readable };
}

/** `colors` are the logo's own colours. A colour the user picked is kept. */
export function applyTheme(style: PresentationStyle, theme: Theme, colors: string[]): PresentationStyle {
  const chosen = style.standIn ? null : style.followsTheme ? theme.ink : style.logoColor;
  const { logoColor, standIn } = chosen === null ? inOwnColors(theme, colors) : { logoColor: chosen, standIn: false };
  return {
    ...style,
    background: theme.background,
    logoColor,
    standIn,
    gridColor: distinct(theme.grid, [theme.background, ...(style.look !== "solid" ? [] : logoColor ? [logoColor] : colors)]),
  };
}

const BASE_STYLE: PresentationStyle = {
  background: null,
  gridColor: "#000000",
  logoColor: null,
  look: "solid",
  lineWidth: 1.25,
  gridOpacity: 0.9,
};

/** A first look on which every colour of the logo can be told from the background. */
export function defaultStyle(colors: string[], look: PresentationStyle["look"]): PresentationStyle {
  const theme = THEMES.find((t) => colors.every((c) => contrast(c, t.background) >= READABLE)) ?? THEMES[0];
  return applyTheme({ ...BASE_STYLE, look }, theme, colors);
}
