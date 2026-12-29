"use client";

import { memo } from "react";

import { guideAttributes, LABEL_FONT, LABEL_SIZE, logoAttributes } from "@/lib/construct/guide-style";
import { shapeOutline } from "@/lib/construct/hit-test";
import { layerPath } from "@/lib/construct/path";
import type { CircleShape, GuideItem, LineShape, LogoModel, PresentationStyle, TracedRegion } from "@/lib/construct/types";
import { ARTBOARD } from "@/lib/construct/types";

/** Labels follow the zoom only within the range where they are pleasant to read, in screen pixels. */
const LABEL_MIN = 12;
const LABEL_MAX = 15;
/** The raised step number is the part of a golden label that matters, and it is drawn very small. */
const GOLDEN_LABEL = 1.3;

export const LogoLayers = memo(function LogoLayers({ model, style }: { model: LogoModel; style: PresentationStyle }) {
  return (
    <g data-part="logo">
      {model.layers.map((layer, i) => {
        const look = logoAttributes(layer, style, i);
        const penWidth = layer.mode === "stroke" && look.strokeWidth === layer.strokeWidth;
        return (
          <path
            key={layer.id}
            d={layerPath(model, layer)}
            fillRule="evenodd"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect={penWidth ? undefined : "non-scaling-stroke"}
            {...look}
          />
        );
      })}
    </g>
  );
});

export const GuideLayer = memo(function GuideLayer({
  items,
  style,
  zoom,
}: {
  items: GuideItem[];
  style: PresentationStyle;
  zoom: number;
}) {
  const labelSize = Math.min(LABEL_MAX, Math.max(LABEL_MIN, LABEL_SIZE * zoom)) / zoom;
  return (
    <g data-part="guides">
      {items.map((item) => {
        const { fontSize, ...look } = guideAttributes(item.role, style, item.key);
        const hairline = { ...look, vectorEffect: "non-scaling-stroke" as const };
        switch (item.type) {
          case "circle":
            return <circle key={item.key} cx={item.cx} cy={item.cy} r={item.r} {...hairline} />;
          case "line":
            return <line key={item.key} x1={item.x1} y1={item.y1} x2={item.x2} y2={item.y2} {...hairline} />;
          case "path":
            return <path key={item.key} d={item.d} {...hairline} />;
          case "text":
            return (
              <text key={item.key} x={item.x} y={item.y} textAnchor={item.anchor} fontFamily={LABEL_FONT} {...look} fontSize={fontSize && (item.text.includes("φ") ? labelSize * GOLDEN_LABEL : labelSize)}>
                {item.text}
              </text>
            );
        }
      })}
    </g>
  );
});

/** Marks the frame that exports are cut to. */
export function CropMarks({ color, zoom }: { color: string; zoom: number }) {
  const gap = 4 / zoom;
  const arm = 14 / zoom;
  const corner = (x: number, y: number, sx: number, sy: number) =>
    `M${x + sx * gap} ${y}h${sx * arm}M${x} ${y + sy * gap}v${sy * arm}`;
  const d = corner(0, 0, -1, -1) + corner(ARTBOARD, 0, 1, -1) + corner(0, ARTBOARD, -1, 1) + corner(ARTBOARD, ARTBOARD, 1, 1);
  return <path d={d} fill="none" stroke={color} strokeOpacity={0.45} vectorEffect="non-scaling-stroke" />;
}

const across = (line: LineShape) => {
  const nx = Math.cos(line.angle);
  const ny = Math.sin(line.angle);
  const reach = ARTBOARD * 3;
  return {
    x1: nx * line.offset - ny * reach,
    y1: ny * line.offset + nx * reach,
    x2: nx * line.offset + ny * reach,
    y2: ny * line.offset - nx * reach,
  };
};

/** One construction shape picked out, together with the parts of the logo's edge it draws. */
export function ShapeHighlight({
  model,
  shape,
  color,
  strength,
}: {
  model: LogoModel;
  shape: CircleShape | LineShape;
  color: string;
  strength: "selected" | "hover" | "partner";
}) {
  const guide = {
    fill: "none",
    stroke: color,
    strokeWidth: strength === "selected" ? 2 : 1.5,
    strokeOpacity: strength === "partner" ? 0.55 : 1,
    strokeDasharray: strength === "partner" ? "6 5" : undefined,
    vectorEffect: "non-scaling-stroke" as const,
  };
  return (
    <g pointerEvents="none">
      {shape.kind === "circle" ? <circle cx={shape.cx} cy={shape.cy} r={shape.r} {...guide} /> : <line {...across(shape)} {...guide} />}
      <path
        d={shapeOutline(model, shape.id)}
        fill="none"
        stroke={color}
        strokeWidth={strength === "partner" ? 2.5 : 4}
        strokeOpacity={strength === "partner" ? 0.55 : 1}
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </g>
  );
}

export function CircleHandles({ circle, color, paper, zoom }: { circle: CircleShape; color: string; paper: string; zoom: number }) {
  const { cx, cy, r } = circle;
  const size = r * zoom < 26 ? 3 : 4.5;
  const handle = { fill: paper, stroke: color, strokeWidth: 2, vectorEffect: "non-scaling-stroke" as const };
  return (
    <g pointerEvents="none">
      {[0, 1, 2, 3].map((quarter) => (
        <circle
          key={quarter}
          cx={cx + r * Math.cos((quarter * Math.PI) / 2)}
          cy={cy + r * Math.sin((quarter * Math.PI) / 2)}
          r={size / zoom}
          {...handle}
        />
      ))}
      <circle cx={cx} cy={cy} r={(size + 1.5) / zoom} {...handle} fill={color} stroke={paper} />
    </g>
  );
}

export function RegionLayer({
  regions,
  color,
  onToggle,
}: {
  regions: TracedRegion[];
  color: string;
  onToggle: (id: string) => void;
}) {
  // Small areas go on top, or the ones around them would swallow the click.
  const ordered = [...regions].sort((a, b) => b.area - a.area);
  return (
    <g>
      {ordered.map((region, i) => (
        <path
          key={region.id}
          data-region={region.id}
          d={region.d}
          fillRule="evenodd"
          role="checkbox"
          aria-checked={region.filled}
          aria-label={`Area ${i + 1} of ${ordered.length}`}
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            onToggle(region.id);
          }}
          fill={color}
          fillOpacity={region.filled ? 0.32 : 0}
          stroke={color}
          strokeWidth={1.5}
          strokeDasharray={region.filled ? undefined : "5 4"}
          vectorEffect="non-scaling-stroke"
          className="cursor-pointer outline-none transition-[fill-opacity] hover:[fill-opacity:0.55] focus-visible:[stroke-width:3.5] motion-reduce:transition-none"
        />
      ))}
    </g>
  );
}
