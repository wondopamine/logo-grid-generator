/** Artwork to try the tool with. Drawn here from plain geometry, then read back like any other upload. */
import { arcSpan, dist, intersect } from "./geometry";
import type { CircleShape, Pt } from "./types";

export interface Sample {
  id: string;
  name: string;
  note: string;
  svg: string;
}

const SIZE = 1000;

const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">${body}</svg>`;

const circle = (cx: number, cy: number, r: number): CircleShape => ({ id: "", kind: "circle", cx, cy, r });
const xy = (p: Pt) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`;

/** The lens where two circles overlap, starting and ending in a point. */
function lens(a: CircleShape, b: CircleShape): string {
  const [p, q] = intersect(a, b);
  return `M${xy(p)}A${a.r} ${a.r} 0 0 1 ${xy(q)}A${b.r} ${b.r} 0 0 1 ${xy(p)}Z`;
}

/** A leaf from `from` to `to`; `bulge` is the radius of both edges. */
function leaf(from: Pt, to: Pt, bulge: number): string {
  const half = dist(from, to) / 2;
  const reach = Math.sqrt(bulge * bulge - half * half);
  const mx = (from.x + to.x) / 2;
  const my = (from.y + to.y) / 2;
  const nx = -(to.y - from.y) / (2 * half);
  const ny = (to.x - from.x) / (2 * half);
  return lens(circle(mx - nx * reach, my - ny * reach, bulge), circle(mx + nx * reach, my + ny * reach, bulge));
}

function orbit(): string {
  return svg(
    `<mask id="bite"><rect width="${SIZE}" height="${SIZE}" fill="#fff"/><circle cx="672" cy="328" r="126" fill="#000"/></mask>` +
      `<g fill="#17181c"><path mask="url(#bite)" fill-rule="evenodd" d="M500 180a320 320 0 1 1 0 640a320 320 0 1 1 0-640M500 297a203 203 0 1 0 0 406a203 203 0 1 0 0-406"/>` +
      `<circle cx="672" cy="328" r="74"/></g>`,
  );
}

function sprout(): string {
  const node = { x: 500, y: 560 };
  return svg(
    `<g fill="#2b8a4b"><path d="${leaf(node, { x: 790, y: 190 }, 300)}"/><path d="${leaf(node, { x: 270, y: 290 }, 216)}"/>` +
      `<path d="M472 560h56v270h-56Z"/></g>`,
  );
}

function petals(): string {
  const s = 300;
  const tile = (x: number, y: number, falling: boolean, color: string) => {
    const [from, to] = falling
      ? [{ x, y }, { x: x + s, y: y + s }]
      : [{ x, y: y + s }, { x: x + s, y }];
    return `<path fill="${color}" d="${leaf(from, to, s)}"/>`;
  };
  return svg(
    tile(500 - s, 500 - s, true, "#e5533d") +
      tile(500, 500 - s, false, "#3457d5") +
      tile(500 - s, 500, false, "#3457d5") +
      tile(500, 500, true, "#e5533d"),
  );
}

/** A cloud in one pen line, with the slow drift and the missed ending of a real hand. */
function cloudSketch(): string {
  const base = 660;
  const left = circle(305, base - 118, 118);
  const top = circle(470, 405, 186);
  const right = circle(690, base - 152, 152);
  const crossing = (a: CircleShape, b: CircleShape) => intersect(a, b).reduce((hi, p) => (p.y < hi.y ? p : hi));
  const turns: [CircleShape, Pt, Pt][] = [
    [left, { x: left.cx, y: base }, crossing(left, top)],
    [top, crossing(left, top), crossing(top, right)],
    [right, crossing(top, right), { x: right.cx, y: base }],
  ];
  const clean: Pt[] = [];
  for (const [c, from, to] of turns) {
    const start = Math.atan2(from.y - c.cy, from.x - c.cx);
    const span = arcSpan(c, 1, from, to);
    const n = Math.round((span * c.r) / 12);
    for (let i = 0; i < n; i++) clean.push({ x: c.cx + c.r * Math.cos(start + (span * i) / n), y: c.cy + c.r * Math.sin(start + (span * i) / n) });
  }
  for (let x = right.cx; x > left.cx + 16; x -= 12) clean.push({ x, y: base });
  const drift = (i: number, a: number, b: number) => 4 * Math.sin(i / 5.3 + a) + 3 * Math.sin(i / 11.7 + b) + 1.2 * Math.sin(i / 1.9 + a);
  const drawn = clean.map((p, i) => ({ x: p.x + drift(i, 0.4, 2.1), y: p.y + drift(i, 1.7, 0.6) }));
  return svg(
    `<defs><linearGradient id="paper" x2="1" y2="1"><stop stop-color="#f7f4ec"/><stop offset="1" stop-color="#e2dccd"/></linearGradient></defs>` +
      `<rect width="${SIZE}" height="${SIZE}" fill="url(#paper)"/>` +
      `<path d="M${drawn.map(xy).join("L")}" fill="none" stroke="#2d2e36" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`,
  );
}

export const SAMPLES: Sample[] = [
  { id: "cloud", name: "Cloud", note: "Pen sketch", svg: cloudSketch() },
  { id: "orbit", name: "Orbit", note: "Solid logo", svg: orbit() },
  { id: "sprout", name: "Sprout", note: "Solid logo", svg: sprout() },
  { id: "petals", name: "Petals", note: "Two colours", svg: petals() },
];
