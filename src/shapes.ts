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

export type ScribbleSensitivity = 'easy' | 'normal' | 'strict';

/**
 * Tuned on real iPad samples (177 strokes):
 *  - `minLeg`: average length of each back-and-forth stroke, in screen pixels.
 *    Scribbles: 125–500 px; zigzaggy handwriting ("m", "w", "e"): 34–76 px.
 *  - `minSpeed`: screen pixels per millisecond. Scribbles: 1.35–2.44;
 *    handwriting: 0.09–0.73. Only applied when the stroke's duration is known.
 */
export const SCRIBBLE_LEVELS: Record<ScribbleSensitivity, { legs: number; swing: number; alternation: number; minLeg: number; minSpeed: number }> = {
	easy: { legs: 3, swing: 0.3, alternation: 0.45, minLeg: 70, minSpeed: 0.8 },
	normal: { legs: 4, swing: 0.35, alternation: 0.55, minLeg: 90, minSpeed: 1.0 },
	strict: { legs: 5, swing: 0.45, alternation: 0.6, minLeg: 110, minSpeed: 1.2 },
};

export interface ScribbleAnalysis {
	isScribble: boolean;
	/** Back-and-forth runs along the scribble's main direction. */
	legs: number;
	legsNeeded: number;
	axis: 'sideways' | 'up and down';
	/** 1 = turns alternate perfectly (zigzag), 0 = keeps turning one way (loops). */
	alternation: number;
	alternationNeeded: number;
	/** Average length of each back-and-forth stroke, in screen pixels. */
	legLength: number;
	legLengthNeeded: number;
	/** Screen pixels per millisecond (null when the duration isn't known). */
	speed: number | null;
	speedNeeded: number;
	/** Short, human-readable verdict. */
	reason: string;
}

/** Counts back-and-forth runs along one axis that span at least `swing` of its extent. */
function countLegs(values: number[], extent: number, swing: number): number {
	if (extent < 6) return 0;
	const hyst = Math.max(1.5, extent * 0.12);
	const turns: number[] = [values[0]];
	let dir = 0;
	let ext = values[0];
	for (const v of values) {
		if (dir === 0) {
			if (Math.abs(v - ext) > hyst) {
				dir = Math.sign(v - ext);
				ext = v;
			}
		} else if ((v - ext) * dir > 0) {
			ext = v;
		} else if (Math.abs(v - ext) > hyst) {
			turns.push(ext);
			dir = -dir;
			ext = v;
		}
	}
	turns.push(ext);
	let legs = 0;
	for (let i = 1; i < turns.length; i++) if (Math.abs(turns[i] - turns[i - 1]) >= swing * extent) legs++;
	return legs;
}

/**
 * Scribble-to-erase detection: a zigzag going back and forth (sideways or up
 * and down) whose turns alternate left/right. Circling something keeps turning
 * one way, so it doesn't count. (In the editor a scribble must also cover
 * existing ink before anything is erased.)
 */
export function analyzeScribble(pts: readonly number[], sensitivity: ScribbleSensitivity = 'normal', pxPerUnit = 1, durationMs?: number): ScribbleAnalysis {
	const level = SCRIBBLE_LEVELS[sensitivity];
	const base = {
		legsNeeded: level.legs,
		alternationNeeded: level.alternation,
		legLength: 0,
		legLengthNeeded: level.minLeg,
		speed: null as number | null,
		speedNeeded: level.minSpeed,
	};
	const raw = toPoints(pts);
	const fail = (reason: string, legs = 0, axis: ScribbleAnalysis['axis'] = 'sideways', alternation = 0): ScribbleAnalysis => ({
		...base,
		isScribble: false,
		legs,
		axis,
		alternation,
		reason,
	});
	if (raw.length < 6) return fail('Too short to be a scribble');
	const box = bounds(raw);
	if (Math.max(box.w, box.h) < 8) return fail('Too small to be a scribble');

	// Resample to an even spacing so jitter doesn't dominate the turning angles.
	const step = Math.max(1, Math.hypot(box.w, box.h) / 80);
	const points: P[] = [raw[0]];
	for (const p of raw) if (dist(p, points[points.length - 1]) >= step) points.push(p);
	if (points.length < 6) return fail('Too short to be a scribble');

	const sideways = countLegs(points.map((p) => p[0]), box.w, level.swing);
	const vertical = countLegs(points.map((p) => p[1]), box.h, level.swing);
	const axis: ScribbleAnalysis['axis'] = sideways >= vertical ? 'sideways' : 'up and down';
	const legs = Math.max(sideways, vertical);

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
	const alternation = total > 0 ? Math.round((1 - Math.abs(net) / total) * 100) / 100 : 0;
	const lengthPx = pathLength(raw) * pxPerUnit;
	const legLength = Math.round(lengthPx / Math.max(1, legs));
	base.legLength = legLength;
	if (durationMs && durationMs > 0) base.speed = Math.round((lengthPx / durationMs) * 100) / 100;

	if (legs < level.legs) return fail(`Only ${legs} back-and-forth stroke${legs === 1 ? '' : 's'} (need ${level.legs})`, legs, axis, alternation);
	if (alternation < level.alternation) return fail('Turns one way like a circle, not back and forth', legs, axis, alternation);
	if (legLength < level.minLeg) return fail('Strokes too short for a scribble (looks like handwriting)', legs, axis, alternation);
	if (base.speed !== null && base.speed < level.minSpeed) return fail('Too slow for a scribble (looks like writing)', legs, axis, alternation);
	return { ...base, isScribble: true, legs, axis, alternation, reason: `Scribble: ${legs} strokes ${axis}` };
}

export function isScribble(pts: readonly number[], sensitivity: ScribbleSensitivity = 'normal', pxPerUnit = 1, durationMs?: number): boolean {
	return analyzeScribble(pts, sensitivity, pxPerUnit, durationMs).isScribble;
}
