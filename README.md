# Logo Grid Generator

Design a logo on real construction geometry. Upload a finished logo or a photo of a sketch, or start from a blank grid.

The outline is not a picture with circles drawn over it. It is made of the circles and straight lines you see, so moving a circle moves the logo, and the exported SVG contains those exact arcs.

## What it does

- **Reads an upload.** Solid logos, drawn outlines and single-line drawings are traced and rebuilt from as few circles and lines as follow the shape. The panel says how far the result is from the upload, and what of it was left out.
- **Puts it on a scale.** Radii go to steps of the golden ratio, or radii and centres go to a square grid. Circles that cannot follow without breaking the shape are left alone. The panel counts what is on the scale, and on a grid it counts a circle only when its centre is on the lines too.
- **Lets you reshape it.** Drag a circle by its edge or its centre and the outline follows. Line drawings have an adjustable line thickness. Mirror makes both halves the same, or copies the half you choose. The Original slider shows your upload through the logo.
- **Lets you draw.** Add circles and rectangles, or cut them out. Circles you draw take a golden size or a place on the grid, and stop where they touch another shape. The pointer names a relation only while it holds.
- **Makes overlaps.** Intersect keeps the common part of two shapes, such as a leaf from two circles. A shape you draw with it works on the last one it touches, and everything else stays as it is. Or select several shapes and press Intersect. The result moves, turns, mirrors, resizes and cuts as one, and shapes can be put into it or taken out again.
- **Repeats around the centre.** 3 to 12 copies, evenly spread, such as the petals of a flower.
- **Exports** the logo, the grid, or both, as SVG or PNG.

Everything runs in the browser. Uploads are not sent anywhere.

## Shortcuts

| Key | Action |
| --- | --- |
| V, C, R | Select, draw a circle, draw a rectangle |
| Click again | Select one shape of an overlap, or the shape underneath |
| Shift + click, Ctrl/⌘ + A | Select several shapes, or all you have drawn |
| Alt while dragging | The opposite of the Snap switch |
| Shift while dragging | Keep the direction or proportion, turn in steps of 15° |
| Esc | Cancel the drag |
| Arrows, Shift + arrows | Move by 1 or 10 |
| [ and ] | Previous or next size on the scale. Several shapes resize together. |
| Ctrl/⌘ + D | Duplicate |
| Ctrl/⌘ + Z, Ctrl/⌘ + Shift + Z | Undo, redo |
| Space + drag, scroll | Pan, zoom |

## Development

```bash
npm install
npm run dev    # http://localhost:3000
npm test
npm run lint
```

| Path | Contents |
| --- | --- |
| `src/lib/construct/` | The engine and the editor state, with their tests. Nothing in it draws to the page. |
| `src/components/construct/` | The editor. |
| `src/app/dxd/` | DXD Mark Lab, a separate experiment at `/dxd`. |

The engine works in stages, each of which can be run by itself: `trace.ts` turns pixels into paths, `fit.ts` turns paths into circles and lines, `proportions.ts` puts those on a scale, `combine.ts` and `groups.ts` apply the shapes that were drawn on top, and `guides.ts` and `export-svg.ts` draw the result. Everything lives on a 1000 × 1000 artboard. `types.ts` explains the model.
