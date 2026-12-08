import { applyChange, Change, ChangeEffect, InkDocument, invertChange, isEmptyChange } from './model';

const LIMIT = 500;

/**
 * Undo/redo stack of Changes. A Change refers to strokes and pages by id, so
 * entries stay valid after edits from another device are merged in.
 */
export class History {
	private undoStack: Change[] = [];
	private redoStack: Change[] = [];

	get canUndo(): boolean {
		return this.undoStack.length > 0;
	}

	get canRedo(): boolean {
		return this.redoStack.length > 0;
	}

	/** Records a change that has already been applied to the document. */
	push(change: Change): void {
		if (isEmptyChange(change)) return;
		this.undoStack.push(change);
		if (this.undoStack.length > LIMIT) this.undoStack.shift();
		this.redoStack.length = 0;
	}

	/** Applies a change to the document and records it. */
	commit(doc: InkDocument, change: Change): ChangeEffect {
		const { applied, effect } = applyChange(doc, change);
		this.push(applied);
		return effect;
	}

	clear(): void {
		this.undoStack.length = 0;
		this.redoStack.length = 0;
	}

	undo(doc: InkDocument): ChangeEffect | null {
		const change = this.undoStack.pop();
		if (!change) return null;
		const { applied, effect } = applyChange(doc, invertChange(change));
		// Remember where the undone strokes sat, so redo puts them back in place.
		if (applied.removeStrokes?.length) {
			change.addStrokes = applied.removeStrokes.map((r) => ({ page: r.page, stroke: r.stroke, index: r.index }));
		}
		this.redoStack.push(change);
		return effect;
	}

	redo(doc: InkDocument): ChangeEffect | null {
		const change = this.redoStack.pop();
		if (!change) return null;
		const { applied, effect } = applyChange(doc, change);
		this.undoStack.push(applied);
		return effect;
	}
}
