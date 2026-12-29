/** The two scales a radius can be measured on: powers of the golden ratio, and multiples of a grid module. */
import { ARTWORK_SIZE, PHI, type ProportionOptions } from "./types";

const LOG_PHI = Math.log(PHI);
/** Relative error below which a radius counts as being on the scale. */
export const ON_SCALE = 0.005;
/** Its counterpart on a grid, in modules. A share of the radius would let any large circle pass. */
const ON_MODULE = 0.02;
/** Up to this many modules a half one is a visible step of its own. */
const HALVES_BELOW = 10;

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

/** phi^power in the notation designers know: 1, √φ, φ, φ√φ, φ², ... `power` is a multiple of a half. */
function goldenLabel(power: number): string {
  const whole = Math.floor(power);
  const root = power > whole ? "√φ" : "";
  if (whole === 0) return root || "1";
  if (power === -0.5) return "1/√φ";
  if (power === -1) return "1/φ";
  return `φ${whole === 1 ? "" : superscript(whole)}${root}`;
}

/** How `r` reads on the scale, or null when it is not on it. */
export function radiusLabel(r: number, options: ProportionOptions, unit: number): string | null {
  if (options.system === "none") return `R ${Math.round(r)}`;
  if (!(unit > 0)) return null;
  if (options.system === "golden") {
    const target = snapRadius(r, options, unit);
    return Math.abs(r / target - 1) > ON_SCALE ? null : goldenLabel(Math.round(goldenPower(target, unit) * 2) / 2);
  }
  const target = halfModules(r, unit) ?? snapRadius(r, options, unit);
  if (Math.abs(r - target) > ON_MODULE * unit) return null;
  const halves = Math.round((2 * target) / unit);
  const whole = Math.floor(halves / 2);
  return `${whole || ""}${halves % 2 ? "½" : ""}u`;
}
