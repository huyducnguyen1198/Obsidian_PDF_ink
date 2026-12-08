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
