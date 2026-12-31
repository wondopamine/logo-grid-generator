"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Switch } from "@/components/ui/switch";
import type { AddedOp } from "@/lib/construct/combine";
import { cn } from "@/lib/utils";

export function Segmented<T extends string>({
  label,
  value,
  options,
  fitted,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; hint?: string }[];
  /** Every choice takes only the room its word needs. */
  fitted?: boolean;
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className={cn("grid grid-flow-col gap-0.5 rounded-lg bg-[var(--slate-4)] p-0.5", !fitted && "auto-cols-fr")}>
      {options.map((option) => (
        <label key={option.value} title={option.hint} className="relative cursor-pointer">
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            onClick={(event) => {
              // After a click the arrow keys are for the drawing again, not for the next choice in this row.
              if (event.detail > 0) event.currentTarget.blur();
            }}
            className="peer absolute inset-0 size-full cursor-pointer opacity-0"
          />
          <span className="flex h-8 items-center justify-center rounded-md px-2 text-[13px] font-medium whitespace-nowrap text-[var(--slate-11)] transition-colors peer-checked:bg-[var(--slate-12)] peer-checked:text-[var(--slate-1)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--lime-9)] peer-hover:not-peer-checked:text-[var(--slate-12)] max-[899px]:h-10">
            {option.label}
          </span>
        </label>
      ))}
    </div>
  );
}

const OPS: { value: AddedOp; label: string; hint: string }[] = [
  { value: "add", label: "Add", hint: "Joins the logo" },
  { value: "cut", label: "Cut", hint: "Cuts a hole or a bite out of the logo" },
  { value: "intersect", label: "Intersect", hint: "Keeps only what lies inside it of the last shape it touches" },
  { value: "guide", label: "Guide", hint: "Drawn for reference, does not change the logo" },
];

/** What can be made of several shapes that are selected together. */
export const OVERLAP_WORDS = {
  common: { label: "Intersect", title: "Keep only what these shapes have in common" },
  into: { label: "Put into the overlap", title: "Put these shapes into the overlap" },
} as const;

/** The same for an overlap, which is on top of the logo as a whole. */
const WHOLE_OPS = OPS.map((op) => (op.value === "intersect" ? { ...op, hint: "Keeps only what lies inside it of everything before it" } : op));

export function OpSwitch({ value, whole = false, onChange }: { value: AddedOp; /** For an overlap of several shapes. */ whole?: boolean; onChange: (op: AddedOp) => void }) {
  return <Segmented label={`What the ${whole ? "overlap" : "shape"} does to the logo`} value={value} options={whole ? WHOLE_OPS : OPS} fitted onChange={onChange} />;
}

/** How far a finger goes sideways before it is moving a slider and not scrolling past it. */
const SLIDE_START = 6;

/** The browser's own slider. It needs no measuring to be drawn, and a finger can scroll the page from it. */
export function Range({
  value,
  min = 0,
  max = 100,
  step = 1,
  disabled,
  className,
  onChange,
  onCommit,
  ...names
}: {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  className?: string;
  onChange: (value: number) => void;
  /** The value was let go of. */
  onCommit?: () => void;
  "aria-labelledby"?: string;
}) {
  const commit = useRef(onCommit);
  useEffect(() => {
    commit.current = onCommit;
  });
  // React's onChange is the browser's input event. This one comes once, at the end of a drag or a key press.
  const listen = useCallback((element: HTMLInputElement | null) => {
    const done = () => commit.current?.();
    element?.addEventListener("change", done);
    return () => element?.removeEventListener("change", done);
  }, []);

  // The browser moves the knob as soon as a finger lands, also when that finger is about to scroll.
  const landed = useRef<{ x: number; value: number | null } | null>(null);
  const settle = (keep: boolean) => {
    const next = landed.current?.value ?? null;
    landed.current = null;
    if (keep && next !== null) onChange(next);
  };
  return (
    <input
      ref={listen}
      type="range"
      value={value}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onPointerDown={(event) => {
        landed.current = event.pointerType === "touch" ? { x: event.clientX, value: null } : null;
      }}
      onPointerMove={(event) => {
        if (landed.current && Math.abs(event.clientX - landed.current.x) > SLIDE_START) settle(true);
      }}
      onPointerUp={() => {
        if (landed.current !== null) settle(true);
        // The browser says nothing when the knob is let go of where it was picked up.
        onCommit?.();
      }}
      onPointerCancel={() => settle(false)}
      onChange={(event) => {
        const next = Number(event.target.value);
        if (landed.current) landed.current.value = next;
        else onChange(next);
      }}
      className={cn("range", className)}
      style={{ "--filled": (value - min) / (max - min) } as React.CSSProperties}
      {...names}
    />
  );
}

export function SliderField({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  readout,
  ends,
  disabled,
  onChange,
  onCommit,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  readout?: string;
  /** Words for the two ends of the scale. */
  ends?: [string, string];
  disabled?: boolean;
  onChange: (value: number) => void;
  onCommit?: () => void;
}) {
  const id = useId();
  return (
    <div className={cn(disabled && "opacity-50")}>
      <div className="flex items-baseline justify-between gap-3">
        <span id={id} className="text-[13px] text-[var(--slate-12)]">
          {label}
        </span>
        {readout ? <span className="font-mono text-xs text-[var(--slate-11)]">{readout}</span> : null}
      </div>
      <Range aria-labelledby={id} aria-valuetext={readout} value={value} min={min} max={max} step={step} disabled={disabled} onChange={onChange} onCommit={onCommit} />
      {ends ? (
        <div className="-mt-1 flex justify-between text-xs text-[var(--slate-11)]">
          <span>{ends[0]}</span>
          <span>{ends[1]}</span>
        </div>
      ) : null}
    </div>
  );
}

export function SwitchField({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <label className="flex min-h-7 items-center justify-between gap-4 max-[899px]:min-h-10">
      <span id={id} className="text-[13px] text-[var(--slate-12)]">
        {label}
        {hint ? <span className="block text-xs text-[var(--slate-11)]">{hint}</span> : null}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} aria-labelledby={id} />
    </label>
  );
}

/** A number that is applied on Enter, on leaving the field, or with the arrow keys. Escape leaves it as it was. */
export function NumberInput({
  label,
  name,
  value,
  min = -Infinity,
  precision = 1,
  onChange,
}: {
  /** Shown inside the field. */
  label: string;
  /** Read out by screen readers. */
  name: string;
  value: number;
  min?: number;
  precision?: number;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const dropped = useRef(false);
  const shown = String(Number(value.toFixed(precision)));

  /** The number in the field, or null while there is nothing new in it. */
  const typed = (): number | null => {
    const next = Number(draft?.replace(",", "."));
    return draft === null || draft.trim() === "" || !Number.isFinite(next) ? null : next;
  };
  const apply = () => {
    const next = dropped.current ? null : typed();
    dropped.current = false;
    setDraft(null);
    // Compared with what was shown: leaving the field must not round a value that was never touched.
    if (next !== null && Math.abs(next - Number(shown)) >= 0.5 * 10 ** -precision) onChange(Math.max(min, next));
  };

  return (
    <label className="flex h-8 min-w-0 items-center gap-1.5 rounded-md border border-[var(--slate-7)] bg-[var(--slate-1)] px-2 focus-within:border-[var(--lime-9)] max-[899px]:h-10">
      <span aria-hidden className="text-xs text-[var(--slate-11)]">
        {label}
      </span>
      <input
        aria-label={name}
        inputMode="decimal"
        autoComplete="off"
        value={draft ?? shown}
        onChange={(event) => setDraft(event.target.value)}
        data-applied={draft === null ? "" : undefined}
        onFocus={(event) => event.target.select()}
        onBlur={apply}
        onKeyDown={(event) => {
          // Leaving the field applies what is in it, and gives the keys back to the drawing.
          if (event.key === "Escape") dropped.current = true;
          if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const step = (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 10 : 1);
            setDraft(null);
            onChange(Math.max(min, Number(((typed() ?? value) + step).toFixed(precision))));
          }
        }}
        className="w-full min-w-0 bg-transparent font-mono text-[13px] text-[var(--slate-12)] outline-none max-[899px]:text-base"
      />
    </label>
  );
}

export function ColorInput({ label, value, onChange, onCommit }: { label: string; value: string; onChange: (value: string) => void; onCommit: () => void }) {
  return (
    <label className="flex h-8 items-center gap-2 rounded-md border border-[var(--slate-7)] bg-[var(--slate-1)] pr-2 pl-1.5 focus-within:border-[var(--lime-9)] max-[899px]:h-10">
      <span className="relative size-5 overflow-hidden rounded border border-white/20" style={{ backgroundColor: value }}>
        <input
          type="color"
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onCommit}
          className="absolute -inset-2 size-10 cursor-pointer opacity-0"
        />
      </span>
      <span className="font-mono text-xs text-[var(--slate-12)] uppercase">{value}</span>
    </label>
  );
}

export function Note({ children }: { children: React.ReactNode }) {
  return <p className="text-xs leading-[1.45] text-[var(--slate-11)]">{children}</p>;
}
