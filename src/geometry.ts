import type { InkStroke } from './model';

interface Box {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

const boxCache = new WeakMap<InkStroke, Box>();

export function strokeBounds(stroke: InkStroke): Box {
	let box = boxCache.get(stroke);
	if (box) return box;
	const p = stroke.pts;
	box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
	for (let i = 0; i < p.length; i += 3) {
		if (p[i] < box.minX) box.minX = p[i];
		if (p[i] > box.maxX) box.maxX = p[i];
		if (p[i + 1] < box.minY) box.minY = p[i + 1];
		if (p[i + 1] > box.maxY) box.maxY = p[i + 1];
	}
	boxCache.set(stroke, box);
	return box;
}

/** Distance from point P to segment AB. */
export function pointSegmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
	const dx = bx - ax;
	const dy = by - ay;
	const len2 = dx * dx + dy * dy;
	let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
	t = Math.max(0, Math.min(1, t));
	const cx = ax + t * dx - px;
	const cy = ay + t * dy - py;
	return Math.sqrt(cx * cx + cy * cy);
}

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
	return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function segmentsIntersect(
	ax: number, ay: number, bx: number, by: number,
	cx: number, cy: number, dx: number, dy: number,
): boolean {
	const o1 = orient(ax, ay, bx, by, cx, cy);
	const o2 = orient(ax, ay, bx, by, dx, dy);
	const o3 = orient(cx, cy, dx, dy, ax, ay);
	const o4 = orient(cx, cy, dx, dy, bx, by);
	return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
}

/** Minimum distance between segments AB and CD. */
export function segmentSegmentDistance(
	ax: number, ay: number, bx: number, by: number,
	cx: number, cy: number, dx: number, dy: number,
): number {
	if (segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
	return Math.min(
		pointSegmentDistance(ax, ay, cx, cy, dx, dy),
		pointSegmentDistance(bx, by, cx, cy, dx, dy),
		pointSegmentDistance(cx, cy, ax, ay, bx, by),
		pointSegmentDistance(dx, dy, ax, ay, bx, by),
	);
}

/**
 * Does the eraser path segment A→B (with the given radius) touch the stroke?
 * All values are in PDF points.
 */
export function eraserHitsStroke(stroke: InkStroke, ax: number, ay: number, bx: number, by: number, radius: number): boolean {
	const reach = radius + stroke.width / 2;
	const box = strokeBounds(stroke);
	if (
		Math.max(ax, bx) < box.minX - reach ||
		Math.min(ax, bx) > box.maxX + reach ||
		Math.max(ay, by) < box.minY - reach ||
		Math.min(ay, by) > box.maxY + reach
	) {
		return false;
	}
	const p = stroke.pts;
	if (p.length <= 3) return segmentSegmentDistance(ax, ay, bx, by, p[0], p[1], p[0], p[1]) <= reach;
	for (let i = 0; i + 5 < p.length; i += 3) {
		if (segmentSegmentDistance(ax, ay, bx, by, p[i], p[i + 1], p[i + 3], p[i + 4]) <= reach) return true;
	}
	return false;
}

// ---------------------------------------------------------------------------
// Lasso selection
// ---------------------------------------------------------------------------

/** Even-odd point-in-polygon test; polygon is a flat [x0, y0, x1, y1, …] list. */
export function pointInPolygon(x: number, y: number, poly: readonly number[]): boolean {
	let inside = false;
	const n = poly.length / 2;
	for (let i = 0, j = n - 1; i < n; j = i++) {
		const xi = poly[2 * i];
		const yi = poly[2 * i + 1];
		const xj = poly[2 * j];
		const yj = poly[2 * j + 1];
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}

/** A stroke is selected when at least half of its points are inside the lasso. */
export function strokeInLasso(stroke: InkStroke, poly: readonly number[]): boolean {
	if (poly.length < 6) return false;
	const p = stroke.pts;
	let inside = 0;
	const n = p.length / 3;
	for (let i = 0; i < p.length; i += 3) if (pointInPolygon(p[i], p[i + 1], poly)) inside++;
	return inside > 0 && inside >= n * 0.5;
}

export interface Box2 {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

/** Bounds of several strokes, padded by half their width. */
export function boundsOf(strokes: readonly InkStroke[]): Box2 | null {
	if (!strokes.length) return null;
	const out = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
	for (const s of strokes) {
		const b = strokeBounds(s);
		const pad = s.width / 2;
		out.minX = Math.min(out.minX, b.minX - pad);
		out.minY = Math.min(out.minY, b.minY - pad);
		out.maxX = Math.max(out.maxX, b.maxX + pad);
		out.maxY = Math.max(out.maxY, b.maxY + pad);
	}
	return out;
}

/** Moves/scales a stroke: x' = ox + (x − ox)·s + dx. Width scales too. */
export function transformStroke(stroke: InkStroke, dx: number, dy: number, scale: number, ox: number, oy: number, id: string): InkStroke {
	const pts = stroke.pts.slice();
	for (let i = 0; i < pts.length; i += 3) {
		pts[i] = Math.round((ox + (pts[i] - ox) * scale + dx) * 100) / 100;
		pts[i + 1] = Math.round((oy + (pts[i + 1] - oy) * scale + dy) * 100) / 100;
	}
	return { ...stroke, id, pts, width: Math.round(stroke.width * scale * 100) / 100 };
}

// ---------------------------------------------------------------------------
// Partial ("pixel") eraser
// ---------------------------------------------------------------------------

/**
 * Cuts the part of a stroke that the eraser segment A→B (radius r) passes over.
 * Returns the remaining pieces (each a flat [x, y, p] list with ≥ 2 points),
 * or null when the eraser misses the stroke.
 */
export function splitStroke(stroke: InkStroke, ax: number, ay: number, bx: number, by: number, radius: number): number[][] | null {
	if (!eraserHitsStroke(stroke, ax, ay, bx, by, radius)) return null;
	const reach = radius + stroke.width * 0.35;
	const step = Math.max(0.3, radius / 3);
	// Resample so long segments can be cut in the middle.
	const src = stroke.pts;
	const dense: number[] = [];
	for (let i = 0; i < src.length; i += 3) {
		if (i + 5 < src.length) {
			const [x0, y0, p0, x1, y1, p1] = [src[i], src[i + 1], src[i + 2], src[i + 3], src[i + 4], src[i + 5]];
			const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
			for (let k = 0; k < n; k++) {
				const t = k / n;
				dense.push(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, p0 + (p1 - p0) * t);
			}
		} else {
			dense.push(src[i], src[i + 1], src[i + 2]);
		}
	}
	const pieces: number[][] = [];
	let run: number[] = [];
	let cut = false;
	for (let i = 0; i < dense.length; i += 3) {
		const erased = pointSegmentDistance(dense[i], dense[i + 1], ax, ay, bx, by) <= reach;
		if (erased) {
			cut = true;
			if (run.length >= 6) pieces.push(run);
			run = [];
		} else {
			run.push(Math.round(dense[i] * 100) / 100, Math.round(dense[i + 1] * 100) / 100, Math.round(dense[i + 2] * 100) / 100);
		}
	}
	if (run.length >= 6) pieces.push(run);
	return cut ? pieces : null;
}
