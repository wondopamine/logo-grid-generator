"use client";

import { AlignCenterVertical, ArrowDown, ArrowUp, ChevronDown, Copy, CopyCheck, Eye, EyeOff, FlipHorizontal2, Flower2, Magnet, Maximize2, Minimize2, PaintBucket, SquaresIntersect, Trash2 } from "lucide-react";
import { memo, useDeferredValue, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { circleFits, cornerRadius, fits, isAdded, isOnLines } from "@/lib/construct/added";
import type { AddedRect, AddedShape } from "@/lib/construct/combine";
import { drift, shift } from "@/lib/construct/drift";
import { blockOf, blocksOf, canTakeOut, isWaiting, moveInOrder, overlapKind } from "@/lib/construct/groups";
import { isEdited, type PipelineRun } from "@/lib/construct/pipeline";
import { sceneOf } from "@/lib/construct/scene";
import { chosen, chosenGroup, findAdded, findCircle, isBlank, logoColors, useStudio, type Drawing } from "@/lib/construct/store";
import { distinctCircles } from "@/lib/construct/proportions";
import { radiusLabel, stepsBetween } from "@/lib/construct/scale";
import { inOwnColors, themeOf, THEMES } from "@/lib/construct/themes";
import { inkMiddle, leanOf } from "@/lib/construct/together";
import { ARTWORK_SIZE, type CircleShape, type GuideSettings, type LineShape, type LogoModel, type SourceKind, type TraceResult } from "@/lib/construct/types";
import { cn } from "@/lib/utils";

import { ColorInput, Note, NumberInput, OpSwitch, OVERLAP_WORDS, Segmented, SliderField, SwitchField } from "./controls";
import { moveLostFocus } from "./keyboard";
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

/** Share of the logo's size. Beyond this the eye sees that the drawing is off. */
const POOR_FIT = 0.03;

/** One decimal, and none when it would be a zero. */
const tenths = (v: number) => String(Number(v.toFixed(1)));
const percent = (v: number) => `${Math.round(v * 100)}%`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the upload shows and the outline does not have, and what brings it in. */
function LeftOut({ parts, kind }: { parts: NonNullable<TraceResult["leftOut"]>; kind: SourceKind }) {
  const { specks = 0, solids = 0, lines = 0, strips = 0 } = parts;
  const are = (n: number) => (n === 1 ? "is" : "are");
  const them = (n: number) => (n === 1 ? "it" : "them");
  return (
    <>
      {specks > 0 ? <Note>{`${plural(specks, "small part")} of your upload ${are(specks)} left out, being only a few pixels wide. A larger image may bring ${them(specks)} in.`}</Note> : null}
      {strips > 0 ? <Note>{`${plural(strips, "thin line")} of another colour ${are(strips)} left out, being only a few pixels wide. A larger image may bring ${them(strips)} in.`}</Note> : null}
      {solids > 0 ? <Note>{`${plural(solids, "filled part")} of your sketch ${are(solids)} left out. Draw ${them(solids)} with Circle or Rectangle${kind === "solid" ? "" : ", or read the sketch as Solid"}.`}</Note> : null}
      {lines > 0 ? <Note>{`${plural(lines, "pen line")} ${are(lines)} left out, since ${lines === 1 ? "it encloses" : "they enclose"} nothing. Line keeps ${them(lines)}.`}</Note> : null}
    </>
  );
}

function SourceSection({ drawing }: { drawing: Drawing }) {
  const options = useStudio((s) => s.options);
  const setTrace = useStudio((s) => s.setTrace);
  const setDetail = useStudio((s) => s.setDetail);
  const endGesture = useStudio((s) => s.endGesture);
  const tool = useStudio((s) => s.tool);
  const setTool = useStudio((s) => s.setTool);
  const { trace, detail } = drawing.run;
  const kind = options.trace.kind === "auto" ? trace.kind : options.trace.kind;
  const { applied, reflected, kept = "left" } = trace.mirror;
  const copied = kept === "left" ? "right" : "left";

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
        {trace.leftOut ? <LeftOut parts={trace.leftOut} kind={trace.kind} /> : null}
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
      <PenField drawing={drawing} />
      <SwitchField
        label="Mirror left and right"
        hint={applied ? (reflected ? `The ${copied} half is a copy of the ${kept}` : "Both halves are made the same") : undefined}
        checked={options.trace.mirror === "auto" ? trace.mirror.applied : options.trace.mirror !== "off"}
        onChange={(on) => setTrace({ mirror: on ? "on" : "off" })}
      />
      {applied && reflected ? (
        <Segmented
          label="Half to keep"
          value={options.trace.mirror === "right" ? "right" : "left"}
          options={[
            { value: "left", label: "Keep left half" },
            { value: "right", label: "Keep right half" },
          ]}
          onChange={(half) => setTrace({ mirror: half === "right" ? "right" : "on" })}
        />
      ) : null}
      {kind === "outline" && trace.regions.length > 0 ? (
        <Button variant="outline" className="h-8 w-full text-[13px] max-[899px]:h-10" aria-pressed={tool === "regions"} onClick={() => setTool(tool === "regions" ? "select" : "regions")}>
          <PaintBucket />
          {tool === "regions" ? "Done with filled areas" : "Edit filled areas"}
        </Button>
      ) : null}
      {tool === "regions" && reflected ? <Note>{`The ${copied} half is a copy, so only areas on the ${kept} change the logo.`}</Note> : null}
    </div>
  );
}

const THINNEST = 2;
const THICKEST = 120;

/** How thick the lines of a line logo are. With a scale on, it goes from step to step like a radius. */
function PenField({ drawing }: { drawing: Drawing }) {
  const setPenWidth = useStudio((s) => s.setPenWidth);
  const endGesture = useStudio((s) => s.endGesture);
  const { penWidth, proportions } = useStudio((s) => s.options);
  const traced = drawing.run.model.layers.find((layer) => layer.mode === "stroke")?.strokeWidth;
  const { unit } = drawing.run.report;
  const steps = useMemo(() => stepsBetween(THINNEST, THICKEST, proportions, unit), [proportions, unit]);
  if (traced === undefined) return null;
  const width = penWidth ?? traced;
  const label = steps.length > 0 ? radiusLabel(width, proportions, unit) : null;
  const nearest = steps.reduce((best, step, i) => (Math.abs(step - width) < Math.abs(steps[best] - width) ? i : best), 0);
  const readout = `${label ? `${label} · ` : ""}${width.toFixed(1)}`;
  const shared = { label: "Line thickness", readout, onCommit: endGesture };
  return (
    <div>
      {steps.length > 1 ? (
        <SliderField {...shared} value={nearest} max={steps.length - 1} onChange={(i) => setPenWidth(steps[i], true)} />
      ) : (
        <SliderField {...shared} value={width} min={THINNEST} max={THICKEST} step={0.5} onChange={(value) => setPenWidth(value, true)} />
      )}
      {penWidth == null ? null : (
        <Button variant="outline" size="sm" className="mt-1 text-xs max-[899px]:h-10" onClick={() => setPenWidth(null)}>
          Back to automatic thickness
        </Button>
      )}
    </div>
  );
}

const partsList = (parts: (string | false)[]) => {
  const list = parts.filter((part) => part !== false);
  return list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}` : list[0];
};

/** Artboard units below which an outline has not moved. */
const STILL = 1e-3;

/** The same outline with its pen lines as thick as they are in the upload. */
const asThickAsTraced = (model: LogoModel, { layers }: TraceResult): LogoModel => ({
  ...model,
  layers: model.layers.map((layer) => (layer.mode === "stroke" ? { ...layer, strokeWidth: layers.find((l) => l.id === layer.id)?.strokeWidth ?? layer.strokeWidth } : layer)),
});

/**
 * How far the traced outline is from the upload, or from how it was traced once a scale or
 * an edit moved it. Shapes the user added are not in it: they were never meant to match.
 */
const UploadMatch = memo(function UploadMatch({ run, shapes }: { run: PipelineRun; shapes: boolean }) {
  const { trace, fit, model, options } = run;
  // A thickness that was chosen is no fault of the outline, so it is left out of the measure and named.
  const chosenWidth = options.penWidth != null;
  const apart = [shapes && "your shapes", chosenWidth && "the thickness you chose"].filter(Boolean).join(" and ");
  const outline = apart ? `Apart from ${apart}, the outline` : "The outline";
  // Rounded up, so that the claim holds.
  const share = (distance: number) => `${(Math.max(1, Math.ceil((distance / ARTWORK_SIZE) * 1000 - STILL)) / 10).toFixed(1)}% of the logo's size`;
  const scaled = options.proportions.system !== "none";
  if (scaled || isEdited(run)) {
    const moved = shift(fit.model, model);
    if (moved < STILL) return null;
    // An edge that has nothing left to go with it.
    const text = moved >= ARTWORK_SIZE ? "Part of the outline as it was traced is gone." : `${outline} moved by up to ${share(moved)}.`;
    if (scaled || !run.editedOn) return <>{text}</>;
    return <>{`${text} You edited it on ${run.editedOn === "golden" ? "the golden scale" : "the grid"}, so it keeps the sizes from there. Reset edits, under Shapes, goes back to your upload.`}</>;
  }
  const off = drift(trace, chosenWidth ? asThickAsTraced(model, trace) : model);
  const { applied, reflected, kept = "left" } = trace.mirror;
  const upload = trace.leftOut ? "the rest of your upload" : "your upload";
  if (reflected) {
    const copy = `The ${kept === "left" ? "right" : "left"} half is a copy of the ${kept}`;
    return off >= ARTWORK_SIZE ? <>{`${copy}, so part of your upload is gone.`}</> : <>{`${copy}, up to ${share(off)} from your upload.`}</>;
  }
  if (off >= ARTWORK_SIZE) return <>Part of your upload is missing from the outline. Raise Detail, or use a larger image.</>;
  if (off > POOR_FIT * ARTWORK_SIZE) {
    if (applied) return <>{`Both halves are made the same, so in places the outline is ${share(off)} from your upload.`}</>;
    return <>{`${apart ? `Apart from ${apart}, in places` : "In places"} the outline misses ${upload} by ${share(off)}. Try another Detail setting or a larger image.`}</>;
  }
  return <>{`${outline} follows ${upload} to within ${share(off)}.`}</>;
});

/** Straight stretches of the traced outline. One line can draw several, as the sides of a cross do. */
const straightEdges = ({ layers, shapes }: LogoModel) =>
  layers.flatMap((layer) => layer.loops.flatMap((loop) => loop.segments)).filter((s) => shapes[s.shape].kind === "line" && !isAdded(s.shape)).length;

/** What the system does to the next shape, for a drawing that has none yet. */
function ruleFor(golden: boolean, snapping: boolean): string {
  if (!snapping) return `Snap is off, so what you draw can have any size${golden ? "" : " and place"}.`;
  return golden
    ? "Circles you draw take a golden size, unless they stop where they touch something or at the size of another circle. Hold Alt for any size."
    : "What you draw goes to the grid, unless it stops where it touches or lines up with something. Hold Alt to place it freely.";
}

/** Why there is nothing to see, or null when there is. */
function whyEmpty(drawing: Drawing): string | null {
  const { model, working } = sceneOf(drawing);
  if (model.layers.some((layer) => layer.loops.length > 0)) return null;
  if (drawing.custom.length === 0) return "Nothing drawn yet.";
  if (working.length === 0) return "There are only guides so far, so there is no logo yet.";
  if (isBlank(drawing) && !working.some((s) => s.op === "add")) return "Nothing is filled yet. Set a shape to Add.";
  return "Your shapes leave nothing of the logo.";
}

/** The state of the drawing in numbers that are measured: the proportions of the finished logo, and its distance from the upload. */
function ProportionReadout({ drawing }: { drawing: Drawing }) {
  const { run } = drawing;
  const { tally, skeleton, working } = sceneOf(drawing);
  const snapping = useStudio((s) => s.snapping);
  const { circles, rects } = tally;
  const { system, halfSteps } = run.options.proportions;
  const blank = isBlank(drawing);
  const empty = whyEmpty(drawing);
  const match = blank ? null : <UploadMatch run={run} shapes={working.length > 0} />;
  if (system === "none") {
    const edges = straightEdges(skeleton);
    const parts = partsList([circles.total > 0 && plural(circles.total, "circle"), rects.total > 0 && plural(rects.total, "rectangle"), edges > 0 && plural(edges, "straight edge")]);
    return (
      <Note>
        {empty ?? `Built from ${parts}.`} {match}
      </Note>
    );
  }
  const golden = system === "golden";
  const unit = run.report.unit.toFixed(1);
  const scale = golden ? `Step 1 is a radius of ${unit}. Each next step is × ${halfSteps ? "1.272, the root of 1.618" : "1.618"}.` : `One module is ${unit}, and half modules count too.`;
  const without = golden ? "No circles here, so the golden ratio changes nothing." : "No circles here. Only level and upright edges can follow the grid.";
  // Without places, every shape of the right size is in the right one.
  const onCircles = circles.total > 0 && `${circles.placed} of ${plural(circles.total, "circle")}`;
  const onRects = rects.total > 0 && `${rects.placed} of ${plural(rects.total, "rectangle")}`;
  const between = circles.sized + rects.sized - circles.placed - rects.placed;
  const counts = golden
    ? [onCircles && `${onCircles} on the golden scale.`, onRects && `${onRects} in golden proportion.`]
    : [`${partsList([onCircles, onRects])} on the grid.`, between > 0 && `${between}${circles.placed + rects.placed > 0 ? " more" : ""} ${between === 1 ? "has a grid size, but is" : "have a grid size, but are"} not on its lines.`];
  const result = circles.total + rects.total > 0 ? counts.filter(Boolean).join(" ") : blank ? null : without;
  return (
    <Note>
      <span className="block text-[var(--slate-12)]">{empty && drawing.custom.length === 0 ? ruleFor(golden, snapping) : (empty ?? result)}</span>
      {match} {run.report.unit > 0 ? scale : null}
    </Note>
  );
}

/** Modules along the longer side of the logo. */
const FEWEST = 8;
const MOST = 64;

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
          // Nothing on a blank grid can be counted, so there the size says more. It grows to the right.
          label={blank ? "Module size" : "Modules along the longer side"}
          min={FEWEST}
          max={MOST}
          value={blank ? FEWEST + MOST - divisions : divisions}
          readout={blank ? (ARTWORK_SIZE / divisions).toFixed(1) : String(divisions)}
          onChange={(value) => setProportions({ divisions: blank ? FEWEST + MOST - value : value }, true)}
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
              {custom.some((c) => c.kind === "circle") ? <Note>Circles you added always show and are not counted here.</Note> : null}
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
  const { scaled } = sceneOf(drawing);
  const { options, report } = drawing.run;
  const { proportions } = options;
  const added = findAdded(drawing, id);
  const circle = findCircle(drawing, id);
  const done = scaled && (added ? fits(added, proportions, report.unit) : circle !== null && circleFits(circle, proportions, report.unit));
  const scale = proportions.system === "grid" ? "grid" : "scale";
  // A rectangle that is turned can have a grid size, but no place on the grid.
  const name = added && !isOnLines(added, proportions, report.unit) ? "Has a grid size" : `On the ${scale}`;
  return (
    <Button
      variant="outline"
      className="h-8 flex-1 text-[13px] max-[899px]:h-10"
      disabled={!scaled || done}
      title={scaled ? undefined : "Choose Golden ratio or Grid first"}
      onClick={() => snapToScale(id)}
    >
      <Magnet />
      {done ? name : `Snap to ${scale}`}
    </Button>
  );
}

const ICON_BUTTON = "max-[899px]:size-10";
/** The buttons of a row share its width when there are more of them than fit. */
const ROW_BUTTON = "min-w-0 shrink max-[899px]:shrink";

/** Copies that spread evenly around the centre of the drawing, as petals do. */
const ROUNDS = [3, 4, 5, 6, 8, 12];

function RepeatRow({ ids, onDone }: { ids: string[]; onDone: () => void }) {
  const repeatAround = useStudio((s) => s.repeatAround);
  return (
    <div role="group" aria-label="Repeat around the centre" className="flex items-center gap-1">
      <span className="mr-auto text-xs text-[var(--slate-11)]">Around the centre</span>
      {ROUNDS.map((count) => (
        <Button
          key={count}
          variant="outline"
          className="size-7 p-0 font-mono text-xs max-[899px]:size-10"
          aria-label={`${count} in all`}
          title={`${count} in all, ${tenths(360 / count)}° apart`}
          onClick={() => {
            repeatAround(ids, count);
            onDone();
            moveLostFocus(`#shape-${ids[0]} button`);
          }}
        >
          {count}
        </Button>
      ))}
    </div>
  );
}

/** Where several shapes are as one, and which way they lie. */
function TogetherValues({ shapes }: { shapes: AddedShape[] }) {
  const setShapes = useStudio((s) => s.setShapes);
  const turn = useStudio((s) => s.turn);
  const middle = inkMiddle(shapes);
  const lean = leanOf(shapes);
  const move = (dx: number, dy: number) => setShapes(Object.fromEntries(shapes.map((s) => [s.id, { cx: s.cx + dx, cy: s.cy + dy }])), "Move shapes");
  return (
    <div className="grid grid-cols-3 gap-1.5">
      <NumberInput label="X" name="Middle X" value={middle.x} onChange={(x) => move(x - middle.x, 0)} />
      <NumberInput label="Y" name="Middle Y" value={middle.y} onChange={(y) => move(0, y - middle.y)} />
      {lean === null ? null : (
        <span title="The way from the first shape to the second">
          <NumberInput label="°" name="Angle in degrees, from the first shape to the second" value={(lean * 180) / Math.PI} onChange={(v) => turn(shapes.map((s) => s.id), (v * Math.PI) / 180)} />
        </span>
      )}
    </div>
  );
}

/** What can be done with one added shape or with several at once. `whole` is about the overlap they make up. */
function AddedActions({ ids, drawing, whole = false }: { ids: string[]; drawing: Drawing; whole?: boolean }) {
  const duplicate = useStudio((s) => s.duplicate);
  const centre = useStudio((s) => s.centre);
  const reorder = useStudio((s) => s.reorder);
  const stepSize = useStudio((s) => s.stepSize);
  const gathering = useStudio((s) => s.gathering);
  const setGathering = useStudio((s) => s.setGathering);
  const overlap = useStudio((s) => s.overlap);
  const [repeating, setRepeating] = useState(false);
  const several = ids.length > 1;
  const kind = overlapKind(drawing.custom, ids);
  const [id] = ids;
  /** Some of these select something else, and the buttons that were used go with the old selection. */
  const keepingFocus = (act: () => void) => {
    act();
    moveLostFocus(`#shape-${id} button`);
  };
  const stuck = (direction: 1 | -1) => moveInOrder(drawing, id, direction, whole).custom === drawing.custom;
  const actions = [
    { name: "Duplicate", icon: <Copy />, run: () => keepingFocus(() => duplicate(ids)) },
    { name: "Mirrored copy", icon: <FlipHorizontal2 />, run: () => keepingFocus(() => duplicate(ids, true)) },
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
      {kind ? (
        <Button variant="outline" className="h-8 w-full text-[13px] max-[899px]:h-10" title={OVERLAP_WORDS[kind].title} onClick={() => keepingFocus(() => overlap(ids))}>
          <SquaresIntersect />
          {OVERLAP_WORDS[kind].label}
        </Button>
      ) : null}
      <div className="flex justify-between">
        {actions.map(({ name, icon, run, ...rest }) => (
          <Button key={name} variant="ghost" size="icon" className={cn(ICON_BUTTON, ROW_BUTTON, "data-disabled:opacity-50 data-disabled:hover:bg-transparent")} aria-label={name} title={name} disabled={"off" in rest && rest.off} focusableWhenDisabled onClick={run}>
            {icon}
          </Button>
        ))}
        <Button variant="ghost" size="icon" className={cn(ICON_BUTTON, ROW_BUTTON, "aria-expanded:bg-[var(--slate-6)]")} aria-label="Repeat around the centre" title="Repeat around the centre" aria-expanded={repeating} onClick={() => setRepeating(!repeating)}>
          <Flower2 />
        </Button>
        {drawing.custom.length > ids.length ? (
          <Button variant="ghost" size="icon" className={cn(ICON_BUTTON, ROW_BUTTON, "aria-pressed:bg-[var(--lime-9)] aria-pressed:text-[var(--lime-1)]")} aria-label={gather} title={`${gather} (Shift + click)`} aria-pressed={gathering} onClick={() => setGathering(!gathering)}>
            <CopyCheck />
          </Button>
        ) : null}
      </div>
      {repeating ? <RepeatRow ids={ids} onDone={() => setRepeating(false)} /> : null}
      {gathering ? <Note>Every shape you click joins the selection. Click it again to leave it out.</Note> : null}
    </>
  );
}

function ReleaseButton({ id }: { id: string }) {
  const release = useStudio((s) => s.release);
  return (
    <Button
      variant="outline"
      className="h-8 w-full text-[13px] max-[899px]:h-10"
      title="Takes the overlap apart. Intersect then works on everything drawn before it."
      onClick={() => {
        release(id);
        moveLostFocus(`#shape-${id} button`);
      }}
    >
      Intersect the whole logo instead
    </Button>
  );
}

function TakeOutButton({ id }: { id: string }) {
  const takeOut = useStudio((s) => s.takeOut);
  return (
    <Button
      variant="outline"
      className="h-8 flex-1 text-[13px] max-[899px]:h-10"
      title="Puts this shape on its own again"
      onClick={() => {
        takeOut(id);
        moveLostFocus(`#shape-${id} button`);
      }}
    >
      Take out of overlap
    </Button>
  );
}

/** What an intersecting shape works on. That cannot be seen from the shape alone. */
function IntersectNote({ shape, drawing }: { shape: AddedShape; drawing: Drawing }) {
  if (shape.op !== "intersect") return null;
  if (isWaiting(drawing.custom, shape)) return <Note>It belongs to no shape yet, so it changes nothing. Move it over the one it should work on.</Note>;
  if (!shape.group) {
    if (drawing.custom.slice(0, drawing.custom.indexOf(shape)).some((s) => s.op !== "guide")) return <Note>Keeps only what lies inside it of everything drawn before it.</Note>;
    return <Note>{isBlank(drawing) ? "Nothing is drawn before it, so it changes nothing." : "Keeps only what lies inside it of your upload."}</Note>;
  }
  const block = blockOf(drawing.custom, shape.id);
  const before = block.slice(0, block.findIndex((s) => s.id === shape.id));
  if (!before.some((s) => s.op === "add")) return <Note>It comes first in this overlap, so it changes nothing.</Note>;
  return <Note>Keeps only what lies inside it of the shapes before it in this overlap.</Note>;
}

function AddedValues({ shape, drawing }: { shape: AddedShape; drawing: Drawing }) {
  const setOp = useStudio((s) => s.setOp);
  return (
    <div className="space-y-1.5 px-2 pb-2.5">
      <OpSwitch
        value={shape.op}
        onChange={(op) => {
          setOp(op);
          // In or out of an overlap, the row is built anew somewhere else in the list.
          moveLostFocus(`#shape-${shape.id} input[type=radio]:checked`);
        }}
      />
      <IntersectNote shape={shape} drawing={drawing} />
      {shape.kind === "circle" ? <CircleValues circle={shape} /> : <RectValues rect={shape} />}
      <div className="flex flex-wrap gap-1.5">
        <SnapButton id={shape.id} drawing={drawing} />
        {canTakeOut(drawing.custom, shape) ? <TakeOutButton id={shape.id} /> : null}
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
        <TogetherValues shapes={shapes} />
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
    <div className="mb-2 space-y-1.5 rounded-lg bg-[var(--slate-4)] p-2">
      <span className="block text-[13px] text-[var(--slate-12)]">{ids.length} shapes selected</span>
      <TogetherValues shapes={drawing.custom.filter((s) => ids.includes(s.id))} />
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
          {circles.length > 0 || line ? null : <Note>{straightEdges(model) > 0 ? "Only straight edges. Click one on the canvas to change it." : "Your shapes leave nothing of it."}</Note>}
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
      className="flex min-h-0 shrink-0 flex-col border-[var(--slate-6)] bg-[var(--slate-2)] sheet:rounded-t-2xl sheet:border-t beside:w-[min(20rem,50vw)] beside:border-l"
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
