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
	/** Never predict further ahead than this (ms). Default 16 (two frames at 120 Hz). */
	maxAheadMs?: number;
	/** Never draw the prediction longer than this (screen px). Default 8. */
	maxDistPx?: number;
	/** About one display frame: the line will be seen this much later (ms). */
	frameMs?: number;
	/** Samples older than this mean the Pencil has stopped (ms). */
	staleMs?: number;
}

/**
 * Speed and turning are measured over chords about this long (ms): long enough that
 * sensor jitter doesn't swing the direction, short enough to follow a letter's curve.
 */
const SPAN_MS = 12;
/** Points the predicted arc is drawn with. */
const ARC_STEPS = 4;

const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Points to draw after the last real sample, or [] when a guess would be wrong
 * (Pencil stopped, barely moving, or turning sharply).
 *
 * The guess keeps the Pencil's current speed and turning rate, so on a curve it
 * bends with the letter instead of sticking out as a straight line.
 */
export function predictAhead(samples: readonly TimedPoint[], now: number, o: PredictOptions): [number, number][] {
	const n = samples.length;
	if (n < 3 || !(o.pxPerUnit > 0)) return [];
	const c = samples[n - 1];
	const age = now - c.t;
	if (age < 0 || age > (o.staleMs ?? 40)) return [];

	// Three samples about SPAN_MS apart: a → b → c.
	let j = n - 2;
	while (j > 1 && c.t - samples[j].t < SPAN_MS) j--;
	let i = j - 1;
	while (i > 0 && samples[j].t - samples[i].t < SPAN_MS) i--;
	const a = samples[i];
	const b = samples[j];
	const dt1 = b.t - a.t;
	const dt2 = c.t - b.t;
	// Not enough history yet: the first samples include the skid as the Pencil lands.
	if (dt1 < SPAN_MS * 0.75 || dt2 < SPAN_MS * 0.75) return [];
	// Barely moving: the chords are a few pixel steps, too coarse to read a direction from
	// (and there's no lag worth hiding).
	if (Math.hypot(c.x - b.x, c.y - b.y) * o.pxPerUnit < 2 || Math.hypot(b.x - a.x, b.y - a.y) * o.pxPerUnit < 2) return [];
	const speed = Math.hypot(c.x - b.x, c.y - b.y) / dt2;
	const h1 = Math.atan2(b.y - a.y, b.x - a.x);
	const h2 = Math.atan2(c.y - b.y, c.x - b.x);
	const turn = wrapAngle(h2 - h1) / ((dt1 + dt2) / 2); // radians per ms

	const ahead = Math.min(o.maxAheadMs ?? 16, age + (o.frameMs ?? 8));
	// Too sharp a turn (a loop's tip, a reversal): any guess would be wrong.
	if (Math.abs(turn) * (ahead + dt2 / 2) > 0.6) return [];
	// The newest step heading somewhere else (a sudden stop or reversal inside the span).
	const p = samples[n - 2];
	if (Math.hypot(c.x - p.x, c.y - p.y) > 0 && Math.abs(wrapAngle(Math.atan2(c.y - p.y, c.x - p.x) - h2)) > 0.8) return [];

	// Walk along the arc: the chord b→c points along the curve half a chord ago.
	const maxDist = (o.maxDistPx ?? 8) / o.pxPerUnit;
	const stepMs = ahead / ARC_STEPS;
	const out: [number, number][] = [];
	let heading = h2 + (turn * dt2) / 2;
	let x = c.x;
	let y = c.y;
	let travelled = 0;
	for (let k = 0; k < ARC_STEPS; k++) {
		const step = Math.min(speed * stepMs, maxDist - travelled);
		if (step <= 0) break;
		// Each step is a chord of the arc: it points the way the curve faces halfway along.
		const mid = heading + (turn * stepMs) / 2;
		x += Math.cos(mid) * step;
		y += Math.sin(mid) * step;
		heading += turn * stepMs;
		travelled += step;
		out.push([x, y]);
	}
	if (travelled * o.pxPerUnit < 0.5) return [];
	return out;
}
