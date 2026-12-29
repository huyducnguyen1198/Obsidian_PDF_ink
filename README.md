<h1 align="center">✍️ PDF Ink</h1>

<p align="center">
  <b>Write on PDFs in Obsidian like it's paper.</b><br>
  Made for iPad + Apple Pencil. Works with a mouse on desktop too.
</p>

<p align="center">
  <img src="docs/images/screenshot.png" alt="A lecture PDF annotated with PDF Ink in Obsidian" width="820">
</p>

Tap a PDF in your vault and start writing. There's **no save button**: your
handwriting is saved automatically as editable strokes, and it syncs to your
other devices along with the rest of your vault.

## Features

**Writing**
- ✏️ **Apple Pencil writes, fingers scroll.** Your hand can rest on the page: a palm, or fingers that land while the Pencil is down, hovering or just lifted, never scroll or zoom, and a nudge your hand gave the page as you laid it down is put back when the Pencil touches. **Ink prediction** keeps the line right at the tip
- 🖊️ **Pen** with pressure: **ballpoint**, **fountain** (a real broad nib: the stroke is exactly what the nib sweeps, and the nib turns as you turn the Pencil, even mid-stroke; you set how dramatic the thick-and-thin is; while hovering and writing, the tip shows the nib's edge) or **brush** (press harder for a broader line)
- ✏️ **Pencil** with a graphite grain: hold it upright for fine lines, tilt it over to shade
- 🖍️ **Highlighter** that sits under your writing
- 📏 **Any width,** from hair-thin 0.1 pt up: 3 quick sizes plus a slider, and **opacity** for every pen, pencil and highlighter
- ➖ **Dashed or dotted lines** for any pen, the pencil and the highlighter, including shapes you snap (dashed boxes, dotted circles, dashed straight lines)
- 🧽 **Eraser:** whole strokes, or **partial** (erase just the part you touch)
- ✍️ **Scribble to erase:** scribble quickly back and forth (4 times) over writing with the pen; no need to switch tools (tuned on real iPad handwriting, by stroke length and speed, so normal writing isn't mistaken for a scribble)
- 👆 **Tap → eraser:** tap the Pencil three times (or twice; your choice) on one spot, erase, lift, and you're back to your pen
- 📐 **Hold to snap shapes:** pause at the end of a line, circle, box or triangle and it straightens out
- ➰ **Lasso:** circle strokes to move, resize, recolour, duplicate or delete them
- 🔴 **Laser pointer** for presenting (never saved)

**Pages & PDF**
- 📓 **New notebooks:** on iPad, Obsidian's **New note** makes a PDF notebook to write on (blank, lined, grid or dotted; A4 or Letter)
- 📄 **Add pages** anywhere, or tap **＋ Add page** after the last one; your PDF file stays untouched
- 🗂️ **Page thumbnails** and the PDF's **outline** in a sidebar
- 🔤 **Select PDF text** to highlight or copy it, and tap **links** inside the PDF
- 📤 **Export an annotated PDF** with your ink drawn in, to share or print

**Everything else**
- 🎨 **Pen palette:** tools and colours floating at 2 o'clock from your pen tip. It glides along while you write, stands still when you lift the Pencil a little (hover) so you can tap it, and fades away when you lift the Pencil out of range
- 🎨 Hold the Pencil still for half a second to open a **tool palette** right at the tip
- 🖥️ **More room to write:** Obsidian's title bar is hidden in PDF tabs (bring it back from the ⋯ menu)
- ↩️ **Undo / redo:** toolbar, two-finger / three-finger tap, or ⌘Z / ⇧⌘Z
- 🔍 **Zoom:** pinch, or the − / ↔ / + buttons
- 💾 **Autosave**, and **Mac ↔ iPad safe**: writing from both devices is merged, not overwritten
- ✋ Every gesture can be switched off from the toolbar

## 📱 Install on iPad

About 2 minutes, all on the iPad, no computer needed.

1. **Get BRAT** (it installs plugins straight from GitHub).
   Open Obsidian → ⚙️ **Settings** → **Community plugins**. Turn off *Restricted mode*
   if it's on, then tap **Browse**, search **BRAT**, tap **Install**, then **Enable**.
2. **Add PDF Ink.** In Settings, open **BRAT** (under *Community plugins* in the
   sidebar) → **Add beta plugin**, paste this, and tap **Add plugin**:
   ```
   huyducnguyen1198/Obsidian_PDF_ink
   ```
3. **Turn it on:** Settings → **Community plugins** → switch on **PDF Ink**.
4. **Open any PDF** in your vault and write with your Apple Pencil ✍️

BRAT keeps PDF Ink up to date on its own.

> 🔜 **Coming soon:** PDF Ink in Obsidian's official plugin directory. Then installing
> is just **Browse → search "PDF Ink" → Install**, with no BRAT needed.

<details>
<summary><b>Other ways to install</b> (Mac/PC, iCloud, manual)</summary>

**Same steps on Mac or PC.** BRAT works on every platform.

**Manual:**
1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](../../releases/latest).
2. Put them in your vault, in the folder `.obsidian/plugins/pdf-ink/`.
3. Restart Obsidian and switch on **PDF Ink** under Settings → Community plugins.

**Vault in iCloud?** Installing on your Mac is enough; the plugin syncs to the
iPad by itself. With **Obsidian Sync**, turn on *Installed community plugins* and
*Sync all other types* in the Sync settings.

</details>

## How to use

| To… | Do this |
|---|---|
| Write / scroll | Apple Pencil writes, one finger scrolls. While the Pencil is down, hovering, or lifted less than half a second ago, fingers don't scroll or zoom (two- and three-finger taps still undo and redo), so rest your hand anywhere |
| Switch tools fast | **Hold the Pencil still** on the page → tool palette at the tip |
| Erase one thing quickly | **Tap the Pencil 3× on one spot** → the next stroke erases → lift → back to your pen. Prefer 2 taps? ✋ → *Taps for the eraser* → **Double-tap** |
| Erase without switching | **Scribble** back and forth over it with the pen. Too hard or too easy? ✋ → Scribble sensitivity, or ⋯ → **Practise scribble to erase** |
| Keep tools near your hand | **🎨** on the toolbar (or ⋯ → *Show pen palette*). Its ⚙ sets 2 o'clock or 10 o'clock (left hand) and how far from the pen it floats |
| Very thin (or thick) lines | Tap the width chip (e.g. *Ball · 1.2 pt*), or tap the pen you're holding again → *Width* slider |
| Fountain or brush pen | Width chip → **Fountain** or **Brush** (next to Ball). Fountain: turn your hand to move the thick and thin strokes. Brush: press harder for a broader line |
| See-through ink, or more / less thick–thin | Width chip → *Opacity* for any pen, and *Thick–thin* for the fountain pen, with a preview |
| Dashed or dotted line | Width chip (e.g. *Ball · 1.2 pt*) → **Dashed** or **Dotted**, or hold the Pencil still on the page → palette → **Dashed** / **Dotted**. Hold still at the end of a line, box or circle to snap it into a clean dashed shape |
| A button is missing from the toolbar | On a narrow screen it's behind **»** at the right end (the bar stays one row, so the page never jumps) |
| Shade like a pencil | Pencil tool (the wooden pencil, between the pen and the highlighter) → tilt the Apple Pencil over |
| New notebook | iPad: **+** → **New note**. Anywhere: ribbon 📓, command "New notebook (PDF)", or right-click a folder |
| Go back to the pen | Tap the eraser, lasso or laser button **again** |
| Straight line, circle, box | Draw it, then **keep the Pencil still** for a moment at the end |
| Move or resize writing | Lasso ➰ → circle it → drag it, or drag the corner handle |
| Undo / redo | Two-finger tap / three-finger tap |
| Add a page | Page button ⊕ → pick blank, lined, grid or dotted |
| Jump around | Sidebar ▤ → page thumbnails or the PDF's outline |
| Highlight PDF text | Text tool **I** → select text → **Highlight** |
| Share with your ink | ⋯ on the toolbar → **Export annotated PDF** |
| Obsidian's PDF viewer / title bar | ⋯ on the toolbar → **Open in Obsidian PDF viewer** / **Show title bar** |
| Turn gestures on or off | ✋ button on the toolbar |
| Keyboard (iPad keyboard or Mac) | **P** pen · **H** highlighter · **E** eraser · **L** lasso · **K** laser · **T** text · ⌘Z undo |

Prefer Obsidian's own PDF viewer? Use ⋯ → **Open in Obsidian PDF viewer**, or turn
off **Open PDFs with PDF Ink** in the plugin's settings. Want Markdown from **New note**
on iPad again? Settings → PDF Ink → *"New note" creates a PDF notebook* → **Never**
(or use the **New Markdown note** button on the new-tab page).

> **Apple Pencil double-tap and squeeze** only reach native apps; Obsidian doesn't
> pass them to plugins ([feature request](https://forum.obsidian.md/t/expose-apple-pencil-double-tap-native-pencil-interactions-to-mobile-plugins/118705)).
> Holding the Pencil still (palette) and scribble-to-erase are the stand-ins.

## Where is my writing saved?

Next to the PDF, in a small text file:

```
Lecture.pdf            ← your PDF, never changed
Lecture.pdf.ink.json   ← your handwriting (editable strokes) and any pages you added
```

If you rename or move the PDF inside Obsidian, its ink file moves with it.

## Roadmap

- [x] **v0.1:** write, highlight, erase, undo, zoom, autosave, Mac ↔ iPad
- [x] **v0.2:** add pages · thumbnails and outline · lasso · partial eraser · scribble to erase ·
  shapes · laser · tool palette · select and highlight PDF text · links · export annotated PDF
- [x] **v0.3:** new notebooks from **New note** on iPad · follow palette · width slider down to 0.1 pt ·
  easier scribble to erase with a practice pad · hidden title bar
- [x] **v0.4:** triple-tap eraser · fountain pen · scribble detection tuned on real handwriting
- [x] **v0.5:** Pencil tool (tilt to shade) · fountain nib follows the Pencil's angle
- [x] **v0.6:** ink prediction (less lag) · 0.6.1: dots and tiny dashes no longer vanish, prediction follows curves,
  ink no longer shifts when you lift the Pencil
- [x] **v0.7:** brush pen · opacity · fountain thick–thin control · a pencil icon that looks like a pencil
- [x] **v0.8:** pen palette at 2 o'clock that follows, waits and hides with the Pencil · one-row toolbar with a » menu ·
  0.8.1: fountain pen strokes land blunt and end firm (no fading tips), steady thick–thin on slow strokes
- [x] **v0.9:** dashed and dotted lines, for strokes and snapped shapes (kept in PDF export) · 0.9.3: the fountain pen's hover tip shows the nib's angle
- [x] **v0.10:** the fountain pen is a real nib: exact nib-shaped strokes, the nib turns with the Pencil mid-stroke, the nib line stays at the tip while writing
- [ ] **Next:** text boxes, images and stickers, ruler, ink shown inside embedded PDFs (`![[file.pdf]]`)

## Contributing

Bug reports and ideas are welcome in [Issues](../../issues). To build or hack on
the plugin, see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). The research behind
it (GoodNotes and CollaNote features, what's possible in a plugin) is in
[docs/research.md](docs/research.md).

## License

[MIT](LICENSE)
