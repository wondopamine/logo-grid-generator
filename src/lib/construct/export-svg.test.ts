import { describe, expect, it } from "vitest";

import { buildLogoSvg, type ExportInput } from "./export-svg";
import { lineS, ringWithDot, roundedSquare } from "./fixtures";
import { guideAttributes } from "./guide-style";
import { buildGuides, DEFAULT_GUIDES } from "./guides";
import { layerPath, modelBounds } from "./path";
import type { GuideItem, GuideSettings, LogoModel, PresentationStyle } from "./types";

interface Node {
  tag: string;
  attributes: Record<string, string>;
  children: Node[];
  text: string;
}

const unescape = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

/** Strict enough to reject anything an XML parser would: bad nesting, stray markup, duplicate or unquoted attributes. */
function parseXml(source: string): Node {
  const root: Node = { tag: "", attributes: {}, children: [], text: "" };
  const stack = [root];
  const token = /<(\/?)([a-z][\w:-]*)((?:\s+[a-z][\w:-]*="[^"<]*")*)\s*(\/?)>|([^<]+)/gi;
  let at = 0;
  for (let m = token.exec(source); m; m = token.exec(source)) {
    if (m.index !== at) throw new Error(`Unexpected markup at ${at}: ${source.slice(at, at + 40)}`);
    at = token.lastIndex;
    const top = stack[stack.length - 1];
    if (/&(?!(?:amp|lt|gt|quot);)/.test(m[0])) throw new Error(`Bare ampersand: ${m[0]}`);
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(m[0])) throw new Error("Control character");
    if (m[5] !== undefined) {
      top.text += unescape(m[5]);
    } else if (m[1]) {
      if (stack.pop()!.tag !== m[2]) throw new Error(`Mismatched </${m[2]}>`);
    } else {
      const attributes: Record<string, string> = {};
      for (const [, name, value] of m[3].matchAll(/([\w:-]+)="([^"]*)"/g)) {
        if (name in attributes) throw new Error(`Duplicate ${name}`);
        attributes[name] = unescape(value);
      }
      const node: Node = { tag: m[2], attributes, children: [], text: "" };
      top.children.push(node);
      if (!m[4]) stack.push(node);
    }
  }
  if (at !== source.length || stack.length !== 1 || root.children.length !== 1) throw new Error("Unbalanced document");
  return root.children[0];
}

const all = (node: Node): Node[] => [node, ...node.children.flatMap(all)];
const byId = (node: Node, id: string) => all(node).find((n) => n.attributes.id === id);

const STYLE: PresentationStyle = {
  background: null,
  gridColor: "#bdee63",
  logoColor: null,
  look: "solid",
  lineWidth: 1.25,
  gridOpacity: 0.9,
};
const EVERYTHING: GuideSettings = {
  ...DEFAULT_GUIDES,
  links: true,
  diagonals: true,
  goldenRect: true,
  goldenSpiral: true,
  phiCircles: true,
  modules: true,
};

const guidesFor = (model: LogoModel, settings: GuideSettings = EVERYTHING) =>
  buildGuides({
    model,
    settings,
    custom: [{ id: "mine", cx: 320, cy: 300, r: 70 }],
    hidden: new Set(),
    proportions: { system: "none", strength: 1, halfSteps: false, divisions: 24 },
    report: { unit: 0, labels: { outer: "φ³" }, placed: {}, onScale: 0, centred: 0, total: 0 },
  });

const render = (model: LogoModel, input: Partial<Omit<ExportInput, "style">> & { style?: Partial<PresentationStyle> } = {}) =>
  parseXml(
    buildLogoSvg({
      model,
      guides: guidesFor(model),
      content: "both",
      crop: "artboard",
      ...input,
      style: { ...STYLE, ...input.style },
    }),
  );

const viewBox = (svg: Node) => svg.attributes.viewBox.split(" ").map(Number);

describe("the sheet", () => {
  const circle = (cx: number, r: number): GuideItem => ({ type: "circle", key: `${cx} ${r}`, role: "circle", cx, cy: 500, r });

  it("is the artboard while everything fits on it", () => {
    expect(viewBox(render(ringWithDot(), { guides: [circle(500, 480)] }))).toEqual([0, 0, 1000, 1000]);
  });

  it("grows evenly until circles that run past the artboard are whole", () => {
    const [x, y, width, height] = viewBox(render(ringWithDot(), { guides: [circle(500, 480), circle(900, 260)] }));
    expect(x).toBeLessThan(0);
    expect(x + width).toBeGreaterThan(1160);
    expect([x, width]).toEqual([y, height]);
    expect(x + width / 2).toBe(500);
  });

  it("does not shrink the logo for the sake of an enormous circle", () => {
    expect(viewBox(render(ringWithDot(), { guides: [circle(2000, 1700)] }))).toEqual([0, 0, 1000, 1000]);
  });

  it("covers a logo that was drawn past the artboard", () => {
    const model = roundedSquare();
    const far: LogoModel = {
      ...model,
      shapes: { big: { id: "big", kind: "circle", cx: 1000, cy: 500, r: 200 } },
      layers: [{ ...model.layers[0], loops: [{ id: "a", closed: true, segments: [{ shape: "big", dir: 1 }], joints: [] }] }],
    };
    const [x, , width] = viewBox(render(far, { guides: [] }));
    expect(x + width).toBeGreaterThan(1200);
  });
});

describe("document", () => {
  it.each([
    ["ring", ringWithDot()],
    ["rounded square", roundedSquare()],
    ["S line", lineS()],
  ])("%s: well-formed, one root, unique ids, no broken numbers", (_, model) => {
    for (const content of ["logo", "grid", "both"] as const) {
      for (const crop of ["artboard", "artwork"] as const) {
        const svg = render(model, { content, crop });
        expect(svg.tag).toBe("svg");
        expect(svg.attributes.xmlns).toBe("http://www.w3.org/2000/svg");
        const ids = all(svg).flatMap((n) => n.attributes.id ?? []);
        expect(new Set(ids).size).toBe(ids.length);
        for (const n of all(svg)) for (const v of Object.values(n.attributes)) expect(v).not.toMatch(/NaN|Infinity|undefined|null/);
      }
    }
  });

  it("names its layers for a vector editor", () => {
    const svg = render(ringWithDot());
    expect(svg.children.map((n) => n.attributes.id)).toEqual(["logo", "construction"]);
    for (const id of ["circles", "extents", "module-grid", "module-grid-major", "golden-rectangle", "golden-spiral", "labels"]) {
      expect(byId(svg, id), id).toBeDefined();
    }
  });

  it("draws every guide once, with the look the canvas uses", () => {
    const guides = guidesFor(roundedSquare());
    const construction = byId(render(roundedSquare(), { guides }), "construction")!;
    expect(construction.children.flatMap((g) => g.children)).toHaveLength(guides.length);
    const look = guideAttributes("axis", STYLE);
    expect(byId(construction, "axes")!.attributes).toMatchObject({
      stroke: "#bdee63",
      "stroke-width": String(look.strokeWidth),
      "stroke-dasharray": look.strokeDasharray,
      fill: "none",
    });
    expect(byId(construction, "labels")!.attributes).toMatchObject({ fill: "#bdee63", "font-size": "14" });
  });

  it("keeps ids unique when roles are interleaved", () => {
    const line = (key: string, role: GuideItem["role"]): GuideItem => ({ type: "line", key, role, x1: 0, y1: 0, x2: 9, y2: 9 });
    const svg = render(ringWithDot(), { guides: [line("a", "line"), line("b", "axis"), line("c", "line")] });
    expect(byId(svg, "construction")!.children.map((g) => g.attributes.id)).toEqual(["lines", "axes", "lines-2"]);
  });

  it("escapes text and colours", () => {
    const text = `<b> "R&D" \u0007 φ³`;
    const guides: GuideItem[] = [{ type: "text", key: "t", role: "label", x: 500, y: 500, text, anchor: "middle" }];
    const svg = render(ringWithDot(), { guides, style: { gridColor: `"/><script>` } });
    expect(all(svg).find((n) => n.tag === "text")!.text).toBe(`<b> "R&D"  φ³`);
    expect(all(svg).some((n) => n.tag === "script")).toBe(false);
  });
});

describe("logo", () => {
  const paths = (svg: Node) => byId(svg, "logo")?.children ?? [];

  it("is true arcs, even-odd, in the upload's colours", () => {
    const model = ringWithDot();
    const [path] = paths(render(model, { content: "logo" }));
    expect(path.attributes).toEqual({
      id: "logo-layer-1",
      d: layerPath(model, model.layers[0]),
      fill: "#111111",
      "fill-rule": "evenodd",
    });
    expect(path.attributes.d).toMatch(/^[MLAZ\d\s.-]+$/);
  });

  it("draws line logos with round ends at their own width", () => {
    const [path] = paths(render(lineS(), { content: "logo" }));
    expect(path.attributes).toMatchObject({
      fill: "none",
      stroke: "#111111",
      "stroke-width": "40",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
  });

  it("follows the look when drawn with the grid", () => {
    const look = (value: PresentationStyle["look"]) => paths(render(ringWithDot(), { style: { look: value } }))[0]?.attributes;
    expect(look("solid")).not.toHaveProperty("stroke");
    expect(Number(look("tint")["fill-opacity"])).toBeLessThan(0.3);
    expect(look("tint").stroke).toBe("#111111");
    expect(look("outline").fill).toBe("none");
    expect(look("hidden")).toBeUndefined();
  });

  it("is the finished logo when exported alone, whatever the canvas shows", () => {
    const solid = render(ringWithDot(), { content: "logo" });
    for (const look of ["tint", "outline", "hidden"] as const) {
      expect(render(ringWithDot(), { content: "logo", style: { look } })).toEqual(solid);
    }
    expect(byId(solid, "construction")).toBeUndefined();
  });

  it("is left out of a grid-only export", () => {
    const svg = render(ringWithDot(), { content: "grid" });
    expect(byId(svg, "logo")).toBeUndefined();
    expect(byId(svg, "construction")).toBeDefined();
  });

  it("keeps stacked layers apart when recoloured", () => {
    const model = ringWithDot();
    model.layers.push({ ...model.layers[0], id: "layer-1", color: "#ff0000" });
    const fills = paths(render(model, { content: "logo", style: { logoColor: "#ffffff", background: "#0d1117" } })).map((p) => p.attributes.fill);
    expect(fills[0]).toBe("#ffffff");
    expect(fills[1]).toMatch(/^#[0-9a-f]{6}$/);
    expect(fills[1]).not.toBe("#ffffff");
  });
});

describe("frame", () => {
  it("is the artboard, or the artwork with its stroke width", () => {
    expect(viewBox(render(lineS()))).toEqual([0, 0, 1000, 1000]);
    const b = modelBounds(lineS());
    const cropped = render(lineS(), { content: "logo", crop: "artwork" });
    [b.x, b.y, b.width, b.height].forEach((v, i) => expect(viewBox(cropped)[i]).toBeCloseTo(v, 2));
    // 300 + 40 wide: the half stroke on either side is inside the frame.
    expect(viewBox(cropped)[2]).toBeCloseTo(340, 2);
    expect(cropped.attributes).toMatchObject({ width: "340", height: "640" });
  });

  it("makes room for the outline a look adds", () => {
    const [x, , width] = viewBox(render(roundedSquare(), { guides: [], crop: "artwork", style: { look: "outline", lineWidth: 2 } }));
    expect([x, width]).toEqual([198, 604]);
  });

  it("leaves a margin for the grid and drops labels the crop would cut", () => {
    const guides = guidesFor(ringWithDot());
    const svg = render(ringWithDot(), { guides, crop: "artwork" });
    const [x, y, width, height] = viewBox(svg);
    expect(width).toBeGreaterThan(600 * 1.15);
    expect(width).toBeLessThan(800);
    const far: GuideItem = { type: "text", key: "label:far", role: "label", x: x + 4, y: y + 40, text: "1234", anchor: "middle" };
    const labels = byId(render(ringWithDot(), { guides: [...guides, far], crop: "artwork" }), "labels")!.children;
    expect(labels.map((t) => t.text)).not.toContain("1234");
    expect(labels.length).toBeGreaterThan(0);
    for (const t of labels) {
      expect(Number(t.attributes.x)).toBeGreaterThan(x);
      expect(Number(t.attributes.y)).toBeLessThan(y + height);
    }
  });

  it("paints a background only when one is set, over the whole frame", () => {
    expect(byId(render(ringWithDot()), "background")).toBeUndefined();
    const svg = render(ringWithDot(), { crop: "artwork", style: { background: "#0d1117" } });
    const { x, y, width, height, fill } = svg.children[0].attributes;
    expect([x, y, width, height].join(" ")).toBe(svg.attributes.viewBox);
    expect(fill).toBe("#0d1117");
  });

  it("falls back to the artboard for an empty model", () => {
    const empty: LogoModel = { shapes: {}, layers: [], mirrorX: null, pairs: [] };
    expect(viewBox(render(empty, { guides: [], crop: "artwork" }))).toEqual([0, 0, 1000, 1000]);
  });
});
