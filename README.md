# Logo Grid Generator

Design a logo on real construction geometry. Upload a finished logo or a photo of a sketch, or start from a blank grid.

The outline is not a picture with circles drawn over it. It is made of the circles and straight lines you see, so moving a circle moves the logo, and the exported SVG contains those exact arcs.

## What it does

- **Reads an upload.** Solid logos, drawn outlines and single-line drawings are traced and rebuilt from as few circles and lines as follow the shape. The panel says how far the result is from the upload.
- **Puts it on a scale.** Radii go to steps of the golden ratio, or radii and centres go to a square grid. Circles that cannot follow without breaking the shape are left alone and reported as off scale.
- **Lets you reshape it.** Drag a circle by its edge or its centre and the outline follows.
- **Lets you draw.** Add circles and rectangles, cut them out, or keep only what they cover. Shapes stop where they touch, share a centre, line up, or reach a golden size, and the pointer names the relation while it holds.
- **Exports** the logo, the grid, or both, as SVG or PNG.

Everything runs in the browser. Uploads are not sent anywhere.

## Shortcuts

| Key | Action |
| --- | --- |
| V, C, R | Select, draw a circle, draw a rectangle |
| Click again | Select the shape underneath |
| Alt while dragging | The opposite of the Snap switch |
| Shift while dragging | Keep the direction or proportion, turn in steps of 15° |
| Esc | Cancel the drag |
| Arrows, Shift + arrows | Move by 1 or 10 |
| [ and ] | Previous or next radius on the scale |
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

The engine works in stages, each of which can be run by itself: `trace.ts` turns pixels into paths, `fit.ts` turns paths into circles and lines, `proportions.ts` puts those on a scale, `combine.ts` applies the shapes that were drawn on top, and `guides.ts` and `export-svg.ts` draw the result. Everything lives on a 1000 × 1000 artboard. `types.ts` explains the model.
