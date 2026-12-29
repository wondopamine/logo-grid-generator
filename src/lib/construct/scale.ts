/** The two scales a radius can be measured on: powers of the golden ratio, and multiples of a grid module. */
import { ARTBOARD, ARTWORK_SIZE, PHI, type CircleShape, type ProportionOptions } from "./types";

const LOG_PHI = Math.log(PHI);
/** Relative error below which a radius counts as being on the scale. */
export const ON_SCALE = 0.005;
/** Its counterpart on a grid, in modules. A share of the radius would let any large circle pass. */
const ON_MODULE = 0.02;
/** Up to this many modules a half one is a visible step of its own. */
const HALVES_BELOW = 10;
/** The grid runs through the middle of the artboard. */
export const MIDDLE = ARTBOARD / 2;
/** Halfway cases go towards the middle, so that both sides of a symmetric logo take the same turn. */
const TOWARDS_MIDDLE = 0.02;
/** No circle gets smaller than this. */
const SMALLEST = 2;

const SUPERSCRIPTS = "⁰¹²³⁴⁵⁶⁷⁸⁹";
export const superscript = (n: number) => (n < 0 ? "⁻" : "") + [...String(Math.abs(n))].map((c) => SUPERSCRIPTS[Number(c)]).join("");

/** Distance between neighbouring steps of the golden scale, as a power of phi. */
export const goldenStep = (options: ProportionOptions) => (options.halfSteps ? 0.5 : 1);

/** Position of `r` on the golden scale, as a power of phi. */
export const goldenPower = (r: number, unit: number) => Math.log(r / unit) / LOG_PHI;

export const moduleSize = (options: ProportionOptions) => ARTWORK_SIZE / options.divisions;

/** Half modules only count where whole ones would be too coarse. */
const inModules = (r: number, module: number) => (r < 2 * module ? Math.max(0.5, Math.round((2 * r) / module) / 2) : Math.round(r / module));

/** Second choice for a circle that cannot follow to a whole number of modules, or null when it is too large for halves to mean anything. */
export const halfModules = (r: number, module: number): number | null =>
  r < HALVES_BELOW * module ? (module * Math.max(1, Math.round((2 * r) / module))) / 2 : null;

/** Nearest radius on the scale, for magnetic resizing. Returns `r` unchanged for "none". */
export function snapRadius(r: number, options: ProportionOptions, unit: number): number {
  if (options.system === "none" || !(unit > 0) || !(r > 0)) return r;
  if (options.system === "grid") return unit * inModules(r, unit);
  const step = goldenStep(options);
  return unit * PHI ** (Math.round(goldenPower(r, unit) / step) * step);
}

/** The radius worth stopping at near `r`: a golden step, or a whole or half number of modules. */
export const nearestStep = (r: number, options: ProportionOptions, unit: number): number =>
  (options.system === "grid" && unit > 0 ? halfModules(r, unit) : null) ?? snapRadius(r, options, unit);

/** The step after one that is on the scale. 0 is below the smallest one of a grid. */
export function stepBeyond(step: number, direction: 1 | -1, options: ProportionOptions, unit: number): number {
  if (options.system === "golden") return step * PHI ** (direction * goldenStep(options));
  // Seen from just past the step, so that ten modules have a half one below and a whole one above.
  const hasHalves = step + 0.1 * direction * unit < HALVES_BELOW * unit;
  return step + (direction * unit) / (hasHalves ? 2 : 1);
}

/** The next step above or below `r`, or null when there is none. A circle that reads as being on a step starts from there. */
export function stepFrom(r: number, direction: 1 | -1, options: ProportionOptions, unit: number): number | null {
  if (options.system === "none" || !(unit > 0) || !(r > 0)) return null;
  const near = nearestStep(r, options, unit);
  const isAhead = Math.abs(near - r) > slackAt(near, options, unit) && direction * (near - r) > 0;
  const step = isAhead ? near : stepBeyond(near, direction, options, unit);
  return step >= SMALLEST ? step : null;
}

/** Every step from `least` to `most`. Empty without a scale. */
export function stepsBetween(least: number, most: number, options: ProportionOptions, unit: number): number[] {
  const steps: number[] = [];
  for (let step = stepFrom(least, 1, options, unit); step !== null && step <= most; step = stepFrom(step, 1, options, unit)) steps.push(step);
  return steps;
}

/** The nearest line or half line of the grid. */
export function onHalfLine(v: number, module: number): number {
  const halves = Math.round((Math.abs(v - MIDDLE) * 2) / module - TOWARDS_MIDDLE);
  return MIDDLE + (Math.sign(v - MIDDLE) * halves * module) / 2;
}

/** phi^power in the notation designers know: 1, √φ, φ, φ√φ, φ², ... `power` is a multiple of a half. */
function goldenLabel(power: number): string {
  const whole = Math.floor(power);
  const root = power > whole ? "√φ" : "";
  if (whole === 0) return root || "1";
  if (power === -0.5) return "1/√φ";
  if (power === -1) return "1/φ";
  return `φ${whole === 1 ? "" : superscript(whole)}${root}`;
}

/** What a traced circle may be off a step and still count as being on it. */
const slackAt = (step: number, { system }: ProportionOptions, unit: number) => (system === "golden" ? ON_SCALE * step : ON_MODULE * unit);

/** What the readouts can show. A shape drawn by hand is on the scale only when they agree with it. */
export const EXACT = 0.05;

/** How `r` reads on the scale, or null when it is not on it. `exact` leaves no room for the small remainder of a traced outline. */
export function radiusLabel(r: number, options: ProportionOptions, unit: number, exact = false): string | null {
  if (options.system === "none") return `R ${Math.round(r)}`;
  if (!(unit > 0)) return null;
  const target = nearestStep(r, options, unit);
  const slack = slackAt(target, options, unit);
  if (Math.abs(r - target) > (exact ? Math.min(EXACT, slack) : slack)) return null;
  if (options.system === "golden") return goldenLabel(Math.round(goldenPower(target, unit) * 2) / 2);
  const halves = Math.round((2 * target) / unit);
  const whole = Math.floor(halves / 2);
  return `${whole || ""}${halves % 2 ? "½" : ""}u`;
}

/** Whether a centre is on lines or half lines of the grid both ways. Only a grid has places, so in any other system every centre will do. */
export function isPlaced({ cx, cy }: Pick<CircleShape, "cx" | "cy">, options: ProportionOptions, unit: number, exact = false): boolean {
  if (options.system !== "grid") return true;
  const slack = exact ? Math.min(EXACT, ON_MODULE * unit) : ON_MODULE * unit;
  return [cx, cy].every((v) => Math.abs(v - onHalfLine(v, unit)) <= slack);
}
