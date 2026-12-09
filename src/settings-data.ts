/** Plugin settings: shape, defaults and loading (no Obsidian imports, so it's testable). */
import type { EditorSettings } from './editor/editor';
import type { PaperSize } from './notebook';
import { clonePrefs, ToolPrefs } from './prefs';

export type NewNoteMode = 'tablet' | 'always' | 'never';

export interface PdfInkSettings {
	/** Open .pdf files with PDF Ink instead of Obsidian's viewer. */
	openPdfsByDefault: boolean;
	/** When Obsidian's "New note" makes a PDF notebook instead of a Markdown note. */
	newNoteCreatesNotebook: NewNoteMode;
	notebookSize: PaperSize;
	/** Gestures, pen palette and title bar (also switchable from the toolbar). */
	gestures: EditorSettings;
	prefs: ToolPrefs;
}

export const DEFAULT_GESTURES: EditorSettings = {
	twoFingerUndo: true,
	fingerTapToggle: false,
	holdPalette: true,
	tripleTapEraser: true,
	eraserTapCount: 3,
	holdShapes: true,
	scribbleErase: true,
	scribbleSensitivity: 'normal',
	followPalette: false,
	paletteSide: 'right',
	paletteGap: 56,
	hideTitleBar: true,
	followPencilAngle: true,
	inkPrediction: true,
};

export function loadSettings(raw: (Partial<PdfInkSettings> & { twoFingerUndo?: boolean }) | null | undefined): PdfInkSettings {
	const gestures: EditorSettings = { ...DEFAULT_GESTURES, ...(raw?.gestures ?? {}) };
	// v0.1 stored this one at the top level.
	if (typeof raw?.twoFingerUndo === 'boolean' && raw.gestures?.twoFingerUndo === undefined) gestures.twoFingerUndo = raw.twoFingerUndo;
	if (!['easy', 'normal', 'strict'].includes(gestures.scribbleSensitivity)) gestures.scribbleSensitivity = 'normal';
	if (gestures.eraserTapCount !== 2) gestures.eraserTapCount = 3;
	if (gestures.paletteSide !== 'left') gestures.paletteSide = 'right';
	if (typeof gestures.paletteGap !== 'number' || !(gestures.paletteGap >= 16 && gestures.paletteGap <= 200)) gestures.paletteGap = DEFAULT_GESTURES.paletteGap;
	// The v0.3–0.7 edge strip's settings (it became the pen palette in v0.8).
	for (const old of ['followSide', 'followDistance', 'followTop', 'followBottom']) delete (gestures as unknown as Record<string, unknown>)[old];
	return {
		openPdfsByDefault: raw?.openPdfsByDefault ?? true,
		newNoteCreatesNotebook: raw?.newNoteCreatesNotebook === 'always' || raw?.newNoteCreatesNotebook === 'never' ? raw.newNoteCreatesNotebook : 'tablet',
		notebookSize: raw?.notebookSize === 'Letter' ? 'Letter' : 'A4',
		gestures,
		prefs: clonePrefs(raw?.prefs),
	};
}
