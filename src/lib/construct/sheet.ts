/** A sheet of paper lying on a darker table: finds the sheet and hides the table. */
import { components, nearestSite, type Pixels } from "./raster";

/** Copy of the image in which the paper goes on to the edges, or null when no sheet is lying there. */
export function isolateSheet(pixels: Pixels): Pixels | null {
  const { width, height, data } = pixels;
  const cell = Math.max(1, Math.round(Math.max(width, height) / 350));
  const w = Math.floor(width / cell);
  const h = Math.floor(height / cell);
  const n = w * h;
  const pixelOf = (i: number) => (Math.floor(i / w) * cell + (cell >> 1)) * width + (i % w) * cell + (cell >> 1);
  const tone = (p: number) => 0.3 * data[p * 4] + 0.59 * data[p * 4 + 1] + 0.11 * data[p * 4 + 2];
  const light = Float32Array.from({ length: n }, (_, i) => tone(pixelOf(i)));

  const rim: number[] = [];
  for (let i = 0; i < n; i++) if (i < w || i >= n - w || i % w === 0 || i % w === w - 1) rim.push(light[i]);
  const table = rim.sort((a, b) => a - b)[rim.length >> 1];
  const paper = light.slice().sort()[Math.floor(n * 0.85)];
  if (paper < 120 || paper - table < 60) return null;

  const bright = components(w, h, (i) => light[i] > (table + paper) / 2, false);
  const id = bright.areas.reduce((best, area, k) => (k > 0 && area > (bright.areas[best] || 0) ? k : best), 0);
  const area = bright.areas[id];
  const box = bright.boxes[id];
  if (id === 0 || area < n * 0.15 || area < (box.x1 - box.x0 + 1) * (box.y1 - box.y0 + 1) * 0.55) return null;

  // A light shape in a clean graphic is dead flat; real paper has grain.
  let grainy = 0;
  let checked = 0;
  for (let i = 0; i < n; i++) {
    if (bright.labels[i] !== id) continue;
    const p = pixelOf(i);
    const gap = Math.abs(tone(p) - tone(p + 1 < width * height ? p + 1 : p - 1));
    if (gap > 12) continue;
    checked++;
    if (gap > 0.6) grainy++;
  }
  if (grainy < checked * 0.25) return null;

  // Marks on the paper are gaps in the bright area that do not reach the edge of the photo.
  const gaps = components(w, h, (i) => bright.labels[i] !== id, true);
  const outside = gaps.boxes.map((b) => b.x0 === 0 || b.y0 === 0 || b.x1 === w - 1 || b.y1 === h - 1);
  const onTable = (i: number) => gaps.labels[i] > 0 && outside[gaps.labels[i]];
  const inset = Math.max(2, Math.sqrt(area) * 0.025);
  const toTable = nearestSite(w, h, onTable).dist2;
  const inner = (i: number) => toTable[i] > inset * inset;
  const { site } = nearestSite(w, h, (i) => inner(i) && bright.labels[i] === id);
  if (site[0] < 0) return null;
  const out = data.slice();
  for (let y = 0; y < height; y++) {
    const v = Math.min(h - 1, Math.floor(y / cell));
    for (let x = 0; x < width; x++) {
      const i = v * w + Math.min(w - 1, Math.floor(x / cell));
      if (inner(i)) continue;
      const from = pixelOf(site[i]) * 4;
      const to = (y * width + x) * 4;
      for (let c = 0; c < 4; c++) out[to + c] = data[from + c];
    }
  }
  return { width, height, data: out };
}
