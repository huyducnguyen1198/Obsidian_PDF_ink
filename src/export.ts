import {
	appendBezierCurve,
	closePath,
	concatTransformationMatrix,
	fill,
	LineCapStyle,
	LineJoinStyle,
	lineTo,
	moveTo,
	PDFDocument,
	PDFOperator,
	PDFPage,
	popGraphicsState,
	pushGraphicsState,
	setFillingRgbColor,
	setGraphicsState,
	setDashPattern,
	setLineCap,
	setLineJoin,
	setLineWidth,
	setStrokingRgbColor,
	stroke,
} from 'pdf-lib';
import type { InkStroke } from './model';
import type { PageEntry } from './pages';
import { centerline, dashPattern, inkShape, isOutlined, pencilAlpha, traceOutline, tracePolyline } from './render';
import { templateMarks } from './templates';

export interface ExportInput {
	pdfBytes: ArrayBuffer;
	/** Page sequence (PDF pages + inserted pages), as shown in the editor. */
	order: readonly PageEntry[];
	strokesOn(key: string): readonly InkStroke[];
	/** pdf.js `getViewport({ scale: 1 }).transform` for a PDF page (user space → page units). */
	pageTransform(pdfIndex: number): Promise<number[]>;
}

type Matrix = [number, number, number, number, number, number];

function invert([a, b, c, d, e, f]: number[]): Matrix {
	const det = a * d - b * c;
	return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

function rgb(hex: string): [number, number, number] {
	const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
	if (!m) return [0, 0, 0];
	const n = parseInt(m[1], 16);
	return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Collects path operators, turning quadratic curves into PDF cubic curves. */
class PathOps {
	readonly ops: PDFOperator[] = [];
	private x = 0;
	private y = 0;
	move = (x: number, y: number) => {
		this.ops.push(moveTo(x, y));
		this.x = x;
		this.y = y;
	};
	line = (x: number, y: number) => {
		this.ops.push(lineTo(x, y));
		this.x = x;
		this.y = y;
	};
	quad = (cx: number, cy: number, x: number, y: number) => {
		const k = 2 / 3;
		this.ops.push(appendBezierCurve(this.x + k * (cx - this.x), this.y + k * (cy - this.y), x + k * (cx - x), y + k * (cy - y), x, y));
		this.x = x;
		this.y = y;
	};
	circle(cx: number, cy: number, r: number): void {
		const k = 0.5523 * r;
		this.move(cx + r, cy);
		this.ops.push(appendBezierCurve(cx + r, cy + k, cx + k, cy + r, cx, cy + r));
		this.ops.push(appendBezierCurve(cx - k, cy + r, cx - r, cy + k, cx - r, cy));
		this.ops.push(appendBezierCurve(cx - r, cy - k, cx - k, cy - r, cx, cy - r));
		this.ops.push(appendBezierCurve(cx + k, cy - r, cx + r, cy - k, cx + r, cy));
		this.x = cx + r;
		this.y = cy;
	}
}

function strokeOps(s: InkStroke): PDFOperator[] {
	const [r, g, b] = rgb(s.color);
	const path = new PathOps();
	if (isOutlined(s)) {
		// One fill for all parts (the fountain nib's sweep is many overlapping pieces).
		const { polygons, smooth } = inkShape(s);
		const ops: PDFOperator[] = [];
		for (const outline of polygons) {
			if (outline.length === 0) continue;
			const part = new PathOps();
			if (outline.length < 3) part.circle(outline[0][0], outline[0][1], s.width / 2);
			else if (smooth) traceOutline(outline, part.move, part.line, part.quad);
			else {
				part.move(outline[0][0], outline[0][1]);
				for (let i = 1; i < outline.length; i++) part.line(outline[i][0], outline[i][1]);
			}
			ops.push(...part.ops, closePath());
		}
		return ops.length ? [setFillingRgbColor(r, g, b), ...ops, fill()] : [];
	}
	tracePolyline(centerline(s), path.move, path.line, path.quad, !s.shape);
	const dash = dashPattern(s);
	return [
		setStrokingRgbColor(r, g, b),
		setLineWidth(s.width),
		setLineCap(LineCapStyle.Round),
		setLineJoin(LineJoinStyle.Round),
		setDashPattern(dash ?? [], 0),
		...path.ops,
		stroke(),
	];
}

export function templateOps(template: Parameters<typeof templateMarks>[0], w: number, h: number): PDFOperator[] {
	const m = templateMarks(template, w, h);
	const [r, g, b] = rgb(m.color);
	const ops: PDFOperator[] = [];
	if (m.lines.length) {
		ops.push(setStrokingRgbColor(r, g, b), setLineWidth(m.lineWidth));
		for (const [x1, y1, x2, y2] of m.lines) ops.push(moveTo(x1, y1), lineTo(x2, y2));
		ops.push(stroke());
	}
	if (m.dots.length) {
		const path = new PathOps();
		for (const [x, y] of m.dots) path.circle(x, y, m.dotRadius);
		ops.push(setFillingRgbColor(r, g, b), ...path.ops, fill());
	}
	return ops;
}

/** Keeps the page's own content from leaking graphics state into our drawing. */
function isolateExistingContent(doc: PDFDocument, page: PDFPage): void {
	const start = doc.context.register(doc.context.contentStream([pushGraphicsState()]));
	const end = doc.context.register(doc.context.contentStream([popGraphicsState()]));
	page.node.wrapContentStreams(start, end);
}

/**
 * Returns a copy of the PDF with the ink drawn in as vector graphics and the
 * inserted pages added. The original file is not touched.
 */
export async function exportAnnotatedPdf(input: ExportInput): Promise<Uint8Array> {
	const doc = await PDFDocument.load(input.pdfBytes, { ignoreEncryption: true, updateMetadata: false });
	const multiply = doc.context.register(doc.context.obj({ Type: 'ExtGState', BM: 'Multiply' }));
	let index = 0;
	for (const entry of input.order) {
		let page: PDFPage;
		let matrix: Matrix;
		if (entry.kind === 'inserted') {
			page = doc.insertPage(index, [entry.page.w, entry.page.h]);
			matrix = [1, 0, 0, -1, 0, entry.page.h]; // page units (y down) → PDF user space
		} else {
			page = doc.getPage(index);
			matrix = invert(await input.pageTransform(entry.pdfIndex));
		}
		index++;
		const strokes = input.strokesOn(entry.key);
		if (entry.kind === 'pdf' && !strokes.length) continue;
		if (entry.kind === 'pdf') isolateExistingContent(doc, page);

		const ops: PDFOperator[] = [pushGraphicsState(), concatTransformationMatrix(...matrix)];
		if (entry.kind === 'inserted') ops.push(...templateOps(entry.page.template, entry.page.w, entry.page.h));
		// Graphics states for blend mode and opacity, one per combination used on this page.
		const states = new Map<string, ReturnType<typeof page.node.newExtGState>>();
		const stateFor = (multiplyBlend: boolean, alpha: number) => {
			const key = `${multiplyBlend ? 'M' : 'N'}${Math.round(alpha * 100)}`;
			let name = states.get(key);
			if (!name) {
				const dict = multiplyBlend ? { Type: 'ExtGState', BM: 'Multiply', ca: alpha, CA: alpha } : { Type: 'ExtGState', ca: alpha, CA: alpha };
				const ref = multiplyBlend && alpha >= 1 ? multiply : doc.context.register(doc.context.obj(dict));
				name = page.node.newExtGState(multiplyBlend && alpha >= 1 ? 'PdfInkMultiply' : `PdfInk${key}`, ref);
				states.set(key, name);
			}
			return name;
		};
		const paint = (s: InkStroke, multiplyBlend: boolean, alpha: number) => {
			alpha = Math.round(alpha * 20) / 20;
			if (!multiplyBlend && alpha >= 1) ops.push(...strokeOps(s));
			else ops.push(pushGraphicsState(), setGraphicsState(stateFor(multiplyBlend, alpha)), ...strokeOps(s), popGraphicsState());
		};
		// Highlighters first, multiplied, so they sit under the handwriting.
		for (const s of strokes) if (s.tool === 'highlighter') paint(s, true, s.opacity ?? 1);
		// Pencil: same opacity as on screen (the grain itself isn't exported).
		for (const s of strokes) if (s.tool !== 'highlighter') paint(s, false, (s.tool === 'pencil' ? pencilAlpha(s) : 1) * (s.opacity ?? 1));
		ops.push(popGraphicsState());
		page.pushOperators(...ops);
	}
	return doc.save();
}

/** "Folder/Lecture.pdf" → "Folder/Lecture (annotated).pdf", avoiding existing names. */
export function annotatedPathFor(pdfPath: string, exists: (path: string) => boolean): string {
	const base = pdfPath.replace(/\.pdf$/i, '');
	for (let i = 1; ; i++) {
		const candidate = `${base} (annotated${i > 1 ? ` ${i}` : ''}).pdf`;
		if (!exists(candidate)) return candidate;
	}
}
