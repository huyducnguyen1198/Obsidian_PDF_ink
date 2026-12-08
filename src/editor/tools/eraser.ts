import { eraserHitsStroke, splitStroke } from '../../geometry';
import { newId, PlacedStroke, RemovedStroke } from '../../model';
import type { EditorContext, LiveDraw, PagePoint, PageSlot, ToolHandler } from '../types';

export const ERASER_RADIUS_PX = 10;

/**
 * Eraser. "stroke" mode removes whole strokes it touches; "partial" mode cuts
 * away only the part under the eraser (the rest stays as new strokes).
 */
export class EraserHandler implements ToolHandler {
	private slot: PageSlot | null = null;
	private lastX = 0;
	private lastY = 0;
	private clientX = 0;
	private clientY = 0;
	/** Strokes that existed before this gesture and were removed. */
	private originals = new Map<string, RemovedStroke>();
	/** Pieces created during this gesture (from partial erasing). */
	private added = new Map<string, PlacedStroke>();

	constructor(private readonly ctx: EditorContext) {}

	begin(p: PagePoint): void {
		this.slot = p.slot;
		this.originals.clear();
		this.added.clear();
		this.lastX = p.x;
		this.lastY = p.y;
		this.erase(p);
	}

	move(p: PagePoint): void {
		if (!this.slot) return;
		this.erase(p);
	}

	private erase(p: PagePoint): void {
		const slot = this.slot!;
		const key = slot.key;
		const doc = this.ctx.doc;
		const radius = ERASER_RADIUS_PX / this.ctx.scaleOf(slot);
		const partial = this.ctx.prefs.eraserMode === 'partial';
		let changed = false;
		for (const s of [...doc.strokesOn(key)]) {
			if (!partial) {
				if (!eraserHitsStroke(s, this.lastX, this.lastY, p.x, p.y, radius)) continue;
				for (const r of doc.removeByIds(new Set([s.id]))) this.forget(r);
				changed = true;
				continue;
			}
			const pieces = splitStroke(s, this.lastX, this.lastY, p.x, p.y, radius);
			if (!pieces) continue;
			const found = doc.find(s.id);
			if (!found) continue;
			for (const r of doc.removeByIds(new Set([s.id]))) this.forget(r);
			pieces.forEach((pts, j) => {
				const piece = { ...s, id: newId(), pts };
				// Pencil pieces keep the stroke's average shading.
				if (s.tilt?.length) piece.tilt = new Array(pts.length / 3).fill(Math.round((s.tilt.reduce((a, b) => a + b, 0) / s.tilt.length) * 100) / 100);
				doc.add(key, piece, found.index + j);
				this.added.set(piece.id, { page: key, stroke: piece, index: found.index + j });
			});
			changed = true;
		}
		this.lastX = p.x;
		this.lastY = p.y;
		this.clientX = p.clientX;
		this.clientY = p.clientY;
		if (changed) this.ctx.redrawPage(key);
		this.ctx.requestLive();
	}

	/** A stroke was removed: either a piece we made earlier, or an original. */
	private forget(r: RemovedStroke): void {
		if (this.added.has(r.stroke.id)) this.added.delete(r.stroke.id);
		else this.originals.set(r.stroke.id, r);
	}

	end(): void {
		if (this.slot && (this.originals.size || this.added.size)) {
			this.ctx.record({ removeStrokes: [...this.originals.values()], addStrokes: [...this.added.values()] });
		}
		this.reset();
	}

	cancel(): void {
		const key = this.slot?.key;
		if (key) {
			this.ctx.doc.removeByIds(new Set(this.added.keys()));
			this.ctx.doc.restore([...this.originals.values()]);
			this.ctx.redrawPage(key);
		}
		this.reset();
	}

	private reset(): void {
		this.slot = null;
		this.originals.clear();
		this.added.clear();
		this.ctx.requestLive();
	}

	drawLive(L: LiveDraw): void {
		if (!this.slot) return;
		L.screen();
		const stage = this.ctx.stage.getBoundingClientRect();
		L.ctx.beginPath();
		L.ctx.arc(this.clientX - stage.left, this.clientY - stage.top, ERASER_RADIUS_PX, 0, Math.PI * 2);
		L.ctx.strokeStyle = 'rgba(110,110,110,0.9)';
		L.ctx.lineWidth = 1.5;
		L.ctx.stroke();
	}
}
