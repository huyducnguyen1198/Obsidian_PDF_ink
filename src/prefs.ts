import type { InkTool } from './model';

export type ToolId = InkTool | 'eraser';

export interface ToolStyle {
	color: string;
	/** Index into the tool's width presets. */
	size: number;
}

/** Last-used tool state; persisted in the plugin's data.json. */
export interface ToolPrefs {
	tool: ToolId;
	pen: ToolStyle;
	highlighter: ToolStyle;
	/** Last colour picked with the custom colour picker, per tool. */
	customColor: Record<InkTool, string>;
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

export const DEFAULT_PREFS: ToolPrefs = {
	tool: 'pen',
	pen: { color: PALETTES.pen[0], size: 1 },
	highlighter: { color: PALETTES.highlighter[0], size: 1 },
	customColor: { pen: '#7b3fe4', highlighter: '#ffb86b' },
};

export function clonePrefs(p: Partial<ToolPrefs> | undefined): ToolPrefs {
	const d = DEFAULT_PREFS;
	return {
		tool: p?.tool === 'highlighter' || p?.tool === 'eraser' ? p.tool : 'pen',
		pen: { ...d.pen, ...(p?.pen ?? {}) },
		highlighter: { ...d.highlighter, ...(p?.highlighter ?? {}) },
		customColor: { ...d.customColor, ...(p?.customColor ?? {}) },
	};
}
