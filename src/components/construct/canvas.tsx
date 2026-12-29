"use client";

import { CirclePlus, Eye, Image as ImageIcon, Maximize, Minus, PaintBucket, Pencil, Plus, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { clamp } from "@/lib/construct/geometry";
import { sceneOf, type Scene } from "@/lib/construct/scene";
import { findCircle, FIRST_CIRCLE, useStudio, type Drawing } from "@/lib/construct/store";
import { accentOf, contrast, themeOf } from "@/lib/construct/themes";
import type { LineShape, Pt, Shape } from "@/lib/construct/types";
import { cn } from "@/lib/utils";

import { CircleHandles, CropMarks, GuideLayer, LogoLayers, RegionLayer, ShapeHighlight } from "./drawing-layers";
import { useCanvasPointer, type DragInfo } from "./use-canvas-pointer";
import { actualSize, fitView, viewBox, zoomAt, type Size, type View } from "./view";

const ZOOM_STEP = 1.25;
const INFO_MS = 5000;

/** Floating controls keep their own dark surface so they read on every theme. */
const FLOAT =
  "pointer-events-auto flex items-center gap-0.5 rounded-xl border border-[var(--slate-6)] bg-[var(--slate-2)]/95 p-1 text-[var(--slate-12)] shadow-[0_4px_16px_rgba(0,0,0,.28)]";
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

const isInteractive = (element: Element | null) =>
  element !== null && element !== document.body && !(element instanceof SVGElement) && element.matches(":focus-visible");

/** Space held over the canvas turns the pointer into a hand, unless someone is using the keyboard elsewhere. */
function useSpacePan(over: React.RefObject<boolean>) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.code !== "Space" || !over.current || isInteractive(document.activeElement)) return;
      event.preventDefault();
      setHeld(true);
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === "Space") setHeld(false);
    };
    const off = () => setHeld(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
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

function PointerLabel({ drag, scene, drawing, size }: { drag: DragInfo; scene: Scene; drawing: Drawing; size: Size }) {
  const circle = findCircle(drawing, drag.id);
  const step = scene.labels[drag.id];
  let text = "";
  if (circle && drag.part === "rim") text = `R ${circle.r.toFixed(1)}`;
  else if (circle) text = `X ${circle.cx.toFixed(0)}  Y ${circle.cy.toFixed(0)}`;
  const line = drawing.run.model.shapes[drag.id];
  if (line?.kind === "line") text = linePosition(line);
  const flip = drag.at.x > size.width - 190;
  return (
    <div
      className="pointer-events-none absolute top-0 left-0 z-10 flex items-center gap-2 rounded-lg bg-[var(--slate-1)] px-2.5 py-1.5 font-mono text-[13px] whitespace-pre text-[var(--slate-12)] shadow-lg"
      style={{ transform: `translate(${drag.at.x + (flip ? -16 : 16)}px, ${clamp(drag.at.y - 44, 8, size.height - 48)}px) translateX(${flip ? "-100%" : "0"})` }}
    >
      {drag.part === "rim" && scene.scaled && step ? (
        <span className={cn("rounded px-1", drag.snapped ? "bg-[var(--lime-9)] text-[var(--lime-1)]" : "text-[var(--lime-11)]")}>{step}</span>
      ) : null}
      {text ? <span>{text}</span> : null}
      {drag.part === "rim" && scene.scaled && !step && !drag.resisting ? <span className="font-sans text-xs text-[var(--slate-11)]">Off scale</span> : null}
      {drag.resisting ? <span className="font-sans text-xs text-[var(--red-11)]">Can&apos;t stretch further</span> : null}
    </div>
  );
}

function ToolBar({ drawing, onAddCircle }: { drawing: Drawing; onAddCircle: () => void }) {
  const tool = useStudio((s) => s.tool);
  const setTool = useStudio((s) => s.setTool);
  return (
    <div className={cn(FLOAT, "absolute top-3 left-3")}>
      <Button variant="ghost" className={FLOAT_BUTTON} onClick={onAddCircle}>
        <CirclePlus />
        <span className="max-[699px]:sr-only">Add circle</span>
      </Button>
      {drawing.run.trace.kind === "outline" && drawing.run.trace.regions.length > 0 ? (
        <Button
          variant="ghost"
          aria-pressed={tool === "regions"}
          className={cn(FLOAT_BUTTON, "aria-pressed:bg-[var(--lime-9)] aria-pressed:text-[var(--lime-1)] aria-pressed:hover:bg-[var(--lime-10)] aria-pressed:hover:text-[var(--lime-1)]")}
          onClick={() => setTool(tool === "regions" ? "select" : "regions")}
        >
          <PaintBucket />
          <span className="max-[699px]:sr-only">Filled areas</span>
        </Button>
      ) : null}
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
    <div className={cn(FLOAT, "absolute bottom-3 left-3 pl-3")}>
      <ImageIcon className="size-4 text-[var(--slate-11)]" aria-hidden />
      <span id="original-label" className="ml-1.5 text-[13px] max-[480px]:sr-only">
        Original
      </span>
      <Slider
        aria-labelledby="original-label"
        value={[Math.round(original * 100)]}
        onValueChange={(next) => setOriginal((Array.isArray(next) ? next[0] : next) / 100)}
        className="mx-3 w-24 py-2.5 data-horizontal:w-24 [&_[data-slot=slider-thumb]]:size-3.5 [&_[data-slot=slider-track]]:bg-[var(--slate-6)]"
      />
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
          if (event.key === " " || event.key === "Enter") setComparing(true);
        }}
        onKeyUp={hold(false)}
        onBlur={hold(false)}
        onContextMenu={(event) => event.preventDefault()}
      >
        <Eye />
        <span className="max-[480px]:sr-only">Hold to compare</span>
      </Button>
    </div>
  );
}

function ZoomBar({ zoom, onZoom, onFit, onActual }: { zoom: number; onZoom: (factor: number) => void; onFit: () => void; onActual: () => void }) {
  return (
    <div className={cn(FLOAT, "absolute right-3 bottom-3")}>
      <Button variant="ghost" size="icon" className={cn(FLOAT_BUTTON, "px-0 max-[480px]:hidden")} aria-label="Zoom out" title="Zoom out (−)" onClick={() => onZoom(1 / ZOOM_STEP)}>
        <Minus />
      </Button>
      <Button variant="ghost" className={cn(FLOAT_BUTTON, "w-14 px-0 font-mono text-xs")} aria-label={`Zoom ${Math.round(zoom * 100)}%. Set to 100%`} title="Actual size, 100%" onClick={onActual}>
        {Math.round(zoom * 100)}%
      </Button>
      <Button variant="ghost" size="icon" className={cn(FLOAT_BUTTON, "px-0 max-[480px]:hidden")} aria-label="Zoom in" title="Zoom in (+)" onClick={() => onZoom(ZOOM_STEP)}>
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
        "absolute top-16 left-1/2 z-20 flex w-max max-w-[min(460px,calc(100%-24px))] -translate-x-1/2 items-start gap-3 rounded-xl border bg-[var(--slate-2)] py-2 pr-2 pl-3.5 text-[13px] leading-5 text-[var(--slate-12)] shadow-xl",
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

/** One line that says what is selected, or what can be done. */
function SelectionBar({ drawing, scene, onEditValues }: { drawing: Drawing; scene: Scene; onEditValues: (id: string) => void }) {
  const selection = useStudio((s) => s.selection);
  const tool = useStudio((s) => s.tool);
  const setTool = useStudio((s) => s.setTool);
  const removeShape = useStudio((s) => s.removeShape);
  const place = "absolute top-3 right-3";

  if (tool === "regions") {
    return (
      <div className={cn(FLOAT, place, "pl-3.5")}>
        <span className="mr-2 text-[13px]">
          <span className="max-[699px]:hidden">Click an area to fill or empty it</span>
          <span className="min-[700px]:hidden">Tap an area to fill it</span>
        </span>
        <Button className="h-8 px-3 text-[13px]" onClick={() => setTool("select")}>
          Done
        </Button>
      </div>
    );
  }
  const shape: Shape | undefined = selection ? (findCircle(drawing, selection) ?? drawing.run.model.shapes[selection]) : undefined;
  if (!shape || !selection) return null;
  const added = drawing.custom.some((c) => c.id === selection);
  return (
    <div className={cn(FLOAT, place, "pl-3.5")}>
      <span className="mr-2 text-[13px]">{added ? "Added circle" : shape.kind === "circle" ? "Circle" : "Straight edge"}</span>
      {shape.kind === "circle" ? (
        <span className="mr-1 flex items-center gap-2 font-mono text-[13px]">
          {scene.labels[selection] ? (
            <span className="text-[var(--lime-11)]">{scene.labels[selection]}</span>
          ) : scene.scaled ? (
            <span className="font-sans text-xs text-[var(--slate-11)]">Off scale</span>
          ) : null}
          <span>R {shape.r.toFixed(1)}</span>
        </span>
      ) : null}
      <Button variant="ghost" size="icon" className={cn(FLOAT_BUTTON, "px-0")} aria-label="Edit values" title="Edit values" onClick={() => onEditValues(selection)}>
        <Pencil />
      </Button>
      {added ? (
        <Button variant="ghost" size="icon" className={cn(FLOAT_BUTTON, "px-0")} aria-label="Delete circle" title="Delete circle (Del)" onClick={() => removeShape(selection)}>
          <Trash2 />
        </Button>
      ) : null}
    </div>
  );
}

export function Canvas({ onEditValues }: { onEditValues: (id: string) => void }) {
  const drawing = useStudio((s) => s.drawing);
  const selection = useStudio((s) => s.selection);
  const hover = useStudio((s) => s.hover);
  const tool = useStudio((s) => s.tool);
  const busy = useStudio((s) => s.busy);
  const original = useStudio((s) => s.original);
  const comparing = useStudio((s) => s.comparing);
  const addCircle = useStudio((s) => s.addCircle);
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
  const { drag, cursor, handlers } = useCanvasPointer({ size: frame, view, setView, scene, panning });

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
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || target.closest("input, textarea, select, [contenteditable]")) return;
      if (event.key === "+" || event.key === "=") zoomBy(ZOOM_STEP);
      else if (event.key === "-") zoomBy(1 / ZOOM_STEP);
      else if (event.key === "0") setView(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomBy]);

  if (!drawing || !scene) return null;

  const { run, style } = drawing;
  const { model } = scene;
  const theme = themeOf(style);
  const accent = accentOf(style);
  const background = style.background ?? "#ffffff";
  const light = contrast(background, "#000000") > 8;
  const shapeOf = (id: string | null) => (id ? (findCircle(drawing, id) ?? model.shapes[id] ?? null) : null);
  const selected = tool === "select" ? shapeOf(selection) : null;
  const hovered = tool === "select" && hover !== selection ? shapeOf(hover) : null;
  const partnerOf = (id: string | undefined) => {
    const pair = model.pairs.find((p) => id !== undefined && p.includes(id) && p[0] !== p[1]);
    return pair ? model.shapes[pair[0] === id ? pair[1] : pair[0]] : null;
  };
  const partner = partnerOf(hovered?.id ?? selected?.id);
  const { imageBox } = run.trace;
  const editingRegions = tool === "regions";

  return (
    <div
      ref={ref}
      className="relative min-h-0 min-w-0 flex-1 overflow-hidden"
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
        aria-label="Drawing. Drag the rim of a circle to resize it and its centre to move it. With a circle selected, the arrow keys move it and the square bracket keys resize it."
        tabIndex={0}
        viewBox={viewBox(view, frame)}
        className={cn("absolute inset-0 size-full touch-none outline-none select-none", !size && "invisible")}
        style={{ cursor: editingRegions && cursor === "default" ? "grab" : cursor }}
        {...handlers}
      >
        <CropMarks color={theme.ink} zoom={view.zoom} />
        <image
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
        />
        <g visibility={comparing ? "hidden" : undefined}>
          <g opacity={editingRegions ? 0.35 : 1}>
            <LogoLayers model={model} style={style} />
          </g>
          {editingRegions ? (
            <RegionLayer regions={run.trace.regions} color={accent} onToggle={toggleRegion} />
          ) : (
            <GuideLayer items={scene.guides} style={style} zoom={view.zoom} />
          )}
          {partner ? <ShapeHighlight model={model} shape={partner} color={accent} strength="partner" /> : null}
          {hovered ? <ShapeHighlight model={model} shape={hovered} color={accent} strength="hover" /> : null}
          {selected ? (
            <ShapeHighlight model={model} shape={selected} color={drag?.resisting ? "#e5484d" : accent} strength="selected" />
          ) : null}
          {selected?.kind === "circle" ? (
            <CircleHandles circle={selected} color={drag?.resisting ? "#e5484d" : accent} paper={background} zoom={view.zoom} />
          ) : null}
        </g>
      </svg>

      {busy ? (
        <div aria-hidden className="absolute inset-x-0 top-0 z-20 h-[3px] animate-in bg-[var(--lime-9)] fill-mode-both delay-200 fade-in" />
      ) : null}
      {drag ? <PointerLabel drag={drag} scene={scene} drawing={drawing} size={frame} /> : null}
      <NoticeBar />
      <div className="pointer-events-none absolute inset-0">
        <ToolBar drawing={drawing} onAddCircle={() => addCircle({ x: view.x, y: view.y }, FIRST_CIRCLE)} />
        <SelectionBar drawing={drawing} scene={scene} onEditValues={onEditValues} />
        <OriginalBar />
        <ZoomBar zoom={view.zoom} onZoom={zoomBy} onFit={() => setView(null)} onActual={() => setView(actualSize())} />
      </div>
    </div>
  );
}
