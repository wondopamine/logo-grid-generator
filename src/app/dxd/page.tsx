import type { Metadata } from "next";
import Link from "next/link";

import { DxdMarkStudio } from "@/components/dxd-mark-studio";

export const metadata: Metadata = {
  title: "DXD Mark Lab",
  description:
    "Build, animate, and export the DXD division mark as a production-ready SVG with its exact geometric construction.",
};

export default function DxdPage() {
  return (
    <div className="relative">
      <DxdMarkStudio />
      <Link
        href="/"
        className="absolute bottom-0 left-1/2 flex h-8 -translate-x-1/2 items-center rounded text-xs text-[var(--slate-11)] outline-none hover:text-[var(--slate-12)] focus-visible:ring-2 focus-visible:ring-[var(--lime-9)]"
      >
        Logo Grid Generator
      </Link>
    </div>
  );
}
