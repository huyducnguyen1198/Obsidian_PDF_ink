import { eraserHitsStroke } from '../geometry';
import { History } from '../history';
import { InkDocument, InkStroke, InkTool, newStrokeId, RemovedStroke, round2 } from '../model';
import { PALETTES, ToolId, ToolPrefs, WIDTHS } from '../prefs';
import { drawStroke, drawStrokes } from '../render';
import { InkStore, TextStorage } from '../store';
import { IconFn, Toolbar } from './toolbar';

/** Everything the editor needs from its host (Obsidian, or a test page). */
export interface EditorHost {
	/** The pdf.js library object (`pdfjsLib`). */
	pdfjs: any;
	storage: TextStorage;
	/** Path of the ink sidecar file; read lazily so renames are picked up. */
	inkPath(): string;
	icon: IconFn;
	notify(message: string): void;
	prefs: ToolPrefs;
	savePrefs(prefs: ToolPrefs): void;
	twoFingerUndo: boolean;
	/** True on iPad/iPhone: Apple Pencil input is read from touch events. */
	isIOS: boolean;
	/** Called when the visible page changes (to persist the reading position). */
	onPageChange?(page: number): void;
}

interface PageSlot {
	index: number;
	/** Page size in PDF points (scale 1). */
	w: number;
	h: number;
	sizeKnown: boolean;
	el: HTMLDivElement;
	pdfCanvas: HTMLCanvasElement | null;
	inkCanvas: HTMLCanvasElement | null;
	/** Scale the PDF canvas was rendered at (0 = not rendered). */
	pdfScale: number;
	near: boolean;
	task: { cancel(): void } | null;
}

interface ActiveInput {
	source: 'touch' | 'pointer';
	pointerType: string;
	id: number;
	slot: PageSlot;
	rect: DOMRect;
	tool: ToolId;
	color: string;
	width: number;
	pts: number[];
	lastX: number;
	lastY: number;
	erased: RemovedStroke[];
}

const PAGE_GAP = 16;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 6;
const ERASER_RADIUS_PX = 10;
const SAVE_DEBOUNCE_MS = 800;
const SAVE_MAX_WAIT_MS = 5000;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Apple Pencil force is light for normal handwriting; lift the low end a bit. */
function pressureCurve(force: number): number {
	if (!(force > 0)) return 0.5;
	return round2(clamp(Math.pow(clamp(force, 0, 1), 0.65), 0.05, 1));
}

function isStylus(t: Touch): boolean {
	return (t as Touch & { touchType?: string }).touchType === 'stylus';
}

/**
 * A PDF with an ink layer: scrollable pages, Apple Pencil / mouse drawing,
 * stroke eraser, undo/redo, zoom, and auto-save to a sidecar JSON file.
 */
export class PdfInkEditor {
	private readonly root: HTMLDivElement;
	private readonly stage: HTMLDivElement;
	private readonly scroller: HTMLDivElement;
	private readonly pagesEl: HTMLDivElement;
	private readonly live: HTMLCanvasElement;
	private readonly indicator: HTMLDivElement;
	private readonly toolbar: Toolbar;

	private readonly doc = new InkDocument();
	private readonly history = new History();
	private readonly store: InkStore;
	private prefs: ToolPrefs;

	private pdf: any = null;
	private slots: PageSlot[] = [];
	/**
	 * CSS px per PDF point for a page as wide as the first page. Every page is
	 * shown at the same width (like a notebook), so each page has its own scale:
	 * see scaleOf().
	 */
	private zoom = 1;
	private refWidth = 1;
	private fitMode: 'width' | 'custom' = 'width';
	private observer: IntersectionObserver | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private rendering = false;
	private rerenderTimer = 0;
	private closed = false;

	private active: ActiveInput | null = null;
	private stylusSeen = false;
	private liveFrame = 0;
	private liveDpr = 1;
	private tap: { start: number; max: number; pos: Map<number, [number, number]>; moved: boolean } | null = null;
	private fingers = new Map<number, [number, number]>();
	private pinch: { startZoom: number; scale: number; x: number; y: number } | null = null;

	private saveTimer = 0;
	private firstDirtyAt = 0;
	private currentPage = 0;
	private scrollFrame = 0;
	private cleanup: (() => void)[] = [];

	constructor(parent: HTMLElement, private readonly host: EditorHost) {
		this.prefs = host.prefs;
		this.root = parent.createDiv({ cls: 'pdf-ink-root' });
		this.toolbar = new Toolbar(this.root, host.icon, {
			setTool: (t) => this.setTool(t),
			setColor: (c) => this.setStyle({ color: c }),
			setSize: (i) => this.setStyle({ size: i }),
			undo: () => this.undo(),
			redo: () => this.redo(),
			zoomOut: () => this.zoomBy(1 / 1.25),
			zoomIn: () => this.zoomBy(1.25),
			fitWidth: () => this.fitWidth(),
		});
		this.stage = this.root.createDiv({ cls: 'pdf-ink-stage' });
		this.scroller = this.stage.createDiv({ cls: 'pdf-ink-scroller' });
		this.pagesEl = this.scroller.createDiv({ cls: 'pdf-ink-pages' });
		this.live = this.stage.createEl('canvas', { cls: 'pdf-ink-live' });
		this.indicator = this.stage.createDiv({ cls: 'pdf-ink-indicator' });

		this.store = new InkStore(host.storage, () => host.inkPath(), this.doc, {
			onRemoteChange: () => this.redrawAllInk(),
			onError: (err) => this.reportError(err),
		});
		this.refreshToolbar();
	}

	// -----------------------------------------------------------------------
	// Lifecycle
	// -----------------------------------------------------------------------

	async open(data: ArrayBuffer, initialPage = 0): Promise<void> {
		const pdfjs = this.host.pdfjs;
		const [pdf] = await Promise.all([
			pdfjs.getDocument({ data: new Uint8Array(data) }).promise,
			this.store.load(),
		]);
		if (this.closed) {
			pdf.destroy();
			return;
		}
		this.pdf = pdf;

		const first = await pdf.getPage(1);
		if (this.closed) return;
		const vp = first.getViewport({ scale: 1 });
		this.refWidth = vp.width;
		for (let i = 0; i < pdf.numPages; i++) {
			const el = this.pagesEl.createDiv({ cls: 'pdf-ink-page' });
			el.dataset.index = String(i);
			this.slots.push({
				index: i, w: vp.width, h: vp.height, sizeKnown: i === 0, el,
				pdfCanvas: null, inkCanvas: null, pdfScale: 0, near: false, task: null,
			});
		}

		this.zoom = this.computeFitZoom();
		this.layout();
		this.attachInput();
		this.observePages();
		this.resizeLive();
		if (initialPage > 0) this.goToPage(initialPage);
		this.updateIndicator();
		this.refreshToolbar();
		void this.scanPageSizes();
	}

	/** Saves pending ink and frees everything. Safe to call more than once. */
	async close(): Promise<void> {
		if (this.closed) return;
		if (this.active) this.endInput();
		this.closed = true;
		window.clearTimeout(this.saveTimer);
		window.clearTimeout(this.rerenderTimer);
		cancelAnimationFrame(this.liveFrame);
		cancelAnimationFrame(this.scrollFrame);
		this.observer?.disconnect();
		this.resizeObserver?.disconnect();
		for (const fn of this.cleanup) fn();
		this.cleanup = [];
		if (this.store.dirty) await this.store.sync();
		for (const slot of this.slots) this.releaseSlot(slot);
		this.live.width = this.live.height = 0;
		this.slots = [];
		try {
			await this.pdf?.destroy();
		} catch {
			/* already gone */
		}
		this.pdf = null;
		this.root.remove();
	}

	/** Saves now (e.g. when the app goes to the background). */
	async flush(): Promise<void> {
		window.clearTimeout(this.saveTimer);
		this.firstDirtyAt = 0;
		if (this.store.dirty) await this.store.sync();
	}

	/** The sidecar changed on disk (another device, or a sync tool): merge it in. */
	externalChange(): void {
		if (!this.closed) void this.store.sync();
	}

	getCurrentPage(): number {
		return this.currentPage;
	}

	// -----------------------------------------------------------------------
	// Tools, undo/redo
	// -----------------------------------------------------------------------

	setTool(tool: ToolId): void {
		this.prefs.tool = tool;
		this.prefsChanged();
	}

	private setStyle(change: { color?: string; size?: number }): void {
		const tool = this.prefs.tool;
		if (tool === 'eraser') return;
		const style = this.prefs[tool];
		if (change.color !== undefined) {
			style.color = change.color;
			const inPalette = PALETTES[tool].some((c) => c.toLowerCase() === change.color!.toLowerCase());
			if (!inPalette) this.prefs.customColor[tool] = change.color;
		}
		if (change.size !== undefined) style.size = change.size;
		this.prefsChanged();
	}

	private prefsChanged(): void {
		this.host.savePrefs(this.prefs);
		this.refreshToolbar();
	}

	undo(): void {
		if (this.active) return;
		const pages = this.history.undo(this.doc);
		if (pages) this.afterEdit(pages);
	}

	redo(): void {
		if (this.active) return;
		const pages = this.history.redo(this.doc);
		if (pages) this.afterEdit(pages);
	}

	private afterEdit(pages: Set<number>): void {
		for (const p of pages) {
			const slot = this.slots[p];
			if (slot) this.redrawInk(slot);
		}
		this.refreshToolbar();
		this.saveSoon();
	}

	private refreshToolbar(): void {
		this.toolbar.update(this.prefs, this.history.canUndo, this.history.canRedo);
		this.root.dataset.tool = this.prefs.tool;
	}

	// -----------------------------------------------------------------------
	// Saving
	// -----------------------------------------------------------------------

	private saveSoon(): void {
		if (this.closed) return;
		const now = Date.now();
		if (!this.firstDirtyAt) this.firstDirtyAt = now;
		window.clearTimeout(this.saveTimer);
		const wait = Math.min(SAVE_DEBOUNCE_MS, Math.max(0, this.firstDirtyAt + SAVE_MAX_WAIT_MS - now));
		this.toolbar.setStatus('Editing…');
		this.saveTimer = window.setTimeout(() => void this.saveNow(), wait);
	}

	private async saveNow(): Promise<void> {
		this.firstDirtyAt = 0;
		this.toolbar.setStatus('Saving…');
		await this.store.sync();
		if (this.closed) return;
		if (this.store.isReadOnly) this.toolbar.setStatus('Read-only', 'This ink file was made by a newer PDF Ink version.');
		else if (this.store.dirty) this.saveSoon();
		else this.toolbar.setStatus('Saved', 'Ink is saved automatically next to the PDF.');
	}

	private reportError(err: unknown): void {
		console.error('[PDF Ink]', err);
		const msg = err instanceof Error ? err.message : String(err);
		this.host.notify(`PDF Ink: ${msg}`);
		if (!this.closed) this.toolbar.setStatus('Not saved', msg);
	}

	// -----------------------------------------------------------------------
	// Layout & zoom
	// -----------------------------------------------------------------------

	private computeFitZoom(): number {
		const avail = Math.max(100, this.scroller.clientWidth - 2 * PAGE_GAP);
		return clamp(avail / this.refWidth, MIN_ZOOM, MAX_ZOOM);
	}

	/** CSS px per PDF point for this page (all pages share one display width). */
	private scaleOf(slot: PageSlot): number {
		return (this.zoom * this.refWidth) / slot.w;
	}

	private sizeSlotEl(slot: PageSlot): void {
		const k = this.scaleOf(slot);
		slot.el.style.width = `${Math.round(slot.w * k)}px`;
		slot.el.style.height = `${Math.round(slot.h * k)}px`;
	}

	private layout(): void {
		for (const s of this.slots) this.sizeSlotEl(s);
	}

	fitWidth(): void {
		this.fitMode = 'width';
		this.setZoom(this.computeFitZoom());
	}

	zoomBy(factor: number, clientX?: number, clientY?: number): void {
		this.fitMode = 'custom';
		this.setZoom(this.zoom * factor, clientX, clientY);
	}

	/** Changes zoom, keeping the PDF point under (clientX, clientY) in place. */
	private setZoom(zoom: number, clientX?: number, clientY?: number): void {
		zoom = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
		if (!this.slots.length || Math.abs(zoom - this.zoom) < 1e-4) return;
		const sr = this.scroller.getBoundingClientRect();
		const ax = clientX ?? sr.left + sr.width / 2;
		const ay = clientY ?? sr.top + sr.height / 2;
		const anchor = this.pagePointAt(ax, ay);

		this.zoom = zoom;
		this.layout();

		if (anchor) {
			const r = anchor.slot.el.getBoundingClientRect();
			const k = this.scaleOf(anchor.slot);
			this.scroller.scrollLeft += r.left + anchor.x * k - ax;
			this.scroller.scrollTop += r.top + anchor.y * k - ay;
		}
		// Existing canvases stretch with their page; re-render sharp once zooming settles.
		window.clearTimeout(this.rerenderTimer);
		this.rerenderTimer = window.setTimeout(() => {
			this.redrawAllInk();
			this.pump();
		}, 180);
	}

	/** Finds the page under a screen point and the point's position in PDF units. */
	private pagePointAt(clientX: number, clientY: number): { slot: PageSlot; x: number; y: number } | null {
		let best: PageSlot | null = null;
		let bestDist = Infinity;
		for (const s of this.slots) {
			const r = s.el.getBoundingClientRect();
			const d = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
			if (d < bestDist) {
				bestDist = d;
				best = s;
				if (d === 0) break;
			}
		}
		if (!best) return null;
		const r = best.el.getBoundingClientRect();
		const k = this.scaleOf(best);
		return { slot: best, x: (clientX - r.left) / k, y: (clientY - r.top) / k };
	}

	goToPage(page: number): void {
		const slot = this.slots[clamp(Math.round(page), 0, this.slots.length - 1)];
		if (!slot) return;
		this.scroller.scrollTop = slot.el.offsetTop - PAGE_GAP / 2;
	}

	private onContainerResize(): void {
		this.resizeLive();
		if (this.fitMode === 'width' && this.slots.length) this.setZoom(this.computeFitZoom());
	}

	private resizeLive(): void {
		const dpr = window.devicePixelRatio || 1;
		const w = Math.max(1, Math.round(this.stage.clientWidth * dpr));
		const h = Math.max(1, Math.round(this.stage.clientHeight * dpr));
		if (this.live.width !== w || this.live.height !== h) {
			this.live.width = w;
			this.live.height = h;
		}
		this.liveDpr = dpr;
	}

	private updateIndicator(): void {
		if (!this.slots.length) return;
		const mid = this.scroller.scrollTop + this.scroller.clientHeight / 2;
		let page = 0;
		for (const s of this.slots) {
			if (s.el.offsetTop <= mid) page = s.index;
			else break;
		}
		this.indicator.setText(`${page + 1} / ${this.slots.length}`);
		if (page !== this.currentPage) {
			this.currentPage = page;
			this.host.onPageChange?.(page);
		}
	}

	// -----------------------------------------------------------------------
	// PDF + ink rendering (only pages near the viewport keep canvases)
	// -----------------------------------------------------------------------

	private observePages(): void {
		this.observer = new IntersectionObserver(
			(entries) => {
				for (const e of entries) {
					const slot = this.slots[Number((e.target as HTMLElement).dataset.index)];
					if (!slot) continue;
					slot.near = e.isIntersecting;
					if (slot.near) this.redrawInk(slot);
					else this.releaseSlot(slot);
				}
				this.pump();
			},
			{ root: this.scroller, rootMargin: '75% 0px 75% 0px' },
		);
		for (const s of this.slots) this.observer.observe(s.el);

		this.resizeObserver = new ResizeObserver(() => this.onContainerResize());
		this.resizeObserver.observe(this.stage);
	}

	/** Canvas resolution for a page: device pixels, capped to keep iPad memory in check. */
	private outputScale(cssW: number, cssH: number): number {
		const dpr = window.devicePixelRatio || 1;
		const maxPixels = this.host.isIOS ? 6_000_000 : 16_000_000;
		return Math.min(dpr, Math.sqrt(maxPixels / Math.max(1, cssW * cssH)));
	}

	/** Renders PDF pages one at a time, nearest to the viewport centre first. */
	private pump(): void {
		if (this.rendering || this.closed || !this.pdf) return;
		const center = this.scroller.scrollTop + this.scroller.clientHeight / 2;
		let next: PageSlot | null = null;
		let bestDist = Infinity;
		for (const s of this.slots) {
			if (!s.near || s.pdfScale === this.scaleOf(s)) continue;
			const d = Math.abs(s.el.offsetTop + s.el.offsetHeight / 2 - center);
			if (d < bestDist) {
				bestDist = d;
				next = s;
			}
		}
		if (!next) return;
		this.rendering = true;
		this.renderPdf(next)
			.catch((err) => {
				if (err?.name !== 'RenderingCancelledException') console.error('[PDF Ink] render failed', err);
			})
			.finally(() => {
				this.rendering = false;
				this.pump();
			});
	}

	private async renderPdf(slot: PageSlot): Promise<void> {
		const page = await this.pdf.getPage(slot.index + 1);
		if (this.closed || !slot.near) return;
		const base = page.getViewport({ scale: 1 });
		if (!slot.sizeKnown) {
			slot.sizeKnown = true;
			if (Math.abs(base.width - slot.w) > 0.5 || Math.abs(base.height - slot.h) > 0.5) this.resizeSlot(slot, base.width, base.height);
		}
		const pageScale = this.scaleOf(slot);
		const viewport = page.getViewport({ scale: pageScale });
		const scale = this.outputScale(viewport.width, viewport.height);
		const canvas = document.createElement('canvas');
		canvas.className = 'pdf-ink-pdf';
		canvas.width = Math.max(1, Math.floor(viewport.width * scale));
		canvas.height = Math.max(1, Math.floor(viewport.height * scale));
		const ctx = canvas.getContext('2d', { alpha: false });
		if (!ctx) return;
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		const task = page.render({
			canvasContext: ctx,
			viewport,
			transform: scale !== 1 ? [scale, 0, 0, scale, 0, 0] : undefined,
		});
		slot.task = task;
		try {
			await task.promise;
		} finally {
			slot.task = null;
		}
		if (this.closed || !slot.near || pageScale !== this.scaleOf(slot)) {
			canvas.width = canvas.height = 0;
			return;
		}
		// Swap in the new canvas only when it is ready, so zooming never flashes blank.
		if (slot.pdfCanvas) {
			slot.pdfCanvas.replaceWith(canvas);
			slot.pdfCanvas.width = slot.pdfCanvas.height = 0;
		} else {
			slot.el.prepend(canvas);
		}
		slot.pdfCanvas = canvas;
		slot.pdfScale = pageScale;
	}

	private resizeSlot(slot: PageSlot, w: number, h: number): void {
		const before = slot.el.offsetTop < this.scroller.scrollTop;
		const oldH = slot.el.offsetHeight;
		slot.w = w;
		slot.h = h;
		this.sizeSlotEl(slot);
		if (slot.near) this.redrawInk(slot);
		if (before) this.scroller.scrollTop += slot.el.offsetHeight - oldH;
	}

	/** Reads every page's real size in the background (most PDFs are uniform). */
	private async scanPageSizes(): Promise<void> {
		for (const slot of this.slots) {
			if (this.closed || !this.pdf) return;
			if (slot.sizeKnown) continue;
			try {
				const page = await this.pdf.getPage(slot.index + 1);
				if (this.closed || slot.sizeKnown) continue;
				const vp = page.getViewport({ scale: 1 });
				slot.sizeKnown = true;
				if (Math.abs(vp.width - slot.w) > 0.5 || Math.abs(vp.height - slot.h) > 0.5) this.resizeSlot(slot, vp.width, vp.height);
			} catch {
				return;
			}
			await new Promise((r) => setTimeout(r, 0));
		}
	}

	private releaseSlot(slot: PageSlot): void {
		slot.task?.cancel();
		slot.task = null;
		for (const key of ['pdfCanvas', 'inkCanvas'] as const) {
			const c = slot[key];
			if (c) {
				c.width = c.height = 0;
				c.remove();
				slot[key] = null;
			}
		}
		slot.pdfScale = 0;
	}

	private ensureInkCanvas(slot: PageSlot): HTMLCanvasElement {
		const cssW = slot.w * this.scaleOf(slot);
		const cssH = slot.h * this.scaleOf(slot);
		const scale = this.outputScale(cssW, cssH);
		const pw = Math.max(1, Math.floor(cssW * scale));
		const ph = Math.max(1, Math.floor(cssH * scale));
		let c = slot.inkCanvas;
		if (!c) {
			c = slot.el.createEl('canvas', { cls: 'pdf-ink-ink' });
			slot.inkCanvas = c;
		}
		if (c.width !== pw || c.height !== ph) {
			c.width = pw;
			c.height = ph;
		}
		return c;
	}

	private inkContext(slot: PageSlot, canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
		const ctx = canvas.getContext('2d');
		if (!ctx) return null;
		ctx.setTransform(canvas.width / slot.w, 0, 0, canvas.height / slot.h, 0, 0);
		return ctx;
	}

	private redrawInk(slot: PageSlot): void {
		if (!slot.near) return;
		const strokes = this.doc.strokes(slot.index);
		if (!strokes.length) {
			if (slot.inkCanvas) {
				slot.inkCanvas.width = slot.inkCanvas.height = 0;
				slot.inkCanvas.remove();
				slot.inkCanvas = null;
			}
			return;
		}
		const canvas = this.ensureInkCanvas(slot);
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, canvas.width, canvas.height);
		ctx.setTransform(canvas.width / slot.w, 0, 0, canvas.height / slot.h, 0, 0);
		drawStrokes(ctx, strokes);
	}

	private redrawAllInk(): void {
		for (const s of this.slots) if (s.near) this.redrawInk(s);
	}

	/** Adds a freshly committed stroke to the page canvas without a full redraw. */
	private drawCommitted(slot: PageSlot, stroke: InkStroke): void {
		if (!slot.inkCanvas) {
			this.redrawInk(slot);
			return;
		}
		const canvas = this.ensureInkCanvas(slot);
		const ctx = this.inkContext(slot, canvas);
		if (!ctx) return;
		// Highlighter goes underneath existing handwriting.
		ctx.globalCompositeOperation = stroke.tool === 'highlighter' ? 'destination-over' : 'source-over';
		drawStroke(ctx, stroke);
		ctx.globalCompositeOperation = 'source-over';
	}

	// -----------------------------------------------------------------------
	// Input
	//  - iPad: Apple Pencil comes in as touch events with touchType "stylus";
	//    we block scrolling for those touches only, so fingers still scroll.
	//  - Desktop: mouse / pen via pointer events.
	// -----------------------------------------------------------------------

	private listen<K extends keyof HTMLElementEventMap>(
		target: HTMLElement,
		type: K,
		fn: (e: HTMLElementEventMap[K]) => void,
		options?: AddEventListenerOptions,
	): void {
		target.addEventListener(type, fn as EventListener, options);
		this.cleanup.push(() => target.removeEventListener(type, fn as EventListener, options));
	}

	private attachInput(): void {
		const el = this.scroller;
		const active = { passive: false };
		this.listen(el, 'touchstart', (e) => this.onTouchStart(e), active);
		this.listen(el, 'touchmove', (e) => this.onTouchMove(e), active);
		this.listen(el, 'touchend', (e) => this.onTouchEnd(e), active);
		this.listen(el, 'touchcancel', (e) => this.onTouchEnd(e), active);
		this.listen(el, 'pointerdown', (e) => this.onPointerDown(e), active);
		this.listen(el, 'pointermove', (e) => this.onPointerMove(e), active);
		this.listen(el, 'pointerup', (e) => this.onPointerUp(e));
		this.listen(el, 'pointercancel', (e) => this.onPointerUp(e));
		this.listen(el, 'wheel', (e) => this.onWheel(e), active);
		this.listen(el, 'scroll', () => this.onScroll(), { passive: true });
		this.listen(el, 'contextmenu', (e) => e.preventDefault());
		// Safari/iPadOS pinch gesture events (non-standard).
		this.listen(el, 'gesturestart' as keyof HTMLElementEventMap, (e) => this.onGesture(e as unknown as GestureLike, 'start'), active);
		this.listen(el, 'gesturechange' as keyof HTMLElementEventMap, (e) => this.onGesture(e as unknown as GestureLike, 'change'), active);
		this.listen(el, 'gestureend' as keyof HTMLElementEventMap, (e) => this.onGesture(e as unknown as GestureLike, 'end'), active);
		const onVisibility = () => {
			if (document.visibilityState === 'hidden') void this.flush();
		};
		document.addEventListener('visibilitychange', onVisibility);
		this.cleanup.push(() => document.removeEventListener('visibilitychange', onVisibility));
	}

	private onScroll(): void {
		if (this.scrollFrame) return;
		this.scrollFrame = requestAnimationFrame(() => {
			this.scrollFrame = 0;
			this.updateIndicator();
			this.pump();
		});
	}

	private onTouchStart(e: TouchEvent): void {
		const stylus = Array.from(e.changedTouches).find(isStylus);
		if (stylus) {
			e.preventDefault();
			e.stopPropagation();
			this.stylusSeen = true;
			if (this.active?.source === 'pointer' && this.active.pointerType === 'pen') this.abortInput();
			if (!this.active) {
				this.beginInput('touch', 'pen', stylus.identifier, stylus.clientX, stylus.clientY, pressureCurve(stylus.force), stylus.target);
			}
			return;
		}
		// Finger(s). While the Pencil is writing, a resting palm must not scroll.
		if (this.active) {
			e.preventDefault();
			return;
		}
		this.trackFingers(e, 'start');
	}

	private onTouchMove(e: TouchEvent): void {
		const a = this.active;
		if (a?.source === 'touch') {
			for (const t of Array.from(e.changedTouches)) {
				if (t.identifier === a.id) this.moveInput(t.clientX, t.clientY, pressureCurve(t.force));
			}
			e.preventDefault();
			e.stopPropagation();
			return;
		}
		if (Array.from(e.touches).some(isStylus)) {
			e.preventDefault();
			e.stopPropagation();
			return;
		}
		this.trackFingers(e, 'move');
	}

	private onTouchEnd(e: TouchEvent): void {
		const a = this.active;
		if (a?.source === 'touch') {
			const t = Array.from(e.changedTouches).find((x) => x.identifier === a.id);
			if (t) {
				e.preventDefault();
				e.stopPropagation();
				this.endInput();
				return;
			}
		}
		if (Array.from(e.changedTouches).some(isStylus)) {
			e.preventDefault();
			e.stopPropagation();
			return;
		}
		this.trackFingers(e, 'end');
	}

	/** Two-finger tap = undo, three-finger tap = redo (finger touches only). */
	private trackFingers(e: TouchEvent, phase: 'start' | 'move' | 'end'): void {
		const now = Date.now();
		for (const t of Array.from(e.changedTouches)) {
			if (phase === 'end') this.fingers.delete(t.identifier);
			else this.fingers.set(t.identifier, [t.clientX, t.clientY]);
		}
		if (!this.host.twoFingerUndo) return;
		if (phase === 'start') {
			if (!this.tap) this.tap = { start: now, max: 0, pos: new Map(), moved: false };
			for (const t of Array.from(e.changedTouches)) this.tap.pos.set(t.identifier, [t.clientX, t.clientY]);
			this.tap.max = Math.max(this.tap.max, Array.from(e.touches).filter((t) => !isStylus(t)).length);
		} else if (phase === 'move' && this.tap) {
			for (const t of Array.from(e.changedTouches)) {
				const p = this.tap.pos.get(t.identifier);
				if (p && Math.hypot(t.clientX - p[0], t.clientY - p[1]) > 12) this.tap.moved = true;
			}
		} else if (phase === 'end' && this.tap && Array.from(e.touches).filter((t) => !isStylus(t)).length === 0) {
			const tap = this.tap;
			this.tap = null;
			if (!tap.moved && !this.pinch && now - tap.start < 350) {
				if (tap.max === 2) this.undo();
				else if (tap.max === 3) this.redo();
			}
		}
	}

	private onPointerDown(e: PointerEvent): void {
		if (e.pointerType === 'touch') return;
		// On iPad the Pencil is handled through touch events (smoother, and lets fingers
		// scroll). Until the first stylus touch arrives we also accept pen pointer
		// events, so drawing still works if touch events ever lack `touchType`.
		if (e.pointerType === 'pen' && this.stylusSeen) return;
		if (e.pointerType === 'mouse' && e.button !== 0) return;
		if (this.active) return;
		const eraserButton = e.pointerType === 'pen' && (e.buttons & 32) !== 0;
		const pressure = e.pointerType === 'pen' ? pressureCurve(e.pressure) : 0.5;
		if (!this.beginInput('pointer', e.pointerType, e.pointerId, e.clientX, e.clientY, pressure, e.target, eraserButton ? 'eraser' : undefined)) return;
		try {
			this.scroller.setPointerCapture(e.pointerId);
		} catch {
			/* not all pointers can be captured */
		}
		e.preventDefault();
		e.stopPropagation();
	}

	private onPointerMove(e: PointerEvent): void {
		const a = this.active;
		if (!a || a.source !== 'pointer' || e.pointerId !== a.id) return;
		const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
		for (const ev of events.length ? events : [e]) {
			this.moveInput(ev.clientX, ev.clientY, a.pointerType === 'pen' ? pressureCurve(ev.pressure) : 0.5);
		}
		e.preventDefault();
	}

	private onPointerUp(e: PointerEvent): void {
		const a = this.active;
		if (!a || a.source !== 'pointer' || e.pointerId !== a.id) return;
		this.endInput();
	}

	private onWheel(e: WheelEvent): void {
		// Trackpad pinch (and Ctrl/⌘ + wheel) zooms.
		if (!e.ctrlKey && !e.metaKey) return;
		e.preventDefault();
		this.zoomBy(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
	}

	private onGesture(e: GestureLike, phase: 'start' | 'change' | 'end'): void {
		e.preventDefault();
		if (this.active) return;
		if (phase === 'start') {
			let x = 0;
			let y = 0;
			for (const [fx, fy] of this.fingers.values()) {
				x += fx;
				y += fy;
			}
			const n = this.fingers.size;
			const sr = this.scroller.getBoundingClientRect();
			this.pinch = {
				startZoom: this.zoom,
				scale: 1,
				x: n ? x / n : e.clientX ?? sr.left + sr.width / 2,
				y: n ? y / n : e.clientY ?? sr.top + sr.height / 2,
			};
			const pr = this.pagesEl.getBoundingClientRect();
			this.pagesEl.style.transformOrigin = `${this.pinch.x - pr.left}px ${this.pinch.y - pr.top}px`;
			return;
		}
		const p = this.pinch;
		if (!p) return;
		const target = clamp(p.startZoom * e.scale, MIN_ZOOM, MAX_ZOOM);
		p.scale = target / p.startZoom;
		if (phase === 'change') {
			this.pagesEl.style.transform = `scale(${p.scale})`;
			return;
		}
		this.pagesEl.style.transform = '';
		this.pagesEl.style.transformOrigin = '';
		this.pinch = null;
		this.fitMode = 'custom';
		this.setZoom(target, p.x, p.y);
	}

	private beginInput(
		source: ActiveInput['source'],
		pointerType: string,
		id: number,
		clientX: number,
		clientY: number,
		pressure: number,
		target: EventTarget | null,
		toolOverride?: ToolId,
	): boolean {
		if (this.pinch || this.store.isReadOnly) return false;
		const pageEl = (target instanceof Element ? target.closest('.pdf-ink-page') : null) as HTMLElement | null;
		const slot = pageEl ? this.slots[Number(pageEl.dataset.index)] : null;
		if (!slot) return false;
		const tool = toolOverride ?? this.prefs.tool;
		const rect = slot.el.getBoundingClientRect();
		const k = this.scaleOf(slot);
		const x = round2((clientX - rect.left) / k);
		const y = round2((clientY - rect.top) / k);
		const style = tool === 'eraser' ? null : this.prefs[tool];
		this.active = {
			source, pointerType, id, slot, rect, tool,
			color: style?.color ?? '#000000',
			width: style ? WIDTHS[tool as InkTool][style.size] ?? WIDTHS[tool as InkTool][1] : 0,
			pts: [x, y, pressure],
			lastX: x,
			lastY: y,
			erased: [],
		};
		if (tool === 'eraser') this.eraseAlong(x, y);
		this.scheduleLive();
		return true;
	}

	private moveInput(clientX: number, clientY: number, pressure: number): void {
		const a = this.active;
		if (!a) return;
		a.rect = a.slot.el.getBoundingClientRect();
		const k = this.scaleOf(a.slot);
		const x = round2((clientX - a.rect.left) / k);
		const y = round2((clientY - a.rect.top) / k);
		if (a.tool === 'eraser') {
			this.eraseAlong(x, y);
		} else {
			// Ignore sub-pixel jitter.
			const minDist = 0.4 / k;
			if (Math.hypot(x - a.lastX, y - a.lastY) < minDist) return;
			a.pts.push(x, y, pressure);
		}
		a.lastX = x;
		a.lastY = y;
		this.scheduleLive();
	}

	private eraseAlong(x: number, y: number): void {
		const a = this.active!;
		const radius = ERASER_RADIUS_PX / this.scaleOf(a.slot);
		const hits = new Set<string>();
		for (const s of this.doc.strokes(a.slot.index)) {
			if (eraserHitsStroke(s, a.lastX, a.lastY, x, y, radius)) hits.add(s.id);
		}
		if (!hits.size) return;
		a.erased.push(...this.doc.removeByIds(hits));
		this.redrawInk(a.slot);
	}

	private endInput(): void {
		const a = this.active;
		if (!a) return;
		this.active = null;
		this.clearLive();
		if (a.tool === 'eraser') {
			if (a.erased.length) {
				this.history.push({ kind: 'erase', removed: a.erased });
				this.refreshToolbar();
				this.saveSoon();
			}
			return;
		}
		const stroke: InkStroke = {
			id: newStrokeId(),
			tool: a.tool,
			color: a.color,
			width: a.width,
			t: Date.now(),
			pts: a.pts,
		};
		this.doc.add(a.slot.index, stroke);
		this.history.push({ kind: 'add', page: a.slot.index, stroke });
		this.drawCommitted(a.slot, stroke);
		this.refreshToolbar();
		this.saveSoon();
	}

	/** Drops the current input without committing (used when touch takes over from pointer). */
	private abortInput(): void {
		const a = this.active;
		if (!a) return;
		this.active = null;
		if (a.erased.length) {
			this.history.push({ kind: 'erase', removed: a.erased });
			this.saveSoon();
		}
		this.clearLive();
	}

	private scheduleLive(): void {
		if (this.liveFrame) return;
		this.liveFrame = requestAnimationFrame(() => {
			this.liveFrame = 0;
			this.drawLive();
		});
	}

	private clearLive(): void {
		cancelAnimationFrame(this.liveFrame);
		this.liveFrame = 0;
		const ctx = this.live.getContext('2d');
		if (!ctx) return;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, this.live.width, this.live.height);
	}

	/** The stroke being drawn lives on one screen-sized overlay canvas. */
	private drawLive(): void {
		const ctx = this.live.getContext('2d');
		const a = this.active;
		if (!ctx) return;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, this.live.width, this.live.height);
		if (!a) return;
		const stage = this.stage.getBoundingClientRect();
		const d = this.liveDpr;
		const ox = a.rect.left - stage.left;
		const oy = a.rect.top - stage.top;
		if (a.tool === 'eraser') {
			ctx.setTransform(d, 0, 0, d, 0, 0);
			ctx.beginPath();
			const k = this.scaleOf(a.slot);
			ctx.arc(ox + a.lastX * k, oy + a.lastY * k, ERASER_RADIUS_PX, 0, Math.PI * 2);
			ctx.strokeStyle = 'rgba(120,120,120,0.9)';
			ctx.lineWidth = 1.5;
			ctx.stroke();
			return;
		}
		const k = this.scaleOf(a.slot);
		ctx.setTransform(d * k, 0, 0, d * k, d * ox, d * oy);
		drawStroke(ctx, { tool: a.tool, color: a.color, width: a.width, pts: a.pts }, false);
	}
}

interface GestureLike {
	scale: number;
	clientX?: number;
	clientY?: number;
	preventDefault(): void;
}
