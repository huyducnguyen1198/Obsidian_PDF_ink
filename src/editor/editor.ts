import { exportAnnotatedPdf } from '../export';
import { History } from '../history';
import { Change, ChangeEffect, DEFAULT_CONTRAST, InkDocument, LineDash, InkStroke, insertedPageKey, InsertedPage, newId, PageTemplate, PAGE_TEMPLATES, PlacedStroke, round2 } from '../model';
import { insertionPoint, PageEntry, pageOrder } from '../pages';
import { EraserMode, isInkTool, Nib, PALETTES, TOOL_INFO, ToolId, ToolPrefs } from '../prefs';
import { DEFAULT_NIB_ANGLE, drawStroke, drawStrokes, nibEdge } from '../render';
import { InkStore, TextStorage } from '../store';
import { drawTemplate, TEMPLATE_LABELS } from '../templates';
import type { ScribbleSensitivity } from '../shapes';
import { buildStyleExtras, IconFn, Popover, StyleControls, ToolButtons } from './controls';
import { PenPalette } from './pen-palette';
import { OutlineItem, Sidebar } from './sidebar';
import { isSafeUrl, loadLinks, removeTextLayer, renderTextLayer, resolveDest, textLayerSupported } from './text';
import { Toolbar } from './toolbar';
import { GuardAction, TouchGuard, ViewSnapshot } from './touch-guard';
import { ERASER_RADIUS_PX, EraserHandler } from './tools/eraser';
import { InkHandler } from './tools/ink';
import { LaserHandler } from './tools/laser';
import { LassoHandler } from './tools/lasso';
import type { EditorContext, LinkArea, LiveDraw, PagePoint, PageSlot, ToolHandler } from './types';

/** Gesture switches, read live so changes apply immediately. */
export interface EditorSettings {
	/** Two-finger tap = undo, three-finger tap = redo. */
	twoFingerUndo: boolean;
	/** One-finger tap on the page switches between the current tool and the eraser. */
	fingerTapToggle: boolean;
	/** Hold the Pencil still where it touched down to open the tool palette. */
	holdPalette: boolean;
	/** Tap the Pencil 2 or 3 times on one spot: the next stroke erases, then back to the pen. */
	tripleTapEraser: boolean;
	/** How many taps switch to the eraser (2 or 3). */
	eraserTapCount: 2 | 3;
	/** Hold the Pencil still at the end of a stroke to snap it to a shape. */
	holdShapes: boolean;
	/** Scribble back and forth over ink with the pen to erase it. */
	scribbleErase: boolean;
	scribbleSensitivity: ScribbleSensitivity;
	/** Pen palette: tools floating next to the pen tip (see PenPalette). */
	followPalette: boolean;
	/** 'right' = at 2 o'clock from the pen tip (right hand), 'left' = at 10 o'clock. */
	paletteSide: 'left' | 'right';
	/** Gap between the pen tip and the palette, in px. */
	paletteGap: number;
	/** Hide Obsidian's title bar (file path, ← →) above PDF Ink. */
	hideTitleBar: boolean;
	/** Fountain nib takes its angle from how you hold the Pencil. */
	followPencilAngle: boolean;
	/** Draw slightly ahead of the Pencil to hide input lag. */
	inkPrediction: boolean;
}

type BooleanSetting = { [K in keyof EditorSettings]: EditorSettings[K] extends boolean ? K : never }[keyof EditorSettings];

export const GESTURES: { key: BooleanSetting; label: string; desc: string }[] = [
	{ key: 'holdPalette', label: 'Hold Pencil → tool palette', desc: 'Hold the Pencil still on the page for half a second.' },
	{ key: 'tripleTapEraser', label: 'Taps → eraser', desc: 'Tap 2 or 3 times on one spot (choose below): the next stroke erases, then you are back to your pen.' },
	{ key: 'scribbleErase', label: 'Scribble to erase', desc: 'Scribble back and forth over writing with the pen.' },
	{ key: 'holdShapes', label: 'Hold to snap shapes', desc: 'Pause at the end of a line, circle or box to straighten it.' },
	{ key: 'twoFingerUndo', label: 'Two-finger tap → undo', desc: 'Three-finger tap redoes.' },
	{ key: 'fingerTapToggle', label: 'One-finger tap → eraser', desc: 'Tap with a finger to switch between your pen and the eraser.' },
];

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
	settings: EditorSettings;
	saveSettings(): void;
	/** True on iPad/iPhone (smaller canvas memory budget). */
	isIOS: boolean;
	/** Called when the visible page changes (to persist the reading position). */
	onPageChange?(page: number): void;
	openUrl(url: string): void;
	/** Show or hide Obsidian's title bar above the editor. */
	setTitleBarHidden?(hidden: boolean): void;
	/** Extra entries for the ⋯ menu (e.g. open in Obsidian's viewer, export). */
	moreActions?(): { icon: string; label: string; run: () => void }[];
	openScribblePad?(): void;
}

interface ActiveInput {
	source: 'touch' | 'pointer';
	pointerType: string;
	id: number;
	handler: ToolHandler;
	slot: PageSlot;
	last: PagePoint;
	lastX: number;
	lastY: number;
	anchorX: number;
	anchorY: number;
	travel: number;
	holdTimer: number;
	startedAt: number;
	/** The tool this stroke is drawn with. */
	tool: ToolId;
	/** Drawn with the one-shot eraser from a triple-tap. */
	temporary: boolean;
}

/** A short Pencil tap, held back briefly in case it's part of a triple-tap. */
interface PendingTap {
	slot: PageSlot;
	/** The stroke exactly as drawn: saved as ink unless more taps make it a gesture. */
	stroke: InkStroke;
	clientX: number;
	clientY: number;
	at: number;
}

const PAGE_GAP = 16;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 6;
const SAVE_DEBOUNCE_MS = 800;
const SAVE_MAX_WAIT_MS = 5000;
const HOLD_MS = 500;
const HOLD_TOLERANCE_PX = 4;
const PALETTE_MAX_TRAVEL_PX = 6;
const TAP_MAX_MS = 300;
const TAP_MAX_MOVE_PX = 12;
/** A Pencil "tap": shorter than this, moving less than this. */
const PENCIL_TAP_MS = 250;
const PENCIL_TAP_TRAVEL_PX = 6;
/** Triple-tap: taps this close to the first one, each this soon after the last. */
const TRIPLE_TAP_RADIUS_PX = 12;
const TRIPLE_TAP_GAP_MS = 450;
/** The one-shot eraser gives up if you don't erase within this time. */
const TEMPORARY_ERASER_MS = 6000;
/** Tools you dip into and come back from: tapping them again returns to the pen. */
const TEMPORARY_TOOLS: ToolId[] = ['eraser', 'lasso', 'laser', 'text'];
const ALL_PALETTE_COLORS = [...PALETTES.pen, ...PALETTES.pencil, ...PALETTES.highlighter];

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Apple Pencil force is light for normal handwriting; lift the low end a bit. */
function pressureCurve(force: number): number {
	if (!(force > 0)) return 0.5;
	return round2(clamp(Math.pow(clamp(force, 0, 1), 0.65), 0.05, 1));
}

function isStylus(t: Touch): boolean {
	return (t as Touch & { touchType?: string }).touchType === 'stylus';
}

/** Pencil angles plus the event time. */
type Angles = { altitude?: number; azimuth?: number; t?: number };

/** Apple Pencil angles from a touch (iPad). */
function touchAngles(t: Touch): Angles {
	const a = t as Touch & { altitudeAngle?: number; azimuthAngle?: number };
	return typeof a.altitudeAngle === 'number' && a.altitudeAngle > 0 ? { altitude: a.altitudeAngle, azimuth: a.azimuthAngle } : {};
}

/** Pen angles from a pointer event (desktop pens); converts tiltX/tiltY when needed. */
function pointerAngles(e: PointerEvent): Angles {
	if (e.pointerType !== 'pen') return {};
	const ev = e as PointerEvent & { altitudeAngle?: number; azimuthAngle?: number };
	if (typeof ev.altitudeAngle === 'number' && typeof ev.azimuthAngle === 'number') return { altitude: ev.altitudeAngle, azimuth: ev.azimuthAngle };
	if (!e.tiltX && !e.tiltY) return { altitude: Math.PI / 2 };
	const tx = Math.tan((e.tiltX * Math.PI) / 180);
	const ty = Math.tan((e.tiltY * Math.PI) / 180);
	return { altitude: Math.atan(1 / Math.hypot(tx, ty)), azimuth: Math.atan2(ty, tx) };
}

function isPalm(t: Touch): boolean {
	const r = (t as Touch & { radiusX?: number }).radiusX;
	return typeof r === 'number' && r > 30;
}

/** How big a touch is (its larger radius, CSS px), if the browser says. */
function touchRadius(t: Touch): number | undefined {
	const { radiusX, radiusY } = t as Touch & { radiusX?: number; radiusY?: number };
	const r = Math.max(radiusX ?? 0, radiusY ?? 0);
	return r > 0 ? r : undefined;
}

/**
 * A PDF with an ink layer: scrollable pages (plus pages you add), Apple Pencil /
 * mouse tools, undo/redo, zoom, thumbnails, and auto-save to a sidecar JSON file.
 */
export class PdfInkEditor {
	private readonly root: HTMLDivElement;
	private readonly stage: HTMLDivElement;
	private readonly scroller: HTMLDivElement;
	private readonly pagesEl: HTMLDivElement;
	private readonly live: HTMLCanvasElement;
	private readonly indicator: HTMLDivElement;
	private readonly toastEl: HTMLDivElement;
	private readonly toolbar: Toolbar;
	private readonly sidebar: Sidebar;
	private readonly penPalette: PenPalette;
	private readonly addPageTile: HTMLDivElement;

	private readonly doc = new InkDocument();
	private readonly history = new History();
	private readonly store: InkStore;
	private readonly prefs: ToolPrefs;
	private readonly handlers: Record<ToolId, ToolHandler | null>;

	private pdf: any = null;
	private pdfSizes: { w: number; h: number; known: boolean }[] = [];
	private slots: PageSlot[] = [];
	private slotMap = new Map<string, PageSlot>();
	private zoom = 1;
	private refWidth = 1;
	private fitMode: 'width' | 'custom' = 'width';
	private observer: IntersectionObserver | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private rendering = false;
	private textRendering = false;
	private rerenderTimer = 0;
	private closed = false;

	private active: ActiveInput | null = null;
	private stylusSeen = false;
	private liveFrame = 0;
	/** Wet ink layer (see wetContext): moves to whichever page is being written on. */
	private readonly wet: { canvas: HTMLCanvasElement; slot: PageSlot | null; rect: [number, number, number, number] | null } = {
		canvas: Object.assign(document.createElement('canvas'), { className: 'pdf-ink-wet' }),
		slot: null,
		rect: null,
	};
	private liveDpr = 1;
	private hover: { slot: PageSlot; clientX: number; clientY: number; angles?: Angles } | null = null;
	/** How the hovering Pencil is held (doubled-angle average of its azimuth), for the fountain nib preview. */
	private hoverAxis: { c: number; s: number } | null = null;
	/** The nib angle of the last fountain stroke: the preview's best guess when hover has no angle. */
	private lastNibAngle: number | undefined;
	/** A finger tap in progress. `near`: it began close to the Pencil, so only multi-finger taps count. */
	private tap: { start: number; max: number; pos: Map<number, [number, number]>; moved: boolean; near: boolean; x: number; y: number } | null = null;
	/** Palm and hand rejection: which finger touches may scroll, pinch or tap. */
	private readonly guard = new TouchGuard();
	private fingers = new Map<number, [number, number]>();
	private pinch: { startZoom: number; scale: number; x: number; y: number } | null = null;
	private palette: Popover | null = null;
	private menu: Popover | null = null;
	private lastScrollAt = 0;
	private toastTimer = 0;
	private pendingTaps: PendingTap[] = [];
	private tapFlushTimer = 0;
	/** One-shot tool (eraser after a triple-tap); not saved in prefs. */
	private temporaryTool: ToolId | null = null;
	private temporaryTimer = 0;

	private saveTimer = 0;
	private firstDirtyAt = 0;
	private currentKey: string | null = null;
	private scrollFrame = 0;
	private cleanup: (() => void)[] = [];

	constructor(parent: HTMLElement, private readonly host: EditorHost) {
		this.prefs = host.prefs;
		this.root = parent.createDiv({ cls: 'pdf-ink-root' });
		this.toolbar = new Toolbar(this.root, host.icon, {
			setTool: (t, anchor) => this.pickTool(t, anchor),
			setColor: (c) => this.setStyle({ color: c }),
			setWidth: (w) => this.setStyle({ width: w }),
			setNib: (n) => this.setNib(n),
			setEraserMode: (m) => this.setEraserMode(m),
			openStyleMenu: (anchor) => this.openStyleMenu(anchor),
			openOverflowMenu: (anchor, fill) => this.openOverflowMenu(anchor, fill),
			undo: () => this.undo(),
			redo: () => this.redo(),
			zoomOut: () => this.zoomBy(1 / 1.25),
			zoomIn: () => this.zoomBy(1.25),
			fitWidth: () => this.fitWidth(),
			toggleSidebar: () => this.toggleSidebar(),
			openPageMenu: (anchor) => this.openPageMenu(anchor),
			openGestureMenu: (anchor) => this.openGestureMenu(anchor),
			toggleFollow: () => this.toggleFollow(),
			openMoreMenu: (anchor) => this.openMoreMenu(anchor),
			highlightSelection: () => this.highlightSelection(),
			copySelection: () => void this.copySelection(),
		});
		this.stage = this.root.createDiv({ cls: 'pdf-ink-stage' });
		this.scroller = this.stage.createDiv({ cls: 'pdf-ink-scroller' });
		this.pagesEl = this.scroller.createDiv({ cls: 'pdf-ink-pages' });
		this.live = this.stage.createEl('canvas', { cls: 'pdf-ink-live' });
		this.indicator = this.stage.createDiv({ cls: 'pdf-ink-indicator' });
		this.toastEl = this.stage.createDiv({ cls: 'pdf-ink-toast' });
		this.sidebar = new Sidebar(this.stage, {
			icon: host.icon,
			pages: () => this.slots.map((s, i) => ({ key: s.key, label: String(i + 1), inserted: s.entry.kind === 'inserted', w: s.w, h: s.h })),
			currentKey: () => this.currentKey,
			goTo: (key) => {
				this.goToKey(key);
				if (this.stage.clientWidth < 700) this.sidebar.close();
				this.refreshToolbar();
			},
			renderThumb: (key, canvas, width) => this.renderThumb(key, canvas, width),
			outline: () => this.outline(),
			goToDest: (item) => void this.goToOutlineItem(item),
		});
		this.penPalette = new PenPalette(
			this.stage,
			host.icon,
			{
				setTool: (t, anchor) => this.pickTool(t, anchor),
				setColor: (c) => this.setStyle({ color: c }),
				undo: () => this.undo(),
				openSettings: (anchor) => this.openPaletteSettings(anchor),
			},
			() => ({ side: host.settings.paletteSide, gap: host.settings.paletteGap }),
		);
		this.addPageTile = document.createElement('div');
		this.addPageTile.className = 'pdf-ink-add-page';
		this.addPageTile.setAttribute('role', 'button');
		this.addPageTile.setAttribute('aria-label', 'Add a page at the end');
		this.addPageTile.createSpan({ text: '＋  Add page' });
		this.addPageTile.addEventListener('click', () => {
			const last = this.slots[this.slots.length - 1];
			if (last) this.insertPageAfter(last.key, this.prefs.template);
		});

		const settings = host.settings;
		const ctx: EditorContext = {
			doc: this.doc,
			prefs: this.prefs,
			stage: this.stage,
			get holdShapes() {
				return settings.holdShapes;
			},
			get scribbleErase() {
				return settings.scribbleErase;
			},
			get scribbleSensitivity() {
				return settings.scribbleSensitivity;
			},
			get followPencilAngle() {
				return settings.followPencilAngle;
			},
			startNibAngle: () => this.previewNibAngle(),
			get inkPrediction() {
				return settings.inkPrediction;
			},
			scaleOf: (slot) => this.scaleOf(slot),
			slotByKey: (key) => this.slotMap.get(key),
			commit: (change) => this.commit(change),
			record: (change) => this.record(change),
			redrawPage: (key, exclude) => {
				const slot = this.slotMap.get(key);
				if (slot) this.redrawInk(slot, exclude);
			},
			requestLive: () => this.scheduleLive(),
			toStage: (slot, x, y) => {
				const r = slot.el.getBoundingClientRect();
				const s = this.stage.getBoundingClientRect();
				const k = this.scaleOf(slot);
				return { x: r.left - s.left + x * k, y: r.top - s.top + y * k };
			},
			icon: host.icon,
			toast: (text) => this.toast(text),
		};
		this.handlers = {
			pen: new InkHandler(ctx, 'pen'),
			pencil: new InkHandler(ctx, 'pencil'),
			highlighter: new InkHandler(ctx, 'highlighter'),
			eraser: new EraserHandler(ctx),
			lasso: new LassoHandler(ctx),
			laser: new LaserHandler(ctx),
			text: null,
		};

		this.store = new InkStore(host.storage, () => host.inkPath(), this.doc, {
			onRemoteChange: () => this.onRemoteChange(),
			onError: (err) => this.reportError(err),
		});
		this.refreshToolbar();
	}

	// -----------------------------------------------------------------------
	// Lifecycle
	// -----------------------------------------------------------------------

	async open(data: ArrayBuffer, initialPage = 0): Promise<void> {
		const pdfjs = this.host.pdfjs;
		const [pdf] = await Promise.all([pdfjs.getDocument({ data: new Uint8Array(data) }).promise, this.store.load()]);
		if (this.closed) {
			pdf.destroy();
			return;
		}
		this.pdf = pdf;
		const first = await pdf.getPage(1);
		if (this.closed) return;
		const vp = first.getViewport({ scale: 1 });
		this.refWidth = vp.width;
		this.pdfSizes = Array.from({ length: pdf.numPages }, (_, i) => ({ w: vp.width, h: vp.height, known: i === 0 }));
		if (this.prefs.tool === 'text' && !textLayerSupported(pdfjs)) this.prefs.tool = 'pen';

		this.zoom = this.computeFitZoom();
		this.observePages();
		this.rebuildPages();
		this.attachInput();
		this.resizeLive();
		if (initialPage > 0) this.goToPage(initialPage);
		this.updateIndicator();
		this.penPalette.setEnabled(this.host.settings.followPalette);
		this.refreshToolbar();
		void this.scanPageSizes();
	}

	/** Saves pending ink and frees everything. Safe to call more than once. */
	async close(): Promise<void> {
		if (this.closed) return;
		if (this.active) this.endInput();
		this.closed = true;
		this.palette?.close();
		this.menu?.close();
		window.clearTimeout(this.saveTimer);
		window.clearTimeout(this.rerenderTimer);
		window.clearTimeout(this.toastTimer);
		window.clearTimeout(this.tapFlushTimer);
		window.clearTimeout(this.temporaryTimer);
		this.flushTaps();
		cancelAnimationFrame(this.liveFrame);
		cancelAnimationFrame(this.scrollFrame);
		this.observer?.disconnect();
		this.resizeObserver?.disconnect();
		this.toolbar.disconnect();
		this.penPalette.destroy();
		for (const fn of this.cleanup) fn();
		this.cleanup = [];
		if (this.store.dirty) await this.store.sync();
		for (const slot of this.slots) this.releaseSlot(slot);
		this.sidebar.destroy();
		this.live.width = this.live.height = 0;
		this.slots = [];
		this.slotMap.clear();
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

	/** Current page as an index into the page list (PDF + inserted pages). */
	getCurrentPage(): number {
		return Math.max(0, this.slots.findIndex((s) => s.key === this.currentKey));
	}

	/** Builds a copy of the PDF with all ink and added pages drawn in. */
	async exportAnnotated(pdfBytes: ArrayBuffer): Promise<Uint8Array> {
		if (!this.pdf) throw new Error('The PDF is not open yet.');
		const pdf = this.pdf;
		return exportAnnotatedPdf({
			pdfBytes,
			order: this.slots.map((s) => s.entry),
			strokesOn: (key) => this.doc.strokesOn(key),
			pageTransform: async (pdfIndex) => (await pdf.getPage(pdfIndex + 1)).getViewport({ scale: 1 }).transform,
		});
	}

	/** Keyboard shortcuts (iPad keyboard or desktop). Returns true if handled. */
	handleKey(key: string): boolean {
		const map: Record<string, ToolId> = { p: 'pen', h: 'highlighter', e: 'eraser', l: 'lasso', k: 'laser', t: 'text' };
		const tool = map[key.toLowerCase()];
		if (!tool) return false;
		this.setTool(tool);
		return true;
	}

	// -----------------------------------------------------------------------
	// Pages
	// -----------------------------------------------------------------------

	private makeSlot(entry: PageEntry): PageSlot {
		const el = document.createElement('div');
		el.className = 'pdf-ink-page';
		el.dataset.key = entry.key;
		let w: number;
		let h: number;
		let known = true;
		if (entry.kind === 'pdf') {
			const size = this.pdfSizes[entry.pdfIndex];
			w = size.w;
			h = size.h;
			known = size.known;
		} else {
			w = entry.page.w;
			h = entry.page.h;
			el.addClass('is-inserted');
		}
		return { key: entry.key, entry, w, h, sizeKnown: known, el, pdfCanvas: null, inkCanvas: null, pdfScale: 0, near: false, task: null, textLayer: null, textScale: 0, links: null };
	}

	/** Syncs the page list with the PDF + inserted pages, keeping the reading position. */
	private rebuildPages(): void {
		if (!this.pdf) return;
		const order = pageOrder(this.pdf.numPages, this.doc.inserted);
		const anchor = this.slotMap.size ? this.readingAnchor() : null;
		const next: PageSlot[] = [];
		const map = new Map<string, PageSlot>();
		for (const entry of order) {
			let slot = this.slotMap.get(entry.key);
			if (!slot) {
				slot = this.makeSlot(entry);
				this.sizeSlotEl(slot);
				this.addPageTile.style.width = `${Math.round(this.zoom * this.refWidth)}px`;
				this.observer?.observe(slot.el);
			}
			slot.entry = entry;
			next.push(slot);
			map.set(entry.key, slot);
		}
		for (const [key, slot] of this.slotMap) {
			if (map.has(key)) continue;
			this.observer?.unobserve(slot.el);
			this.releaseSlot(slot);
			slot.el.remove();
		}
		const children = this.pagesEl.children;
		const same = children.length === next.length && next.every((s, i) => children[i] === s.el);
		if (!same) for (const s of next) this.pagesEl.appendChild(s.el);
		if (this.pagesEl.lastElementChild !== this.addPageTile) this.pagesEl.appendChild(this.addPageTile);
		this.slots = next;
		this.slotMap = map;
		if (anchor) this.restoreAnchor(anchor);
		this.sidebar.refreshPages();
		this.updateIndicator();
	}

	private readingAnchor(): { key: string; offset: number } | null {
		const slot = this.currentKey ? this.slotMap.get(this.currentKey) : null;
		if (!slot) return null;
		return { key: slot.key, offset: this.scroller.scrollTop - slot.el.offsetTop };
	}

	private restoreAnchor(anchor: { key: string; offset: number }): void {
		const slot = this.slotMap.get(anchor.key);
		if (slot) this.scroller.scrollTop = slot.el.offsetTop + anchor.offset;
	}

	goToPage(index: number): void {
		const slot = this.slots[clamp(Math.round(index), 0, this.slots.length - 1)];
		if (slot) this.goToKey(slot.key);
	}

	goToPdfPage(pdfIndex: number): void {
		const slot = this.slots.find((s) => s.entry.kind === 'pdf' && s.entry.pdfIndex === pdfIndex);
		if (slot) this.goToKey(slot.key);
	}

	goToKey(key: string): void {
		const slot = this.slotMap.get(key);
		if (!slot) return;
		this.scroller.scrollTop = slot.el.offsetTop - PAGE_GAP / 2;
		this.updateIndicator();
	}

	private currentSlot(): PageSlot | null {
		return (this.currentKey && this.slotMap.get(this.currentKey)) || this.slots[0] || null;
	}

	insertPage(where: 'after' | 'before', template: PageTemplate): void {
		const slot = this.currentSlot();
		if (slot) this.insertPageAt(slot, where, template);
	}

	private insertPageAfter(key: string, template: PageTemplate): void {
		const slot = this.slotMap.get(key);
		if (slot) this.insertPageAt(slot, 'after', template);
	}

	private insertPageAt(slot: PageSlot, where: 'after' | 'before', template: PageTemplate): void {
		const at = insertionPoint(this.slots.map((s) => s.entry), slot.key, where);
		const page: InsertedPage = { id: newId(), after: at.after, pos: at.pos, template, w: round2(slot.w), h: round2(slot.h), t: Date.now() };
		this.prefs.template = template;
		this.host.savePrefs(this.prefs);
		this.commit({ addPages: [page] });
		this.goToKey(insertedPageKey(page.id));
		this.toast(`${TEMPLATE_LABELS[template]} page added`);
	}

	private deleteCurrentPage(): void {
		const slot = this.currentSlot();
		if (!slot || slot.entry.kind !== 'inserted') return;
		const removeStrokes = this.doc.strokesOn(slot.key).map((stroke, index) => ({ page: slot.key, index, stroke }));
		this.commit({ removePages: [slot.entry.page], removeStrokes });
		this.toast('Page deleted (undo to bring it back)');
	}

	private newMenu(cls: string, onClose?: () => void): Popover {
		this.menu?.close();
		const pop = new Popover(this.root, cls, () => {
			if (this.menu === pop) this.menu = null;
			onClose?.();
		});
		this.menu = pop;
		return pop;
	}

	/** Groups that don't fit on the toolbar, in a menu under ». */
	private openOverflowMenu(anchor: HTMLElement, fill: (menu: HTMLElement) => () => void): void {
		if (this.menu?.el.hasClass('pdf-ink-overflow-menu')) {
			this.menu.close();
			return;
		}
		let restore: (() => void) | null = null;
		const pop = this.newMenu('pdf-ink-overflow-menu', () => restore?.());
		restore = fill(pop.el);
		this.placeUnder(pop, anchor);
	}

	private placeUnder(pop: Popover, anchor: HTMLElement): void {
		// A button that lives in the » menu has gone back into the (hidden) toolbar group by now.
		if (!anchor.isConnected || anchor.getClientRects().length === 0) anchor = this.toolbar.overflowButton;
		const a = anchor.getBoundingClientRect();
		const r = this.root.getBoundingClientRect();
		pop.placeAt(a.left - r.left + a.width / 2, a.bottom - r.top - 8, 'below');
	}

	private openPageMenu(anchor: HTMLElement): void {
		if (this.menu?.el.hasClass('pdf-ink-page-menu')) {
			this.menu.close();
			return;
		}
		const pop = this.newMenu('pdf-ink-page-menu');
		const section = (title: string, where: 'after' | 'before') => {
			pop.el.createDiv({ cls: 'pdf-ink-menu-title', text: title });
			const row = pop.el.createDiv({ cls: 'pdf-ink-menu-row' });
			for (const t of PAGE_TEMPLATES) {
				const b = row.createEl('button', { cls: 'pdf-ink-template', attr: { type: 'button', 'aria-label': `${TEMPLATE_LABELS[t]} page ${where} this one` } });
				this.drawTemplatePreview(b.createEl('canvas', { cls: 'pdf-ink-template-preview' }), t);
				b.createSpan({ text: TEMPLATE_LABELS[t] });
				b.toggleClass('is-active', t === this.prefs.template);
				b.addEventListener('click', (e) => {
					e.preventDefault();
					pop.close();
					this.insertPage(where, t);
				});
			}
		};
		section('Add a page after this one', 'after');
		section('Add a page before this one', 'before');
		const slot = this.currentSlot();
		if (slot?.entry.kind === 'inserted') {
			const del = pop.el.createEl('button', { cls: 'pdf-ink-chip mod-warning', text: 'Delete this page', attr: { type: 'button' } });
			del.addEventListener('click', (e) => {
				e.preventDefault();
				pop.close();
				this.deleteCurrentPage();
			});
		} else {
			pop.el.createDiv({ cls: 'pdf-ink-menu-note', text: 'Pages that belong to the PDF can’t be deleted. Pages you add can.' });
		}
		this.placeUnder(pop, anchor);
	}

	/** Gesture switches, right on the toolbar. */
	private openGestureMenu(anchor: HTMLElement): void {
		if (this.menu?.el.hasClass('pdf-ink-gesture-menu')) {
			this.menu.close();
			return;
		}
		const pop = this.newMenu('pdf-ink-gesture-menu');
		pop.el.createDiv({ cls: 'pdf-ink-menu-title', text: 'Gestures' });
		const settings = this.host.settings;
		for (const g of GESTURES) {
			const row = pop.el.createEl('label', { cls: 'pdf-ink-switch-row' });
			const text = row.createDiv({ cls: 'pdf-ink-switch-text' });
			text.createDiv({ cls: 'pdf-ink-switch-label', text: g.label });
			text.createDiv({ cls: 'pdf-ink-switch-desc', text: g.desc });
			const input = row.createEl('input', { cls: 'pdf-ink-switch', attr: { type: 'checkbox', 'aria-label': g.label } });
			input.checked = settings[g.key];
			input.addEventListener('change', () => {
				settings[g.key] = input.checked;
				this.host.saveSettings();
			});
		}
		pop.el.createDiv({ cls: 'pdf-ink-menu-title pdf-ink-menu-spaced', text: 'Taps for the eraser' });
		const taps = pop.el.createDiv({ cls: 'pdf-ink-menu-row' });
		for (const n of [2, 3] as const) {
			const b = taps.createEl('button', { cls: 'pdf-ink-chip', text: n === 2 ? 'Double-tap' : 'Triple-tap', attr: { type: 'button', 'aria-label': `${n} taps for the eraser` } });
			b.toggleClass('is-active', settings.eraserTapCount === n);
			b.addEventListener('click', () => {
				settings.eraserTapCount = n;
				for (const c of Array.from(taps.children)) c.toggleClass('is-active', c === b);
				this.host.saveSettings();
			});
		}

		pop.el.createDiv({ cls: 'pdf-ink-menu-title pdf-ink-menu-spaced', text: 'Scribble sensitivity' });
		const levels = pop.el.createDiv({ cls: 'pdf-ink-menu-row' });
		for (const [value, label] of [['easy', 'Easy'], ['normal', 'Normal'], ['strict', 'Strict']] as const) {
			const b = levels.createEl('button', { cls: 'pdf-ink-chip', text: label, attr: { type: 'button', 'aria-label': `Scribble sensitivity ${label}` } });
			b.toggleClass('is-active', settings.scribbleSensitivity === value);
			b.addEventListener('click', () => {
				settings.scribbleSensitivity = value;
				for (const c of Array.from(levels.children)) c.toggleClass('is-active', c === b);
				this.host.saveSettings();
			});
		}
		if (this.host.openScribblePad) {
			const practice = levels.createEl('button', { cls: 'pdf-ink-chip', text: 'Practise…', attr: { type: 'button' } });
			practice.addEventListener('click', () => {
				pop.close();
				this.host.openScribblePad?.();
			});
		}
		pop.el.createDiv({ cls: 'pdf-ink-menu-note', text: 'Tip: tap the eraser, lasso or laser again to go back to your pen.' });
		this.placeUnder(pop, anchor);
	}

	private drawTemplatePreview(canvas: HTMLCanvasElement, template: PageTemplate): void {
		const w = 44;
		const h = 60;
		const d = Math.min(2, window.devicePixelRatio || 1);
		canvas.width = w * d;
		canvas.height = h * d;
		canvas.style.width = `${w}px`;
		canvas.style.height = `${h}px`;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		const k = (w * d) / 595;
		ctx.setTransform(k, 0, 0, k, 0, 0);
		drawTemplate(ctx, template, 595, 842);
	}

	// -----------------------------------------------------------------------
	// Tools, undo/redo
	// -----------------------------------------------------------------------

	/** The tool in use right now (a one-shot eraser overrides the chosen tool). */
	private get effectiveTool(): ToolId {
		return this.temporaryTool ?? this.prefs.tool;
	}

	private get handler(): ToolHandler | null {
		return this.handlers[this.effectiveTool];
	}

	/** A tool button was tapped: tapping the pen you're already using opens its settings. */
	private pickTool(tool: ToolId, anchor?: HTMLElement): void {
		if (anchor && tool === this.prefs.tool && !this.temporaryTool && isInkTool(tool)) {
			this.openStyleMenu(anchor);
			return;
		}
		this.setTool(tool);
	}

	setTool(tool: ToolId): void {
		if (tool === 'text' && !textLayerSupported(this.host.pdfjs)) {
			this.host.notify('Text selection isn’t available in this version of Obsidian.');
			return;
		}
		this.endTemporaryTool();
		const current = this.prefs.tool;
		if (tool === current) {
			// Tapping eraser / lasso / laser / text again goes back to the pen you were using.
			if (!TEMPORARY_TOOLS.includes(tool)) return;
			tool = isInkTool(this.prefs.prevTool) ? this.prefs.prevTool : 'pen';
		}
		if (this.active) this.cancelInput();
		this.handler?.deactivate?.();
		if (isInkTool(current)) this.prefs.prevTool = current;
		this.prefs.tool = tool;
		if (tool !== 'text') document.getSelection()?.removeAllRanges();
		this.syncTextLayers();
		this.prefsChanged();
		this.scheduleLive();
	}

	/** Swap between the current tool and the eraser. */
	toggleEraser(): void {
		this.setTool('eraser');
		this.toast(TOOL_INFO[this.prefs.tool].label.split(':')[0]);
	}

	private setStyle(change: { color?: string; width?: number; opacity?: number; contrast?: number; dash?: LineDash | null }): void {
		const tool = this.prefs.tool;
		if (!isInkTool(tool)) return;
		const style = this.prefs[tool];
		if (change.color !== undefined) {
			style.color = change.color;
			if (!ALL_PALETTE_COLORS.includes(change.color.toLowerCase())) this.prefs.customColor[tool] = change.color;
		}
		if (change.width !== undefined) style.width = change.width;
		if (change.opacity !== undefined) {
			if (change.opacity >= 0.995) delete style.opacity;
			else style.opacity = change.opacity;
		}
		if (change.contrast !== undefined) {
			if (Math.abs(change.contrast - DEFAULT_CONTRAST) < 0.005) delete style.contrast;
			else style.contrast = change.contrast;
		}
		if (change.dash !== undefined) {
			if (change.dash) style.dash = change.dash;
			else delete style.dash;
		}
		this.prefsChanged();
	}

	/** Opacity, and thick–thin for the fountain pen, with a preview stroke. */
	private openStyleMenu(anchor: HTMLElement): void {
		if (this.menu?.el.hasClass('pdf-ink-style-menu')) {
			this.menu.close();
			return;
		}
		const tool = this.prefs.tool;
		if (!isInkTool(tool)) return;
		const pop = this.newMenu('pdf-ink-style-menu');
		const update = buildStyleExtras(pop.el, tool, {
			setWidth: (w) => {
				this.setStyle({ width: w });
				update(this.prefs);
			},
			setNib: (n) => {
				this.setNib(n);
				update(this.prefs);
			},
			setDash: (d) => {
				this.setStyle({ dash: d ?? null });
				update(this.prefs);
			},
			setOpacity: (o) => {
				this.setStyle({ opacity: o });
				update(this.prefs);
			},
			setContrast: (c) => {
				this.setStyle({ contrast: c });
				update(this.prefs);
			},
		});
		update(this.prefs);
		this.placeUnder(pop, anchor);
	}

	private setNib(nib: Nib): void {
		this.prefs.pen.nib = nib;
		this.prefsChanged();
	}

	private setEraserMode(mode: EraserMode): void {
		this.prefs.eraserMode = mode;
		this.prefsChanged();
	}

	private prefsChanged(): void {
		this.host.savePrefs(this.prefs);
		this.refreshToolbar();
	}

	undo(): void {
		if (this.active) return;
		const effect = this.history.undo(this.doc);
		if (effect) this.afterChange(effect);
	}

	redo(): void {
		if (this.active) return;
		const effect = this.history.redo(this.doc);
		if (effect) this.afterChange(effect);
	}

	private commit(change: Change): void {
		for (const a of change.addStrokes ?? []) {
			const st = a.stroke;
			if (st.nib !== 'fountain') continue;
			const end = st.nibs?.[st.nibs.length - 1] ?? st.nibAngle;
			if (end !== undefined) this.lastNibAngle = end;
		}
		const effect = this.history.commit(this.doc, change);
		this.afterChange(effect, change);
	}

	/** A tool already applied this change to the document; record it for undo. */
	private record(change: Change): void {
		this.history.push(change);
		const pages = new Set<string>();
		for (const a of change.addStrokes ?? []) pages.add(a.page);
		for (const r of change.removeStrokes ?? []) pages.add(r.page);
		this.afterChange({ pages, layout: !!(change.addPages?.length || change.removePages?.length) });
	}

	private afterChange(effect: ChangeEffect, change?: Change): void {
		if (effect.layout) this.rebuildPages();
		const appendOnly =
			!!change?.addStrokes?.length && !change.removeStrokes?.length && !effect.layout && change.addStrokes.every((a) => a.index === undefined);
		for (const key of effect.pages) {
			const slot = this.slotMap.get(key);
			if (!slot) continue;
			if (appendOnly && slot.inkCanvas) {
				for (const a of change!.addStrokes as PlacedStroke[]) if (a.page === key) this.drawCommitted(slot, a.stroke);
			} else {
				this.redrawInk(slot);
			}
		}
		this.handler?.docChanged?.();
		this.sidebar.inkChanged(effect.pages);
		this.refreshToolbar();
		this.saveSoon();
	}

	private onRemoteChange(): void {
		this.rebuildPages();
		this.redrawAllInk();
		this.handler?.docChanged?.();
		this.sidebar.inkChanged(this.slots.map((s) => s.key));
	}

	private refreshToolbar(): void {
		const shown = this.temporaryTool ? { ...this.prefs, tool: this.temporaryTool } : this.prefs;
		this.toolbar.update(shown, this.history.canUndo, this.history.canRedo, this.sidebar?.isOpen ?? false, this.host.settings.followPalette);
		this.penPalette?.update(shown, this.history.canUndo);
		this.root.dataset.tool = shown.tool;
	}

	// --- triple-tap → one-shot eraser -----------------------------------------

	/** A short Pencil tap with an ink tool: hold it back in case more taps follow. */
	private onPencilTap(a: ActiveInput, stroke: InkStroke): void {
		const tap: PendingTap = { slot: a.slot, stroke, clientX: a.last.clientX, clientY: a.last.clientY, at: performance.now() };
		const first = this.pendingTaps[0];
		const last = this.pendingTaps[this.pendingTaps.length - 1];
		if (first && (first.slot !== tap.slot || tap.at - last.at > TRIPLE_TAP_GAP_MS || Math.hypot(tap.clientX - first.clientX, tap.clientY - first.clientY) > TRIPLE_TAP_RADIUS_PX)) {
			this.flushTaps();
		}
		this.pendingTaps.push(tap);
		window.clearTimeout(this.tapFlushTimer);
		if (this.pendingTaps.length >= (this.host.settings.eraserTapCount === 2 ? 2 : 3)) {
			this.pendingTaps = [];
			this.startTemporaryEraser();
		} else {
			this.tapFlushTimer = window.setTimeout(() => this.flushTaps(), TRIPLE_TAP_GAP_MS);
		}
		this.scheduleLive();
	}

	/** Not a triple-tap after all: keep the taps as dots (one undo step). */
	private flushTaps(): void {
		window.clearTimeout(this.tapFlushTimer);
		if (!this.pendingTaps.length) return;
		const taps = this.pendingTaps;
		this.pendingTaps = [];
		this.commit({ addStrokes: taps.map((t) => ({ page: t.slot.key, stroke: t.stroke })) });
		this.scheduleLive();
	}

	private startTemporaryEraser(): void {
		this.handler?.deactivate?.();
		this.temporaryTool = 'eraser';
		window.clearTimeout(this.temporaryTimer);
		this.temporaryTimer = window.setTimeout(() => this.endTemporaryTool(), TEMPORARY_ERASER_MS);
		this.refreshToolbar();
		this.toast('Eraser: erase, then lift to go back');
	}

	private endTemporaryTool(): void {
		window.clearTimeout(this.temporaryTimer);
		if (!this.temporaryTool) return;
		this.temporaryTool = null;
		this.refreshToolbar();
		this.scheduleLive();
	}

	private toggleFollow(): void {
		const on = !this.host.settings.followPalette;
		this.host.settings.followPalette = on;
		this.host.saveSettings();
		this.penPalette.setEnabled(on);
		this.refreshToolbar();
		this.toast(on ? 'Pen palette on: it appears next to your pen' : 'Pen palette off');
	}

	private openPaletteSettings(anchor: HTMLElement): void {
		if (this.menu?.el.hasClass('pdf-ink-palette-menu')) {
			this.menu.close();
			return;
		}
		const pop = this.newMenu('pdf-ink-palette-menu');
		const settings = this.host.settings;
		const changed = () => {
			this.host.saveSettings();
			this.penPalette.layout();
		};
		pop.el.createDiv({ cls: 'pdf-ink-menu-title', text: 'Pen palette' });
		const side = pop.el.createDiv({ cls: 'pdf-ink-menu-row' });
		for (const [value, label] of [['right', '2 o’clock · right hand'], ['left', '10 o’clock · left hand']] as const) {
			const b = side.createEl('button', { cls: 'pdf-ink-chip', text: label, attr: { type: 'button' } });
			b.toggleClass('is-active', settings.paletteSide === value);
			b.addEventListener('click', () => {
				settings.paletteSide = value;
				for (const c of Array.from(side.children)) c.toggleClass('is-active', c === b);
				changed();
			});
		}
		const row = pop.el.createDiv({ cls: 'pdf-ink-slider-row' });
		const text = row.createDiv({ cls: 'pdf-ink-switch-label' });
		const input = row.createEl('input', { attr: { type: 'range', min: '16', max: '160', step: '2', 'aria-label': 'Distance from the pen' } });
		const label = () => text.setText(`Distance from the pen tip: ${settings.paletteGap} px`);
		input.value = String(settings.paletteGap);
		label();
		input.addEventListener('input', () => {
			settings.paletteGap = Number(input.value);
			label();
			changed();
		});
		pop.el.createDiv({
			cls: 'pdf-ink-menu-note',
			text: 'Follows your pen while you write. Lift the Pencil a little (hover) and it stands still so you can tap it; lift it away and it fades out.',
		});
		this.placeUnder(pop, anchor);
	}

	private openMoreMenu(anchor: HTMLElement): void {
		if (this.menu?.el.hasClass('pdf-ink-more-menu')) {
			this.menu.close();
			return;
		}
		const pop = this.newMenu('pdf-ink-more-menu');
		const item = (icon: string, label: string, run: () => void) => {
			const b = pop.el.createEl('button', { cls: 'pdf-ink-menu-item', attr: { type: 'button' } });
			this.host.icon(b.createSpan({ cls: 'pdf-ink-menu-icon' }), icon);
			b.createSpan({ text: label });
			b.addEventListener('click', (e) => {
				e.preventDefault();
				pop.close();
				run();
			});
		};
		const settings = this.host.settings;
		if (this.host.setTitleBarHidden) {
			item(settings.hideTitleBar ? 'panel-top-open' : 'panel-top-close', settings.hideTitleBar ? 'Show title bar' : 'Hide title bar', () => {
				settings.hideTitleBar = !settings.hideTitleBar;
				this.host.setTitleBarHidden?.(settings.hideTitleBar);
				this.host.saveSettings();
			});
		}
		item('palette', settings.followPalette ? 'Hide pen palette' : 'Show pen palette', () => this.toggleFollow());
		if (this.host.openScribblePad) item('pencil-line', 'Practise scribble to erase…', () => this.host.openScribblePad?.());
		for (const a of this.host.moreActions?.() ?? []) item(a.icon, a.label, a.run);
		const a = anchor.getBoundingClientRect();
		const r = this.root.getBoundingClientRect();
		pop.placeAt(Math.min(a.left - r.left + a.width / 2, r.width - 140), a.bottom - r.top - 8, 'below');
	}

	private toggleSidebar(): void {
		this.sidebar.toggle();
		this.refreshToolbar();
	}

	private toast(text: string): void {
		this.toastEl.setText(text);
		this.toastEl.addClass('is-visible');
		window.clearTimeout(this.toastTimer);
		this.toastTimer = window.setTimeout(() => this.toastEl.removeClass('is-visible'), 1400);
	}

	// -----------------------------------------------------------------------
	// Quick palette (Apple Pencil squeeze stand-in)
	// -----------------------------------------------------------------------

	openPalette(clientX: number, clientY: number): void {
		this.palette?.close();
		const pop = new Popover(this.root, 'pdf-ink-palette', () => {
			if (this.palette === pop) this.palette = null;
		});
		this.palette = pop;
		const update = () => {
			tools.update(this.prefs.tool);
			style.update(this.prefs);
		};
		const tools = new ToolButtons(pop.el.createDiv({ cls: 'pdf-ink-palette-row' }), this.host.icon, {
			setTool: (t) => {
				this.setTool(t);
				update();
				if (!isInkTool(this.prefs.tool) && this.prefs.tool !== 'eraser') pop.close();
			},
		});
		const style = new StyleControls(pop.el.createDiv({ cls: 'pdf-ink-palette-row' }), {
			setTool: (t) => this.setTool(t),
			setColor: (c) => {
				this.setStyle({ color: c });
				update();
			},
			setWidth: (w) => {
				this.setStyle({ width: w });
				update();
			},
			setNib: (n) => {
				this.setNib(n);
				update();
			},
			setDash: (d) => {
				this.setStyle({ dash: d ?? null });
				update();
			},
			setEraserMode: (m) => {
				this.setEraserMode(m);
				pop.close();
			},
		});
		update();
		const r = this.root.getBoundingClientRect();
		pop.placeAt(clientX - r.left, clientY - r.top, 'above');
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
		this.addPageTile.style.width = `${Math.round(this.zoom * this.refWidth)}px`;
	}

	fitWidth(): void {
		this.fitMode = 'width';
		this.setZoom(this.computeFitZoom());
	}

	zoomBy(factor: number, clientX?: number, clientY?: number): void {
		this.fitMode = 'custom';
		this.setZoom(this.zoom * factor, clientX, clientY);
	}

	/** Changes zoom, keeping the page point under (clientX, clientY) in place. */
	private setZoom(zoom: number, clientX?: number, clientY?: number): void {
		zoom = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
		if (!this.slots.length || Math.abs(zoom - this.zoom) < 1e-4) return;
		const sr = this.scroller.getBoundingClientRect();
		const ax = clientX ?? sr.left + sr.width / 2;
		const ay = clientY ?? sr.top + sr.height / 2;
		const anchor = this.pagePointAt(ax, ay, false);

		this.zoom = zoom;
		this.layout();

		if (anchor) {
			const r = anchor.slot.el.getBoundingClientRect();
			const k = this.scaleOf(anchor.slot);
			this.scroller.scrollLeft += r.left + anchor.x * k - ax;
			this.scroller.scrollTop += r.top + anchor.y * k - ay;
		}
		this.handler?.viewChanged?.();
		// Existing canvases stretch with their page; re-render sharp once zooming settles.
		window.clearTimeout(this.rerenderTimer);
		this.rerenderTimer = window.setTimeout(() => {
			this.redrawAllInk();
			this.pump();
			this.syncTextLayers();
		}, 180);
	}

	/**
	 * Finds the page under a screen point and the point's position in page units.
	 * With `inside`, only returns a page that actually contains the point.
	 */
	private pagePointAt(clientX: number, clientY: number, inside: boolean): { slot: PageSlot; x: number; y: number } | null {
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
		if (inside && (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom)) return null;
		const k = this.scaleOf(best);
		return { slot: best, x: (clientX - r.left) / k, y: (clientY - r.top) / k };
	}

	private onContainerResize(): void {
		this.resizeLive();
		this.penPalette.layout();
		if (this.fitMode === 'width' && this.slots.length) this.setZoom(this.computeFitZoom());
		this.handler?.viewChanged?.();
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

	// --- wet ink ------------------------------------------------------------------
	// The stroke being written is drawn on a layer inside the page, with exactly the
	// page ink layer's size, resolution and transform. When the Pencil lifts, the stroke
	// moves to the ink layer pixel for pixel: nothing shifts, softens or reshapes.

	/** Context for wet ink on a page; clears what the last frame drew there. */
	private wetContext(slot: PageSlot, bounds: { minX: number; minY: number; maxX: number; maxY: number }): CanvasRenderingContext2D | null {
		if (this.wet.slot !== slot) {
			this.clearWet();
			this.wet.slot = slot;
		}
		const c = this.wet.canvas;
		if (c.parentElement !== slot.el) slot.el.appendChild(c);
		const g = this.canvasGeometry(slot);
		if (c.width !== g.w || c.height !== g.h) {
			c.width = g.w;
			c.height = g.h;
			this.wet.rect = null;
		}
		const ctx = c.getContext('2d');
		if (!ctx) return null;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		if (this.wet.rect) ctx.clearRect(...this.wet.rect);
		const k = this.scaleOf(slot);
		const x0 = Math.max(0, Math.floor(bounds.minX * k * g.sx) - 2);
		const y0 = Math.max(0, Math.floor(bounds.minY * k * g.sy) - 2);
		const x1 = Math.min(c.width, Math.ceil(bounds.maxX * k * g.sx) + 2);
		const y1 = Math.min(c.height, Math.ceil(bounds.maxY * k * g.sy) + 2);
		this.wet.rect = x1 > x0 && y1 > y0 ? [x0, y0, x1 - x0, y1 - y0] : null;
		this.pageTransform(ctx, slot);
		return ctx;
	}

	/** Wipes the wet ink (in the same task that dries it, so both never show at once). */
	private clearWet(): void {
		const rect = this.wet.rect;
		this.wet.rect = null;
		if (!rect) return;
		const ctx = this.wet.canvas.getContext('2d');
		if (!ctx) return;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(...rect);
	}

	private updateIndicator(): void {
		if (!this.slots.length) return;
		const mid = this.scroller.scrollTop + this.scroller.clientHeight / 2;
		let index = 0;
		let lo = 0;
		let hi = this.slots.length - 1;
		while (lo <= hi) {
			const m = (lo + hi) >> 1;
			if (this.slots[m].el.offsetTop <= mid) {
				index = m;
				lo = m + 1;
			} else {
				hi = m - 1;
			}
		}
		this.indicator.setText(`${index + 1} / ${this.slots.length}`);
		const key = this.slots[index].key;
		if (key !== this.currentKey) {
			this.currentKey = key;
			this.sidebar.setCurrent(key);
			this.host.onPageChange?.(index);
		}
	}

	// -----------------------------------------------------------------------
	// Rendering (only pages near the viewport keep canvases)
	// -----------------------------------------------------------------------

	private observePages(): void {
		this.observer = new IntersectionObserver(
			(entries) => {
				for (const e of entries) {
					const slot = this.slotMap.get((e.target as HTMLElement).dataset.key ?? '');
					if (!slot) continue;
					slot.near = e.isIntersecting;
					if (slot.near) this.redrawInk(slot);
					else this.releaseSlot(slot);
				}
				this.pump();
			},
			{ root: this.scroller, rootMargin: '75% 0px 75% 0px' },
		);
		this.resizeObserver = new ResizeObserver(() => this.onContainerResize());
		this.resizeObserver.observe(this.stage);
	}

	/**
	 * Pixel size of a page's canvases, matching the page box exactly (no resampling),
	 * and canvas pixels per CSS pixel across and down.
	 */
	private canvasGeometry(slot: PageSlot): { w: number; h: number; sx: number; sy: number } {
		const k = this.scaleOf(slot);
		const cssW = Math.max(1, Math.round(slot.w * k)); // as sizeSlotEl sizes the page
		const cssH = Math.max(1, Math.round(slot.h * k));
		const out = this.outputScale(cssW, cssH);
		const w = Math.max(1, Math.round(cssW * out));
		const h = Math.max(1, Math.round(cssH * out));
		return { w, h, sx: w / cssW, sy: h / cssH };
	}

	/** Maps PDF points onto a page canvas exactly as the live layer does on screen. */
	private pageTransform(ctx: CanvasRenderingContext2D, slot: PageSlot): void {
		const g = this.canvasGeometry(slot);
		const k = this.scaleOf(slot);
		ctx.setTransform(k * g.sx, 0, 0, k * g.sy, 0, 0);
	}

	/** Canvas resolution for a page: device pixels, capped to keep iPad memory in check. */
	private outputScale(cssW: number, cssH: number): number {
		const dpr = window.devicePixelRatio || 1;
		const maxPixels = this.host.isIOS ? 6_000_000 : 16_000_000;
		return Math.min(dpr, Math.sqrt(maxPixels / Math.max(1, cssW * cssH)));
	}

	/** Renders page backgrounds one at a time, nearest to the viewport centre first. */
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
		if (!next) {
			this.syncTextLayers();
			return;
		}
		this.rendering = true;
		this.renderBackground(next)
			.catch((err) => {
				if (err?.name !== 'RenderingCancelledException') console.error('[PDF Ink] render failed', err);
			})
			.finally(() => {
				this.rendering = false;
				this.pump();
			});
	}

	private async renderBackground(slot: PageSlot): Promise<void> {
		const entry = slot.entry;
		let page: any = null;
		if (entry.kind === 'pdf') {
			page = await this.pdf.getPage(entry.pdfIndex + 1);
			if (this.closed || !slot.near) return;
			if (!slot.sizeKnown) {
				const base = page.getViewport({ scale: 1 });
				this.setPdfSize(entry.pdfIndex, base.width, base.height);
			}
		}
		const scale = this.scaleOf(slot);
		const g = this.canvasGeometry(slot);
		const canvas = document.createElement('canvas');
		canvas.className = 'pdf-ink-pdf';
		canvas.width = g.w;
		canvas.height = g.h;
		const ctx = canvas.getContext('2d', { alpha: false });
		if (!ctx) return;
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		if (entry.kind === 'inserted') {
			this.pageTransform(ctx, slot);
			drawTemplate(ctx, entry.page.template, slot.w, slot.h);
		} else {
			const viewport = page.getViewport({ scale });
			const task = page.render({ canvasContext: ctx, viewport, transform: g.sx !== 1 || g.sy !== 1 ? [g.sx, 0, 0, g.sy, 0, 0] : undefined });
			slot.task = task;
			try {
				await task.promise;
			} finally {
				slot.task = null;
			}
		}
		if (this.closed || !slot.near || scale !== this.scaleOf(slot)) {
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
		slot.pdfScale = scale;
	}

	private setPdfSize(pdfIndex: number, w: number, h: number): void {
		const size = this.pdfSizes[pdfIndex];
		size.known = true;
		const slot = this.slots.find((s) => s.entry.kind === 'pdf' && s.entry.pdfIndex === pdfIndex);
		if (Math.abs(size.w - w) <= 0.5 && Math.abs(size.h - h) <= 0.5) {
			if (slot) slot.sizeKnown = true;
			return;
		}
		size.w = w;
		size.h = h;
		if (!slot) return;
		const before = slot.el.offsetTop < this.scroller.scrollTop;
		const oldH = slot.el.offsetHeight;
		slot.w = w;
		slot.h = h;
		slot.sizeKnown = true;
		this.sizeSlotEl(slot);
		if (before) this.scroller.scrollTop += slot.el.offsetHeight - oldH;
		if (slot.near) this.redrawInk(slot);
	}

	/** Reads every page's real size in the background (most PDFs are uniform). */
	private async scanPageSizes(): Promise<void> {
		for (let i = 0; i < this.pdfSizes.length; i++) {
			if (this.closed || !this.pdf) return;
			if (this.pdfSizes[i].known) continue;
			try {
				const page = await this.pdf.getPage(i + 1);
				if (this.closed || this.pdfSizes[i].known) continue;
				const vp = page.getViewport({ scale: 1 });
				this.setPdfSize(i, vp.width, vp.height);
			} catch {
				return;
			}
			await new Promise((r) => setTimeout(r, 0));
		}
	}

	private releaseSlot(slot: PageSlot): void {
		if (this.wet.slot === slot) {
			this.clearWet();
			this.wet.canvas.remove();
			this.wet.slot = null;
		}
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
		removeTextLayer(slot);
		slot.pdfScale = 0;
	}

	private ensureInkCanvas(slot: PageSlot): HTMLCanvasElement {
		const { w: pw, h: ph } = this.canvasGeometry(slot);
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

	private redrawInk(slot: PageSlot, exclude?: ReadonlySet<string>): void {
		if (!slot.near) return;
		const strokes = this.doc.strokesOn(slot.key);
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
		this.pageTransform(ctx, slot);
		drawStrokes(ctx, strokes, exclude);
	}

	private redrawAllInk(): void {
		for (const s of this.slots) if (s.near) this.redrawInk(s);
	}

	/** Adds a freshly committed stroke to the page canvas without a full redraw. */
	private drawCommitted(slot: PageSlot, stroke: InkStroke): void {
		const canvas = this.ensureInkCanvas(slot);
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		this.pageTransform(ctx, slot);
		// Highlighter goes underneath existing handwriting.
		ctx.globalCompositeOperation = stroke.tool === 'highlighter' ? 'destination-over' : 'source-over';
		drawStroke(ctx, stroke);
		ctx.globalCompositeOperation = 'source-over';
	}

	private async renderThumb(key: string, canvas: HTMLCanvasElement, cssWidth: number): Promise<void> {
		const slot = this.slotMap.get(key);
		if (!slot || !this.pdf) return;
		const d = Math.min(2, window.devicePixelRatio || 1);
		const k = cssWidth / slot.w;
		canvas.width = Math.round(cssWidth * d);
		canvas.height = Math.round(slot.h * k * d);
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		if (slot.entry.kind === 'pdf') {
			const page = await this.pdf.getPage(slot.entry.pdfIndex + 1);
			await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: k * d }) }).promise;
		} else {
			ctx.setTransform(k * d, 0, 0, k * d, 0, 0);
			drawTemplate(ctx, slot.entry.page.template, slot.w, slot.h);
		}
		ctx.setTransform(k * d, 0, 0, k * d, 0, 0);
		ctx.globalCompositeOperation = 'multiply';
		drawStrokes(ctx, this.doc.strokesOn(key));
		ctx.globalCompositeOperation = 'source-over';
	}

	private async outline(): Promise<OutlineItem[]> {
		const raw: any[] | null = await this.pdf?.getOutline();
		const map = (items: any[]): OutlineItem[] =>
			items.map((i) => ({ title: String(i.title ?? ''), dest: i.dest, url: i.url ?? undefined, items: map(i.items ?? []) }));
		return raw ? map(raw) : [];
	}

	private async goToOutlineItem(item: OutlineItem): Promise<void> {
		if (item.url) {
			if (isSafeUrl(item.url)) this.host.openUrl(item.url);
			return;
		}
		const index = await resolveDest(this.pdf, item.dest);
		if (index !== null) {
			this.goToPdfPage(index);
			if (this.stage.clientWidth < 700) this.sidebar.close();
			this.refreshToolbar();
		}
	}

	// -----------------------------------------------------------------------
	// Text selection mode and links
	// -----------------------------------------------------------------------

	private syncTextLayers(): void {
		if (this.prefs.tool !== 'text') {
			for (const s of this.slots) if (s.textLayer) removeTextLayer(s);
			return;
		}
		if (this.textRendering) return;
		const next = this.slots.find((s) => s.near && s.entry.kind === 'pdf' && s.pdfScale && s.textScale !== this.scaleOf(s));
		if (!next || next.entry.kind !== 'pdf') return;
		this.textRendering = true;
		const scale = this.scaleOf(next);
		const pdfIndex = next.entry.pdfIndex;
		void (async () => {
			try {
				const page = await this.pdf.getPage(pdfIndex + 1);
				if (!this.closed && next.near && this.prefs.tool === 'text') await renderTextLayer(this.host.pdfjs, page, next, scale);
			} catch (err) {
				console.error('[PDF Ink] text layer failed', err);
				next.textScale = scale; // don't retry endlessly
			} finally {
				this.textRendering = false;
				if (!this.closed) this.syncTextLayers();
			}
		})();
	}

	private selectionInPages(): Selection | null {
		const sel = document.getSelection();
		if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
		const node = sel.getRangeAt(0).commonAncestorContainer;
		return this.scroller.contains(node) ? sel : null;
	}

	/** Turns the selected PDF text into highlighter strokes (one undo step). */
	highlightSelection(): void {
		const sel = this.selectionInPages();
		if (!sel) return;
		const rects: DOMRect[] = [];
		for (let i = 0; i < sel.rangeCount; i++) rects.push(...Array.from(sel.getRangeAt(i).getClientRects()));
		const byPage = new Map<PageSlot, { x1: number; y1: number; x2: number; y2: number }[]>();
		for (const r of rects) {
			if (r.width < 1 || r.height < 1) continue;
			const hit = this.pagePointAt(r.left + r.width / 2, r.top + r.height / 2, true);
			if (!hit) continue;
			const k = this.scaleOf(hit.slot);
			const pr = hit.slot.el.getBoundingClientRect();
			let list = byPage.get(hit.slot);
			if (!list) byPage.set(hit.slot, (list = []));
			list.push({ x1: (r.left - pr.left) / k, y1: (r.top - pr.top) / k, x2: (r.right - pr.left) / k, y2: (r.bottom - pr.top) / k });
		}
		const color = this.prefs.highlighter.color;
		const addStrokes: PlacedStroke[] = [];
		for (const [slot, boxes] of byPage) {
			// Merge pieces of the same line into one stroke.
			boxes.sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1);
			const lines: typeof boxes = [];
			for (const b of boxes) {
				const last = lines[lines.length - 1];
				const h = b.y2 - b.y1;
				if (last && Math.abs((last.y1 + last.y2) / 2 - (b.y1 + b.y2) / 2) < h * 0.4 && b.x1 - last.x2 < h * 0.8) {
					last.x2 = Math.max(last.x2, b.x2);
					last.y1 = Math.min(last.y1, b.y1);
					last.y2 = Math.max(last.y2, b.y2);
				} else {
					lines.push({ ...b });
				}
			}
			for (const l of lines) {
				const width = round2((l.y2 - l.y1) * 0.95);
				const cy = round2((l.y1 + l.y2) / 2);
				const xa = round2(l.x1 + width / 2);
				const xb = round2(Math.max(xa, l.x2 - width / 2));
				addStrokes.push({
					page: slot.key,
					stroke: {
						id: newId(),
						tool: 'highlighter',
						color,
						width,
						t: Date.now(),
						pts: xb > xa ? [xa, cy, 0.5, xb, cy, 0.5] : [xa, cy, 0.5],
						shape: 'line',
						...(this.prefs.highlighter.opacity !== undefined ? { opacity: this.prefs.highlighter.opacity } : {}),
					},
				});
			}
		}
		if (!addStrokes.length) return;
		this.commit({ addStrokes });
		sel.removeAllRanges();
		this.toolbar.setHasSelection(false);
	}

	private async copySelection(): Promise<void> {
		const sel = this.selectionInPages();
		if (!sel) return;
		try {
			await navigator.clipboard.writeText(sel.toString());
			this.toast('Copied');
		} catch {
			this.host.notify('Could not copy the text.');
		}
	}

	/** The link (if any) under a screen point. */
	private async linkAt(clientX: number, clientY: number): Promise<LinkArea | null> {
		const hit = this.pagePointAt(clientX, clientY, true);
		if (!hit || hit.slot.entry.kind !== 'pdf' || !this.pdf) return null;
		const slot = hit.slot;
		if (!slot.links) {
			try {
				slot.links = await loadLinks(await this.pdf.getPage((slot.entry as { pdfIndex: number }).pdfIndex + 1));
			} catch {
				slot.links = [];
			}
		}
		const pad = 2;
		return slot.links.find((l) => hit.x >= l.x1 - pad && hit.x <= l.x2 + pad && hit.y >= l.y1 - pad && hit.y <= l.y2 + pad) ?? null;
	}

	private async followLink(link: LinkArea): Promise<void> {
		if (link.url) {
			if (isSafeUrl(link.url)) this.host.openUrl(link.url);
			return;
		}
		const index = await resolveDest(this.pdf, link.dest);
		if (index !== null) this.goToPdfPage(index);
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
		this.listen(el, 'pointerleave', () => this.setHover(null));
		// Apple Pencil hover anywhere over the pages or the pen palette (iPads with hover).
		this.listen(this.stage, 'pointermove', (e) => {
			if (e.pointerType === 'pen') this.guard.pencilHover(performance.now());
			if (e.pointerType === 'pen' && e.buttons === 0 && !this.active) this.penPalette.hoverAt(e.clientX, e.clientY, this.penPalette.el.contains(e.target as Node));
		});
		this.listen(this.stage, 'pointerleave', (e) => {
			if (e.pointerType === 'pen') this.penPalette.hoverEnd();
		});
		this.listen(el, 'wheel', (e) => this.onWheel(e), active);
		this.listen(el, 'scroll', () => this.onScroll(), { passive: true });
		this.listen(el, 'click', (e) => void this.onClick(e));
		this.listen(el, 'contextmenu', (e) => {
			e.preventDefault();
			if (this.prefs.tool !== 'text') this.openPalette(e.clientX, e.clientY);
		});
		// Safari/iPadOS pinch gesture events (non-standard).
		this.listen(el, 'gesturestart' as keyof HTMLElementEventMap, (e) => this.onGesture(e as unknown as GestureLike, 'start'), active);
		this.listen(el, 'gesturechange' as keyof HTMLElementEventMap, (e) => this.onGesture(e as unknown as GestureLike, 'change'), active);
		this.listen(el, 'gestureend' as keyof HTMLElementEventMap, (e) => this.onGesture(e as unknown as GestureLike, 'end'), active);
		const onVisibility = () => {
			if (document.visibilityState === 'hidden') void this.flush();
		};
		const onSelection = () => {
			if (this.prefs.tool === 'text') this.toolbar.setHasSelection(!!this.selectionInPages());
		};
		document.addEventListener('visibilitychange', onVisibility);
		document.addEventListener('selectionchange', onSelection);
		this.cleanup.push(() => {
			document.removeEventListener('visibilitychange', onVisibility);
			document.removeEventListener('selectionchange', onSelection);
		});
	}

	private onScroll(): void {
		this.lastScrollAt = performance.now();
		if (this.scrollFrame) return;
		this.scrollFrame = requestAnimationFrame(() => {
			this.scrollFrame = 0;
			this.updateIndicator();
			this.pump();
			this.handler?.viewChanged?.();
			this.scheduleLive();
		});
	}

	private onTouchStart(e: TouchEvent): void {
		const now = performance.now();
		this.syncGuard(e, now);
		const stylus = Array.from(e.changedTouches).find(isStylus);
		if (stylus) {
			this.stylusSeen = true;
			// The hand that holds the Pencil is on the page now: stop (and maybe undo) its scroll.
			this.applyGuard(this.guard.pencilDown(now));
			this.killTap();
			if (this.prefs.tool === 'text') return; // native text selection
			e.preventDefault();
			e.stopPropagation();
			if (this.active?.source === 'pointer' && this.active.pointerType === 'pen') this.cancelInput();
			if (!this.active) this.beginInput('touch', 'pen', stylus.identifier, stylus.clientX, stylus.clientY, pressureCurve(stylus.force), stylus.target, undefined, { ...touchAngles(stylus), t: e.timeStamp });
			return;
		}
		// Finger(s): a palm, or the hand near the Pencil, must not scroll or zoom.
		let palm = false;
		let near = false;
		for (const t of Array.from(e.changedTouches)) {
			const r = this.guard.fingerDown(t.identifier, t.clientX, t.clientY, touchRadius(t), now, this.guardView);
			this.applyGuard(r);
			if (r.verdict === 'palm') palm = true;
			else if (r.verdict === 'near') near = true;
		}
		if (palm || near) e.preventDefault();
		if (palm) {
			this.killTap();
			return;
		}
		this.trackFingers(e, 'start', near);
	}

	private onTouchMove(e: TouchEvent): void {
		const a = this.active;
		if (a?.source === 'touch') {
			for (const t of Array.from(e.changedTouches)) {
				if (t.identifier === a.id) this.moveInput(t.clientX, t.clientY, pressureCurve(t.force), { ...touchAngles(t), t: e.timeStamp });
			}
			e.preventDefault();
			e.stopPropagation();
			return;
		}
		if (this.prefs.tool !== 'text' && Array.from(e.touches).some(isStylus)) {
			e.preventDefault();
			e.stopPropagation();
			return;
		}
		const now = performance.now();
		let palm = false;
		let near = false;
		for (const t of Array.from(e.changedTouches)) {
			if (isStylus(t)) continue;
			const r = this.guard.fingerMove(t.identifier, t.clientX, t.clientY, touchRadius(t), now);
			this.applyGuard(r);
			if (r.verdict === 'palm') palm = true;
			else if (r.verdict === 'near') near = true;
		}
		if (palm || near) e.preventDefault();
		if (palm) {
			this.killTap();
			return;
		}
		this.trackFingers(e, 'move');
	}

	private onTouchEnd(e: TouchEvent): void {
		const now = performance.now();
		let palm = false;
		for (const t of Array.from(e.changedTouches)) {
			if (isStylus(t)) {
				if (this.guard.pencilUp(now)) this.setScrollLock(false);
				continue;
			}
			const r = this.guard.fingerUp(t.identifier);
			if (r.unlock) this.setScrollLock(false);
			if (r.verdict === 'palm') palm = true;
		}
		this.syncGuard(e, now);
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
		if (this.prefs.tool !== 'text' && Array.from(e.changedTouches).some(isStylus)) {
			e.preventDefault();
			e.stopPropagation();
			return;
		}
		if (palm) this.killTap();
		this.trackFingers(e, 'end');
	}

	private readonly guardView = (): ViewSnapshot => ({ left: this.scroller.scrollLeft, top: this.scroller.scrollTop, zoom: this.zoom });

	/** Carries out what the touch guard decided: stop scrolling, put the view back. */
	private applyGuard(a: GuardAction): void {
		if (a.lock) this.setScrollLock(true);
		if (a.lock || a.undo) {
			this.cancelPinch();
			this.killTap();
		}
		if (a.undo) {
			if (Math.abs(a.undo.zoom - this.zoom) > 1e-4) this.setZoom(a.undo.zoom);
			this.scroller.scrollLeft = a.undo.left;
			this.scroller.scrollTop = a.undo.top;
		}
	}

	/** Lets the guard forget touches the browser no longer reports. */
	private syncGuard(e: TouchEvent, now: number): void {
		const touches = Array.from(e.touches);
		if (this.guard.sync(touches.map((t) => t.identifier), touches.some(isStylus), now)) this.setScrollLock(false);
	}

	/** overflow: hidden stops a native scroll or fling that a hand started (keeping the position). */
	private setScrollLock(on: boolean): void {
		const sc = this.scroller;
		if (sc.classList.contains('is-touch-locked') === on) return;
		const { scrollLeft, scrollTop } = sc;
		sc.classList.toggle('is-touch-locked', on);
		sc.scrollLeft = scrollLeft;
		sc.scrollTop = scrollTop;
	}

	/** The finger tap in progress, if any, is not a command after all. */
	private killTap(): void {
		if (this.tap) this.tap.moved = true;
	}

	/** Drops a pinch in progress without zooming (it was never applied). */
	private cancelPinch(): void {
		if (!this.pinch) return;
		this.pinch = null;
		this.pagesEl.style.transform = '';
		this.pagesEl.style.transformOrigin = '';
	}

	/**
	 * Finger taps: one finger = follow a link (or, if turned on, switch to the
	 * eraser); two fingers = undo; three fingers = redo.
	 */
	private trackFingers(e: TouchEvent, phase: 'start' | 'move' | 'end', near = false): void {
		const now = performance.now();
		for (const t of Array.from(e.changedTouches)) {
			if (phase === 'end') this.fingers.delete(t.identifier);
			else this.fingers.set(t.identifier, [t.clientX, t.clientY]);
		}
		const fingers = Array.from(e.touches).filter((t) => !isStylus(t));
		if (phase === 'start') {
			if (!this.tap) {
				const first = e.changedTouches[0];
				// A tap that stops a fling scroll is not a command.
				const flinging = now - this.lastScrollAt < 120;
				this.tap = { start: now, max: 0, pos: new Map(), moved: flinging || isPalm(first), near, x: first.clientX, y: first.clientY };
			}
			if (near) this.tap.near = true;
			for (const t of Array.from(e.changedTouches)) {
				this.tap.pos.set(t.identifier, [t.clientX, t.clientY]);
				if (isPalm(t)) this.tap.moved = true;
			}
			this.tap.max = Math.max(this.tap.max, fingers.length);
		} else if (phase === 'move' && this.tap) {
			for (const t of Array.from(e.changedTouches)) {
				const p = this.tap.pos.get(t.identifier);
				if (p && Math.hypot(t.clientX - p[0], t.clientY - p[1]) > TAP_MAX_MOVE_PX) this.tap.moved = true;
			}
		} else if (phase === 'end' && this.tap && fingers.length === 0) {
			const tap = this.tap;
			this.tap = null;
			if (tap.moved || this.pinch || now - tap.start > TAP_MAX_MS) return;
			// One finger near the Pencil is more likely the hand than a tap on a link.
			if (tap.max === 1 && !tap.near) void this.onFingerTap(tap.x, tap.y);
			else if (tap.max === 2 && this.host.settings.twoFingerUndo) this.undo();
			else if (tap.max === 3 && this.host.settings.twoFingerUndo) this.redo();
		}
	}

	private async onFingerTap(clientX: number, clientY: number): Promise<void> {
		const link = await this.linkAt(clientX, clientY);
		if (link) {
			await this.followLink(link);
			return;
		}
		const tool = this.prefs.tool;
		if (tool === 'lasso') {
			(this.handlers.lasso as LassoHandler).clearSelection();
			return;
		}
		if (this.host.settings.fingerTapToggle && (isInkTool(tool) || tool === 'eraser')) this.toggleEraser();
	}

	private async onClick(e: MouseEvent): Promise<void> {
		// Desktop: links work in text mode, or with Ctrl/⌘ + click in any mode.
		if (this.prefs.tool !== 'text' && !e.metaKey && !e.ctrlKey) return;
		if (this.selectionInPages()) return;
		const link = await this.linkAt(e.clientX, e.clientY);
		if (link) await this.followLink(link);
	}

	private onPointerDown(e: PointerEvent): void {
		if (e.pointerType === 'touch') return;
		// On iPad the Pencil is handled through touch events (smoother, and lets fingers
		// scroll). Until the first stylus touch arrives we also accept pen pointer
		// events, so drawing still works if touch events ever lack `touchType`.
		if (e.pointerType === 'pen' && this.stylusSeen) return;
		if (e.pointerType === 'mouse' && (e.button !== 0 || e.metaKey || e.ctrlKey)) return;
		if (this.active || this.prefs.tool === 'text') return;
		if (e.pointerType === 'pen') this.applyGuard(this.guard.pencilDown(performance.now()));
		const eraserButton = e.pointerType === 'pen' && (e.buttons & 32) !== 0;
		const pressure = e.pointerType === 'pen' ? pressureCurve(e.pressure) : 0.5;
		if (!this.beginInput('pointer', e.pointerType, e.pointerId, e.clientX, e.clientY, pressure, e.target, eraserButton ? 'eraser' : undefined, { ...pointerAngles(e), t: e.timeStamp })) {
			if (e.pointerType === 'pen' && this.guard.pencilUp(performance.now())) this.setScrollLock(false);
			return;
		}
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
		if (!a) {
			// Hover preview (mouse, or Apple Pencil hover on supported iPads).
			if ((e.pointerType === 'mouse' || e.pointerType === 'pen') && e.buttons === 0) {
				const pageEl = (e.target as Element | null)?.closest?.('.pdf-ink-page') as HTMLElement | null;
				const slot = pageEl ? this.slotMap.get(pageEl.dataset.key ?? '') : undefined;
				this.setHover(slot ? { slot, clientX: e.clientX, clientY: e.clientY, angles: pointerAngles(e) } : null);
			}
			return;
		}
		if (a.source !== 'pointer' || e.pointerId !== a.id) return;
		const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
		for (const ev of events.length ? events : [e]) {
			this.moveInput(ev.clientX, ev.clientY, a.pointerType === 'pen' ? pressureCurve(ev.pressure) : 0.5, { ...pointerAngles(ev), t: ev.timeStamp });
		}
		e.preventDefault();
	}

	private onPointerUp(e: PointerEvent): void {
		const a = this.active;
		if (!a || a.source !== 'pointer' || e.pointerId !== a.id) return;
		if (a.pointerType === 'pen' && this.guard.pencilUp(performance.now())) this.setScrollLock(false);
		this.endInput();
	}

	private setHover(hover: PdfInkEditor['hover']): void {
		const tool = this.effectiveTool;
		const show = hover && (isInkTool(tool) || tool === 'eraser') ? hover : null;
		// Track how the hovering Pencil is held; an upright Pencil's azimuth is noise.
		const a = show?.angles;
		if (!show) this.hoverAxis = null;
		else if (a?.azimuth !== undefined && a.altitude !== undefined && a.altitude < Math.PI / 2 - 0.2) {
			const c = Math.cos(2 * a.azimuth);
			const s = Math.sin(2 * a.azimuth);
			this.hoverAxis = this.hoverAxis ? { c: this.hoverAxis.c * 0.6 + c * 0.4, s: this.hoverAxis.s * 0.6 + s * 0.4 } : { c, s };
		}
		if (!show && !this.hover) return;
		this.hover = show;
		this.scheduleLive();
	}

	/** Where the fountain nib's edge points for the hover preview. */
	private previewNibAngle(): number {
		if (!this.host.settings.followPencilAngle) return DEFAULT_NIB_ANGLE;
		if (this.hoverAxis && Math.hypot(this.hoverAxis.c, this.hoverAxis.s) > 0.3) return nibEdge(Math.atan2(this.hoverAxis.s, this.hoverAxis.c) / 2);
		return this.lastNibAngle ?? DEFAULT_NIB_ANGLE;
	}

	private onWheel(e: WheelEvent): void {
		// Trackpad pinch (and Ctrl/⌘ + wheel) zooms.
		if (!e.ctrlKey && !e.metaKey) return;
		e.preventDefault();
		this.zoomBy(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
	}

	private onGesture(e: GestureLike, phase: 'start' | 'change' | 'end'): void {
		e.preventDefault();
		const now = performance.now();
		if (phase === 'start') {
			// A palm with a finger, or a hand laid down by the Pencil, is not a pinch.
			if (this.active || !this.guard.canPinch(now, true)) return;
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
		if (this.active || !this.guard.canPinch(now, false)) {
			this.cancelPinch();
			return;
		}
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

	private toPagePoint(slot: PageSlot, clientX: number, clientY: number, pressure: number, angles: Angles = {}): PagePoint {
		const r = slot.el.getBoundingClientRect();
		const k = this.scaleOf(slot);
		return { slot, x: round2((clientX - r.left) / k), y: round2((clientY - r.top) / k), pressure, clientX, clientY, ...angles };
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
		angles?: Angles,
	): boolean {
		if (this.pinch || this.store.isReadOnly) return false;
		const tool = toolOverride ?? this.effectiveTool;
		const handler = this.handlers[tool];
		if (!handler) return false;
		const pageEl = (target instanceof Element ? target.closest('.pdf-ink-page') : null) as HTMLElement | null;
		const slot = (pageEl && this.slotMap.get(pageEl.dataset.key ?? '')) || this.pagePointAt(clientX, clientY, true)?.slot;
		if (!slot) return false;
		this.palette?.close();
		this.menu?.close();
		this.hover = null;
		const p = this.toPagePoint(slot, clientX, clientY, pressure, angles);
		this.penPalette.penAt(clientX, clientY);
		const temporary = !toolOverride && this.temporaryTool !== null;
		if (temporary) window.clearTimeout(this.temporaryTimer);
		this.active = {
			source, pointerType, id, handler, slot, last: p, lastX: clientX, lastY: clientY, anchorX: clientX, anchorY: clientY,
			travel: 0, holdTimer: 0, startedAt: performance.now(), tool, temporary,
		};
		handler.begin(p);
		this.armHold();
		return true;
	}

	private moveInput(clientX: number, clientY: number, pressure: number, angles?: Angles): void {
		const a = this.active;
		if (!a) return;
		const p = this.toPagePoint(a.slot, clientX, clientY, pressure, angles);
		a.travel += Math.hypot(clientX - a.lastX, clientY - a.lastY);
		a.lastX = clientX;
		a.lastY = clientY;
		a.last = p;
		this.penPalette.penAt(clientX, clientY);
		if (Math.hypot(clientX - a.anchorX, clientY - a.anchorY) > HOLD_TOLERANCE_PX) {
			a.anchorX = clientX;
			a.anchorY = clientY;
			this.armHold();
		}
		a.handler.move(p);
	}

	/** Restarts the "held still" timer. */
	private armHold(): void {
		const a = this.active;
		if (!a) return;
		window.clearTimeout(a.holdTimer);
		a.holdTimer = window.setTimeout(() => this.onHold(a), HOLD_MS);
	}

	private onHold(a: ActiveInput): void {
		if (this.active !== a) return;
		if (a.travel < PALETTE_MAX_TRAVEL_PX && this.host.settings.holdPalette) {
			// Held still where it touched down: open the tool palette at the tip.
			const { clientX, clientY } = a.last;
			this.cancelInput();
			this.openPalette(clientX, clientY);
			return;
		}
		a.handler.hold?.(a.last);
	}

	private endInput(): void {
		const a = this.active;
		if (!a) return;
		this.active = null;
		window.clearTimeout(a.holdTimer);
		const tap = performance.now() - a.startedAt < PENCIL_TAP_MS && a.travel < PENCIL_TAP_TRAVEL_PX;
		if (tap && isInkTool(a.tool) && !a.temporary && this.host.settings.tripleTapEraser) {
			const stroke = a.handler.detach?.();
			if (stroke) {
				this.clearWet();
				this.onPencilTap(a, stroke);
				return;
			}
		}
		this.flushTaps(); // dots first, so they stay under this stroke
		a.handler.end();
		this.clearWet();
		// One-shot eraser: lifting the Pencil goes back to the pen.
		if (a.temporary) this.endTemporaryTool();
	}

	private cancelInput(): void {
		const a = this.active;
		if (!a) return;
		this.active = null;
		window.clearTimeout(a.holdTimer);
		a.handler.cancel();
		this.clearWet();
	}

	// -----------------------------------------------------------------------
	// Live layer (strokes being drawn, lasso, laser, hover cursor)
	// -----------------------------------------------------------------------

	private scheduleLive(): void {
		if (this.liveFrame || this.closed) return;
		this.liveFrame = requestAnimationFrame(() => {
			this.liveFrame = 0;
			this.drawLive();
		});
	}

	private drawLive(): void {
		const ctx = this.live.getContext('2d');
		if (!ctx) return;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, this.live.width, this.live.height);
		const d = this.liveDpr;
		const stage = this.stage.getBoundingClientRect();
		const L: LiveDraw = {
			ctx,
			page: (slot) => {
				const r = slot.el.getBoundingClientRect();
				const k = this.scaleOf(slot);
				// Page layers sit on whole device pixels; so does the wet ink, to land exactly where it will dry.
				ctx.setTransform(d * k, 0, 0, d * k, Math.round(d * (r.left - stage.left)), Math.round(d * (r.top - stage.top)));
				return true;
			},
			screen: () => ctx.setTransform(d, 0, 0, d, 0, 0),
			scaleOf: (slot) => this.scaleOf(slot),
			ink: (slot, bounds) => {
				wetUsed = true;
				return this.wetContext(slot, bounds);
			},
		};
		let wetUsed = false;
		const handler = this.handler;
		handler?.drawLive?.(L);
		// The eraser button on desktop pens draws through the eraser handler.
		if (this.active && this.active.handler !== handler) this.active.handler.drawLive?.(L);
		if (!wetUsed) this.clearWet();

		for (const t of this.pendingTaps) {
			if (L.page(t.slot)) drawStroke(ctx, t.stroke);
		}

		// Writing with the fountain pen: the nib line stays at the tip, turning with the Pencil.
		const writing = this.active;
		const nibNow = writing?.handler.nibAngle?.() ?? null;
		if (writing && nibNow !== null) {
			L.screen();
			ctx.beginPath();
			const x = writing.lastX - stage.left;
			const y = writing.lastY - stage.top;
			const half = Math.max(6, this.prefs.pen.width * this.scaleOf(writing.slot) * 0.8);
			ctx.moveTo(x - Math.cos(nibNow) * half, y - Math.sin(nibNow) * half);
			ctx.lineTo(x + Math.cos(nibNow) * half, y + Math.sin(nibNow) * half);
			ctx.strokeStyle = this.prefs.pen.color;
			ctx.lineWidth = 2;
			ctx.lineCap = 'round';
			ctx.globalAlpha = 0.45;
			ctx.stroke();
			ctx.globalAlpha = 1;
		}
		const hover = this.hover;
		if (hover && !this.active) {
			const tool = this.effectiveTool;
			L.screen();
			ctx.beginPath();
			const x = hover.clientX - stage.left;
			const y = hover.clientY - stage.top;
			if (tool === 'pen' && this.prefs.pen.nib === 'fountain') {
				// The fountain nib's edge: a short line, turned the way the nib will write
				// (moving along it draws a hairline, across it the full width).
				const style = this.prefs.pen;
				const edge = this.previewNibAngle();
				const half = Math.max(6, style.width * this.scaleOf(hover.slot) * 0.8);
				ctx.moveTo(x - Math.cos(edge) * half, y - Math.sin(edge) * half);
				ctx.lineTo(x + Math.cos(edge) * half, y + Math.sin(edge) * half);
				ctx.strokeStyle = style.color;
				ctx.lineWidth = 2;
				ctx.lineCap = 'round';
				ctx.globalAlpha = 0.6;
				ctx.stroke();
				ctx.globalAlpha = 1;
			} else if (isInkTool(tool)) {
				const style = this.prefs[tool];
				const r = Math.max(1, (style.width * this.scaleOf(hover.slot)) / 2);
				ctx.arc(x, y, r, 0, Math.PI * 2);
				ctx.fillStyle = style.color;
				ctx.globalAlpha = 0.55;
				ctx.fill();
				ctx.globalAlpha = 1;
			} else {
				ctx.arc(x, y, ERASER_RADIUS_PX, 0, Math.PI * 2);
				ctx.strokeStyle = 'rgba(110,110,110,0.8)';
				ctx.lineWidth = 1.2;
				ctx.stroke();
			}
		}
		if (handler?.animating?.()) this.scheduleLive();
	}
}

interface GestureLike {
	scale: number;
	clientX?: number;
	clientY?: number;
	preventDefault(): void;
}
