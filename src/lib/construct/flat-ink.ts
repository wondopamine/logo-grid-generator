/** Splits clean graphics (transparent or flat background) into stacked flat-colour layers. */
import { components, makeField, type Field, type Pixels } from "./raster";
import type { Box } from "./types";

export interface InkLayer {
  color: string;
  /** 0..1 share of each pixel that this layer covers. */
  cover: Field;
  /** Flat artwork only. */
  specks?: Specks;
}

/** What a cover does not show. */
export interface Specks {
  /** Pixels that a patch of ink covers at least. Anything smaller may be noise. */
  least: number;
  /** How many patches too small to become a part lie outside the cover. */
  beyond: number;
  /** Thin bands with a colour of their own that no layer has. */
  strips: number;
}

export interface FlatInk {
  /** Bottom to top. Each layer also covers whatever the layers above it paint on top of it. */
  layers: InkLayer[];
  /** The part of the input the covers stand for, in input pixels. */
  crop: Box;
}

type Color = [number, number, number, number];

const MAX_LAYERS = 6;
/** More distinct fills than this is a picture, not a flat logo. */
const MAX_FILLS = 10;
const SAME_COLOR = 30;
/** Distance between colours. Antialiasing alone does not take a pixel this far from every mix of two fills. */
const UNEXPLAINED = 60;
/** Compression breaks a thin band into pieces, between which some of its colour is left. */
const FAINT = 30;
/** Pixels it takes to make a thin band. Fewer turn up where three fills meet. */
const LEAST_STRIP = 20;
/** Compression takes patches of some size further off, but hardly ever as far as this. */
const GARBLED = 140;
/** In compressed artwork a band that is nearer than that has to be as long as the artwork is wide, which garbled patches are not, */
const LEAST_LENGTH = 1;
/** and at least this far off, which the edges of saturated colours are not. */
const BLURRED = 80;
/** As a share of the artwork's size. A colour that is nowhere wider than this is a line drawn over the others. */
const NARROW = 0.02;

const hexColor = (c: Color) =>
  "#" +
  c
    .slice(0, 3)
    .map((v) => Math.round(Math.min(255, Math.max(0, c[3] > 0 ? (v * 255) / c[3] : v))))
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");

const distance2 = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number) =>
  (a[i] - b[j]) ** 2 + (a[i + 1] - b[j + 1]) ** 2 + (a[i + 2] - b[j + 2]) ** 2 + (a[i + 3] - b[j + 3]) ** 2;

/** Largest difference on any channel. */
const channelGap = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number) =>
  Math.max(
    Math.abs(a[i] - b[j]),
    Math.abs(a[i + 1] - b[j + 1]),
    Math.abs(a[i + 2] - b[j + 2]),
    Math.abs(a[i + 3] - b[j + 3]),
  );

export interface FlatBackground {
  color: Color;
  /** Channel difference that noise in the background can reach. */
  noise: number;
}

/** Null when nothing stands out from the background. */
export function separateFlat(pixels: Pixels, background: FlatBackground): FlatInk | null {
  const found = findInk(pixels, background);
  if (!found) return null;
  const { crop, specks } = found;
  const px = cropPixels(pixels, crop);
  const fills = findFills(px, background);
  if (!fills) return null;
  const { layers, strips } = drawFills(px, fills, isExact(background));
  return { layers: layers.map((layer) => ({ ...layer, specks: { ...specks, strips } })), crop };
}

/** The layers, with those thin bands in a fill of their own that can be drawn, and the number of the others. */
function drawFills(px: Pixels, fills: Fills, exact: boolean): { layers: InkLayer[]; strips: number } {
  const plain = explainPixels(px, fills);
  const strips = findStrips(px, plain, exact);
  let drawn = strips;
  while (drawn.length > 0) {
    const more = addFills(px, fills, drawn);
    const mix = explainPixels(px, more);
    const whole = wholeStrips(px, drawn, fills.colors.length, more, mix);
    if (whole.length === drawn.length) return { layers: stackLayers(px, more, mix), strips: strips.length - drawn.length };
    drawn = whole;
  }
  return { layers: stackLayers(px, fills, plain), strips: strips.length };
}

/** Pixels it takes to make a separate part. Compression hardly ever leaves this many with the contrast of ink. */
export const LEAST_PART = 9;

/** Every pixel is as it was drawn, without compression. */
const isExact = ({ noise }: FlatBackground) => noise < 10;

function findInk({ width, height, data }: Pixels, background: FlatBackground): { crop: Box; specks: Omit<Specks, "strips"> } | null {
  const { color, noise } = background;
  const gap = (i: number) => channelGap(data, i * 4, color, 0);
  const blobs = components(width, height, (i) => gap(i) > noise * 2, true);
  const { areas, labels, boxes } = blobs;
  const peak = new Float32Array(areas.length);
  for (let i = 0; i < labels.length; i++) if (labels[i]) peak[labels[i]] = Math.max(peak[labels[i]], gap(i));
  const strongest = peak.reduce((a, b) => Math.max(a, b), 0);
  const exact = isExact(background);
  const isClear = (id: number) => peak[id] > (exact ? 40 : Math.max(40, strongest * 0.4));
  const speck = Math.max(3, areas.reduce((a, b) => a + b, 0) * 0.0005);
  const kept = areas.map((area, id) => id > 0 && (area >= speck || (area >= LEAST_PART && isClear(id))));
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  boxes.forEach((b, id) => {
    if (!kept[id]) return;
    x0 = Math.min(x0, b.x0);
    y0 = Math.min(y0, b.y0);
    x1 = Math.max(x1, b.x1);
    y1 = Math.max(y1, b.y1);
  });
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - 3);
  y0 = Math.max(0, y0 - 3);
  const crop = { x: x0, y: y0, width: Math.min(width, x1 + 4) - x0, height: Math.min(height, y1 + 4) - y0 };
  const outside = (b: (typeof boxes)[number]) => b.x1 < x0 || b.y1 < y0 || b.x0 >= x0 + crop.width || b.y0 >= y0 + crop.height;
  const least = exact ? 3 : LEAST_PART;
  const beyond = areas.filter((area, id) => id > 0 && !kept[id] && area >= least && isClear(id) && outside(boxes[id])).length;
  return { crop, specks: { least, beyond } };
}

function cropPixels(src: Pixels, crop: Box): Pixels {
  const data = new Float32Array(crop.width * crop.height * 4);
  for (let y = 0; y < crop.height; y++) {
    const from = ((y + crop.y) * src.width + crop.x) * 4;
    data.set(src.data.subarray(from, from + crop.width * 4), y * crop.width * 4);
  }
  return { width: crop.width, height: crop.height, data };
}

interface Fills {
  /** Fill number of each pixel: 0 background, 1.. palette, 255 = not a plain fill (an edge). */
  fill: Uint8Array;
  /** Mean colour per fill number. */
  colors: Color[];
  /** Fill number of the thin band that a pixel is part of, if any. */
  band?: Uint8Array;
}

const EDGE = 255;

/** Calm pixels that hang together. */
interface Region {
  area: number;
  color: Color;
  /** How much the colour varies. */
  spread: number;
  /** Pixels that look like the background. */
  likeBack: number;
  /** One of the pixels. */
  start: number;
}

/** Regions of one colour, by number. All gradients form one group. */
interface Group {
  color: Color;
  area: number;
  gradient: boolean;
  members: number[];
}

/**
 * Regions grow across small steps in colour only, so a gradient is one region
 * and two flat colours are two. They grow through calm pixels only: along a
 * nearly level antialiased edge the shade creeps from one colour to the other.
 */
function findFills(pixels: Pixels, background: FlatBackground): Fills | null {
  const { width, height, data } = pixels;
  const { color: back, noise } = background;
  const n = width * height;
  const step = Math.max(6, noise);
  const calm = new Uint8Array(n);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const o = i * 4;
      calm[i] =
        (x === 0 || channelGap(data, o, data, o - 4) <= step) &&
        (x === width - 1 || channelGap(data, o, data, o + 4) <= step) &&
        (y === 0 || channelGap(data, o, data, o - width * 4) <= step) &&
        (y === height - 1 || channelGap(data, o, data, o + width * 4) <= step)
          ? 1
          : 0;
    }
  }
  const region = new Int32Array(n);
  const queue = new Int32Array(n);
  const regions: Region[] = [];
  for (let start = 0; start < n; start++) {
    if (region[start] || !calm[start]) continue;
    const id = regions.length + 1;
    const sum: Color = [0, 0, 0, 0];
    let squares = 0;
    let likeBack = 0;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    region[start] = id;
    while (head < tail) {
      const i = queue[head++];
      const x = i % width;
      const o = i * 4;
      for (let c = 0; c < 4; c++) {
        sum[c] += data[o + c];
        squares += data[o + c] * data[o + c];
      }
      if (channelGap(data, o, back, 0) <= noise) likeBack++;
      // Neighbours of a calm pixel are always within one step of it.
      if (x > 0 && calm[i - 1] && !region[i - 1]) region[(queue[tail++] = i - 1)] = id;
      if (x < width - 1 && calm[i + 1] && !region[i + 1]) region[(queue[tail++] = i + 1)] = id;
      if (i >= width && calm[i - width] && !region[i - width]) region[(queue[tail++] = i - width)] = id;
      if (i < n - width && calm[i + width] && !region[i + width]) region[(queue[tail++] = i + width)] = id;
    }
    const color = sum.map((v) => v / tail) as Color;
    const variance = squares / tail - color.reduce((a, v) => a + v * v, 0);
    regions.push({ area: tail, color, spread: Math.sqrt(Math.max(0, variance)), likeBack, start });
  }

  const isBack = regions.map((r) => channelGap(r.color, 0, back, 0) <= noise || r.likeBack > r.area / 2);
  const inkArea = regions.reduce((a, r, i) => a + (isBack[i] ? 0 : r.area), 0);
  const solid = regions.map((r, i) => !isBack[i] && r.area >= Math.max(4, inkArea * 0.0015));
  if (!solid.includes(true)) return hairlines(data, region, isBack, back);

  const groups = groupFills(regions, regions.map((r, i) => i).filter((i) => solid[i]));
  let kept = groups.filter((g) => g.area >= inkArea * 0.004);
  if (kept.length > MAX_FILLS) {
    const area = kept.reduce((a, g) => a + g.area, 0);
    const color = [0, 1, 2, 3].map((c) => kept.reduce((a, g) => a + g.color[c] * g.area, 0) / area) as Color;
    kept = [{ color, area, gradient: true, members: groups.flatMap((g) => g.members) }];
  }
  kept.sort((a, b) => b.area - a.area);
  if (isExact(background)) kept.push(...smallFills(pixels, background, { region, regions, isBack, kept }));
  kept = kept.slice(0, MAX_LAYERS);

  const number = new Uint8Array(regions.length).fill(EDGE);
  isBack.forEach((b, i) => b && (number[i] = 0));
  kept.forEach((g, k) => g.members.forEach((i) => (number[i] = k + 1)));
  const fill = new Uint8Array(n);
  for (let i = 0; i < n; i++) fill[i] = region[i] ? number[region[i] - 1] : EDGE;
  return { fill, colors: [back, ...kept.map((g) => g.color)] };
}

/** Puts regions of one colour together, whatever lies in between. */
function groupFills(regions: Region[], members: number[]): Group[] {
  const groups: Group[] = [];
  for (const i of members.sort((a, b) => regions[b].area - regions[a].area)) {
    const r = regions[i];
    const gradient = r.spread > 16;
    const home = groups.find((g) => (gradient && g.gradient) || (!gradient && !g.gradient && distance2(g.color, 0, r.color, 0) < SAME_COLOR ** 2));
    if (!home) {
      groups.push({ color: [...r.color], area: r.area, gradient, members: [i] });
      continue;
    }
    const total = home.area + r.area;
    home.color = home.color.map((v, c) => (v * home.area + r.color[c] * r.area) / total) as Color;
    home.area = total;
    home.members.push(i);
  }
  return groups;
}

/**
 * Small parts with a colour of their own, such as one red dot. The flat steps of a soft or
 * enlarged edge look much like them, but have a shade in between the colours on either side.
 */
function smallFills(
  { width, height, data }: Pixels,
  { color: back, noise }: FlatBackground,
  { region, regions, isBack, kept }: { region: Int32Array; regions: Region[]; isBack: boolean[]; kept: Group[] },
): Group[] {
  const known = new Set(kept.flatMap((g) => g.members));
  const colors = [back, ...kept.map((g) => g.color)];
  const isNew = (c: Color) => kept.every((g) => g.gradient || distance2(g.color, 0, c, 0) >= SAME_COLOR ** 2);
  const small = regions.map((r, i) => i).filter((i) => !isBack[i] && !known.has(i) && regions[i].area >= 4 && isNew(regions[i].color));
  if (small.length === 0) return [];
  const { labels, areas } = components(width, height, (i) => channelGap(data, i * 4, back, 0) > noise * 2, true);
  const joined = new Uint8Array(areas.length);
  for (let i = 0; i < region.length; i++) if (region[i] && known.has(region[i] - 1)) joined[labels[i]] = 1;
  const isShade = (c: Color) =>
    kept.some((g) => g.gradient) || colors.some((a, f) => colors.slice(f + 1).some((b) => distanceToMix(c, a, b) < SAME_COLOR));
  const alone = (i: number) => !joined[labels[regions[i].start]];
  const shades = small.filter((i) => isShade(regions[i].color));
  // A part that stands alone and is mostly of one shade was meant to have it, unless all edges come in such steps.
  const meant = shades.every(alone) ? shades.filter((i) => regions[i].area > areas[labels[regions[i].start]] * 0.3) : [];
  return groupFills(regions, small.filter((i) => !shades.includes(i) || meant.includes(i)));
}

/** How far a colour is from every mix of two others. */
function distanceToMix(c: Color, a: Color, b: Color): number {
  const span = distance2(a, 0, b, 0) || 1;
  const t = Math.min(1, Math.max(0, c.reduce((sum, v, k) => sum + (v - a[k]) * (b[k] - a[k]), 0) / span));
  return Math.sqrt(distance2(c, 0, a.map((v, k) => v + t * (b[k] - v)), 0));
}

/** Lines too thin to have an inside: take the shade furthest from the background as the ink. */
function hairlines(data: Float32Array, region: Int32Array, isBack: boolean[], back: Color): Fills | null {
  let strongest = 0;
  for (let i = 0; i < data.length; i += 4) strongest = Math.max(strongest, distance2(data, i, back, 0));
  if (strongest === 0) return null;
  const color: Color = [0, 0, 0, 0];
  let area = 0;
  const fill = new Uint8Array(region.length).fill(EDGE);
  for (let i = 0; i < region.length; i++) {
    if (region[i] && isBack[region[i] - 1]) fill[i] = 0;
    if (distance2(data, i * 4, back, 0) < strongest * 0.75) continue;
    fill[i] = 1;
    area++;
    for (let c = 0; c < 4; c++) color[c] += data[i * 4 + c];
  }
  return { fill, colors: [back, color.map((v) => v / area) as Color] };
}

/** Each pixel as `share` of fill `a` and the rest of fill `b`. */
interface Mix {
  a: Uint8Array;
  b: Uint8Array;
  share: Float32Array;
  /** Squared distance between the pixel and that mix. */
  error: Float32Array;
}

/** A thin band with a colour of its own. */
interface Strip {
  pixels: number[];
  color: Color;
}

/**
 * Bands too thin to have calm pixels, such as an outline of two pixels in a second colour. They
 * give themselves away because no mix of the fills on either side has their colour. One that
 * does, like grey between black and white, looks just like a soft edge.
 */
function findStrips({ width, height, data }: Pixels, { error }: Mix, exact: boolean): Strip[] {
  // The outermost row of a picture that was scaled can be half transparent.
  const isRim = (i: number) => i % width === 0 || i % width === width - 1 || i < width || i >= width * (height - 1);
  const { labels, areas } = components(width, height, (i) => error[i] > (exact ? UNEXPLAINED : FAINT) ** 2 && !isRim(i), true);
  const patches = areas.map((): number[] => []);
  labels.forEach((id, i) => id > 0 && error[i] > UNEXPLAINED ** 2 && patches[id].push(i));
  return patches
    .flatMap((pixels): Strip[] => {
      if (pixels.length < LEAST_STRIP) return [];
      // Where the least of the surroundings is mixed in.
      const purest = [...pixels].sort((i, j) => error[j] - error[i]).slice(0, Math.ceil(pixels.length / 4));
      const middle = purest.length >> 1;
      const off = Math.sqrt(error[purest[middle]]);
      const isLong = pixels.length >= LEAST_LENGTH * Math.max(width, height) && off >= BLURRED;
      if (!exact && !isLong && off < GARBLED) return [];
      return [{ pixels, color: [0, 1, 2, 3].map((c) => purest.map((i) => data[i * 4 + c]).sort((p, q) => p - q)[middle]) as Color }];
    })
    .sort((p, q) => q.pixels.length - p.pixels.length);
}

/** The fills and those of thin bands, as far as there is room for more colours. */
function addFills({ data }: Pixels, { fill, colors }: Fills, strips: Strip[]): Fills & { band: Uint8Array } {
  const more = { fill: fill.slice(), colors: [...colors], band: new Uint8Array(fill.length) };
  for (const { pixels, color } of strips) {
    let f = more.colors.findIndex((c, k) => k > 0 && distance2(c, 0, color, 0) < SAME_COLOR ** 2);
    if (f < 0) {
      if (more.colors.length > MAX_LAYERS) continue;
      f = more.colors.push(color) - 1;
    }
    for (const i of pixels) {
      more.band[i] = f;
      if (distance2(data, i * 4, more.colors[f], 0) < SAME_COLOR ** 2) more.fill[i] = f;
    }
  }
  return more;
}

/**
 * Those thin bands whose colour ends up in as many pieces as there are bands of it, where it
 * covers at least half of a pixel. The others would become rows of dashes.
 */
function wholeStrips({ width, height }: Pixels, strips: Strip[], known: number, { band }: Fills & { band: Uint8Array }, { a, b, share }: Mix): Strip[] {
  const hard = (i: number) => (share[i] >= 0.5 ? a[i] : b[i]);
  const fillOf = ({ pixels }: Strip) => band[pixels[0]];
  const isWhole = (f: number) => {
    // A colour that some calm pixels have as well is drawn in any case.
    if (f < known) return f > 0;
    const { areas } = components(width, height, (i) => hard(i) === f, false);
    const total = areas.reduce((sum, area) => sum + area, 0);
    const largest = [...areas].sort((p, q) => q - p).slice(0, strips.filter((strip) => fillOf(strip) === f).length);
    return total > 0 && largest.reduce((sum, area) => sum + area, 0) > 0.9 * total;
  };
  const whole = new Map([...new Set(strips.map(fillOf))].map((f) => [f, isWhole(f)]));
  return strips.filter((strip) => whole.get(fillOf(strip)));
}

function explainPixels({ width, height, data }: Pixels, { fill, colors, band }: Fills): Mix {
  const n = width * height;
  const a = fill.slice();
  const b = fill.slice();
  const share = new Float32Array(n).fill(1);
  const error = new Float32Array(n);
  const REACH = 3;
  const local = new Float32Array(colors.length * 4);
  const seen = new Float32Array(colors.length);
  for (let i = 0; i < n; i++) {
    if (fill[i] !== EDGE) continue;
    const x = i % width;
    const y = (i - x) / width;
    // Compare with the fills right here, so an edge across a gradient is measured against its local shade.
    seen.fill(Infinity);
    for (let dy = -REACH; dy <= REACH; dy++) {
      if (y + dy < 0 || y + dy >= height) continue;
      for (let dx = -REACH; dx <= REACH; dx++) {
        if (x + dx < 0 || x + dx >= width) continue;
        const j = i + dy * width + dx;
        const f = fill[j];
        const d = dx * dx + dy * dy;
        if (f === EDGE || d >= seen[f]) continue;
        seen[f] = d;
        local.set(data.subarray(j * 4, j * 4 + 4), f * 4);
      }
    }
    // A thin band need not cover a single pixel in full.
    if (band?.[i] && seen[band[i]] === Infinity) {
      seen[band[i]] = 0;
      local.set(colors[band[i]], band[i] * 4);
    }
    const near = colors.map((_, f) => f).filter((f) => seen[f] < Infinity);
    if (near.length < 2) {
      colors.forEach((c, f) => {
        if (seen[f] === Infinity) local.set(c, f * 4);
      });
      near.splice(0, near.length, ...colors.keys());
    }
    let best = Infinity;
    for (let p = 0; p < near.length; p++) {
      for (let q = p + 1; q < near.length; q++) {
        const [f, g] = [near[p] * 4, near[q] * 4];
        let along = 0;
        let length = 0;
        for (let c = 0; c < 4; c++) {
          const span = local[f + c] - local[g + c];
          along += (data[i * 4 + c] - local[g + c]) * span;
          length += span * span;
        }
        const t = Math.min(1, Math.max(0, along / (length || 1)));
        let off = 0;
        for (let c = 0; c < 4; c++) off += (data[i * 4 + c] - local[g + c] - t * (local[f + c] - local[g + c])) ** 2;
        if (off >= best) continue;
        best = off;
        a[i] = near[p];
        b[i] = near[q];
        share[i] = t;
      }
    }
    error[i] = best;
  }
  return { a, b, share, error };
}

function stackLayers({ width, height }: Pixels, { colors, band }: Fills, { a, b, share }: Mix): InkLayer[] {
  const n = width * height;
  const hard = (i: number) => (share[i] >= 0.5 ? a[i] : b[i]);
  const k = colors.length;
  const border = new Float64Array(k * k);
  const area = new Float64Array(k);
  for (let i = 0; i < n; i++) {
    const f = hard(i);
    area[f]++;
    if (i % width < width - 1) border[f * k + hard(i + 1)]++;
    if (i < n - width) border[f * k + hard(i + width)]++;
  }

  const across = (f: number, g: number) => border[f * k + g] + border[g * k + f];
  const around = (f: number) => colors.reduce((sum, _, g) => (g === f ? sum : sum + across(f, g)), 0);
  const bands = new Set(band);
  const isLine = colors.map((_, f) => {
    // The other fills have half of the edge of an outline. Lettering that merely touches one has less in common with it.
    const within = around(f) - across(f, 0);
    return 2 * area[f] < NARROW * Math.max(width, height) * around(f) && within > (bands.has(f) ? 0 : around(f) / 3);
  });

  // The order that needs the least outline in total is the one that stacks whole shapes:
  // a plate below its glyph, not a plate with a glyph-shaped hole. Only a line along others goes on top:
  // as a plate it would differ from the shape inside by next to nothing, and be lost when both are evened out.
  let order: number[] = [];
  let least = Infinity;
  const rank = new Array<number>(k).fill(0);
  const visit = (placed: number[], rest: number[]) => {
    if (rest.length === 0) {
      let cost = 0;
      for (let f = 0; f < k; f++) for (let g = 0; g < k; g++) cost += border[f * k + g] * Math.abs(rank[f] - rank[g]);
      placed.forEach((f, i) => (cost += (area[f] / n) * i));
      if (cost < least) {
        least = cost;
        order = placed;
      }
      return;
    }
    for (const f of rest) {
      if (isLine[f] && rest.some((g) => !isLine[g])) continue;
      rank[f] = placed.length + 1;
      visit([...placed, f], rest.filter((g) => g !== f));
    }
  };
  visit([], Array.from({ length: k - 1 }, (_, i) => i + 1));
  order.forEach((f, i) => (rank[f] = i + 1));

  return order.map((f, index) => {
    const cover = makeField(width, height);
    for (let i = 0; i < n; i++) {
      cover.data[i] = (rank[a[i]] > index ? share[i] : 0) + (rank[b[i]] > index ? 1 - share[i] : 0);
    }
    if (index < order.length - 1) keepOwnParts(cover, (i) => hard(i) === f);
    return { color: hexColor(colors[f]), cover };
  });
}

/** Shapes of higher layers that stand clear of this layer's colour do not belong to it. */
function keepOwnParts(cover: Field, own: (i: number) => boolean) {
  const { width, height, data } = cover;
  const parts = components(width, height, (i) => data[i] >= 0.5, true);
  const owned = new Float64Array(parts.areas.length);
  for (let i = 0; i < data.length; i++) if (parts.labels[i] && own(i)) owned[parts.labels[i]]++;
  const drop = parts.areas.map((area, id) => id > 0 && owned[id] < Math.max(4, area * 0.005));
  if (!drop.includes(true)) return;
  const faded = data.slice();
  for (let i = 0; i < data.length; i++) {
    const id = parts.labels[i];
    if (id) {
      if (drop[id]) faded[i] = 0;
      continue;
    }
    if (data[i] === 0) continue;
    const x = i % width;
    for (let dy = -1; dy <= 1 && faded[i] > 0; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const j = i + dy * width + dx;
        if (x + dx < 0 || x + dx >= width || j < 0 || j >= data.length) continue;
        if (drop[parts.labels[j]]) {
          faded[i] = 0;
          break;
        }
      }
    }
  }
  data.set(faded);
}
