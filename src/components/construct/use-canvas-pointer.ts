"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";

import { dist } from "@/lib/construct/geometry";
import { hitShapes, type HitPart } from "@/lib/construct/hit-test";
import { snapRadius } from "@/lib/construct/proportions";
import type { Scene } from "@/lib/construct/scene";
import { findCircle, useStudio, type Drawing } from "@/lib/construct/store";
import { ARTBOARD, ARTWORK_SIZE, type Pt, type Shape, type ShapePatch } from "@/lib/construct/types";

import { toArt, viewWith, type Size, type View } from "./view";

/** Screen pixels. */
const REACH = { mouse: 7, touch: 20 };
/** A finger this close to a shape drags it at once. Further out it pans, and a tap still selects. */
const FIRM_TOUCH = 10;
const CENTER_REACH = { mouse: 11, touch: 22 };
const MOVE_ZONE = 60;
const DRAG_START = { mouse: 3, touch: 8 };
const MAGNET = 14;
const MIN_RADIUS = 2;

export interface DragInfo {
  id: string;
  part: HitPart;
  /** Where the pointer is, in screen pixels. */
  at: Pt;
  resisting: boolean;
  snapped: boolean;
}

type Session =
  | { kind: "pan"; from: Pt; view: View; moved: boolean; region: string | null; tap: string | null }
  | { kind: "shape"; from: Pt; art: Pt; shape: Shape; part: HitPart; again: string | null; moved: boolean }
  | { kind: "pinch"; art: Pt; gap: number; zoom: number };

interface Grab {
  id: string;
  part: HitPart;
  /** Screen pixels between the pointer and the shape. */
  distance: number;
  /** The shape a plain click moves on to when several lie under the pointer. */
  next: string | null;
}

const resizeCursors = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"];
const cursorAlong = (angle: number) => resizeCursors[((Math.round(angle / (Math.PI / 4)) % 4) + 4) % 4];

function findShape(drawing: Drawing, id: string): Shape | null {
  return findCircle(drawing, id) ?? drawing.run.model.shapes[id] ?? null;
}

/** What the pointer would take hold of at `p`. */
function grabAt(drawing: Drawing, scene: Scene, selection: string | null, p: Pt, zoom: number, touch: boolean): Grab | null {
  const pointer = touch ? "touch" : "mouse";
  const visible = drawing.custom.filter((c) => !drawing.hidden.has(c.id));
  const selected = selection ? findCircle(drawing, selection) : null;
  const extra = [...visible.map((c) => ({ ...c, kind: "circle" as const })), ...(selected ? [selected] : [])];
  const fromSelected = selected ? dist(p, { x: selected.cx, y: selected.cy }) * zoom : Infinity;

  if (selected && fromSelected <= Math.min(CENTER_REACH[pointer], selected.r * zoom * 0.5)) {
    return { id: selected.id, part: "center", distance: fromSelected, next: null };
  }
  const hits = hitShapes(p, scene.model, scene.guides, extra, REACH[pointer] / zoom);
  if (hits.length > 0) {
    const held = hits.findIndex((h) => h.id === selection);
    const hit = hits[Math.max(0, held)];
    const next = held >= 0 && hits.length > 1 ? hits[(held + 1) % hits.length].id : null;
    return { id: hit.id, part: hit.part, distance: hit.distance * zoom, next };
  }
  if (selected && fromSelected <= Math.min(MOVE_ZONE, selected.r * zoom * 0.6)) {
    return { id: selected.id, part: "center", distance: fromSelected, next: null };
  }
  const drawn = scene.guides.flatMap((item) =>
    item.type === "circle" && item.shapeId ? [{ id: item.shapeId, d: dist(p, { x: item.cx, y: item.cy }) * zoom }] : [],
  );
  const cross = drawn.filter((c) => c.d <= CENTER_REACH[pointer]).sort((a, b) => a.d - b.d)[0];
  return cross ? { id: cross.id, part: "center", distance: cross.d, next: null } : null;
}

/** Pull `value` onto `target` when it is within reach of the magnet. */
const magnet = (value: number, target: number, reach: number) => (Math.abs(target - value) <= reach ? target : value);

/** Where the drag wants the shape to be, with the active proportion system pulling on it. */
function aim(
  drawing: Drawing,
  { shape, part, art }: Extract<Session, { kind: "shape" }>,
  p: Pt,
  zoom: number,
  keys: { free: boolean; straight: boolean },
): { patch: ShapePatch; snapped: boolean } {
  const { options, report } = drawing.run;
  const { system, divisions } = options.proportions;
  const reach = keys.free ? 0 : MAGNET / zoom;
  if (shape.kind === "line") {
    const along = (p.x - art.x) * Math.cos(shape.angle) + (p.y - art.y) * Math.sin(shape.angle);
    return { patch: { offset: shape.offset + along }, snapped: false };
  }
  const center = { x: shape.cx, y: shape.cy };
  if (part === "rim") {
    const r = Math.max(MIN_RADIUS, shape.r + dist(p, center) - dist(art, center));
    if (system === "none" || !(report.unit > 0) || keys.free) return { patch: { r }, snapped: false };
    const pulled = magnet(r, snapRadius(r, options.proportions, report.unit), reach);
    return { patch: { r: pulled }, snapped: pulled !== r };
  }
  let dx = p.x - art.x;
  let dy = p.y - art.y;
  if (keys.straight) {
    if (Math.abs(dx) > Math.abs(dy)) dy = 0;
    else dx = 0;
  }
  let cx = shape.cx + dx;
  let cy = shape.cy + dy;
  if (system !== "grid" || keys.free) return { patch: { cx, cy }, snapped: false };
  const cell = ARTWORK_SIZE / divisions;
  const onGrid = (v: number) => ARTBOARD / 2 + Math.round((v - ARTBOARD / 2) / cell) * cell;
  const [gx, gy] = [magnet(cx, onGrid(cx), reach), magnet(cy, onGrid(cy), reach)];
  const snapped = gx !== cx && gy !== cy;
  [cx, cy] = [gx, gy];
  return { patch: { cx, cy }, snapped };
}

export function useCanvasPointer({
  size,
  view,
  setView,
  scene,
  panning,
}: {
  size: Size;
  view: View;
  setView: (view: View) => void;
  scene: Scene | null;
  /** The space bar is down. */
  panning: boolean;
}) {
  const [drag, setDrag] = useState<DragInfo | null>(null);
  const [cursor, setCursor] = useState<string>("default");
  const session = useRef<Session | null>(null);
  const touches = useRef(new Map<number, Pt>());

  const local = (event: PointerEvent<SVGSVGElement>): Pt => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  const cursorFor = (part: HitPart, shape: Shape | null, p: Pt) => {
    if (part === "center") return "move";
    if (shape?.kind === "line") return cursorAlong(shape.angle);
    return shape ? cursorAlong(Math.atan2(p.y - shape.cy, p.x - shape.cx)) : "default";
  };

  const release = useCallback(() => {
    if (session.current?.kind === "shape" && session.current.moved) useStudio.getState().cancelGesture();
    session.current = null;
    setDrag(null);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || session.current?.kind !== "shape") return;
      // Heard first and marked as used, so that it does not also clear the selection.
      event.preventDefault();
      release();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [release]);

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    const at = local(event);
    const touch = event.pointerType === "touch";
    event.currentTarget.setPointerCapture(event.pointerId);
    if (touch) {
      touches.current.set(event.pointerId, at);
      if (touches.current.size === 2) {
        release();
        const [a, b] = [...touches.current.values()];
        const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        session.current = { kind: "pinch", art: toArt(view, size, middle), gap: Math.max(1, dist(a, b)), zoom: view.zoom };
        return;
      }
      if (touches.current.size > 2) return;
    }
    if (event.button > 1) return;
    const { drawing, selection, tool, select } = useStudio.getState();
    const art = toArt(view, size, at);
    const region = tool === "regions" ? ((event.target as Element).getAttribute("data-region") ?? null) : null;
    const pan = panning || event.button === 1 || tool === "regions";
    const grab = !pan && drawing && scene ? grabAt(drawing, scene, selection, art, view.zoom, touch) : null;
    const shape = grab && drawing ? findShape(drawing, grab.id) : null;
    const vague = touch && grab !== null && grab.id !== selection && grab.distance > FIRM_TOUCH;
    if (!grab || !shape || vague) {
      session.current = { kind: "pan", from: at, view, moved: false, region, tap: grab?.id ?? null };
      if (panning || event.button === 1) setCursor("grabbing");
      return;
    }
    if (selection !== grab.id) select(grab.id);
    session.current = { kind: "shape", from: at, art, shape, part: grab.part, again: grab.next, moved: false };
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const at = local(event);
    const touch = event.pointerType === "touch";
    if (touch && touches.current.has(event.pointerId)) touches.current.set(event.pointerId, at);
    const current = session.current;
    const store = useStudio.getState();
    const { drawing } = store;

    if (!current) {
      if (touch || !drawing || !scene) return;
      const art = toArt(view, size, at);
      const grab = panning || store.tool === "regions" ? null : grabAt(drawing, scene, store.selection, art, view.zoom, false);
      store.setHover(grab?.id ?? null);
      setCursor(panning ? "grab" : grab ? cursorFor(grab.part, findShape(drawing, grab.id), art) : "default");
      return;
    }

    if (current.kind === "pinch") {
      const [a, b] = [...touches.current.values()];
      if (!a || !b) return;
      const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      setView(viewWith(size, current.art, middle, (current.zoom * Math.max(1, dist(a, b))) / current.gap));
      return;
    }

    const threshold = touch ? DRAG_START.touch : DRAG_START.mouse;
    if (!current.moved && dist(at, current.from) < threshold) return;

    if (current.kind === "pan") {
      if (!current.moved) setCursor("grabbing");
      current.moved = true;
      const { x, y, zoom } = current.view;
      setView({ x: x - (at.x - current.from.x) / zoom, y: y - (at.y - current.from.y) / zoom, zoom });
      return;
    }

    if (!drawing) return;
    const { shape, part } = current;
    if (!current.moved) {
      current.moved = true;
      store.setHover(null);
      store.beginDrag(shape.kind === "line" ? "Move line" : part === "center" ? "Move circle" : "Resize circle");
    }
    const { patch, snapped } = aim(drawing, current, toArt(view, size, at), view.zoom, { free: event.altKey, straight: event.shiftKey });
    const followed = store.dragShape(shape.id, patch);
    setDrag({ id: shape.id, part, at, resisting: !followed, snapped: snapped && followed });
    setCursor(followed ? cursorFor(part, shape, toArt(view, size, at)) : "not-allowed");
  };

  const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
    touches.current.delete(event.pointerId);
    const current = session.current;
    if (!current) return;
    if (current.kind === "pinch") {
      if (touches.current.size === 0) session.current = null;
      return;
    }
    session.current = null;
    setDrag(null);
    const store = useStudio.getState();
    if (current.kind === "shape") {
      if (current.moved) store.endGesture();
      else if (current.again) store.select(current.again);
      return;
    }
    setCursor(panning ? "grab" : "default");
    if (current.moved) return;
    if (current.region) store.toggleRegion(current.region);
    else if (store.tool === "select") store.select(current.tap);
  };

  return {
    drag,
    cursor,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: (event: PointerEvent<SVGSVGElement>) => {
        touches.current.delete(event.pointerId);
        release();
      },
      onPointerLeave: () => {
        if (!session.current) useStudio.getState().setHover(null);
      },
    },
  };
}
