"use client";

import { useEffect } from "react";

import { findAdded, findCircle, useStudio, type Tool } from "@/lib/construct/store";

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const TOOLS: Record<string, Tool> = { v: "select", c: "circle", r: "rect" };

function nudge(id: string, [dx, dy]: [number, number], step: number) {
  const { drawing, setShape } = useStudio.getState();
  if (!drawing) return;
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

export function useShortcuts() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { drawing, selection, tool, undo, redo, select, setTool, stepRadius, removeShape, duplicate } = useStudio.getState();
      const target = event.target as HTMLElement;
      const typing = target.closest?.('input:not([type="range"], [type="radio"], [type="color"]), textarea, select, [contenteditable]');
      if (!drawing || typing) return;

      if (event.ctrlKey || event.metaKey) {
        const key = event.key.toLowerCase();
        if (key === "z") (event.shiftKey ? redo : undo)();
        else if (key === "y") redo();
        else if (key === "d" && findAdded(drawing, selection)) duplicate(selection!);
        else return;
        event.preventDefault();
        return;
      }
      // Sliders, menus and switches use these keys themselves.
      if (event.defaultPrevented || event.altKey || target.closest?.('input, [role="menu"]')) return;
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
      if (!selection) return;
      if (ARROWS[event.key]) nudge(selection, ARROWS[event.key], event.shiftKey ? 10 : 1);
      else if (event.key === "[" || event.key === "]") stepRadius(selection, event.key === "]" ? 1 : -1);
      else if (event.key === "Delete" || event.key === "Backspace") removeShape(selection);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
