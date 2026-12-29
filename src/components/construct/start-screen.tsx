"use client";

import { Grid3x3, ImageUp, LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SAMPLES, type Sample } from "@/lib/construct/samples";
import { useStudio } from "@/lib/construct/store";
import { cn } from "@/lib/utils";

const asImage = (svg: string) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

export function StartScreen({
  dragging,
  onChoose,
  onBlank,
  onSample,
}: {
  dragging: boolean;
  onChoose: () => void;
  onBlank: () => void;
  onSample: (sample: Sample) => void;
}) {
  const busy = useStudio((s) => s.busy === "reading");
  const notice = useStudio((s) => s.notice);

  return (
    <main className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-5 py-8">
      <div className="my-auto w-full max-w-[720px]">
        <div
          className={cn(
            "flex min-h-[340px] flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--slate-8)] bg-[var(--slate-2)] px-6 py-10 text-center transition-colors motion-reduce:transition-none",
            dragging && "border-solid border-[var(--lime-9)] bg-[var(--slate-3)]",
          )}
        >
          <div className="flex flex-col items-center">
            <h2 className="text-[26px] leading-tight font-semibold tracking-[-0.02em] text-balance max-[480px]:text-[22px]">
              {dragging ? "Drop it here" : "Drop a logo or a photo of your sketch"}
            </h2>
            <p className="text-balance mt-3 max-w-[440px] text-[15px] leading-6 text-[var(--slate-11)]">
              It is rebuilt from true circles and straight lines. Drag any circle to reshape it, add or cut shapes, and snap everything to the golden ratio or a grid.
            </p>
            <div className="mt-6 flex h-10 items-center gap-3">
              {busy ? (
                <span className="flex items-center gap-2.5 text-[15px]">
                  <LoaderCircle className="size-5 animate-spin text-[var(--lime-9)] motion-reduce:animate-none" />
                  Finding the circles and lines
                </span>
              ) : (
                <>
                  <Button className="h-10 px-4 text-sm font-semibold" onClick={onChoose}>
                    <ImageUp />
                    Choose file
                  </Button>
                  <Button variant="outline" className="h-10 px-4 text-sm" onClick={onBlank}>
                    <Grid3x3 />
                    Blank grid
                  </Button>
                </>
              )}
            </div>
            {/* Always there, so an error never pushes the page around. */}
            <div className="mt-5 flex min-h-10 max-w-[460px] items-start justify-center">
              {notice ? (
                <p role="alert" className="rounded-lg border border-[var(--red-7)] bg-[var(--red-3)] px-3 py-2 text-[13px] leading-5 text-[var(--red-12)]">
                  {notice.text}
                </p>
              ) : (
                <p className="text-[13px] leading-5 text-[var(--slate-11)]">
                  PNG, JPG, WebP, GIF or SVG, up to 30 MB. Pasting works too.
                  <br />
                  Your image stays on this device.
                </p>
              )}
            </div>
          </div>
        </div>

        <h3 className="mt-8 mb-3 text-[13px] text-[var(--slate-11)]">Or try one of these</h3>
        <div className="grid grid-cols-4 gap-3 max-[600px]:grid-cols-2">
          {SAMPLES.map((sample) => (
            <button
              key={sample.id}
              type="button"
              disabled={busy}
              onClick={() => onSample(sample)}
              className="group rounded-xl border border-[var(--slate-6)] bg-[var(--slate-2)] p-2 text-left transition-colors outline-none hover:border-[var(--slate-8)] focus-visible:ring-2 focus-visible:ring-[var(--lime-9)] disabled:opacity-50 motion-reduce:transition-none"
            >
              <span aria-hidden className="block aspect-[5/4] w-full rounded-lg bg-[#f7f5f0] bg-cover bg-center" style={{ backgroundImage: asImage(sample.svg) }} />
              <span className="block px-1 pt-2 text-[13px] font-medium">{sample.name}</span>
              <span className="block px-1 pb-1 text-xs text-[var(--slate-11)]">{sample.note}</span>
            </button>
          ))}
        </div>
      </div>
    </main>
  );
}
