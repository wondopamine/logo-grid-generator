"use client";

import { Circle, Copy, Eye, FlipHorizontal2, Image as ImageIcon, Magnet, Maximize, Minus, MousePointer2, PaintBucket, Pencil, Plus, Square, SquaresIntersect, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { clamp } from "@/lib/construct/geometry";
import { sceneOf, type Scene } from "@/lib/construct/scene";
import { isOnLines, isUpright, ownerOf } from "@/lib/construct/added";
import { addedLoop } from "@/lib/construct/combine";
import { blockOf, overlapKind } from "@/lib/construct/groups";
import { touchInLogo } from "@/lib/construct/hit-test";
import type { SnapKind } from "@/lib/construct/snap";
import { chosen, chosenGroup, findAdded, findCircle, isBlank, isOnAxis, useStudio, type Drawing, type DrawTool, type Tool } from "@/lib/construct/store";
import { accentOf, contrast, themeOf } from "@/lib/construct/themes";
import { inkMiddle } from "@/lib/construct/together";
import { ARTWORK_SIZE, type LineShape, type Pt, type Shape } from "@/lib/construct/types";
import { cn } from "@/lib/utils";

import { OpSwitch, OVERLAP_WORDS, Range } from "./controls";
import { CircleHandles, CropMarks, GuideLayer, LogoLayers, RectHandles, RegionLayer, ShapeHighlight, SnapLayer, StartMark } from "./drawing-layers";
import { focusIsByKeyboard, isTaken, moveLostFocus } from "./keyboard";
import { placedShape, useCanvasPointer, type DragInfo } from "./use-canvas-pointer";
import { deleteShapes } from "./use-shortcuts";
import { actualSize, fitView, viewBox, zoomAt, type Size, type View } from "./view";

const ZOOM_STEP = 1.25;
const INFO_MS = 5000;
/** How much of a solid logo goes while the upload beneath it is shown in full. */
const GIVES_WAY = 0.7;

/** Floating controls keep their own dark surface so they read on every theme. */
const FLOAT =
  "pointer-events-auto flex items-center gap-0.5 rounded-xl border border-[var(--slate-6)] bg-[var(--slate-2)]/95 p-1 text-[var(--slate-12)] shadow-[0_4px_16px_rgba(0,0,0,.28)]";
/** On the narrowest canvas a bar goes on in a second line. */
const WRAP = "max-w-full flex-wrap";
const FLOAT_BUTTON = "h-8 gap-1.5 px-2.5 text-[13px] text-[var(--slate-12)] hover:bg-[var(--slate-4)] max-[899px]:h-10 max-[899px]:min-w-10";

function useSize() {
  const [size, setSize] = useState<Size | null>(null);
  const ref = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setSize({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, size };
}

/** Space belongs to whatever the keyboard has been moved to, and to text. After a click on a button it belongs to the drawing. */
function takesSpace(element: Element | null): boolean {
  if (element === null || element === document.body || element instanceof SVGElement) return false;
  if (element.closest('[role="menu"]') || element.matches('input:not([type="range"], [type="radio"], [type="checkbox"]), textarea')) return true;
  return focusIsByKeyboard();
}

/** Space held over the canvas turns the pointer into a hand. */
function useSpacePan(over: React.RefObject<boolean>) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    let holding = false;
    const hold = (on: boolean) => {
      holding = on;
      setHeld(on);
    };
    // First in line, and last too: the button or switch that was clicked last would take the key as a press.
    const claim = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    const down = (event: KeyboardEvent) => {
      if (event.code !== "Space" || (!holding && (!over.current || takesSpace(document.activeElement)))) return;
      claim(event);
      hold(true);
    };
    const up = (event: KeyboardEvent) => {
      if (event.code !== "Space" || !holding) return;
      claim(event);
      hold(false);
    };
    const off = () => hold(false);
    window.addEventListener("keydown", down, { capture: true });
    window.addEventListener("keyup", up, { capture: true });
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("keydown", down, { capture: true });
      window.removeEventListener("keyup", up, { capture: true });
      window.removeEventListener("blur", off);
    };
  }, [over]);
  return held;
}

/** Upright and level edges read as a coordinate; slanted ones as their distance from the corner of the artboard. */
function linePosition({ angle, offset }: LineShape): string {
  const [nx, ny] = [Math.cos(angle), Math.sin(angle)];
  if (Math.abs(ny) < 0.01) return `X ${(offset * nx).toFixed(1)}`;
  if (Math.abs(nx) < 0.01) return `Y ${(offset * ny).toFixed(1)}`;
  return `Pos ${offset.toFixed(1)}`;
}

const SNAP_WORDS: Record<Exclude<SnapKind, "scale" | "ratio" | "grid">, string> = {
  concentric: "Same centre",
  tangent: "Touching",
  aligned: "Lined up",
  "on-rim": "Centre on the rim",
  axis: "On the centre line",
  equal: "Same size",
  "through-center": "Through the centre",
};

/** Of two shapes of which at least one was cut away there. */
const GUIDES_TOUCH = "Guides touch";

/** The circles and lines that `id` stands for: a shape of the upload, an added shape with all its sides, or one side of it. */
function partsOf(drawing: Drawing, id: string): Shape[] {
  const added = findAdded(drawing, ownerOf(id));
  if (!added) return drawing.run.model.shapes[id] ? [drawing.run.model.shapes[id]] : [];
  const { shapes } = addedLoop(added);
  return id === added.id ? shapes : shapes.filter((s) => s.id === id);
}

/** Whether a shape is only there for reference, by itself or with its overlap. */
function isGuide({ custom, groups }: Drawing, id: string): boolean {
  const [{ group } = {}] = blockOf(custom, id);
  return custom.some((s) => s.id === id && s.op === "guide") || (group !== undefined && groups[group] === "guide");
}

/** At most two relations fit beside the pointer; the rest is drawn as lines. The scale has its own label. */
function snapWords({ hints, id, part, crew }: DragInfo, drawing: Drawing, scene: Scene): string {
  const lines = new Set(hints.flatMap(({ axis }) => axis ?? []));
  const added = findAdded(drawing, id);
  const { options } = drawing.run;
  const onGrid = added !== null && isOnLines(added, { ...options.proportions, system: "grid" }, ARTWORK_SIZE / options.proportions.divisions);
  // The sides of a turned rectangle are not on the grid, wherever its middle is. Neither is a circle of any size.
  const middle = (part === "center" && added?.kind !== "rect") || (added?.kind === "rect" && !isUpright(added));
  const words = hints.flatMap(({ kind, ratio, shapeId }) => {
    if (kind === "scale") return [];
    // What else the shape under the pointer lines up with is not true of all that move along.
    if (crew && kind !== "axis" && kind !== "tangent") return [];
    if (kind === "ratio") return [ratio === 1 ? "Square" : "Golden rectangle"];
    if (kind === "grid") {
      const place = lines.size < 2 ? "a grid line" : middle || onGrid ? "the grid" : "two grid lines";
      return [`${middle ? "Centre on" : "On"} ${place}`];
    }
    // Shapes that were cut into are still drawn whole. Where they are only drawn, nothing touches in the logo.
    const drawn = kind !== "tangent" || !shapeId || isGuide(drawing, id) || isGuide(drawing, ownerOf(shapeId)) || touchInLogo(scene.skeleton, partsOf(drawing, id), partsOf(drawing, shapeId));
    return [drawn ? SNAP_WORDS[kind] : GUIDES_TOUCH];
  });
  const said = new Set(words);
  if (said.has(SNAP_WORDS.tangent)) said.delete(GUIDES_TOUCH);
  return [...said].slice(0, 2).join(", ");
}

const whole = (v: number) => String(Number(v.toFixed(1)));

function PointerLabel({ drag, scene, drawing, size }: { drag: DragInfo; scene: Scene; drawing: Drawing; size: Size }) {
  const circle = findCircle(drawing, drag.id);
  const added = findAdded(drawing, drag.id);
  const step = scene.labels[drag.id];
  const sizing = drag.part === "rim" || drag.part === "side";
  const position = circle ?? added;
  let text = "";
  if (circle && drag.part === "rim") text = `R ${circle.r.toFixed(1)}`;
  else if (added?.kind === "rect" && drag.part === "side") text = `${whole(added.width)} × ${whole(added.height)}`;
  else if (added?.kind === "rect" && drag.part === "turn") text = `${whole((added.angle * 180) / Math.PI)}°`;
  else if (position) {
    const { x, y } = drag.crew ? inkMiddle(drawing.custom.filter((s) => drag.crew!.includes(s.id))) : { x: position.cx, y: position.cy };
    text = `X ${x.toFixed(0)}  Y ${y.toFixed(0)}`;
  }
  const line = drawing.run.model.shapes[drag.id];
  if (line?.kind === "line") text = linePosition(line);
  const words = isOnAxis(drawing, drag.id) && drag.part === "center" ? "Mirror keeps it on the centre line" : snapWords(drag, drawing, scene);
  const onScale = drag.hints.some((h) => h.kind === "scale" || h.kind === "ratio");
  // On the left of the pointer near the right end, and always whole: a percentage is about the label's own width.
  const { x } = drag.at;
  const left = x > size.width - 260 ? `max(8px, ${x - 16}px - 100%)` : `max(8px, min(${x + 16}px, ${size.width - 8}px - 100%))`;
  return (
    <div
      className="pointer-events-none absolute top-0 left-0 z-20 flex items-center gap-2 rounded-lg bg-[var(--slate-1)] px-2.5 py-1.5 font-mono text-[13px] whitespace-pre text-[var(--slate-12)] shadow-lg"
      style={{ transform: `translate(${left}, ${clamp(drag.at.y - 44, 8, size.height - 48)}px)` }}
    >
      {sizing && scene.scaled && step ? (
        <span className={cn("rounded px-1", onScale ? "bg-[var(--lime-9)] text-[var(--lime-1)]" : "text-[var(--lime-11)]")}>{step}</span>
      ) : null}
      {text ? <span>{text}</span> : null}
      {words ? <span className="font-sans text-xs text-[var(--lime-11)]">{words}</span> : null}
      {circle && sizing && scene.scaled && !step && !words && !drag.resisting ? <span className="font-sans text-xs text-[var(--slate-11)]">Off scale</span> : null}
      {drag.resisting ? <span className="font-sans text-xs text-[var(--red-11)]">The outline cannot follow any further</span> : null}
    </div>
  );
}

const PRESSED =
  "aria-pressed:bg-[var(--lime-9)] aria-pressed:text-[var(--lime-1)] aria-pressed:hover:bg-[var(--lime-10)] aria-pressed:hover:text-[var(--lime-1)]";

function ToolBar({ drawing, onPlace }: { drawing: Drawing; onPlace: (tool: DrawTool) => void }) {
  const tool = useStudio((s) => s.tool);
  const setTool = useStudio((s) => s.setTool);
  const snapping = useStudio((s) => s.snapping);
  const setSnapping = useStudio((s) => s.setSnapping);
  const { trace } = drawing.run;
  const tools: { id: Tool; label: string; title: string; icon: React.ReactNode }[] = [
    { id: "select", label: "Select", title: "Select and move (V)", icon: <MousePointer2 /> },
    { id: "circle", label: "Circle", title: "Draw a circle (C)", icon: <Circle /> },
    { id: "rect", label: "Rectangle", title: "Draw a rectangle (R)", icon: <Square /> },
    ...(trace.kind === "outline" && trace.regions.length > 0
      ? [{ id: "regions" as const, label: "Filled areas", title: "Choose which areas are filled", icon: <PaintBucket /> }]
      : []),
  ];
  return (
    <div role="toolbar" aria-label="Tools" className={FLOAT}>
      {tools.map(({ id, label, title, icon }) => (
        <Button
          key={id}
          variant="ghost"
          aria-pressed={tool === id}
          title={title}
          className={cn(FLOAT_BUTTON, PRESSED)}
          onClick={(event) => {
            // Without a pointer there is nothing to draw with, so the keyboard places the shape right away.
            if (event.detail === 0 && (id === "circle" || id === "rect")) onPlace(id);
            else setTool(id === "regions" && tool === id ? "select" : id);
          }}
        >
          {icon}
          <span className={id === "select" ? "sr-only" : "@max-[1019px]:sr-only"}>{label}</span>
        </Button>
      ))}
      <span aria-hidden className="mx-1 h-5 w-px bg-[var(--slate-6)]" />
      <Button
        variant="ghost"
        aria-pressed={snapping}
        title="Snap to tangents, centres, the grid and the scale. Hold Alt for the opposite."
        className={cn(FLOAT_BUTTON, "text-[var(--slate-11)] aria-pressed:text-[var(--lime-11)]")}
        onClick={() => setSnapping(!snapping)}
      >
        <Magnet />
        <span className="@max-[1019px]:sr-only">Snap</span>
      </Button>
    </div>
  );
}

function OriginalBar() {
  const original = useStudio((s) => s.original);
  const setOriginal = useStudio((s) => s.setOriginal);
  const setComparing = useStudio((s) => s.setComparing);
  const comparing = useStudio((s) => s.comparing);
  const hold = (on: boolean) => () => setComparing(on);
  return (
    <div className={cn(FLOAT, "pl-3")}>
      <ImageIcon className="size-4 text-[var(--slate-11)]" aria-hidden />
      <span id="original-label" className="ml-1.5 text-[13px] @max-[639px]:sr-only">
        Original
      </span>
      <Range aria-labelledby="original-label" value={Math.round(original * 100)} onChange={(value) => setOriginal(value / 100)} className="mx-3 w-24 @max-[379px]:mx-2 @max-[379px]:w-16" />
      <Button
        variant="ghost"
        aria-pressed={comparing}
        title="Hold to see only the original"
        className={cn(FLOAT_BUTTON, "touch-none aria-pressed:bg-[var(--slate-5)]")}
        onPointerDown={hold(true)}
        onPointerUp={hold(false)}
        onPointerCancel={hold(false)}
        onPointerLeave={hold(false)}
        onKeyDown={(event) => {
          if ((event.key === " " && focusIsByKeyboard()) || event.key === "Enter") setComparing(true);
        }}
        onKeyUp={hold(false)}
        onBlur={hold(false)}
        onContextMenu={(event) => event.preventDefault()}
      >
        <Eye />
        <span className="@max-[639px]:sr-only">Hold to compare</span>
      </Button>
    </div>
  );
}

function ZoomBar({ zoom, onZoom, onFit, onActual }: { zoom: number; onZoom: (factor: number) => void; onFit: () => void; onActual: () => void }) {
  return (
    <div className={cn(FLOAT, "ml-auto")}>
      <Button variant="ghost" size="icon" className={cn(FLOAT_BUTTON, "px-0 @max-[479px]:hidden")} aria-label="Zoom out" title="Zoom out (−)" onClick={() => onZoom(1 / ZOOM_STEP)}>
        <Minus />
      </Button>
      <Button variant="ghost" className={cn(FLOAT_BUTTON, "w-14 px-0 font-mono text-xs @max-[379px]:hidden")} aria-label={`Zoom ${Math.round(zoom * 100)}%. Set to 100%`} title="Actual size, 100%" onClick={onActual}>
        {Math.round(zoom * 100)}%
      </Button>
      <Button variant="ghost" size="icon" className={cn(FLOAT_BUTTON, "px-0 @max-[479px]:hidden")} aria-label="Zoom in" title="Zoom in (+)" onClick={() => onZoom(ZOOM_STEP)}>
        <Plus />
      </Button>
      <Button variant="ghost" className={FLOAT_BUTTON} title="Fit to window (0)" onClick={onFit}>
        <Maximize />
        Fit
      </Button>
    </div>
  );
}

function NoticeBar() {
  const notice = useStudio((s) => s.notice);
  const dismiss = useStudio((s) => s.dismissNotice);
  useEffect(() => {
    // Errors stay until they are read; confirmations clear themselves.
    if (notice?.tone !== "info") return;
    const timer = setTimeout(dismiss, INFO_MS);
    return () => clearTimeout(timer);
  }, [notice, dismiss]);
  if (!notice) return null;
  const error = notice.tone === "error";
  return (
    <div
      role={error ? "alert" : "status"}
      className={cn(
        "pointer-events-auto flex w-max max-w-[min(460px,100%)] items-start gap-3 self-center rounded-xl border bg-[var(--slate-2)] py-2 pr-2 pl-3.5 text-[13px] leading-5 text-[var(--slate-12)] shadow-xl",
        error ? "border-[var(--red-8)]" : "border-[var(--slate-7)]",
      )}
    >
      <span className="py-0.5">{notice.text}</span>
      <Button variant="ghost" size="icon-sm" aria-label="Dismiss" onClick={dismiss}>
        <X />
      </Button>
    </div>
  );
}

const DRAW_HINTS: Record<DrawTool, string> = {
  circle: "Drag from the centre outwards",
  rect: "Drag from corner to corner",
};

/** What can be done with shapes the user added, one or several. */
function ShapeActions({ ids, name, drawing }: { ids: string[]; name: string; drawing: Drawing }) {
  const duplicate = useStudio((s) => s.duplicate);
  const overlap = useStudio((s) => s.overlap);
  const kind = overlapKind(drawing.custom, ids);
  const actions = [
    ...(kind ? [{ ...OVERLAP_WORDS[kind], icon: <SquaresIntersect />, run: () => overlap(ids), always: true }] : []),
    { label: "Duplicate", title: "Duplicate (Ctrl+D)", icon: <Copy />, run: () => duplicate(ids) },
    { label: "Mirrored copy", title: "Copy to the other side of the centre line", icon: <FlipHorizontal2 />, run: () => duplicate(ids, true) },
    { label: `Delete ${name}`, title: "Delete (Del)", icon: <Trash2 />, run: () => deleteShapes(ids), always: true },
  ];
  return actions.map(({ label, title, icon, run, always }) => (
    <Button
      key={title}
      variant="ghost"
      size="icon"
      className={cn(FLOAT_BUTTON, "px-0", !always && "@max-[379px]:hidden")}
      aria-label={label}
      title={title}
      onClick={() => {
        run();
        moveLostFocus(`#shape-${ids[0]} button`);
      }}
    >
      {icon}
    </Button>
  ));
}

/** One line that says what is selected, or what can be done. */
function SelectionBar({ drawing, scene, onEditValues }: { drawing: Drawing; scene: Scene; onEditValues: (id: string) => void }) {
  const selection = useStudio((s) => s.selection);
  const also = useStudio((s) => s.also);
  const tool = useStudio((s) => s.tool);
  const op = useStudio((s) => s.op);
  const setOp = useStudio((s) => s.setOp);
  const setTool = useStudio((s) => s.setTool);

  if (tool === "regions") {
    return (
      <div className={cn(FLOAT, "pl-3.5")}>
        <span className="mr-2 text-[13px]">
          <span className="@max-[479px]:hidden">Click an area to fill or empty it</span>
          <span className="@min-[480px]:hidden">Tap an area to fill it</span>
        </span>
        <Button className="h-8 px-3 text-[13px]" onClick={() => setTool("select")}>
          Done
        </Button>
      </div>
    );
  }
  if (tool !== "select") {
    return (
      <div className={FLOAT}>
        <OpSwitch value={op} onChange={setOp} />
        <span className="mx-2.5 text-[13px] @max-[479px]:sr-only">{DRAW_HINTS[tool]}</span>
      </div>
    );
  }
  if (!selection) return null;
  if (also.length > 0) {
    const ids = chosen({ selection, also });
    const group = chosenGroup(drawing, ids);
    return (
      <div className={cn(FLOAT, WRAP, group ? "pl-3.5 @max-[479px]:pl-1" : "pl-3.5")}>
        <span className={cn("mr-2 text-[13px] whitespace-nowrap", group && "@max-[479px]:sr-only")}>{group ? "Overlap" : `${ids.length} shapes`}</span>
        {group ? <OpSwitch value={drawing.groups[group] ?? "add"} whole onChange={setOp} /> : null}
        <ShapeActions ids={ids} name={group ? "overlap" : "shapes"} drawing={drawing} />
      </div>
    );
  }
  const added = findAdded(drawing, selection);
  const shape: Shape | null = findCircle(drawing, selection) ?? drawing.run.model.shapes[selection] ?? null;
  const label = scene.labels[selection];
  const measure = added?.kind === "rect" ? `${whole(added.width)} × ${whole(added.height)}` : shape?.kind === "circle" ? `R ${shape.r.toFixed(1)}` : null;
  if (!added && !shape) return null;
  return (
    <div className={cn(FLOAT, WRAP, !added && "pl-3.5")}>
      {added ? <OpSwitch value={added.op} onChange={setOp} /> : <span className="mr-2 text-[13px]">{shape?.kind === "circle" ? "Circle" : "Straight edge"}</span>}
      {measure ? (
        <span className={cn("mr-1 flex items-center gap-2 font-mono text-[13px]", added && "ml-2.5 @max-[599px]:hidden")}>
          {scene.scaled && label ? (
            <span className="whitespace-nowrap text-[var(--lime-11)]">{label}</span>
          ) : scene.scaled && added?.kind !== "rect" ? (
            <span className="font-sans text-xs whitespace-nowrap text-[var(--slate-11)]">Off scale</span>
          ) : null}
          <span className="whitespace-nowrap">{measure}</span>
        </span>
      ) : null}
      <Button variant="ghost" size="icon" className={cn(FLOAT_BUTTON, "px-0", added && "@max-[479px]:hidden")} aria-label="Edit values" title="Edit values" onClick={() => onEditValues(selection)}>
        <Pencil />
      </Button>
      {added ? <ShapeActions ids={[selection]} name={added.kind === "circle" ? "circle" : "rectangle"} drawing={drawing} /> : null}
    </div>
  );
}

export function Canvas({ onEditValues }: { onEditValues: (id: string) => void }) {
  const drawing = useStudio((s) => s.drawing);
  const selection = useStudio((s) => s.selection);
  const also = useStudio((s) => s.also);
  const hover = useStudio((s) => s.hover);
  const tool = useStudio((s) => s.tool);
  const busy = useStudio((s) => s.busy);
  const original = useStudio((s) => s.original);
  const comparing = useStudio((s) => s.comparing);
  const addShape = useStudio((s) => s.addShape);
  const toggleRegion = useStudio((s) => s.toggleRegion);

  const { ref, size } = useSize();
  // null follows the window: the artboard stays fitted until the user zooms or pans.
  const [ownView, setView] = useState<View | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const over = useRef(false);
  const panning = useSpacePan(over);

  const frame = size ?? { width: 1, height: 1 };
  const view = ownView ?? fitView(frame);
  const scene = drawing ? sceneOf(drawing) : null;
  const { drag, preview, cursor, handlers } = useCanvasPointer({ size: frame, view, setView, scene, panning });

  const zoomBy = useCallback(
    (factor: number, at?: Pt) => {
      if (!size) return;
      setView((own) => zoomAt(own ?? fitView(size), size, at ?? { x: size.width / 2, y: size.height / 2 }, factor));
    },
    [size],
  );

  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    // React attaches wheel listeners as passive, which would let the page zoom along.
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      const speed = event.ctrlKey ? 0.01 : 0.0018;
      zoomBy(Math.exp(-clamp(event.deltaY * lines, -240, 240) * speed), { x: event.clientX - box.left, y: event.clientY - box.top });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [zoomBy]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (isTaken(event) || event.ctrlKey || event.metaKey || target.closest('input:not([type="range"], [type="radio"], [type="checkbox"]), textarea, select, [contenteditable]')) return;
      if (event.key === "+" || event.key === "=") zoomBy(ZOOM_STEP);
      else if (event.key === "-") zoomBy(1 / ZOOM_STEP);
      else if (event.key === "0") setView(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomBy]);

  if (!drawing || !scene) return null;

  const { run, style } = drawing;
  const { model, skeleton } = scene;
  const theme = themeOf(style);
  const accent = accentOf(style);
  const snapColor = theme.accents.find((color) => color !== accent) ?? accent;
  const background = style.background ?? "#ffffff";
  const light = contrast(background, "#000000") > 8;
  const shapeOf = (id: string | null) => {
    const added = findAdded(drawing, id);
    if (added?.kind === "rect") return added;
    return id ? (findCircle(drawing, id) ?? run.model.shapes[id] ?? null) : null;
  };
  const selected = tool === "select" ? shapeOf(selection) : null;
  const together = tool === "select" ? also.map(shapeOf).filter((s) => s !== null) : [];
  const single = together.length === 0 ? selected : null;
  const hovered = tool === "select" && hover !== selection ? shapeOf(hover) : null;
  const partnerOf = (id: string | undefined) => {
    const pair = skeleton.pairs.find((p) => id !== undefined && p.includes(id) && p[0] !== p[1]);
    return pair ? skeleton.shapes[pair[0] === id ? pair[1] : pair[0]] : null;
  };
  const partner = partnerOf(hovered?.id ?? selected?.id);
  // It goes as soon as the tool is put away or the drawing is another one, also while the pointer stands still.
  const start = (tool === "circle" || tool === "rect") && preview?.drawing === drawing ? preview : null;
  const hints = drag?.hints ?? start?.hints ?? [];
  // What the moving shape relates to lights up. The sides of a rectangle count as the rectangle.
  const related = [...new Set(hints.flatMap((h) => (h.shapeId ? [ownerOf(h.shapeId)] : [])))].map(shapeOf).filter((s) => s !== null);
  const { imageBox } = run.trace;
  const editingRegions = tool === "regions";
  // The upload lies beneath the logo. A solid one gives way to it, or the two could not be compared.
  const seeThrough = style.look === "solid" && !isBlank(drawing) ? 1 - GIVES_WAY * original : 1;

  return (
    <div
      ref={ref}
      className="@container relative min-h-0 min-w-0 flex-1 overflow-hidden"
      style={{ backgroundColor: background }}
      onPointerEnter={() => {
        over.current = true;
      }}
      onPointerLeave={() => {
        over.current = false;
      }}
    >
      <svg
        ref={svg}
        role="application"
        aria-label="Drawing. Drag the edge of a shape to resize it and its centre to move it. With a shape selected, the arrow keys move it, and the square bracket keys resize it."
        tabIndex={0}
        viewBox={viewBox(view, frame)}
        className={cn(
          "absolute inset-0 size-full touch-none outline-none select-none [[data-keyboard]_&:focus]:outline-3 [[data-keyboard]_&:focus]:-outline-offset-3 [[data-keyboard]_&:focus]:outline-solid",
          !size && "invisible",
        )}
        style={{ cursor: editingRegions && cursor === "default" ? "grab" : cursor, outlineColor: accent }}
        {...handlers}
      >
        <CropMarks color={theme.ink} zoom={view.zoom} />
        {isBlank(drawing) ? null : <image
          href={drawing.upload.url}
          x={imageBox.x}
          y={imageBox.y}
          width={imageBox.width}
          height={imageBox.height}
          preserveAspectRatio="none"
          opacity={comparing ? 1 : original}
          // Paper drops out and only the pen stays, as if the sketch lay under tracing paper.
          style={{ mixBlendMode: light && !comparing ? "multiply" : "normal" }}
          pointerEvents="none"
        />}
        <g visibility={comparing ? "hidden" : undefined}>
          <g opacity={editingRegions ? 0.35 : seeThrough}>
            <LogoLayers model={model} style={style} />
          </g>
          {editingRegions ? (
            <RegionLayer regions={run.trace.regions} color={accent} onToggle={toggleRegion} />
          ) : (
            <GuideLayer items={scene.guides} style={style} zoom={view.zoom} />
          )}
          {partner ? <ShapeHighlight model={skeleton} shape={partner} color={accent} strength="partner" /> : null}
          {hovered ? <ShapeHighlight model={skeleton} shape={hovered} color={accent} strength="hover" /> : null}
          {selected ? (
            <ShapeHighlight model={skeleton} shape={selected} color={drag?.resisting ? "#e5484d" : accent} strength="selected" />
          ) : null}
          {together.map((shape) => (
            <ShapeHighlight key={shape.id} model={skeleton} shape={shape} color={accent} strength="selected" />
          ))}
          {related.map((shape) => (
            <ShapeHighlight key={shape.id} model={skeleton} shape={shape} color={snapColor} strength="partner" />
          ))}
          {single?.kind === "circle" ? (
            <CircleHandles circle={single} color={drag?.resisting ? "#e5484d" : accent} paper={background} zoom={view.zoom} />
          ) : null}
          {single?.kind === "rect" ? <RectHandles rect={single} color={accent} paper={background} zoom={view.zoom} /> : null}
          <SnapLayer hints={hints} color={snapColor} zoom={view.zoom} />
          {start ? <StartMark at={start.at} color={start.hints.length > 0 ? snapColor : accent} zoom={view.zoom} /> : null}
        </g>
      </svg>

      {busy ? (
        <div aria-hidden className="absolute inset-x-0 top-0 z-20 h-[3px] animate-in bg-[var(--lime-9)] fill-mode-both delay-200 fade-in" />
      ) : null}
      {drag ? <PointerLabel drag={drag} scene={scene} drawing={drawing} size={frame} /> : null}
      <div className="pointer-events-none absolute inset-3 z-10 flex flex-col gap-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <ToolBar drawing={drawing} onPlace={(kind) => addShape(placedShape(drawing, kind, scene.centre))} />
          <SelectionBar drawing={drawing} scene={scene} onEditValues={onEditValues} />
        </div>
        <NoticeBar />
        <div className="mt-auto flex flex-wrap items-end gap-2">
          {isBlank(drawing) ? null : <OriginalBar />}
          <ZoomBar zoom={view.zoom} onZoom={zoomBy} onFit={() => setView(null)} onActual={() => setView(actualSize())} />
        </div>
      </div>
    </div>
  );
}
