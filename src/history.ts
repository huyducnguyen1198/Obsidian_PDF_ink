import type { InkDocument, InkStroke, RemovedStroke } from './model';

export type HistoryEntry =
	| { kind: 'add'; page: number; stroke: InkStroke }
	| { kind: 'erase'; removed: RemovedStroke[] };

const LIMIT = 500;

/** Undo/redo stack. Entries refer to strokes by id, so they survive merges from disk. */
export class History {
	private undoStack: HistoryEntry[] = [];
	private redoStack: HistoryEntry[] = [];

	get canUndo(): boolean {
		return this.undoStack.length > 0;
	}

	get canRedo(): boolean {
		return this.redoStack.length > 0;
	}

	push(entry: HistoryEntry): void {
		this.undoStack.push(entry);
		if (this.undoStack.length > LIMIT) this.undoStack.shift();
		this.redoStack.length = 0;
	}

	clear(): void {
		this.undoStack.length = 0;
		this.redoStack.length = 0;
	}

	/** Returns the pages that changed, or null if there was nothing to undo. */
	undo(doc: InkDocument): Set<number> | null {
		const entry = this.undoStack.pop();
		if (!entry) return null;
		this.redoStack.push(entry);
		return apply(doc, entry, 'undo');
	}

	redo(doc: InkDocument): Set<number> | null {
		const entry = this.redoStack.pop();
		if (!entry) return null;
		this.undoStack.push(entry);
		return apply(doc, entry, 'redo');
	}
}

function apply(doc: InkDocument, entry: HistoryEntry, direction: 'undo' | 'redo'): Set<number> {
	if (entry.kind === 'add') {
		if (direction === 'undo') doc.removeByIds(new Set([entry.stroke.id]));
		else if (!doc.has(entry.stroke.id)) doc.add(entry.page, entry.stroke);
		return new Set([entry.page]);
	}
	if (direction === 'undo') {
		doc.restore(entry.removed);
	} else {
		const removed = doc.removeByIds(new Set(entry.removed.map((r) => r.stroke.id)));
		if (removed.length) entry.removed = removed;
	}
	return new Set(entry.removed.map((r) => r.page));
}
