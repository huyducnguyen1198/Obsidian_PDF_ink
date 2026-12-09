/**
 * Ink prediction: draw a little past the last real Pencil sample, so the line
 * keeps up with the tip (the same idea as Apple's "predicted touches", which
 * plugins can't access). Predicted points are only drawn, never saved.
 */

export interface TimedPoint {
	x: number;
	y: number;
	/** Event time in ms (performance.now() clock). */
	t: number;
}

export interface PredictOptions {
	/** Screen pixels per stroke unit (the page zoom). */
	pxPerUnit: number;
	/** Never predict further ahead than this (ms). */
	maxAheadMs?: number;
	/** Never draw the prediction longer than this (screen px). */
	maxDistPx?: number;
	/** About one display frame: the line will be seen this much later (ms). */
	frameMs?: number;
	/** Samples older than this mean the Pencil has stopped (ms). */
	staleMs?: number;
}

/** How far back to look when measuring the Pencil's speed and direction (ms). */
const VELOCITY_WINDOW_MS = 24;

/**
 * Points to draw after the last real sample, or [] when a guess would be wrong
 * (Pencil stopped, barely moving, or reversing direction).
 */
export function predictAhead(samples: readonly TimedPoint[], now: number, o: PredictOptions): [number, number][] {
	const n = samples.length;
	if (n < 3 || !(o.pxPerUnit > 0)) return [];
	const last = samples[n - 1];
	const age = now - last.t;
	if (age < 0 || age > (o.staleMs ?? 40)) return [];

	let i = n - 2;
	while (i > 0 && last.t - samples[i].t < VELOCITY_WINDOW_MS) i--;
	const ref = samples[i];
	const dt = last.t - ref.t;
	if (dt < 4) return [];
	const vx = (last.x - ref.x) / dt;
	const vy = (last.y - ref.y) / dt;
	if (Math.hypot(vx, vy) * o.pxPerUnit < 0.03) return [];

	// Turning? Predict less (curves, letters); reversing? Don't predict at all.
	const a = samples[n - 3];
	const b = samples[n - 2];
	const d1x = b.x - a.x;
	const d1y = b.y - a.y;
	const d2x = last.x - b.x;
	const d2y = last.y - b.y;
	const l1 = Math.hypot(d1x, d1y);
	const l2 = Math.hypot(d2x, d2y);
	let damping = 1;
	if (l1 > 0 && l2 > 0) {
		const cos = (d1x * d2x + d1y * d2y) / (l1 * l2);
		damping = cos > 0.7 ? 1 : cos > 0 ? 0.5 : 0;
	}
	const ahead = Math.min(o.maxAheadMs ?? 28, age + (o.frameMs ?? 12)) * damping;
	let dx = vx * ahead;
	let dy = vy * ahead;
	const maxDist = (o.maxDistPx ?? 14) / o.pxPerUnit;
	const dist = Math.hypot(dx, dy);
	if (dist > maxDist) {
		dx *= maxDist / dist;
		dy *= maxDist / dist;
	}
	if (Math.hypot(dx, dy) * o.pxPerUnit < 0.5) return [];
	return [
		[last.x + dx / 2, last.y + dy / 2],
		[last.x + dx, last.y + dy],
	];
}
