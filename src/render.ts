import { getStroke, StrokeOptions } from 'perfect-freehand';
import type { InkStroke } from './model';

/** Anything drawable: a saved stroke or the one being drawn right now. */
export type DrawableStroke = Pick<InkStroke, 'tool' | 'color' | 'width' | 'pts'>;

const PEN_OPTIONS: StrokeOptions = {
	thinning: 0.55,
	smoothing: 0.5,
	streamline: 0.3,
	simulatePressure: false,
	start: { cap: true, taper: 0 },
	end: { cap: true, taper: 0 },
};

const pathCache = new WeakMap<object, Path2D>();

function toPointArray(pts: number[]): number[][] {
	const out: number[][] = [];
	for (let i = 0; i + 2 < pts.length; i += 3) out.push([pts[i], pts[i + 1], pts[i + 2]]);
	return out;
}

/** Variable-width outline (pressure) → closed, smoothed path. */
function penPath(stroke: DrawableStroke, complete: boolean): Path2D {
	const outline = getStroke(toPointArray(stroke.pts), { ...PEN_OPTIONS, size: stroke.width, last: complete });
	const path = new Path2D();
	const n = outline.length;
	if (n === 0) return path;
	if (n < 3) {
		path.arc(outline[0][0], outline[0][1], stroke.width / 2, 0, Math.PI * 2);
		return path;
	}
	path.moveTo(outline[0][0], outline[0][1]);
	for (let i = 1; i < n - 1; i++) {
		const [x0, y0] = outline[i];
		const [x1, y1] = outline[i + 1];
		path.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
	}
	path.lineTo(outline[n - 1][0], outline[n - 1][1]);
	path.closePath();
	return path;
}

/** Constant-width centre line, smoothed through the midpoints. */
function highlighterPath(stroke: DrawableStroke): Path2D {
	const p = stroke.pts;
	const path = new Path2D();
	if (p.length < 3) return path;
	path.moveTo(p[0], p[1]);
	if (p.length < 6) {
		path.lineTo(p[0] + 0.01, p[1]); // a dot: lets the round cap show
		return path;
	}
	for (let i = 3; i + 5 < p.length; i += 3) {
		path.quadraticCurveTo(p[i], p[i + 1], (p[i] + p[i + 3]) / 2, (p[i + 1] + p[i + 4]) / 2);
	}
	path.lineTo(p[p.length - 3], p[p.length - 2]);
	return path;
}

function pathFor(stroke: DrawableStroke, complete: boolean): Path2D {
	if (!complete) return stroke.tool === 'highlighter' ? highlighterPath(stroke) : penPath(stroke, false);
	let path = pathCache.get(stroke);
	if (!path) {
		path = stroke.tool === 'highlighter' ? highlighterPath(stroke) : penPath(stroke, true);
		pathCache.set(stroke, path);
	}
	return path;
}

/**
 * Draws one stroke. The context's transform must map PDF points to canvas pixels.
 * `complete` = the stroke is finished (its path is cached).
 */
export function drawStroke(ctx: CanvasRenderingContext2D, stroke: DrawableStroke, complete = true): void {
	const path = pathFor(stroke, complete);
	if (stroke.tool === 'highlighter') {
		ctx.strokeStyle = stroke.color;
		ctx.lineWidth = stroke.width;
		ctx.lineCap = 'round';
		ctx.lineJoin = 'round';
		ctx.stroke(path);
	} else {
		ctx.fillStyle = stroke.color;
		ctx.fill(path);
	}
}

/** Draws a page's strokes: highlighters first so they sit under the handwriting. */
export function drawStrokes(ctx: CanvasRenderingContext2D, strokes: readonly InkStroke[]): void {
	for (const s of strokes) if (s.tool === 'highlighter') drawStroke(ctx, s);
	for (const s of strokes) if (s.tool !== 'highlighter') drawStroke(ctx, s);
}
