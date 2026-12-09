# PDF Ink: research and feasibility

What GoodNotes and CollaNote do with PDFs, how an Obsidian plugin can do the
same on iPad, and which features port easily, port with work, or not at all.

> **Bottom line.** The core “PDF as paper” experience ports well: open a PDF,
> write with Apple Pencil, highlight, erase, undo, autosave as editable strokes,
> and sync between Mac and iPad. That is v1, built in this repo. Selection,
> shapes, text, page tools and PDF export are moderate work. Features that need
> native iOS frameworks are blocked or need an outside service:
> handwriting recognition and search, Pencil double-tap or squeeze, real-time
> collaboration, and native-grade (PencilKit) latency.

---

## 1. Method

Both apps were studied from their iPad app bundles. Only metadata and
resources were read (no code was run or decompiled):

| | GoodNotes 6 | CollaNote |
|---|---|---|
| Version | 6.7.21 | 5.1.2 |
| Minimum iPadOS | 17.0 | 18.6 |
| What was read | `Info.plist`, module names, ~5,700 English UI strings, ML model names | `Info.plist`, screen names, ~2,000 English UI strings, `DKModel.proto` (its ink data model) |

---

## 2. Feature inventory

Evidence comes from UI strings in each app (quoted in *italics*).

### 2.1 Writing on the page

| Area | GoodNotes 6 | CollaNote 5 |
|---|---|---|
| Pens | Ball, Fountain, Brush pen; pencils (H, HB, B, soft/hard). *Pressure sensitivity*, *Adjust Thickness by Speed*, *React to Pen Rotation*, *Tip sharpness*, *Stroke stabilization* | *25 Pens and Brushes*: ball, fountain, felt tip, dotted, dashed, brush, water brush, sketch pencil, *AI Pen*. Stabilizer |
| Highlighter | Highlighter, *Draw in Straight Line*, sits under ink | Marker, *Vector Marker*, *Rounded Line Marker* |
| Eraser | *Stroke Eraser*, *Pixel/Precision Eraser*, *Erase Highlighter Only*, *Erase Tape Only*, *Scribble to Erase*, *Auto-Deselect* | Whole-stroke eraser, *Strikethrough to erase*, *When the eraser lifts, the pen … comes back by itself* |
| Shapes | *AutoShape*: *Draw and Hold*, *Require Hold to Snap*, *Snap to Other Shapes*; rectangle, ellipse, triangle, diamond, arrows | *AutoShape* (*draw and hold for 1 second*), filled shapes (*Tap at handwriting or shape to fill*) |
| Lasso | *Freehand Selection*, *Rectangular Selection*, *Circle to Lasso*; move, resize, recolour, *Convert to Text* | Lasso with filters (ink / highlighter / attachments), copy handwriting as image, convert to text |
| Guides | *Ruler* (set angle/position), *Zoom Window* | Ruler + *Protractor* |
| Presenting | *Laser Pointer*, presentation mode (*Audience sees what presenter sees*) | *Laser Pointer*, *Present your note to a class or meeting* |

### 2.2 Other content on the page

| Area | GoodNotes 6 | CollaNote 5 |
|---|---|---|
| Text | Text boxes (fonts, styles, saved styles), *Sticky Note*, *Comments*, *LaTeX*/*Math* | Text boxes, handwriting into a text box, rich-text paste |
| Media | Images, *Elements* (stickers), *Tape* (hide-and-reveal study tape), *Table* | Images, stickers and *AI Stickers*, live web pages, audio |
| Links | Hyperlinks, links to pages | *Page Link*, *Link to Website* |

### 2.3 Intelligence

| Area | GoodNotes 6 | CollaNote 5 |
|---|---|---|
| Handwriting | Recognition and search, *Convert to Text*, *Spellcheck*, *Word Complete*, math to LaTeX. Ships on-device ML models (`StrokeClassificationGraphNN…`, `BlockNEAT….mlmodelc`) | *Recognize text*, translate selected handwriting |
| AI | *Ask Goodnotes*, AI typing, math assistant, LLM chat, flashcards and exam prep | *CollaNote AI*, *Generate Image*, ChatGPT |
| Audio | Recording plus transcription | *Record Audio and Sync with Handwriting* |

### 2.4 Document and navigation

| Area | GoodNotes 6 | CollaNote 5 |
|---|---|---|
| Navigation | Thumbnails, *Outline*, bookmarks, *Search Document*, *Return to Page* | *PDF Outlines*, *Bookmarks*, *Find page*, search |
| Pages | Add, insert or duplicate pages; paper *Templates* | Insert, duplicate or delete; paper templates; *Drag any edge of the page to make room* (extra space) |
| Layout | Vertical or horizontal scroll, full screen | *Single Page* / *Two Pages*, *Reading Mode*, dark paper |
| Input | Palm rejection, Pencil gestures, *Palette shortcuts* | *Palm Rejection*, *Draw with Fingers*, *Apple Pencil Double Tap*, *Hover Preview*, *Undo: tap with 2 fingers, Redo: tap with 3 fingers* |

### 2.5 Storage, sync and sharing

| Area | GoodNotes 6 | CollaNote 5 |
|---|---|---|
| Format | Own `.goodnotes` package | `.cnote` package or zip; ink is protobuf (below) |
| Sync | iCloud or *Goodnotes Cloud* | iCloud Drive / Files |
| Export | PDF *Flattened* vs *Editable*, *Include Annotation* | PDF, PNG, PowerPoint, `.cnote`, *Transfer via HTTP* |
| Safety | Password lock | Password lock, *Version History* |
| Collaboration | Shared docs with live cursors, comments | Rooms, voice chat, community map |

### 2.6 How CollaNote stores ink, and why it matters

`DKModel.proto` from CollaNote, shortened:

```proto
message PBStroke {
  string id = 1;
  repeated PBStrokePoint strokePoints = 2;   // x, y, width, timeOffset, force, altitude, azimuth, opacity
  PBInkTool inkTool = 3;                      // width, colour (RGBA), inkType
  double createdDate = 4;
  optional string user = 5;                   // author, for collaboration
  optional bool isOutlineShape = 6;
  optional bool isFilledShape = 7;
}
```

Every stroke is a separate, editable vector object with its own id and its own
points. That is the opposite of what Preview does: Preview flattens your writing
into a picture and keeps no editing state, which was the original complaint.
PDF Ink uses the same idea: one JSON object per stroke (see §5).

---

## 3. Building an Obsidian plugin (and what changes on iPad)

**Files.** A plugin is a folder `<vault>/.obsidian/plugins/<id>/` with
`manifest.json` (id, version, `minAppVersion`, `isDesktopOnly`), `main.js`
(one CommonJS bundle) and optional `styles.css`. The source is TypeScript,
bundled with esbuild, and typed by the `obsidian` npm package (`obsidian.d.ts`
is the real API reference).

**Lifecycle.** `class X extends Plugin` gets `onload()` and `onunload()`.
Everything registered through `this.register*` is cleaned up automatically.

**Custom file views.** `registerView(type, leaf => new MyView(leaf))` with a
`FileView` subclass: `onLoadFile`, `onUnloadFile`, `canAcceptExtension`,
`getState`/`setState`. `registerExtensions(['ext'], type)` makes a file type
open in that view.

**Files.** Use `app.vault` (`read`, `modify`, `create`, `readBinary`) and
listen for `modify`, `rename`, `create` and `delete`. These work identically on
desktop and mobile.

**PDF rendering.** `loadPdfJs()` returns the pdf.js copy that Obsidian already
bundles, so the plugin doesn't ship its own (about 1 MB plus a worker).

**Settings.** `loadData()`/`saveData()` read and write `data.json`, and a
`PluginSettingTab` provides the UI.

**Mobile.** Set `isDesktopOnly: false` and use no Node or Electron APIs. On iPad,
Obsidian runs in WKWebView, Safari's engine. Platform checks come from
`Platform.isIosApp`, `Platform.isTablet` and so on.

**Getting it onto the iPad.**
- *iCloud vault:* the `.obsidian/plugins` folder syncs. Build on the Mac, copy
  into the vault, then enable it on the iPad.
- *Obsidian Sync:* turn on *Installed community plugins* and *Sync all other
  types*, which covers the `.json` ink files.
- *Public release:* use BRAT for beta testing, then submit to the community
  plugin list.

### What the iPad webview gives you, and what it doesn't

| Available in WKWebView | Not available |
|---|---|
| Apple Pencil through **touch events** (`touchType: "stylus"`, `force`, `altitudeAngle`, `azimuthAngle`) and pointer events (`pointerType: "pen"`, `pressure`, tilt) | PencilKit, Apple's native ink engine (latency prediction, Metal rendering) |
| Finger vs Pencil separation, which gives palm rejection | Pencil **double-tap**, **squeeze**, barrel roll, haptics |
| Canvas 2D, Path2D, `mix-blend-mode` | Apple's handwriting recognition (Vision/PencilKit) |
| pdf.js rendering and text layer | Unlimited canvas memory. WebKit caps total canvas memory, so pages must be rendered lazily |
| Safari pinch `gesture*` events | `getPredictedEvents` (latency hiding) |
| Pencil hover arrives as pointer events (iPadOS 16.1+, needs device testing) | |

A report from Apple's developer forums found that Pencil pointer events can be
lower-sampled than touch events. PDF Ink therefore reads the Pencil from touch
events and blocks scrolling only for stylus touches, so fingers keep scrolling.

---

## 4. Feasibility

Legend: ✅ straightforward · 🟡 moderate work · 🟠 hard / big · ⛔ not possible in a plugin, or needs an outside service.

| Feature | Rating | Why / how | Target |
|---|---|---|---|
| Open a PDF and write on it like paper | ✅ | `FileView` + pdf.js + canvas | **v1 ✔** |
| Pressure-sensitive pen, colours, sizes | ✅ | `perfect-freehand` outlines (used by tldraw and Excalidraw) | **v1 ✔** |
| Highlighter that sits under ink | ✅ | Drawn first, `multiply` blend | **v1 ✔** |
| Stroke eraser | ✅ | Segment hit test | **v1 ✔** |
| Undo/redo, ⌘Z, 2-/3-finger tap | ✅ | Id-based history | **v1 ✔** |
| Autosave as editable strokes; Mac↔iPad sync | ✅ | Sidecar JSON with a three-way merge by stroke id | **v1 ✔** |
| Pencil draws, fingers scroll (palm rejection) | ✅ | `touchType` split | **v1 ✔** (tune on device) |
| Zoom (buttons, pinch, ⌘-scroll) | 🟡 | Done; crisp deep zoom needs tiled rendering | **v1 ✔** basic |
| Resume at last page; `[[file.pdf#page=5]]` links | ✅ | View state / ephemeral state | **v1 ✔** |
| Pixel (partial) eraser | 🟡 | Split strokes where the eraser crosses | v2 |
| Lasso: select, move, resize, recolour, delete | 🟡 | Hit tests plus a transform layer | v2 |
| Draw-and-hold shapes, straight-line highlighter | 🟡 | Simple fitting for line, ellipse and polygon | v2 |
| Page thumbnails, PDF outline, go to page | 🟡 | pdf.js `getOutline()`, small renders | v2 |
| Export annotated PDF (flattened, vector) | 🟡 | `pdf-lib`: draw strokes as PDF paths | v2 |
| Select or search the PDF's own text | 🟡 | pdf.js text layer; conflicts with drawing, so needs a mode | v2 |
| Clickable links inside the PDF | 🟡 | pdf.js annotation layer | v2 |
| Ruler, laser pointer, zoom window | 🟡 | Overlays | v2/v3 |
| Text boxes, images, stickers | 🟡 | DOM overlay objects plus new sidecar object types | v3 |
| Insert blank or template pages, extra space | 🟠 | Virtual pages in the sidecar (no PDF rewrite), or `pdf-lib` | v3 |
| Write real PDF ink annotations (seen by Preview etc.) | 🟠 | `pdf-lib` `/Ink` annotations; risky on large files and sync | v3 (optional export) |
| Ink inside embeds `![[file.pdf]]` | 🟠 | Patching Obsidian's PDF embed (private API) | later |
| Pencil-textured brushes (tilt shading) | 🟠 | Custom stamp renderer | later |
| Audio recording synced to strokes | 🟠 | `MediaRecorder` + timestamps (strokes already have `t`) | later |
| Handwriting recognition, search, convert to text | ⛔/🟠 | No on-device API in the webview. Needs a cloud OCR/LLM service (API key, privacy) or a heavy bundled model | research |
| Spellcheck, word complete, math to LaTeX | ⛔ | Depends on recognition | — |
| Pencil double-tap or squeeze to switch tools | ⛔ | Not exposed to web content | — |
| Live multi-user collaboration | ⛔ | Needs a server. Multi-device sync for one person works through the vault | — |
| PencilKit-level latency | ⛔ | Web canvas adds about 1–2 frames. Mitigated by a small live overlay canvas | — |
| Password lock, flashcards, AI | — | Out of scope, or already handled by vault tools and other plugins | — |

### Main risks

1. **Taking over `.pdf`** uses Obsidian's internal `viewRegistry`. It works in
   1.12 (tested), but an update could break it. The fallback is already built:
   the file menu's *Write on PDF* uses only the public API.
2. **iPad memory.** Only pages near the screen keep canvases. Canvas size is
   capped at about 6 MP on iOS, so very deep zoom gets soft until tiled
   rendering exists.
3. **Obsidian's own swipe gestures** (open sidebar, pull-down) might react to
   Pencil strokes. Stylus touches are kept from reaching Obsidian
   (`stopPropagation`), but this needs testing on the device.
4. **Sync timing.** iCloud and Obsidian Sync are file-level. PDF Ink merges by
   stroke id before every save, so writing on both devices doesn't lose
   strokes. Edits made at the same moment on two devices still depend on the
   sync service delivering the file.

---

## 5. Design of v1

```
src/
  main.ts            plugin: takes over .pdf, file menu, commands, rename handling
  obsidian/view.ts   FileView wrapper (load/unload, ⌘Z scope, page state, #page= links)
  obsidian/storage.ts vault-backed text storage
  editor/editor.ts   the paper: layout, lazy pdf.js rendering, Pencil/mouse input,
                     eraser, zoom, autosave scheduling (no Obsidian dependency)
  editor/toolbar.ts  tools, colours, sizes, undo/redo, zoom
  model.ts           strokes, sidecar format, 3-way merge
  store.ts           read, merge, write cycle (queued, never loses strokes)
  render.ts          perfect-freehand → cached Path2D
  geometry.ts        eraser hit testing
```

**Sidecar file.** `Lecture.pdf` gets `Lecture.pdf.ink.json` in the same folder.
The PDF is never modified. Coordinates are in PDF points (1/72 inch) from the
page's top-left corner, so ink is independent of zoom and device:

```json
{
  "format": "obsidian-pdf-ink",
  "version": 1,
  "pages": {
    "1": [
      {"id":"m4x2k9a1b2","tool":"pen","color":"#1e1e1e","width":1.6,"t":1733650000000,"pts":[72.5,140.25,0.41, 73.1,140.9,0.47]}
    ]
  }
}
```

`pts` is a flat list of `x, y, pressure` triples. There is one stroke per line, so
the file stays readable and diffs cleanly in git.

**Sync and merge.** Before every write, the store re-reads the file. If another
device changed it, the store merges by stroke id: strokes added on either side
are kept and deletions on either side are applied, then it writes. An unreadable
file is backed up (`*.corrupt-<time>.json`) instead of overwritten, and a file
from a newer format version is never written.

---

## 6. Roadmap

- **v0.1 (done):** write, highlight, erase, undo/redo, zoom, autosave, Mac↔iPad merge.
- **v0.2 (done):** added pages (blank, lined, grid, dotted) stored in the sidecar,
  thumbnails and outline, lasso (move, resize, recolour, duplicate, delete), partial
  eraser, scribble to erase, hold to snap shapes, laser pointer, hover cursor, PDF
  text selection with highlight and copy, links, annotated PDF export (pdf-lib), and
  per-gesture switches on the toolbar. Pencil double-tap and squeeze are replaced by
  stand-ins: hold-still palette, scribble to erase, and tapping a tool again to go back.
- **v0.3 (done):** "New note" makes a PDF notebook on iPad (hooks Obsidian's
  `file-explorer:new-file` command; "New Markdown note" stays available), follow palette
  (tool strip tracking the pen's height, with move distance and top/bottom limits),
  continuous stroke width (0.1–8 pt pen), scribble to erase in any direction with
  sensitivity levels, a coverage rule and a practice pad, and a hidden title bar with a ⋯ menu.
- **v0.4 (done):** triple-tap one-shot eraser (taps held back 0.45 s so dots still
  work), fountain nib (direction-dependent width at a 45° nib + pressure + tapered ends),
  scribble detection tuned on real samples (minimum on-screen stroke length).
- **v0.5 (done):** Apple Pencil angles: azimuth sets the fountain nib (tilt-weighted axial
  mean per stroke → `nibAngle`), altitude drives a new Pencil tool (per-point `tilt`:
  width up to 3.5×, lighter, seeded graphite grain). Pencil double-tap, squeeze and
  barrel roll remain unavailable to plugins.
- **v0.6 (done):** ink prediction, our own take on Apple's predicted touches. It
  extrapolates the last ~24 ms of Pencil motion about one frame ahead (max 14 px, damped
  on turns, off on reversals, retracts after 45 ms), draws it only, and never saves it.
  Benchmarks showed full live redraw costs <1 ms for normal strokes (<2 ms at 4,000
  points), so incremental/chunked live rendering was not worth its complexity.
- **Next:** text boxes, images and stickers, ruler, ink in embeds, tiled rendering for
  sharp deep zoom.
- **Research:** handwriting search through an opt-in OCR service.
