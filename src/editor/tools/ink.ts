import { eraserHitsStroke, strokeBounds } from '../../geometry';
import { DEFAULT_CONTRAST, InkStroke, InkTool, LineDash, newId, RemovedStroke, ShapeKind } from '../../model';
import { drawStroke, nibEdge } from '../../render';
import { predictAhead, TimedPoint } from '../../predict';
import { isScribble, recognizeShape, straightLine } from '../../shapes';
import type { EditorContext, LiveDraw, PagePoint, PageSlot, ToolHandler } from '../types';

interface LiveStroke {
	slot: PageSlot;
	tool: InkTool;
	color: string;
	width: number;
	pts: number[];
	shape?: ShapeKind;
	nib?: 'fountain' | 'brush';
	nibAngle?: number;
	/** Fountain: the nib angle at each point. */
	nibs?: number[];
	contrast?: number;
	opacity?: number;
	dash?: LineDash;
	tilt?: number[];
}

/** The stroke as drawn, ready to save. */
function toStroke(live: LiveStroke): InkStroke {
	const stroke: InkStroke = {
		id: newId(),
		tool: live.tool,
		color: live.color,
		width: live.width,
		t: Date.now(),
		pts: live.pts,
	};
	if (live.shape) stroke.shape = live.shape;
	else if (live.nib) {
		stroke.nib = live.nib;
		if (live.nibAngle !== undefined) stroke.nibAngle = live.nibAngle;
		if (live.nibs && live.nibs.length === live.pts.length / 3) {
			// A nib that never turned is just its angle (smaller file, same look).
			if (new Set(live.nibs).size > 1) stroke.nibs = live.nibs;
			else if (live.nibs.length) stroke.nibAngle = live.nibs[0];
		}
		if (live.contrast !== undefined) stroke.contrast = live.contrast;
	}
	if (live.opacity !== undefined) stroke.opacity = live.opacity;
	if (live.dash) stroke.dash = live.dash;
	if (live.tilt && live.tilt.length === live.pts.length / 3) stroke.tilt = live.tilt;
	return stroke;
}

/** How upright the Pencil is: 0 = lying flat, 1 = straight up. */
function upright(p: PagePoint): number {
	return Math.round(Math.max(0, Math.min(1, (p.altitude ?? Math.PI / 2) / (Math.PI / 2))) * 100) / 100;
}

/** Pen and highlighter. Hold the Pencil still at the end of a stroke to snap it to a shape. */
export class InkHandler implements ToolHandler {
	private live: LiveStroke | null = null;
	/** Running (doubled-angle) average of the Pencil's azimuth, for the fountain nib. */
	private az = { c: 0, s: 0, w: 0 };
	/** The nib's current angle as a doubled-angle vector: follows the Pencil as it turns. */
	private nibNow = { c: 1, s: 0 };
	private startedAt = 0;
	/** Recent samples with times, for prediction. */
	private samples: TimedPoint[] = [];
	private retractTimer = 0;

	constructor(private readonly ctx: EditorContext, private readonly tool: InkTool) {}

	begin(p: PagePoint): void {
		const style = this.ctx.prefs[this.tool];
		this.live = {
			slot: p.slot,
			tool: this.tool,
			color: style.color,
			width: style.width,
			pts: [p.x, p.y, p.pressure],
		};
		if (this.tool === 'pen' && (style.nib === 'fountain' || style.nib === 'brush')) this.live.nib = style.nib;
		if (this.live.nib === 'fountain' && style.contrast !== undefined && style.contrast !== DEFAULT_CONTRAST) this.live.contrast = style.contrast;
		if (style.opacity !== undefined && style.opacity < 1) this.live.opacity = style.opacity;
		if (style.dash) this.live.dash = style.dash;
		if (this.tool === 'pencil' && p.altitude !== undefined) this.live.tilt = [upright(p)];
		this.az = { c: 0, s: 0, w: 0 };
		if (this.live.nib === 'fountain' && this.ctx.followPencilAngle) {
			// Start where the nib was last seen (hovering, or the last stroke), then follow the Pencil.
			const start = this.ctx.startNibAngle();
			this.nibNow = { c: Math.cos(2 * start), s: Math.sin(2 * start) };
			this.live.nibs = [];
		}
		this.startedAt = performance.now();
		this.samples = [{ x: p.x, y: p.y, t: p.t ?? performance.now() }];
		this.trackAngle(p);
		this.pushNib();
		this.ctx.requestLive();
	}

	/** The nib angle at the point just added. */
	private pushNib(): void {
		this.live?.nibs?.push(Math.round((Math.atan2(this.nibNow.s, this.nibNow.c) / 2) * 100) / 100);
	}

	/** The fountain nib's angle at the tip right now (null when not drawing with it). */
	nibAngle(): number | null {
		const live = this.live;
		if (live?.nib !== 'fountain') return null;
		if (live.nibs?.length) return live.nibs[live.nibs.length - 1];
		return live.nibAngle ?? null;
	}

	move(p: PagePoint): void {
		const live = this.live;
		if (!live) return;
		if (live.shape) {
			// After snapping, a straight line keeps following the Pencil; other shapes stay put.
			if (live.shape === 'line') {
				live.pts[3] = p.x;
				live.pts[4] = p.y;
				this.ctx.requestLive();
			}
			return;
		}
		this.samples.push({ x: p.x, y: p.y, t: p.t ?? performance.now() });
		if (this.samples.length > 12) this.samples.shift();
		const n = live.pts.length;
		const minDist = 0.4 / this.ctx.scaleOf(live.slot);
		if (Math.hypot(p.x - live.pts[n - 3], p.y - live.pts[n - 2]) < minDist) return;
		live.pts.push(p.x, p.y, p.pressure);
		live.tilt?.push(upright(p));
		this.trackAngle(p);
		this.pushNib();
		this.ctx.requestLive();
	}

	/**
	 * Fountain nib follows the Pencil: the nib edge sits across the barrel.
	 * Axis average (angles doubled), weighted by tilt since an upright Pencil's azimuth is noise.
	 */
	private trackAngle(p: PagePoint): void {
		const live = this.live;
		if (live?.nib !== 'fountain' || !this.ctx.followPencilAngle || p.azimuth === undefined) return;
		const w = 1 - upright(p);
		if (w < 0.05) return;
		this.az.c += w * Math.cos(2 * p.azimuth);
		this.az.s += w * Math.sin(2 * p.azimuth);
		this.az.w += w;
		// The nib turns with the Pencil: follow its azimuth, smoothed over a few samples
		// (more readily the more the Pencil leans; held upright its azimuth is noise).
		const edge = nibEdge(p.azimuth);
		const k = 0.35 * Math.min(1, w / 0.4);
		this.nibNow = {
			c: this.nibNow.c + (Math.cos(2 * edge) - this.nibNow.c) * k,
			s: this.nibNow.s + (Math.sin(2 * edge) - this.nibNow.s) * k,
		};
		if (this.az.w < 0.3) return;
		live.nibAngle = Math.round(nibEdge(Math.atan2(this.az.s, this.az.c) / 2) * 100) / 100;
	}

	hold(): void {
		const live = this.live;
		if (!live || live.shape || !this.ctx.holdShapes) return;
		const shape = this.tool === 'highlighter' ? straightLine(live.pts) : recognizeShape(live.pts);
		if (!shape) return;
		live.pts = shape.pts;
		live.shape = shape.kind;
		live.tilt = undefined;
		live.nibs = undefined;
		this.ctx.requestLive();
	}

	end(): void {
		const live = this.live;
		this.live = null;
		if (!live) return;
		if (live.tool === 'pen' && !live.shape && this.ctx.scribbleErase && this.scribbleErase(live)) return;
		this.ctx.commit({ addStrokes: [{ page: live.slot.key, stroke: toStroke(live) }] });
		this.ctx.requestLive();
	}

	detach(): InkStroke | null {
		const live = this.live;
		this.live = null;
		this.ctx.requestLive();
		return live ? toStroke(live) : null;
	}

	/**
	 * A zigzag scribbled over ink erases the strokes it covers instead of drawing.
	 * A stroke only goes if the scribble touches it AND covers most of it, so
	 * scribbling near the end of a long line leaves the line alone.
	 */
	private scribbleErase(live: LiveStroke): boolean {
		// Measured in screen pixels, so it behaves the same at any zoom.
		// Speed matters too: scribbles are fast, handwriting is slow.
		if (!isScribble(live.pts, this.ctx.scribbleSensitivity, this.ctx.scaleOf(live.slot), performance.now() - this.startedAt)) return false;
		const reach = Math.max(live.width, 2);
		const p = live.pts;
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (let i = 0; i < p.length; i += 3) {
			minX = Math.min(minX, p[i]);
			maxX = Math.max(maxX, p[i]);
			minY = Math.min(minY, p[i + 1]);
			maxY = Math.max(maxY, p[i + 1]);
		}
		const pad = reach * 2;
		const covered = (s: InkStroke) => {
			const b = strokeBounds(s);
			if (b.minX >= minX - pad && b.maxX <= maxX + pad && b.minY >= minY - pad && b.maxY <= maxY + pad) return true;
			let inside = 0;
			for (let i = 0; i < s.pts.length; i += 3) {
				if (s.pts[i] >= minX - pad && s.pts[i] <= maxX + pad && s.pts[i + 1] >= minY - pad && s.pts[i + 1] <= maxY + pad) inside++;
			}
			return inside >= (s.pts.length / 3) * 0.5;
		};
		const hits: RemovedStroke[] = [];
		this.ctx.doc.strokesOn(live.slot.key).forEach((s, index) => {
			if (!covered(s)) return;
			for (let i = 0; i + 5 < p.length; i += 3) {
				if (eraserHitsStroke(s, p[i], p[i + 1], p[i + 3], p[i + 4], reach)) {
					hits.push({ page: live.slot.key, index, stroke: s });
					return;
				}
			}
		});
		if (!hits.length) return false; // nothing underneath: keep it as a drawing
		this.ctx.commit({ removeStrokes: hits });
		this.ctx.toast(`Scribble erased ${hits.length} stroke${hits.length > 1 ? 's' : ''} (undo to restore)`);
		this.ctx.requestLive();
		return true;
	}

	cancel(): void {
		this.live = null;
		this.ctx.requestLive();
	}

	drawLive(L: LiveDraw): void {
		const live = this.live;
		if (!live) return;
		const predicted = this.ctx.inkPrediction && !live.shape ? predictAhead(this.samples, performance.now(), { pxPerUnit: L.scaleOf(live.slot) }) : [];
		let drawn: typeof live = live;
		if (predicted.length) {
			// The guess is drawn as a short extension of the real stroke (never saved).
			const pressure = live.pts[live.pts.length - 1];
			const tilt = live.tilt;
			const nibs = live.nibs;
			drawn = {
				...live,
				pts: live.pts.concat(predicted.flatMap(([x, y]) => [x, y, pressure])),
				tilt: tilt ? tilt.concat(predicted.map(() => tilt[tilt.length - 1])) : undefined,
				nibs: nibs?.length ? nibs.concat(predicted.map(() => nibs[nibs.length - 1])) : nibs,
			};
			// If the Pencil stops, pull the guess back in.
			window.clearTimeout(this.retractTimer);
			this.retractTimer = window.setTimeout(() => this.ctx.requestLive(), 45);
		}
		const ctx = L.ink(live.slot, inkBounds(drawn));
		if (ctx) drawStroke(ctx, drawn, false);
	}
}

/** Page-unit box around everything a stroke can paint (pencil tilt widens it most). */
function inkBounds(stroke: { pts: number[]; width: number }): { minX: number; minY: number; maxX: number; maxY: number } {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	const p = stroke.pts;
	for (let i = 0; i + 2 < p.length; i += 3) {
		minX = Math.min(minX, p[i]);
		maxX = Math.max(maxX, p[i]);
		minY = Math.min(minY, p[i + 1]);
		maxY = Math.max(maxY, p[i + 1]);
	}
	const pad = stroke.width * 2.5 + 1;
	return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}
