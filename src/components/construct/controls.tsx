"use client";

import { useId, useState } from "react";

import { Slider } from "@/components/ui/slider";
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
  { value: "intersect", label: "Intersect", hint: "Keeps only the part of the logo inside this shape" },
  { value: "guide", label: "Guide", hint: "Drawn for reference, does not change the logo" },
];

export function OpSwitch({ value, onChange }: { value: AddedOp; onChange: (op: AddedOp) => void }) {
  return <Segmented label="What the shape does to the logo" value={value} options={OPS} fitted onChange={onChange} />;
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
      <Slider
        aria-labelledby={id}
        value={[value]}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onValueChange={(next) => onChange(Array.isArray(next) ? next[0] : next)}
        onValueCommitted={onCommit}
        className="py-2.5 [&_[data-slot=slider-thumb]]:size-3.5 max-[899px]:[&_[data-slot=slider-thumb]]:size-5 [&_[data-slot=slider-track]]:bg-[var(--slate-6)]"
      />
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
    <div className="flex min-h-7 items-center justify-between gap-4 max-[899px]:min-h-10">
      <span id={id} className="text-[13px] text-[var(--slate-12)]">
        {label}
        {hint ? <span className="block text-xs text-[var(--slate-11)]">{hint}</span> : null}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} aria-labelledby={id} />
    </div>
  );
}

/** A number that is applied on Enter, on leaving the field, or with the arrow keys. */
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
  const shown = String(Number(value.toFixed(precision)));

  const apply = (text: string | null) => {
    setDraft(null);
    const next = Number(text?.replace(",", "."));
    if (text === null || text.trim() === "" || !Number.isFinite(next)) return;
    if (Math.abs(next - value) >= 0.5 * 10 ** -precision) onChange(Math.max(min, next));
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
        onFocus={(event) => event.target.select()}
        onBlur={() => apply(draft)}
        onKeyDown={(event) => {
          if (event.key === "Enter") apply(draft);
          if (event.key === "Escape") setDraft(null);
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const step = (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 10 : 1);
            setDraft(null);
            onChange(Math.max(min, Number((value + step).toFixed(precision))));
          }
        }}
        className="w-full min-w-0 bg-transparent font-mono text-[13px] text-[var(--slate-12)] outline-none"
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
