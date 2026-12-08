import { Box2, boundsOf, strokeInLasso, transformStroke } from '../../geometry';
import { InkStroke, InkTool, newId, PlacedStroke, RemovedStroke } from '../../model';
import { PALETTES } from '../../prefs';
import { drawStroke } from '../../render';
import type { EditorContext, LiveDraw, PagePoint, PageSlot, ToolHandler } from '../types';

const HANDLE_PX = 9;
const DUPLICATE_OFFSET = 14;

interface Selection {
	slot: PageSlot;
	ids: string[];
	box: Box2;
}

/**
 * Lasso: circle strokes to select them, then drag inside the box to move,
 * drag the corner handle to resize, or use the bar to recolour / duplicate / delete.
 */
export class LassoHandler implements ToolHandler {
	private mode: 'idle' | 'lasso' | 'move' | 'scale' = 'idle';
	private slot: PageSlot | null = null;
	private poly: number[] = [];
	private sel: Selection | null = null;
	private startX = 0;
	private startY = 0;
	private dx = 0;
	private dy = 0;
	private scale = 1;
	private bar: HTMLDivElement | null = null;

	constructor(private readonly ctx: EditorContext) {}

	// --- gestures ---------------------------------------------------------

	begin(p: PagePoint): void {
		const sel = this.sel;
		if (sel && sel.slot === p.slot) {
			const k = this.ctx.scaleOf(p.slot);
			const handle = HANDLE_PX * 1.8 / k;
			const pad = 8 / k;
			const { box } = sel;
			if (Math.hypot(p.x - box.maxX, p.y - box.maxY) <= handle) {
				this.startDrag('scale', p);
				return;
			}
			if (p.x >= box.minX - pad && p.x <= box.maxX + pad && p.y >= box.minY - pad && p.y <= box.maxY + pad) {
				this.startDrag('move', p);
				return;
			}
		}
		this.clearSelection();
		this.mode = 'lasso';
		this.slot = p.slot;
		this.poly = [p.x, p.y];
		this.ctx.requestLive();
	}

	private startDrag(mode: 'move' | 'scale', p: PagePoint): void {
		this.mode = mode;
		this.startX = p.x;
		this.startY = p.y;
		this.dx = 0;
		this.dy = 0;
		this.scale = 1;
		this.hideBar();
		this.ctx.redrawPage(this.sel!.slot.key, new Set(this.sel!.ids));
		this.ctx.requestLive();
	}

	move(p: PagePoint): void {
		if (this.mode === 'lasso') {
			const n = this.poly.length;
			if (Math.hypot(p.x - this.poly[n - 2], p.y - this.poly[n - 1]) * this.ctx.scaleOf(p.slot) >= 2) this.poly.push(p.x, p.y);
		} else if (this.mode === 'move') {
			this.dx = p.x - this.startX;
			this.dy = p.y - this.startY;
		} else if (this.mode === 'scale' && this.sel) {
			const { box } = this.sel;
			const w = Math.max(1, box.maxX - box.minX);
			const h = Math.max(1, box.maxY - box.minY);
			this.scale = Math.max(0.1, Math.max((p.x - box.minX) / w, (p.y - box.minY) / h));
		}
		this.ctx.requestLive();
	}

	end(): void {
		const mode = this.mode;
		this.mode = 'idle';
		if (mode === 'lasso' && this.slot) {
			const slot = this.slot;
			const strokes = this.ctx.doc.strokesOn(slot.key).filter((s) => strokeInLasso(s, this.poly));
			this.poly = [];
			const box = boundsOf(strokes);
			if (box) {
				this.sel = { slot, ids: strokes.map((s) => s.id), box };
				this.showBar();
			}
		} else if ((mode === 'move' || mode === 'scale') && this.sel) {
			const moved = Math.hypot(this.dx, this.dy) * this.ctx.scaleOf(this.sel.slot) > 1 || Math.abs(this.scale - 1) > 0.01;
			if (moved) this.replaceSelection((s) => transformStroke(s, this.dx, this.dy, this.scale, this.sel!.box.minX, this.sel!.box.minY, newId()));
			else this.ctx.redrawPage(this.sel.slot.key);
			this.showBar();
		}
		this.ctx.requestLive();
	}

	cancel(): void {
		if (this.mode !== 'lasso' && this.sel) this.ctx.redrawPage(this.sel.slot.key);
		this.mode = 'idle';
		this.poly = [];
		this.ctx.requestLive();
	}

	// --- selection --------------------------------------------------------

	private selected(): { removed: RemovedStroke[]; strokes: InkStroke[] } {
		const removed: RemovedStroke[] = [];
		for (const id of this.sel?.ids ?? []) {
			const found = this.ctx.doc.find(id);
			if (found) removed.push(found);
		}
		return { removed, strokes: removed.map((r) => r.stroke) };
	}

	/** Swaps the selected strokes for transformed copies (one undo step). */
	private replaceSelection(fn: (s: InkStroke) => InkStroke): void {
		const sel = this.sel;
		if (!sel) return;
		const { removed } = this.selected();
		const added: PlacedStroke[] = removed.map((r) => ({ page: r.page, index: r.index, stroke: fn(r.stroke) }));
		this.ctx.commit({ removeStrokes: removed, addStrokes: added });
		const strokes = added.map((a) => a.stroke);
		this.sel = { slot: sel.slot, ids: strokes.map((s) => s.id), box: boundsOf(strokes) ?? sel.box };
	}

	private delete(): void {
		const { removed } = this.selected();
		if (removed.length) this.ctx.commit({ removeStrokes: removed });
		this.clearSelection();
	}

	private duplicate(): void {
		const sel = this.sel;
		if (!sel) return;
		const { strokes } = this.selected();
		const copies = strokes.map((s) => transformStroke(s, DUPLICATE_OFFSET, DUPLICATE_OFFSET, 1, 0, 0, newId()));
		this.ctx.commit({ addStrokes: copies.map((stroke) => ({ page: sel.slot.key, stroke })) });
		this.sel = { slot: sel.slot, ids: copies.map((s) => s.id), box: boundsOf(copies) ?? sel.box };
		this.showBar();
		this.ctx.requestLive();
	}

	private recolor(tool: InkTool, color: string): void {
		this.replaceSelection((s) => (s.tool === tool ? { ...s, id: newId(), color } : s));
		this.showBar();
		this.ctx.requestLive();
	}

	clearSelection(): void {
		this.sel = null;
		this.hideBar();
		this.ctx.requestLive();
	}

	docChanged(): void {
		const sel = this.sel;
		if (!sel) return;
		const { strokes } = this.selected();
		if (!strokes.length) {
			this.clearSelection();
			return;
		}
		sel.ids = strokes.map((s) => s.id);
		sel.box = boundsOf(strokes) ?? sel.box;
		this.positionBar();
	}

	viewChanged(): void {
		this.positionBar();
		this.ctx.requestLive();
	}

	deactivate(): void {
		this.cancel();
		this.clearSelection();
	}

	// --- action bar -------------------------------------------------------

	private showBar(): void {
		if (!this.sel) return;
		this.hideBar();
		const bar = this.ctx.stage.createDiv({ cls: 'pdf-ink-selection-bar' });
		const button = (icon: string, label: string, fn: () => void) => {
			const b = bar.createEl('button', { cls: 'pdf-ink-btn clickable-icon', attr: { 'aria-label': label, type: 'button' } });
			this.ctx.icon(b, icon);
			b.addEventListener('click', (e) => {
				e.preventDefault();
				fn();
			});
		};
		const { strokes } = this.selected();
		// Recolour with the palette of whichever tool most of the selection was drawn with.
		const counts = new Map<InkTool, number>();
		for (const s of strokes) counts.set(s.tool, (counts.get(s.tool) ?? 0) + 1);
		const tool: InkTool = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'pen';
		for (const color of PALETTES[tool]) {
			const sw = bar.createEl('button', { cls: 'pdf-ink-swatch', attr: { 'aria-label': `Recolour ${color}`, type: 'button' } });
			sw.style.setProperty('--swatch', color);
			sw.addEventListener('click', (e) => {
				e.preventDefault();
				this.recolor(tool, color);
			});
		}
		button('copy', 'Duplicate', () => this.duplicate());
		button('trash-2', 'Delete', () => this.delete());
		button('check', 'Done', () => this.clearSelection());
		this.bar = bar;
		this.positionBar();
	}

	private hideBar(): void {
		this.bar?.remove();
		this.bar = null;
	}

	private positionBar(): void {
		const sel = this.sel;
		const bar = this.bar;
		if (!sel || !bar) return;
		const top = this.ctx.toStage(sel.slot, sel.box.minX, sel.box.minY);
		const bottom = this.ctx.toStage(sel.slot, sel.box.maxX, sel.box.maxY);
		const stage = this.ctx.stage;
		const bw = bar.offsetWidth || 260;
		const bh = bar.offsetHeight || 40;
		let x = (top.x + bottom.x) / 2 - bw / 2;
		let y = top.y - bh - 10;
		if (y < 6) y = bottom.y + 10;
		x = Math.max(6, Math.min(stage.clientWidth - bw - 6, x));
		y = Math.max(6, Math.min(stage.clientHeight - bh - 6, y));
		bar.style.left = `${x}px`;
		bar.style.top = `${y}px`;
	}

	// --- drawing ----------------------------------------------------------

	drawLive(L: LiveDraw): void {
		const c = L.ctx;
		if (this.mode === 'lasso' && this.slot && this.poly.length >= 4 && L.page(this.slot)) {
			const k = L.scaleOf(this.slot);
			c.beginPath();
			c.moveTo(this.poly[0], this.poly[1]);
			for (let i = 2; i < this.poly.length; i += 2) c.lineTo(this.poly[i], this.poly[i + 1]);
			c.fillStyle = 'rgba(80,120,255,0.06)';
			c.fill();
			c.setLineDash([5 / k, 4 / k]);
			c.lineWidth = 1.4 / k;
			c.strokeStyle = 'rgba(60,100,230,0.9)';
			c.stroke();
			c.setLineDash([]);
		}
		const sel = this.sel;
		if (!sel || !L.page(sel.slot)) return;
		const k = L.scaleOf(sel.slot);
		const dragging = this.mode === 'move' || this.mode === 'scale';
		const { box } = sel;
		const ox = box.minX;
		const oy = box.minY;
		const s = dragging ? this.scale : 1;
		const dx = dragging ? this.dx : 0;
		const dy = dragging ? this.dy : 0;
		if (dragging) {
			c.save();
			c.translate(dx, dy);
			c.translate(ox, oy);
			c.scale(s, s);
			c.translate(-ox, -oy);
			for (const stroke of this.selected().strokes) drawStroke(c, stroke);
			c.restore();
		}
		const x1 = ox + dx;
		const y1 = oy + dy;
		const x2 = ox + (box.maxX - ox) * s + dx;
		const y2 = oy + (box.maxY - oy) * s + dy;
		const pad = 5 / k;
		c.setLineDash([6 / k, 4 / k]);
		c.lineWidth = 1.3 / k;
		c.strokeStyle = 'rgba(60,100,230,0.95)';
		c.strokeRect(x1 - pad, y1 - pad, x2 - x1 + 2 * pad, y2 - y1 + 2 * pad);
		c.setLineDash([]);
		c.beginPath();
		c.arc(x2 + pad, y2 + pad, HANDLE_PX / k, 0, Math.PI * 2);
		c.fillStyle = '#ffffff';
		c.fill();
		c.strokeStyle = 'rgba(60,100,230,0.95)';
		c.lineWidth = 2 / k;
		c.stroke();
	}
}
