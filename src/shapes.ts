import type { ShapeKind } from './model';

/** A recognised shape: its kind and the clean points to draw ([x, y, p] triples). */
export interface Shape {
	kind: ShapeKind;
	pts: number[];
}

type P = [number, number];

function toPoints(pts: readonly number[]): P[] {
	const out: P[] = [];
	for (let i = 0; i + 2 < pts.length; i += 3) out.push([pts[i], pts[i + 1]]);
	return out;
}

function flat(points: readonly P[], pressure = 0.5): number[] {
	const out: number[] = [];
	for (const [x, y] of points) out.push(Math.round(x * 100) / 100, Math.round(y * 100) / 100, pressure);
	return out;
}

function dist(a: P, b: P): number {
	return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function pathLength(points: readonly P[]): number {
	let len = 0;
	for (let i = 1; i < points.length; i++) len += dist(points[i - 1], points[i]);
	return len;
}

function pointLineDistance(p: P, a: P, b: P): number {
	const len = dist(a, b);
	if (len === 0) return dist(p, a);
	return Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / len;
}

/** Ramer–Douglas–Peucker simplification. */
export function simplify(points: readonly P[], epsilon: number): P[] {
	if (points.length < 3) return [...points];
	let maxD = 0;
	let index = 0;
	for (let i = 1; i < points.length - 1; i++) {
		const d = pointLineDistance(points[i], points[0], points[points.length - 1]);
		if (d > maxD) {
			maxD = d;
			index = i;
		}
	}
	if (maxD <= epsilon) return [points[0], points[points.length - 1]];
	const left = simplify(points.slice(0, index + 1), epsilon);
	const right = simplify(points.slice(index), epsilon);
	return [...left.slice(0, -1), ...right];
}

function bounds(points: readonly P[]) {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const [x, y] of points) {
		minX = Math.min(minX, x);
		minY = Math.min(minY, y);
		maxX = Math.max(maxX, x);
		maxY = Math.max(maxY, y);
	}
	return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

/** Straight line from the first to the last point (used by "hold to straighten"). */
export function straightLine(pts: readonly number[]): Shape | null {
	const points = toPoints(pts);
	if (points.length < 2) return null;
	return { kind: 'line', pts: flat([points[0], points[points.length - 1]]) };
}

/**
 * Turns a hand-drawn stroke into a clean shape, or returns null if it doesn't
 * look like one. Recognises lines, triangles, rectangles and ellipses.
 */
export function recognizeShape(pts: readonly number[]): Shape | null {
	const points = toPoints(pts);
	if (points.length < 3) return null;
	const length = pathLength(points);
	const box = bounds(points);
	const diag = Math.hypot(box.w, box.h);
	if (length < 8 || diag < 6) return null;

	const first = points[0];
	const last = points[points.length - 1];

	// Straight line: every point stays close to the first→last chord.
	const chord = dist(first, last);
	if (chord > 0.85 * length) {
		const maxDev = Math.max(...points.map((p) => pointLineDistance(p, first, last)));
		if (maxDev < Math.max(2, 0.06 * chord)) return { kind: 'line', pts: flat([first, last]) };
	}

	// Closed shapes: the end comes back near the start.
	const closed = chord < Math.max(0.2 * diag, 0.12 * length);
	if (!closed) return null;

	const loop = [...points, first];
	const corners = simplify(loop, Math.max(2, 0.07 * diag));
	// simplify keeps the start point twice (start and end); drop the duplicate.
	const vertices = corners.slice(0, -1);

	const cx = box.minX + box.w / 2;
	const cy = box.minY + box.h / 2;
	const rx = box.w / 2;
	const ry = box.h / 2;

	// How well do the points sit on the bounding-box ellipse?
	let ellipseError = 0;
	for (const [x, y] of points) {
		const r = Math.hypot((x - cx) / Math.max(rx, 1e-6), (y - cy) / Math.max(ry, 1e-6));
		ellipseError += Math.abs(r - 1);
	}
	ellipseError /= points.length;

	if (vertices.length === 3) return { kind: 'triangle', pts: flat([...vertices, vertices[0]]) };
	if (vertices.length === 4 && ellipseError > 0.09) {
		// Snap to an axis-aligned rectangle when the sides are roughly horizontal/vertical.
		const axisAligned = vertices.every((v, i) => {
			const n = vertices[(i + 1) % 4];
			const angle = Math.abs(Math.atan2(n[1] - v[1], n[0] - v[0])) % (Math.PI / 2);
			return angle < 0.26 || angle > Math.PI / 2 - 0.26;
		});
		const rect: P[] = axisAligned
			? [[box.minX, box.minY], [box.maxX, box.minY], [box.maxX, box.maxY], [box.minX, box.maxY]]
			: vertices;
		return { kind: 'rect', pts: flat([...rect, rect[0]]) };
	}
	if (ellipseError < 0.16) {
		const n = 64;
		const ring: P[] = [];
		for (let i = 0; i <= n; i++) {
			const a = (i / n) * Math.PI * 2;
			ring.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
		}
		return { kind: 'ellipse', pts: flat(ring) };
	}
	if (vertices.length >= 5 && vertices.length <= 8) return { kind: 'polygon', pts: flat([...vertices, vertices[0]]) };
	return null;
}

/**
 * Scribble-to-erase detection: a back-and-forth zigzag (≥ 5 big left/right
 * swings) whose turns alternate direction. Handwriting ("mmm", cursive) has
 * small swings, and circling something winds one way, so neither counts.
 */
export function isScribble(pts: readonly number[]): boolean {
	const raw = toPoints(pts);
	if (raw.length < 10) return false;
	const box = bounds(raw);
	if (box.w < 10) return false;
	if (pathLength(raw) < 4 * box.w) return false;

	// Resample to an even spacing so turning angles aren't dominated by jitter.
	const step = Math.max(1.5, Math.hypot(box.w, box.h) / 60);
	const points: P[] = [raw[0]];
	for (const p of raw) if (dist(p, points[points.length - 1]) >= step) points.push(p);
	if (points.length < 8) return false;

	// Big horizontal swings between x turning points (with hysteresis).
	const hyst = Math.max(2, box.w * 0.1);
	const turns: number[] = [points[0][0]];
	let dir = 0;
	let ext = points[0][0];
	for (const [x] of points) {
		if (dir === 0) {
			if (Math.abs(x - ext) > hyst) {
				dir = Math.sign(x - ext);
				ext = x;
			}
		} else if ((x - ext) * dir > 0) {
			ext = x;
		} else if (Math.abs(x - ext) > hyst) {
			turns.push(ext);
			dir = -dir;
			ext = x;
		}
	}
	turns.push(ext);
	let bigSwings = 0;
	for (let i = 1; i < turns.length; i++) if (Math.abs(turns[i] - turns[i - 1]) >= 0.45 * box.w) bigSwings++;
	if (bigSwings < 5) return false;

	// Zigzags turn left, right, left…; loops keep turning the same way.
	let net = 0;
	let total = 0;
	for (let i = 2; i < points.length; i++) {
		const a1 = Math.atan2(points[i - 1][1] - points[i - 2][1], points[i - 1][0] - points[i - 2][0]);
		const a2 = Math.atan2(points[i][1] - points[i - 1][1], points[i][0] - points[i - 1][0]);
		let d = a2 - a1;
		while (d > Math.PI) d -= 2 * Math.PI;
		while (d < -Math.PI) d += 2 * Math.PI;
		net += d;
		total += Math.abs(d);
	}
	return total > 3 * Math.PI && Math.abs(net) / total < 0.4;
}
