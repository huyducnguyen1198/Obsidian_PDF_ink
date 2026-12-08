import type { EditorContext, LiveDraw, PagePoint, PageSlot, ToolHandler } from '../types';

const FADE_MS = 900;

interface Trail {
	slot: PageSlot;
	pts: number[];
	ended: number;
}

/** Laser pointer: a glowing trail that fades shortly after you lift the Pencil. Never saved. */
export class LaserHandler implements ToolHandler {
	private trails: Trail[] = [];
	private current: Trail | null = null;

	constructor(private readonly ctx: EditorContext) {}

	begin(p: PagePoint): void {
		this.current = { slot: p.slot, pts: [p.x, p.y], ended: 0 };
		this.trails.push(this.current);
		this.ctx.requestLive();
	}

	move(p: PagePoint): void {
		this.current?.pts.push(p.x, p.y);
		this.ctx.requestLive();
	}

	end(): void {
		if (this.current) this.current.ended = performance.now();
		this.current = null;
		this.ctx.requestLive();
	}

	cancel(): void {
		this.end();
	}

	animating(): boolean {
		return this.trails.length > 0;
	}

	deactivate(): void {
		this.trails = [];
		this.current = null;
	}

	drawLive(L: LiveDraw): void {
		const now = performance.now();
		this.trails = this.trails.filter((t) => !t.ended || now - t.ended < FADE_MS);
		const c = L.ctx;
		for (const t of this.trails) {
			if (t.pts.length < 2 || !L.page(t.slot)) continue;
			const k = L.scaleOf(t.slot);
			const alpha = t.ended ? 1 - (now - t.ended) / FADE_MS : 1;
			c.save();
			c.globalAlpha = Math.max(0, alpha);
			c.lineCap = 'round';
			c.lineJoin = 'round';
			c.shadowColor = 'rgba(255,40,40,0.9)';
			c.shadowBlur = 10;
			c.strokeStyle = '#ff3b30';
			c.lineWidth = 4 / k;
			c.beginPath();
			c.moveTo(t.pts[0], t.pts[1]);
			for (let i = 2; i < t.pts.length; i += 2) c.lineTo(t.pts[i], t.pts[i + 1]);
			if (t.pts.length === 2) c.lineTo(t.pts[0] + 0.01, t.pts[1]);
			c.stroke();
			c.shadowBlur = 0;
			c.strokeStyle = '#fff3f0';
			c.lineWidth = 1.5 / k;
			c.stroke();
			c.restore();
		}
	}
}
