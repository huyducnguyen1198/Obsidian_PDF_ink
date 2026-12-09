import { getStrokeOutlinePoints, getStrokePoints, StrokeOptions } from 'perfect-freehand';
import { DEFAULT_CONTRAST, InkStroke } from './model';

/** Anything drawable: a saved stroke or the one being drawn right now. */
export type DrawableStroke = Pick<InkStroke, 'tool' | 'color' | 'width' | 'pts' | 'shape' | 'nib' | 'nibAngle' | 'tilt' | 'contrast' | 'opacity'>;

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

/**
 * Turns direction + pressure into a per-point width for the fountain nib.
 * `contrast`: the thinnest line is (1 − contrast) of the thickest.
 */
function fountainPoints(pts: readonly number[], nibAngle = NIB_ANGLE, contrast = DEFAULT_CONTRAST): number[][] {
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
		out.push([pts[i * 3], pts[i * 3 + 1], 0.5 * (1 - contrast + contrast * across) * (0.7 + 0.6 * pressure)]);
	}
	return out;
}

/** Brush pen: pressure sets the width, from a hairline to almost twice the nominal width. */
const BRUSH_OPTIONS: StrokeOptions = {
	thinning: 0.85,
	smoothing: 0.6,
	streamline: 0.4,
	simulatePressure: false,
	easing: (t) => t,
};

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

/**
 * perfect-freehand is tuned for screen pixels: it trims the last 3 units of a stroke as
 * lift noise and pads a lone point out by 1 unit. Ink is stored in PDF points (each about
 * 1.4 px on an iPad, more when zoomed in), so those fixed amounts swallowed the dot on an
 * i and the bar of a small t. It runs at 8 units per point instead.
 */
const FREEHAND_UNITS_PER_PT = 8;

/**
 * A stroke spanning less than two pen widths is a blot (a dot, a full stop): there is no
 * room for a line to swell and taper. Kept between these bounds (pt) for very thin pens
 * and very wide pencils.
 */
const BLOT_SPAN_MIN_PT = 1.5;
const BLOT_SPAN_MAX_PT = 4;
const BLOT_SEGMENTS = 16;

/** The end taper may use at most this share of a stroke's length, so a short stroke keeps its body. */
const TAPER_END_SHARE = 0.35;

/**
 * perfect-freehand also ignores the first pen-width of a stroke (start noise), which left
 * nothing of a short one: on short strokes that wait is cut down to a quarter of the length.
 */
function freehand(points: number[][], options: StrokeOptions, size: number, length: number, taperStart: number, taperEnd: number): number[][] {
	const k = FREEHAND_UNITS_PER_PT;
	const shape: StrokeOptions = { ...options, size: size * k, last: true, start: { cap: true, taper: taperStart * k }, end: { cap: true, taper: taperEnd * k } };
	const samples = getStrokePoints(
		points.map(([x, y, p]) => [x * k, y * k, p]),
		{ ...shape, size: Math.min(size, length / 4) * k },
	);
	return getStrokeOutlinePoints(samples, shape).map(([x, y]) => [x / k, y / k]);
}

/** Diagonal of the box around a stroke's points. */
function strokeSpan(pts: readonly number[]): number {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (let i = 0; i + 2 < pts.length; i += 3) {
		minX = Math.min(minX, pts[i]);
		maxX = Math.max(maxX, pts[i]);
		minY = Math.min(minY, pts[i + 1]);
		maxY = Math.max(maxY, pts[i + 1]);
	}
	return Math.hypot(maxX - minX, maxY - minY);
}

function strokeLength(pts: readonly number[]): number {
	let length = 0;
	for (let i = 3; i + 2 < pts.length; i += 3) length += Math.hypot(pts[i] - pts[i - 3], pts[i + 1] - pts[i - 2]);
	return length;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0.5));

/** Radius of the ink where the pen touched point i, for a stroke that is only a dot. */
function blotRadius(stroke: DrawableStroke, i: number, n: number): number {
	const pressure = clamp01(stroke.pts[i * 3 + 2]);
	if (stroke.tool === 'pencil') return stroke.width * 0.5 * (0.75 + 0.5 * pressure) * (1 + 2.5 * (1 - tiltAt(stroke, i, n)));
	// A fountain nib set straight down leaves its full width.
	if (stroke.nib === 'fountain') return stroke.width * 0.5 * (0.7 + 0.6 * pressure);
	const thinning = (stroke.nib === 'brush' ? BRUSH_OPTIONS : PEN_OPTIONS).thinning ?? 0.5;
	return stroke.width * (0.5 - thinning * (0.5 - pressure));
}

/** A dot: the round ink left around every point it touched (convex hull of small discs). */
function blotOutline(stroke: DrawableStroke): number[][] {
	const n = Math.floor(stroke.pts.length / 3);
	const ring: number[][] = [];
	for (let i = 0; i < n; i++) {
		const x = stroke.pts[i * 3];
		const y = stroke.pts[i * 3 + 1];
		const r = Math.max(0.05, blotRadius(stroke, i, n));
		for (let s = 0; s < BLOT_SEGMENTS; s++) {
			const a = (s / BLOT_SEGMENTS) * Math.PI * 2;
			ring.push([x + r * Math.cos(a), y + r * Math.sin(a)]);
		}
	}
	return convexHull(ring);
}

/** Andrew's monotone chain. */
function convexHull(points: number[][]): number[][] {
	const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	if (p.length < 3) return p;
	const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
	const lower: number[][] = [];
	for (const q of p) {
		while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
		lower.push(q);
	}
	const upper: number[][] = [];
	for (let i = p.length - 1; i >= 0; i--) {
		const q = p[i];
		while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
		upper.push(q);
	}
	return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * Outline polygon of a pen or pencil stroke (shared with PDF export).
 *
 * A stroke still being drawn gets exactly the outline it will have once finished,
 * so nothing reshapes when the Pencil lifts. In particular the start taper never
 * depends on how long the stroke has grown.
 */
export function penOutline(stroke: DrawableStroke): number[][] {
	const size = stroke.width;
	if (stroke.pts.length < 3 || !(size > 0)) return [];
	// The dot on an i, a full stop: ink where it touched, not a line.
	const blotSpan = Math.min(BLOT_SPAN_MAX_PT, Math.max(BLOT_SPAN_MIN_PT, 2 * size));
	if (strokeSpan(stroke.pts) < blotSpan) return blotOutline(stroke);
	// Short strokes get a shorter end taper, so the two tapers can't meet and thin the body away.
	const length = strokeLength(stroke.pts);
	const taperEnd = (nominal: number) => Math.min(nominal, length * TAPER_END_SHARE);
	if (stroke.tool === 'pencil') {
		return freehand(pencilPoints(stroke), PENCIL_OPTIONS, size, length, size * 1.5, taperEnd(size * 2));
	}
	if (stroke.nib === 'fountain') {
		return freehand(fountainPoints(stroke.pts, stroke.nibAngle, stroke.contrast), FOUNTAIN_OPTIONS, size, length, size * 3, taperEnd(size * 5));
	}
	if (stroke.nib === 'brush') {
		return freehand(toPointArray(stroke.pts), BRUSH_OPTIONS, size, length, size * 1.5, taperEnd(size * 3));
	}
	return freehand(toPointArray(stroke.pts), PEN_OPTIONS, size, length, 0, 0);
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

function buildPath(stroke: DrawableStroke): Path2D {
	const path = new Path2D();
	const move = (x: number, y: number) => path.moveTo(x, y);
	const line = (x: number, y: number) => path.lineTo(x, y);
	const quad = (cx: number, cy: number, x: number, y: number) => path.quadraticCurveTo(cx, cy, x, y);
	if (isOutlined(stroke)) {
		const outline = penOutline(stroke);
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

function pathFor(stroke: DrawableStroke, cache: boolean): Path2D {
	if (!cache) return buildPath(stroke);
	let path = pathCache.get(stroke);
	if (!path) {
		path = buildPath(stroke);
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
 * `finished` = the stroke won't change again, so its path is cached.
 */
export function drawStroke(ctx: CanvasRenderingContext2D, stroke: DrawableStroke, finished = true): void {
	const opacity = stroke.opacity ?? 1;
	if (opacity < 1) {
		ctx.save();
		ctx.globalAlpha *= opacity;
		paintStroke(ctx, stroke, finished);
		ctx.restore();
		return;
	}
	paintStroke(ctx, stroke, finished);
}

function paintStroke(ctx: CanvasRenderingContext2D, stroke: DrawableStroke, finished: boolean): void {
	const path = pathFor(stroke, finished);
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
