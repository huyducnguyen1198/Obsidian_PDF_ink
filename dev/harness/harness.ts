/**
 * Runs the editor in a plain browser (no Obsidian) for development and
 * automated testing: `npm run harness`, then open the printed URL.
 * Ink is kept in localStorage so it survives reloads.
 */
import * as pdfjs from 'pdfjs-dist';
import { PdfInkEditor } from '../../src/editor/editor';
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
	'pen-line': '✎', highlighter: '▮', eraser: '⌫', 'undo-2': '↶', 'redo-2': '↷',
	'zoom-out': '−', 'zoom-in': '+', 'move-horizontal': '↔',
};

async function main() {
	pdfjs.GlobalWorkerOptions.workerSrc = './pdf.worker.min.mjs';
	const storage = new LocalStorageText();
	const params = new URLSearchParams(location.search);
	const pdfName = params.get('pdf') ?? 'sample.pdf';
	const data = await (await fetch(pdfName)).arrayBuffer();
	const editor = new PdfInkEditor(document.getElementById('app')!, {
		pdfjs,
		storage,
		inkPath: () => `${pdfName}.ink.json`,
		icon: (el, name) => (el.textContent = ICONS[name] ?? name),
		notify: (msg) => console.warn(msg),
		prefs: clonePrefs(undefined),
		savePrefs: () => {},
		twoFingerUndo: true,
		isIOS: params.has('ios'),
	});
	await editor.open(data, Number(params.get('page') ?? 0));
	(window as any).__ink = { editor, storage, pdfName };
	document.body.dataset.ready = '1';
}

main().catch((err) => {
	console.error(err);
	document.body.textContent = `Harness failed: ${err}`;
});
