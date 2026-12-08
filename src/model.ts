/**
 * Ink data model + the on-disk sidecar format.
 *
 * Coordinates are stored in PDF page space at scale 1 (1 unit = 1 PDF point),
 * origin at the page's top-left corner, y pointing down — i.e. exactly the
 * space of `page.getViewport({ scale: 1 })` in pdf.js. That keeps strokes
 * independent of zoom level, screen size and device.
 */

export type InkTool = 'pen' | 'highlighter';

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
}

/** Strokes per page; key = 0-based page index. */
export type InkPages = Map<number, InkStroke[]>;

export interface RemovedStroke {
	page: number;
	index: number;
	stroke: InkStroke;
}

export const FORMAT_ID = 'obsidian-pdf-ink';
export const FORMAT_VERSION = 1;

export class IncompatibleInkVersionError extends Error {
	constructor(public readonly version: number) {
		super(`Ink file was written by a newer version of PDF Ink (format v${version}).`);
		this.name = 'IncompatibleInkVersionError';
	}
}

const EMPTY: readonly InkStroke[] = Object.freeze([]);

export function newStrokeId(): string {
	return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * In-memory ink for one PDF. `revision` increases on every local edit, which is
 * how the store knows there is something to save.
 */
export class InkDocument {
	readonly pages: InkPages = new Map();
	revision = 0;

	strokes(page: number): readonly InkStroke[] {
		return this.pages.get(page) ?? EMPTY;
	}

	has(id: string): boolean {
		for (const strokes of this.pages.values()) {
			if (strokes.some((s) => s.id === id)) return true;
		}
		return false;
	}

	add(page: number, stroke: InkStroke, index?: number): void {
		let list = this.pages.get(page);
		if (!list) this.pages.set(page, (list = []));
		if (index === undefined || index >= list.length) list.push(stroke);
		else list.splice(Math.max(0, index), 0, stroke);
		this.revision++;
	}

	/** Removes the given strokes; returns what was removed (for undo). */
	removeByIds(ids: ReadonlySet<string>): RemovedStroke[] {
		const removed: RemovedStroke[] = [];
		if (ids.size === 0) return removed;
		for (const [page, list] of this.pages) {
			for (let i = 0; i < list.length; i++) {
				if (ids.has(list[i].id)) removed.push({ page, index: i, stroke: list[i] });
			}
			if (removed.some((r) => r.page === page)) {
				const kept = list.filter((s) => !ids.has(s.id));
				if (kept.length) this.pages.set(page, kept);
				else this.pages.delete(page);
			}
		}
		if (removed.length) this.revision++;
		return removed;
	}

	/** Puts removed strokes back at (roughly) their original z-order position. */
	restore(removed: readonly RemovedStroke[]): void {
		const sorted = [...removed].sort((a, b) => a.page - b.page || a.index - b.index);
		let changed = false;
		for (const r of sorted) {
			if (this.has(r.stroke.id)) continue;
			let list = this.pages.get(r.page);
			if (!list) this.pages.set(r.page, (list = []));
			list.splice(Math.min(r.index, list.length), 0, r.stroke);
			changed = true;
		}
		if (changed) this.revision++;
	}

	/** Replaces all content (used when merging edits from disk). Does not bump revision. */
	replaceAll(pages: InkPages): void {
		this.pages.clear();
		for (const [page, list] of pages) if (list.length) this.pages.set(page, [...list]);
	}

	allIds(): Set<string> {
		return idsOf(this.pages);
	}

	isEmpty(): boolean {
		for (const list of this.pages.values()) if (list.length) return false;
		return true;
	}
}

export function idsOf(pages: InkPages): Set<string> {
	const ids = new Set<string>();
	for (const list of pages.values()) for (const s of list) ids.add(s.id);
	return ids;
}

/**
 * Three-way merge of stroke sets.
 *  - `baseIds`: ids present the last time we synced with disk
 *  - `local`:   what this device has now
 *  - `remote`:  what is on disk now (possibly changed by another device)
 *
 * Strokes are immutable, so a stroke is either present or not:
 *  - removed locally  (in base, not in local)  → removed from the result
 *  - removed remotely (in base, not in remote) → stays removed
 *  - added locally    (not in base, in local)  → appended
 *  - added remotely   (in remote)              → kept
 */
export function mergeInk(baseIds: ReadonlySet<string>, local: InkPages, remote: InkPages): InkPages {
	const localIds = idsOf(local);
	const result: InkPages = new Map();
	const present = new Set<string>();

	for (const [page, list] of remote) {
		const kept = list.filter((s) => !(baseIds.has(s.id) && !localIds.has(s.id)));
		if (kept.length) result.set(page, kept);
		for (const s of kept) present.add(s.id);
	}
	for (const [page, list] of local) {
		for (const s of list) {
			if (baseIds.has(s.id) || present.has(s.id)) continue;
			let out = result.get(page);
			if (!out) result.set(page, (out = []));
			out.push(s);
			present.add(s.id);
		}
	}
	return result;
}

// ---------------------------------------------------------------------------
// Serialization: plain JSON, one stroke per line so the file stays readable,
// diff-able and friendly to sync tools.
// ---------------------------------------------------------------------------

function canonicalStroke(s: InkStroke): InkStroke {
	return { id: s.id, tool: s.tool, color: s.color, width: s.width, t: s.t, pts: s.pts };
}

export function serializeInk(pages: InkPages): string {
	const keys = [...pages.keys()].filter((k) => (pages.get(k)?.length ?? 0) > 0).sort((a, b) => a - b);
	let out = `{\n  "format": "${FORMAT_ID}",\n  "version": ${FORMAT_VERSION},\n  "pages": {`;
	keys.forEach((k, i) => {
		out += `${i ? ',' : ''}\n    "${k + 1}": [`;
		pages.get(k)!.forEach((s, j) => {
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

/** Parses a sidecar file. Throws on structurally invalid files. */
export function parseInk(text: string): InkPages {
	const data = JSON.parse(text) as unknown;
	if (!data || typeof data !== 'object') throw new Error('Ink file is not a JSON object');
	const obj = data as Record<string, unknown>;
	if (obj.format !== FORMAT_ID) throw new Error('Not a PDF Ink file');
	const version = obj.version;
	if (!isFiniteNumber(version)) throw new Error('Ink file has no version');
	if (version > FORMAT_VERSION) throw new IncompatibleInkVersionError(version);
	const rawPages = obj.pages;
	if (!rawPages || typeof rawPages !== 'object') throw new Error('Ink file has no pages');

	const pages: InkPages = new Map();
	for (const [key, value] of Object.entries(rawPages as Record<string, unknown>)) {
		const pageNo = Number(key);
		if (!Number.isInteger(pageNo) || pageNo < 1 || !Array.isArray(value)) continue;
		const list: InkStroke[] = [];
		for (const raw of value) {
			const s = raw as Partial<InkStroke>;
			if (!s || typeof s.id !== 'string' || !Array.isArray(s.pts) || s.pts.length < 3) continue;
			if (!s.pts.every(isFiniteNumber)) continue;
			list.push({
				id: s.id,
				tool: s.tool === 'highlighter' ? 'highlighter' : 'pen',
				color: typeof s.color === 'string' ? s.color : '#000000',
				width: isFiniteNumber(s.width) && s.width > 0 ? s.width : 1.5,
				t: isFiniteNumber(s.t) ? s.t : 0,
				pts: s.pts.length % 3 === 0 ? s.pts : s.pts.slice(0, s.pts.length - (s.pts.length % 3)),
			});
		}
		if (list.length) pages.set(pageNo - 1, list);
	}
	return pages;
}

/** Sidecar path for a PDF: "Folder/Lecture.pdf" → "Folder/Lecture.pdf.ink.json". */
export function inkPathFor(pdfPath: string): string {
	return `${pdfPath}.ink.json`;
}
