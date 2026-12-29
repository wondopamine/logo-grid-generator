/**
 * Radii on powers of the golden ratio.
 *
 * Changing a radius is cheap where the logo only follows a short stretch of the
 * circle and dear where it follows most of it, so the scale is laid where the
 * whole logo has to give least.
 */
import { clamp } from "./geometry";
import { modelBounds, shapeLengths } from "./path";
import { attempt, circlesOf, joinParts, persuade, sizesOf, type Attempt, type Goal, type Part, type Size } from "./parts";
import { goldenPower, goldenStep, ON_SCALE, snapRadius } from "./scale";
import type { Probe } from "./strain";
import { probeOutline } from "./strain";
import { ARTWORK_SIZE, PHI, type CircleShape, type LogoModel, type ProportionOptions } from "./types";

/** Units tried in full, best first by estimate. */
const TRIES = 4;
/** Other choices of circles tried once some had to give way. */
const SWAPS = 6;
/** Damage that keeping every circle on the scale is worth, on the measure of `Attempt.strain`. */
const WORTH = 0.3;

/** A radius to be placed on the scale, and how much the logo resists changing it. */
interface Weighted {
  r: number;
  stiffness: number;
}

/**
 * How much of a radius change shows, per circle. Around half a turn or more all
 * of it does; a shorter arc can slide until only its bend differs, which is much less.
 */
function stiffnessOf(model: LogoModel, probes: Probe[]): (size: Size) => number {
  const lengths = shapeLengths(model);
  const mass: Record<string, number> = {};
  for (const p of probes) if (p.kind === "edge") mass[p.shapes[0]] = (mass[p.shapes[0]] ?? 0) + p.weight / p.room ** 2;
  const one = (id: string) => {
    const half = Math.min(Math.PI / 2, (lengths[id] ?? 0) / (model.shapes[id] as CircleShape).r / 2);
    return (mass[id] ?? 0) * Math.tan(half / 2) ** 4 + 1e-12;
  };
  return ({ ids }) => ids.reduce((sum, id) => sum + one(id), 0);
}

/**
 * The unit that suits each way of rounding the radii to a golden scale, cheapest first.
 * Sliding the unit over one step changes the rounding once per radius, so there are only that many ways.
 */
function goldenUnits(sizes: Weighted[], step: number): number[] {
  const powers = sizes.map((s) => goldenPower(s.r, 1));
  const turn = (p: number) => ((p % step) + step) % step;
  const cuts = [...new Set(powers.map((p) => Number(turn(p + step / 2).toFixed(9))))].sort((a, b) => a - b);
  const ways = cuts.map((from, i) => {
    const to = cuts[i + 1] ?? cuts[0] + step;
    const steps = powers.map((p) => PHI ** (Math.round((p - (from + to) / 2) / step) * step));
    let top = 0;
    let bottom = 0;
    sizes.forEach((s, k) => {
      top += s.stiffness * s.r * steps[k];
      bottom += s.stiffness * steps[k] ** 2;
    });
    const unit = PHI ** clamp(goldenPower(top / bottom, 1), from, to);
    return { unit, cost: sizes.reduce((sum, s, k) => sum + s.stiffness * (unit * steps[k] - s.r) ** 2, 0) };
  });
  return ways.sort((a, b) => a.cost - b.cost).map((w) => w.unit);
}

/**
 * The same scale, named so that labels stay short: the smallest circle on it
 * reads 1. With half steps, whichever half of the scale carries more of the
 * outline gets the whole powers, and the smallest circle reads 1 or √φ.
 */
function readableUnit(circles: CircleShape[], lengths: Record<string, number>, unit: number, options: ProportionOptions): number {
  const step = goldenStep(options);
  const on = circles.filter((c) => Math.abs(c.r / snapRadius(c.r, options, unit) - 1) <= ON_SCALE);
  if (on.length === 0) return unit;
  const steps = on.map((c) => Math.round(goldenPower(c.r, unit) / step));
  const lowest = Math.min(...steps);
  if (step === 1) return unit * PHI ** lowest;
  let lean = 0;
  on.forEach((c, i) => {
    lean += ((steps[i] - lowest) % 2 === 0 ? 1 : -1) * (lengths[c.id] ?? 0);
  });
  return unit * PHI ** ((lean >= 0 ? lowest : lowest - 1) / 2);
}

/** Without circles to go by, the scale steps down from half the artwork, as the phi circles in the drawing do. */
function plainUnit(model: LogoModel): number {
  const { width, height } = modelBounds(model);
  return (Math.max(width, height) || ARTWORK_SIZE) / 2 / PHI ** 4;
}

const weigh = (model: LogoModel, probes: Probe[]) => {
  const stiffness = stiffnessOf(model, probes);
  return sizesOf(model).map((size) => ({ ...size, stiffness: stiffness(size) }));
};

/** The golden scale that a model's radii come closest to. */
export function goldenUnit(model: LogoModel, options: ProportionOptions): number {
  const circles = circlesOf(model);
  if (circles.length === 0) return plainUnit(model);
  const [unit] = goldenUnits(weigh(model, probeOutline(model)), goldenStep(options));
  return readableUnit(circles, shapeLengths(model), unit, options);
}

export function planGolden(model: LogoModel, parts: Part[], probes: Probe[], options: ProportionOptions) {
  type SizeHere = Size & Weighted;
  type Choice = Attempt & { unit: number; kept: SizeHere[] };
  const sizes: SizeHere[] = weigh(model, probes);
  if (sizes.length === 0) return { unit: plainUnit(model), models: parts.map((p) => p.model), snapped: new Set<string>() };
  const goalFor = (kept: SizeHere[], unit: number): Goal => ({
    radii: Object.fromEntries(kept.flatMap((s) => s.ids.map((id) => [id, snapRadius(s.r, options, unit)]))),
    edges: {},
  });
  const tryAll = (kept: SizeHere[]): Choice[] =>
    goldenUnits(kept, goldenStep(options))
      .slice(0, TRIES)
      .map((unit) => ({ ...attempt(parts, kept, goalFor(kept, unit)), unit, kept }))
      .sort((a, b) => a.blame.length - b.blame.length || a.strain - b.strain);

  const count = (list: Size[]) => list.reduce((sum, s) => sum + s.ids.length, 0);
  const cost = (c: Choice) => (c.blame.length > 0 ? Infinity : c.strain + WORTH * (1 - count(c.kept) / count(sizes)));
  const cheaper = (a: Choice, b: Choice) => (cost(b) < cost(a) ? b : a);

  const tried = tryAll(sizes);
  let [best] = tried;
  if (best.blame.length > 0) {
    const { unit } = best;
    best = { ...persuade(parts, sizes, (kept) => goalFor(kept, unit)), unit };
    // A unit that suits the circles that are left may have room for another one, or for several instead of one.
    const neighbours = ({ kept }: Choice): SizeHere[][] => {
      const others = sizes.filter((s) => !kept.includes(s)).sort((a, b) => count([b]) - count([a]) || b.length - a.length);
      const swaps = others.flatMap((s) => kept.filter((k) => count([k]) < count([s])).map((k) => [...kept.filter((o) => o !== k), s]));
      return [kept, ...others.map((s) => [...kept, s]), ...swaps];
    };
    let queue = neighbours(best);
    for (let i = 0; i < SWAPS && queue.length > 0; i++) {
      const kept = queue.shift()!;
      if (kept.length === 0) continue;
      const [unit] = goldenUnits(kept, goldenStep(options));
      const next = cheaper(best, { ...attempt(parts, kept, goalFor(kept, unit)), unit, kept });
      if (next === best) continue;
      best = next;
      queue = neighbours(best);
    }
  }
  const done = joinParts(model, parts, best.models);
  return {
    unit: readableUnit(circlesOf(done), shapeLengths(model), best.unit, options),
    models: best.models,
    snapped: new Set(Object.keys(best.goal.radii)),
  };
}
