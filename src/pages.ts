import { InsertedPage, insertedPageKey, isPdfPageKey, pdfPageKey } from './model';

export type PageEntry =
	| { key: string; kind: 'pdf'; pdfIndex: number }
	| { key: string; kind: 'inserted'; page: InsertedPage };

function byPos(a: InsertedPage, b: InsertedPage): number {
	return a.pos - b.pos || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * The page sequence: the PDF's pages in order, with inserted pages placed
 * after the PDF page they are anchored to (or before page 1 for anchor "0"),
 * ordered by `pos`. Anchors past the end of the PDF go to the end.
 */
export function pageOrder(pdfCount: number, inserted: readonly InsertedPage[]): PageEntry[] {
	const groups = new Map<string, InsertedPage[]>();
	for (const p of inserted) {
		const n = Number(p.after);
		const anchor = p.after === '0' || (isPdfPageKey(p.after) && n <= pdfCount) ? p.after : String(Math.max(0, pdfCount));
		let list = groups.get(anchor);
		if (!list) groups.set(anchor, (list = []));
		list.push(p);
	}
	for (const list of groups.values()) list.sort(byPos);

	const out: PageEntry[] = [];
	const emit = (anchor: string) => {
		for (const page of groups.get(anchor) ?? []) out.push({ key: insertedPageKey(page.id), kind: 'inserted', page });
	};
	emit('0');
	for (let i = 0; i < pdfCount; i++) {
		out.push({ key: pdfPageKey(i), kind: 'pdf', pdfIndex: i });
		emit(pdfPageKey(i));
	}
	return out;
}

/**
 * Anchor + position for a new page so it lands directly after (or before) the
 * page `targetKey` in `order`.
 */
export function insertionPoint(order: readonly PageEntry[], targetKey: string, where: 'after' | 'before'): { after: string; pos: number } {
	const i = order.findIndex((e) => e.key === targetKey);
	if (i < 0) return { after: order.length ? lastPdfKey(order) : '0', pos: Date.now() };

	if (where === 'before') {
		if (i === 0) {
			const first = order[0];
			return { after: '0', pos: first.kind === 'inserted' ? first.page.pos - 1 : 0 };
		}
		return insertionPoint(order, order[i - 1].key, 'after');
	}

	const target = order[i];
	if (target.kind === 'pdf') {
		const next = order[i + 1];
		const firstPos = next?.kind === 'inserted' && next.page.after === target.key ? next.page.pos : 1;
		return { after: target.key, pos: firstPos - 1 };
	}
	const next = order[i + 1];
	const sibling = next?.kind === 'inserted' && next.page.after === target.page.after ? next.page.pos : null;
	return { after: target.page.after, pos: sibling === null ? target.page.pos + 1 : (target.page.pos + sibling) / 2 };
}

function lastPdfKey(order: readonly PageEntry[]): string {
	for (let i = order.length - 1; i >= 0; i--) {
		const e = order[i];
		if (e.kind === 'pdf') return e.key;
	}
	return '0';
}
