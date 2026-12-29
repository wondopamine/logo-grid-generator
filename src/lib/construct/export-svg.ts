import { labelBox } from "./guide-labels";
import { guideAttributes, LABEL_FONT, LEADER_SUFFIX, logoAttributes, MAJOR_SUFFIX } from "./guide-style";
import { layerPath, modelBounds, num } from "./path";
import { ARTBOARD, type Box, type GuideItem, type GuideRole, type LogoModel, type PresentationStyle } from "./types";

export type ExportContent = "logo" | "grid" | "both";

export interface ExportInput {
  model: LogoModel;
  guides: GuideItem[];
  style: PresentationStyle;
  content: ExportContent;
  /** "artboard" is the whole 1000 x 1000 sheet, or more where the drawing runs past it; "artwork" crops to the logo. */
  crop: "artboard" | "artwork";
}

/** Layer names as they appear in Illustrator or Figma. */
const GROUP_NAMES: Record<GuideRole, string> = {
  circle: "circles",
  custom: "added-shapes",
  phi: "phi-circles",
  line: "lines",
  center: "centers",
  link: "links",
  axis: "axes",
  extent: "extents",
  diagonal: "diagonals",
  golden: "golden-rectangle",
  spiral: "golden-spiral",
  module: "module-grid",
  label: "labels",
};

/** Room around a cropped logo for circles to run past it, as a share of its longer side. */
const GUIDE_MARGIN = 0.14;

/** Artboard units past the edge of the artboard up to which circles are shown in full. Larger ones would leave the logo tiny. */
const SHEET_ROOM = ARTBOARD * 0.4;
const SHEET_MARGIN = 24;

const escapeXml = (text: string) =>
  text
    // Control characters are not allowed in XML at all, not even escaped.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

function attributes(values: Record<string, string | number | undefined>): string {
  return Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => ` ${name}="${typeof value === "number" ? num(value) : escapeXml(value as string)}"`)
    .join("");
}

function paint(a: { fill: string; fillOpacity: number; stroke: string; strokeWidth: number; strokeOpacity: number; strokeDasharray?: string }) {
  const filled = a.fill !== "none";
  const stroked = a.stroke !== "none";
  return {
    fill: a.fill,
    "fill-opacity": filled && a.fillOpacity < 1 ? a.fillOpacity : undefined,
    stroke: stroked ? a.stroke : undefined,
    "stroke-width": stroked ? a.strokeWidth : undefined,
    "stroke-opacity": stroked && a.strokeOpacity < 1 ? a.strokeOpacity : undefined,
    "stroke-dasharray": stroked ? a.strokeDasharray : undefined,
  };
}

function logoGroup(model: LogoModel, style: PresentationStyle): string {
  const paths = model.layers.map((layer, i) => {
    const look = logoAttributes(layer, style, i);
    return `    <path${attributes({
      id: `logo-layer-${i + 1}`,
      d: layerPath(model, layer),
      ...paint(look),
      "fill-rule": look.fill === "none" ? undefined : "evenodd",
      "stroke-linecap": look.stroke !== "none" ? "round" : undefined,
      "stroke-linejoin": look.stroke !== "none" ? "round" : undefined,
    })}/>`;
  });
  return `  <g id="logo">\n${paths.join("\n")}\n  </g>`;
}

function guideElement(item: GuideItem): string {
  switch (item.type) {
    case "circle":
      return `<circle${attributes({ cx: item.cx, cy: item.cy, r: item.r })}/>`;
    case "line":
      return `<line${attributes({ x1: item.x1, y1: item.y1, x2: item.x2, y2: item.y2 })}/>`;
    case "path":
      return `<path${attributes({ d: item.d })}/>`;
    case "text":
      return `<text${attributes({ x: item.x, y: item.y, "text-anchor": item.anchor })}>${escapeXml(item.text)}</text>`;
  }
}

/** Items that look the same share one group, which keeps the file small and easy to restyle. */
function guideGroup(items: GuideItem[], style: PresentationStyle): string {
  const groups: { name: string; items: GuideItem[] }[] = [];
  for (const item of items) {
    const name =
      GROUP_NAMES[item.role] +
      (item.key.endsWith(MAJOR_SUFFIX) ? "-major" : item.key.endsWith(LEADER_SUFFIX) ? "-leaders" : "");
    const last = groups.at(-1);
    if (last?.name === name) last.items.push(item);
    else groups.push({ name, items: [item] });
  }
  const used = new Map<string, number>();
  const body = groups.map(({ name, items: members }) => {
    const count = (used.get(name) ?? 0) + 1;
    used.set(name, count);
    const look = guideAttributes(members[0].role, style, members[0].key);
    const head = attributes({
      id: count > 1 ? `${name}-${count}` : name,
      ...paint(look),
      ...(look.fontSize && { "font-family": LABEL_FONT, "font-size": look.fontSize }),
    });
    return `    <g${head}>\n${members.map((m) => `      ${guideElement(m)}`).join("\n")}\n    </g>`;
  });
  return `  <g id="construction">\n${body.join("\n")}\n  </g>`;
}

/** The artboard, grown evenly on all sides until the logo and its construction circles are on it whole. */
function sheet(bounds: Box, guides: GuideItem[]): Box {
  const middle = ARTBOARD / 2;
  const past = (x: number, y: number, width: number, height: number) => Math.max(middle - x, middle - y, x + width - middle, y + height - middle) - middle;
  const circles = guides.flatMap((g) => (g.type === "circle" ? [past(g.cx - g.r, g.cy - g.r, 2 * g.r, 2 * g.r)] : []));
  const room = Math.max(past(bounds.x, bounds.y, bounds.width, bounds.height), ...circles.filter((v) => v <= SHEET_ROOM));
  const pad = room > 0 ? Math.ceil(room + SHEET_MARGIN) : 0;
  return { x: -pad, y: -pad, width: ARTBOARD + 2 * pad, height: ARTBOARD + 2 * pad };
}

function frameOf(model: LogoModel, style: PresentationStyle, crop: ExportInput["crop"], guides: GuideItem[]): Box {
  const bounds = modelBounds(model);
  if (crop === "artboard") return sheet(bounds, guides);
  if (bounds.width <= 0 || bounds.height <= 0) return { x: 0, y: 0, width: ARTBOARD, height: ARTBOARD };
  // modelBounds covers drawn lines; a tint or outline look adds its own stroke around filled layers.
  const rim = Math.max(
    0,
    ...model.layers.map((layer, i) => (layer.mode === "fill" ? logoAttributes(layer, style, i).strokeWidth / 2 : 0)),
  );
  const pad = guides.length > 0 ? GUIDE_MARGIN * Math.max(bounds.width, bounds.height) : rim;
  return { x: bounds.x - pad, y: bounds.y - pad, width: bounds.width + pad * 2, height: bounds.height + pad * 2 };
}

/** A crop would slice through labels near its edge; a missing label reads better than half of one. */
function dropCutLabels(guides: GuideItem[], frame: Box): GuideItem[] {
  const cut = new Set<string>();
  for (const item of guides) {
    if (item.type !== "text") continue;
    const box = labelBox(item.x, item.y, item.text, item.anchor);
    const fits =
      box.x >= frame.x &&
      box.y >= frame.y &&
      box.x + box.width <= frame.x + frame.width &&
      box.y + box.height <= frame.y + frame.height;
    if (!fits) cut.add(item.key).add(`${item.key}${LEADER_SUFFIX}`);
  }
  return guides.filter((item) => !cut.has(item.key));
}

/** A standalone, dependency-free SVG document. */
export function buildLogoSvg({ model, guides, style, content, crop }: ExportInput): string {
  // On its own the logo is exported finished, whatever it currently looks like under the grid.
  const logoStyle: PresentationStyle = content === "logo" ? { ...style, look: "solid" } : style;
  const withGuides = content !== "logo" && guides.length > 0;
  const frame = frameOf(model, logoStyle, crop, withGuides ? guides : []);

  const parts: string[] = [];
  if (style.background) {
    parts.push(`  <rect${attributes({ id: "background", ...frame, fill: style.background })}/>`);
  }
  if (content !== "grid" && logoStyle.look !== "hidden" && model.layers.length > 0) parts.push(logoGroup(model, logoStyle));
  if (withGuides) parts.push(guideGroup(crop === "artwork" ? dropCutLabels(guides, frame) : guides, style));

  const root = attributes({
    xmlns: "http://www.w3.org/2000/svg",
    width: frame.width,
    height: frame.height,
    viewBox: [frame.x, frame.y, frame.width, frame.height].map(num).join(" "),
  });
  return `<svg${root}>\n${parts.join("\n")}\n</svg>\n`;
}
