/** Hand-built models used by tests and as ground truth for the fitting stage. */
import { intersect } from "./geometry";
import { PHI, type CircleShape, type LogoModel, type Pt, type Shape } from "./types";

const polar = (p: Pt) => Math.atan2(p.y - 500, p.x - 500);

/** A thick golden ring with a dot biting into it: two loops that share one circle. */
export function ringWithDot(): LogoModel {
  const outer: CircleShape = { id: "outer", kind: "circle", cx: 500, cy: 500, r: 300 };
  const inner: CircleShape = { id: "inner", kind: "circle", cx: 500, cy: 500, r: 300 / PHI };
  const dot: CircleShape = { id: "dot", kind: "circle", cx: 685, cy: 315, r: 300 / PHI ** 2 };
  const [outBefore, outAfter] = intersect(outer, dot).sort((a, b) => polar(a) - polar(b));
  const [inBefore, inAfter] = intersect(inner, dot).sort((a, b) => polar(a) - polar(b));
  return {
    shapes: { outer, inner, dot },
    mirrorX: null,
    pairs: [],
    layers: [
      {
        id: "layer-0",
        color: "#111111",
        mode: "fill",
        strokeWidth: 0,
        loops: [
          {
            id: "rim",
            closed: true,
            segments: [
              { shape: "outer", dir: 1 },
              { shape: "dot", dir: 1 },
            ],
            joints: [
              { kind: "corner", ...outBefore },
              { kind: "corner", ...outAfter },
            ],
          },
          {
            id: "hole",
            closed: true,
            segments: [
              { shape: "inner", dir: -1 },
              { shape: "dot", dir: 1 },
            ],
            joints: [
              { kind: "corner", ...inAfter },
              { kind: "corner", ...inBefore },
            ],
          },
        ],
      },
    ],
  };
}

/** A square with four equal rounded corners: every joint is smooth. */
export function roundedSquare(half = 300, radius = 110): LogoModel {
  const lo = 500 - half;
  const hi = 500 + half;
  const shapes: Record<string, Shape> = {
    // Travel is clockwise on screen, so each normal points outwards.
    top: { id: "top", kind: "line", angle: -Math.PI / 2, offset: -lo },
    right: { id: "right", kind: "line", angle: 0, offset: hi },
    bottom: { id: "bottom", kind: "line", angle: Math.PI / 2, offset: hi },
    left: { id: "left", kind: "line", angle: Math.PI, offset: -lo },
    ne: { id: "ne", kind: "circle", cx: hi - radius, cy: lo + radius, r: radius },
    se: { id: "se", kind: "circle", cx: hi - radius, cy: hi - radius, r: radius },
    sw: { id: "sw", kind: "circle", cx: lo + radius, cy: hi - radius, r: radius },
    nw: { id: "nw", kind: "circle", cx: lo + radius, cy: lo + radius, r: radius },
  };
  const smooth = (x: number, y: number) => ({ kind: "smooth" as const, x, y });
  return {
    shapes,
    mirrorX: null,
    pairs: [],
    layers: [
      {
        id: "layer-0",
        color: "#0090ff",
        mode: "fill",
        strokeWidth: 0,
        loops: [
          {
            id: "rim",
            closed: true,
            segments: ["top", "ne", "right", "se", "bottom", "sw", "left", "nw"].map((shape) => ({ shape, dir: 1 })),
            joints: [
              smooth(hi - radius, lo),
              smooth(hi, lo + radius),
              smooth(hi, hi - radius),
              smooth(hi - radius, hi),
              smooth(lo + radius, hi),
              smooth(lo, hi - radius),
              smooth(lo, lo + radius),
              smooth(lo + radius, lo),
            ],
          },
        ],
      },
    ],
  };
}

/** An S drawn as an even-width line: two tangent arcs turning opposite ways. */
export function lineS(): LogoModel {
  return {
    shapes: {
      upper: { id: "upper", kind: "circle", cx: 500, cy: 350, r: 150 },
      lower: { id: "lower", kind: "circle", cx: 500, cy: 650, r: 150 },
    },
    mirrorX: null,
    pairs: [],
    layers: [
      {
        id: "layer-0",
        color: "#111111",
        mode: "stroke",
        strokeWidth: 40,
        loops: [
          {
            id: "stroke",
            closed: false,
            segments: [
              { shape: "upper", dir: -1 },
              { shape: "lower", dir: 1 },
            ],
            joints: [{ kind: "smooth", x: 500, y: 500 }],
            start: { x: 650, y: 350 },
            end: { x: 350, y: 650 },
          },
        ],
      },
    ],
  };
}
