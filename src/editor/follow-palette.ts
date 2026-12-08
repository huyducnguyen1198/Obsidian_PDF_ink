import type { InkTool } from '../model';
import { isInkTool, PALETTES, ToolId, ToolPrefs } from '../prefs';
import { iconButton, IconFn, ToolButtons } from './controls';

export interface FollowSettings {
	side: 'left' | 'right';
	/** Start moving when the pen is more than this many px (vertically) from the palette's centre. */
	distance: number;
	/** The palette stays between these heights, in % of the page area. */
	top: number;
	bottom: number;
}

export interface FollowActions {
	setTool(tool: ToolId): void;
	setColor(color: string): void;
	undo(): void;
	redo(): void;
	openSettings(anchor: HTMLElement): void;
}

/**
 * A slim tool strip on the edge of the page area that slides up and down to
 * stay level with the pen (while writing, and while the Pencil hovers on
 * iPads that support it). Saves reaching for the top toolbar.
 */
export class FollowPalette {
	readonly el: HTMLDivElement;
	private tools: ToolButtons;
	private colors: HTMLDivElement;
	private colorTool: InkTool | null = null;
	private swatches: { el: HTMLElement; color: string }[] = [];
	private undoBtn: HTMLButtonElement;
	private redoBtn: HTMLButtonElement;
	private top = -1;

	constructor(
		private readonly stage: HTMLElement,
		icon: IconFn,
		private readonly actions: FollowActions,
		private readonly settings: () => FollowSettings,
	) {
		this.el = stage.createDiv({ cls: 'pdf-ink-follow' });
		this.tools = new ToolButtons(this.el.createDiv({ cls: 'pdf-ink-follow-group' }), icon, actions, ['pen', 'pencil', 'highlighter', 'eraser', 'lasso']);
		this.colors = this.el.createDiv({ cls: 'pdf-ink-follow-group pdf-ink-follow-colors' });
		const edit = this.el.createDiv({ cls: 'pdf-ink-follow-group' });
		this.undoBtn = iconButton(edit, icon, 'undo-2', 'Undo', () => actions.undo());
		this.redoBtn = iconButton(edit, icon, 'redo-2', 'Redo', () => actions.redo());
		const gear: HTMLButtonElement = iconButton(edit, icon, 'settings-2', 'Follow palette settings', () => actions.openSettings(gear));
		// Taps on the strip must never reach the page underneath.
		for (const type of ['touchstart', 'pointerdown'] as const) this.el.addEventListener(type, (e) => e.stopPropagation());
	}

	setVisible(visible: boolean): void {
		this.el.toggleClass('is-visible', visible);
		if (visible) this.layout();
	}

	get visible(): boolean {
		return this.el.hasClass('is-visible');
	}

	update(prefs: ToolPrefs, canUndo: boolean, canRedo: boolean): void {
		this.tools.update(prefs.tool);
		this.undoBtn.disabled = !canUndo;
		this.redoBtn.disabled = !canRedo;
		const tool = isInkTool(prefs.tool) ? prefs.tool : null;
		if (tool !== this.colorTool) {
			this.colorTool = tool;
			this.colors.empty();
			this.swatches = [];
			for (const color of tool ? PALETTES[tool] : []) {
				const sw = this.colors.createEl('button', { cls: 'pdf-ink-swatch', attr: { 'aria-label': color, type: 'button' } });
				sw.style.setProperty('--swatch', color);
				sw.addEventListener('click', (e) => {
					e.preventDefault();
					this.actions.setColor(color);
				});
				this.swatches.push({ el: sw, color });
			}
		}
		const current = tool ? prefs[tool].color.toLowerCase() : '';
		for (const { el, color } of this.swatches) el.toggleClass('is-active', color.toLowerCase() === current);
		this.colors.toggleClass('is-hidden', !tool);
	}

	/** Puts the strip on its side and inside its limits (after resize or settings change). */
	layout(): void {
		const s = this.settings();
		this.el.toggleClass('is-left', s.side === 'left');
		this.el.toggleClass('is-right', s.side === 'right');
		this.moveTo(this.top < 0 ? this.limits().min : this.top, true);
	}

	/** The pen is at this screen height: follow it if it has moved far enough away. */
	penAt(clientY: number): void {
		if (!this.visible) return;
		const y = clientY - this.stage.getBoundingClientRect().top;
		const h = this.el.offsetHeight;
		const target = y - h / 2;
		if (Math.abs(target - this.top) < this.settings().distance) return;
		this.moveTo(target, false);
	}

	private limits(): { min: number; max: number } {
		const s = this.settings();
		const H = this.stage.clientHeight;
		const h = this.el.offsetHeight;
		const min = Math.max(4, (H * Math.min(s.top, s.bottom)) / 100);
		const max = Math.max(min, (H * Math.max(s.top, s.bottom)) / 100 - h);
		return { min, max: Math.min(max, H - h - 4) };
	}

	private moveTo(target: number, instant: boolean): void {
		const { min, max } = this.limits();
		const top = Math.round(Math.max(min, Math.min(max, target)));
		if (top === this.top) return;
		this.top = top;
		this.el.toggleClass('no-transition', instant);
		this.el.style.top = `${top}px`;
	}
}
