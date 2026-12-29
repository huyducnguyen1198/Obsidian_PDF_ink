# Development

You need Node.js 20 or later.

```bash
npm install
npm run build          # type-check + bundle → main.js
npm test               # unit tests
```

## Try changes on your iPad

If your vault is in iCloud (`~/Library/Mobile Documents/iCloud~md~obsidian/Documents/<Vault>`),
create `deploy.local.json` (git-ignored):

```json
{ "vaults": ["/Users/<you>/Library/Mobile Documents/iCloud~md~obsidian/Documents/<Vault>"] }
```

| Command | What it does |
|---|---|
| `npm run deploy` | Builds and copies the plugin into the vaults in `deploy.local.json` |
| `npm run dev:deploy` | Watches the code and re-copies on every change |
| `npm run install-plugin -- "/path/to/vault"` | Copies into any vault |

iCloud delivers the files to the iPad within about a minute. Then quit
Obsidian on the iPad from the app switcher and reopen it, so the new version
loads.

## Tests

| Command | What it checks |
|---|---|
| `npm test` | File format, three-way merge, save/sync store, undo/redo, eraser geometry (vitest) |
| `npm run harness` | Opens the editor in a plain browser with a sample PDF at http://localhost:8765 |
| `npm run test:browser` | Automated checks in Chrome: simulated Pencil, autosave, merge, zoom… (needs Google Chrome) |
| `npm run test:obsidian` | Automated checks inside the real Obsidian app, using a throwaway vault and a separate profile, so your own vaults are not touched (needs Obsidian in `/Applications`) |
| `node scripts/screenshot.mjs` | Regenerates `docs/images/screenshot.png` in real Obsidian |

## Code map

```
src/main.ts                plugin entry: opens .pdf files, file menu, commands, rename handling
src/settings.ts            settings tab (incl. gesture switches)
src/obsidian/view.ts       Obsidian FileView wrapper (load/unload, shortcuts, page state, export)
src/obsidian/storage.ts    vault file access
src/editor/editor.ts       the paper: pages, rendering, wet ink (dries pixel-exact), input routing, gestures, autosave
src/editor/toolbar.ts      toolbar: always one row; groups that don't fit go behind »
src/editor/controls.ts     tool buttons, colour/size controls, popovers (shared by toolbar + palette)
src/editor/sidebar.ts      page thumbnails + PDF outline
src/editor/touch-guard.ts  palm / hand rejection: which finger touches may scroll, pinch or tap
src/editor/pen-palette.ts  palette at 2 o'clock from the pen: follows while writing, waits on hover, hides out of range
src/editor/scribble-pad.ts    "Practise scribble to erase" pad (also logs samples for tuning)
src/editor/text.ts         PDF text layer (select/highlight) and links
src/editor/tools/          one file per tool: ink (pen/highlighter + shapes + scribble-erase),
                           eraser (whole/partial), lasso, laser
src/model.ts               strokes, inserted pages, file format (v2–v5), Change/undo, 3-way merge
src/pages.ts               page order with inserted pages
src/store.ts               load → merge → save cycle (queued; never drops strokes)
src/render.ts              stroke drawing (pens/pencil: perfect-freehand at 8 units/pt; fountain: the swept area of an elliptical nib), shared with export
src/shapes.ts              shape recognition, scribble detection (Easy/Normal/Strict)
src/predict.ts             ink prediction along the curve (draw slightly ahead of the Pencil; never saved)
src/geometry.ts            eraser/lasso hit testing, partial-erase splitting
src/templates.ts           blank / lined / grid / dotted page backgrounds
src/export.ts              annotated PDF export (pdf-lib)
src/notebook.ts            blank notebook PDFs (A4/Letter, lined/grid/dotted)
src/obsidian/scribble-modal.ts  practice pad in an Obsidian dialog
dev/harness/               browser harness (editor without Obsidian)
scripts/                   build, deploy, test and screenshot scripts
```

## How input works on iPad

Obsidian on iPad runs in WebKit. The Apple Pencil arrives as touch events with
`touchType === "stylus"`. Those touches are blocked from scrolling with
`preventDefault`, so fingers keep native scrolling. On desktop, mouse and pen
input use pointer events.

Hand rejection (`src/editor/touch-guard.ts`): a finger touch that lands while the
Pencil is down, hovering (pen pointer events) or lifted less than 0.5 s ago gets
`preventDefault` on `touchstart`, so WebKit never starts a scroll or pinch for it.
A touch with a radius over 34 px (`radiusX`/`radiusY`, a palm), and anything that
lands with it, is ignored for its whole life. When a palm appears (or a touch
spreads into one) or the Pencil lands just after a finger began scrolling, the
scroll (and zoom) from that gesture is undone and the scroller gets
`.is-touch-locked` (`overflow: hidden`, which also stops a fling) until the hand
and the Pencil lift. Safari's `gesture*` pinch only starts when no hand is down
and the Pencil is away, and a pinch in progress is dropped if a palm or the
Pencil lands. See [research.md §3](research.md#3-building-an-obsidian-plugin-and-what-changes-on-ipad)
for details.

## Ink file format

`Lecture.pdf` → `Lecture.pdf.ink.json`, plain JSON with one stroke per line.
Coordinates are in PDF points from the page's top-left corner, and `pts` is a
flat list of `x, y, pressure` triples. Format v2 (PDF Ink 0.2) adds:

- `"inserted"`: pages added in PDF Ink, each with `{ id, after, pos, template, w, h }`.
  `after` is the PDF page it follows (`"0"` means before page 1).
- page keys `"+<id>"` in `"pages"` for ink on those added pages;
- an optional `"shape"` on a stroke (`line`, `rect`, `ellipse`, `triangle`,
  `polygon`), drawn as a constant-width line;
- `"nib": "fountain"` (+ optional `"nibAngle"` in radians, from the Pencil's azimuth),
  and `"tool": "pencil"` with an optional `"tilt"` array (0 flat … 1 upright, one per point).

Format v3 (PDF Ink 0.7) adds `"nib": "brush"`, `"opacity"` (0–1, absent = solid) and,
for fountain strokes, `"contrast"` (thick–thin, 0 even … 1; absent = 0.8). Format v4
(PDF Ink 0.9) adds `"dash": "dash" | "dot"` (drawn at an even width along a smoothed
centre line; absent = solid). Format v5 (PDF Ink 0.10) adds `"nibs"`: the fountain nib's
edge angle at every point (radians), so a stroke can turn as the Pencil turns; `"nibAngle"`
stays as the stroke's average for older versions. A file is written in the lowest version that holds it,
so older versions keep reading the rest.

v0.2 reads v1 files and upgrades them on the next save. Older versions open files in
a newer format read-only (v0.1 with v2, v0.2–0.6 with v3, v0.7–0.8 with v4, v0.9 with v5), so they never overwrite them. Full description in
[research.md §5](research.md#5-design-of-v1).

## Releasing

1. Bump `version` in `manifest.json` and `package.json`, and add it to `versions.json`.
2. Commit, then tag it with exactly the same version (no `v` prefix) and push the tag:
   ```bash
   git tag 0.2.0 && git push origin 0.2.0
   ```
3. The **Release** GitHub Action builds the plugin and publishes a GitHub release
   with `main.js`, `manifest.json` and `styles.css`. BRAT users then get the update.

## Tuning scribble to erase

The practice pad (⋯ → *Practise scribble to erase*) saves each stroke, labelled
"scribble" or "writing", to `.obsidian/plugins/pdf-ink/scribble-samples.json`
(newest 300). With an iCloud vault that file syncs to the Mac, so real samples
can drive changes to `analyzeScribble` in `src/shapes.ts`. Current thresholds (v0.5.1)
come from 177 real samples:

| Signal | Scribbles | Handwriting | Normal requires |
|---|---|---|---|
| Back-and-forth strokes | mostly 4–9 | 1–9 | ≥ 4 |
| Average stroke length (screen px) | 125–500 | 34–76 for zigzaggy letters | ≥ 90 |
| Speed (screen px/ms) | 1.35–2.44 | 0.09–0.73 | ≥ 1.0 |

Result on the samples with timing: 33/36 scribbles caught, 0/17 handwriting strokes
mistaken. The samples are personal handwriting and are not committed to the repo.
