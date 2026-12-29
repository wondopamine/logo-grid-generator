"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";

import { areaOf, contains, type AddedPatch } from "@/lib/construct/added";
import {
  confirmed,
  drawnCircle,
  drawnRect,
  moveCircle,
  moveLine,
  moveRect,
  resizeCircle,
  resizeRect,
  snapContext,
  startAt,
  turnRect,
  type Aim,
  type Keys,
} from "@/lib/construct/aim";
import type { AddedRect, AddedShape } from "@/lib/construct/combine";
import { dist } from "@/lib/construct/geometry";
import { hitRect, hitShapes, type Grip } from "@/lib/construct/hit-test";
import { sceneOf, type Scene } from "@/lib/construct/scene";
import type { SnapContext, SnapHint } from "@/lib/construct/snap";
import { findAdded, findCircle, FIRST_CIRCLE, FIRST_RECT, useStudio, type Drawing, type DrawTool, type NewShape } from "@/lib/construct/store";
import { snapRadius } from "@/lib/construct/proportions";
import { PHI, type CircleShape, type LineShape, type Pt, type ShapePatch } from "@/lib/construct/types";

import { toArt, turnHandle, viewWith, type Size, type View } from "./view";

/** Screen pixels. */
const REACH = { mouse: 7, touch: 20 };
/** A finger this close to a shape drags it at once. Further out it pans, and a tap still selects. */
const FIRM_TOUCH = 10;
const CENTER_REACH = { mouse: 11, touch: 22 };
const MOVE_ZONE = 60;
const DRAG_START = { mouse: 3, touch: 8 };
const SNAP = { mouse: 8, touch: 12 };
const SCALE_SNAP = 14;

export type DragPart = "center" | "rim" | "line" | "side" | "turn";
type Target = CircleShape | LineShape | AddedRect;

export interface DragInfo {
  id: string;
  part: DragPart;
  /** Where the pointer is, in screen pixels. */
  at: Pt;
  resisting: boolean;
  /** What the shape lines up with right now. */
  hints: SnapHint[];
}

/** Where the next shape would begin. */
export interface StartPreview {
  at: Pt;
  hints: SnapHint[];
}

type Session =
  | { kind: "pan"; from: Pt; view: View; moved: boolean; region: string | null; tap: string | null }
  | { kind: "shape"; from: Pt; art: Pt; target: Target; part: DragPart; grip: Grip; again: string | null; moved: boolean; context: SnapContext | null }
  | { kind: "draw"; tool: DrawTool; from: Pt; start: Pt; context: SnapContext; id: string | null }
  | { kind: "pinch"; art: Pt; gap: number; zoom: number };

interface Grab {
  id: string;
  part: DragPart;
  grip?: Grip;
  /** Screen pixels between the pointer and the shape. */
  distance: number;
  /** The shape a plain click moves on to when several lie under the pointer. */
  next?: string | null;
}

const resizeCursors = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"];
const cursorAlong = (angle: number) => resizeCursors[((Math.round(angle / (Math.PI / 4)) % 4) + 4) % 4];

function findTarget(drawing: Drawing, id: string): Target | null {
  const added = findAdded(drawing, id);
  if (added?.kind === "rect") return added;
  return findCircle(drawing, id) ?? drawing.run.model.shapes[id] ?? null;
}

/** How far from its middle a shape can still be picked up by it. */
const innerReach = (shape: CircleShape | AddedRect) => (shape.kind === "circle" ? shape.r : Math.min(shape.width, shape.height) / 2);

/** Everything whose edge lies under the pointer, nearest first. */
function edgesAt(drawing: Drawing, scene: Scene, selected: AddedShape | null, p: Pt, tolerance: number): Grab[] {
  const added = drawing.custom.filter((c) => !drawing.hidden.has(c.id) || c === selected);
  const circles = added.flatMap((c) => (c.kind === "circle" ? [findCircle(drawing, c.id)!] : []));
  const known = (id: string) => id in drawing.run.model.shapes || circles.some((c) => c.id === id);
  const grabs: Grab[] = hitShapes(p, scene.model, scene.guides, circles, tolerance)
    .filter((h) => known(h.id))
    .map(({ id, part, distance }) => ({ id, part, distance }));
  for (const rect of added) {
    const hit = rect.kind === "rect" ? hitRect(rect, p, tolerance) : null;
    if (hit) grabs.push({ id: rect.id, part: "side", ...hit });
  }
  return grabs.sort((a, b) => a.distance - b.distance);
}

/** What the pointer would take hold of at `p`. */
function grabAt(drawing: Drawing, scene: Scene, selection: string | null, p: Pt, zoom: number, touch: boolean): Grab | null {
  const pointer = touch ? "touch" : "mouse";
  const target = selection ? findTarget(drawing, selection) : null;
  const selected = target && target.kind !== "line" ? target : null;
  const fromSelected = selected ? dist(p, { x: selected.cx, y: selected.cy }) * zoom : Infinity;

  if (selected?.kind === "rect" && dist(p, turnHandle(selected, zoom)) * zoom <= CENTER_REACH[pointer]) {
    return { id: selected.id, part: "turn", distance: 0 };
  }
  if (selected && fromSelected <= Math.min(CENTER_REACH[pointer], innerReach(selected) * zoom * 0.5)) {
    return { id: selected.id, part: "center", distance: fromSelected };
  }
  const edges = edgesAt(drawing, scene, findAdded(drawing, selection), p, REACH[pointer] / zoom);
  if (edges.length > 0) {
    const held = edges.findIndex((h) => h.id === selection);
    const hit = edges[Math.max(0, held)];
    const next = held >= 0 && edges.length > 1 ? edges[(held + 1) % edges.length].id : null;
    return { ...hit, distance: hit.distance * zoom, next };
  }
  if (selected && fromSelected <= Math.min(MOVE_ZONE, innerReach(selected) * zoom * 0.6)) {
    return { id: selected.id, part: "center", distance: fromSelected };
  }
  const drawn = scene.guides.flatMap((item) =>
    item.type === "circle" && item.shapeId && findTarget(drawing, item.shapeId)
      ? [{ id: item.shapeId, d: dist(p, { x: item.cx, y: item.cy }) * zoom }]
      : [],
  );
  const cross = drawn.filter((c) => c.d <= CENTER_REACH[pointer]).sort((a, b) => a.d - b.d)[0];
  if (cross) return { id: cross.id, part: "center", distance: cross.d };

  // Shapes the user drew can be picked up anywhere inside, the smallest first. A guide is only a line.
  const inside = drawing.custom.filter((c) => c.op !== "guide" && contains(c, p)).sort((a, b) => areaOf(a) - areaOf(b));
  const under = inside.find((c) => c.id === selection) ?? inside[0];
  // A finger on a shape that is not selected yet may just as well want to pan.
  return under ? { id: under.id, part: "center", distance: under.id === selection ? 0 : FIRM_TOUCH + 1 } : null;
}

const NO_GRIP: Grip = { x: 0, y: 0 };

function aim(session: Extract<Session, { kind: "shape" }>, own: boolean, p: Pt, context: SnapContext, keys: Keys): Aim<ShapePatch | AddedPatch> {
  const { target, part, grip, art } = session;
  if (target.kind === "line") return moveLine(target, art, p);
  if (target.kind === "circle") {
    return part === "rim" ? resizeCircle(target, art, p, context, keys) : moveCircle(target, own, art, p, context, keys);
  }
  if (part === "turn") return turnRect(target, p, keys);
  return part === "side" ? resizeRect(target, grip, art, p, context, keys) : moveRect(target, art, p, context, keys);
}

const DRAG_LABELS: Record<Target["kind"], Partial<Record<DragPart, string>>> = {
  line: { line: "Move line" },
  circle: { center: "Move circle", rim: "Resize circle" },
  rect: { center: "Move rectangle", side: "Resize rectangle", turn: "Turn rectangle" },
};

/** The shape a single click leaves behind, on the scale where there is one. */
export function placedShape(drawing: Drawing, tool: DrawTool, at: Pt): NewShape {
  if (tool === "rect") return { kind: "rect", cx: at.x, cy: at.y, width: FIRST_RECT, height: FIRST_RECT / PHI, radius: 0, angle: 0 };
  const { report, options } = drawing.run;
  return { kind: "circle", cx: at.x, cy: at.y, r: snapRadius(FIRST_CIRCLE, options.proportions, report.unit) };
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
  const [preview, setPreview] = useState<StartPreview | null>(null);
  const [cursor, setCursor] = useState<string>("default");
  const session = useRef<Session | null>(null);
  const touches = useRef(new Map<number, Pt>());

  const local = (event: PointerEvent<SVGSVGElement>): Pt => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  const reachOf = (touch: boolean) => ({ snap: SNAP[touch ? "touch" : "mouse"] / view.zoom, scale: SCALE_SNAP / view.zoom });

  const keysOf = (event: PointerEvent<SVGSVGElement>): Keys => ({
    // Alt does the opposite of the switch.
    free: event.altKey === useStudio.getState().snapping,
    straight: event.shiftKey,
  });

  const cursorFor = (part: DragPart, grip: Grip | undefined, target: Target | null, p: Pt) => {
    if (part === "center") return "move";
    if (part === "turn") return "grab";
    if (target?.kind === "line") return cursorAlong(target.angle);
    if (target?.kind === "rect") return cursorAlong(target.angle + Math.atan2(grip?.y ?? 0, grip?.x ?? 0));
    return target ? cursorAlong(Math.atan2(p.y - target.cy, p.x - target.cx)) : "default";
  };

  const release = useCallback(() => {
    const current = session.current;
    const store = useStudio.getState();
    if (current?.kind === "shape" && current.moved) store.cancelGesture();
    if (current?.kind === "draw") {
      if (current.id) store.cancelGesture();
      store.setTool(current.tool);
    }
    session.current = null;
    setDrag(null);
    setPreview(null);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || (session.current?.kind !== "shape" && session.current?.kind !== "draw")) return;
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
    const hand = panning || event.button === 1;
    if (!hand && drawing && scene && (tool === "circle" || tool === "rect")) {
      const context = snapContext(drawing, scene, null, reachOf(touch));
      const { at: start, hints } = startAt(tool, art, context, keysOf(event));
      session.current = { kind: "draw", tool, from: at, start, context, id: null };
      setPreview({ at: start, hints });
      return;
    }
    const region = tool === "regions" ? ((event.target as Element).getAttribute("data-region") ?? null) : null;
    const grab = !hand && tool === "select" && drawing && scene ? grabAt(drawing, scene, selection, art, view.zoom, touch) : null;
    const target = grab && drawing ? findTarget(drawing, grab.id) : null;
    const vague = touch && grab !== null && grab.id !== selection && grab.distance > FIRM_TOUCH;
    if (!grab || !target || vague) {
      session.current = { kind: "pan", from: at, view, moved: false, region, tap: grab?.id ?? null };
      if (hand) setCursor("grabbing");
      return;
    }
    if (selection !== grab.id) select(grab.id);
    session.current = { kind: "shape", from: at, art, target, part: grab.part, grip: grab.grip ?? NO_GRIP, again: grab.next ?? null, moved: false, context: null };
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const at = local(event);
    const touch = event.pointerType === "touch";
    if (touch && touches.current.has(event.pointerId)) touches.current.set(event.pointerId, at);
    const current = session.current;
    const store = useStudio.getState();
    const { drawing } = store;
    const art = toArt(view, size, at);

    if (!current) {
      if (touch || !drawing || !scene) return;
      if (!panning && (store.tool === "circle" || store.tool === "rect")) {
        setPreview(startAt(store.tool, art, snapContext(drawing, scene, null, reachOf(false)), keysOf(event)));
        setCursor("crosshair");
        return;
      }
      const grab = panning || store.tool === "regions" ? null : grabAt(drawing, scene, store.selection, art, view.zoom, false);
      store.setHover(grab?.id ?? null);
      setCursor(panning ? "grab" : grab ? cursorFor(grab.part, grab.grip, findTarget(drawing, grab.id), art) : "default");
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
    if (current.kind === "draw") {
      if (!current.id && dist(at, current.from) < threshold) return;
      const { shape, hints } = (current.tool === "circle" ? drawnCircle : drawnRect)(current.start, art, current.context, keysOf(event));
      if (current.id) store.dragShape(current.id, shape);
      else {
        store.beginDrag(current.tool === "circle" ? "Add circle" : "Add rectangle");
        current.id = store.addShape(shape);
        setPreview(null);
      }
      if (current.id) setDrag({ id: current.id, part: current.tool === "circle" ? "rim" : "side", at, resisting: false, hints });
      return;
    }

    if (!current.moved && dist(at, current.from) < threshold) return;

    if (current.kind === "pan") {
      if (!current.moved) setCursor("grabbing");
      current.moved = true;
      const { x, y, zoom } = current.view;
      setView({ x: x - (at.x - current.from.x) / zoom, y: y - (at.y - current.from.y) / zoom, zoom });
      return;
    }

    if (!drawing) return;
    const { target, part } = current;
    const own = findAdded(drawing, target.id) !== null;
    if (!current.moved) {
      current.moved = true;
      store.setHover(null);
      store.beginDrag(DRAG_LABELS[target.kind][part] ?? "Move shape");
    }
    // Nothing moves along with an added shape, so what it can catch on is settled when the drag starts.
    if (own && !current.context) current.context = snapContext(drawing, sceneOf(drawing), target.id, reachOf(touch));
    const context = current.context ?? snapContext(drawing, sceneOf(drawing), target.id, reachOf(touch));
    const { patch, hints } = aim(current, own, art, context, keysOf(event));
    const followed = store.dragShape(target.id, patch);
    const now = useStudio.getState().drawing;
    const circle = own || !now ? null : findCircle(now, target.id);
    const held = circle && now ? confirmed(hints, patch as { cx?: number; cy?: number; r?: number }, circle, context.shapes, now.run.model) : hints;
    setDrag({ id: target.id, part, at, resisting: !followed, hints: followed ? held : [] });
    setCursor(!followed ? "not-allowed" : part === "turn" ? "grabbing" : cursorFor(part, current.grip, target, art));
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
    setPreview(null);
    const store = useStudio.getState();
    if (current.kind === "draw") {
      if (current.id) store.endGesture();
      else if (store.drawing) store.addShape(placedShape(store.drawing, current.tool, current.start));
      return;
    }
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
    preview,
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
        if (session.current) return;
        useStudio.getState().setHover(null);
        setPreview(null);
      },
    },
  };
}
