import type { InkTool } from '../model';
import { isInkTool, PALETTES, ToolId, ToolPrefs } from '../prefs';
import { iconButton, IconFn, ToolButtons } from './controls';

export interface PenPaletteSettings {
	/** 'right' = at 2 o'clock from the pen tip (right hand), 'left' = at 10 o'clock. */
	side: 'left' | 'right';
	/** Gap between the pen tip and the palette's nearest corner, in px. */
	gap: number;
}

export interface PenPaletteActions {
	/** `anchor` is the button tapped (tapping the current pen again opens its settings). */
	setTool(tool: ToolId, anchor?: HTMLElement): void;
	setColor(color: string): void;
	undo(): void;
	openSettings(anchor: HTMLElement): void;
}

/** Hovering this soon after the Pencil last touched the page still counts as writing (ms). */
const WRITING_MS = 700;
/** Out of hover range this long and the palette fades away (ms). */
const HIDE_AFTER_MS = 450;
/** The palette glides after the pen with this time constant instead of jumping (ms). */
const GLIDE_MS = 110;
/** Pen moves within a line (letters going up and down) don't move it vertically (px). */
const LINE_SLACK_PX = 26;
/** Hovering this far above the line you were writing on means you're reaching up for the palette (px). */
const REACH_UP_PX = 22;
/** Kept this far inside the page area (px). */
const MARGIN = 6;

const COS30 = Math.cos(Math.PI / 6);
const SIN30 = 0.5;

/**
 * The pen palette: tools and colours floating at 2 o'clock from the pen tip.
 *
 * Web pages can't tell how high the Pencil is above the glass, only whether it is
 * touching, hovering (iPads with Pencil hover, within about a centimetre) or gone.
 * So it behaves like this:
 * - writing, or hovering just after writing: it glides along with the pen;
 * - hovering without writing, or reaching up towards it: it stands still, to be tapped;
 * - Pencil lifted out of hover range: it fades away, and comes back at the pen.
 * On iPads without hover it follows while you write and otherwise stays put.
 */
export class PenPalette {
	readonly el: HTMLDivElement;
	private readonly body: HTMLDivElement;
	private readonly tools: ToolButtons;
	private readonly colors: HTMLDivElement;
	private colorTool: InkTool | null | undefined = undefined;
	private swatches: { el: HTMLElement; color: string }[] = [];
	private readonly undoBtn: HTMLButtonElement;

	private enabled = false;
	private shown = false;
	/** Seen the Pencil hover at least once (so leaving hover range means something). */
	private hoverSeen = false;
	private lastInkAt = -Infinity;
	private hideTimer = 0;
	private frame = 0;
	private lastFrameAt = 0;
	/** Last pen point (stage px) and the line height the palette is aimed at. */
	private pen: { x: number; y: number } | null = null;
	private lineY = NaN;
	private pos = { x: 0, y: 0 };
	private target = { x: 0, y: 0 };
	/** Which side of the pen it sits on right now (flips near the edges). */
	private east = true;
	private north = true;

	constructor(
		private readonly stage: HTMLElement,
		icon: IconFn,
		private readonly actions: PenPaletteActions,
		private readonly settings: () => PenPaletteSettings,
	) {
		this.el = stage.createDiv({ cls: 'pdf-ink-pen-palette' });
		this.body = this.el.createDiv({ cls: 'pdf-ink-pen-palette-body' });
		this.tools = new ToolButtons(this.body.createDiv({ cls: 'pdf-ink-pen-palette-row' }), icon, { setTool: (t, b) => actions.setTool(t, b) }, ['pen', 'pencil', 'highlighter', 'eraser', 'lasso']);
		const second = this.body.createDiv({ cls: 'pdf-ink-pen-palette-row' });
		this.colors = second.createDiv({ cls: 'pdf-ink-pen-palette-colors' });
		this.undoBtn = iconButton(second, icon, 'undo-2', 'Undo', () => actions.undo());
		const gear: HTMLButtonElement = iconButton(this.body, icon, 'settings-2', 'Pen palette settings', () => actions.openSettings(gear));
		gear.addClass('pdf-ink-pen-palette-gear');
		// Taps on the palette never reach the page underneath.
		for (const type of ['touchstart', 'pointerdown'] as const) this.el.addEventListener(type, (e) => e.stopPropagation());
	}

	setEnabled(on: boolean): void {
		this.enabled = on;
		if (!on) this.hide();
		else if (this.pen) this.showAt(this.pen.x, this.pen.y);
	}

	get visible(): boolean {
		return this.shown;
	}

	update(prefs: ToolPrefs, canUndo: boolean): void {
		this.tools.update(prefs.tool);
		this.undoBtn.disabled = !canUndo;
		const tool = isInkTool(prefs.tool) ? prefs.tool : null;
		if (tool !== this.colorTool) {
			this.colorTool = tool;
			this.colors.empty();
			this.swatches = [];
			for (const color of tool ? PALETTES[tool] : []) {
				const sw = this.colors.createEl('button', { cls: 'pdf-ink-paint', attr: { 'aria-label': color, type: 'button' } });
				sw.style.setProperty('--swatch', color);
				sw.addEventListener('click', (e) => {
					e.preventDefault();
					this.actions.setColor(color);
				});
				this.swatches.push({ el: sw, color });
			}
			if (this.shown && this.pen) this.aim(this.pen.x, this.pen.y, true);
		}
		const current = tool ? prefs[tool].color.toLowerCase() : '';
		for (const { el, color } of this.swatches) el.toggleClass('is-active', color.toLowerCase() === current);
	}

	/** The pen is writing here (touching the page). */
	penAt(clientX: number, clientY: number): void {
		if (!this.enabled) return;
		this.lastInkAt = performance.now();
		window.clearTimeout(this.hideTimer);
		const { x, y } = this.toStage(clientX, clientY);
		if (!this.shown) this.showAt(x, y);
		else this.aim(x, y, false);
	}

	/** The Pencil hovers here, not touching (iPads with Pencil hover). */
	hoverAt(clientX: number, clientY: number, overPalette: boolean): void {
		if (!this.enabled) return;
		this.hoverSeen = true;
		window.clearTimeout(this.hideTimer);
		const { x, y } = this.toStage(clientX, clientY);
		if (!this.shown) {
			// Back in range: appear by the pen, standing still.
			this.showAt(x, y);
			return;
		}
		if (overPalette) return;
		const writing = performance.now() - this.lastInkAt < WRITING_MS;
		// Rising above the line you were on, towards the palette: you're reaching for it.
		const reaching = Number.isFinite(this.lineY) && y < this.lineY - REACH_UP_PX;
		if (writing && !reaching) this.aim(x, y, false);
	}

	/** The Pencil left hover range (or the page area). */
	hoverEnd(): void {
		if (!this.enabled || !this.hoverSeen) return;
		window.clearTimeout(this.hideTimer);
		this.hideTimer = window.setTimeout(() => this.hide(), HIDE_AFTER_MS);
	}

	/** Size or settings changed: re-place it next to the pen. */
	layout(): void {
		if (this.shown && this.pen) this.aim(this.pen.x, this.pen.y, true);
	}

	private toStage(clientX: number, clientY: number): { x: number; y: number } {
		const r = this.stage.getBoundingClientRect();
		return { x: clientX - r.left, y: clientY - r.top };
	}

	private showAt(x: number, y: number): void {
		this.shown = true;
		this.el.addClass('is-shown');
		this.lineY = NaN;
		this.aim(x, y, true);
	}

	private hide(): void {
		window.clearTimeout(this.hideTimer);
		this.shown = false;
		this.el.removeClass('is-shown');
	}

	/**
	 * Points the palette at a pen position: its nearest corner sits `gap` px from the tip
	 * at 2 o'clock (or 10), flipping sides near the edges of the page area.
	 */
	private aim(x: number, y: number, jump: boolean): void {
		this.pen = { x, y };
		// Stay on the line: letters going up and down don't move it.
		if (jump || !Number.isFinite(this.lineY) || Math.abs(y - this.lineY) > LINE_SLACK_PX) this.lineY = y;
		const { side, gap } = this.settings();
		const w = this.el.offsetWidth;
		const h = this.el.offsetHeight;
		const W = this.stage.clientWidth;
		const H = this.stage.clientHeight;
		const dx = gap * COS30;
		const dy = gap * SIN30;
		const fitsEast = x + dx + w <= W - MARGIN;
		const fitsWest = x - dx - w >= MARGIN;
		const fitsNorth = this.lineY - dy - h >= MARGIN;
		if (jump) {
			this.east = side === 'right' ? fitsEast || !fitsWest : !fitsWest && fitsEast;
			this.north = fitsNorth;
		} else {
			// Flip only when the current side no longer fits (no flip-flopping).
			if (this.east && !fitsEast && fitsWest) this.east = false;
			else if (!this.east && !fitsWest && fitsEast) this.east = true;
			else if (side === 'right' && !this.east && fitsEast) this.east = true;
			else if (side === 'left' && this.east && fitsWest) this.east = false;
			this.north = fitsNorth || (this.north && this.lineY - dy - h >= 0);
		}
		const left = this.east ? x + dx : x - dx - w;
		const top = this.north ? this.lineY - dy - h : this.lineY + dy;
		this.target = {
			x: Math.round(Math.max(MARGIN, Math.min(W - w - MARGIN, left))),
			y: Math.round(Math.max(MARGIN, Math.min(H - h - MARGIN, top))),
		};
		this.el.toggleClass('is-east', this.east);
		this.el.toggleClass('is-north', this.north);
		if (jump) {
			this.pos = { ...this.target };
			this.place();
		} else if (!this.frame) {
			this.lastFrameAt = performance.now();
			this.frame = requestAnimationFrame((t) => this.glide(t));
		}
	}

	private glide(now: number): void {
		this.frame = 0;
		const dt = Math.max(1, Math.min(64, now - this.lastFrameAt));
		this.lastFrameAt = now;
		const k = 1 - Math.exp(-dt / GLIDE_MS);
		this.pos.x += (this.target.x - this.pos.x) * k;
		this.pos.y += (this.target.y - this.pos.y) * k;
		if (Math.abs(this.target.x - this.pos.x) < 0.3 && Math.abs(this.target.y - this.pos.y) < 0.3) this.pos = { ...this.target };
		this.place();
		if (this.pos.x !== this.target.x || this.pos.y !== this.target.y) this.frame = requestAnimationFrame((t) => this.glide(t));
	}

	private place(): void {
		this.el.style.transform = `translate3d(${Math.round(this.pos.x * 2) / 2}px, ${Math.round(this.pos.y * 2) / 2}px, 0)`;
	}

	destroy(): void {
		window.clearTimeout(this.hideTimer);
		if (this.frame) cancelAnimationFrame(this.frame);
	}
}
