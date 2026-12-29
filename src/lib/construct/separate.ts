/** Upload -> ink on nothing: decides what the background is and lifts the artwork off it. */
import { separateFlat, type FlatBackground, type InkLayer } from "./flat-ink";
import { separatePaper } from "./paper-ink";
import { shrinkImage, type Pixels } from "./raster";
import { isolateSheet } from "./sheet";
import { TraceError, type Box, type RasterImage } from "./types";

export interface Separated {
  layers: InkLayer[];
  /** Cover pixel (u, v) starts at upload pixel (x0 + u * step, y0 + v * step). */
  x0: number;
  y0: number;
  step: number;
  /** The background is a photographed surface rather than a flat colour. */
  photo: boolean;
}

const NOTHING = "We couldn't find a logo or drawing in this image. Try one with a clear shape on a plain background.";
const TOO_BUSY =
  "This looks like a photo with lots going on. Try a logo on a plain background, or a pen sketch on blank paper.";
const TOO_SMALL = "This image is too small to trace. Try one at least 32 pixels wide.";

/** Longest side of the image that is analysed. Larger uploads are averaged down first. */
const WORK_SIZE = 1400;

export function separate(image: RasterImage): Separated {
  const { width, height } = image;
  if (Math.min(width, height) < 8) throw new TraceError(TOO_SMALL);
  const whole = { x: 0, y: 0, width, height };
  const step = Math.max(1, Math.max(width, height) / WORK_SIZE);
  const first = lift(shrinkImage(image, whole, step));
  const { crop } = first;
  const side = Math.max(crop.width, crop.height);

  // A small drawing in a large photo: look again, closer.
  if (step > 1 && side < WORK_SIZE * (first.photo ? 0.35 : 0.5)) {
    const pad = first.photo ? side * 0.4 : 4;
    const x0 = Math.max(0, Math.floor((crop.x - pad) * step));
    const y0 = Math.max(0, Math.floor((crop.y - pad) * step));
    const closer = {
      x: x0,
      y: y0,
      width: Math.min(width, Math.ceil((crop.x + crop.width + pad) * step)) - x0,
      height: Math.min(height, Math.ceil((crop.y + crop.height + pad) * step)) - y0,
    };
    const fine = Math.max(1, Math.max(closer.width, closer.height) / WORK_SIZE);
    const second = lift(shrinkImage(image, closer, fine), first);
    return {
      layers: second.layers,
      photo: first.photo,
      x0: x0 + second.crop.x * fine,
      y0: y0 + second.crop.y * fine,
      step: fine,
    };
  }
  return { layers: first.layers, photo: first.photo, x0: crop.x * step, y0: crop.y * step, step };
}

interface Lifted {
  layers: InkLayer[];
  crop: Box;
  photo: boolean;
  background: FlatBackground | null;
}

function lift(pixels: Pixels, known?: Lifted): Lifted {
  const sheet = known ? null : isolateSheet(pixels);
  if (sheet) {
    const ink = separatePaper(sheet);
    if (typeof ink !== "string") return { layers: [ink], crop: ink.crop, photo: true, background: null };
  }
  const background = known ? known.background : findBackground(pixels);
  if (background) {
    const ink = separateFlat(pixels, background);
    if (!ink) throw new TraceError(NOTHING);
    return { ...ink, photo: false, background };
  }
  const ink = separatePaper(pixels);
  if (ink === "empty") throw new TraceError(NOTHING);
  if (ink === "busy" || isClutter(ink.cover.data, pixels.width * pixels.height)) throw new TraceError(TOO_BUSY);
  return { layers: [ink], crop: ink.crop, photo: true, background };
}

/** The flat colour (or transparency) behind the artwork; null for paper and other uneven surfaces. */
function findBackground({ width, height, data }: Pixels): FlatBackground | null {
  const n = width * height;
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 13) clear++;
  if (clear > n * 0.01) return { color: [0, 0, 0, 0], noise: 6 };

  const rim: number[] = [];
  const depth = Math.max(1, Math.round(Math.min(width, height) * 0.015));
  for (let y = 0; y < height; y++) {
    const full = y < depth || y >= height - depth;
    for (let x = 0; x < width; x++) {
      if (full || x < depth || x >= width - depth) rim.push(y * width + x);
      else x = width - depth - 1;
    }
  }
  // The most common rim colour, so artwork that touches the rim does not disturb it.
  const tally = new Map<number, number>();
  const bin = (i: number) => ((data[i * 4] >> 4) << 8) | ((data[i * 4 + 1] >> 4) << 4) | (data[i * 4 + 2] >> 4);
  for (const i of rim) tally.set(bin(i), (tally.get(bin(i)) ?? 0) + 1);
  const [top] = [...tally].reduce((a, b) => (b[1] > a[1] ? b : a));
  const color: FlatBackground["color"] = [0, 0, 0, 255];
  const members = rim.filter((i) => bin(i) === top);
  for (let c = 0; c < 3; c++) {
    const values = members.map((i) => data[i * 4 + c]).sort((a, b) => a - b);
    color[c] = values[values.length >> 1];
  }
  const off = (i: number) =>
    Math.max(Math.abs(data[i * 4] - color[0]), Math.abs(data[i * 4 + 1] - color[1]), Math.abs(data[i * 4 + 2] - color[2]));
  const gaps = rim.map(off).sort((a, b) => a - b);
  if (gaps[Math.floor(gaps.length * 0.6)] > 6) return null;

  // Flat areas of a graphic are dead flat; paper has texture everywhere.
  let calm = 0;
  let textured = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width - 1; x += 2) {
      const i = y * width + x;
      const gap = off(i);
      if (gap > 40) continue;
      if (gap > 1.5 && Math.abs(off(i + 1) - gap) > 0.7) textured++;
      else calm++;
    }
  }
  if (textured > calm * 0.45) return null;
  const exact = gaps[Math.floor(gaps.length * 0.55)] < 0.5 && textured < calm * 0.002;
  return { color, noise: exact ? 6 : 11 };
}

/** Ink all over the picture, or mostly half-tones, is a photograph and not a drawing. */
function isClutter(cover: Float32Array, pictureArea: number): boolean {
  let ink = 0;
  let soft = 0;
  for (const v of cover) {
    if (v > 0.5) ink++;
    if (v > 0.15 && v < 0.85) soft++;
  }
  return ink > pictureArea * 0.9 || (soft > ink * 1.2 && soft > cover.length * 0.25);
}
