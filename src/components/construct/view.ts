import { fromLocal } from "@/lib/construct/added";
import type { AddedRect } from "@/lib/construct/combine";
import { clamp } from "@/lib/construct/geometry";
import { ARTBOARD, type Pt } from "@/lib/construct/types";

export interface Size {
  width: number;
  height: number;
}

/** The artboard point in the middle of the canvas, and how many screen pixels one unit takes. */
export interface View {
  x: number;
  y: number;
  zoom: number;
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 40;
const EDGE = 16;
/** Height the floating toolbars take when they sit below the artboard instead of beside it. */
const TOOLBAR = 60;
/** On a small canvas the empty margin of the artboard may run under the toolbars, so the logo stays large. */
const SMALL = 520;
const SMALL_SPAN = 780;

export function fitView({ width, height }: Size): View {
  const beside = width - height > 2 * 230;
  const top = beside ? EDGE : TOOLBAR;
  const bottom = beside ? EDGE : TOOLBAR;
  const span = Math.min(width, height) < SMALL ? SMALL_SPAN : ARTBOARD;
  const zoom = clamp(Math.min(width - EDGE * 2, height - top - bottom) / span, MIN_ZOOM, MAX_ZOOM);
  return { x: ARTBOARD / 2, y: ARTBOARD / 2 + (bottom - top) / 2 / zoom, zoom };
}

export const actualSize = (): View => ({ x: ARTBOARD / 2, y: ARTBOARD / 2, zoom: 1 });

export const toArt = (view: View, size: Size, p: Pt): Pt => ({
  x: view.x + (p.x - size.width / 2) / view.zoom,
  y: view.y + (p.y - size.height / 2) / view.zoom,
});

export const toScreen = (view: View, size: Size, p: Pt): Pt => ({
  x: (p.x - view.x) * view.zoom + size.width / 2,
  y: (p.y - view.y) * view.zoom + size.height / 2,
});

/** Screen pixels between a rectangle and the handle that turns it. */
const TURN_ARM = 28;

/** Where that handle is, on the artboard. */
export const turnHandle = (rect: AddedRect, zoom: number): Pt => fromLocal(rect, { x: 0, y: -rect.height / 2 - TURN_ARM / zoom });

/** The view in which artboard point `art` sits at screen position `p`. */
export function viewWith(size: Size, art: Pt, p: Pt, zoom: number): View {
  const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  return { x: art.x - (p.x - size.width / 2) / z, y: art.y - (p.y - size.height / 2) / z, zoom: z };
}

export const zoomAt = (view: View, size: Size, p: Pt, factor: number): View =>
  viewWith(size, toArt(view, size, p), p, view.zoom * factor);

export const viewBox = (view: View, size: Size): string =>
  [view.x - size.width / 2 / view.zoom, view.y - size.height / 2 / view.zoom, size.width / view.zoom, size.height / view.zoom].join(" ");
