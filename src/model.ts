/**
 * Ink data model + the on-disk sidecar format.
 *
 * Coordinates are stored in page space at scale 1 (1 unit = 1 PDF point),
 * origin at the page's top-left corner, y pointing down — i.e. exactly the
 * space of `page.getViewport({ scale: 1 })` in pdf.js. That keeps strokes
 * independent of zoom level, screen size and device.
 *
 * Pages are identified by a *page key*:
 *   - "1", "2", …   the PDF's own pages (1-based page number)
 *   - "+<id>"       a page inserted in PDF Ink (stored only in the sidecar;
 *                   the PDF file is never modified)
 */

export type InkTool = 'pen' | 'pencil' | 'highlighter';
export type LineDash = 'dash' | 'dot';
export type ShapeKind = 'line' | 'rect' | 'ellipse' | 'triangle' | 'polygon';

export interface InkStroke {
	/** Unique, stable id (used for undo and for merging edits from other devices). */
	id: string;
	tool: InkTool;
	/** CSS hex colour, e.g. "#1e1e1e". */
	color: string;
	/** Nominal stroke width in PDF points. */
	width: number;
	/** Creation time, ms since epoch. */
	t: number;
	/** Flat list of points: [x0, y0, p0, x1, y1, p1, ...]; p = pressure 0..1. */
	pts: number[];
	/** Set for snapped shapes and straight lines: drawn as a constant-width line through `pts`. */
	shape?: ShapeKind;
	/** Pen nib: "fountain" = calligraphic thick/thin, "brush" = width follows pressure. Absent = ballpoint. */
	nib?: 'fountain' | 'brush';
	/** Fountain nib edge angle in radians (from the Pencil's azimuth). Absent = 45°. Average over the stroke. */
	nibAngle?: number;
	/** Fountain only: the nib edge angle at each point (turning the Pencil turns the nib mid-stroke). */
	nibs?: number[];
	/** Fountain only: how much the line swells, 0 (even) … 1 (hairline to full). Absent = DEFAULT_CONTRAST. */
	contrast?: number;
	/** 0 … 1. Absent = opaque. */
	opacity?: number;
	/** Line style: dashed or dotted, drawn at an even width. Absent = solid. */
	dash?: LineDash;
	/** Pencil only: how upright the Pencil was at each point, 0 (flat) … 1 (upright). */
	tilt?: number[];
}

export type PageTemplate = 'blank' | 'lined' | 'grid' | 'dotted';
export const PAGE_TEMPLATES: PageTemplate[] = ['blank', 'lined', 'grid', 'dotted'];

/** A page added in PDF Ink (not part of the PDF). */
export interface InsertedPage {
	id: string;
	/** PDF page key this page follows ("0" = before the first PDF page). */
	after: string;
	/** Order among pages inserted after the same PDF page (ascending). */
	pos: number;
	template: PageTemplate;
	w: number;
	h: number;
	t: number;
}

/** Strokes per page; key = page key. */
export type StrokeMap = Map<string, InkStroke[]>;

export interface InkData {
	strokes: StrokeMap;
	inserted: InsertedPage[];
}

export interface PlacedStroke {
	page: string;
	stroke: InkStroke;
	/** Position in the page's z-order; appended when absent. */
	index?: number;
}

export interface RemovedStroke {
	page: string;
	index: number;
	stroke: InkStroke;
}

/** One undoable edit. Every tool expresses its result as a Change. */
export interface Change {
	addStrokes?: PlacedStroke[];
	removeStrokes?: RemovedStroke[];
	addPages?: InsertedPage[];
	removePages?: InsertedPage[];
}

export const FORMAT_ID = 'obsidian-pdf-ink';
/**
 * Newest format this version reads. v3 = brush nib, opacity, fountain contrast;
 * v4 = dashed and dotted lines; v5 = a fountain nib angle per point. Files are
 * written in the lowest version that holds them, so older plugin versions keep working; given a newer file they open it
 * read-only instead of losing those strokes' looks on save.
 */
export const FORMAT_VERSION = 5;
/** Fountain thick–thin when a stroke doesn't say (the look before contrast existed). */
export const DEFAULT_CONTRAST = 0.8;

/** Lowest format version that can hold this data. */
export function formatVersionFor(data: InkData): number {
	let version = 2;
	for (const list of data.strokes.values()) {
		for (const s of list) {
			if (s.nibs) return 5;
			if (s.dash) version = Math.max(version, 4);
			if (s.nib === 'brush' || s.opacity !== undefined || s.contrast !== undefined) version = Math.max(version, 3);
		}
	}
	return version;
}

export class IncompatibleInkVersionError extends Error {
	constructor(public readonly version: number) {
		super(`Ink file was written by a newer version of PDF Ink (format v${version}). Update the plugin.`);
		this.name = 'IncompatibleInkVersionError';
	}
}

const EMPTY: readonly InkStroke[] = Object.freeze([]);

export function newId(): string {
	return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
/** @deprecated use newId */
export const newStrokeId = newId;

export const round2 = (v: number) => Math.round(v * 100) / 100;

export const pdfPageKey = (index0: number) => String(index0 + 1);
export const insertedPageKey = (id: string) => `+${id}`;

export function isPdfPageKey(key: string): boolean {
	return /^[1-9]\d*$/.test(key);
}

/**
 * In-memory ink for one PDF. `revision` increases on every local edit, which is
 * how the store knows there is something to save.
 */
export class InkDocument {
	readonly strokes: StrokeMap = new Map();
	inserted: InsertedPage[] = [];
	revision = 0;

	strokesOn(page: string): readonly InkStroke[] {
		return this.strokes.get(page) ?? EMPTY;
	}

	has(id: string): boolean {
		for (const list of this.strokes.values()) if (list.some((s) => s.id === id)) return true;
		return false;
	}

	find(id: string): { page: string; index: number; stroke: InkStroke } | null {
		for (const [page, list] of this.strokes) {
			const index = list.findIndex((s) => s.id === id);
			if (index >= 0) return { page, index, stroke: list[index] };
		}
		return null;
	}

	add(page: string, stroke: InkStroke, index?: number): void {
		let list = this.strokes.get(page);
		if (!list) this.strokes.set(page, (list = []));
		if (index === undefined || index >= list.length) list.push(stroke);
		else list.splice(Math.max(0, index), 0, stroke);
		this.revision++;
	}

	/** Removes the given strokes; returns what was removed (for undo). */
	removeByIds(ids: ReadonlySet<string>): RemovedStroke[] {
		const removed: RemovedStroke[] = [];
		if (ids.size === 0) return removed;
		for (const [page, list] of this.strokes) {
			let hit = false;
			for (let i = 0; i < list.length; i++) {
				if (ids.has(list[i].id)) {
					removed.push({ page, index: i, stroke: list[i] });
					hit = true;
				}
			}
			if (hit) {
				const kept = list.filter((s) => !ids.has(s.id));
				if (kept.length) this.strokes.set(page, kept);
				else this.strokes.delete(page);
			}
		}
		if (removed.length) this.revision++;
		return removed;
	}

	/** Puts strokes back at (roughly) their original z-order position. */
	restore(items: readonly (RemovedStroke | PlacedStroke)[]): void {
		const sorted = [...items].sort((a, b) => (a.index ?? Infinity) - (b.index ?? Infinity));
		let changed = false;
		for (const r of sorted) {
			if (this.has(r.stroke.id)) continue;
			let list = this.strokes.get(r.page);
			if (!list) this.strokes.set(r.page, (list = []));
			list.splice(Math.min(r.index ?? list.length, list.length), 0, r.stroke);
			changed = true;
		}
		if (changed) this.revision++;
	}

	hasPage(id: string): boolean {
		return this.inserted.some((p) => p.id === id);
	}

	addPage(page: InsertedPage): boolean {
		if (this.hasPage(page.id)) return false;
		this.inserted = [...this.inserted, page];
		this.revision++;
		return true;
	}

	removePage(id: string): InsertedPage | null {
		const page = this.inserted.find((p) => p.id === id) ?? null;
		if (!page) return null;
		this.inserted = this.inserted.filter((p) => p.id !== id);
		this.revision++;
		return page;
	}

	/** Replaces all content (used when merging edits from disk). Does not bump revision. */
	replaceAll(data: InkData): void {
		this.strokes.clear();
		for (const [page, list] of data.strokes) if (list.length) this.strokes.set(page, [...list]);
		this.inserted = [...data.inserted];
	}

	data(): InkData {
		return { strokes: this.strokes, inserted: this.inserted };
	}

	ids(): SyncBase {
		return idsOf(this.data());
	}

	isEmpty(): boolean {
		if (this.inserted.length) return false;
		for (const list of this.strokes.values()) if (list.length) return false;
		return true;
	}
}

// ---------------------------------------------------------------------------
// Applying changes (undo/redo)
// ---------------------------------------------------------------------------

export interface ChangeEffect {
	/** Page keys whose ink must be redrawn. */
	pages: Set<string>;
	/** Pages were inserted or removed: the page list must be rebuilt. */
	layout: boolean;
}

/**
 * Applies a change. Returns the change as actually applied (with up-to-date
 * z-order indices for removed strokes) and what needs refreshing.
 */
export function applyChange(doc: InkDocument, change: Change): { applied: Change; effect: ChangeEffect } {
	const effect: ChangeEffect = { pages: new Set(), layout: false };
	for (const p of change.addPages ?? []) if (doc.addPage(p)) effect.layout = true;
	let removed: RemovedStroke[] = [];
	if (change.removeStrokes?.length) {
		removed = doc.removeByIds(new Set(change.removeStrokes.map((r) => r.stroke.id)));
		for (const r of removed) effect.pages.add(r.page);
	}
	if (change.addStrokes?.length) {
		doc.restore(change.addStrokes);
		for (const a of change.addStrokes) effect.pages.add(a.page);
	}
	for (const p of change.removePages ?? []) if (doc.removePage(p.id)) effect.layout = true;
	const applied: Change = { ...change };
	if (change.removeStrokes?.length) applied.removeStrokes = removed.length ? removed : change.removeStrokes;
	return { applied, effect };
}

export function invertChange(change: Change): Change {
	return {
		addPages: change.removePages,
		removeStrokes: change.addStrokes?.map((a) => ({ page: a.page, index: a.index ?? 0, stroke: a.stroke })),
		addStrokes: change.removeStrokes,
		removePages: change.addPages,
	};
}

export function isEmptyChange(c: Change): boolean {
	return !c.addStrokes?.length && !c.removeStrokes?.length && !c.addPages?.length && !c.removePages?.length;
}

// ---------------------------------------------------------------------------
// Merging edits from another device
// ---------------------------------------------------------------------------

export interface SyncBase {
	strokes: Set<string>;
	pages: Set<string>;
}

export function idsOf(data: InkData): SyncBase {
	const strokes = new Set<string>();
	for (const list of data.strokes.values()) for (const s of list) strokes.add(s.id);
	return { strokes, pages: new Set(data.inserted.map((p) => p.id)) };
}

/**
 * Three-way merge by id (strokes and inserted pages are immutable):
 *  - removed on one side (in base, missing on that side) → removed
 *  - added on either side (not in base)                   → kept
 */
export function mergeInk(base: SyncBase, local: InkData, remote: InkData): InkData {
	const localIds = idsOf(local);
	const strokes: StrokeMap = new Map();
	const present = new Set<string>();

	for (const [page, list] of remote.strokes) {
		const kept = list.filter((s) => !(base.strokes.has(s.id) && !localIds.strokes.has(s.id)));
		if (kept.length) strokes.set(page, kept);
		for (const s of kept) present.add(s.id);
	}
	for (const [page, list] of local.strokes) {
		for (const s of list) {
			if (base.strokes.has(s.id) || present.has(s.id)) continue;
			let out = strokes.get(page);
			if (!out) strokes.set(page, (out = []));
			out.push(s);
			present.add(s.id);
		}
	}

	const inserted = remote.inserted.filter((p) => !(base.pages.has(p.id) && !localIds.pages.has(p.id)));
	const have = new Set(inserted.map((p) => p.id));
	for (const p of local.inserted) if (!base.pages.has(p.id) && !have.has(p.id)) inserted.push(p);

	return { strokes, inserted };
}

// ---------------------------------------------------------------------------
// Serialization: plain JSON, one object per line so the file stays readable,
// diff-able and friendly to sync tools.
// ---------------------------------------------------------------------------

function canonicalStroke(s: InkStroke): InkStroke {
	const out: InkStroke = { id: s.id, tool: s.tool, color: s.color, width: s.width, t: s.t, pts: s.pts };
	if (s.shape) out.shape = s.shape;
	if (s.nib) out.nib = s.nib;
	if (typeof s.nibAngle === 'number') out.nibAngle = s.nibAngle;
	if (s.nibs) out.nibs = s.nibs;
	if (typeof s.contrast === 'number') out.contrast = s.contrast;
	if (typeof s.opacity === 'number') out.opacity = s.opacity;
	if (s.dash) out.dash = s.dash;
	if (s.tilt) out.tilt = s.tilt;
	return out;
}

function canonicalPage(p: InsertedPage): InsertedPage {
	return { id: p.id, after: p.after, pos: p.pos, template: p.template, w: p.w, h: p.h, t: p.t };
}

function comparePageKeys(a: string, b: string): number {
	const pa = isPdfPageKey(a);
	const pb = isPdfPageKey(b);
	if (pa && pb) return Number(a) - Number(b);
	if (pa !== pb) return pa ? -1 : 1;
	return a < b ? -1 : a > b ? 1 : 0;
}

export function serializeInk(data: InkData): string {
	const keys = [...data.strokes.keys()].filter((k) => (data.strokes.get(k)?.length ?? 0) > 0).sort(comparePageKeys);
	const inserted = [...data.inserted].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	let out = `{\n  "format": "${FORMAT_ID}",\n  "version": ${formatVersionFor(data)},\n  "inserted": [`;
	inserted.forEach((p, i) => {
		out += `${i ? ',' : ''}\n    ${JSON.stringify(canonicalPage(p))}`;
	});
	out += inserted.length ? '\n  ],\n  "pages": {' : '],\n  "pages": {';
	keys.forEach((k, i) => {
		out += `${i ? ',' : ''}\n    ${JSON.stringify(k)}: [`;
		data.strokes.get(k)!.forEach((s, j) => {
			out += `${j ? ',' : ''}\n      ${JSON.stringify(canonicalStroke(s))}`;
		});
		out += '\n    ]';
	});
	out += keys.length ? '\n  }\n}\n' : '}\n}\n';
	return out;
}

function isFiniteNumber(v: unknown): v is number {
	return typeof v === 'number' && Number.isFinite(v);
}

const SHAPES: ShapeKind[] = ['line', 'rect', 'ellipse', 'triangle', 'polygon'];

/** Parses a sidecar file (format v1 to v5). Throws on structurally invalid files. */
export function parseInk(text: string): InkData {
	const data = JSON.parse(text) as unknown;
	if (!data || typeof data !== 'object') throw new Error('Ink file is not a JSON object');
	const obj = data as Record<string, unknown>;
	if (obj.format !== FORMAT_ID) throw new Error('Not a PDF Ink file');
	const version = obj.version;
	if (!isFiniteNumber(version)) throw new Error('Ink file has no version');
	if (version > FORMAT_VERSION) throw new IncompatibleInkVersionError(version);
	const rawPages = obj.pages;
	if (!rawPages || typeof rawPages !== 'object') throw new Error('Ink file has no pages');

	const strokes: StrokeMap = new Map();
	for (const [key, value] of Object.entries(rawPages as Record<string, unknown>)) {
		if (!(isPdfPageKey(key) || /^\+[\w-]+$/.test(key)) || !Array.isArray(value)) continue;
		const list: InkStroke[] = [];
		for (const raw of value) {
			const s = raw as Partial<InkStroke>;
			if (!s || typeof s.id !== 'string' || !Array.isArray(s.pts) || s.pts.length < 3) continue;
			if (!s.pts.every(isFiniteNumber)) continue;
			const stroke: InkStroke = {
				id: s.id,
				tool: s.tool === 'highlighter' || s.tool === 'pencil' ? s.tool : 'pen',
				color: typeof s.color === 'string' ? s.color : '#000000',
				width: isFiniteNumber(s.width) && s.width > 0 ? s.width : 1.5,
				t: isFiniteNumber(s.t) ? s.t : 0,
				pts: s.pts.length % 3 === 0 ? s.pts : s.pts.slice(0, s.pts.length - (s.pts.length % 3)),
			};
			if (s.shape && SHAPES.includes(s.shape)) stroke.shape = s.shape;
			if (s.nib === 'fountain' || s.nib === 'brush') stroke.nib = s.nib;
			if (isFiniteNumber(s.nibAngle)) stroke.nibAngle = s.nibAngle;
			if (stroke.nib === 'fountain' && Array.isArray(s.nibs) && s.nibs.length === stroke.pts.length / 3 && s.nibs.every(isFiniteNumber)) stroke.nibs = s.nibs;
			if (isFiniteNumber(s.contrast)) stroke.contrast = Math.min(1, Math.max(0, s.contrast));
			if (isFiniteNumber(s.opacity) && s.opacity < 1) stroke.opacity = Math.max(0.05, s.opacity);
			if (s.dash === 'dash' || s.dash === 'dot') stroke.dash = s.dash;
			if (Array.isArray(s.tilt) && s.tilt.length === stroke.pts.length / 3 && s.tilt.every(isFiniteNumber)) stroke.tilt = s.tilt;
			list.push(stroke);
		}
		if (list.length) strokes.set(key, list);
	}

	const inserted: InsertedPage[] = [];
	if (Array.isArray(obj.inserted)) {
		for (const raw of obj.inserted) {
			const p = raw as Partial<InsertedPage>;
			if (!p || typeof p.id !== 'string' || !/^[\w-]+$/.test(p.id)) continue;
			inserted.push({
				id: p.id,
				after: typeof p.after === 'string' && (p.after === '0' || isPdfPageKey(p.after)) ? p.after : '0',
				pos: isFiniteNumber(p.pos) ? p.pos : 0,
				template: PAGE_TEMPLATES.includes(p.template as PageTemplate) ? (p.template as PageTemplate) : 'blank',
				w: isFiniteNumber(p.w) && p.w > 0 ? p.w : 595,
				h: isFiniteNumber(p.h) && p.h > 0 ? p.h : 842,
				t: isFiniteNumber(p.t) ? p.t : 0,
			});
		}
	}
	return { strokes, inserted };
}

/** Sidecar path for a PDF: "Folder/Lecture.pdf" → "Folder/Lecture.pdf.ink.json". */
export function inkPathFor(pdfPath: string): string {
	return `${pdfPath}.ink.json`;
}
