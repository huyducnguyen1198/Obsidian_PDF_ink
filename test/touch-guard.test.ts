import { describe, expect, it } from 'vitest';
import { PENCIL_NEAR_MS, TouchGuard, ViewSnapshot } from '../src/editor/touch-guard';

const FINGER = 21;
const PALM = 52;
let view: ViewSnapshot = { left: 0, top: 0, zoom: 1 };
const at = () => view;

describe('TouchGuard', () => {
	it('lets a finger scroll when the Pencil is away', () => {
		const g = new TouchGuard();
		expect(g.fingerDown(1, 100, 100, FINGER, 1000, at)).toEqual({ verdict: 'allow' });
		expect(g.fingerMove(1, 100, 300, FINGER, 1100).verdict).toBe('allow');
		expect(g.fingerUp(1)).toEqual({ verdict: 'allow', unlock: false });
		expect(g.locked).toBe(false);
	});

	it('ignores fingers while the Pencil hovers or just lifted', () => {
		const g = new TouchGuard();
		g.pencilHover(1000);
		expect(g.fingerDown(1, 0, 0, FINGER, 1200, at).verdict).toBe('near');
		g.fingerUp(1);
		expect(g.fingerDown(2, 0, 0, FINGER, 1000 + PENCIL_NEAR_MS + 100, at).verdict).toBe('allow');
		g.fingerUp(2);
		g.pencilDown(5000);
		expect(g.fingerDown(3, 0, 0, FINGER, 5100, at).verdict).toBe('palm');
		g.fingerUp(3);
		g.pencilUp(5200);
		expect(g.fingerDown(4, 0, 0, FINGER, 5500, at).verdict).toBe('near');
		g.fingerUp(4);
		expect(g.fingerDown(5, 0, 0, FINGER, 5800, at).verdict).toBe('allow');
	});

	it('a touch that comes down near the Pencil stays ignored after the Pencil leaves', () => {
		const g = new TouchGuard();
		g.pencilUp(1000);
		expect(g.fingerDown(1, 0, 0, FINGER, 1100, at).verdict).toBe('near');
		expect(g.fingerMove(1, 0, 200, FINGER, 3000).verdict).toBe('near');
		// a second finger with it counts for a two-finger tap, but doesn't scroll
		expect(g.fingerDown(2, 40, 0, FINGER, 3000, at).verdict).toBe('near');
	});

	it('a palm, and anything that touches with it, does nothing', () => {
		const g = new TouchGuard();
		const down = g.fingerDown(1, 0, 0, PALM, 1000, at);
		expect(down.verdict).toBe('palm');
		expect(down.lock).toBe(true);
		expect(g.fingerDown(2, 50, 0, FINGER, 1050, at).verdict).toBe('palm');
		expect(g.canPinch(1050, true)).toBe(false);
		expect(g.fingerUp(1).unlock).toBe(false);
		expect(g.fingerUp(2)).toEqual({ verdict: 'palm', unlock: true });
		expect(g.locked).toBe(false);
	});

	it('a touch that spreads into a palm undoes the scroll it made', () => {
		const g = new TouchGuard();
		view = { left: 0, top: 500, zoom: 1 };
		g.fingerDown(1, 100, 100, FINGER, 1000, at);
		view = { left: 0, top: 530, zoom: 1 };
		g.fingerMove(1, 100, 70, FINGER, 1050);
		const grown = g.fingerMove(1, 100, 68, PALM, 1100);
		expect(grown.verdict).toBe('palm');
		expect(grown.undo).toEqual({ left: 0, top: 500, zoom: 1 });
		expect(grown.lock).toBe(true);
	});

	it('the Pencil landing undoes a hand drift, but keeps a real scroll', () => {
		// The hand settled 20 px two seconds ago and is still down: undone.
		let g = new TouchGuard();
		view = { left: 0, top: 100, zoom: 1 };
		g.fingerDown(1, 0, 0, FINGER, 0, at);
		g.fingerMove(1, 0, 20, FINGER, 300);
		let a = g.pencilDown(2000);
		expect(a.undo).toEqual({ left: 0, top: 100, zoom: 1 });
		expect(a.lock).toBe(true);
		expect(g.fingerMove(1, 0, 60, FINGER, 2100).verdict).toBe('palm');
		// A long swipe, still down: kept, but stopped.
		g = new TouchGuard();
		g.fingerDown(1, 0, 0, FINGER, 0, at);
		g.fingerMove(1, 0, 400, FINGER, 200);
		a = g.pencilDown(300);
		expect(a.undo).toBeUndefined();
		expect(a.lock).toBe(true);
		// A quick short brush that lifted just before the Pencil: undone.
		g = new TouchGuard();
		g.fingerDown(1, 0, 0, FINGER, 0, at);
		g.fingerMove(1, 0, 60, FINGER, 80);
		g.fingerUp(1);
		expect(g.pencilDown(400).undo).toBeDefined();
		// A finger tap a moment before writing scrolled nothing: nothing to undo or lock.
		g = new TouchGuard();
		g.fingerDown(1, 0, 0, FINGER, 0, at);
		g.fingerUp(1);
		expect(g.pencilDown(200)).toEqual({});
		// Scrolling comes back when the Pencil lifts.
		g = new TouchGuard();
		g.fingerDown(1, 0, 0, FINGER, 0, at);
		g.fingerMove(1, 0, 400, FINGER, 200);
		g.fingerUp(1);
		expect(g.pencilDown(500).lock).toBe(true); // stops the fling under the Pencil
		expect(g.pencilUp(900)).toBe(true);
	});

	it('pinch: not with a palm or near the Pencil; a pinch going on survives a hover, not a Pencil touch', () => {
		const g = new TouchGuard();
		g.fingerDown(1, 0, 0, FINGER, 0, at);
		g.fingerDown(2, 80, 0, FINGER, 10, at);
		expect(g.canPinch(20, true)).toBe(true);
		g.pencilHover(100);
		expect(g.canPinch(110, true)).toBe(false);
		expect(g.canPinch(110, false)).toBe(true);
		g.pencilDown(200);
		expect(g.canPinch(210, false)).toBe(false);
	});

	it('nothing stays stuck when a touchend is lost', () => {
		const g = new TouchGuard();
		g.fingerDown(1, 0, 0, PALM, 0, at);
		g.pencilDown(100);
		expect(g.locked).toBe(true);
		expect(g.sync([], false, 5000)).toBe(true);
		expect(g.locked).toBe(false);
		expect(g.fingerDown(2, 0, 0, FINGER, 6000, at).verdict).toBe('allow');
	});
});
