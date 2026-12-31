"use client";

import { ChevronDown, Copy, Download, FileImage, Grid3x3, Redo2, Shapes, Undo2, Upload as UploadIcon } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useStudio, type Drawing } from "@/lib/construct/store";
import { TraceError } from "@/lib/construct/types";

import { exportSvg, saveExport, type ExportKind } from "./export-drawing";

const EXPORTS: { kind: ExportKind; label: string; note: string }[] = [
  { kind: "logo-svg", label: "Logo SVG", note: "Solid shapes, no grid" },
  { kind: "both-svg", label: "Logo + grid SVG", note: "The logo and its guides, as shown" },
  { kind: "grid-svg", label: "Grid only SVG", note: "Transparent background" },
  { kind: "both-png", label: "Logo + grid PNG", note: "The same, 2000 × 2000 pixels" },
  { kind: "logo-png", label: "Logo PNG", note: "Solid shapes, transparent background" },
];

const MOD = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

function BrandMark() {
  return (
    <svg viewBox="0 0 32 32" className="size-7" aria-hidden>
      <g fill="none" stroke="var(--lime-9)" strokeWidth={1.5}>
        <circle cx={13} cy={18} r={10} />
        <circle cx={22.6} cy={9.6} r={6.2} />
        <path d="M13 1v30M0 18h31" strokeOpacity={0.4} strokeWidth={1} />
      </g>
    </svg>
  );
}

function ExportMenu() {
  const notify = useStudio((s) => s.notify);

  const run = async (action: (drawing: Drawing) => Promise<string>) => {
    const { drawing } = useStudio.getState();
    if (!drawing) return;
    try {
      notify(await action(drawing));
    } catch (error) {
      notify(error instanceof TraceError ? error.message : "The export didn't work. Try the SVG version instead.", "error");
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button className="h-9 gap-1.5 px-3 text-[13px] font-semibold max-[899px]:h-10" />}>
        <Download />
        Export
        <ChevronDown className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 p-1.5">
        {EXPORTS.map(({ kind, label, note }) => (
          <DropdownMenuItem
            key={kind}
            className="gap-2.5 px-2 py-2"
            onClick={() => run(async (drawing) => `Saved ${await saveExport(drawing, kind)}`)}
          >
            {kind.endsWith("png") ? <FileImage /> : <Shapes />}
            <span>
              <span className="block text-[13px]">{label}</span>
              <span className="block text-xs text-[var(--slate-11)]">{note}</span>
            </span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="gap-2.5 px-2 py-2"
          onClick={() =>
            run(async (drawing) => {
              await navigator.clipboard.writeText(exportSvg(drawing, "logo"));
              return "Logo copied as SVG. Paste it into Figma or Illustrator.";
            })
          }
        >
          <Copy />
          <span>
            <span className="block text-[13px]">Copy SVG</span>
            <span className="block text-xs text-[var(--slate-11)]">The logo, ready to paste into Figma</span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** `name` is the open file, or null on the first screen. */
export function Header({ name, onReplace, onBlank }: { name: string | null; onReplace: () => void; onBlank: () => void }) {
  const undo = useStudio((s) => s.undo);
  const redo = useStudio((s) => s.redo);
  const lastDone = useStudio((s) => s.past.at(-1)?.label);
  const lastUndone = useStudio((s) => s.future.at(-1)?.label);
  // They stay focusable, so that the keyboard is not thrown off the button when the history runs out.
  const tool = "text-[var(--slate-12)] max-[899px]:size-10 data-disabled:opacity-50 data-disabled:hover:bg-transparent";

  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-[var(--slate-6)] bg-[var(--slate-1)] px-4 max-[899px]:gap-1.5 max-[899px]:px-2.5">
      <BrandMark />
      <h1 className={name !== null ? "text-sm font-semibold max-[700px]:sr-only" : "text-sm font-semibold"}>Logo Grid Generator</h1>
      {name !== null ? (
        <>
          <span aria-hidden className="h-4 w-px bg-[var(--slate-6)] max-[700px]:hidden" />
          <span className="min-w-0 truncate text-[13px] text-[var(--slate-11)]" title={name}>
            {name}
          </span>
          <Button variant="outline" className="h-8 text-[13px] max-[899px]:h-10" title="Open another logo or sketch" onClick={onReplace}>
            <UploadIcon />
            <span className="max-[700px]:sr-only">Upload</span>
          </Button>
          <Button variant="outline" className="h-8 text-[13px] max-[899px]:h-10" title="Start over on a blank grid. Undo brings this drawing back." onClick={onBlank}>
            <Grid3x3 />
            <span className="max-[700px]:sr-only">Blank grid</span>
          </Button>
          <div className="ml-auto flex items-center gap-1">
            <Button variant="ghost" size="icon" className={tool} disabled={!lastDone} focusableWhenDisabled aria-label="Undo" title={lastDone ? `Undo ${lastDone.toLowerCase()} (${MOD}Z)` : undefined} onClick={undo}>
              <Undo2 />
            </Button>
            <Button variant="ghost" size="icon" className={tool} disabled={!lastUndone} focusableWhenDisabled aria-label="Redo" title={lastUndone ? `Redo ${lastUndone.toLowerCase()} (${MOD}Shift+Z)` : undefined} onClick={redo}>
              <Redo2 />
            </Button>
          </div>
          <ExportMenu />
        </>
      ) : (
        <Link href="/dxd" className="ml-auto rounded text-[13px] text-[var(--slate-11)] outline-none hover:text-[var(--slate-12)] focus-visible:ring-2 focus-visible:ring-[var(--lime-9)]">
          DXD Mark Lab
        </Link>
      )}
    </header>
  );
}
