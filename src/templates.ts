import type { PageTemplate } from './model';

/** What to draw on an inserted page, in page units (PDF points, y down). */
export interface TemplateMarks {
	lines: [number, number, number, number][];
	dots: [number, number][];
	color: string;
	lineWidth: number;
	dotRadius: number;
}

export const TEMPLATE_LABELS: Record<PageTemplate, string> = {
	blank: 'Blank',
	lined: 'Lined',
	grid: 'Grid',
	dotted: 'Dotted',
};

/** Shared by the screen renderer and PDF export so both look the same. */
export function templateMarks(template: PageTemplate, w: number, h: number): TemplateMarks {
	const marks: TemplateMarks = { lines: [], dots: [], color: '#c9d6ee', lineWidth: 0.6, dotRadius: 0.9 };
	if (template === 'lined') {
		for (let y = 72; y <= h - 36; y += 28) marks.lines.push([36, y, w - 36, y]);
	} else if (template === 'grid') {
		marks.color = '#dde2ea';
		marks.lineWidth = 0.5;
		const step = 20;
		const x0 = (w % step) / 2;
		const y0 = (h % step) / 2;
		for (let x = x0; x <= w; x += step) marks.lines.push([x, 0, x, h]);
		for (let y = y0; y <= h; y += step) marks.lines.push([0, y, w, y]);
	} else if (template === 'dotted') {
		marks.color = '#b4bac4';
		const step = 20;
		const x0 = (w % step) / 2 + step / 2;
		const y0 = (h % step) / 2 + step / 2;
		for (let y = y0; y < h; y += step) for (let x = x0; x < w; x += step) marks.dots.push([x, y]);
	}
	return marks;
}

/** Draws a template; the context's transform must map page units to pixels. */
export function drawTemplate(ctx: CanvasRenderingContext2D, template: PageTemplate, w: number, h: number): void {
	ctx.fillStyle = '#ffffff';
	ctx.fillRect(0, 0, w, h);
	const m = templateMarks(template, w, h);
	if (m.lines.length) {
		ctx.strokeStyle = m.color;
		ctx.lineWidth = m.lineWidth;
		ctx.beginPath();
		for (const [x1, y1, x2, y2] of m.lines) {
			ctx.moveTo(x1, y1);
			ctx.lineTo(x2, y2);
		}
		ctx.stroke();
	}
	if (m.dots.length) {
		ctx.fillStyle = m.color;
		ctx.beginPath();
		for (const [x, y] of m.dots) {
			ctx.moveTo(x + m.dotRadius, y);
			ctx.arc(x, y, m.dotRadius, 0, Math.PI * 2);
		}
		ctx.fill();
	}
}
