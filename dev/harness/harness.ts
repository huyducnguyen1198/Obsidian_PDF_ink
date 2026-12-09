/**
 * Runs the editor in a plain browser (no Obsidian) for development and
 * automated testing: `npm run harness`, then open the printed URL.
 * Ink is kept in localStorage so it survives reloads.
 */
import * as pdfjs from 'pdfjs-dist';
import { EditorSettings, PdfInkEditor } from '../../src/editor/editor';
import { ScribblePad } from '../../src/editor/scribble-pad';
import { clonePrefs } from '../../src/prefs';
import type { TextStorage } from '../../src/store';

// --- minimal stand-ins for the DOM helpers Obsidian adds to elements -------
type Info = { cls?: string | string[]; text?: string; attr?: Record<string, string | number | boolean | null> };
const proto = HTMLElement.prototype as any;
proto.createEl = function (tag: string, info: Info = {}) {
	const el = document.createElement(tag);
	if (info.cls) el.className = Array.isArray(info.cls) ? info.cls.join(' ') : info.cls;
	if (info.text) el.textContent = info.text;
	for (const [k, v] of Object.entries(info.attr ?? {})) if (v !== null) el.setAttribute(k, String(v));
	this.appendChild(el);
	return el;
};
proto.createDiv = function (info?: Info) {
	return this.createEl('div', info);
};
proto.createSpan = function (info?: Info) {
	return this.createEl('span', info);
};
proto.empty = function () {
	while (this.firstChild) this.removeChild(this.firstChild);
};
proto.toggleClass = function (cls: string, on: boolean) {
	this.classList.toggle(cls, on);
};
proto.hasClass = function (cls: string) {
	return this.classList.contains(cls);
};
proto.removeClass = function (...cls: string[]) {
	this.classList.remove(...cls);
};
proto.addClass = function (...cls: string[]) {
	this.classList.add(...cls);
};
proto.setText = function (t: string) {
	this.textContent = t;
};
proto.setAttr = function (k: string, v: string | null) {
	if (v === null) this.removeAttribute(k);
	else this.setAttribute(k, v);
};

class LocalStorageText implements TextStorage {
	writes = 0;
	async read(path: string) {
		return localStorage.getItem(`ink:${path}`);
	}
	async write(path: string, text: string) {
		this.writes++;
		localStorage.setItem(`ink:${path}`, text);
	}
}

const ICONS: Record<string, string> = {
	'pen-line': '✎', pencil: '✏', 'pdf-ink-pencil': '✏', 'sliders-horizontal': '☰', palette: '🎨', 'chevrons-right': '»', 'chevron-down': '▾', highlighter: '▮', eraser: '⌫', 'undo-2': '↶', 'redo-2': '↷',
	'zoom-out': '−', 'zoom-in': '+', 'move-horizontal': '↔', lasso: '◌', zap: 'ϟ', 'text-cursor': 'I',
	'panel-left': '▤', 'file-plus-2': '⊕', hand: '✋', copy: '⧉', 'trash-2': '🗑', check: '✓',
	'move-vertical': '↕', 'more-horizontal': '⋯', 'settings-2': '⚙', 'pencil-line': '✎', 'panel-top-open': '▔', 'panel-top-close': '▔',
};

async function main() {
	pdfjs.GlobalWorkerOptions.workerSrc = './pdf.worker.min.mjs';
	const storage = new LocalStorageText();
	const params = new URLSearchParams(location.search);
	const pdfName = params.get('pdf') ?? 'sample.pdf';
	const data = await (await fetch(pdfName)).arrayBuffer();
	const settings: EditorSettings = {
		twoFingerUndo: true, fingerTapToggle: false, holdPalette: true, tripleTapEraser: true, eraserTapCount: 3, holdShapes: true, scribbleErase: true,
		scribbleSensitivity: 'normal', followPalette: false, paletteSide: 'right', paletteGap: 56,
		hideTitleBar: true, followPencilAngle: true, inkPrediction: true,
	};
	const samples: unknown[] = [];
	const openPad = () => {
		const overlay = document.body.createDiv({ cls: 'pdf-ink-harness-overlay' });
		const close = overlay.createEl('button', { text: 'Close', cls: 'pdf-ink-chip' });
		close.addEventListener('click', () => overlay.remove());
		new ScribblePad(overlay, {
			sensitivity: () => settings.scribbleSensitivity,
			setSensitivity: (s) => (settings.scribbleSensitivity = s),
			saveSample: (sample) => samples.push(sample),
		});
	};
	const editor = new PdfInkEditor(document.getElementById('app')!, {
		pdfjs,
		storage,
		inkPath: () => `${pdfName}.ink.json`,
		icon: (el, name) => (el.textContent = ICONS[name] ?? name),
		notify: (msg) => console.warn(msg),
		prefs: clonePrefs(undefined),
		savePrefs: () => {},
		settings,
		saveSettings: () => {},
		isIOS: params.has('ios'),
		openUrl: (url) => ((window as any).__openedUrls ??= []).push(url),
		openScribblePad: openPad,
		moreActions: () => [],
	});
	await editor.open(data, Number(params.get('page') ?? 0));
	(window as any).__ink = { editor, storage, pdfName, settings, samples, openPad, data: await (await fetch(pdfName)).arrayBuffer() };
	document.body.dataset.ready = '1';
}

main().catch((err) => {
	console.error(err);
	document.body.textContent = `Harness failed: ${err}`;
});
