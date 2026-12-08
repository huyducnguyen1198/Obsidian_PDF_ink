import { analyzeScribble, SCRIBBLE_LEVELS, ScribbleSensitivity } from '../shapes';

export interface ScribbleSample {
	t: number;
	/** What the person meant: a scribble to erase, or ordinary writing. */
	label: 'scribble' | 'writing';
	sensitivity: ScribbleSensitivity;
	detected: Record<ScribbleSensitivity, boolean>;
	legs: number;
	alternation: number;
	/** Average back-and-forth stroke length in px. */
	legLength: number;
	/** How long the stroke took (for speed-based tuning). */
	durationMs: number;
	pts: number[];
}

export interface ScribblePadHost {
	sensitivity(): ScribbleSensitivity;
	setSensitivity(s: ScribbleSensitivity): void;
	/** Store a practice stroke so detection can be tuned to real handwriting. */
	saveSample?(sample: ScribbleSample): void;
}

const LEVELS: ScribbleSensitivity[] = ['easy', 'normal', 'strict'];
const LABELS: Record<ScribbleSensitivity, string> = { easy: 'Easy', normal: 'Normal', strict: 'Strict' };

/**
 * Practice area for scribble-to-erase: scribble over the sample words and see
 * straight away whether PDF Ink would erase them, and why.
 */
export class ScribblePad {
	readonly el: HTMLDivElement;
	private canvas: HTMLCanvasElement;
	private results: HTMLDivElement;
	private mode: ScribbleSample['label'] = 'scribble';
	private strokes: { pts: number[]; ok: boolean }[] = [];
	private current: number[] | null = null;
	private startedAt = 0;
	private dpr = 1;

	constructor(parent: HTMLElement, private readonly host: ScribblePadHost) {
		this.el = parent.createDiv({ cls: 'pdf-ink-scribble-pad' });
		this.el.createEl('p', {
			cls: 'pdf-ink-pad-help',
			text: 'Scribble back and forth over a gray word, the way you would to erase it. Green means PDF Ink would erase it.',
		});

		const controls = this.el.createDiv({ cls: 'pdf-ink-pad-controls' });
		const modeRow = controls.createDiv({ cls: 'pdf-ink-menu-row' });
		const modeBtn = (label: ScribbleSample['label'], text: string) => {
			const b = modeRow.createEl('button', { cls: 'pdf-ink-chip', text, attr: { type: 'button' } });
			b.addEventListener('click', () => {
				this.mode = label;
				for (const c of Array.from(modeRow.children)) c.removeClass('is-active');
				b.addClass('is-active');
			});
			if (label === this.mode) b.addClass('is-active');
		};
		modeBtn('scribble', 'I’m scribbling to erase');
		modeBtn('writing', 'I’m writing normally');

		const levelRow = controls.createDiv({ cls: 'pdf-ink-menu-row' });
		levelRow.createSpan({ cls: 'pdf-ink-pad-label', text: 'Sensitivity:' });
		for (const level of LEVELS) {
			const b = levelRow.createEl('button', { cls: 'pdf-ink-chip', text: LABELS[level], attr: { type: 'button', 'data-level': level } });
			b.toggleClass('is-active', level === host.sensitivity());
			b.addEventListener('click', () => {
				host.setSensitivity(level);
				for (const c of Array.from(levelRow.querySelectorAll('[data-level]'))) c.toggleClass('is-active', c === b);
				this.redraw();
			});
		}
		const clear = levelRow.createEl('button', { cls: 'pdf-ink-chip', text: 'Clear', attr: { type: 'button' } });
		clear.addEventListener('click', () => {
			this.strokes = [];
			this.results.empty();
			this.redraw();
		});

		this.canvas = this.el.createEl('canvas', { cls: 'pdf-ink-pad-canvas' });
		this.results = this.el.createDiv({ cls: 'pdf-ink-pad-results' });
		this.el.createEl('p', {
			cls: 'pdf-ink-pad-note',
			text: 'Practice strokes are kept in scribble-samples.json in the plugin folder, so the detection can be tuned to your handwriting. They stay in your vault.',
		});
		this.attachInput();
		window.requestAnimationFrame(() => this.resize());
	}

	private resize(): void {
		const w = Math.max(280, Math.min(720, this.el.clientWidth || 600));
		const h = 280;
		this.dpr = window.devicePixelRatio || 1;
		this.canvas.style.width = `${w}px`;
		this.canvas.style.height = `${h}px`;
		this.canvas.width = Math.round(w * this.dpr);
		this.canvas.height = Math.round(h * this.dpr);
		this.redraw();
	}

	private attachInput(): void {
		const c = this.canvas;
		const point = (e: PointerEvent) => {
			const r = c.getBoundingClientRect();
			return [e.clientX - r.left, e.clientY - r.top, 0.5];
		};
		c.addEventListener('pointerdown', (e) => {
			if (e.pointerType === 'mouse' && e.button !== 0) return;
			c.setPointerCapture(e.pointerId);
			this.current = point(e);
			this.startedAt = performance.now();
			e.preventDefault();
		});
		c.addEventListener('pointermove', (e) => {
			if (!this.current) return;
			const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
			for (const ev of events.length ? events : [e]) this.current.push(...point(ev));
			this.redraw();
		});
		const end = () => {
			const pts = this.current;
			this.current = null;
			if (pts && pts.length >= 6) this.finish(pts);
			this.redraw();
		};
		c.addEventListener('pointerup', end);
		c.addEventListener('pointercancel', end);
	}

	private finish(pts: number[]): void {
		const level = this.host.sensitivity();
		const durationMs = Math.round(performance.now() - this.startedAt);
		const analysis = analyzeScribble(pts, level, 1, durationMs);
		const detected = Object.fromEntries(LEVELS.map((l) => [l, analyzeScribble(pts, l, 1, durationMs).isScribble])) as Record<ScribbleSensitivity, boolean>;
		this.strokes.push({ pts, ok: analysis.isScribble });
		const row = this.results.createDiv({ cls: 'pdf-ink-pad-result' });
		const wanted = this.mode === 'scribble';
		const good = analysis.isScribble === wanted;
		row.toggleClass('is-good', good);
		row.toggleClass('is-bad', !good);
		const verdict = wanted
			? analysis.isScribble
				? '✓ Would erase.'
				: `✗ Would not erase. ${analysis.reason}.`
			: analysis.isScribble
				? '⚠ This writing would be taken for a scribble.'
				: '✓ Treated as normal writing.';
		row.createDiv({ text: verdict });
		row.createDiv({
			cls: 'pdf-ink-pad-detail',
			text:
				`${analysis.legs} strokes ${analysis.axis} (need ${SCRIBBLE_LEVELS[level].legs}) · ` +
				`turns alternate ${Math.round(analysis.alternation * 100)}% (need ${Math.round(SCRIBBLE_LEVELS[level].alternation * 100)}%) · ` +
				`stroke length ${analysis.legLength} px (need ${SCRIBBLE_LEVELS[level].minLeg}) · ` +
				`speed ${analysis.speed ?? '?'} px/ms (need ${SCRIBBLE_LEVELS[level].minSpeed}) · ` +
				LEVELS.map((l) => `${LABELS[l]} ${detected[l] ? '✓' : '✗'}`).join('  '),
		});
		this.results.scrollTop = this.results.scrollHeight;
		this.host.saveSample?.({
			t: Date.now(),
			label: this.mode,
			sensitivity: level,
			detected,
			legs: analysis.legs,
			alternation: analysis.alternation,
			legLength: analysis.legLength,
			durationMs,
			pts: pts.map((v) => Math.round(v * 10) / 10),
		});
	}

	private redraw(): void {
		const ctx = this.canvas.getContext('2d');
		if (!ctx) return;
		const d = this.dpr;
		const w = this.canvas.width / d;
		const h = this.canvas.height / d;
		ctx.setTransform(d, 0, 0, d, 0, 0);
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, w, h);
		ctx.fillStyle = '#b8bcc6';
		ctx.font = '600 30px -apple-system, system-ui, sans-serif';
		ctx.textBaseline = 'middle';
		const words = ['mistake', 'oops', 'erase me', 'wrong', 'typo'];
		words.forEach((word, i) => ctx.fillText(word, 24 + (i % 3) * (w / 3), 60 + Math.floor(i / 3) * 110));
		const draw = (pts: number[], color: string) => {
			ctx.strokeStyle = color;
			ctx.lineWidth = 2;
			ctx.lineCap = 'round';
			ctx.lineJoin = 'round';
			ctx.beginPath();
			ctx.moveTo(pts[0], pts[1]);
			for (let i = 3; i < pts.length; i += 3) ctx.lineTo(pts[i], pts[i + 1]);
			ctx.stroke();
		};
		for (const s of this.strokes) draw(s.pts, s.ok ? '#1f8a4c' : '#d62f2f');
		if (this.current) draw(this.current, '#1e1e1e');
	}
}
