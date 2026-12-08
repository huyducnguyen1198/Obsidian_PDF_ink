import { describe, expect, it } from 'vitest';
import { eraserHitsStroke, segmentSegmentDistance } from '../src/geometry';
import { History } from '../src/history';
import {
	IncompatibleInkVersionError,
	InkDocument,
	InkPages,
	InkStroke,
	inkPathFor,
	mergeInk,
	parseInk,
	serializeInk,
} from '../src/model';
import { InkStore, TextStorage } from '../src/store';

let n = 0;
function stroke(id?: string, pts: number[] = [0, 0, 0.5, 10, 0, 0.5]): InkStroke {
	return { id: id ?? `s${++n}`, tool: 'pen', color: '#000000', width: 2, t: 1, pts };
}

function pagesOf(entries: [number, InkStroke[]][]): InkPages {
	return new Map(entries);
}

const ids = (pages: InkPages) => [...pages.entries()].map(([p, l]) => `${p}:${l.map((s) => s.id).join(',')}`);

class MemoryStorage implements TextStorage {
	files = new Map<string, string>();
	writes = 0;
	async read(path: string) {
		return this.files.get(path) ?? null;
	}
	async write(path: string, text: string) {
		this.writes++;
		this.files.set(path, text);
	}
}

describe('serialization', () => {
	it('round-trips and is one stroke per line', () => {
		const pages = pagesOf([
			[0, [stroke('a'), { ...stroke('b'), tool: 'highlighter', color: '#ffe66d', width: 13 }]],
			[4, [stroke('c')]],
		]);
		const text = serializeInk(pages);
		expect(text).toContain('"format": "obsidian-pdf-ink"');
		expect(text).toContain('"1": [');
		expect(text).toContain('"5": [');
		expect(text.split('\n').filter((l) => l.includes('"id"'))).toHaveLength(3);
		const back = parseInk(text);
		expect(ids(back)).toEqual(['0:a,b', '4:c']);
		expect(back.get(0)![1].tool).toBe('highlighter');
		expect(serializeInk(back)).toBe(text); // canonical
	});

	it('serializes an empty document', () => {
		const text = serializeInk(new Map());
		expect(parseInk(text).size).toBe(0);
	});

	it('rejects files from a newer format version', () => {
		const text = JSON.stringify({ format: 'obsidian-pdf-ink', version: 99, pages: {} });
		expect(() => parseInk(text)).toThrow(IncompatibleInkVersionError);
	});

	it('rejects non-ink JSON', () => {
		expect(() => parseInk('{"hello": 1}')).toThrow();
		expect(() => parseInk('not json')).toThrow();
	});

	it('skips broken strokes but keeps good ones', () => {
		const text = JSON.stringify({
			format: 'obsidian-pdf-ink',
			version: 1,
			pages: { '1': [{ id: 'ok', pts: [1, 2, 0.5] }, { id: 'bad', pts: ['x'] }, null], x: [] },
		});
		expect(ids(parseInk(text))).toEqual(['0:ok']);
	});

	it('names the sidecar after the PDF', () => {
		expect(inkPathFor('Folder/Lecture 1.pdf')).toBe('Folder/Lecture 1.pdf.ink.json');
	});
});

describe('mergeInk', () => {
	const a = stroke('a');
	const b = stroke('b');
	const c = stroke('c');
	const d = stroke('d');

	it('keeps strokes added on both sides', () => {
		const base = new Set(['a']);
		const local = pagesOf([[0, [a, c]]]);
		const remote = pagesOf([[0, [a, b]]]);
		expect(ids(mergeInk(base, local, remote))).toEqual(['0:a,b,c']);
	});

	it('applies deletions from both sides', () => {
		const base = new Set(['a', 'b', 'c']);
		const local = pagesOf([[0, [a, c]]]); // deleted b
		const remote = pagesOf([[0, [a, b]]]); // deleted c
		expect(ids(mergeInk(base, local, remote))).toEqual(['0:a']);
	});

	it('handles strokes on different pages', () => {
		const base = new Set<string>();
		const local = pagesOf([[2, [c]]]);
		const remote = pagesOf([[0, [a]], [1, [b]]]);
		expect(ids(mergeInk(base, local, remote))).toEqual(['0:a', '1:b', '2:c']);
	});

	it('does not duplicate a stroke present on both sides', () => {
		const base = new Set<string>();
		expect(ids(mergeInk(base, pagesOf([[0, [d]]]), pagesOf([[0, [d]]])))).toEqual(['0:d']);
	});
});

describe('InkDocument + History', () => {
	it('undoes and redoes adds and erases', () => {
		const doc = new InkDocument();
		const h = new History();
		const s1 = stroke('1');
		const s2 = stroke('2');
		doc.add(0, s1);
		h.push({ kind: 'add', page: 0, stroke: s1 });
		doc.add(0, s2);
		h.push({ kind: 'add', page: 0, stroke: s2 });

		const removed = doc.removeByIds(new Set(['1']));
		h.push({ kind: 'erase', removed });
		expect(doc.strokes(0).map((s) => s.id)).toEqual(['2']);

		h.undo(doc); // un-erase: back in its original position
		expect(doc.strokes(0).map((s) => s.id)).toEqual(['1', '2']);
		h.undo(doc); // remove s2
		expect(doc.strokes(0).map((s) => s.id)).toEqual(['1']);
		h.redo(doc);
		h.redo(doc);
		expect(doc.strokes(0).map((s) => s.id)).toEqual(['2']);
		expect(h.canRedo).toBe(false);
	});

	it('bumps revision only on real changes', () => {
		const doc = new InkDocument();
		doc.add(0, stroke('x'));
		const r = doc.revision;
		doc.removeByIds(new Set(['nope']));
		expect(doc.revision).toBe(r);
		doc.replaceAll(new Map());
		expect(doc.revision).toBe(r);
	});
});

describe('InkStore', () => {
	const PATH = 'a.pdf.ink.json';
	const noop = { onRemoteChange() {}, onError(e: unknown) { throw e; } };

	it('does not create a file when nothing was drawn', async () => {
		const storage = new MemoryStorage();
		const store = new InkStore(storage, () => PATH, new InkDocument(), noop);
		await store.load();
		await store.sync();
		expect(storage.files.has(PATH)).toBe(false);
		expect(storage.writes).toBe(0);
	});

	it('saves, then only writes again when something changed', async () => {
		const storage = new MemoryStorage();
		const doc = new InkDocument();
		const store = new InkStore(storage, () => PATH, doc, noop);
		await store.load();
		doc.add(0, stroke('k'));
		expect(store.dirty).toBe(true);
		await store.sync();
		expect(store.dirty).toBe(false);
		expect(ids(parseInk(storage.files.get(PATH)!))).toEqual(['0:k']);
		await store.sync();
		expect(storage.writes).toBe(1);
	});

	it('merges a change made on another device before writing', async () => {
		const storage = new MemoryStorage();
		storage.files.set(PATH, serializeInk(pagesOf([[0, [stroke('base')]]])));
		const doc = new InkDocument();
		let remoteChanges = 0;
		const store = new InkStore(storage, () => PATH, doc, { ...noop, onRemoteChange: () => remoteChanges++ });
		await store.load();
		expect(ids(doc.pages)).toEqual(['0:base']);

		// Other device adds "ipad"; this device adds "mac" and erases "base".
		storage.files.set(PATH, serializeInk(pagesOf([[0, [stroke('base'), stroke('ipad')]]])));
		doc.add(1, stroke('mac'));
		doc.removeByIds(new Set(['base']));
		await store.sync();

		expect(ids(parseInk(storage.files.get(PATH)!))).toEqual(['0:ipad', '1:mac']);
		expect(ids(doc.pages)).toEqual(['0:ipad', '1:mac']);
		expect(remoteChanges).toBeGreaterThan(0);
	});

	it('picks up remote changes without writing when there are no local edits', async () => {
		const storage = new MemoryStorage();
		const doc = new InkDocument();
		const store = new InkStore(storage, () => PATH, doc, noop);
		await store.load();
		storage.files.set(PATH, serializeInk(pagesOf([[0, [stroke('remote')]]])));
		await store.sync();
		expect(ids(doc.pages)).toEqual(['0:remote']);
		expect(storage.writes).toBe(0);
	});

	it('keeps an unreadable file as a backup instead of overwriting it', async () => {
		const storage = new MemoryStorage();
		storage.files.set(PATH, '{ broken');
		const doc = new InkDocument();
		const store = new InkStore(storage, () => PATH, doc, noop);
		await store.load();
		expect(storage.writes).toBe(0); // opening alone never touches it
		doc.add(0, stroke('new'));
		await store.sync();
		const backups = [...storage.files.keys()].filter((k) => k.includes('.corrupt-'));
		expect(backups).toHaveLength(1);
		expect(storage.files.get(backups[0])).toBe('{ broken');
		expect(ids(parseInk(storage.files.get(PATH)!))).toEqual(['0:new']);
	});

	it('never writes over a file from a newer version', async () => {
		const storage = new MemoryStorage();
		const newer = JSON.stringify({ format: 'obsidian-pdf-ink', version: 2, pages: {} });
		storage.files.set(PATH, newer);
		const doc = new InkDocument();
		const errors: unknown[] = [];
		const store = new InkStore(storage, () => PATH, doc, { onRemoteChange() {}, onError: (e) => errors.push(e) });
		await store.load();
		doc.add(0, stroke('x'));
		await store.sync();
		expect(store.isReadOnly).toBe(true);
		expect(storage.files.get(PATH)).toBe(newer);
		expect(errors[0]).toBeInstanceOf(IncompatibleInkVersionError);
	});

	it('re-creates the file if it disappears while there are unsaved strokes', async () => {
		const storage = new MemoryStorage();
		const doc = new InkDocument();
		const store = new InkStore(storage, () => PATH, doc, noop);
		await store.load();
		doc.add(0, stroke('one'));
		await store.sync();
		storage.files.delete(PATH);
		doc.add(0, stroke('two'));
		await store.sync();
		expect(ids(parseInk(storage.files.get(PATH)!))).toEqual(['0:one,two']);
	});

	it('serializes overlapping sync calls', async () => {
		const storage = new MemoryStorage();
		const doc = new InkDocument();
		const store = new InkStore(storage, () => PATH, doc, noop);
		await store.load();
		doc.add(0, stroke('p'));
		await Promise.all([store.sync(), store.sync(), store.sync()]);
		expect(storage.writes).toBe(1);
	});
});

describe('eraser geometry', () => {
	it('measures segment distances', () => {
		expect(segmentSegmentDistance(0, 0, 10, 0, 5, -5, 5, 5)).toBe(0); // crossing
		expect(segmentSegmentDistance(0, 0, 10, 0, 0, 3, 10, 3)).toBeCloseTo(3);
	});

	it('hits a stroke the eraser passes over, misses one far away', () => {
		const s = stroke('h', [0, 0, 0.5, 100, 0, 0.5]);
		expect(eraserHitsStroke(s, 50, -20, 50, 20, 2)).toBe(true); // swipe across
		expect(eraserHitsStroke(s, 50, 3.5, 50, 3.5, 3)).toBe(true); // within radius (3) + half width (1)
		expect(eraserHitsStroke(s, 50, 10, 50, 10, 3)).toBe(false);
		expect(eraserHitsStroke(s, 300, 300, 310, 310, 5)).toBe(false);
	});

	it('hits a single-point dot', () => {
		const dot = stroke('dot', [20, 20, 0.5]);
		expect(eraserHitsStroke(dot, 21, 21, 21, 21, 2)).toBe(true);
	});
});
