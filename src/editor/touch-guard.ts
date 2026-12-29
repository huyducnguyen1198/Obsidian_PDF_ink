/**
 * Decides which finger touches may scroll, pinch or tap while you write with the
 * Apple Pencil, so a resting hand doesn't move or zoom the page.
 *
 * - While the Pencil is down, hovering, or lifted less than PENCIL_NEAR_MS ago, a
 *   new finger touch doesn't scroll or pinch ("near"). Two- and three-finger taps
 *   still undo and redo, but one-finger taps (links, eraser toggle) are ignored.
 * - A touch as big as a palm, or one that grows to that size, is the hand ("palm"):
 *   it and every other touch that comes down with it do nothing.
 * - When the hand or the Pencil shows up just after a finger started scrolling,
 *   the finger was probably the hand settling: the scroll (and zoom) is undone,
 *   and scrolling is locked until the hand and the Pencil are gone.
 *
 * Pure logic (no DOM), so it can be unit tested with made-up times.
 */

/** The Pencil counts as near for this long after it lifts or stops hovering (ms). */
export const PENCIL_NEAR_MS = 500;
/** A touch with a bigger radius than this (CSS px) is a palm or the side of a hand. */
export const PALM_RADIUS = 34;
/** A scroll this young (ms) and this short (px) when the hand or the Pencil arrives is undone... */
export const UNDO_YOUNG_MS = 600;
export const UNDO_YOUNG_PX = 150;
/** ...and so is one whose fingers are still down and moved less than this (px). */
export const UNDO_DRIFT_PX = 48;
/** A fling may still be gliding this long after the swipe began (ms). */
export const FLING_MS = 2500;

export type ViewSnapshot = { left: number; top: number; zoom: number };
export type FingerVerdict = 'allow' | 'near' | 'palm';
/** What the editor should do: put the view back, and/or stop all scrolling. */
export type GuardAction = { undo?: ViewSnapshot; lock?: boolean };

type Gesture = { at: number; snap: ViewSnapshot; travel: number; down: boolean };

export class TouchGuard {
	/** Fingers that may scroll, with where they came down. */
	private readonly allowed = new Map<number, [number, number]>();
	/** Fingers that came down near the Pencil: no scroll, but they count for multi-finger taps. */
	private readonly near = new Set<number>();
	/** Palms, and anything that touched with them: ignored for their whole life. */
	private readonly palms = new Set<number>();
	private pencilIsDown = false;
	private pencilLast = -Infinity;
	private gesture: Gesture | null = null;
	/** Scrolling is stopped (the editor sets overflow: hidden) until everything lifts. */
	locked = false;

	/** The Pencil is down, hovering, or just lifted. */
	pencilNear(now: number): boolean {
		return this.pencilIsDown || now - this.pencilLast < PENCIL_NEAR_MS;
	}

	/**
	 * Pinch-zoom may start now (no hand, Pencil away), or, for a pinch already
	 * going, may go on (no hand has landed and the Pencil isn't writing).
	 */
	canPinch(now: number, starting: boolean): boolean {
		if (this.locked || this.palms.size) return false;
		return starting ? !this.near.size && !this.pencilNear(now) : !this.pencilIsDown;
	}

	/** Apple Pencil hovering (or any pen pointer event). */
	pencilHover(now: number): void {
		this.pencilLast = Math.max(this.pencilLast, now);
	}

	pencilDown(now: number): GuardAction {
		this.pencilIsDown = true;
		this.pencilLast = now;
		return this.handArrived(now, false);
	}

	/** The Pencil lifted. Returns whether scrolling can come back. */
	pencilUp(now: number): boolean {
		this.pencilIsDown = false;
		this.pencilLast = now;
		return this.maybeUnlock();
	}

	fingerDown(id: number, x: number, y: number, radius: number | undefined, now: number, view: () => ViewSnapshot): { verdict: FingerVerdict } & GuardAction {
		if (isPalmRadius(radius)) {
			this.forget(id);
			this.palms.add(id);
			return { verdict: 'palm', ...this.handArrived(now, true) };
		}
		// Anything that lands with a palm, while the Pencil writes, or while scrolling
		// is locked, is the hand too.
		if (this.palms.size || this.locked || this.pencilIsDown) {
			this.palms.add(id);
			return { verdict: 'palm' };
		}
		if (this.pencilNear(now) || this.near.size) {
			this.near.add(id);
			return { verdict: 'near' };
		}
		if (!this.allowed.size) this.gesture = { at: now, snap: view(), travel: 0, down: true };
		this.allowed.set(id, [x, y]);
		return { verdict: 'allow' };
	}

	fingerMove(id: number, x: number, y: number, radius: number | undefined, now: number): { verdict: FingerVerdict } & GuardAction {
		if (this.palms.has(id)) return { verdict: 'palm' };
		if (isPalmRadius(radius)) {
			// A touch that spreads out is a palm settling, not a fingertip.
			this.forget(id);
			this.palms.add(id);
			return { verdict: 'palm', ...this.handArrived(now, true) };
		}
		if (this.near.has(id)) return { verdict: 'near' };
		const start = this.allowed.get(id);
		if (start && this.gesture) this.gesture.travel = Math.max(this.gesture.travel, Math.hypot(x - start[0], y - start[1]));
		return { verdict: this.locked ? 'palm' : 'allow' };
	}

	/** A finger lifted (or was cancelled): what it was, and whether scrolling can come back. */
	fingerUp(id: number): { verdict: FingerVerdict; unlock: boolean } {
		const verdict: FingerVerdict = this.palms.has(id) ? 'palm' : this.near.has(id) ? 'near' : 'allow';
		this.forget(id);
		if (!this.allowed.size && this.gesture) this.gesture.down = false;
		return { verdict, unlock: this.maybeUnlock() };
	}

	/**
	 * Drops touches the browser no longer reports (a lost touchend) and notices a
	 * Pencil that lifted without telling us, so nothing can stay stuck. Returns
	 * whether scrolling can come back.
	 */
	sync(touchIds: number[], pencilOnScreen: boolean, now: number): boolean {
		const live = new Set(touchIds);
		for (const set of [this.near, this.palms]) for (const id of set) if (!live.has(id)) set.delete(id);
		for (const id of this.allowed.keys()) if (!live.has(id)) this.allowed.delete(id);
		if (this.pencilIsDown && !pencilOnScreen) {
			this.pencilIsDown = false;
			this.pencilLast = now;
		}
		return this.maybeUnlock();
	}

	private forget(id: number): void {
		this.allowed.delete(id);
		this.near.delete(id);
		this.palms.delete(id);
	}

	/** The hand (a palm) or the Pencil just arrived: stop and maybe undo a scroll the hand made. */
	private handArrived(now: number, palm: boolean): GuardAction {
		const g = this.gesture;
		const scrolling = this.allowed.size > 0;
		// Fingers already down are part of the same hand now.
		for (const id of this.allowed.keys()) this.palms.add(id);
		this.allowed.clear();
		// A long, quick swipe is a real scroll (maybe a fling you stop by writing): kept.
		const young = !!g && now - g.at < UNDO_YOUNG_MS && g.travel < UNDO_YOUNG_PX;
		const drift = !!g && g.down && g.travel < UNDO_DRIFT_PX;
		const action: GuardAction = {};
		// (A finger that never moved can't have scrolled anything.)
		if (g && g.travel >= 3 && (young || drift)) {
			action.undo = g.snap;
			this.gesture = null;
		}
		// Stop native scrolling when a finger was involved, and a fling still gliding.
		const gliding = !!g && !g.down && g.travel >= 3 && now - g.at < FLING_MS;
		if (scrolling || action.undo || palm || gliding) {
			this.locked = true;
			action.lock = true;
		}
		return action;
	}

	/** Unlocks once the Pencil and every touch are gone; true if it just did. */
	private maybeUnlock(): boolean {
		if (!this.locked || this.pencilIsDown || this.allowed.size || this.near.size || this.palms.size) return false;
		this.locked = false;
		return true;
	}
}

export function isPalmRadius(radius: number | undefined): boolean {
	return typeof radius === 'number' && radius > PALM_RADIUS;
}
