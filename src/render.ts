import { getStrokeOutlinePoints, getStrokePoints, StrokeOptions } from 'perfect-freehand';
import { DEFAULT_CONTRAST, InkStroke } from './model';

/** Anything drawable: a saved stroke or the one being drawn right now. */
export type DrawableStroke = Pick<InkStroke, 'tool' | 'color' | 'width' | 'pts' | 'shape' | 'nib' | 'nibAngle' | 'nibs' | 'tilt' | 'contrast' | 'opacity' | 'dash'>;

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
	return (stroke.tool === 'pen' || stroke.tool === 'pencil') && !stroke.shape && !stroke.dash;
}

/**
 * Dash pattern (page units) for a dashed or dotted stroke, drawn with round caps.
 * It scales with the width, with a floor so hair-thin lines still read as dashed.
 * Round caps add half a width to each end of a dash, hence the width in the gaps.
 */
export function dashPattern(stroke: Pick<DrawableStroke, 'dash' | 'width'>): number[] | null {
	const w = stroke.width;
	if (stroke.dash === 'dash') return [Math.max(2 * w, 2.4), Math.max(3 * w, 2.2 + w)];
	if (stroke.dash === 'dot') return [0, Math.max(2.2 * w, 1.4 + w)];
	return null;
}

/** Positions are smoothed over this much stroke length for a dashed or dotted line (pt). */
const CENTERLINE_SIGMA_PT = 0.6;

/**
 * The line a constant-width stroke is drawn along. Shapes and highlighters use their
 * points as they are; a dashed or dotted freehand stroke is smoothed first, since the
 * iPad reports the Pencil on a pixel grid and dashes would show every stair-step.
 * The ends stay where they were.
 */
export function centerline(stroke: DrawableStroke): number[] {
	if (!stroke.dash || stroke.shape) return stroke.pts as number[];
	const pts = withoutHooks(stroke).pts;
	const n = Math.floor(pts.length / 3);
	const out = pts.slice();
	if (n < 3) return out;
	const s = arcLengths(pts, n);
	const sigma = CENTERLINE_SIGMA_PT;
	let lo = 0;
	let hi = 0;
	for (let i = 1; i < n - 1; i++) {
		// A symmetric window, shrinking towards the ends, so the line still reaches them.
		const reach = Math.min(2.5 * sigma, s[i], s[n - 1] - s[i]);
		while (s[i] - s[lo] > reach) lo++;
		if (hi < i) hi = i;
		while (hi + 1 < n && s[hi + 1] - s[i] <= reach) hi++;
		while (hi > i && s[hi] - s[i] > reach) hi--;
		let sw = 0;
		let sx = 0;
		let sy = 0;
		for (let j = lo; j <= hi; j++) {
			const w = Math.exp(-0.5 * ((s[j] - s[i]) / sigma) ** 2);
			sw += w;
			sx += w * pts[j * 3];
			sy += w * pts[j * 3 + 1];
		}
		out[i * 3] = sx / sw;
		out[i * 3 + 1] = sy / sw;
	}
	return out;
}

/** Fountain pen nib held at 45°: thin when moving along the nib edge, thick across it. */
const NIB_ANGLE = -Math.PI / 4;
export const DEFAULT_NIB_ANGLE = NIB_ANGLE;

/**
 * The fountain nib's edge for a Pencil pointing this way (azimuth, radians): the edge
 * sits across the barrel. Folded into (−π/2, π/2], like a stroke's `nibAngle`.
 */
export function nibEdge(azimuth: number): number {
	let edge = Math.atan2(Math.sin(2 * azimuth), Math.cos(2 * azimuth)) / 2 + Math.PI / 2;
	if (edge > Math.PI / 2) edge -= Math.PI;
	return edge;
}

/** Running length along a stroke at each point. */
function arcLengths(pts: readonly number[], n: number): Float64Array {
	const s = new Float64Array(n);
	for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(pts[i * 3] - pts[i * 3 - 3], pts[i * 3 + 1] - pts[i * 3 - 2]);
	return s;
}

/** A flick shorter than this where the Pencil lands or lifts is a hook, not writing (pt). */
const HOOK_PT = 0.8;
/** …if it turns more than this sharply away from the stroke. */
const HOOK_COS = Math.cos((70 * Math.PI) / 180);

/**
 * The part of a stroke to draw: without a tiny sharp hook at touch-down or lift (the
 * Pencil skids a fraction of a millimetre). Only drawing skips it; the points are kept.
 */
function withoutHooks(stroke: DrawableStroke): DrawableStroke {
	const pts = stroke.pts;
	const n = Math.floor(pts.length / 3);
	if (n < 6) return stroke;
	const s = arcLengths(pts, n);
	const total = s[n - 1];
	if (total < 5 * HOOK_PT) return stroke;
	const turnsSharply = (i: number, j: number, k: number) => {
		const ux = pts[j * 3] - pts[i * 3];
		const uy = pts[j * 3 + 1] - pts[i * 3 + 1];
		const vx = pts[k * 3] - pts[j * 3];
		const vy = pts[k * 3 + 1] - pts[j * 3 + 1];
		const lu = Math.hypot(ux, uy);
		const lv = Math.hypot(vx, vy);
		return lu > 0 && lv > 0 && (ux * vx + uy * vy) / (lu * lv) < HOOK_COS;
	};
	let from = 0;
	let to = n - 1;
	let m = 0;
	while (m < n - 1 && s[m] < HOOK_PT) m++;
	let q = m;
	while (q < n - 1 && s[q] - s[m] < 2.5 * HOOK_PT) q++;
	if (m > 0 && q > m && turnsSharply(0, m, q)) from = m;
	let e = n - 1;
	while (e > 0 && total - s[e] < HOOK_PT) e--;
	let r = e;
	while (r > 0 && s[e] - s[r] < 2.5 * HOOK_PT) r--;
	if (e < n - 1 && r < e && e > from && turnsSharply(r, e, n - 1)) to = e;
	if (from === 0 && to === n - 1) return stroke;
	const trimmed: DrawableStroke = { ...stroke, pts: pts.slice(from * 3, (to + 1) * 3) };
	if (stroke.tilt?.length === n) trimmed.tilt = stroke.tilt.slice(from, to + 1);
	if (stroke.nibs?.length === n) trimmed.nibs = stroke.nibs.slice(from, to + 1);
	return trimmed;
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
 * A stroke spanning less than a pen width is a blot (a dot, a full stop): there is no
 * room for a line to swell and taper. Kept between these bounds (pt) for very thin pens
 * and very wide pencils.
 */
const BLOT_SPAN_MIN_PT = 1;
const BLOT_SPAN_MAX_PT = 4;
const BLOT_SEGMENTS = 16;

/** Tapers may use at most this share of a stroke's length, so a short stroke keeps its body. */
const TAPER_START_SHARE = 0.25;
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

// --- fountain nib ---------------------------------------------------------------
// The fountain pen is a nib, not a round brush: a small flat ellipse (length = the pen
// width, thickness = the thin share set by thick–thin), turned by the angle you hold the
// Pencil at (a stroke may turn as you turn the Pencil). A stroke is exactly the area the
// nib sweeps: thick across the edge, a hairline along it, nib-shaped at both ends.

/** Samples along the stroke at most this far apart (pt): smooth curves at any zoom. */
const NIB_STEP_PT = 0.45;
/** Positions and pressure are smoothed over this much stroke (pt): the iPad's pixel stair-steps. */
const NIB_SMOOTH_PT = 0.6;
/** Points on the nib's elliptical outline. */
const NIB_SEGMENTS = 12;
/** The thinnest a hairline gets (pt), so it still shows. */
const NIB_MIN_THICKNESS_PT = 0.1;
/** A dot (a tap): the ink pools, so the mark is at least this thick (share of the nib's length). */
const NIB_DOT_THICKNESS = 0.55;

/** Gaussian smoothing along the stroke of x, y and extra per-point values; the ends stay put. */
function smoothAlong(pts: readonly number[], n: number, sigma: number, extra: readonly number[][]): { x: number[]; y: number[]; extra: number[][] } {
	const s = arcLengths(pts, n);
	const x: number[] = [];
	const y: number[] = [];
	const out = extra.map(() => [] as number[]);
	let lo = 0;
	let hi = 0;
	for (let i = 0; i < n; i++) {
		const reach = Math.min(2.5 * sigma, s[i], s[n - 1] - s[i]);
		while (s[i] - s[lo] > reach) lo++;
		if (hi < i) hi = i;
		while (hi + 1 < n && s[hi + 1] - s[i] <= reach) hi++;
		while (hi > i && s[hi] - s[i] > reach) hi--;
		let sw = 0;
		let sx = 0;
		let sy = 0;
		const se = extra.map(() => 0);
		for (let j = lo; j <= hi; j++) {
			const w = Math.exp(-0.5 * ((s[j] - s[i]) / sigma) ** 2);
			sw += w;
			sx += w * pts[j * 3];
			sy += w * pts[j * 3 + 1];
			for (let e = 0; e < extra.length; e++) se[e] += w * extra[e][j];
		}
		x.push(sx / sw);
		y.push(sy / sw);
		for (let e = 0; e < extra.length; e++) out[e].push(se[e] / sw);
	}
	return { x, y, extra: out };
}

/** The nib's outline at one spot. */
function nibEllipse(cx: number, cy: number, angle: number, length: number, thickness: number, into: number[][]): void {
	const ca = Math.cos(angle);
	const sa = Math.sin(angle);
	for (let k = 0; k < NIB_SEGMENTS; k++) {
		const phi = (k / NIB_SEGMENTS) * Math.PI * 2;
		const u = (length / 2) * Math.cos(phi);
		const v = (thickness / 2) * Math.sin(phi);
		into.push([cx + u * ca - v * sa, cy + u * sa + v * ca]);
	}
}

/**
 * The fountain stroke as polygons to fill together (non-zero): each one is the area the
 * nib sweeps between two neighbouring samples (the hull of the nib at both).
 */
export function nibPolygons(stroke: DrawableStroke): number[][][] {
	const body = withoutHooks(stroke);
	const pts = body.pts;
	const n = Math.floor(pts.length / 3);
	if (n === 0 || !(stroke.width > 0)) return [];
	const size = stroke.width;
	const contrast = Math.min(1, Math.max(0, stroke.contrast ?? DEFAULT_CONTRAST));
	const fixed = stroke.nibAngle ?? NIB_ANGLE;
	const angles = body.nibs?.length === n ? body.nibs : null;
	// Angles are averaged as doubled-angle vectors (a nib turned 180° is the same nib).
	const ac: number[] = [];
	const as: number[] = [];
	const pressure: number[] = [];
	for (let i = 0; i < n; i++) {
		const a = angles ? angles[i] : fixed;
		ac.push(Math.cos(2 * a));
		as.push(Math.sin(2 * a));
		pressure.push(clamp01(pts[i * 3 + 2]));
	}
	const sm = n >= 3 ? smoothAlong(pts, n, NIB_SMOOTH_PT, [ac, as, pressure]) : { x: [] as number[], y: [] as number[], extra: [ac, as, pressure] };
	if (n < 3) for (let i = 0; i < n; i++) (sm.x.push(pts[i * 3]), sm.y.push(pts[i * 3 + 1]));
	const [sc, ss, sp] = sm.extra;

	// Densify along a Catmull-Rom curve, so fast (sparse) strokes still curve smoothly.
	const samples: { x: number; y: number; c: number; s: number; p: number }[] = [];
	for (let i = 0; i < n; i++) {
		samples.push({ x: sm.x[i], y: sm.y[i], c: sc[i], s: ss[i], p: sp[i] });
		if (i + 1 >= n) break;
		const d = Math.hypot(sm.x[i + 1] - sm.x[i], sm.y[i + 1] - sm.y[i]);
		const m = Math.ceil(d / NIB_STEP_PT);
		const i0 = Math.max(0, i - 1);
		const i3 = Math.min(n - 1, i + 2);
		for (let k = 1; k < m; k++) {
			const t = k / m;
			const t2 = t * t;
			const t3 = t2 * t;
			const cr = (p0: number, p1: number, p2: number, p3: number) => 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
			samples.push({
				x: cr(sm.x[i0], sm.x[i], sm.x[i + 1], sm.x[i3]),
				y: cr(sm.y[i0], sm.y[i], sm.y[i + 1], sm.y[i3]),
				c: sc[i] + (sc[i + 1] - sc[i]) * t,
				s: ss[i] + (ss[i + 1] - ss[i]) * t,
				p: sp[i] + (sp[i + 1] - sp[i]) * t,
			});
		}
	}

	const dot = strokeSpan(pts) < Math.max(BLOT_SPAN_MIN_PT, size);
	const ellipse = (q: (typeof samples)[number], into: number[][]) => {
		const length = size * (0.7 + 0.6 * q.p);
		let thickness = Math.max(NIB_MIN_THICKNESS_PT, length * (1 - contrast));
		if (dot) thickness = Math.max(thickness, length * NIB_DOT_THICKNESS);
		nibEllipse(q.x, q.y, Math.atan2(q.s, q.c) / 2, length, thickness, into);
	};
	if (dot || samples.length === 1) {
		const all: number[][] = [];
		for (const q of samples) ellipse(q, all);
		return [convexHull(all)];
	}
	const polygons: number[][][] = [];
	let prev: number[][] = [];
	ellipse(samples[0], prev);
	for (let i = 1; i < samples.length; i++) {
		const next: number[][] = [];
		ellipse(samples[i], next);
		polygons.push(convexHull(prev.concat(next)));
		prev = next;
	}
	return polygons;
}

/**
 * What to fill for an outlined stroke: one smooth outline (pens, pencil) or the fountain
 * nib's polygons (straight edges, already dense), all filled together.
 */
export function inkShape(stroke: DrawableStroke): { polygons: number[][][]; smooth: boolean } {
	if (stroke.nib === 'fountain') return { polygons: nibPolygons(stroke), smooth: false };
	return { polygons: [penOutline(stroke)], smooth: true };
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
	const blotSpan = Math.min(BLOT_SPAN_MAX_PT, Math.max(BLOT_SPAN_MIN_PT, size));
	if (strokeSpan(stroke.pts) < blotSpan) return blotOutline(stroke);
	const body = withoutHooks(stroke);
	// Tapers are short: they sit under the Pencil's tip while you write (the stroke being
	// drawn already has its final shape), so the ink at the tip never thins away.
	// Short strokes get a shorter end taper still, so the two can't meet and thin the body.
	const length = strokeLength(body.pts);
	// Only the brush starts on a point (pens and pencils land blunt). Its start taper only
	// changes while a stroke is shorter than 4 pen widths: under the tip.
	const taperStart = (nominal: number) => Math.min(nominal, length * TAPER_START_SHARE);
	const taperEnd = (nominal: number) => Math.min(nominal, length * TAPER_END_SHARE);
	if (stroke.tool === 'pencil') {
		return freehand(pencilPoints(body), PENCIL_OPTIONS, size, length, 0, taperEnd(size * 1.5));
	}
	if (stroke.nib === 'brush') {
		return freehand(toPointArray(body.pts), BRUSH_OPTIONS, size, length, taperStart(size * 1.5), taperEnd(size * 1.5));
	}
	return freehand(toPointArray(body.pts), PEN_OPTIONS, size, length, 0, 0);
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
		const { polygons, smooth } = inkShape(stroke);
		for (const outline of polygons) {
			if (outline.length === 0) continue;
			if (outline.length < 3) {
				path.moveTo(outline[0][0] + stroke.width / 2, outline[0][1]);
				path.arc(outline[0][0], outline[0][1], stroke.width / 2, 0, Math.PI * 2);
				continue;
			}
			if (smooth) traceOutline(outline, move, line, quad);
			else {
				move(outline[0][0], outline[0][1]);
				for (let i = 1; i < outline.length; i++) line(outline[i][0], outline[i][1]);
			}
			path.closePath();
		}
	} else {
		// Highlighter, shapes, dashed/dotted lines: constant-width centre line.
		tracePolyline(centerline(stroke), move, line, quad, !stroke.shape);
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
			strokeLine(ctx, path, stroke, fill);
		}
		ctx.restore();
		return;
	}
	if (isOutlined(stroke)) {
		ctx.fillStyle = stroke.color;
		ctx.fill(path);
	} else {
		strokeLine(ctx, path, stroke, stroke.color);
	}
}

/** A constant-width line (highlighter, shape, dashed or dotted stroke). */
function strokeLine(ctx: CanvasRenderingContext2D, path: Path2D, stroke: DrawableStroke, style: string | CanvasPattern): void {
	ctx.strokeStyle = style;
	ctx.lineWidth = stroke.width;
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';
	const dash = dashPattern(stroke);
	if (dash) {
		ctx.setLineDash(dash);
		ctx.lineDashOffset = 0;
	}
	ctx.stroke(path);
	if (dash) ctx.setLineDash([]);
}

/** Draws a page's strokes: highlighters first so they sit under the handwriting. */
export function drawStrokes(ctx: CanvasRenderingContext2D, strokes: readonly InkStroke[], exclude?: ReadonlySet<string>): void {
	for (const s of strokes) if (s.tool === 'highlighter' && !exclude?.has(s.id)) drawStroke(ctx, s);
	for (const s of strokes) if (s.tool !== 'highlighter' && !exclude?.has(s.id)) drawStroke(ctx, s);
}
