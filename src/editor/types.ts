import type { Change, InkDocument, InkStroke } from '../model';
import type { PageEntry } from '../pages';
import type { ToolPrefs } from '../prefs';
import type { ScribbleSensitivity } from '../shapes';

/** A clickable link area on a PDF page, in page units. */
export interface LinkArea {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
	url?: string;
	dest?: unknown;
}

/** One page on screen (a PDF page or an inserted page). */
export interface PageSlot {
	key: string;
	entry: PageEntry;
	/** Size in PDF points (scale 1). */
	w: number;
	h: number;
	sizeKnown: boolean;
	el: HTMLDivElement;
	pdfCanvas: HTMLCanvasElement | null;
	inkCanvas: HTMLCanvasElement | null;
	/** Scale the background canvas was rendered at (0 = not rendered). */
	pdfScale: number;
	near: boolean;
	task: { cancel(): void } | null;
	textLayer: HTMLDivElement | null;
	textScale: number;
	links: LinkArea[] | null;
}

/** A pointer position on a page. x/y are in page units (PDF points). */
export interface PagePoint {
	slot: PageSlot;
	x: number;
	y: number;
	pressure: number;
	clientX: number;
	clientY: number;
	/** Apple Pencil / stylus angles in radians, when the device reports them. */
	altitude?: number;
	azimuth?: number;
	/** Event time (ms, performance.now() clock), for ink prediction. */
	t?: number;
}

/** Drawing helpers for the live (overlay) canvas. */
export interface LiveDraw {
	ctx: CanvasRenderingContext2D;
	/** Sets the transform to the page's units. Returns false if the page isn't on screen. */
	page(slot: PageSlot): boolean;
	/** Sets the transform to CSS pixels of the drawing area. */
	screen(): void;
	scaleOf(slot: PageSlot): number;
	/**
	 * Wet ink: a context on a layer over the page, the same size and resolution as the
	 * page's ink, set to page units. Ink drawn here lands exactly where it will dry, so
	 * lifting the Pencil changes nothing on screen. `bounds` (page units) must cover
	 * everything drawn this frame.
	 */
	ink(slot: PageSlot, bounds: { minX: number; minY: number; maxX: number; maxY: number }): CanvasRenderingContext2D | null;
}

/** What tools can do to the editor. */
export interface EditorContext {
	readonly doc: InkDocument;
	readonly prefs: ToolPrefs;
	readonly stage: HTMLElement;
	readonly holdShapes: boolean;
	/** Scribbling back and forth over ink with the pen erases it. */
	readonly scribbleErase: boolean;
	readonly scribbleSensitivity: ScribbleSensitivity;
	/** Fountain nib takes its angle from the Pencil's azimuth. */
	readonly followPencilAngle: boolean;
	/** The nib angle to start a fountain stroke with (hover angle, else the last stroke's). */
	startNibAngle(): number;
	/** Draw a little ahead of the Pencil to hide lag. */
	readonly inkPrediction: boolean;
	scaleOf(slot: PageSlot): number;
	slotByKey(key: string): PageSlot | undefined;
	/** Apply a change, record it for undo, redraw and save. */
	commit(change: Change): void;
	/** Record a change the tool already applied to the document. */
	record(change: Change): void;
	redrawPage(key: string, exclude?: ReadonlySet<string>): void;
	requestLive(): void;
	/** Page point → position in the stage, in CSS px. */
	toStage(slot: PageSlot, x: number, y: number): { x: number; y: number };
	icon(el: HTMLElement, name: string): void;
	/** Short message at the bottom of the page area. */
	toast(text: string): void;
}

/** One drawing tool. Gets begin → move* → end (or cancel) per Pencil/mouse stroke. */
export interface ToolHandler {
	begin(p: PagePoint): void;
	move(p: PagePoint): void;
	end(): void;
	/** Abandon the current gesture, undoing anything it did. */
	cancel(): void;
	/** Finish the stroke being drawn but hand it back instead of saving it (a tap that may be a gesture). */
	detach?(): InkStroke | null;
	/** The fountain nib's angle at the tip while drawing with it, else null. */
	nibAngle?(): number | null;
	/** The Pencil has been held still mid-stroke. */
	hold?(p: PagePoint): void;
	drawLive?(live: LiveDraw): void;
	/** True while the tool needs the live layer to keep animating. */
	animating?(): boolean;
	/** Strokes changed outside the tool (undo, sync…). */
	docChanged?(): void;
	/** Scroll or zoom changed. */
	viewChanged?(): void;
	/** The user switched to another tool. */
	deactivate?(): void;
}
