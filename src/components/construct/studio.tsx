"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { Sample } from "@/lib/construct/samples";
import { useStudio } from "@/lib/construct/store";

import { Canvas } from "./canvas";
import { ACCEPT, decodeSvg, decodeUpload } from "./decode-upload";
import { Header } from "./header";
import { Panel } from "./panel";
import { StartScreen } from "./start-screen";
import { useKeyboardFocus } from "./keyboard";
import { useShortcuts } from "./use-shortcuts";

/** Lets an image be dropped anywhere on the page, not just inside the marked area. */
function usePageDrop(onFile: (file: File) => void, onNothing: () => void) {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const over = (event: DragEvent) => {
      if (!event.dataTransfer?.types.some((type) => type === "Files" || type === "text/uri-list")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDragging(true);
    };
    const leave = (event: DragEvent) => {
      if (!event.relatedTarget) setDragging(false);
    };
    const drop = (event: DragEvent) => {
      if (!event.dataTransfer) return;
      event.preventDefault();
      setDragging(false);
      const file = event.dataTransfer.files[0];
      if (file) onFile(file);
      else onNothing();
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [onFile, onNothing]);
  return dragging;
}

export function Studio() {
  const name = useStudio((s) => s.drawing?.upload.name ?? null);
  const busy = useStudio((s) => s.busy);
  const status = useStudio((s) => s.status);
  const open = useStudio((s) => s.open);
  const openBlank = useStudio((s) => s.openBlank);
  const notify = useStudio((s) => s.notify);
  const picker = useRef<HTMLInputElement>(null);
  const [reveal, setReveal] = useState<{ id: string; count: number } | null>(null);

  const openFile = useCallback((file: File) => void open(() => decodeUpload(file)), [open]);
  const openSample = (sample: Sample) => void open(() => decodeSvg(sample.svg, sample.name));
  const nothingDropped = useCallback(() => notify("Only image files can be dropped here. Save the image first, then drop the file.", "error"), [notify]);
  const dragging = usePageDrop(openFile, nothingDropped);
  useKeyboardFocus();
  useShortcuts();

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if ((event.target as HTMLElement).closest?.("input, textarea")) return;
      const file = [...(event.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
      const text = event.clipboardData?.getData("text/plain") ?? "";
      if (file) openFile(file);
      // Design tools put vector artwork on the clipboard as SVG source.
      else if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)?<svg[\s>]/i.test(text)) void open(() => decodeSvg(text, "Pasted logo"));
      else return;
      event.preventDefault();
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [open, openFile]);

  useEffect(() => {
    // Nothing is stored anywhere, so a stray reload would lose the drawing.
    const onLeave = (event: BeforeUnloadEvent) => {
      if (useStudio.getState().past.length > 0) event.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, []);

  const choose = () => picker.current?.click();

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-[var(--slate-1)] text-[var(--slate-12)]">
      <Header name={name} onReplace={choose} onBlank={openBlank} />
      <input
        ref={picker}
        type="file"
        accept={ACCEPT}
        aria-label="Choose an image"
        tabIndex={-1}
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Picking the same file twice should open it twice.
          event.target.value = "";
          if (file) openFile(file);
        }}
      />
      {name !== null ? (
        <main className="relative flex min-h-0 flex-1 sheet:flex-col">
          <Canvas onEditValues={(id) => setReveal((last) => ({ id, count: (last?.count ?? 0) + 1 }))} />
          <Panel reveal={reveal} />
          {dragging || busy === "reading" ? (
            <div className="absolute inset-0 z-40 grid place-items-center bg-[var(--slate-1)]/80 text-lg font-medium">
              {dragging ? "Drop to open it" : "Finding the circles and lines"}
            </div>
          ) : null}
        </main>
      ) : (
        <StartScreen dragging={dragging} onChoose={choose} onBlank={openBlank} onSample={openSample} />
      )}
      <div aria-live="polite" className="sr-only">
        {status}
      </div>
    </div>
  );
}
