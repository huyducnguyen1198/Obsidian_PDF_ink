import type { InkTool } from '../model';
import { PALETTES, ToolId, ToolPrefs, WIDTHS } from '../prefs';

export interface ToolbarActions {
	setTool(tool: ToolId): void;
	setColor(color: string): void;
	setSize(index: number): void;
	undo(): void;
	redo(): void;
	zoomOut(): void;
	zoomIn(): void;
	fitWidth(): void;
}

export type IconFn = (el: HTMLElement, name: string) => void;

const TOOLS: { id: ToolId; icon: string; label: string }[] = [
	{ id: 'pen', icon: 'pen-line', label: 'Pen' },
	{ id: 'highlighter', icon: 'highlighter', label: 'Highlighter' },
	{ id: 'eraser', icon: 'eraser', label: 'Eraser (erases whole strokes)' },
];

/** The tool bar above the pages. Pure DOM; state lives in the editor. */
export class Toolbar {
	readonly el: HTMLDivElement;
	private toolButtons = new Map<ToolId, HTMLButtonElement>();
	private styleGroup: HTMLDivElement;
	private undoBtn: HTMLButtonElement;
	private redoBtn: HTMLButtonElement;
	private statusEl: HTMLSpanElement;
	private styleTool: ToolId | null = null;
	private swatches: { el: HTMLElement; color: string }[] = [];
	private customSwatch: HTMLElement | null = null;
	private customInput: HTMLInputElement | null = null;
	private sizeButtons: HTMLElement[] = [];

	constructor(parent: HTMLElement, private readonly icon: IconFn, private readonly actions: ToolbarActions) {
		this.el = parent.createDiv({ cls: 'pdf-ink-toolbar' });

		const tools = this.el.createDiv({ cls: 'pdf-ink-group' });
		for (const t of TOOLS) {
			const b = this.button(tools, t.icon, t.label, () => actions.setTool(t.id));
			this.toolButtons.set(t.id, b);
		}

		this.styleGroup = this.el.createDiv({ cls: 'pdf-ink-group pdf-ink-style' });

		const edit = this.el.createDiv({ cls: 'pdf-ink-group' });
		this.undoBtn = this.button(edit, 'undo-2', 'Undo', () => actions.undo());
		this.redoBtn = this.button(edit, 'redo-2', 'Redo', () => actions.redo());

		const zoom = this.el.createDiv({ cls: 'pdf-ink-group' });
		this.button(zoom, 'zoom-out', 'Zoom out', () => actions.zoomOut());
		this.button(zoom, 'move-horizontal', 'Fit width', () => actions.fitWidth());
		this.button(zoom, 'zoom-in', 'Zoom in', () => actions.zoomIn());

		this.statusEl = this.el.createSpan({ cls: 'pdf-ink-status' });
	}

	private button(parent: HTMLElement, icon: string, label: string, onClick: () => void): HTMLButtonElement {
		const b = parent.createEl('button', { cls: 'pdf-ink-btn clickable-icon', attr: { 'aria-label': label, type: 'button' } });
		this.icon(b, icon);
		b.addEventListener('click', (e) => {
			e.preventDefault();
			onClick();
		});
		return b;
	}

	update(prefs: ToolPrefs, canUndo: boolean, canRedo: boolean): void {
		for (const [id, b] of this.toolButtons) b.toggleClass('is-active', id === prefs.tool);
		this.undoBtn.disabled = !canUndo;
		this.redoBtn.disabled = !canRedo;
		if (prefs.tool !== this.styleTool) this.buildStyle(prefs);
		this.updateStyle(prefs);
	}

	setStatus(text: string, title = ''): void {
		this.statusEl.setText(text);
		this.statusEl.setAttr('title', title);
	}

	/**
	 * Colour + size controls for the current tool. Built once per tool and then
	 * updated in place, so an open native colour picker is never torn down.
	 */
	private buildStyle(prefs: ToolPrefs): void {
		const g = this.styleGroup;
		g.empty();
		this.swatches = [];
		this.sizeButtons = [];
		this.customSwatch = null;
		this.customInput = null;
		this.styleTool = prefs.tool;
		if (prefs.tool === 'eraser') return;
		const tool: InkTool = prefs.tool;

		for (const color of PALETTES[tool]) {
			const sw = g.createEl('button', { cls: 'pdf-ink-swatch', attr: { 'aria-label': color, type: 'button' } });
			sw.style.setProperty('--swatch', color);
			sw.addEventListener('click', () => this.actions.setColor(color));
			this.swatches.push({ el: sw, color });
		}

		// Custom colour: a swatch with the native colour picker laid over it.
		const wrap = g.createDiv({ cls: 'pdf-ink-swatch pdf-ink-swatch-custom', attr: { 'aria-label': 'Custom colour' } });
		const input = wrap.createEl('input', { attr: { type: 'color' } });
		input.addEventListener('input', () => this.actions.setColor(input.value));
		input.addEventListener('click', () => {
			// First tap selects the last custom colour; the picker opens as well.
			if (!wrap.hasClass('is-active')) this.actions.setColor(input.value);
		});
		this.customSwatch = wrap;
		this.customInput = input;

		const sizes = g.createDiv({ cls: 'pdf-ink-sizes' });
		WIDTHS[tool].forEach((_, i) => {
			const b = sizes.createEl('button', {
				cls: 'pdf-ink-size',
				attr: { 'aria-label': ['Thin', 'Medium', 'Thick'][i] ?? `Size ${i + 1}`, type: 'button' },
			});
			const dot = b.createSpan({ cls: 'pdf-ink-size-dot' });
			dot.style.width = dot.style.height = `${4 + i * 4}px`;
			b.addEventListener('click', () => this.actions.setSize(i));
			this.sizeButtons.push(b);
		});
	}

	private updateStyle(prefs: ToolPrefs): void {
		if (prefs.tool === 'eraser') return;
		const tool: InkTool = prefs.tool;
		const style = prefs[tool];
		const current = style.color.toLowerCase();
		let inPalette = false;
		for (const { el, color } of this.swatches) {
			const on = color.toLowerCase() === current;
			el.toggleClass('is-active', on);
			inPalette ||= on;
		}
		const custom = inPalette ? prefs.customColor[tool] : style.color;
		if (this.customSwatch && this.customInput) {
			this.customSwatch.style.setProperty('--swatch', custom);
			this.customSwatch.toggleClass('is-active', !inPalette);
			if (this.customInput.value.toLowerCase() !== custom.toLowerCase()) this.customInput.value = custom;
		}
		this.sizeButtons.forEach((b, i) => b.toggleClass('is-active', i === style.size));
	}
}
