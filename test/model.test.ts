import { describe, expect, it } from 'vitest';
import { eraserHitsStroke, pointInPolygon, segmentSegmentDistance, splitStroke, strokeInLasso, transformStroke } from '../src/geometry';
import { History } from '../src/history';
import {
	applyChange,
	IncompatibleInkVersionError,
	InkData,
	InkDocument,
	InkStroke,
	InsertedPage,
	inkPathFor,
	mergeInk,
	parseInk,
	serializeInk,
	SyncBase,
} from '../src/model';
import { insertionPoint, pageOrder } from '../src/pages';
import { analyzeScribble, isScribble, recognizeShape } from '../src/shapes';
import { InkStore, TextStorage } from '../src/store';

let n = 0;
function stroke(id?: string, pts: number[] = [0, 0, 0.5, 10, 0, 0.5]): InkStroke {
	return { id: id ?? `s${++n}`, tool: 'pen', color: '#000000', width: 2, t: 1, pts };
}
function page(id: string, after: string, pos: number): InsertedPage {
	return { id, after, pos, template: 'lined', w: 595, h: 842, t: 1 };
}
function data(entries: [string, InkStroke[]][], inserted: InsertedPage[] = []): InkData {
	return { strokes: new Map(entries), inserted };
}
const base = (strokes: string[] = [], pages: string[] = []): SyncBase => ({ strokes: new Set(strokes), pages: new Set(pages) });
const ids = (d: InkData) => [...d.strokes.entries()].map(([p, l]) => `${p}:${l.map((s) => s.id).join(',')}`);
const pageIds = (d: InkData) => d.inserted.map((p) => p.id).sort();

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

// Turns [x, y] pairs into flat [x, y, p] points.
const pts = (xy: number[][]) => xy.flatMap(([x, y]) => [x, y, 0.5]);

describe('serialization', () => {
	it('round-trips strokes, shapes and inserted pages, one object per line', () => {
		const d = data(
			[
				['1', [stroke('a'), { ...stroke('b'), tool: 'highlighter', color: '#ffe66d', width: 13 }]],
				['5', [{ ...stroke('c'), shape: 'rect' }]],
				['+p1', [stroke('d')]],
			],
			[page('p1', '2', 0)],
		);
		const text = serializeInk(d);
		expect(text).toContain('"format": "obsidian-pdf-ink"');
		expect(text).toContain('"version": 2');
		expect(text.split('\n').filter((l) => l.includes('"id"'))).toHaveLength(5);
		const back = parseInk(text);
		expect(ids(back)).toEqual(['1:a,b', '5:c', '+p1:d']);
		expect(back.strokes.get('5')![0].shape).toBe('rect');
		expect(back.inserted).toEqual([page('p1', '2', 0)]);
		expect(serializeInk(back)).toBe(text); // canonical
	});

	it('still reads version 1 files', () => {
		const v1 = `{"format":"obsidian-pdf-ink","version":1,"pages":{"1":[{"id":"x","tool":"pen","color":"#000","width":2,"t":1,"pts":[1,2,0.5]}]}}`;
		const back = parseInk(v1);
		expect(ids(back)).toEqual(['1:x']);
		expect(back.inserted).toEqual([]);
	});

	it('serializes an empty document', () => {
		const text = serializeInk(data([]));
		expect(parseInk(text).strokes.size).toBe(0);
	});

	it('rejects files from a newer format version', () => {
		const text = JSON.stringify({ format: 'obsidian-pdf-ink', version: 99, pages: {} });
		expect(() => parseInk(text)).toThrow(IncompatibleInkVersionError);
	});

	it('rejects non-ink JSON', () => {
		expect(() => parseInk('{"hello": 1}')).toThrow();
		expect(() => parseInk('not json')).toThrow();
	});

	it('skips broken strokes and pages but keeps good ones', () => {
		const text = JSON.stringify({
			format: 'obsidian-pdf-ink',
			version: 2,
			inserted: [{ id: 'ok', after: '1', pos: 0 }, { id: 'bad id!' }, null],
			pages: { '1': [{ id: 'ok', pts: [1, 2, 0.5] }, { id: 'bad', pts: ['x'] }, null], x: [] },
		});
		const back = parseInk(text);
		expect(ids(back)).toEqual(['1:ok']);
		expect(pageIds(back)).toEqual(['ok']);
	});

	it('names the sidecar after the PDF', () => {
		expect(inkPathFor('Folder/Lecture 1.pdf')).toBe('Folder/Lecture 1.pdf.ink.json');
	});
});

describe('mergeInk', () => {
	const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => stroke(id));

	it('keeps strokes added on both sides', () => {
		expect(ids(mergeInk(base(['a']), data([['1', [a, c]]]), data([['1', [a, b]]])))).toEqual(['1:a,b,c']);
	});

	it('applies deletions from both sides', () => {
		expect(ids(mergeInk(base(['a', 'b', 'c']), data([['1', [a, c]]]), data([['1', [a, b]]])))).toEqual(['1:a']);
	});

	it('handles strokes on different pages', () => {
		expect(ids(mergeInk(base(), data([['3', [c]]]), data([['1', [a]], ['2', [b]]])))).toEqual(['1:a', '2:b', '3:c']);
	});

	it('does not duplicate a stroke present on both sides', () => {
		expect(ids(mergeInk(base(), data([['1', [d]]]), data([['1', [d]]])))).toEqual(['1:d']);
	});

	it('merges inserted pages the same way', () => {
		const local = data([], [page('keep', '1', 0), page('mine', '1', 1)]);
		const remote = data([], [page('keep', '1', 0), page('theirs', '2', 0)]);
		expect(pageIds(mergeInk(base([], ['keep', 'gone']), local, remote))).toEqual(['keep', 'mine', 'theirs']);
		// deleted locally
		expect(pageIds(mergeInk(base([], ['keep']), data([]), data([], [page('keep', '1', 0)])))).toEqual([]);
	});
});

describe('page order', () => {
	const keys = (pdf: number, inserted: InsertedPage[]) => pageOrder(pdf, inserted).map((e) => e.key);

	it('places inserted pages after their anchor, by position', () => {
		const inserted = [page('b', '1', 2), page('a', '1', 1), page('z', '0', 0), page('end', '9', 0)];
		expect(keys(3, inserted)).toEqual(['+z', '1', '+a', '+b', '2', '3', '+end']);
	});

	it('finds insertion points that land right after / before a page', () => {
		let inserted: InsertedPage[] = [];
		const insert = (id: string, target: string, where: 'after' | 'before') => {
			const at = insertionPoint(pageOrder(3, inserted), target, where);
			inserted = [...inserted, page(id, at.after, at.pos)];
		};
		insert('x', '1', 'after'); // 1 x 2 3
		insert('y', '1', 'after'); // 1 y x 2 3
		insert('z', '+y', 'after'); // 1 y z x 2 3
		insert('w', '2', 'before'); // 1 y z x w 2 3
		insert('v', '1', 'before'); // v 1 …
		insert('u', '+v', 'before'); // u v 1 …
		insert('t', '3', 'after'); // … 3 t
		expect(keys(3, inserted)).toEqual(['+u', '+v', '1', '+y', '+z', '+x', '+w', '2', '3', '+t']);
	});
});

describe('history (Change-based)', () => {
	it('undoes and redoes adds, erases and page changes', () => {
		const doc = new InkDocument();
		const h = new History();
		h.commit(doc, { addStrokes: [{ page: '1', stroke: stroke('1') }] });
		h.commit(doc, { addStrokes: [{ page: '1', stroke: stroke('2') }] });
		h.commit(doc, { removeStrokes: [{ page: '1', index: 0, stroke: doc.strokesOn('1')[0] }] });
		expect(doc.strokesOn('1').map((s) => s.id)).toEqual(['2']);

		h.undo(doc); // un-erase: back in its original position
		expect(doc.strokesOn('1').map((s) => s.id)).toEqual(['1', '2']);
		h.undo(doc);
		expect(doc.strokesOn('1').map((s) => s.id)).toEqual(['1']);
		h.redo(doc);
		h.redo(doc);
		expect(doc.strokesOn('1').map((s) => s.id)).toEqual(['2']);
		expect(h.canRedo).toBe(false);

		// Delete an inserted page together with its ink, then undo.
		h.commit(doc, { addPages: [page('p', '1', 0)] });
		h.commit(doc, { addStrokes: [{ page: '+p', stroke: stroke('on-p') }] });
		const effect = h.commit(doc, {
			removePages: [page('p', '1', 0)],
			removeStrokes: doc.strokesOn('+p').map((s, index) => ({ page: '+p', index, stroke: s })),
		});
		expect(effect.layout).toBe(true);
		expect(doc.inserted).toEqual([]);
		expect(doc.strokesOn('+p')).toHaveLength(0);
		const back = h.undo(doc)!;
		expect(back.layout).toBe(true);
		expect(doc.inserted.map((p) => p.id)).toEqual(['p']);
		expect(doc.strokesOn('+p').map((s) => s.id)).toEqual(['on-p']);
	});

	it('replaces strokes (move/recolour) in place and back', () => {
		const doc = new InkDocument();
		const h = new History();
		h.commit(doc, { addStrokes: [{ page: '1', stroke: stroke('a') }, { page: '1', stroke: stroke('b') }, { page: '1', stroke: stroke('c') }] });
		const old = doc.find('b')!;
		h.commit(doc, { removeStrokes: [old], addStrokes: [{ page: '1', stroke: stroke('b2'), index: old.index }] });
		expect(doc.strokesOn('1').map((s) => s.id)).toEqual(['a', 'b2', 'c']);
		h.undo(doc);
		expect(doc.strokesOn('1').map((s) => s.id)).toEqual(['a', 'b', 'c']);
		h.redo(doc);
		expect(doc.strokesOn('1').map((s) => s.id)).toEqual(['a', 'b2', 'c']);
	});

	it('bumps revision only on real changes', () => {
		const doc = new InkDocument();
		applyChange(doc, { addStrokes: [{ page: '1', stroke: stroke('x') }] });
		const r = doc.revision;
		doc.removeByIds(new Set(['nope']));
		doc.replaceAll(data([]));
		expect(doc.revision).toBe(r);
	});
});

describe('InkStore', () => {
	const PATH = 'a.pdf.ink.json';
	const noop = { onRemoteChange() {}, onError(e: unknown) { throw e; } };
	const add = (doc: InkDocument, id: string, page = '1') => doc.add(page, stroke(id));

	it('does not create a file when nothing was drawn', async () => {
		const storage = new MemoryStorage();
		const store = new InkStore(storage, () => PATH, new InkDocument(), noop);
		await store.load();
		await store.sync();
		expect(storage.writes).toBe(0);
	});

	it('saves, then only writes again when something changed', async () => {
		const storage = new MemoryStorage();
		const doc = new InkDocument();
		const store = new InkStore(storage, () => PATH, doc, noop);
		await store.load();
		add(doc, 'k');
		expect(store.dirty).toBe(true);
		await store.sync();
		expect(store.dirty).toBe(false);
		expect(ids(parseInk(storage.files.get(PATH)!))).toEqual(['1:k']);
		await store.sync();
		expect(storage.writes).toBe(1);
	});

	it('merges a change made on another device before writing', async () => {
		const storage = new MemoryStorage();
		storage.files.set(PATH, serializeInk(data([['1', [stroke('base')]]])));
		const doc = new InkDocument();
		let remoteChanges = 0;
		const store = new InkStore(storage, () => PATH, doc, { ...noop, onRemoteChange: () => remoteChanges++ });
		await store.load();
		expect(ids(doc.data())).toEqual(['1:base']);

		storage.files.set(PATH, serializeInk(data([['1', [stroke('base'), stroke('ipad')]]], [page('ipad-page', '1', 0)])));
		add(doc, 'mac', '2');
		doc.removeByIds(new Set(['base']));
		await store.sync();

		const saved = parseInk(storage.files.get(PATH)!);
		expect(ids(saved)).toEqual(['1:ipad', '2:mac']);
		expect(pageIds(saved)).toEqual(['ipad-page']);
		expect(ids(doc.data())).toEqual(['1:ipad', '2:mac']);
		expect(remoteChanges).toBeGreaterThan(0);
	});

	it('upgrades a v1 file to v2 only when there is something new to save', async () => {
		const storage = new MemoryStorage();
		const v1 = `{"format":"obsidian-pdf-ink","version":1,"pages":{"1":[{"id":"x","tool":"pen","color":"#000","width":2,"t":1,"pts":[1,2,0.5]}]}}`;
		storage.files.set(PATH, v1);
		const doc = new InkDocument();
		const store = new InkStore(storage, () => PATH, doc, noop);
		await store.load();
		await store.sync();
		expect(storage.files.get(PATH)).toBe(v1);
		add(doc, 'y');
		await store.sync();
		expect(ids(parseInk(storage.files.get(PATH)!))).toEqual(['1:x,y']);
	});

	it('keeps an unreadable file as a backup instead of overwriting it', async () => {
		const storage = new MemoryStorage();
		storage.files.set(PATH, '{ broken');
		const doc = new InkDocument();
		const store = new InkStore(storage, () => PATH, doc, noop);
		await store.load();
		expect(storage.writes).toBe(0);
		add(doc, 'new');
		await store.sync();
		const backups = [...storage.files.keys()].filter((k) => k.includes('.corrupt-'));
		expect(backups).toHaveLength(1);
		expect(storage.files.get(backups[0])).toBe('{ broken');
		expect(ids(parseInk(storage.files.get(PATH)!))).toEqual(['1:new']);
	});

	it('never writes over a file from a newer version', async () => {
		const storage = new MemoryStorage();
		const newer = JSON.stringify({ format: 'obsidian-pdf-ink', version: 99, pages: {} });
		storage.files.set(PATH, newer);
		const doc = new InkDocument();
		const errors: unknown[] = [];
		const store = new InkStore(storage, () => PATH, doc, { onRemoteChange() {}, onError: (e) => errors.push(e) });
		await store.load();
		add(doc, 'x');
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
		add(doc, 'one');
		await store.sync();
		storage.files.delete(PATH);
		add(doc, 'two');
		await store.sync();
		expect(ids(parseInk(storage.files.get(PATH)!))).toEqual(['1:one,two']);
	});

	it('serializes overlapping sync calls', async () => {
		const storage = new MemoryStorage();
		const doc = new InkDocument();
		const store = new InkStore(storage, () => PATH, doc, noop);
		await store.load();
		add(doc, 'p');
		await Promise.all([store.sync(), store.sync(), store.sync()]);
		expect(storage.writes).toBe(1);
	});
});

describe('eraser geometry', () => {
	it('measures segment distances', () => {
		expect(segmentSegmentDistance(0, 0, 10, 0, 5, -5, 5, 5)).toBe(0);
		expect(segmentSegmentDistance(0, 0, 10, 0, 0, 3, 10, 3)).toBeCloseTo(3);
	});

	it('hits a stroke the eraser passes over, misses one far away', () => {
		const s = stroke('h', [0, 0, 0.5, 100, 0, 0.5]);
		expect(eraserHitsStroke(s, 50, -20, 50, 20, 2)).toBe(true);
		expect(eraserHitsStroke(s, 50, 3.5, 50, 3.5, 3)).toBe(true); // within radius (3) + half width (1)
		expect(eraserHitsStroke(s, 50, 10, 50, 10, 3)).toBe(false);
		expect(eraserHitsStroke(s, 300, 300, 310, 310, 5)).toBe(false);
	});

	it('hits a single-point dot', () => {
		expect(eraserHitsStroke(stroke('dot', [20, 20, 0.5]), 21, 21, 21, 21, 2)).toBe(true);
	});

	it('partial eraser cuts a long straight segment in the middle', () => {
		const s = stroke('long', [0, 0, 0.5, 100, 0, 0.5]);
		const pieces = splitStroke(s, 50, -10, 50, 10, 3)!;
		expect(pieces).toHaveLength(2);
		const ends = pieces.map((p) => [p[0], p[p.length - 3]]);
		expect(ends[0][0]).toBe(0);
		expect(ends[0][1]).toBeLessThan(47);
		expect(ends[1][0]).toBeGreaterThan(53);
		expect(ends[1][1]).toBe(100);
		expect(splitStroke(s, 50, 30, 60, 30, 3)).toBeNull();
	});

	it('partial eraser over the end trims instead of splitting', () => {
		const pieces = splitStroke(stroke('t', [0, 0, 0.5, 100, 0, 0.5]), 100, -5, 100, 5, 4)!;
		expect(pieces).toHaveLength(1);
		expect(pieces[0][pieces[0].length - 3]).toBeLessThan(96);
	});
});

describe('lasso geometry', () => {
	const square = [0, 0, 100, 0, 100, 100, 0, 100];

	it('tests points against a polygon', () => {
		expect(pointInPolygon(50, 50, square)).toBe(true);
		expect(pointInPolygon(150, 50, square)).toBe(false);
	});

	it('selects strokes mostly inside the lasso', () => {
		expect(strokeInLasso(stroke('in', [10, 10, 0.5, 90, 90, 0.5]), square)).toBe(true);
		expect(strokeInLasso(stroke('half', [50, 50, 0.5, 150, 50, 0.5]), square)).toBe(true);
		expect(strokeInLasso(stroke('out', [50, 50, 0.5, 150, 50, 0.5, 160, 50, 0.5, 170, 50, 0.5]), square)).toBe(false);
	});

	it('moves and scales strokes, giving them a new id', () => {
		const moved = transformStroke(stroke('m', [10, 10, 0.5, 20, 10, 0.5]), 5, 0, 2, 10, 10, 'm2');
		expect(moved.id).toBe('m2');
		expect(moved.pts).toEqual([15, 10, 0.5, 35, 10, 0.5]);
		expect(moved.width).toBe(4);
	});
});

describe('shape recognition', () => {
	const wobble = (xy: number[][]) => xy.map(([x, y], i) => [x + Math.sin(i * 1.7) * 0.8, y + Math.cos(i * 1.3) * 0.8]);
	const along = (corners: number[][], perSide = 15) => {
		const out: number[][] = [];
		for (let i = 0; i < corners.length - 1; i++) {
			const [x0, y0] = corners[i];
			const [x1, y1] = corners[i + 1];
			for (let k = 0; k < perSide; k++) out.push([x0 + ((x1 - x0) * k) / perSide, y0 + ((y1 - y0) * k) / perSide]);
		}
		out.push(corners[corners.length - 1]);
		return out;
	};

	it('straightens a shaky line', () => {
		const shape = recognizeShape(pts(wobble(along([[0, 0], [200, 30]], 40))));
		expect(shape?.kind).toBe('line');
		expect(shape!.pts).toHaveLength(6);
	});

	it('recognises a rectangle and snaps it to the axes', () => {
		const shape = recognizeShape(pts(wobble(along([[10, 10], [210, 12], [208, 110], [11, 108], [10, 12]]))));
		expect(shape?.kind).toBe('rect');
		expect(shape!.pts.slice(0, 2)).toEqual([expect.closeTo(9.2, 0), expect.closeTo(9.2, 0)]);
	});

	it('recognises a triangle', () => {
		expect(recognizeShape(pts(wobble(along([[100, 10], [190, 160], [10, 160], [100, 12]]))))?.kind).toBe('triangle');
	});

	it('recognises an ellipse', () => {
		const ring = Array.from({ length: 70 }, (_, i) => {
			const a = (i / 66) * Math.PI * 2;
			return [100 + 80 * Math.cos(a), 60 + 40 * Math.sin(a)];
		});
		expect(recognizeShape(pts(wobble(ring)))?.kind).toBe('ellipse');
	});

	it('leaves handwriting alone', () => {
		const scribble = Array.from({ length: 80 }, (_, i) => [i * 2, 20 + 10 * Math.sin(i * 0.9) + (i % 7) * 2]);
		expect(recognizeShape(pts(scribble))).toBeNull();
	});
});

describe('scribble to erase', () => {
	/** A zigzag with `legs` back-and-forth strokes, sideways (default) or up and down. */
	const zigzag = (legs: number, w = 120, h = 20, vertical = false) => {
		const corners: number[][] = [];
		for (let i = 0; i <= legs; i++) {
			const a = i % 2 === 0 ? 0 : 1;
			const b = (h * i) / legs;
			corners.push(vertical ? [10 + (w * i) / legs, 50 + a * h] : [10 + a * w, 50 + b]);
		}
		const dense: number[][] = [];
		for (let i = 0; i < corners.length - 1; i++) {
			for (let k = 0; k < 20; k++) dense.push([corners[i][0] + ((corners[i + 1][0] - corners[i][0]) * k) / 20, corners[i][1] + ((corners[i + 1][1] - corners[i][1]) * k) / 20]);
		}
		dense.push(corners[corners.length - 1]);
		return pts(dense);
	};

	it('recognises a sideways scribble', () => {
		expect(isScribble(zigzag(7))).toBe(true);
		expect(isScribble(zigzag(9, 100, 40))).toBe(true);
	});

	it('recognises an up-and-down scribble over a word', () => {
		expect(isScribble(zigzag(8, 160, 110, true))).toBe(true);
	});

	it('ignores small zigzag handwriting ("mmm", "w") — strokes too short', () => {
		const letters = zigzag(6, 40, 24, true); // like your "m": ~25 px tall strokes
		const result = analyzeScribble(letters);
		expect(result.isScribble).toBe(false);
		expect(result.reason).toMatch(/too short/);
		// the same shape drawn 4× bigger on screen is a scribble
		expect(analyzeScribble(letters, 'normal', 4).isScribble).toBe(true);
	});

	it('sensitivity changes how many strokes are needed (Normal: 4)', () => {
		const three = zigzag(3);
		expect(analyzeScribble(three, 'easy').isScribble).toBe(true);
		expect(analyzeScribble(three, 'normal').isScribble).toBe(false);
		expect(analyzeScribble(three, 'normal').reason).toMatch(/Only 3 back-and-forth strokes \(need 4\)/);
		expect(analyzeScribble(zigzag(4), 'normal').isScribble).toBe(true);
		expect(analyzeScribble(zigzag(4), 'strict').isScribble).toBe(false);
		expect(analyzeScribble(zigzag(5), 'strict').isScribble).toBe(true);
	});

	it('a slow zigzag is writing, a fast one is a scribble', () => {
		const z = zigzag(6); // ~700 px of strokes
		expect(analyzeScribble(z, 'normal', 1, 400).isScribble).toBe(true); // ~1.8 px/ms, like your scribbles
		const slow = analyzeScribble(z, 'normal', 1, 2000); // ~0.35 px/ms, like your handwriting
		expect(slow.isScribble).toBe(false);
		expect(slow.reason).toMatch(/Too slow/);
	});

	it('ignores a short zigzag (e.g. a "W" or "M")', () => {
		expect(isScribble(zigzag(2))).toBe(false);
		expect(isScribble(zigzag(3))).toBe(false);
	});

	it('ignores cursive loops', () => {
		const cursive = Array.from({ length: 200 }, (_, i) => {
			const t = (i / 200) * Math.PI * 2 * 8;
			return [10 + 1.9 * t + 2.6 * Math.sin(t), 60 - 6 * (1 - Math.cos(t))];
		});
		expect(isScribble(pts(cursive))).toBe(false);
	});

	it('ignores circling a word several times', () => {
		const loops = Array.from({ length: 240 }, (_, i) => {
			const a = (i / 240) * Math.PI * 2 * 3;
			return [100 + 60 * Math.cos(a), 50 + 15 * Math.sin(a)];
		});
		const result = analyzeScribble(pts(loops));
		expect(result.isScribble).toBe(false);
		expect(result.reason).toMatch(/circle/);
	});

	it('ignores straight lines and underlines', () => {
		expect(isScribble(pts([[0, 0], [50, 0], [100, 1], [150, 0], [200, 1], [250, 0], [300, 0], [350, 1], [400, 0], [450, 0]]))).toBe(false);
	});
});

describe('notebooks', () => {
	it('creates a one-page PDF of the right size, with the paper lines drawn in', async () => {
		const { PDFDocument } = await import('pdf-lib');
		const { createNotebookPdf } = await import('../src/notebook');
		const lined = await createNotebookPdf('lined', 'A4');
		const doc = await PDFDocument.load(lined);
		expect(doc.getPageCount()).toBe(1);
		const { width, height } = doc.getPage(0).getSize();
		expect([Math.round(width), Math.round(height)]).toEqual([595, 842]);
		const letter = await PDFDocument.load(await createNotebookPdf('blank', 'Letter'));
		expect(letter.getPage(0).getSize()).toEqual({ width: 612, height: 792 });
		// lined paper carries drawing operators; a blank page doesn't
		expect(lined.byteLength).toBeGreaterThan((await createNotebookPdf('blank', 'A4')).byteLength + 200);
	});
});

describe('preferences', () => {
	it('upgrades v0.2 size buttons to widths and clamps widths to the allowed range', async () => {
		const { clonePrefs, widthFromSlider, sliderFromWidth, formatWidth } = await import('../src/prefs');
		const old = clonePrefs({ pen: { color: '#2457d6', size: 0 } as never, highlighter: { color: '#ffe66d', size: 2 } as never });
		expect(old.pen).toEqual({ color: '#2457d6', width: 1.0, nib: 'ball' });
		expect(old.highlighter.width).toBe(20);
		expect(clonePrefs({ pen: { color: '#000', width: 0.01 } }).pen.width).toBe(0.1);
		expect(widthFromSlider('pen', 0)).toBe(0.1);
		expect(widthFromSlider('pen', 1000)).toBe(8);
		expect(widthFromSlider('pen', sliderFromWidth('pen', 0.3))).toBeCloseTo(0.3, 1);
		expect(formatWidth(0.25)).toBe('0.25');
		expect(formatWidth(1.5)).toBe('1.5');
		expect(formatWidth(2)).toBe('2');
	});
});

describe('fountain pen', () => {
	it('keeps the nib when saving and loading', () => {
		const text = serializeInk(data([['1', [{ ...stroke('f'), nib: 'fountain' }, stroke('b')]]]));
		const back = parseInk(text);
		expect(back.strokes.get('1')!.map((s) => s.nib)).toEqual(['fountain', undefined]);
	});

	it('draws thin along the 45° nib and thick across it', async () => {
		const { inkShape, penOutline } = await import('../src/render');
		const widthOf = (dx: number, dy: number) => {
			const pts: number[] = [];
			for (let i = 0; i <= 40; i++) pts.push(100 + dx * i, 100 + dy * i, 0.5);
			const outline = inkShape({ tool: 'pen', color: '#000', width: 4, pts, nib: 'fountain' }).polygons.flat();
			// measure the outline's spread perpendicular to the stroke, at the middle
			const len = Math.hypot(dx, dy);
			const nx = -dy / len;
			const ny = dx / len;
			const mid = outline.filter(([x, y]) => Math.abs((x - (100 + dx * 20)) * dx / len + (y - (100 + dy * 20)) * dy / len) < 3);
			const proj = mid.map(([x, y]) => x * nx + y * ny);
			return Math.max(...proj) - Math.min(...proj);
		};
		const along = widthOf(2, -2); // up-right, along the nib edge
		const across = widthOf(2, 2); // down-right, across the nib
		expect(across).toBeGreaterThan(along * 2);
		const ball = penOutline({ tool: 'pen', color: '#000', width: 4, pts: [0, 0, 0.5, 10, 10, 0.5, 20, 20, 0.5] });
		expect(ball.length).toBeGreaterThan(0);
	});
});

describe('dots and short strokes', () => {
	/** Area covered by any of the polygons (sampled on a fine grid). */
	const unionArea = (polygons: number[][][]) => {
		const all = polygons.flat();
		if (!all.length) return 0;
		const xs = all.map((p) => p[0]);
		const ys = all.map((p) => p[1]);
		const step = 0.03;
		const inside = (poly: number[][], x: number, y: number) => {
			let c = false;
			for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
				const [xi, yi] = poly[i];
				const [xj, yj] = poly[j];
				if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
			}
			return c;
		};
		let hits = 0;
		for (let y = Math.min(...ys); y <= Math.max(...ys); y += step)
			for (let x = Math.min(...xs); x <= Math.max(...xs); x += step) if (polygons.some((p) => p.length > 2 && inside(p, x, y))) hits++;
		return hits * step * step;
	};
	const area = (outline: number[][]) => {
		let a = 0;
		for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) a += outline[j][0] * outline[i][1] - outline[i][0] * outline[j][1];
		return Math.abs(a) / 2;
	};
	const dash = (length: number, n = 8) => {
		const pts: number[] = [];
		for (let i = 0; i < n; i++) pts.push(100 + (length * i) / (n - 1) * 0.8, 100 + (length * i) / (n - 1) * 0.6, 0.4);
		return pts;
	};
	const pens: { tool: 'pen' | 'pencil'; width: number; nib?: 'fountain' }[] = [
		{ tool: 'pen', width: 1.2 },
		{ tool: 'pen', width: 1.2, nib: 'fountain' },
		{ tool: 'pen', width: 0.3, nib: 'fountain' },
		{ tool: 'pencil', width: 1.5 },
	];
	const marks: [string, number[]][] = [
		['a tap (one point)', [100, 100, 0.3]],
		['a pressed dot', [100, 100, 0.4, 100.2, 100.1, 0.5, 100.1, 100.3, 0.5, 100.3, 100.2, 0.4]],
		['a 2pt dash', dash(2)],
		['a 3pt dash', dash(3)],
		['a 4pt dash', dash(4)],
	];

	for (const pen of pens) {
		for (const [name, pts] of marks) {
			it(`${name} leaves ink with the ${pen.nib ?? pen.tool} ${pen.width}`, async () => {
				const { inkShape } = await import('../src/render');
				const dot = Math.PI * (pen.width / 2) ** 2;
				// was 0 for the fountain pen and pencil: the dot on an i vanished
				expect(unionArea(inkShape({ color: '#000', pts, ...pen }).polygons)).toBeGreaterThan(dot * 0.3);
			});
		}
	}

	it('a ballpoint dot is a dot, not a blob', async () => {
		const { penOutline } = await import('../src/render');
		for (const width of [0.6, 1.2, 2.2]) {
			const a = area(penOutline({ tool: 'pen', color: '#000', width, pts: [100, 100, 0.5] }));
			expect(a).toBeGreaterThan(Math.PI * (width / 2) ** 2 * 0.5);
			expect(a).toBeLessThan(Math.PI * (width / 2) ** 2 * 1.5);
		}
	});

	it('fountain strokes start and end with the nib itself (no needle points)', async () => {
		const { inkShape } = await import('../src/render');
		const outline = inkShape({ tool: 'pen', color: '#000', width: 2, nib: 'fountain', pts: dash(40, 60) }).polygons.flat();
		// At both ends the ink spans the nib's whole length along its edge (−45°), about 1.6 pt.
		const along = (x: number, y: number) => {
			const near = outline.filter(([ox, oy]) => Math.hypot(ox - x, oy - y) < 1.2);
			const proj = near.map(([ox, oy]) => (ox - x) * Math.SQRT1_2 - (oy - y) * Math.SQRT1_2);
			return Math.max(...proj) - Math.min(...proj);
		};
		expect(along(100, 100)).toBeGreaterThan(1.3);
		expect(along(132, 124)).toBeGreaterThan(1.3);
	});
});

describe('settings', () => {
	it('defaults the eraser to triple-tap and accepts double-tap', async () => {
		const { loadSettings } = await import('../src/settings-data');
		expect(loadSettings(undefined).gestures.eraserTapCount).toBe(3);
		expect(loadSettings({ gestures: { eraserTapCount: 2 } } as never).gestures.eraserTapCount).toBe(2);
		expect(loadSettings({ gestures: { eraserTapCount: 7 } } as never).gestures.eraserTapCount).toBe(3);
	});
});

describe('pencil and Pencil angle', () => {
	it('saves pencil strokes with their tilt, and fountain strokes with their nib angle', () => {
		const pencil: InkStroke = { ...stroke('p', [0, 0, 0.5, 10, 0, 0.5, 20, 0, 0.5]), tool: 'pencil', tilt: [1, 0.5, 0.2] };
		const fountain: InkStroke = { ...stroke('f'), nib: 'fountain', nibAngle: 0.79 };
		const back = parseInk(serializeInk(data([['1', [pencil, fountain]]])));
		const [p, f] = back.strokes.get('1')!;
		expect(p.tool).toBe('pencil');
		expect(p.tilt).toEqual([1, 0.5, 0.2]);
		expect(f.nibAngle).toBe(0.79);
		// tilt that doesn't match the points is dropped (not trusted)
		const bad = JSON.stringify({ format: 'obsidian-pdf-ink', version: 2, pages: { '1': [{ ...pencil, tilt: [1] }] } });
		expect(parseInk(bad).strokes.get('1')![0].tilt).toBeUndefined();
	});

	const spread = (outline: number[][], dx: number, dy: number, cx: number, cy: number) => {
		const len = Math.hypot(dx, dy);
		const mid = outline.filter(([x, y]) => Math.abs(((x - cx) * dx + (y - cy) * dy) / len) < 3);
		const proj = mid.map(([x, y]) => (x * -dy + y * dx) / len);
		return Math.max(...proj) - Math.min(...proj);
	};

	it('turning the nib (Pencil held the other way) swaps thick and thin', async () => {
		const { inkShape } = await import('../src/render');
		const line = (dx: number, dy: number) => Array.from({ length: 41 }, (_, i) => [100 + dx * i, 100 + dy * i, 0.5]).flat();
		const width = (dx: number, dy: number, nibAngle?: number) =>
			spread(inkShape({ tool: 'pen', color: '#000', width: 4, pts: line(dx, dy), nib: 'fountain', nibAngle }).polygons.flat(), dx, dy, 100 + dx * 20, 100 + dy * 20);
		// default nib (45° up-right): up-right is thin
		expect(width(2, 2)).toBeGreaterThan(width(2, -2) * 2);
		// nib turned the other way: up-right becomes the thick direction
		expect(width(2, -2, Math.PI / 4)).toBeGreaterThan(width(2, 2, Math.PI / 4) * 2);
	});

	it('a tilted pencil draws wider (and lighter) than an upright one', async () => {
		const { penOutline, pencilAlpha } = await import('../src/render');
		const pts = Array.from({ length: 41 }, (_, i) => [100 + 2 * i, 100, 0.5]).flat();
		const upright = { tool: 'pencil' as const, color: '#3c3c3c', width: 2, pts, tilt: new Array(41).fill(1) };
		const flat = { ...upright, tilt: new Array(41).fill(0.2) };
		const w = (s: typeof upright) => spread(penOutline(s), 2, 0, 140, 100);
		expect(w(flat)).toBeGreaterThan(w(upright) * 2.5);
		expect(pencilAlpha(flat)).toBeLessThan(pencilAlpha(upright));
	});
});

describe('ink prediction', () => {
	it('draws a little ahead along the Pencil\'s direction', async () => {
		const { predictAhead } = await import('../src/predict');
		// moving right at 1 unit/ms (zoom 1 → 1 px/ms), samples every 8 ms
		const samples = Array.from({ length: 6 }, (_, i) => ({ x: 100 + i * 8, y: 50, t: 1000 + i * 8 }));
		const out = predictAhead(samples, 1040 + 4, { pxPerUnit: 1 });
		expect(out.length).toBeGreaterThan(0);
		for (const [, y] of out) expect(y).toBeCloseTo(50);
		const [x] = out[out.length - 1];
		expect(x).toBeGreaterThan(140);
		expect(x - 140).toBeLessThanOrEqual(8.01); // capped at 8 px
	});

	it('does not guess when the Pencil stopped, barely moves, or reverses', async () => {
		const { predictAhead } = await import('../src/predict');
		const moving = Array.from({ length: 6 }, (_, i) => ({ x: 100 + i * 8, y: 50, t: 1000 + i * 8 }));
		expect(predictAhead(moving, 1040 + 100, { pxPerUnit: 1 })).toEqual([]); // stale: stopped
		const still = Array.from({ length: 6 }, (_, i) => ({ x: 100 + i * 0.01, y: 50, t: 1000 + i * 8 }));
		expect(predictAhead(still, 1044, { pxPerUnit: 1 })).toEqual([]);
		const reversing = [
			{ x: 100, y: 50, t: 1000 },
			{ x: 110, y: 50, t: 1008 },
			{ x: 120, y: 50, t: 1016 },
			{ x: 112, y: 50, t: 1024 },
		];
		expect(predictAhead(reversing, 1028, { pxPerUnit: 1 })).toEqual([]);
	});

	it('bends with a curve instead of sticking out straight', async () => {
		const { predictAhead } = await import('../src/predict');
		// round a circle of radius 20 at 0.3 units/ms, sampled every 8 ms
		const r = 20;
		const w = 0.3 / r; // radians per ms
		const samples = Array.from({ length: 10 }, (_, i) => ({ x: 100 + r * Math.cos(w * i * 8), y: 100 + r * Math.sin(w * i * 8), t: 1000 + i * 8 }));
		const out = predictAhead(samples, 1072 + 4, { pxPerUnit: 1 });
		expect(out.length).toBeGreaterThan(0);
		for (const [x, y] of out) expect(Math.abs(Math.hypot(x - 100, y - 100) - r)).toBeLessThan(0.05);
		// a straight guess from the same samples would leave the circle
		const last = samples[samples.length - 1];
		const prev = samples[samples.length - 2];
		const straight = [last.x + (last.x - prev.x), last.y + (last.y - prev.y)];
		expect(Math.hypot(straight[0] - 100, straight[1] - 100) - r).toBeGreaterThan(0.05);
	});

	it('gives up on a sharp turn (the tip of a loop)', async () => {
		const { predictAhead } = await import('../src/predict');
		const turning = [
			{ x: 100, y: 50, t: 1000 },
			{ x: 102, y: 50, t: 1008 },
			{ x: 104, y: 50, t: 1016 },
			{ x: 106, y: 50, t: 1024 },
			{ x: 107.4, y: 51.4, t: 1032 },
			{ x: 107.4, y: 53.4, t: 1040 },
		];
		expect(predictAhead(turning, 1044, { pxPerUnit: 1 })).toEqual([]);
	});
});


describe('brush, thick–thin and opacity (format v3)', () => {
	it('writes format v2 until a v3 feature is used, then v3', () => {
		const plain = serializeInk(data([['1', [stroke('a'), { ...stroke('f'), nib: 'fountain' }]]]));
		expect(JSON.parse(plain).version).toBe(2);
		for (const extra of [{ nib: 'brush' as const }, { opacity: 0.5 }, { nib: 'fountain' as const, contrast: 0.4 }]) {
			expect(JSON.parse(serializeInk(data([['1', [{ ...stroke('x'), ...extra }]]]))).version).toBe(3);
		}
	});

	it('keeps brush, contrast and opacity through save and load', () => {
		const text = serializeInk(
			data([['1', [{ ...stroke('b'), nib: 'brush', opacity: 0.4 }, { ...stroke('f'), nib: 'fountain', contrast: 0.3 }, { ...stroke('h'), tool: 'highlighter', opacity: 0.6 }]]]),
		);
		const [b, f, h] = parseInk(text).strokes.get('1')!;
		expect([b.nib, b.opacity]).toEqual(['brush', 0.4]);
		expect([f.nib, f.contrast, f.opacity]).toEqual(['fountain', 0.3, undefined]);
		expect(h.opacity).toBe(0.6);
	});

	it('cleans odd values and refuses formats newer than it knows', () => {
		const text = serializeInk(data([['1', [stroke('a')]]])).replace('"version": 2', '"version": 3');
		const raw = JSON.parse(text);
		raw.pages['1'][0] = { ...raw.pages['1'][0], nib: 'quill', contrast: 7, opacity: 1.5 };
		const [s] = parseInk(JSON.stringify(raw)).strokes.get('1')!;
		expect([s.nib, s.contrast, s.opacity]).toEqual([undefined, 1, undefined]);
		raw.version = 6;
		expect(() => parseInk(JSON.stringify(raw))).toThrow(IncompatibleInkVersionError);
	});

	it('brush: pressing harder draws a much broader line', async () => {
		const { penOutline } = await import('../src/render');
		const spread = (pressure: number) => {
			const pts: number[] = [];
			for (let i = 0; i <= 40; i++) pts.push(100 + i, 100, pressure);
			const ys = penOutline({ tool: 'pen', color: '#000', width: 3, pts, nib: 'brush' })
				.filter(([x]) => Math.abs(x - 120) < 2)
				.map(([, y]) => y);
			return Math.max(...ys) - Math.min(...ys);
		};
		expect(spread(0.95)).toBeGreaterThan(spread(0.1) * 4);
		expect(spread(0.95)).toBeGreaterThan(3 * 1.5); // well past the nominal width
	});

	it('fountain thick–thin: 0 is an even line, high contrast makes hairlines', async () => {
		const { inkShape } = await import('../src/render');
		const widthOf = (dx: number, dy: number, contrast: number) => {
			const pts: number[] = [];
			for (let i = 0; i <= 40; i++) pts.push(100 + dx * i, 100 + dy * i, 0.5);
			const outline = inkShape({ tool: 'pen', color: '#000', width: 4, pts, nib: 'fountain', contrast }).polygons.flat();
			const len = Math.hypot(dx, dy);
			const mid = outline.filter(([x, y]) => Math.abs(((x - (100 + dx * 20)) * dx) / len + ((y - (100 + dy * 20)) * dy) / len) < 3);
			const proj = mid.map(([x, y]) => (x * -dy) / len + (y * dx) / len);
			return Math.max(...proj) - Math.min(...proj);
		};
		const ratio = (c: number) => widthOf(2, 2, c) / widthOf(2, -2, c); // across the nib ÷ along it
		expect(ratio(0)).toBeCloseTo(1, 1);
		expect(ratio(0.95)).toBeGreaterThan(ratio(0.8));
		expect(ratio(0.8)).toBeGreaterThan(ratio(0.4));
	});

	it('remembers the brush, opacity and thick–thin in the preferences', async () => {
		const { clonePrefs } = await import('../src/prefs');
		const p = clonePrefs({ pen: { color: '#000000', width: 1.2, nib: 'brush', opacity: 0.5, contrast: 0.3 }, highlighter: { color: '#ffe66d', width: 13, opacity: 0.02 } } as never);
		expect([p.pen.nib, p.pen.opacity, p.pen.contrast]).toEqual(['brush', 0.5, 0.3]);
		expect(p.highlighter.opacity).toBe(0.1); // never invisible
		expect(clonePrefs({ pen: { color: '#000000', width: 1.2, nib: 'crayon' } } as never).pen.nib).toBe('ball');
	});
});

describe('fountain pen at the start and end of a stroke (0.8.1)', () => {
	/** Perpendicular spread of the outline at distance `at` along a straight stroke direction (ux, uy). */
	const spreadAt = (outline: number[][], ox: number, oy: number, ux: number, uy: number, at: number) => {
		const near = outline.filter(([x, y]) => Math.abs((x - ox) * ux + (y - oy) * uy - at) < 1.1);
		const proj = near.map(([x, y]) => (x - ox) * -uy + (y - oy) * ux);
		return near.length ? Math.max(...proj) - Math.min(...proj) : 0;
	};

	it('keeps an even width on a slow line that arrives in pixel stair-steps', async () => {
		const { inkShape } = await import('../src/render');
		// The iPad reports positions on a ~0.23 pt grid; slow strokes come in single steps
		// (right, down, right, right, down…). The nib must follow the line, not each step.
		const q = 0.23;
		for (const angle of [0.3, 0.6, 1.1]) {
			const ux = Math.cos(angle);
			const uy = Math.sin(angle);
			const pts: number[] = [];
			for (let d = 0; d <= 30; d += 0.25) pts.push(Math.round((100 + d * ux) / q) * q, Math.round((100 + d * uy) / q) * q, 0.3);
			const outline = inkShape({ tool: 'pen', color: '#000', width: 2, pts, nib: 'fountain' }).polygons.flat();
			const widths = [6, 9, 12, 15, 18, 21, 24].map((at) => spreadAt(outline, 100, 100, ux, uy, at));
			expect(Math.max(...widths) / Math.min(...widths)).toBeLessThan(1.1);
		}
	});

	it("doesn't draw the little skid as the Pencil lands", async () => {
		const { inkShape } = await import('../src/render');
		// Lands, skids 0.6 pt back to the left, then writes 30 pt to the right.
		const pts = [100, 100, 0.2, 99.7, 100, 0.2, 99.4, 100.1, 0.2];
		for (let d = 0.5; d <= 30; d += 0.5) pts.push(99.4 + d, 100.1, 0.3);
		const outline = inkShape({ tool: 'pen', color: '#000', width: 1.2, pts, nib: 'fountain' }).polygons.flat();
		// Drawn, the skid would reach x ≈ 99.0 (99.4 minus the nib); skipped, the start ends ≈ 99.5.
		expect(Math.min(...outline.map(([x]) => x))).toBeGreaterThan(99.3);
	});

	it('ends firmly, not in a long needle', async () => {
		const { inkShape } = await import('../src/render');
		const pts: number[] = [];
		for (let d = 0; d <= 30; d += 0.5) pts.push(100 + d, 100 + d, 0.3); // across the nib: thick
		const outline = inkShape({ tool: 'pen', color: '#000', width: 1.2, pts, nib: 'fountain' }).polygons.flat();
		const u = Math.SQRT1_2;
		const full = spreadAt(outline, 100, 100, u, u, 20);
		// 1.2 pt before the end (a third of a millimetre on an iPad) it is still most of its width.
		expect(spreadAt(outline, 100, 100, u, u, 30 * Math.SQRT2 - 1.2)).toBeGreaterThan(full * 0.7);
	});

	it('does not guess ahead from the first samples (the landing skid)', async () => {
		const { predictAhead } = await import('../src/predict');
		const samples = Array.from({ length: 3 }, (_, i) => ({ x: 100 + i * 4, y: 50, t: 1000 + i * 8 }));
		expect(predictAhead(samples, 1020, { pxPerUnit: 1 })).toEqual([]);
		const later = Array.from({ length: 6 }, (_, i) => ({ x: 100 + i * 4, y: 50, t: 1000 + i * 8 }));
		expect(predictAhead(later, 1044, { pxPerUnit: 1 }).length).toBeGreaterThan(0);
	});
});

describe('dashed and dotted lines (format v4)', () => {
	it('saves as v4 only when a dashed or dotted line is used, and keeps the style', () => {
		expect(JSON.parse(serializeInk(data([['1', [{ ...stroke('a'), nib: 'brush' }]]]))).version).toBe(3);
		const text = serializeInk(data([['1', [{ ...stroke('d'), dash: 'dash' }, { ...stroke('o'), tool: 'highlighter', dash: 'dot' }, { ...stroke('s'), shape: 'rect', dash: 'dash' }]]]));
		expect(JSON.parse(text).version).toBe(4);
		expect(parseInk(text).strokes.get('1')!.map((s) => s.dash)).toEqual(['dash', 'dot', 'dash']);
		const raw = JSON.parse(text);
		raw.pages['1'][0].dash = 'wavy';
		expect(parseInk(JSON.stringify(raw)).strokes.get('1')![0].dash).toBeUndefined();
	});

	it('draws dashed strokes as an even line with a dash pattern that scales with the width', async () => {
		const { dashPattern, isOutlined } = await import('../src/render');
		expect(isOutlined({ ...stroke('p'), dash: 'dash' })).toBe(false);
		expect(isOutlined(stroke('p'))).toBe(true);
		expect(dashPattern(stroke('p'))).toBeNull();
		const thin = dashPattern({ width: 0.2, dash: 'dash' })!;
		const thick = dashPattern({ width: 6, dash: 'dash' })!;
		expect(thin[0]).toBeGreaterThanOrEqual(2); // a hair-thin line still shows dashes, not a grey blur
		expect(thick[0]).toBeCloseTo(12);
		const dots = dashPattern({ width: 2, dash: 'dot' })!;
		expect(dots[0]).toBe(0); // zero-length dashes with round caps = dots
		expect(dots[1]).toBeGreaterThan(2); // spaced more than a dot apart
	});

	it('smooths the pixel stair-steps out of a dashed line but keeps its ends', async () => {
		const { centerline } = await import('../src/render');
		const q = 0.23;
		const pts: number[] = [];
		for (let d = 0; d <= 30; d += 0.25) pts.push(Math.round((100 + d * Math.cos(0.4)) / q) * q, Math.round((100 + d * Math.sin(0.4)) / q) * q, 0.3);
		const line = centerline({ tool: 'pen', color: '#000', width: 1.2, pts, dash: 'dash' });
		const off = (p: number[]) => {
			let worst = 0;
			const x0 = p[0], y0 = p[1];
			for (let i = 3; i + 3 < p.length; i += 3) worst = Math.max(worst, Math.abs((p[i] - x0) * Math.sin(0.4) - (p[i + 1] - y0) * Math.cos(0.4)));
			return worst;
		};
		expect(off(line)).toBeLessThan(off(pts) * 0.6);
		expect(line.slice(0, 2)).toEqual(pts.slice(0, 2));
		expect(line.slice(-3, -1)).toEqual(pts.slice(-3, -1));
	});

	it('remembers the line style per tool', async () => {
		const { clonePrefs } = await import('../src/prefs');
		const p = clonePrefs({ pen: { color: '#000000', width: 1.2, dash: 'dot' }, highlighter: { color: '#ffe66d', width: 13, dash: 'zigzag' } } as never);
		expect(p.pen.dash).toBe('dot');
		expect(p.highlighter.dash).toBeUndefined();
	});
});

describe('fountain nib preview', () => {
	it('puts the nib edge across the Pencil (folded into −90°…90°)', async () => {
		const { nibEdge } = await import('../src/render');
		expect(nibEdge(0)).toBeCloseTo(Math.PI / 2); // Pencil pointing right → edge vertical
		expect(nibEdge(Math.PI)).toBeCloseTo(Math.PI / 2); // pointing left: same edge
		expect(nibEdge(Math.PI / 2)).toBeCloseTo(0); // pointing down → edge horizontal
		expect(nibEdge(Math.PI / 4)).toBeCloseTo(-Math.PI / 4);
		for (let a = -4; a <= 4; a += 0.37) {
			const e = nibEdge(a);
			expect(e).toBeGreaterThan(-Math.PI / 2 - 1e-9);
			expect(e).toBeLessThanOrEqual(Math.PI / 2 + 1e-9);
		}
	});
});

describe('fountain nib that turns with the Pencil (format v5)', () => {
	it('turns mid-stroke: along the edge a hairline, across it the full nib', async () => {
		const { inkShape } = await import('../src/render');
		// Straight to the right while the nib turns from flat (edge along the motion) to upright.
		const n = 81;
		const pts: number[] = [];
		const nibs: number[] = [];
		for (let i = 0; i < n; i++) {
			pts.push(100 + i * 0.5, 100, 0.5);
			nibs.push((Math.PI / 2) * (i / (n - 1)));
		}
		const outline = inkShape({ tool: 'pen', color: '#000', width: 3, pts, nib: 'fountain', nibs }).polygons.flat();
		const height = (x: number) => {
			const ys = outline.filter(([ox]) => Math.abs(ox - x) < 0.4).map(([, oy]) => oy);
			return Math.max(...ys) - Math.min(...ys);
		};
		expect(height(103)).toBeLessThan(1); // nearly along the edge: thin
		expect(height(137)).toBeGreaterThan(2.5); // across the edge: the nib's full length
		expect(height(120)).toBeGreaterThan(height(103));
		expect(height(137)).toBeGreaterThan(height(120));
	});

	it('saves the nib angle per point as v5, and drops a broken list', () => {
		const nibs = [0.1, 0.2, 0.3];
		const fountain: InkStroke = { ...stroke('f', [0, 0, 0.5, 1, 0, 0.5, 2, 0, 0.5]), nib: 'fountain', nibAngle: 0.2, nibs };
		const text = serializeInk(data([['1', [fountain]]]));
		expect(JSON.parse(text).version).toBe(5);
		expect(parseInk(text).strokes.get('1')![0].nibs).toEqual(nibs);
		const raw = JSON.parse(text);
		raw.pages['1'][0].nibs = [0.1, 0.2]; // wrong length
		const back = parseInk(JSON.stringify(raw)).strokes.get('1')![0];
		expect(back.nibs).toBeUndefined();
		expect(back.nibAngle).toBe(0.2); // the average still turns the nib
	});
});
