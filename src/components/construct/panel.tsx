"use client";

import { AlignCenterVertical, ArrowDown, ArrowUp, ChevronDown, Copy, CopyCheck, Eye, EyeOff, FlipHorizontal2, Magnet, Maximize2, Minimize2, PaintBucket, Trash2 } from "lucide-react";
import { memo, useDeferredValue, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { cornerRadius } from "@/lib/construct/added";
import type { AddedRect, AddedShape } from "@/lib/construct/combine";
import { drift } from "@/lib/construct/drift";
import { blocksOf, isWaiting, moveInOrder } from "@/lib/construct/groups";
import { isEdited, type PipelineRun } from "@/lib/construct/pipeline";
import { sceneOf } from "@/lib/construct/scene";
import { chosen, chosenGroup, isBlank, logoColors, useStudio, type Drawing } from "@/lib/construct/store";
import { distinctCircles } from "@/lib/construct/proportions";
import { inOwnColors, themeOf, THEMES } from "@/lib/construct/themes";
import { ARTWORK_SIZE, type CircleShape, type GuideSettings, type LineShape, type LogoModel, type SourceKind } from "@/lib/construct/types";
import { cn } from "@/lib/utils";

import { ColorInput, Note, NumberInput, OpSwitch, Segmented, SliderField, SwitchField } from "./controls";
import { deleteShapes } from "./use-shortcuts";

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

/** One decimal, and none when it would be a zero. */
const tenths = (v: number) => String(Number(v.toFixed(1)));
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

const partsList = (circles: number, lines: number) =>
  [circles > 0 && plural(circles, "circle"), lines > 0 && plural(lines, "straight edge")].filter(Boolean).join(" and ");

/** How far the traced outline is from the upload. Shapes the user added are not in it: they were never meant to match. */
const UploadMatch = memo(function UploadMatch({ run, shapes }: { run: PipelineRun; shapes: boolean }) {
  const { trace, model, options } = run;
  // Rounded up, so that the claim holds.
  const tenths = Math.max(1, Math.ceil((drift(trace, model) / ARTWORK_SIZE) * 1000));
  // The most there is: an edge of the upload has nothing left to go with it.
  const missing = tenths >= 1000;
  const share = `${(tenths / 10).toFixed(1)}% of the logo's size`;
  const outline = shapes ? "Without your shapes, the outline" : "The outline";
  if (options.proportions.system !== "none") {
    const golden = options.proportions.system === "golden";
    if (missing) return <>Part of your upload is no longer in the outline.</>;
    return golden && run.report.total === 0 ? null : <>{`${outline} moved by up to ${share}.`}</>;
  }
  if (isEdited(run)) return missing ? <>Part of your upload is no longer in the outline.</> : <>{`Your edits moved the outline by up to ${share}.`}</>;
  if (missing) return <>Part of your upload is missing from the outline. Raise Detail, or use a larger image.</>;
  if (tenths > POOR_FIT) return <>{`In places the outline misses your upload by ${share}. Try another Detail setting or a larger image.`}</>;
  return <>{`${outline} follows your upload to within ${share}.`}</>;
});

/** Straight stretches of outline. One line can draw several, as the sides of a cross do. */
const straightEdges = ({ layers, shapes }: LogoModel) =>
  layers.flatMap((layer) => layer.loops.flatMap((loop) => loop.segments)).filter((s) => shapes[s.shape].kind === "line").length;

/** What the system does to the next shape, for a drawing that has none yet. */
function ruleFor(golden: boolean, snapping: boolean): string {
  if (!snapping) return `Snap is off, so what you draw can have any size${golden ? "" : " and place"}.`;
  return golden
    ? "Circles you draw take a golden size, or stop where they touch something. Hold Alt for any size."
    : "What you draw goes to the grid, or stops where it touches something. Hold Alt to place it freely.";
}

/** The state of the drawing in numbers that are measured: the proportions of the finished logo, and its distance from the upload. */
function ProportionReadout({ drawing }: { drawing: Drawing }) {
  const { run, custom } = drawing;
  const { report, skeleton: model } = sceneOf(drawing);
  const snapping = useStudio((s) => s.snapping);
  const { system, halfSteps } = run.options.proportions;
  const blank = isBlank(drawing);
  const empty = model.layers.every((layer) => layer.loops.length === 0);
  const match = blank ? null : <UploadMatch run={run} shapes={custom.some((c) => c.op !== "guide")} />;
  if (system === "none") {
    return (
      <Note>
        {empty ? "Nothing drawn yet." : `Built from ${partsList(report.total, straightEdges(model))}.`} {match}
      </Note>
    );
  }
  const golden = system === "golden";
  const unit = report.unit.toFixed(1);
  const scale = golden ? `Step 1 is a radius of ${unit}. Each next step is × ${halfSteps ? "1.272, the root of 1.618" : "1.618"}.` : `One module is ${unit}.`;
  const without = blank
    ? empty
      ? ruleFor(golden, snapping)
      : "No circles yet."
    : golden
      ? "No circles here, so the golden ratio changes nothing."
      : "No circles here. Only level and upright edges can follow the grid.";
  const result = `${report.onScale} of ${plural(report.total, "circle")} on ${golden ? "the golden scale" : "the grid"}.`;
  return (
    <Note>
      <span className="block text-[var(--slate-12)]">{report.total > 0 ? result : without}</span>
      {match} {report.unit > 0 ? scale : null}
    </Note>
  );
}

function ProportionSection({ drawing }: { drawing: Drawing }) {
  const { system, strength, halfSteps, divisions } = useStudio((s) => s.options.proportions);
  const setProportions = useStudio((s) => s.setProportions);
  const endGesture = useStudio((s) => s.endGesture);
  const blank = isBlank(drawing);
  return (
    <div className="space-y-4">
      <Segmented
        label="Proportion system"
        value={system}
        options={[
          { value: "none", label: blank ? "Free" : "As drawn" },
          { value: "golden", label: "Golden ratio" },
          { value: "grid", label: "Grid" },
        ]}
        onChange={(value) => setProportions({ system: value })}
      />
      {system !== "none" && !blank ? (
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
          hint={blank ? "Twice as many sizes to choose from" : "Closer to the drawing, less strict"}
          checked={halfSteps}
          onChange={(on) => setProportions({ halfSteps: on })}
        />
      ) : null}
      {system === "grid" || drawing.guides.modules ? (
        <SliderField
          label={blank ? "Grid modules" : "Modules across the logo"}
          min={8}
          max={64}
          value={divisions}
          readout={String(divisions)}
          onChange={(value) => setProportions({ divisions: value }, true)}
          onCommit={endGesture}
        />
      ) : null}
      <ProportionReadout drawing={drawing} />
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
  const { guides, custom } = drawing;
  // Circles the user added are always drawn, so the limit is about the others.
  const own = new Set(custom.map((c) => c.id));
  const others = Object.values(sceneOf(drawing).skeleton.shapes).filter((s) => s.kind === "circle" && !own.has(s.id));
  const total = Math.max(2, distinctCircles(others as CircleShape[]).length);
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
  const blank = isBlank(drawing);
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
          <div className={blank ? "hidden" : "flex-1"}>
            <Segmented
              label="Logo colour"
              value={style.logoColor && !style.standIn ? "custom" : "upload"}
              options={[
                { value: "upload", label: "From upload" },
                { value: "custom", label: "One colour" },
              ]}
              onChange={(value) => setStyle(value === "upload" ? inOwnColors(theme, logoColors(drawing.run.model)) : { logoColor: theme.ink, followsTheme: true })}
            />
          </div>
          {(style.logoColor && !style.standIn) || blank ? (
            <ColorInput label="Logo colour" value={style.logoColor ?? logoColors(sceneOf(drawing).model)[0]} onChange={(logoColor) => setStyle({ logoColor }, true)} onCommit={endGesture} />
          ) : null}
        </div>
        {style.standIn ? <Note>{`Shown in another colour so it stands out here. Logo exports ${blank ? "are black" : "keep the colours of your upload"}.`}</Note> : null}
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
        label="Guide line weight"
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

function ShapeValues({ shape, drawing }: { shape: CircleShape | LineShape; drawing: Drawing }) {
  const setShape = useStudio((s) => s.setShape);
  if (shape.kind === "line") {
    const degrees = (shape.angle * 180) / Math.PI;
    return (
      <div className="grid grid-cols-2 gap-1.5 px-2 pb-2.5">
        <NumberInput label="°" name="Angle in degrees" value={degrees} onChange={(v) => setShape(shape.id, { angle: (v * Math.PI) / 180 }, "Turn line")} />
        <NumberInput label="Pos" name="Position" value={shape.offset} onChange={(offset) => setShape(shape.id, { offset }, "Move line")} />
      </div>
    );
  }
  return (
    <div className="space-y-1.5 px-2 pb-2.5">
      <CircleValues circle={shape} />
      <div className="flex gap-1.5">
        <SnapButton id={shape.id} drawing={drawing} />
      </div>
    </div>
  );
}

function CircleValues({ circle }: { circle: { id: string; cx: number; cy: number; r: number } }) {
  const setShape = useStudio((s) => s.setShape);
  return (
    <div className="grid grid-cols-3 gap-1.5">
      <NumberInput label="X" name="Centre X" value={circle.cx} onChange={(cx) => setShape(circle.id, { cx }, "Move circle")} />
      <NumberInput label="Y" name="Centre Y" value={circle.cy} onChange={(cy) => setShape(circle.id, { cy }, "Move circle")} />
      <NumberInput label="R" name="Radius" min={2} value={circle.r} onChange={(r) => setShape(circle.id, { r }, "Resize circle")} />
    </div>
  );
}

function RectValues({ rect }: { rect: AddedRect }) {
  const setShape = useStudio((s) => s.setShape);
  const { id } = rect;
  return (
    <div className="grid grid-cols-3 gap-1.5">
      <NumberInput label="X" name="Centre X" value={rect.cx} onChange={(cx) => setShape(id, { cx }, "Move rectangle")} />
      <NumberInput label="Y" name="Centre Y" value={rect.cy} onChange={(cy) => setShape(id, { cy }, "Move rectangle")} />
      <NumberInput label="°" name="Angle in degrees" value={(rect.angle * 180) / Math.PI} onChange={(v) => setShape(id, { angle: (v * Math.PI) / 180 }, "Turn rectangle")} />
      <NumberInput label="W" name="Width" min={2} value={rect.width} onChange={(width) => setShape(id, { width }, "Resize rectangle")} />
      <NumberInput label="H" name="Height" min={2} value={rect.height} onChange={(height) => setShape(id, { height }, "Resize rectangle")} />
      <NumberInput label="R" name="Corner radius" min={0} value={cornerRadius(rect)} onChange={(radius) => setShape(id, { radius }, "Round corners")} />
    </div>
  );
}

function SnapButton({ id, drawing }: { id: string; drawing: Drawing }) {
  const snapToScale = useStudio((s) => s.snapToScale);
  const { labels, scaled } = sceneOf(drawing);
  const onScale = scaled && labels[id] !== undefined;
  return (
    <Button
      variant="outline"
      className="h-8 flex-1 text-[13px] max-[899px]:h-10"
      disabled={!scaled || onScale}
      title={scaled ? undefined : "Choose Golden ratio or Grid first"}
      onClick={() => snapToScale(id)}
    >
      <Magnet />
      {onScale ? "On the scale" : "Snap to scale"}
    </Button>
  );
}

const ICON_BUTTON = "max-[899px]:size-10";

/** What can be done with one added shape or with several at once. `whole` is about the overlap they make up. */
function AddedActions({ ids, drawing, whole = false }: { ids: string[]; drawing: Drawing; whole?: boolean }) {
  const duplicate = useStudio((s) => s.duplicate);
  const centre = useStudio((s) => s.centre);
  const reorder = useStudio((s) => s.reorder);
  const stepSize = useStudio((s) => s.stepSize);
  const gathering = useStudio((s) => s.gathering);
  const setGathering = useStudio((s) => s.setGathering);
  const several = ids.length > 1;
  const [id] = ids;
  const stuck = (direction: 1 | -1) => moveInOrder(drawing, id, direction, whole).custom === drawing.custom;
  const actions = [
    { name: "Duplicate", icon: <Copy />, run: () => duplicate(ids) },
    { name: "Mirrored copy", icon: <FlipHorizontal2 />, run: () => duplicate(ids, true) },
    { name: "Put on the centre line", icon: <AlignCenterVertical />, run: () => centre(ids) },
    ...(several
      ? [
          { name: "Smaller", icon: <Minimize2 />, run: () => stepSize(ids, -1) },
          { name: "Larger", icon: <Maximize2 />, run: () => stepSize(ids, 1) },
        ]
      : []),
    ...(whole || !several
      ? [
          { name: "Apply earlier", icon: <ArrowUp />, run: () => reorder(id, -1, whole), off: stuck(-1) },
          { name: "Apply later", icon: <ArrowDown />, run: () => reorder(id, 1, whole), off: stuck(1) },
        ]
      : []),
    { name: "Delete", icon: <Trash2 />, run: () => deleteShapes(ids) },
  ];
  const gather = "Select others too";
  return (
    <>
      <div className="flex justify-between gap-0.5">
        {actions.map(({ name, icon, run, ...rest }) => (
          <Button key={name} variant="ghost" size="icon" className={cn(ICON_BUTTON, "data-disabled:opacity-50 data-disabled:hover:bg-transparent")} aria-label={name} title={name} disabled={"off" in rest && rest.off} focusableWhenDisabled onClick={run}>
            {icon}
          </Button>
        ))}
        {drawing.custom.length > ids.length ? (
          <Button variant="ghost" size="icon" className={cn(ICON_BUTTON, "aria-pressed:bg-[var(--lime-9)] aria-pressed:text-[var(--lime-1)]")} aria-label={gather} title={`${gather} (Shift + click)`} aria-pressed={gathering} onClick={() => setGathering(!gathering)}>
            <CopyCheck />
          </Button>
        ) : null}
      </div>
      {gathering ? <Note>Every shape you click joins the selection. Click it again to leave it out.</Note> : null}
    </>
  );
}

function ReleaseButton({ id }: { id: string }) {
  const release = useStudio((s) => s.release);
  return (
    <Button variant="outline" className="h-8 w-full text-[13px] max-[899px]:h-10" title="Takes the overlap apart. Intersect then works on everything drawn before it." onClick={() => release(id)}>
      Intersect the whole logo instead
    </Button>
  );
}

/** What an intersecting shape works on. That cannot be seen from the shape alone. */
function IntersectNote({ shape, drawing }: { shape: AddedShape; drawing: Drawing }) {
  if (shape.op !== "intersect") return null;
  if (isWaiting(drawing.custom, shape)) return <Note>It touches no other shape yet, so it changes nothing. Move it over one.</Note>;
  if (!shape.group) return <Note>Keeps only what lies inside it of everything drawn before it.</Note>;
  return <Note>Keeps only what lies inside it of the shapes in this overlap.</Note>;
}

function AddedValues({ shape, drawing }: { shape: AddedShape; drawing: Drawing }) {
  const setOp = useStudio((s) => s.setOp);
  return (
    <div className="space-y-1.5 px-2 pb-2.5">
      <OpSwitch value={shape.op} onChange={setOp} />
      <IntersectNote shape={shape} drawing={drawing} />
      {shape.kind === "circle" ? <CircleValues circle={shape} /> : <RectValues rect={shape} />}
      <div className="flex gap-1.5">
        <SnapButton id={shape.id} drawing={drawing} />
      </div>
      <AddedActions ids={[shape.id]} drawing={drawing} />
    </div>
  );
}

const OP_NAMES: Record<AddedShape["op"], string> = { add: "Add", cut: "Cut", intersect: "Intersect", guide: "Guide" };

/** One shape or overlap in the list, which unfolds when it is the one that is selected. */
function ShapeRow({
  ids,
  icon,
  name,
  spoken,
  measure,
  drawing,
  children,
  below,
}: {
  /** Several for an overlap. */
  ids: string[];
  icon: React.ReactNode;
  name: React.ReactNode;
  /** The same in words, with what the icon shows. */
  spoken: string;
  measure: string;
  drawing: Drawing;
  children: React.ReactNode;
  /** Always there, whether or not the row is unfolded. */
  below?: React.ReactNode;
}) {
  const [id, ...others] = ids;
  const selection = useStudio((s) => s.selection);
  const also = useStudio((s) => s.also);
  const hovered = useStudio((s) => s.hover !== null && s.hover === id && others.length === 0);
  const select = useStudio((s) => s.select);
  const pick = useStudio((s) => s.pick);
  const setTool = useStudio((s) => s.setTool);
  const setHover = useStudio((s) => s.setHover);
  const toggleHidden = useStudio((s) => s.toggleHidden);
  const held = chosen({ selection, also });
  const active = held.length === ids.length && ids.every((i) => held.includes(i));
  const partly = !active && ids.every((i) => held.includes(i));
  const hidden = ids.every((i) => drawing.hidden.has(i));
  const added = drawing.custom.some((c) => c.id === id);
  return (
    <li
      id={others.length > 0 ? undefined : `shape-${id}`}
      className={cn("rounded-lg", others.length > 0 && "border border-[var(--slate-6)]", active ? "bg-[var(--slate-4)]" : (partly || hovered) && "bg-[var(--slate-3)]")}
      onPointerEnter={() => setHover(id)}
      onPointerLeave={() => setHover(null)}
    >
      <div className="flex h-9 items-center max-[899px]:h-11">
        <button
          type="button"
          aria-expanded={active}
          aria-label={`${spoken}, ${measure}${partly ? ", selected" : ""}`}
          title={added ? "Shift-click to select several" : undefined}
          onClick={(event) => {
            const more = (event.shiftKey || useStudio.getState().gathering) && added;
            // Choosing the tool lets go of what is selected.
            if (!more || useStudio.getState().tool !== "select") setTool("select");
            if (more) pick(id, true);
            else select(active ? null : id, active ? [] : others);
          }}
          className="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-lg pl-2 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--lime-9)]"
        >
          <svg viewBox="0 0 20 20" className={cn("size-5 shrink-0", active || partly ? "text-[var(--lime-9)]" : "text-[var(--slate-10)]")} fill="none" stroke="currentColor" strokeWidth={1.5} aria-hidden>
            {icon}
          </svg>
          <span className={cn("truncate", hidden && "text-[var(--slate-10)]")}>{name}</span>
          <span className="ml-auto font-mono text-xs whitespace-nowrap text-[var(--slate-11)]">{measure}</span>
        </button>
        <Button
          variant="ghost"
          size="icon"
          className={cn("mr-0.5 text-[var(--slate-11)]", ICON_BUTTON)}
          aria-label={`Guide of ${spoken}, ${measure}`}
          title={hidden ? "Show guide" : "Hide guide"}
          aria-pressed={!hidden}
          onClick={() => toggleHidden(ids)}
        >
          {hidden ? <EyeOff /> : <Eye />}
        </Button>
      </div>
      {active ? children : null}
      {below}
    </li>
  );
}

function AddedRow({ shape, drawing }: { shape: AddedShape; drawing: Drawing }) {
  const { labels, scaled } = sceneOf(drawing);
  const look = { fill: shape.op === "add" ? "currentColor" : "none", strokeDasharray: shape.op === "guide" ? "2 2" : undefined };
  const label = scaled ? labels[shape.id] : undefined;
  return (
    <ShapeRow
      ids={[shape.id]}
      drawing={drawing}
      icon={shape.kind === "circle" ? <circle cx={10} cy={10} r={7} {...look} /> : <rect x={3} y={4.5} width={14} height={11} {...look} />}
      name={
        <>
          {OP_NAMES[shape.op]}
          {label ? <span className="ml-2 text-[var(--lime-11)]">{label}</span> : null}
        </>
      }
      spoken={[shape.kind === "circle" ? "Circle" : "Rectangle", OP_NAMES[shape.op], label].filter(Boolean).join(", ")}
      measure={shape.kind === "circle" ? `R ${shape.r.toFixed(1)}` : `${tenths(shape.width)} × ${tenths(shape.height)}`}
    >
      <AddedValues shape={shape} drawing={drawing} />
    </ShapeRow>
  );
}

/** Shapes of which only a common part is kept, as one entry of the list with its shapes in it. */
function OverlapRow({ shapes, drawing }: { shapes: AddedShape[]; drawing: Drawing }) {
  const setOp = useStudio((s) => s.setOp);
  const ids = shapes.map((s) => s.id);
  const op = drawing.groups[shapes[0].group!] ?? "add";
  const name = op === "add" ? "Overlap" : `${OP_NAMES[op]} overlap`;
  return (
    <ShapeRow
      ids={ids}
      drawing={drawing}
      icon={
        <>
          <path d="M10 5.5a6 6 0 0 1 0 9a6 6 0 0 1 0-9" fill={op === "add" ? "currentColor" : "none"} />
          <circle cx={7} cy={10} r={5.4} strokeOpacity={0.6} />
          <circle cx={13} cy={10} r={5.4} strokeOpacity={0.6} />
        </>
      }
      name={name}
      spoken={name}
      measure={plural(shapes.length, "shape")}
      below={
        <ul className="space-y-px pb-1 pl-2.5">
          {shapes.map((shape) => (
            <AddedRow key={shape.id} shape={shape} drawing={drawing} />
          ))}
        </ul>
      }
    >
      <div className="space-y-1.5 px-2 pb-2.5">
        <OpSwitch value={op} whole onChange={setOp} />
        <AddedActions ids={ids} drawing={drawing} whole />
        <ReleaseButton id={ids[0]} />
      </div>
    </ShapeRow>
  );
}

/** Several shapes that are selected without being one entry of the list. */
function TogetherBox({ drawing }: { drawing: Drawing }) {
  const selection = useStudio((s) => s.selection);
  const also = useStudio((s) => s.also);
  const ids = chosen({ selection, also });
  if (ids.length < 2 || chosenGroup(drawing, ids)) return null;
  return (
    <div className="mb-2 space-y-1 rounded-lg bg-[var(--slate-4)] p-2">
      <span className="text-[13px] text-[var(--slate-12)]">{ids.length} shapes selected</span>
      <AddedActions ids={ids} drawing={drawing} />
    </div>
  );
}

const Heading = ({ children }: { children: React.ReactNode }) => <h3 className="mb-1 text-xs text-[var(--slate-11)]">{children}</h3>;

function ShapesSection({ drawing }: { drawing: Drawing }) {
  const selection = useStudio((s) => s.selection);
  const resetEdits = useStudio((s) => s.resetEdits);
  const { labels, skeleton: model, scaled } = sceneOf(drawing);
  const { custom, run } = drawing;
  const blank = isBlank(drawing);
  const circles = Object.values(run.model.shapes)
    // One that has been cut away entirely is no longer part of the logo.
    .filter((s): s is CircleShape => s.kind === "circle" && (s.id in model.shapes || s.id === selection))
    .sort((a, b) => b.r - a.r);
  const line = selection ? run.model.shapes[selection] : undefined;
  const scaleName = (id: string) => (scaled ? (labels[id] ?? "Off scale") : null);

  return (
    <div className="space-y-4">
      <div>
        {blank ? null : <Heading>Added by you</Heading>}
        {custom.length === 0 ? (
          <Note>{blank ? "Nothing here yet. Pick Circle or Rectangle and drag on the canvas." : "Draw a circle or rectangle on the canvas to add to the logo or cut into it."}</Note>
        ) : (
          <>
            <TogetherBox drawing={drawing} />
            <ul className="space-y-px">
              {blocksOf(custom).map((block) =>
                block.length > 1 ? <OverlapRow key={block[0].group} shapes={block} drawing={drawing} /> : <AddedRow key={block[0].id} shape={block[0]} drawing={drawing} />,
              )}
            </ul>
          </>
        )}
      </div>
      {blank ? null : (
        <div>
          <Heading>Found in your upload</Heading>
          {isEdited(run) ? (
            <div className="mb-2 flex items-center justify-between gap-3 rounded-lg bg-[var(--slate-3)] py-1.5 pr-1.5 pl-3">
              <span className="text-xs text-[var(--slate-11)]">Outline edited by hand</span>
              <Button variant="outline" size="sm" className="text-xs" onClick={resetEdits}>
                Reset edits
              </Button>
            </div>
          ) : null}
          {line?.kind === "line" ? (
            <div id={`shape-${line.id}`} className="mb-1 rounded-lg bg-[var(--slate-4)]">
              <div className="flex h-9 items-center px-2 text-[13px]">Straight edge</div>
              <ShapeValues key={line.id} shape={line} drawing={drawing} />
            </div>
          ) : null}
          {circles.length === 0 ? <Note>Only straight edges. Click one on the canvas to change it.</Note> : null}
          <ul className="space-y-px">
            {circles.map((circle) => (
              <ShapeRow
                key={circle.id}
                ids={[circle.id]}
                drawing={drawing}
                icon={<circle cx={10} cy={10} r={Math.max(2, 8 * Math.sqrt(circle.r / circles[0].r))} />}
                name={scaleName(circle.id) ?? "Circle"}
                spoken={["Circle", scaleName(circle.id)].filter(Boolean).join(", ")}
                measure={`R ${circle.r.toFixed(1)}`}
              >
                <ShapeValues shape={circle} drawing={drawing} />
              </ShapeRow>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const SECTIONS = [
  { id: "source", title: "Source", Body: SourceSection },
  { id: "proportions", title: "Proportions", Body: ProportionSection },
  { id: "construction", title: "Construction", Body: ConstructionSection },
  { id: "look", title: "Look", Body: LookSection },
  { id: "shapes", title: "Shapes", Body: ShapesSection },
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];

interface Reveal {
  /** The shape whose values should come into view, and how often that was asked for. */
  id: string;
  count: number;
}

const Sections = memo(function Sections({ drawing, reveal }: { drawing: Drawing; reveal: Reveal | null }) {
  const [open, setOpen] = useState<ReadonlySet<SectionId>>(new Set<SectionId>(["source", "shapes", "proportions"]));
  /** Narrow screens show one section at a time in a sheet; null is the closed sheet. */
  const [tab, setTab] = useState<SectionId | null>("proportions");
  const [seen, setSeen] = useState(reveal);

  if (reveal !== seen) {
    setSeen(reveal);
    if (reveal) {
      setOpen(new Set(open).add("shapes"));
      setTab("shapes");
    }
  }

  useEffect(() => {
    if (!reveal) return;
    const row = document.getElementById(`shape-${reveal.id}`);
    row?.scrollIntoView({ block: "center" });
    const field = row?.querySelector<HTMLInputElement>('input[aria-label="Radius"], input[aria-label="Width"]') ?? row?.querySelector<HTMLInputElement>("input[inputmode]");
    field?.focus({ preventScroll: true });
  }, [reveal]);

  const sections = SECTIONS.filter((s) => s.id !== "source" || !isBlank(drawing));

  const toggle = (id: SectionId) => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    setOpen(next);
  };

  return (
    <aside
      aria-label="Settings"
      className="flex min-h-0 shrink-0 flex-col border-[var(--slate-6)] bg-[var(--slate-2)] sheet:rounded-t-2xl sheet:border-t beside:w-80 beside:border-l"
    >
      <div className="flex shrink-0 gap-1 overflow-x-auto px-2 py-1.5 [scrollbar-width:none] beside:hidden">
        {sections.map(({ id, title }) => (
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
      <div className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain", tab ? "sheet:h-[38dvh] sheet:flex-none" : "sheet:hidden")}>
        {sections.map(({ id, title, Body }) => (
          <section key={id} className={cn("border-[var(--slate-5)] not-last:beside:border-b", tab !== id && "sheet:hidden")}>
            <h2 className="sheet:hidden">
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
            <div className={cn("px-4 pt-1 pb-5 sheet:pt-3", !open.has(id) && "beside:hidden")}>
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
  a.upload === b.upload &&
  a.style === b.style &&
  a.guides === b.guides &&
  a.hidden === b.hidden &&
  a.custom.length === b.custom.length &&
  a.groups === b.groups &&
  a.custom.every((shape, i) => shape.id === b.custom[i].id && shape.op === b.custom[i].op && shape.group === b.custom[i].group);

export function Panel({ reveal }: { reveal: Reveal | null }) {
  const drawing = useStudio((s) => s.drawing);
  const settled = useDeferredValue(drawing);
  if (!drawing) return null;
  // While a circle is dragged the canvas comes first and the numbers catch up in between.
  // What the controls set themselves has to show at once, or they would flick back.
  return <Sections drawing={settled && sameSettings(settled, drawing) ? settled : drawing} reveal={reveal} />;
}
