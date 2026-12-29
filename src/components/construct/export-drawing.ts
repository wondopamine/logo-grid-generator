import { buildLogoSvg } from "@/lib/construct/export-svg";
import { layerColor } from "@/lib/construct/guide-style";
import { sceneOf } from "@/lib/construct/scene";
import type { Drawing } from "@/lib/construct/store";
import { TraceError } from "@/lib/construct/types";

export type ExportKind = "logo-svg" | "both-svg" | "grid-svg" | "both-png" | "logo-png";

const FULL_PNG = 2000;
const LOGO_PNG = 2048;

export function exportSvg(drawing: Drawing, content: "logo" | "both" | "grid"): string {
  const { model, guides } = sceneOf(drawing);
  const { style } = drawing;
  if (content === "logo" && model.layers.every((layer) => layer.loops.length === 0)) {
    throw new TraceError("There is no logo to export yet. Draw a shape that adds to it first.");
  }
  if (content === "both") return buildLogoSvg({ model, guides, style, content, crop: "artboard" });
  // A colour that only served to stand out on the theme has no place in the finished logo. Any other one is
  // written out as seen, since the tints of several layers depend on the background that is left out here.
  const layers = style.standIn ? model.layers : model.layers.map((layer, i) => ({ ...layer, color: layerColor(layer, style, i) }));
  return buildLogoSvg({
    model: { ...model, layers },
    guides,
    style: { ...style, background: null, logoColor: null },
    content,
    crop: content === "logo" ? "artwork" : "artboard",
  });
}

async function rasterise(svg: string, longSide: number): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = longSide / Math.max(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new TraceError("Your browser is out of memory for the PNG. Export the SVG instead.");
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // The download has to have started before the address goes away.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const baseName = (name: string) => name.replace(/\.[a-z0-9]+$/i, "").trim() || "logo";

/** Returns the name of the saved file. */
export async function saveExport(drawing: Drawing, kind: ExportKind): Promise<string> {
  const [content, type] = kind.split("-") as ["logo" | "both" | "grid", "svg" | "png"];
  const suffix = { logo: "logo", both: "logo-grid", grid: "grid" }[content];
  const name = `${baseName(drawing.upload.name)}-${suffix}.${type}`;
  const svg = exportSvg(drawing, content);
  save(type === "svg" ? new Blob([svg], { type: "image/svg+xml" }) : await rasterise(svg, content === "logo" ? LOGO_PNG : FULL_PNG), name);
  return name;
}
