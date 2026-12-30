"use client";

import { useEffect } from "react";

import { chosen, findAdded, findCircle, useStudio, type Tool } from "@/lib/construct/store";

import { isTaken, moveLostFocus } from "./keyboard";

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const TOOLS: Record<string, Tool> = { v: "select", c: "circle", r: "rect" };

function nudge([id, ...others]: string[], [dx, dy]: [number, number], step: number) {
  const { drawing, setShape, setShapes } = useStudio.getState();
  if (!drawing) return;
  if (others.length > 0) {
    const moved = [id, ...others].flatMap((other) => findAdded(drawing, other) ?? []).map((s) => [s.id, { cx: s.cx + dx * step, cy: s.cy + dy * step }]);
    setShapes(Object.fromEntries(moved), "Move shapes");
    return;
  }
  const shape = findAdded(drawing, id) ?? findCircle(drawing, id);
  if (shape) {
    setShape(id, { cx: shape.cx + dx * step, cy: shape.cy + dy * step }, shape.kind === "circle" ? "Move circle" : "Move rectangle");
    return;
  }
  const line = drawing.run.model.shapes[id];
  if (line?.kind !== "line") return;
  const along = dx * Math.cos(line.angle) + dy * Math.sin(line.angle);
  // A line only moves along its normal, so arrows that point along the line do nothing.
  if (Math.abs(along) > 0.35) setShape(id, { offset: line.offset + Math.sign(along) * step }, "Move line");
}

/** Deletes shapes and keeps the keyboard at their place in the list. */
export function deleteShapes(ids: string[]) {
  const { drawing, removeShape } = useStudio.getState();
  const custom = drawing?.custom ?? [];
  const at = custom.findIndex((c) => ids.includes(c.id));
  const near = custom.slice(at + 1).find((c) => !ids.includes(c.id)) ?? custom[at - 1];
  removeShape(ids);
  if (at >= 0) moveLostFocus(...(near ? [`#shape-${near.id} button`] : []), '[role="application"]');
}

/** What a slider or a row of choices does with the keyboard itself. */
const VALUE_KEYS = new Set([...Object.keys(ARROWS), "Home", "End", "PageUp", "PageDown", " "]);

export function useShortcuts() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { drawing, selection, also, tool, undo, redo, select, setTool, stepSize, duplicate } = useStudio.getState();
      const held = chosen({ selection, also });
      const target = event.target as HTMLElement;
      const field = target.closest?.<HTMLElement>('input:not([type="range"], [type="radio"], [type="color"], [type="checkbox"]), textarea, select, [contenteditable]');
      // A number that has been applied is part of the drawing, so undo is about the drawing again.
      const applied = field?.dataset.applied !== undefined && (event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase());
      if (!drawing || (field && !applied)) return;

      if (event.ctrlKey || event.metaKey) {
        const key = event.key.toLowerCase();
        if (key === "z") (event.shiftKey ? redo : undo)();
        else if (key === "y") redo();
        else if (key === "d" && findAdded(drawing, selection)) duplicate(held);
        else if (key === "a" && drawing.custom.length > 0) {
          setTool("select");
          select(drawing.custom[0].id, drawing.custom.slice(1).map((c) => c.id));
        }
        else return;
        event.preventDefault();
        return;
      }
      if (isTaken(event) || event.altKey || target.closest?.('[role="menu"]')) return;
      if (target instanceof HTMLInputElement && VALUE_KEYS.has(event.key)) return;
      if (event.key === "Escape") {
        if (tool !== "select") setTool("select");
        else select(null);
        return;
      }
      const next = TOOLS[event.key.toLowerCase()];
      if (next) {
        setTool(next);
        event.preventDefault();
        return;
      }
      if (held.length === 0) return;
      if (ARROWS[event.key]) nudge(held, ARROWS[event.key], event.shiftKey ? 10 : 1);
      else if (event.key === "[" || event.key === "]") stepSize(held, event.key === "]" ? 1 : -1);
      else if (event.key === "Delete" || event.key === "Backspace") deleteShapes(held);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
