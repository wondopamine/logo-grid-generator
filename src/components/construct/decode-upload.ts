import type { Upload } from "@/lib/construct/store";
import { TraceError } from "@/lib/construct/types";

const MAX_BYTES = 30 * 1024 * 1024;
const MAX_SIDE = 2000;
const VECTOR_SIDE = 1400;

export const ACCEPT = ".png,.jpg,.jpeg,.webp,.gif,.svg,image/png,image/jpeg,image/webp,image/gif,image/svg+xml";

class UploadError extends TraceError {}

const extension = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? "";

async function looksLikeHeic(file: File): Promise<boolean> {
  if (/heic|heif/.test(file.type) || /^hei[cf]$/.test(extension(file.name))) return true;
  const head = new TextDecoder("latin1").decode(await file.slice(4, 12).arrayBuffer());
  return /^ftyp(heic|heix|hevc|mif1|msf1)/.test(head);
}

async function looksLikeSvg(file: File): Promise<boolean> {
  if (file.type === "image/svg+xml" || extension(file.name) === "svg") return true;
  if (file.type.startsWith("image/")) return false;
  return /<svg[\s>]/i.test(await file.slice(0, 2048).text());
}

function refuse(file: File): UploadError {
  switch (extension(file.name)) {
    case "pdf":
    case "ai":
    case "eps":
      return new UploadError("That is a print file, which browsers can't read. Export the logo as SVG or PNG and drop that here.");
    case "psd":
    case "fig":
    case "sketch":
    case "xd":
      return new UploadError("That is a design project file. Export the logo as SVG or PNG and drop that here.");
    default:
      return new UploadError(`"${file.name}" isn't an image this tool can read. Use a PNG, JPG, WebP, GIF or SVG.`);
  }
}

/** A length attribute in pixels, or null when it is missing or relative to a page that isn't there. */
function pixels(value: string | null): number | null {
  const match = /^\s*([\d.]+)\s*(px|pt|pc|mm|cm|in)?\s*$/.exec(value ?? "");
  const length = match ? Number(match[1]) : 0;
  return length > 0 ? length : null;
}

/** Gives the drawing an explicit size, which browsers need before they will rasterise it. */
function sizedSvg(source: string): { markup: string; width: number; height: number } {
  const doc = new DOMParser().parseFromString(source, "image/svg+xml");
  const root = doc.documentElement;
  if (doc.querySelector("parsererror") || root.localName !== "svg") {
    throw new UploadError("This SVG is damaged and can't be opened. Export it again and retry.");
  }
  const box = (root.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  const hasBox = box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0;
  // 300 x 150 is what browsers fall back to for an SVG that states no size at all.
  const w = hasBox ? box[2] : (pixels(root.getAttribute("width")) ?? 300);
  const h = hasBox ? box[3] : (pixels(root.getAttribute("height")) ?? 150);
  if (!hasBox) root.setAttribute("viewBox", `0 0 ${w} ${h}`);
  const scale = VECTOR_SIDE / Math.max(w, h);
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  root.removeAttribute("preserveAspectRatio");
  return { markup: new XMLSerializer().serializeToString(doc), width, height };
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("image failed to load"));
    image.src = url;
  });
}

function draw(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new UploadError("Your browser is out of memory for images. Close some tabs and retry.");
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, width, height);
  return canvas;
}

async function drawSvg(source: string): Promise<HTMLCanvasElement> {
  const { markup, width, height } = sizedSvg(source);
  const url = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml" }));
  try {
    return draw(await loadImage(url), width, height);
  } catch (error) {
    if (error instanceof UploadError) throw error;
    throw new UploadError("This SVG can't be drawn by the browser. Export it as PNG and drop that here.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function drawBitmap(file: File): Promise<HTMLCanvasElement> {
  // Applies the rotation phones store next to the pixels.
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = draw(bitmap, Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  bitmap.close();
  return canvas;
}

async function finish(canvas: HTMLCanvasElement, name: string): Promise<Upload> {
  let image: ImageData;
  try {
    image = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    throw new UploadError("This SVG pulls in outside files, so the browser won't let it be read. Export it as PNG and drop that here.");
  }
  // The same pixels the tracer sees go beneath the drawing, so both always line up.
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
  if (!blob) throw new UploadError("Your browser is out of memory for images. Close some tabs and retry.");
  return { name, image: { width: image.width, height: image.height, data: image.data }, url: URL.createObjectURL(blob) };
}

export async function decodeSvg(source: string, name: string): Promise<Upload> {
  return finish(await drawSvg(source), name);
}

export async function decodeUpload(file: File): Promise<Upload> {
  if (file.size === 0) throw new UploadError(`"${file.name}" is empty.`);
  if (file.size > MAX_BYTES) {
    throw new UploadError(`That file is ${Math.round(file.size / 1024 / 1024)} MB. Use an image under ${MAX_BYTES / 1024 / 1024} MB.`);
  }
  if (await looksLikeSvg(file)) return decodeSvg(await file.text(), file.name);
  let canvas: HTMLCanvasElement;
  try {
    canvas = await drawBitmap(file);
  } catch (error) {
    if (error instanceof UploadError) throw error;
    if (await looksLikeHeic(file)) {
      throw new UploadError(
        "This is an iPhone HEIC photo, which this browser can't open. Take a screenshot of it, or share it as a JPG, and drop that here.",
      );
    }
    if (/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      throw new UploadError(`"${file.name}" is damaged and can't be opened. Export it again and retry.`);
    }
    throw refuse(file);
  }
  return finish(canvas, file.name);
}
