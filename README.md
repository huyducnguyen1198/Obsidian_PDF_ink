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

- ✏️ **Apple Pencil writes, fingers scroll.** A resting palm is ignored.
- 🖊️ **Pen** with pressure, 🖍️ **highlighter** that sits under your writing, 🧽 **eraser**
- 🎨 4 colours per tool, a custom colour picker, and 3 sizes
- ↩️ **Undo / redo:** two-finger tap / three-finger tap, or ⌘Z / ⇧⌘Z
- 🔍 **Zoom:** pinch, or the − / ↔ / + buttons
- 💾 **Autosave.** Your PDF is never modified.
- 🔄 **Mac ↔ iPad safe:** writing done on two devices is merged, not overwritten
- 📍 Reopens at the page you were on, and `[[file.pdf#page=5]]` links work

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
| Write | Apple Pencil (or mouse) |
| Scroll | One finger |
| Zoom | Pinch with two fingers, or the − / ↔ / + buttons |
| Undo / redo | Two-finger tap / three-finger tap |
| Highlight | Highlighter tool; it goes *under* your writing |
| Erase | Eraser tool, then touch a stroke |
| Pick a colour | Tap a colour dot, or the 🌈 dot for any colour |
| Use Obsidian's normal PDF viewer | 📖 button at the top right of the tab |

Prefer Obsidian's viewer by default? Turn off **Open PDFs with PDF Ink** in the
plugin's settings. You can still pick **Write on PDF** from any PDF's right-click
menu.

## Where is my writing saved?

Next to the PDF, in a small text file:

```
Lecture.pdf            ← your PDF, never changed
Lecture.pdf.ink.json   ← your handwriting (editable strokes)
```

If you rename or move the PDF inside Obsidian, its ink file moves with it.

## Roadmap

- [x] **v0.1:** write, highlight, erase, undo, zoom, autosave, Mac ↔ iPad
- [ ] **v0.2:** add blank or lined pages · page thumbnails and outline · lasso (move,
  resize, recolour) · partial eraser · hold to snap shapes · laser pointer ·
  select and highlight PDF text · clickable links · export an annotated PDF
- [ ] **Later:** text boxes, images, ink inside embedded PDFs

> **About Apple Pencil double-tap and squeeze:** iPadOS only sends these to native
> apps, and Obsidian doesn't pass them on to plugins
> ([feature request](https://forum.obsidian.md/t/expose-apple-pencil-double-tap-native-pencil-interactions-to-mobile-plugins/118705)).
> v0.2 adds stand-ins: hold the Pencil still for a tool palette, and tap with one
> finger to switch between pen and eraser.

## Contributing

Bug reports and ideas are welcome in [Issues](../../issues). To build or hack on
the plugin, see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). The research behind
it (GoodNotes and CollaNote features, what's possible in a plugin) is in
[docs/research.md](docs/research.md).

## License

[MIT](LICENSE)
