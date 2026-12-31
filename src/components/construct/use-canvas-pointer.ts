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
  moveTogether,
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
import { blockOf } from "@/lib/construct/groups";
import { hitRect, hitShapes, innerReach, rimDepth, wholeCircles, type Grip } from "@/lib/construct/hit-test";
import { isShown, sceneOf, type Scene } from "@/lib/construct/scene";
import type { SnapContext, SnapHint } from "@/lib/construct/snap";
import { chosen, findAdded, findCircle, FIRST_CIRCLE, FIRST_RECT, useStudio, type Drawing, type DrawTool, type NewShape } from "@/lib/construct/store";
import { snapRadius } from "@/lib/construct/proportions";
import { inkMiddle } from "@/lib/construct/together";
import { PHI, type CircleShape, type LineShape, type Pt, type ShapePatch } from "@/lib/construct/types";

import { toArt, turnHandle, viewWith, type Size, type View } from "./view";

/** Screen pixels. */
const REACH = { mouse: 7, touch: 20 };
/** A finger this close to a shape drags it at once. Further out it pans, and a tap still selects. */
const FIRM_TOUCH = 10;
const CENTER_REACH = { mouse: 11, touch: 22 };
/** The dot in the middle of a selected shape as drawn, however small the shape is. */
const DOT = { mouse: 6, touch: 12 };
const MOVE_ZONE = 60;
const DRAG_START = { mouse: 3, touch: 8 };
const SNAP = { mouse: 8, touch: 12 };
const SCALE_SNAP = 14;
/** Middles this close together look like one. */
const SAME_SPOT = 1.5;

export type DragPart = "center" | "rim" | "line" | "side" | "turn";
type Target = CircleShape | LineShape | AddedRect;

export interface DragInfo {
  id: string;
  part: DragPart;
  /** All that move along with it, when it is not alone. */
  crew?: string[];
  /** Where the pointer is, in screen pixels. */
  at: Pt;
  resisting: boolean;
  /** What the shape lines up with right now. */
  hints: SnapHint[];
}

/** Where the next shape would begin. */
export interface StartPreview {
  /** What it was worked out for. It means nothing on another drawing. */
  drawing: Drawing;
  at: Pt;
  hints: SnapHint[];
}

type Session = { pointer: number } & (
  | { kind: "pan"; from: Pt; view: View; moved: boolean; region: string | null; tap: string | null }
  | {
      kind: "shape";
      from: Pt;
      art: Pt;
      target: Target;
      part: DragPart;
      grip: Grip;
      /** What letting go without a drag selects, or null when the press has done it. */
      click: string | null;
      /** Every shape that moves along with `target`, itself included, where they were at the start. */
      crew: AddedShape[];
      /** The middle of what they draw. */
      middle: Pt | null;
      moved: boolean;
      context: SnapContext | null;
    }
  | { kind: "draw"; tool: DrawTool; from: Pt; start: Pt; context: SnapContext; id: string | null }
  | { kind: "pinch"; art: Pt; gap: number; zoom: number }
);

interface Grab {
  /** The shape a drag takes hold of. */
  id: string;
  part: DragPart;
  grip?: Grip;
  /** Screen pixels between the pointer and the shape. */
  distance: number;
  /** The shape a plain click selects, if another: clicking again goes through everything under the pointer. */
  click?: string;
  /** Only a click counts here. A drag moves the view. */
  loose?: boolean;
}

const resizeCursors = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"];
const cursorAlong = (angle: number) => resizeCursors[((Math.round(angle / (Math.PI / 4)) % 4) + 4) % 4];

function findTarget(drawing: Drawing, id: string): Target | null {
  const added = findAdded(drawing, id);
  if (added?.kind === "rect") return added;
  return findCircle(drawing, id) ?? drawing.run.model.shapes[id] ?? null;
}

/** Everything whose edge lies under the pointer, nearest first. */
function edgesAt(drawing: Drawing, scene: Scene, selected: AddedShape | null, p: Pt, tolerance: number): Grab[] {
  const added = drawing.custom.filter((c) => isShown(drawing, c) || c === selected);
  const circles = added.flatMap((c) => (c.kind === "circle" ? [findCircle(drawing, c.id)!] : []));
  const known = (id: string) => id in drawing.run.model.shapes || circles.some((c) => c.id === id);
  const inMiddle = (id: string, distance: number) => {
    const circle = findCircle(drawing, id);
    return circle !== null && dist(p, { x: circle.cx, y: circle.cy }) < circle.r && distance > rimDepth(circle, tolerance);
  };
  const grabs: Grab[] = hitShapes(p, scene.skeleton, scene.guides, circles, tolerance)
    .filter((h) => known(h.id) && !inMiddle(h.id, h.distance))
    .map(({ id, part, distance }) => ({ id, part, distance }));
  for (const rect of added) {
    const hit = rect.kind === "rect" ? hitRect(rect, p, tolerance) : null;
    if (hit) grabs.push({ id: rect.id, part: "side", ...hit });
  }
  return grabs.sort((a, b) => a.distance - b.distance);
}

/** The shapes the user drew that lie around `p`, the smallest first. They can be picked up anywhere inside. A guide is only a line. */
const insideOf = (drawing: Drawing, p: Pt): string[] =>
  drawing.custom
    .filter((c) => c.op !== "guide" && contains(c, p))
    .sort((a, b) => areaOf(a) - areaOf(b))
    .map((c) => c.id);

/** The one after `id`, starting over at the end. */
const following = (ids: string[], id: string): string => ids[(ids.indexOf(id) + 1) % ids.length];

/**
 * What the pointer would take hold of at `p`: the handles of the selected shape, then
 * edges, then middles, then whatever the pointer is inside of, the smallest first.
 * Several selected shapes have no handles. Anywhere on them moves them all.
 */
function grabAt(drawing: Drawing, scene: Scene, held: string[], p: Pt, zoom: number, touch: boolean): Grab | null {
  const pointer = touch ? "touch" : "mouse";
  const selection = held.length === 1 ? held[0] : null;
  const target = selection ? findTarget(drawing, selection) : null;
  const selected = target && target.kind !== "line" ? target : null;
  const fromSelected = selected ? dist(p, { x: selected.cx, y: selected.cy }) * zoom : Infinity;

  const inside = insideOf(drawing, p);
  const around = wholeCircles(drawing.run.model).filter((c) => dist(p, { x: c.cx, y: c.cy }) <= c.r).map((c) => c.id);
  const middles = scene.guides
    .flatMap((item) => (item.type === "circle" && item.shapeId && findTarget(drawing, item.shapeId) ? [{ id: item.shapeId, r: item.r, d: dist(p, { x: item.cx, y: item.cy }) * zoom }] : []))
    .filter((c) => c.d <= Math.min(CENTER_REACH[pointer], Math.max(DOT[pointer], c.r * zoom * 0.5)))
    .sort((a, b) => (Math.abs(a.d - b.d) < SAME_SPOT ? a.r - b.r : a.d - b.d));
  const stack = [...new Set([...middles.map((c) => c.id), ...inside, ...around])];
  /** Moves `id` when dragged. A click selects it, or what lies beneath it when it is selected already. */
  const move = (id: string, distance: number): Grab => {
    const others = stack.includes(id) ? stack : [id, ...stack];
    const click = selection && others.includes(selection) ? following(others, selection) : id;
    return { id, part: "center", distance, click };
  };
  const edges = edgesAt(drawing, scene, findAdded(drawing, selection), p, REACH[pointer] / zoom);
  if (held.length > 1) {
    const edge = edges.find((h) => held.includes(h.id));
    const over = edge?.id ?? inside.find((id) => held.includes(id));
    if (over) return { id: over, part: "center", distance: 0, click: over };
  }

  if (selected?.kind === "rect" && dist(p, turnHandle(selected, zoom)) * zoom <= CENTER_REACH[pointer]) {
    return { id: selected.id, part: "turn", distance: 0 };
  }
  // The dot in the middle of a thin bar is wider than the bar. Beyond its edge the edge is meant.
  const beyond = selected?.kind === "rect" && !contains({ ...selected, op: "add" }, p);
  if (selected && !beyond && fromSelected <= Math.min(CENTER_REACH[pointer], Math.max(DOT[pointer], innerReach(selected) * zoom * 0.5))) {
    return move(selected.id, fromSelected);
  }
  const own = edges.findIndex((h) => h.id === selection);
  if (own >= 0 || (edges.length > 0 && !(middles.length > 0 && middles[0].d < edges[0].distance * zoom))) {
    const hit = edges[Math.max(0, own)];
    // Clicking on goes through the other edges here, and then through what the pointer is inside of.
    const under = [...new Set([...edges.map((h) => h.id), ...stack])];
    return { ...hit, distance: hit.distance * zoom, ...(selection && under.includes(selection) && { click: following(under, selection) }) };
  }
  if (middles.length > 0) return move(middles[0].id, middles[0].d);
  // The logo's own circles have no inside to speak of, so a selected one can be moved from around its middle.
  if (selected && !findAdded(drawing, selected.id) && fromSelected <= Math.min(MOVE_ZONE, innerReach(selected) * zoom * 0.6)) {
    return move(selected.id, fromSelected);
  }
  // Dragging across an upload is for looking around it. A click still tells which circle is meant.
  if (inside.length === 0) return around.length > 0 ? { ...move(around[0], 0), loose: true } : null;
  // A finger covers what it points at, so it moves the selected shape. On one that is not selected it may just as well want to pan.
  if (touch) return selection && inside.includes(selection) ? move(selection, 0) : move(inside[0], FIRM_TOUCH + 1);
  return move(inside[0], 0);
}

/**
 * The added shape that a click with Shift is about: the topmost one, whatever is selected. Going on to
 * the next shape underneath, as a plain click does, would add something that no one pointed at.
 */
function addedAt(drawing: Drawing, scene: Scene, held: string[], p: Pt, zoom: number, touch: boolean): string | null {
  const selected = held.length === 1 ? findAdded(drawing, held[0]) : null;
  const edges = edgesAt(drawing, scene, selected, p, REACH[touch ? "touch" : "mouse"] / zoom).map((h) => h.id);
  return [...edges, ...insideOf(drawing, p)].find((id) => findAdded(drawing, id) !== null) ?? null;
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
  /** What was selected before the first finger came down. */
  const untouched = useRef<string[]>([]);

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
      const { current } = session;
      if (current?.kind !== "shape" && current?.kind !== "draw") return;
      // While a shape hangs on the pointer the keyboard only serves the drag. Anything else would pull it out from under the hand.
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape" || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z")) release();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [release]);

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    // A number that was typed is applied now, while its shape is still selected.
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    const at = local(event);
    const touch = event.pointerType === "touch";
    // A palm beside the pen, or a second button of the mouse, must not take over a drag that is under way.
    if (session.current && session.current.pointer !== event.pointerId && !(touch && touches.current.has(session.current.pointer))) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const { drawing, tool, select, pick, ...state } = useStudio.getState();
    const held = chosen(state);
    if (touch) {
      touches.current.set(event.pointerId, at);
      if (touches.current.size === 1) untouched.current = held;
      if (touches.current.size === 2) {
        release();
        // The first finger had already selected what it came down on.
        if (drawing) select(untouched.current[0] ?? null, untouched.current.slice(1));
        const [a, b] = [...touches.current.values()];
        const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        session.current = { pointer: event.pointerId, kind: "pinch", art: toArt(view, size, middle), gap: Math.max(1, dist(a, b)), zoom: view.zoom };
        return;
      }
      if (touches.current.size > 2) return;
    }
    if (event.button > 1) return;
    const art = toArt(view, size, at);
    const hand = panning || event.button === 1;
    if (!hand && drawing && scene && (tool === "circle" || tool === "rect")) {
      const context = snapContext(drawing, scene, null, reachOf(touch));
      const { at: start, hints } = startAt(tool, art, context, keysOf(event));
      session.current = { pointer: event.pointerId, kind: "draw", tool, from: at, start, context, id: null };
      setPreview({ drawing, at: start, hints });
      return;
    }
    const region = tool === "regions" ? ((event.target as Element).getAttribute("data-region") ?? null) : null;
    const found = !hand && tool === "select" && drawing && scene ? grabAt(drawing, scene, held, art, view.zoom, touch) : null;
    const added = found && drawing && scene && (event.shiftKey || state.gathering) ? addedAt(drawing, scene, held, art, view.zoom, touch) : null;
    const grab = found && added ? { ...found, click: added } : found;
    const target = grab && drawing ? findTarget(drawing, grab.id) : null;
    const vague = grab?.loose || (touch && grab !== null && !held.includes(grab.id) && grab.distance > FIRM_TOUCH);
    if (!drawing || !grab || !target || vague) {
      session.current = { pointer: event.pointerId, kind: "pan", from: at, view, moved: false, region, tap: grab ? (grab.click ?? grab.id) : null };
      if (hand) setCursor("grabbing");
      return;
    }
    const click = grab.click ?? grab.id;
    // A group moves as one, unless one of its shapes has been singled out.
    const block = blockOf(drawing.custom, grab.id);
    const whole = grab.part === "center" && !block.some((s) => held.includes(s.id));
    const crew = held.length > 1 && held.includes(grab.id) ? drawing.custom.filter((s) => held.includes(s.id)) : whole ? block : [];
    const now = click === grab.id && !held.includes(grab.id) && !event.shiftKey && !state.gathering;
    if (now) pick(grab.id);
    session.current = { pointer: event.pointerId, kind: "shape", from: at, art, target, part: grab.part, grip: grab.grip ?? NO_GRIP, click: now ? null : click, crew, middle: null, moved: false, context: null };
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const at = local(event);
    const touch = event.pointerType === "touch";
    if (touch && touches.current.has(event.pointerId)) touches.current.set(event.pointerId, at);
    const current = session.current;
    if (current && current.kind !== "pinch" && current.pointer !== event.pointerId) return;
    const store = useStudio.getState();
    const { drawing } = store;
    const art = toArt(view, size, at);

    if (!current) {
      if (touch || !drawing || !scene) return;
      if (!panning && (store.tool === "circle" || store.tool === "rect")) {
        setPreview({ drawing, ...startAt(store.tool, art, snapContext(drawing, scene, null, reachOf(false)), keysOf(event)) });
        setCursor("crosshair");
        return;
      }
      const grab = panning || store.tool === "regions" ? null : grabAt(drawing, scene, chosen(store), art, view.zoom, false);
      store.setHover(grab?.id ?? null);
      setCursor(panning ? "grab" : grab && !grab.loose ? cursorFor(grab.part, grab.grip, findTarget(drawing, grab.id), art) : "default");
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
    const { target, part, crew } = current;
    const own = findAdded(drawing, target.id) !== null;
    const together = crew.length > 1;
    if (!current.moved) {
      current.moved = true;
      store.select(target.id, together ? crew.flatMap((s) => (s.id === target.id ? [] : [s.id])) : []);
      store.setHover(null);
      store.beginDrag(together ? "Move shapes" : (DRAG_LABELS[target.kind][part] ?? "Move shape"));
    }
    // What a shape can catch on is settled when the drag starts. The logo may shift along with it, and chasing that would make it tremble.
    const context = (current.context ??= snapContext(drawing, sceneOf(drawing), together ? crew.map((s) => s.id) : target.id, reachOf(touch)));
    if (together && target.kind !== "line") {
      const { patch, hints } = moveTogether(target, (current.middle ??= inkMiddle(crew)), current.art, art, context, keysOf(event));
      const [dx, dy] = [patch.cx - target.cx, patch.cy - target.cy];
      store.dragShapes(Object.fromEntries(crew.map((s) => [s.id, { cx: s.cx + dx, cy: s.cy + dy }])));
      setDrag({ id: target.id, part, crew: crew.map((s) => s.id), at, resisting: false, hints });
      setCursor("move");
      return;
    }
    const { patch, hints } = aim(current, own, art, context, keysOf(event));
    const followed = store.dragShape(target.id, patch);
    const now = useStudio.getState().drawing;
    const circle = own || !now ? null : findCircle(now, target.id);
    const held = circle && now ? confirmed(hints, circle, now.run.model, context) : hints;
    setDrag({ id: target.id, part, at, resisting: !followed, hints: followed ? held : [] });
    setCursor(!followed ? "not-allowed" : part === "turn" ? "grabbing" : cursorFor(part, current.grip, target, art));
  };

  const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
    touches.current.delete(event.pointerId);
    const current = session.current;
    if (!current || (current.kind !== "pinch" && current.pointer !== event.pointerId)) return;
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
      else if (current.click !== null) store.pick(current.click, event.shiftKey);
      return;
    }
    setCursor(panning ? "grab" : "default");
    if (current.moved) return;
    if (current.region) store.toggleRegion(current.region);
    else if (store.tool === "select") store.pick(current.tap, event.shiftKey);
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
        const mine = touches.current.delete(event.pointerId) || session.current?.pointer === event.pointerId;
        if (mine) release();
      },
      onPointerLeave: () => {
        if (session.current) return;
        useStudio.getState().setHover(null);
        setPreview(null);
      },
    },
  };
}
