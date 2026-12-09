import { DEFAULT_CONTRAST, InkTool } from '../model';
import {
	CONTRAST_MAX,
	EraserMode,
	formatWidth,
	isInkTool,
	Nib,
	NIBS,
	OPACITY_MIN,
	PALETTES,
	sliderFromWidth,
	TOOL_IDS,
	TOOL_INFO,
	ToolId,
	ToolPrefs,
	widthFromSlider,
	WIDTHS,
} from '../prefs';
import { drawStroke } from '../render';

export type IconFn = (el: HTMLElement, name: string) => void;

export interface StyleActions {
	setTool(tool: ToolId): void;
	setColor(color: string): void;
	/** `done` is false while a slider is being dragged. */
	setWidth(width: number, done: boolean): void;
	setNib?(nib: Nib): void;
	setEraserMode(mode: EraserMode): void;
	/** Opens the opacity / thick–thin panel under the given button. */
	openStyleMenu?(anchor: HTMLElement): void;
}

export interface StyleExtraActions {
	/** `done` is false while a slider is being dragged. */
	setOpacity(opacity: number, done: boolean): void;
	setContrast(contrast: number, done: boolean): void;
}

export function iconButton(parent: HTMLElement, icon: IconFn, name: string, label: string, onClick: () => void): HTMLButtonElement {
	const b = parent.createEl('button', { cls: 'pdf-ink-btn clickable-icon', attr: { 'aria-label': label, type: 'button' } });
	icon(b, name);
	b.addEventListener('click', (e) => {
		e.preventDefault();
		onClick();
	});
	return b;
}

/** A row of tool buttons. */
export class ToolButtons {
	private buttons = new Map<ToolId, HTMLButtonElement>();

	constructor(parent: HTMLElement, icon: IconFn, actions: Pick<StyleActions, 'setTool'>, tools: ToolId[] = TOOL_IDS) {
		for (const id of tools) {
			const info = TOOL_INFO[id];
			this.buttons.set(id, iconButton(parent, icon, info.icon, info.label, () => actions.setTool(id)));
		}
	}

	update(tool: ToolId): void {
		for (const [id, b] of this.buttons) b.toggleClass('is-active', id === tool);
	}
}

/**
 * Colour + size controls (pen/highlighter) or eraser mode, for the current tool.
 * Built once per tool and then updated in place, so an open native colour
 * picker is never torn down while you pick.
 */
export class StyleControls {
	private tool: ToolId | null = null;
	private swatches: { el: HTMLElement; color: string }[] = [];
	private customSwatch: HTMLElement | null = null;
	private customInput: HTMLInputElement | null = null;
	private sizeButtons: { el: HTMLElement; width: number }[] = [];
	private slider: HTMLInputElement | null = null;
	private widthLabel: HTMLElement | null = null;
	private modeButtons = new Map<EraserMode, HTMLElement>();
	private nibButtons = new Map<Nib, HTMLElement>();

	constructor(
		readonly el: HTMLElement,
		private readonly actions: StyleActions,
		private readonly icon: IconFn = () => {},
	) {}

	update(prefs: ToolPrefs): void {
		if (prefs.tool !== this.tool) this.build(prefs.tool);
		if (isInkTool(prefs.tool)) this.updateInk(prefs, prefs.tool);
		for (const [mode, b] of this.modeButtons) b.toggleClass('is-active', mode === prefs.eraserMode);
		for (const [nib, b] of this.nibButtons) b.toggleClass('is-active', nib === (prefs.pen.nib ?? 'ball'));
	}

	private build(tool: ToolId): void {
		const g = this.el;
		g.empty();
		this.swatches = [];
		this.sizeButtons = [];
		this.slider = null;
		this.widthLabel = null;
		this.modeButtons.clear();
		this.nibButtons.clear();
		this.customSwatch = null;
		this.customInput = null;
		this.tool = tool;

		if (tool === 'eraser') {
			const mode = (m: EraserMode, label: string, title: string) => {
				const b = g.createEl('button', { cls: 'pdf-ink-chip', text: label, attr: { type: 'button', 'aria-label': title } });
				b.addEventListener('click', (e) => {
					e.preventDefault();
					this.actions.setEraserMode(m);
				});
				this.modeButtons.set(m, b);
			};
			mode('stroke', 'Whole stroke', 'Erase whole strokes');
			mode('partial', 'Partial', 'Erase only the part you touch');
			return;
		}
		if (!isInkTool(tool)) return;

		if (tool === 'pen' && this.actions.setNib) {
			const nibs = g.createDiv({ cls: 'pdf-ink-nibs' });
			for (const { nib, label, title } of NIBS) {
				const b = nibs.createEl('button', { cls: 'pdf-ink-chip', text: label, attr: { type: 'button', 'aria-label': title } });
				b.addEventListener('click', (e) => {
					e.preventDefault();
					this.actions.setNib?.(nib);
				});
				this.nibButtons.set(nib, b);
			}
		}

		for (const color of PALETTES[tool]) {
			const sw = g.createEl('button', { cls: 'pdf-ink-swatch', attr: { 'aria-label': color, type: 'button' } });
			sw.style.setProperty('--swatch', color);
			sw.addEventListener('click', (e) => {
				e.preventDefault();
				this.actions.setColor(color);
			});
			this.swatches.push({ el: sw, color });
		}
		const wrap = g.createDiv({ cls: 'pdf-ink-swatch pdf-ink-swatch-custom', attr: { 'aria-label': 'Custom colour' } });
		const input = wrap.createEl('input', { attr: { type: 'color' } });
		input.addEventListener('input', () => this.actions.setColor(input.value));
		input.addEventListener('click', () => {
			if (!wrap.hasClass('is-active')) this.actions.setColor(input.value);
		});
		this.customSwatch = wrap;
		this.customInput = input;

		const sizes = g.createDiv({ cls: 'pdf-ink-sizes' });
		WIDTHS[tool].forEach((width, i) => {
			const b = sizes.createEl('button', {
				cls: 'pdf-ink-size',
				attr: { 'aria-label': ['Thin', 'Medium', 'Thick'][i] ?? `Size ${i + 1}`, type: 'button' },
			});
			const dot = b.createSpan({ cls: 'pdf-ink-size-dot' });
			dot.style.width = dot.style.height = `${4 + i * 4}px`;
			b.addEventListener('click', (e) => {
				e.preventDefault();
				this.actions.setWidth(width, true);
			});
			this.sizeButtons.push({ el: b, width });
		});
		// Fine control, all the way down to hair-thin lines.
		const slider = sizes.createEl('input', {
			cls: 'pdf-ink-width-slider',
			attr: { type: 'range', min: '0', max: '1000', step: '1', 'aria-label': 'Stroke width' },
		});
		slider.addEventListener('input', () => this.actions.setWidth(widthFromSlider(tool, Number(slider.value)), false));
		slider.addEventListener('change', () => this.actions.setWidth(widthFromSlider(tool, Number(slider.value)), true));
		// Keep the page from scrolling while the slider is dragged on iPad.
		slider.addEventListener('touchmove', (e) => e.stopPropagation(), { passive: true });
		this.slider = slider;
		this.widthLabel = sizes.createSpan({ cls: 'pdf-ink-width-label' });
		const openMenu = this.actions.openStyleMenu;
		if (openMenu) {
			const more: HTMLButtonElement = iconButton(sizes, this.icon, 'sliders-horizontal', 'Opacity and more', () => openMenu(more));
			more.addClass('pdf-ink-style-more');
		}
	}

	private updateInk(prefs: ToolPrefs, tool: InkTool): void {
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
		for (const { el, width } of this.sizeButtons) el.toggleClass('is-active', Math.abs(width - style.width) < 0.01);
		if (this.slider && document.activeElement !== this.slider) this.slider.value = String(sliderFromWidth(tool, style.width));
		const opacity = style.opacity ?? 1;
		this.widthLabel?.setText(`${formatWidth(style.width)} pt${opacity < 1 ? ` · ${Math.round(opacity * 100)}%` : ''}`);
	}
}

/**
 * Opacity, and the fountain pen's thick–thin, with a live preview stroke.
 * Returns an update function to call whenever the prefs change.
 */
export function buildStyleExtras(parent: HTMLElement, tool: InkTool, actions: StyleExtraActions): (prefs: ToolPrefs) => void {
	const W = 220;
	const H = 56;
	const preview = parent.createEl('canvas', { cls: 'pdf-ink-style-preview', attr: { 'aria-hidden': 'true' } });
	const d = Math.min(3, window.devicePixelRatio || 1);
	preview.width = W * d;
	preview.height = H * d;
	preview.style.width = `${W}px`;
	preview.style.height = `${H}px`;

	const row = (label: string, from: string, to: string, min: number, max: number, onChange: (v: number, done: boolean) => void) => {
		const wrap = parent.createDiv({ cls: 'pdf-ink-style-row' });
		const head = wrap.createDiv({ cls: 'pdf-ink-style-head' });
		head.createSpan({ cls: 'pdf-ink-style-label', text: label });
		const value = head.createSpan({ cls: 'pdf-ink-style-value' });
		const input = wrap.createEl('input', { cls: 'pdf-ink-style-slider', attr: { type: 'range', min: String(min), max: String(max), step: '1', 'aria-label': label } });
		const ends = wrap.createDiv({ cls: 'pdf-ink-style-ends' });
		ends.createSpan({ text: from });
		ends.createSpan({ text: to });
		input.addEventListener('input', () => onChange(Number(input.value), false));
		input.addEventListener('change', () => onChange(Number(input.value), true));
		input.addEventListener('touchmove', (e) => e.stopPropagation(), { passive: true });
		return { wrap, value, input };
	};
	const opacity = row('Opacity', 'See-through', 'Solid', Math.round(OPACITY_MIN * 100), 100, (v, done) => actions.setOpacity(v / 100, done));
	const contrast = row('Thick–thin', 'Even', 'Calligraphic', 0, Math.round(CONTRAST_MAX * 100), (v, done) => actions.setContrast(v / 100, done));

	return (prefs) => {
		const style = prefs[tool];
		const o = style.opacity ?? 1;
		const c = style.contrast ?? DEFAULT_CONTRAST;
		const fountain = tool === 'pen' && style.nib === 'fountain';
		contrast.wrap.toggleClass('is-hidden', !fountain);
		opacity.value.setText(`${Math.round(o * 100)}%`);
		contrast.value.setText(`${Math.round(c * 100)}%`);
		if (document.activeElement !== opacity.input) opacity.input.value = String(Math.round(o * 100));
		if (document.activeElement !== contrast.input) contrast.input.value = String(Math.round(c * 100));

		// A sample stroke in the current style: a loop and a wave, pressing harder in the middle.
		const g = preview.getContext('2d');
		if (!g) return;
		g.setTransform(1, 0, 0, 1, 0, 0);
		g.clearRect(0, 0, preview.width, preview.height);
		const k = 1.35; // page points → CSS px, about an iPad page at fit width
		g.setTransform(d * k, 0, 0, d * k, 0, 0);
		const pts: number[] = [];
		const n = 90;
		for (let i = 0; i <= n; i++) {
			const t = i / n;
			const a = t * Math.PI * 3.2;
			const x = 12 + t * 136 + (tool === 'highlighter' ? 0 : 7 * Math.sin(a));
			const y = H / k / 2 + (tool === 'highlighter' ? 0 : -9 * Math.cos(a) * (0.6 + 0.4 * Math.sin(t * Math.PI)));
			pts.push(x, y, 0.2 + 0.6 * Math.sin(t * Math.PI));
		}
		drawStroke(
			g,
			{
				tool,
				color: style.color,
				width: style.width,
				pts,
				nib: tool === 'pen' && style.nib !== 'ball' ? style.nib : undefined,
				contrast: fountain ? c : undefined,
				opacity: o < 1 ? o : undefined,
			},
			false,
		);
	};
}

/**
 * A small floating panel inside the editor. Closes on a tap outside it or Escape.
 */
export class Popover {
	readonly el: HTMLDivElement;
	private onOutside = (e: Event) => {
		if (!this.el.contains(e.target as Node)) this.close();
	};
	private onKey = (e: KeyboardEvent) => {
		if (e.key === 'Escape') this.close();
	};
	private closed = false;

	constructor(private readonly container: HTMLElement, cls: string, private readonly onClose?: () => void) {
		this.el = container.createDiv({ cls: `pdf-ink-popover ${cls}` });
		// Defer, so the tap that opened the popover doesn't close it.
		window.setTimeout(() => {
			if (this.closed) return;
			document.addEventListener('pointerdown', this.onOutside, true);
			document.addEventListener('touchstart', this.onOutside, true);
		}, 0);
		document.addEventListener('keydown', this.onKey, true);
	}

	/** Places the popover near a point in the container, kept inside its bounds. */
	placeAt(x: number, y: number, prefer: 'above' | 'below' = 'below'): void {
		const c = this.container;
		const w = this.el.offsetWidth;
		const h = this.el.offsetHeight;
		let left = x - w / 2;
		let top = prefer === 'above' ? y - h - 14 : y + 14;
		if (top < 6) top = y + 14;
		if (top + h > c.clientHeight - 6) top = Math.max(6, y - h - 14);
		left = Math.max(6, Math.min(c.clientWidth - w - 6, left));
		this.el.style.left = `${left}px`;
		this.el.style.top = `${Math.max(6, top)}px`;
	}

	get isOpen(): boolean {
		return !this.closed;
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		document.removeEventListener('pointerdown', this.onOutside, true);
		document.removeEventListener('touchstart', this.onOutside, true);
		document.removeEventListener('keydown', this.onKey, true);
		this.el.remove();
		this.onClose?.();
	}
}
