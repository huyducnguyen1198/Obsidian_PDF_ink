import type { InkTool, PageTemplate } from './model';

export type ToolId = InkTool | 'eraser' | 'lasso' | 'laser' | 'text';
export type EraserMode = 'stroke' | 'partial';

export const TOOL_IDS: ToolId[] = ['pen', 'highlighter', 'eraser', 'lasso', 'laser', 'text'];

export interface ToolStyle {
	color: string;
	/** Index into the tool's width presets. */
	size: number;
}

/** Last-used tool state; persisted in the plugin's data.json. */
export interface ToolPrefs {
	tool: ToolId;
	/** Tool to return to when toggling back from the eraser. */
	prevTool: ToolId;
	pen: ToolStyle;
	highlighter: ToolStyle;
	/** Last colour picked with the custom colour picker, per tool. */
	customColor: Record<InkTool, string>;
	eraserMode: EraserMode;
	/** Last template used for a new page. */
	template: PageTemplate;
}

export const PALETTES: Record<InkTool, string[]> = {
	pen: ['#1e1e1e', '#2457d6', '#d62f2f', '#1f8a4c'],
	highlighter: ['#ffe66d', '#9bea8f', '#ffa8d2', '#9ad7ff'],
};

/** Stroke widths in PDF points (1 pt = 1/72 inch). */
export const WIDTHS: Record<InkTool, number[]> = {
	pen: [1.0, 1.6, 2.6],
	highlighter: [8, 13, 20],
};

export const TOOL_INFO: Record<ToolId, { icon: string; label: string }> = {
	pen: { icon: 'pen-line', label: 'Pen' },
	highlighter: { icon: 'highlighter', label: 'Highlighter' },
	eraser: { icon: 'eraser', label: 'Eraser' },
	lasso: { icon: 'lasso', label: 'Lasso: circle strokes to move, resize or recolour them' },
	laser: { icon: 'zap', label: 'Laser pointer' },
	text: { icon: 'text-cursor', label: 'Select text in the PDF' },
};

export const DEFAULT_PREFS: ToolPrefs = {
	tool: 'pen',
	prevTool: 'pen',
	pen: { color: PALETTES.pen[0], size: 1 },
	highlighter: { color: PALETTES.highlighter[0], size: 1 },
	customColor: { pen: '#7b3fe4', highlighter: '#ffb86b' },
	eraserMode: 'stroke',
	template: 'lined',
};

export function isInkTool(tool: ToolId): tool is InkTool {
	return tool === 'pen' || tool === 'highlighter';
}

export function clonePrefs(p: Partial<ToolPrefs> | undefined): ToolPrefs {
	const d = DEFAULT_PREFS;
	const tool = (id: unknown): ToolId => (TOOL_IDS.includes(id as ToolId) ? (id as ToolId) : 'pen');
	return {
		tool: tool(p?.tool),
		prevTool: tool(p?.prevTool),
		pen: { ...d.pen, ...(p?.pen ?? {}) },
		highlighter: { ...d.highlighter, ...(p?.highlighter ?? {}) },
		customColor: { ...d.customColor, ...(p?.customColor ?? {}) },
		eraserMode: p?.eraserMode === 'partial' ? 'partial' : 'stroke',
		template: p?.template && ['blank', 'lined', 'grid', 'dotted'].includes(p.template) ? p.template : d.template,
	};
}
