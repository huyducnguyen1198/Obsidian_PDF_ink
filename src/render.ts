import { getStroke, StrokeOptions } from 'perfect-freehand';
import type { InkStroke } from './model';

/** Anything drawable: a saved stroke or the one being drawn right now. */
export type DrawableStroke = Pick<InkStroke, 'tool' | 'color' | 'width' | 'pts' | 'shape' | 'nib' | 'nibAngle' | 'tilt'>;

const PEN_OPTIONS: StrokeOptions = {
	thinning: 0.55,
	smoothing: 0.5,
	streamline: 0.3,
	simulatePressure: false,
	start: { cap: true, taper: 0 },
	end: { cap: true, taper: 0 },
};

const pathCache = new WeakMap<object, Path2D>();

function toPointArray(pts: readonly number[]): number[][] {
	const out: number[][] = [];
	for (let i = 0; i + 2 < pts.length; i += 3) out.push([pts[i], pts[i + 1], pts[i + 2]]);
	return out;
}

/** Strokes drawn as a filled, pressure-sensitive outline (pen and pencil handwriting). */
export function isOutlined(stroke: DrawableStroke): boolean {
	return (stroke.tool === 'pen' || stroke.tool === 'pencil') && !stroke.shape;
}

/** Fountain pen nib held at 45°: thin when moving along the nib edge, thick across it. */
const NIB_ANGLE = -Math.PI / 4;

const FOUNTAIN_OPTIONS: StrokeOptions = {
	thinning: 1,
	smoothing: 0.6,
	streamline: 0.35,
	simulatePressure: false,
	easing: (t) => t,
};

/** Turns direction + pressure into a per-point width for the fountain nib. */
function fountainPoints(pts: readonly number[], nibAngle = NIB_ANGLE): number[][] {
	const n = Math.floor(pts.length / 3);
	const out: number[][] = [];
	for (let i = 0; i < n; i++) {
		// Direction over a small window, so jitter doesn't flicker the width.
		const a = Math.max(0, i - 2);
		const b = Math.min(n - 1, i + 2);
		const dx = pts[b * 3] - pts[a * 3];
		const dy = pts[b * 3 + 1] - pts[a * 3 + 1];
		const across = dx === 0 && dy === 0 ? 0.6 : Math.abs(Math.sin(Math.atan2(dy, dx) - nibAngle));
		const pressure = pts[i * 3 + 2];
		out.push([pts[i * 3], pts[i * 3 + 1], 0.5 * (0.2 + 0.8 * across) * (0.7 + 0.6 * pressure)]);
	}
	return out;
}

const PENCIL_OPTIONS: StrokeOptions = {
	thinning: 1,
	smoothing: 0.65,
	streamline: 0.3,
	simulatePressure: false,
	easing: (t) => t,
};

/** How upright the Pencil was at point i (1 = straight up; missing data = upright). */
function tiltAt(stroke: DrawableStroke, i: number, n: number): number {
	const t = stroke.tilt;
	if (!t?.length) return 1;
	if (t.length === n) return t[i];
	return t.reduce((a, b) => a + b, 0) / t.length;
}

/** Pencil: pressure and tilt set the width (tilted over = up to 3.5× wider, for shading). */
function pencilPoints(stroke: DrawableStroke): number[][] {
	const pts = stroke.pts;
	const n = Math.floor(pts.length / 3);
	const out: number[][] = [];
	for (let i = 0; i < n; i++) {
		const upright = tiltAt(stroke, i, n);
		out.push([pts[i * 3], pts[i * 3 + 1], 0.5 * (0.75 + 0.5 * pts[i * 3 + 2]) * (1 + 2.5 * (1 - upright))]);
	}
	return out;
}

/** Pencil opacity: darker held upright, lighter when shading on its side. */
export function pencilAlpha(stroke: DrawableStroke): number {
	const n = Math.floor(stroke.pts.length / 3);
	let sum = 0;
	for (let i = 0; i < n; i++) sum += tiltAt(stroke, i, n);
	return 0.5 + 0.38 * (n ? sum / n : 1);
}

/** Outline polygon of a pen or pencil stroke (shared with PDF export). */
export function penOutline(stroke: DrawableStroke, complete = true): number[][] {
	if (stroke.tool === 'pencil') {
		return getStroke(pencilPoints(stroke), {
			...PENCIL_OPTIONS,
			size: stroke.width,
			last: complete,
			start: { cap: true, taper: stroke.width * 1.5 },
			end: { cap: true, taper: complete ? stroke.width * 2 : 0 },
		});
	}
	if (stroke.nib === 'fountain') {
		return getStroke(fountainPoints(stroke.pts, stroke.nibAngle), {
			...FOUNTAIN_OPTIONS,
			size: stroke.width,
			last: complete,
			start: { cap: true, taper: stroke.width * 3 },
			end: { cap: true, taper: complete ? stroke.width * 5 : 0 },
		});
	}
	return getStroke(toPointArray(stroke.pts), { ...PEN_OPTIONS, size: stroke.width, last: complete });
}

/**
 * Smooth path segments for a polyline: quadratic curves through midpoints.
 * Calls moveTo/lineTo/quadTo on any path-like target (canvas Path2D, PDF writer).
 */
export function tracePolyline(
	pts: readonly number[],
	moveTo: (x: number, y: number) => void,
	lineTo: (x: number, y: number) => void,
	quadTo: (cx: number, cy: number, x: number, y: number) => void,
	smooth: boolean,
): void {
	if (pts.length < 3) return;
	moveTo(pts[0], pts[1]);
	if (pts.length < 6) {
		lineTo(pts[0] + 0.01, pts[1]); // a dot: lets the round cap show
		return;
	}
	if (!smooth) {
		for (let i = 3; i < pts.length; i += 3) lineTo(pts[i], pts[i + 1]);
		return;
	}
	for (let i = 3; i + 5 < pts.length; i += 3) {
		quadTo(pts[i], pts[i + 1], (pts[i] + pts[i + 3]) / 2, (pts[i + 1] + pts[i + 4]) / 2);
	}
	lineTo(pts[pts.length - 3], pts[pts.length - 2]);
}

/** Closed outline traced with quadratic curves (shared with PDF export). */
export function traceOutline(
	outline: readonly number[][],
	moveTo: (x: number, y: number) => void,
	lineTo: (x: number, y: number) => void,
	quadTo: (cx: number, cy: number, x: number, y: number) => void,
): void {
	const n = outline.length;
	if (n < 3) return;
	moveTo(outline[0][0], outline[0][1]);
	for (let i = 1; i < n - 1; i++) {
		const [x0, y0] = outline[i];
		const [x1, y1] = outline[i + 1];
		quadTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
	}
	lineTo(outline[n - 1][0], outline[n - 1][1]);
}

function buildPath(stroke: DrawableStroke, complete: boolean): Path2D {
	const path = new Path2D();
	const move = (x: number, y: number) => path.moveTo(x, y);
	const line = (x: number, y: number) => path.lineTo(x, y);
	const quad = (cx: number, cy: number, x: number, y: number) => path.quadraticCurveTo(cx, cy, x, y);
	if (isOutlined(stroke)) {
		const outline = penOutline(stroke, complete);
		if (outline.length === 0) return path;
		if (outline.length < 3) {
			path.arc(outline[0][0], outline[0][1], stroke.width / 2, 0, Math.PI * 2);
			return path;
		}
		traceOutline(outline, move, line, quad);
		path.closePath();
	} else {
		// Highlighter, shapes and straight lines: constant-width centre line.
		tracePolyline(stroke.pts, move, line, quad, !stroke.shape);
	}
	return path;
}

function pathFor(stroke: DrawableStroke, complete: boolean): Path2D {
	if (!complete) return buildPath(stroke, false);
	let path = pathCache.get(stroke);
	if (!path) {
		path = buildPath(stroke, true);
		pathCache.set(stroke, path);
	}
	return path;
}

// --- pencil grain -------------------------------------------------------------

const grainSources = new Map<string, HTMLCanvasElement>();
const grainPatterns = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasPattern>>();

/** A small speckled tile in the pencil's colour. Seeded, so it never flickers between redraws. */
function grainSource(color: string): HTMLCanvasElement {
	let tile = grainSources.get(color);
	if (tile) return tile;
	const size = 64;
	tile = document.createElement('canvas');
	tile.width = tile.height = size;
	const g = tile.getContext('2d')!;
	const img = g.createImageData(size, size);
	const m = /^#?([0-9a-f]{6})$/i.exec(color);
	const n = m ? parseInt(m[1], 16) : 0x3c3c3c;
	let seed = 0x2f6b9d;
	const rand = () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	for (let i = 0; i < size * size; i++) {
		const r = rand();
		img.data[i * 4] = (n >> 16) & 255;
		img.data[i * 4 + 1] = (n >> 8) & 255;
		img.data[i * 4 + 2] = n & 255;
		img.data[i * 4 + 3] = r < 0.16 ? 0 : r < 0.45 ? 110 + rand() * 70 : 190 + rand() * 65;
	}
	g.putImageData(img, 0, 0);
	grainSources.set(color, tile);
	return tile;
}

/** Grain fill for pencil strokes, kept at screen-pixel size whatever the zoom. */
function grainFill(ctx: CanvasRenderingContext2D, color: string): CanvasPattern | string {
	if (typeof document === 'undefined') return color;
	let byColor = grainPatterns.get(ctx);
	if (!byColor) grainPatterns.set(ctx, (byColor = new Map()));
	let pattern = byColor.get(color);
	if (!pattern) {
		pattern = ctx.createPattern(grainSource(color), 'repeat') ?? undefined;
		if (!pattern) return color;
		byColor.set(color, pattern);
	}
	const t = ctx.getTransform();
	if (typeof pattern.setTransform === 'function' && t.a && t.d) pattern.setTransform(new DOMMatrix([1 / t.a, 0, 0, 1 / t.d, 0, 0]));
	return pattern;
}

/**
 * Draws one stroke. The context's transform must map PDF points to canvas pixels.
 * `complete` = the stroke is finished (its path is cached).
 */
export function drawStroke(ctx: CanvasRenderingContext2D, stroke: DrawableStroke, complete = true): void {
	const path = pathFor(stroke, complete);
	if (stroke.tool === 'pencil') {
		ctx.save();
		ctx.globalAlpha *= pencilAlpha(stroke);
		const fill = grainFill(ctx, stroke.color);
		if (isOutlined(stroke)) {
			ctx.fillStyle = fill;
			ctx.fill(path);
		} else {
			ctx.strokeStyle = fill;
			ctx.lineWidth = stroke.width;
			ctx.lineCap = 'round';
			ctx.lineJoin = 'round';
			ctx.stroke(path);
		}
		ctx.restore();
		return;
	}
	if (isOutlined(stroke)) {
		ctx.fillStyle = stroke.color;
		ctx.fill(path);
	} else {
		ctx.strokeStyle = stroke.color;
		ctx.lineWidth = stroke.width;
		ctx.lineCap = 'round';
		ctx.lineJoin = 'round';
		ctx.stroke(path);
	}
}

/** Draws a page's strokes: highlighters first so they sit under the handwriting. */
export function drawStrokes(ctx: CanvasRenderingContext2D, strokes: readonly InkStroke[], exclude?: ReadonlySet<string>): void {
	for (const s of strokes) if (s.tool === 'highlighter' && !exclude?.has(s.id)) drawStroke(ctx, s);
	for (const s of strokes) if (s.tool !== 'highlighter' && !exclude?.has(s.id)) drawStroke(ctx, s);
}
