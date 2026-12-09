import { DEFAULT_CONTRAST, InkTool, LineDash, PageTemplate } from './model';

export type ToolId = InkTool | 'eraser' | 'lasso' | 'laser' | 'text';
export type EraserMode = 'stroke' | 'partial';

export const TOOL_IDS: ToolId[] = ['pen', 'pencil', 'highlighter', 'eraser', 'lasso', 'laser', 'text'];

export type Nib = 'ball' | 'fountain' | 'brush';

export const NIBS: { nib: Nib; label: string; title: string }[] = [
	{ nib: 'ball', label: 'Ball', title: 'Ballpoint pen' },
	{ nib: 'fountain', label: 'Fountain', title: 'Fountain pen: thick and thin strokes' },
	{ nib: 'brush', label: 'Brush', title: 'Brush pen: press harder for a broader line' },
];

export interface ToolStyle {
	color: string;
	/** Stroke width in PDF points. */
	width: number;
	/** Pen only: ballpoint, fountain or brush pen. */
	nib?: Nib;
	/** 0.1 … 1. Absent = opaque. */
	opacity?: number;
	/** Pen only, fountain nib: thick–thin contrast 0 … CONTRAST_MAX. Absent = DEFAULT_CONTRAST. */
	contrast?: number;
	/** Dashed or dotted line. Absent = solid. */
	dash?: LineDash;
}

export const LINE_STYLES: { dash: LineDash | undefined; label: string; mark: string }[] = [
	{ dash: undefined, label: 'Solid', mark: '' },
	{ dash: 'dash', label: 'Dashed', mark: '– –' },
	{ dash: 'dot', label: 'Dotted', mark: '···' },
];

export const OPACITY_MIN = 0.1;
export const CONTRAST_MAX = 0.95;

/** Last-used tool state; persisted in the plugin's data.json. */
export interface ToolPrefs {
	tool: ToolId;
	/** Tool to return to when toggling back from the eraser. */
	prevTool: ToolId;
	pen: ToolStyle;
	pencil: ToolStyle;
	highlighter: ToolStyle;
	/** Last colour picked with the custom colour picker, per tool. */
	customColor: Record<InkTool, string>;
	eraserMode: EraserMode;
	/** Last template used for a new page. */
	template: PageTemplate;
}

export const PALETTES: Record<InkTool, string[]> = {
	pen: ['#1e1e1e', '#2457d6', '#d62f2f', '#1f8a4c'],
	pencil: ['#3c3c3c', '#2f5fb3', '#b8403a', '#3f7d4e'],
	highlighter: ['#ffe66d', '#9bea8f', '#ffa8d2', '#9ad7ff'],
};

/** Quick width presets in PDF points (1 pt = 1/72 inch). */
export const WIDTHS: Record<InkTool, number[]> = {
	pen: [0.6, 1.2, 2.2],
	pencil: [0.8, 1.5, 2.6],
	highlighter: [8, 13, 20],
};

/** Range of the width slider, in PDF points. */
export const WIDTH_RANGE: Record<InkTool, [number, number]> = {
	pen: [0.1, 8],
	pencil: [0.2, 10],
	highlighter: [2, 40],
};

/** Slider position (0..1000) ↔ width: logarithmic, so thin widths get fine control. */
export function widthFromSlider(tool: InkTool, v: number): number {
	const [lo, hi] = WIDTH_RANGE[tool];
	const w = lo * Math.pow(hi / lo, Math.min(1000, Math.max(0, v)) / 1000);
	return w < 1 ? Math.round(w * 100) / 100 : Math.round(w * 10) / 10;
}

export function sliderFromWidth(tool: InkTool, w: number): number {
	const [lo, hi] = WIDTH_RANGE[tool];
	return Math.round((Math.log(Math.min(hi, Math.max(lo, w)) / lo) / Math.log(hi / lo)) * 1000);
}

export function formatWidth(w: number): string {
	return w < 1 ? w.toFixed(2).replace(/0$/, '') : w.toFixed(1).replace(/\.0$/, '');
}

export const TOOL_INFO: Record<ToolId, { icon: string; label: string }> = {
	pen: { icon: 'pen-line', label: 'Pen' },
	// A wooden pencil drawn for PDF Ink (registered in main.ts): Lucide's pencil looks just like its pen.
	pencil: { icon: 'pdf-ink-pencil', label: 'Pencil: tilt it to shade' },
	highlighter: { icon: 'highlighter', label: 'Highlighter' },
	eraser: { icon: 'eraser', label: 'Eraser' },
	lasso: { icon: 'lasso', label: 'Lasso: circle strokes to move, resize or recolour them' },
	laser: { icon: 'zap', label: 'Laser pointer' },
	text: { icon: 'text-cursor', label: 'Select text in the PDF' },
};

export const DEFAULT_PREFS: ToolPrefs = {
	tool: 'pen',
	prevTool: 'pen',
	pen: { color: PALETTES.pen[0], width: WIDTHS.pen[1], nib: 'ball' },
	pencil: { color: PALETTES.pencil[0], width: WIDTHS.pencil[1] },
	highlighter: { color: PALETTES.highlighter[0], width: WIDTHS.highlighter[1] },
	customColor: { pen: '#7b3fe4', pencil: '#6b4f2f', highlighter: '#ffb86b' },
	eraserMode: 'stroke',
	template: 'lined',
};

export function isInkTool(tool: ToolId): tool is InkTool {
	return tool === 'pen' || tool === 'pencil' || tool === 'highlighter';
}

/** Reads saved prefs, upgrading older formats (v0.1/v0.2 stored a size index). */
export function clonePrefs(p: Partial<ToolPrefs> | undefined): ToolPrefs {
	const d = DEFAULT_PREFS;
	const tool = (id: unknown): ToolId => (TOOL_IDS.includes(id as ToolId) ? (id as ToolId) : 'pen');
	const style = (t: InkTool): ToolStyle => {
		const raw = (p?.[t] ?? {}) as Partial<ToolStyle> & { size?: number };
		const [lo, hi] = WIDTH_RANGE[t];
		let width = typeof raw.width === 'number' && raw.width > 0 ? raw.width : d[t].width;
		if (typeof raw.width !== 'number' && typeof raw.size === 'number') {
			// v0.2 presets were pen [1.0, 1.6, 2.6] / highlighter [8, 13, 20].
			width = (t === 'highlighter' ? [8, 13, 20] : [1.0, 1.6, 2.6])[raw.size] ?? width;
		}
		const out: ToolStyle = { color: typeof raw.color === 'string' ? raw.color : d[t].color, width: Math.min(hi, Math.max(lo, width)) };
		if (t === 'pen') out.nib = raw.nib === 'fountain' || raw.nib === 'brush' ? raw.nib : 'ball';
		if (typeof raw.opacity === 'number' && raw.opacity < 1) out.opacity = Math.max(OPACITY_MIN, raw.opacity);
		if (t === 'pen' && typeof raw.contrast === 'number' && raw.contrast !== DEFAULT_CONTRAST) out.contrast = Math.min(CONTRAST_MAX, Math.max(0, raw.contrast));
		if (raw.dash === 'dash' || raw.dash === 'dot') out.dash = raw.dash;
		return out;
	};
	return {
		tool: tool(p?.tool),
		prevTool: tool(p?.prevTool),
		pen: style('pen'),
		pencil: style('pencil'),
		highlighter: style('highlighter'),
		customColor: { ...d.customColor, ...(p?.customColor ?? {}) },
		eraserMode: p?.eraserMode === 'partial' ? 'partial' : 'stroke',
		template: p?.template && ['blank', 'lined', 'grid', 'dotted'].includes(p.template) ? p.template : d.template,
	};
}
