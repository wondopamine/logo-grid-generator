"use client";

import { ChevronDown, Eye, EyeOff, Magnet, PaintBucket, Trash2 } from "lucide-react";
import { memo, useDeferredValue, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { drift } from "@/lib/construct/drift";
import { isEdited, type PipelineRun } from "@/lib/construct/pipeline";
import { snapRadius } from "@/lib/construct/proportions";
import { sceneOf } from "@/lib/construct/scene";
import { useStudio, type Drawing } from "@/lib/construct/store";
import { contrast, isThemeInk, themeOf, THEMES } from "@/lib/construct/themes";
import { ARTWORK_SIZE, type CircleShape, type GuideSettings, type LineShape, type SourceKind } from "@/lib/construct/types";
import { cn } from "@/lib/utils";

import { ColorInput, Note, NumberInput, Segmented, SliderField, SwitchField } from "./controls";

const KINDS = [
  { value: "solid", label: "Solid" },
  { value: "outline", label: "Outline" },
  { value: "line", label: "Line" },
] as const;

const KIND_NOTES: Record<SourceKind, string> = {
  solid: "The filled areas are the logo.",
  outline: "The pen line is the edge of a filled shape.",
  line: "The pen line itself is the logo, redrawn at one even width.",
};

/** Tenths of a percent of the logo's size. Beyond this the eye sees that the drawing is off. */
const POOR_FIT = 30;

const percent = (v: number) => `${Math.round(v * 100)}%`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function SourceSection({ drawing }: { drawing: Drawing }) {
  const options = useStudio((s) => s.options);
  const setTrace = useStudio((s) => s.setTrace);
  const setDetail = useStudio((s) => s.setDetail);
  const endGesture = useStudio((s) => s.endGesture);
  const tool = useStudio((s) => s.tool);
  const setTool = useStudio((s) => s.setTool);
  const { trace, detail } = drawing.run;
  const kind = options.trace.kind === "auto" ? trace.kind : options.trace.kind;

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Segmented label="How to read the upload" value={kind} options={KINDS} onChange={(value) => setTrace({ kind: value })} />
        <Note>
          {`${KIND_NOTES[kind]} ${
            options.trace.kind === "auto"
              ? "Detected for you; switch it if that looks wrong."
              : kind !== trace.detectedKind
                ? `This upload looked like ${KINDS.find((k) => k.value === trace.detectedKind)?.label} to us.`
                : ""
          }`}
        </Note>
      </div>
      <SliderField
        label="Detail"
        value={Math.round((options.detail ?? detail) * 100)}
        ends={["Simple", "Exact"]}
        onChange={(value) => setDetail(value / 100, true)}
        onCommit={endGesture}
      />
      {kind === "outline" ? (
        <SliderField
          label="Close gaps"
          value={Math.round(options.trace.gapClose * 100)}
          readout={percent(options.trace.gapClose)}
          onChange={(value) => setTrace({ gapClose: value / 100 }, true)}
          onCommit={endGesture}
        />
      ) : null}
      <SwitchField
        label="Mirror left and right"
        checked={options.trace.mirror === "auto" ? trace.mirror.applied : options.trace.mirror === "on"}
        onChange={(on) => setTrace({ mirror: on ? "on" : "off" })}
      />
      {kind === "outline" && trace.regions.length > 0 ? (
        <Button variant="outline" className="h-8 w-full text-[13px] max-[899px]:h-10" aria-pressed={tool === "regions"} onClick={() => setTool(tool === "regions" ? "select" : "regions")}>
          <PaintBucket />
          {tool === "regions" ? "Done with filled areas" : "Edit filled areas"}
        </Button>
      ) : null}
    </div>
  );
}

/** The state of the drawing in numbers that are measured, always against the upload itself. */
const ProportionReadout = memo(function ProportionReadout({ run }: { run: PipelineRun }) {
  const { report, model, trace, options } = run;
  const { system } = options.proportions;
  // Rounded up, so that the claim holds.
  const tenths = Math.max(1, Math.ceil((drift(trace, model) / ARTWORK_SIZE) * 1000));
  const share = `${(tenths / 10).toFixed(1)}% of the logo's size`;
  if (system === "none") {
    const lines = Object.values(model.shapes).length - report.total;
    const counts = [report.total > 0 && plural(report.total, "circle"), lines > 0 && plural(lines, "straight edge")];
    const parts = `Built from ${counts.filter(Boolean).join(" and ")}.`;
    const match = isEdited(run)
      ? `Your edits moved the outline by up to ${share}.`
      : tenths > POOR_FIT
        ? `In places the outline misses your upload by ${share}. Try another Detail setting or a larger image.`
        : `The outline follows your upload to within ${share}.`;
    return <Note>{`${parts} ${match}`}</Note>;
  }
  const golden = system === "golden";
  const unit = report.unit.toFixed(1);
  const scale = golden ? ` φ⁰ is a radius of ${unit}; each step is × 1.618.` : ` One module is ${unit}.`;
  const without = golden ? "No circles here, so the golden ratio changes nothing." : "No circles here. Only level and upright edges can follow the grid.";
  const moved = golden && report.total === 0 ? "" : `The outline moved by up to ${share}.`;
  const result = `${report.onScale} of ${plural(report.total, "circle")} on ${golden ? "the golden scale" : "the grid"}.`;
  return (
    <Note>
      <span className="block text-[var(--slate-12)]">{report.total > 0 ? result : without}</span>
      {moved + (report.unit > 0 ? scale : "")}
    </Note>
  );
});

function ProportionSection({ drawing }: { drawing: Drawing }) {
  const { system, strength, halfSteps, divisions } = useStudio((s) => s.options.proportions);
  const setProportions = useStudio((s) => s.setProportions);
  const endGesture = useStudio((s) => s.endGesture);
  return (
    <div className="space-y-4">
      <Segmented
        label="Proportion system"
        value={system}
        options={[
          { value: "none", label: "As drawn" },
          { value: "golden", label: "Golden ratio" },
          { value: "grid", label: "Grid" },
        ]}
        onChange={(value) => setProportions({ system: value })}
      />
      {system !== "none" ? (
        <SliderField
          label="Strength"
          value={Math.round(strength * 100)}
          readout={percent(strength)}
          onChange={(value) => setProportions({ strength: value / 100 }, true)}
          onCommit={endGesture}
        />
      ) : null}
      {system === "golden" ? (
        <SwitchField
          label="Allow half steps"
          hint="Closer to the drawing, less strict"
          checked={halfSteps}
          onChange={(on) => setProportions({ halfSteps: on })}
        />
      ) : null}
      {system === "grid" ? (
        <SliderField
          label="Modules across the logo"
          min={8}
          max={64}
          value={divisions}
          readout={String(divisions)}
          onChange={(value) => setProportions({ divisions: value }, true)}
          onCommit={endGesture}
        />
      ) : null}
      <ProportionReadout run={drawing.run} />
    </div>
  );
}

const GUIDE_GROUPS: { title: string; items: { key: Exclude<keyof GuideSettings, "maxCircles">; label: string }[] }[] = [
  {
    title: "What the logo is built from",
    items: [
      { key: "circles", label: "Circles" },
      { key: "lines", label: "Straight edges" },
      { key: "centers", label: "Circle centres" },
      { key: "links", label: "Lines between centres" },
      { key: "labels", label: "Radius labels" },
    ],
  },
  {
    title: "Around the logo",
    items: [
      { key: "axes", label: "Centre axes" },
      { key: "extents", label: "Outer edges" },
      { key: "diagonals", label: "Diagonals" },
      { key: "modules", label: "Module grid" },
    ],
  },
  {
    title: "Golden ratio overlays",
    items: [
      { key: "goldenRect", label: "Golden rectangle" },
      { key: "goldenSpiral", label: "Golden spiral" },
      { key: "phiCircles", label: "Rings at golden steps" },
    ],
  },
];

function ConstructionSection({ drawing }: { drawing: Drawing }) {
  const setGuides = useStudio((s) => s.setGuides);
  const endGesture = useStudio((s) => s.endGesture);
  const { guides, run } = drawing;
  const total = Math.max(2, run.report.total);
  const shown = Math.min(guides.maxCircles, total);
  return (
    <div className="space-y-4">
      {GUIDE_GROUPS.map((group, i) => (
        <fieldset key={group.title}>
          <legend className="mb-1.5 text-xs text-[var(--slate-11)]">{group.title}</legend>
          {group.items.map(({ key, label }) => (
            <SwitchField key={key} label={label} checked={guides[key]} onChange={(on) => setGuides({ [key]: on })} />
          ))}
          {i === 0 && total > 2 ? (
            <div className="mt-2">
              <SliderField
                label="Circles shown"
                min={1}
                max={total}
                value={shown}
                readout={shown === total ? `all ${total}` : `${shown} of ${total}`}
                disabled={!guides.circles}
                onChange={(value) => setGuides({ maxCircles: value }, true)}
                onCommit={endGesture}
              />
            </div>
          ) : null}
        </fieldset>
      ))}
    </div>
  );
}

function LookSection({ drawing }: { drawing: Drawing }) {
  const setStyle = useStudio((s) => s.setStyle);
  const setTheme = useStudio((s) => s.setTheme);
  const endGesture = useStudio((s) => s.endGesture);
  const { style } = drawing;
  const theme = themeOf(style);
  // Near the theme's ink but not equal to it: this one is the user's choice and is exported.
  const ownInk = contrast(theme.background, "#ffffff") < 4 ? "#111111" : "#fafafa";
  return (
    <div className="space-y-4">
      <div role="group" aria-label="Theme" className="grid grid-cols-4 gap-2">
        {THEMES.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={theme.id === option.id}
            onClick={() => setTheme(option.id)}
            className="group rounded-lg text-xs text-[var(--slate-11)] outline-none aria-pressed:text-[var(--slate-12)]"
          >
            <span
              className="mb-1.5 grid h-11 place-items-center rounded-lg border border-[var(--slate-6)] group-focus-visible:ring-2 group-focus-visible:ring-[var(--lime-9)] group-aria-pressed:border-[var(--lime-9)]"
              style={{ backgroundColor: option.background }}
            >
              <svg viewBox="0 0 44 28" className="h-7" aria-hidden>
                <path d="M22 5a9 9 0 0 1 0 18a9 9 0 0 1 0-18m0 4.5a4.5 4.5 0 0 0 0 9a4.5 4.5 0 0 0 0-9" fill={option.ink} />
                <path d="M4 14h36M22 1v26M13 1v26M31 1v26" fill="none" stroke={option.grid[0]} strokeWidth={0.9} />
              </svg>
            </span>
            {option.name}
          </button>
        ))}
      </div>
      <div className="space-y-2">
        <span className="text-[13px] text-[var(--slate-12)]">Logo</span>
        <Segmented
          label="Logo look"
          value={style.look === "hidden" ? "outline" : style.look}
          options={[
            { value: "solid", label: "Solid" },
            { value: "tint", label: "Tint" },
            { value: "outline", label: "Outline" },
          ]}
          onChange={(look) => setStyle({ look })}
        />
      </div>
      <div className="space-y-2">
        <span className="text-[13px] text-[var(--slate-12)]">Logo colour</span>
        <div className="flex items-center gap-2">
          <div className="flex-1">
            <Segmented
              label="Logo colour"
              value={style.logoColor ? "custom" : "upload"}
              options={[
                { value: "upload", label: "From upload" },
                { value: "custom", label: "One colour" },
              ]}
              onChange={(value) => setStyle({ logoColor: value === "upload" ? null : ownInk })}
            />
          </div>
          {style.logoColor ? (
            <ColorInput label="Logo colour" value={style.logoColor} onChange={(logoColor) => setStyle({ logoColor }, true)} onCommit={endGesture} />
          ) : null}
        </div>
        {isThemeInk(style.logoColor) ? <Note>Shown in this colour so it stands out here. Logo exports keep the colours of your upload.</Note> : null}
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] text-[var(--slate-12)]">Grid colour</span>
        <div className="flex items-center gap-2">
          {theme.grid.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={`Grid colour ${color}`}
              aria-pressed={style.gridColor === color}
              onClick={() => setStyle({ gridColor: color })}
              className="size-6 rounded-full border-2 border-[var(--slate-2)] ring-1 ring-[var(--slate-7)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--lime-9)] aria-pressed:ring-2 aria-pressed:ring-[var(--slate-12)] max-[899px]:size-9"
              style={{ backgroundColor: color }}
            />
          ))}
          <ColorInput label="Grid colour" value={style.gridColor} onChange={(gridColor) => setStyle({ gridColor }, true)} onCommit={endGesture} />
        </div>
      </div>
      <SliderField
        label="Line weight"
        min={0.5}
        max={4}
        step={0.25}
        value={style.lineWidth}
        readout={style.lineWidth.toFixed(2)}
        onChange={(lineWidth) => setStyle({ lineWidth }, true)}
        onCommit={endGesture}
      />
      <SliderField
        label="Grid strength"
        min={10}
        value={Math.round(style.gridOpacity * 100)}
        readout={percent(style.gridOpacity)}
        onChange={(value) => setStyle({ gridOpacity: value / 100 }, true)}
        onCommit={endGesture}
      />
    </div>
  );
}

function ShapeValues({ shape, drawing, added }: { shape: CircleShape | LineShape; drawing: Drawing; added: boolean }) {
  const setShape = useStudio((s) => s.setShape);
  const removeShape = useStudio((s) => s.removeShape);
  const { options, report } = drawing.run;
  if (shape.kind === "line") {
    const degrees = (shape.angle * 180) / Math.PI;
    return (
      <div className="grid grid-cols-2 gap-1.5 px-2 pb-2.5">
        <NumberInput label="°" name="Angle in degrees" value={degrees} onChange={(v) => setShape(shape.id, { angle: (v * Math.PI) / 180 }, "Turn line")} />
        <NumberInput label="Pos" name="Position" value={shape.offset} onChange={(offset) => setShape(shape.id, { offset }, "Move line")} />
      </div>
    );
  }
  const canSnap = options.proportions.system !== "none" && report.unit > 0;
  const onScale = canSnap && sceneOf(drawing).labels[shape.id] !== undefined;
  return (
    <div className="space-y-1.5 px-2 pb-2.5">
      <div className="grid grid-cols-3 gap-1.5">
        <NumberInput label="X" name="Centre X" value={shape.cx} onChange={(cx) => setShape(shape.id, { cx }, "Move circle")} />
        <NumberInput label="Y" name="Centre Y" value={shape.cy} onChange={(cy) => setShape(shape.id, { cy }, "Move circle")} />
        <NumberInput label="R" name="Radius" min={2} value={shape.r} onChange={(r) => setShape(shape.id, { r }, "Resize circle")} />
      </div>
      <div className="flex gap-1.5">
        <Button
          variant="outline"
          className="h-8 flex-1 text-[13px] max-[899px]:h-10"
          disabled={!canSnap || onScale}
          title={canSnap ? undefined : "Choose Golden ratio or Grid first"}
          onClick={() => setShape(shape.id, { r: snapRadius(shape.r, options.proportions, report.unit) }, "Snap to scale")}
        >
          <Magnet />
          {onScale ? "On the scale" : "Snap to scale"}
        </Button>
        {added ? (
          <Button variant="outline" size="icon" className="max-[899px]:size-10" aria-label="Delete circle" onClick={() => removeShape(shape.id)}>
            <Trash2 />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function CirclesSection({ drawing }: { drawing: Drawing }) {
  const selection = useStudio((s) => s.selection);
  const hover = useStudio((s) => s.hover);
  const select = useStudio((s) => s.select);
  const setHover = useStudio((s) => s.setHover);
  const toggleHidden = useStudio((s) => s.toggleHidden);
  const resetEdits = useStudio((s) => s.resetEdits);
  const { labels, model, scaled } = sceneOf(drawing);
  const added = new Set(drawing.custom.map((c) => c.id));
  const circles: CircleShape[] = [
    ...Object.values(model.shapes).filter((s): s is CircleShape => s.kind === "circle"),
    ...drawing.custom.map((c): CircleShape => ({ ...c, kind: "circle" })),
  ].sort((a, b) => b.r - a.r);
  const line = selection ? model.shapes[selection] : undefined;

  return (
    <div className="space-y-3">
      {isEdited(drawing.run) ? (
        <div className="flex items-center justify-between gap-3 rounded-lg bg-[var(--slate-3)] py-1.5 pr-1.5 pl-3">
          <span className="text-xs text-[var(--slate-11)]">Outline edited by hand</span>
          <Button variant="outline" size="sm" className="text-xs" onClick={resetEdits}>
            Reset edits
          </Button>
        </div>
      ) : null}
      {line?.kind === "line" ? (
        <div id={`shape-${line.id}`} className="rounded-lg bg-[var(--slate-4)]">
          <div className="flex h-9 items-center px-2 text-[13px]">Straight edge</div>
          <ShapeValues key={line.id} shape={line} drawing={drawing} added={false} />
        </div>
      ) : null}
      {circles.length === 0 ? <Note>This logo has only straight edges. Use Add circle to draw your own.</Note> : null}
      <ul className="space-y-px">
        {circles.map((circle) => {
          const active = selection === circle.id;
          const hidden = drawing.hidden.has(circle.id);
          const name = labels[circle.id] ?? (scaled ? "Off scale" : added.has(circle.id) ? "Added" : "Circle");
          return (
            <li
              key={circle.id}
              id={`shape-${circle.id}`}
              className={cn("rounded-lg", active ? "bg-[var(--slate-4)]" : hover === circle.id && "bg-[var(--slate-3)]")}
              onPointerEnter={() => setHover(circle.id)}
              onPointerLeave={() => setHover(null)}
            >
              <div className="flex h-9 items-center max-[899px]:h-11">
                <button
                  type="button"
                  aria-expanded={active}
                  onClick={() => select(active ? null : circle.id)}
                  className="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-lg pl-2 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--lime-9)]"
                >
                  <svg viewBox="0 0 20 20" className="size-5 shrink-0" aria-hidden>
                    <circle
                      cx={10}
                      cy={10}
                      r={Math.max(2, 8 * Math.sqrt(circle.r / circles[0].r))}
                      fill="none"
                      stroke={active ? "var(--lime-9)" : "var(--slate-10)"}
                      strokeWidth={1.5}
                      strokeDasharray={added.has(circle.id) ? "2 2" : undefined}
                    />
                  </svg>
                  <span className={cn("truncate", hidden && "text-[var(--slate-10)]")}>{name}</span>
                  <span className="ml-auto font-mono text-xs text-[var(--slate-11)]">R {circle.r.toFixed(1)}</span>
                </button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="mr-0.5 text-[var(--slate-11)] max-[899px]:size-10"
                  aria-label={`${hidden ? "Show" : "Hide"} circle with radius ${circle.r.toFixed(1)}`}
                  aria-pressed={!hidden}
                  onClick={() => toggleHidden(circle.id)}
                >
                  {hidden ? <EyeOff /> : <Eye />}
                </Button>
              </div>
              {active ? <ShapeValues shape={circle} drawing={drawing} added={added.has(circle.id)} /> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const SECTIONS = [
  { id: "source", title: "Source", Body: SourceSection },
  { id: "proportions", title: "Proportions", Body: ProportionSection },
  { id: "construction", title: "Construction", Body: ConstructionSection },
  { id: "look", title: "Look", Body: LookSection },
  { id: "circles", title: "Circles", Body: CirclesSection },
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];

interface Reveal {
  /** The shape whose values should come into view, and how often that was asked for. */
  id: string;
  count: number;
}

const Sections = memo(function Sections({ drawing, reveal }: { drawing: Drawing; reveal: Reveal | null }) {
  const [open, setOpen] = useState<ReadonlySet<SectionId>>(new Set<SectionId>(["source", "proportions", "circles"]));
  /** Narrow screens show one section at a time in a sheet; null is the closed sheet. */
  const [tab, setTab] = useState<SectionId | null>("proportions");
  const [seen, setSeen] = useState(reveal);

  if (reveal !== seen) {
    setSeen(reveal);
    if (reveal) {
      setOpen(new Set(open).add("circles"));
      setTab("circles");
    }
  }

  useEffect(() => {
    if (!reveal) return;
    const row = document.getElementById(`shape-${reveal.id}`);
    row?.scrollIntoView({ block: "center" });
    const field = row?.querySelector<HTMLInputElement>('input[aria-label="Radius"]') ?? row?.querySelector("input");
    field?.focus({ preventScroll: true });
  }, [reveal]);

  const toggle = (id: SectionId) => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    setOpen(next);
  };

  return (
    <aside
      aria-label="Settings"
      className="flex min-h-0 shrink-0 flex-col border-[var(--slate-6)] bg-[var(--slate-2)] max-[899px]:rounded-t-2xl max-[899px]:border-t min-[900px]:w-80 min-[900px]:border-l"
    >
      <div className="flex shrink-0 gap-1 overflow-x-auto px-2 py-1.5 [scrollbar-width:none] min-[900px]:hidden">
        {SECTIONS.map(({ id, title }) => (
          <button
            key={id}
            type="button"
            aria-expanded={tab === id}
            onClick={() => setTab(tab === id ? null : id)}
            className="h-10 flex-1 rounded-lg px-2 text-[13px] font-medium text-[var(--slate-11)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--lime-9)] aria-expanded:bg-[var(--slate-4)] aria-expanded:text-[var(--slate-12)]"
          >
            {title}
          </button>
        ))}
      </div>
      <div className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain", tab ? "max-[899px]:h-[38dvh] max-[899px]:flex-none" : "max-[899px]:hidden")}>
        {SECTIONS.map(({ id, title, Body }) => (
          <section key={id} className={cn("border-[var(--slate-5)] not-last:min-[900px]:border-b", tab !== id && "max-[899px]:hidden")}>
            <h2 className="max-[899px]:hidden">
              <button
                type="button"
                aria-expanded={open.has(id)}
                onClick={() => toggle(id)}
                className="flex h-11 w-full items-center justify-between px-4 text-[13px] font-semibold text-[var(--slate-12)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--lime-9)] focus-visible:ring-inset"
              >
                {title}
                <ChevronDown className={cn("size-4 text-[var(--slate-11)] transition-transform motion-reduce:transition-none", !open.has(id) && "-rotate-90")} />
              </button>
            </h2>
            <div className={cn("px-4 pt-1 pb-5 max-[899px]:pt-3", !open.has(id) && "min-[900px]:hidden")}>
              <Body drawing={drawing} />
            </div>
          </section>
        ))}
      </div>
    </aside>
  );
});

/** Nothing but the outline differs, as during a drag on the canvas. */
const sameSettings = (a: Drawing, b: Drawing) =>
  a.upload === b.upload && a.style === b.style && a.guides === b.guides && a.hidden === b.hidden;

export function Panel({ reveal }: { reveal: Reveal | null }) {
  const drawing = useStudio((s) => s.drawing);
  const settled = useDeferredValue(drawing);
  if (!drawing) return null;
  // While a circle is dragged the canvas comes first and the numbers catch up in between.
  // What the controls set themselves has to show at once, or they would flick back.
  return <Sections drawing={settled && sameSettings(settled, drawing) ? settled : drawing} reveal={reveal} />;
}
