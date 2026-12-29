// End-to-end check of the editor in a real browser (Chrome via Playwright).
//   node scripts/e2e.mjs [screenshotDir]
// Covers v0.1 (drawing, Pencil, eraser, undo, autosave, zoom) and v0.2 (gesture
// switches, hold palette, shapes, scribble-erase, partial eraser, lasso, laser,
// added pages, sidebar/outline, links, text highlight, export, reopen).
import esbuild from 'esbuild';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const shots = process.argv[2] ?? 'test-results';
mkdirSync(shots, { recursive: true });

// Fresh page, sample and styles every run (a stale styles.css would test old CSS).
mkdirSync('dev/harness/out', { recursive: true });
copyFileSync('dev/harness/index.html', 'dev/harness/out/index.html');
copyFileSync('dev/harness/sample.pdf', 'dev/harness/out/sample.pdf');
copyFileSync('styles.css', 'dev/harness/out/styles.css');
copyFileSync('node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'dev/harness/out/pdf.worker.min.mjs');

const ctx = await esbuild.context({
	entryPoints: { harness: 'dev/harness/harness.ts' },
	bundle: true, format: 'esm', target: 'es2022', outdir: 'dev/harness/out', logLevel: 'warning',
});
await ctx.rebuild();
const { port } = await ctx.serve({ servedir: 'dev/harness/out', port: 0 });
const url = `http://127.0.0.1:${port}/`;

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 820, height: 1100 }, deviceScaleFactor: 2, hasTouch: true });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

let failed = 0;
const check = (cond, msg) => {
	console.log(`${cond ? '✓' : '✗'} ${msg}`);
	if (!cond) failed++;
};
const ink = async () => JSON.parse((await page.evaluate(() => localStorage.getItem(`ink:${window.__ink.pdfName}.ink.json`))) ?? 'null');
const allStrokes = async () => {
	const d = await ink();
	return d ? Object.entries(d.pages).flatMap(([k, l]) => l.map((s) => ({ ...s, page: k }))) : [];
};
const count = async () => (await allStrokes()).length;
const saved = () => page.waitForFunction(() => document.querySelector('.pdf-ink-status')?.textContent === 'Saved', null, { timeout: 8000 });
const settle = async () => {
	await page.waitForTimeout(150);
	await saved();
};
const currentTool = () => page.evaluate(() => document.querySelector('.pdf-ink-root').dataset.tool);
/** Clicks a toolbar button, going through » when it's tucked away there (narrow bar). */
const tb = async (selector) => {
	const onBar = page.locator(`.pdf-ink-toolbar ${selector}`).first();
	if ((await onBar.count()) && (await onBar.isVisible())) return onBar.click();
	await page.locator('.pdf-ink-toolbar button[aria-label="More tools"]').click();
	await page.locator(`.pdf-ink-overflow-menu ${selector}`).first().click();
	if (await page.locator('.pdf-ink-overflow-menu').count()) await page.keyboard.press('Escape');
};
/** Picks a tool (tapping the pen you already hold would open its settings, so that's skipped). */
const tool = async (label) => {
	const sel = `button[aria-label^="${label}"]`;
	const b = page.locator(`.pdf-ink-toolbar ${sel}`).first();
	const pen = ['Pen', 'Pencil', 'Highlighter'].includes(label);
	if (pen && (await b.isVisible()) && (await b.evaluate((e) => e.classList.contains('is-active')))) return;
	await tb(sel);
};
const openStyleMenu = async () => {
	await page.locator('.pdf-ink-toolbar .pdf-ink-style-chip').click();
	await page.waitForSelector('.pdf-ink-style-menu');
};
const closeMenu = () => page.keyboard.press('Escape');
/** Pen type (Ball / Fountain / Brush), in the pen's settings panel. */
const nib = async (label) => {
	await openStyleMenu();
	await page.locator(`.pdf-ink-style-menu button[aria-label^="${label}"]`).click();
	await closeMenu();
};
const setSlider = (label, value) =>
	page.evaluate(({ label, value }) => {
		const input = document.querySelector(`.pdf-ink-style-menu input[aria-label="${label}"]`);
		input.value = String(value);
		input.dispatchEvent(new Event('input', { bubbles: true }));
		input.dispatchEvent(new Event('change', { bubbles: true }));
	}, { label, value });
const chipText = () => page.locator('.pdf-ink-toolbar .pdf-ink-style-chip').textContent();
const box = async (i) => page.locator('.pdf-ink-page').nth(i).boundingBox();

/** Mouse stroke through page points (PDF units) on page i. */
async function mouse(i, pts, steps = 6) {
	const b = await box(i);
	const s = b.width / 595;
	await page.mouse.move(b.x + pts[0][0] * s, b.y + pts[0][1] * s);
	await page.mouse.down();
	for (const [x, y] of pts.slice(1)) await page.mouse.move(b.x + x * s, b.y + y * s, { steps });
	await page.mouse.up();
}

/** Simulated Apple Pencil stroke (touch events with touchType "stylus"). */
async function pencil(i, pts, { holdEnd = 0 } = {}) {
	await page.evaluate(
		async ({ i, pts, holdEnd }) => {
			const pageEl = document.querySelectorAll('.pdf-ink-page')[i];
			const r = pageEl.getBoundingClientRect();
			const s = r.width / 595;
			const target = pageEl.querySelector('canvas') ?? pageEl;
			const t = ([x, y, f = 0.5, altitude, azimuth]) => ({
				identifier: 9, clientX: r.left + x * s, clientY: r.top + y * s, force: f, touchType: 'stylus', target,
				...(altitude !== undefined ? { altitudeAngle: altitude, azimuthAngle: azimuth ?? 0 } : {}),
			});
			const fire = (type, p) => {
				const ev = new Event(type, { bubbles: true, cancelable: true });
				Object.defineProperty(ev, 'changedTouches', { value: [t(p)] });
				Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [t(p)] });
				target.dispatchEvent(ev);
			};
			fire('touchstart', pts[0]);
			for (const p of pts.slice(1)) fire('touchmove', p);
			if (holdEnd) await new Promise((res) => setTimeout(res, holdEnd));
			fire('touchend', pts[pts.length - 1]);
		},
		{ i, pts, holdEnd },
	);
}

/** Finger tap with n fingers at a page point. */
async function fingerTap(i, x, y, n = 1) {
	await page.evaluate(
		({ i, x, y, n }) => {
			const el = document.querySelectorAll('.pdf-ink-page')[i];
			const r = el.getBoundingClientRect();
			const s = r.width / 595;
			const touches = Array.from({ length: n }, (_, j) => ({ identifier: j + 1, clientX: r.left + x * s + j * 40, clientY: r.top + y * s, force: 0, touchType: 'direct', target: el }));
			const fire = (type, changed, all) => {
				const ev = new Event(type, { bubbles: true, cancelable: true });
				Object.defineProperty(ev, 'changedTouches', { value: changed });
				Object.defineProperty(ev, 'touches', { value: all });
				el.dispatchEvent(ev);
			};
			touches.forEach((t, j) => fire('touchstart', [t], touches.slice(0, j + 1)));
			touches.forEach((t, j) => fire('touchend', [t], touches.slice(j + 1)));
		},
		{ i, x, y, n },
	);
}

const line = (x1, y1, x2, y2, n = 20) => Array.from({ length: n + 1 }, (_, j) => [x1 + ((x2 - x1) * j) / n, y1 + ((y2 - y1) * j) / n, 0.3 + 0.4 * Math.sin((Math.PI * j) / n)]);
const densify = (corners, per = 12, wobble = 0) =>
	corners.flatMap((pt, j) =>
		j === corners.length - 1
			? [[...pt, 0.5]]
			: Array.from({ length: per }, (_, q) => [
					pt[0] + ((corners[j + 1][0] - pt[0]) * q) / per + Math.sin(q) * wobble,
					pt[1] + ((corners[j + 1][1] - pt[1]) * q) / per + Math.cos(q) * wobble,
					0.5,
				]),
	);

try {
	await page.goto(url);
	await page.evaluate(() => localStorage.clear());
	await page.reload();
	await page.waitForSelector('body[data-ready="1"]');
	await page.waitForSelector('.pdf-ink-page canvas.pdf-ink-pdf', { timeout: 10000 });
	check((await page.locator('.pdf-ink-page').count()) === 4, 'PDF opened: 4 pages');
	check((await ink()) === null, 'opening a PDF does not create an ink file');

	// --- v0.1 basics -------------------------------------------------------
	await mouse(0, [[80, 200], [200, 215], [320, 195]]);
	await settle();
	check((await count()) === 1, 'mouse stroke auto-saved');
	await pencil(0, line(100, 260, 300, 280));
	await settle();
	const pressures = (await allStrokes())[1].pts.filter((_, j) => j % 3 === 2);
	check(Math.max(...pressures) - Math.min(...pressures) > 0.2, 'Pencil stroke saved with pressure');
	await tool('Highlighter');
	await mouse(0, [[60, 160], [330, 160]]);
	await settle();
	check((await allStrokes()).some((s) => s.tool === 'highlighter'), 'highlighter stroke saved');
	await tool('Eraser');
	await mouse(0, [[200, 185], [200, 230]]);
	await settle();
	check((await count()) === 2, 'eraser removed the stroke it touched');
	await page.locator('.pdf-ink-toolbar button[aria-label="Undo"]').click();
	await settle();
	check((await count()) === 3, 'undo restores it');
	await page.locator('.pdf-ink-toolbar button[aria-label="Redo"]').click();
	await settle();
	await fingerTap(0, 300, 600, 2);
	await settle();
	check((await count()) === 3, 'two-finger tap undoes');

	// --- gestures can be switched off right from the toolbar --------------
	await tb('button[aria-label^="Gestures"]');
	const undoSwitch = page.locator('.pdf-ink-gesture-menu input[aria-label^="Two-finger"]');
	check(await undoSwitch.isChecked(), 'Gestures menu opens from the toolbar');
	check(!(await page.locator('.pdf-ink-gesture-menu input[aria-label^="One-finger"]').isChecked()), 'one-finger tap → eraser is off by default');
	await undoSwitch.click();
	await page.keyboard.press('Escape');
	await page.locator('.pdf-ink-toolbar button[aria-label="Redo"]').click();
	await settle();
	await fingerTap(0, 300, 600, 2);
	await page.waitForTimeout(300);
	check((await count()) === 2 && (await page.evaluate(() => window.__ink.settings.twoFingerUndo)) === false, 'with the switch off, two-finger tap does nothing');
	await page.evaluate(() => (window.__ink.settings.twoFingerUndo = true));
	await fingerTap(0, 300, 600, 1);
	await page.waitForTimeout(200);
	check((await currentTool()) === 'eraser', 'a one-finger tap does not change the tool');

	// --- tap the active eraser again → back to the pen you were using -------
	await tool('Eraser');
	check((await currentTool()) === 'highlighter', 'tapping the eraser again returns to the previous pen');
	await page.evaluate(() => window.__ink.editor.handleKey('e'));
	check((await currentTool()) === 'eraser', 'keyboard shortcut E picks the eraser');
	await tool('Pen');

	// --- hold the Pencil still → tool palette ------------------------------
	const before = await count();
	await pencil(0, [[300, 420, 0.4], [300.5, 420.3, 0.4]], { holdEnd: 700 });
	await page.waitForTimeout(150);
	check((await page.locator('.pdf-ink-palette').count()) === 1, 'holding the Pencil still opens the tool palette');
	check((await count()) === before, 'the hold does not leave a dot');
	await page.locator('.pdf-ink-palette button[aria-label="#d62f2f"]').click();
	const active = await page.evaluate(() => document.querySelector('.pdf-ink-toolbar .pdf-ink-swatch.is-active')?.style.getPropertyValue('--swatch'));
	check(active === '#d62f2f', 'picking red in the palette sets the pen colour');
	check((await page.locator('.pdf-ink-palette button[aria-label="Dashed line"]').count()) === 1, 'the palette also offers solid / dashed / dotted lines');
	await page.locator('.pdf-ink-palette').screenshot({ path: `${shots}/v9-hold-palette.png` });
	await page.keyboard.press('Escape');

	// --- draw a rough box and hold → it snaps to a rectangle ----------------
	await pencil(0, densify([[100, 470], [250, 474], [252, 560], [102, 556], [100, 472]], 12, 1.2), { holdEnd: 700 });
	await settle();
	const rect = (await allStrokes()).find((s) => s.shape === 'rect');
	check(!!rect && rect.color === '#d62f2f', 'hold at the end of a box snaps it to a rectangle');

	// --- scribble over a stroke → erases it ---------------------------------
	await pencil(0, line(120, 640, 280, 640));
	await settle();
	const withTarget = await count();
	const zig = Array.from({ length: 9 }, (_, j) => [j % 2 ? 300 : 110, 632 + j * 2]);
	await pencil(0, densify(zig, 15));
	await settle();
	check((await count()) === withTarget - 1, 'scribbling over a stroke erases it (the scribble itself is not kept)');
	check((await page.locator('.pdf-ink-toast.is-visible').count()) === 1, 'a message says what the scribble erased');

	// --- partial eraser cuts a line in two -----------------------------------
	await pencil(0, line(100, 700, 400, 700, 30));
	await settle();
	const beforeCut = await count();
	await tool('Eraser');
	await page.locator('.pdf-ink-toolbar button[aria-label="Erase only the part you touch"]').click();
	await mouse(0, [[250, 685], [250, 715]]);
	await settle();
	const pieces = (await allStrokes()).filter((s) => Math.abs(s.pts[1] - 700) < 2);
	check((await count()) === beforeCut + 1 && pieces.length === 2, 'partial eraser splits the line into two pieces');
	await page.locator('.pdf-ink-toolbar button[aria-label="Erase whole strokes"]').click();

	// --- lasso: select, move, delete, undo ------------------------------------
	await tool('Lasso');
	await mouse(0, [[85, 455], [270, 455], [270, 575], [85, 575], [86, 456]], 4);
	await page.waitForTimeout(100);
	check((await page.locator('.pdf-ink-selection-bar').count()) === 1, 'lasso selects the rectangle and shows the action bar');
	const rectBefore = (await allStrokes()).find((s) => s.shape === 'rect');
	await mouse(0, [[175, 515], [215, 535]], 8);
	await settle();
	const rectAfter = (await allStrokes()).find((s) => s.shape === 'rect');
	check(!!rectAfter && Math.abs(rectAfter.pts[0] - rectBefore.pts[0] - 40) < 1.5 && Math.abs(rectAfter.pts[1] - rectBefore.pts[1] - 20) < 1.5, 'dragging the selection moves the strokes');
	await page.locator('.pdf-ink-selection-bar button[aria-label="Delete"]').click();
	await settle();
	check(!(await allStrokes()).some((s) => s.shape === 'rect'), 'Delete in the action bar removes the selection');
	await page.locator('.pdf-ink-toolbar button[aria-label="Undo"]').click();
	await settle();
	check((await allStrokes()).some((s) => s.shape === 'rect'), 'undo brings it back');
	await page.screenshot({ path: `${shots}/v2-1-tools.png` });

	// --- laser never saves ----------------------------------------------------
	await tool('Laser');
	const beforeLaser = await count();
	await mouse(0, [[100, 760], [300, 770], [400, 750]]);
	await page.waitForTimeout(300);
	check((await count()) === beforeLaser, 'laser pointer leaves nothing behind');
	await tool('Pen');

	// --- add a page --------------------------------------------------------------
	await page.evaluate(() => (document.querySelector('.pdf-ink-scroller').scrollTop = 0));
	await page.waitForTimeout(200);
	await tb('button[aria-label="Add or delete pages"]');
	await page.locator('.pdf-ink-page-menu button[aria-label="Lined page after this one"]').click();
	await settle();
	check((await page.locator('.pdf-ink-page').count()) === 5, 'adding a page shows 5 pages');
	const data = await ink();
	check(data.inserted?.length === 1 && data.inserted[0].template === 'lined', 'the new page is stored in the ink file (the PDF is untouched)');
	const insertedAt = await page.evaluate(() => [...document.querySelectorAll('.pdf-ink-page')].findIndex((e) => e.classList.contains('is-inserted')));
	check(insertedAt === 1, 'the new page sits right after page 1');
	await pencil(1, line(80, 120, 400, 130));
	await settle();
	check((await allStrokes()).some((s) => s.page.startsWith('+')), 'writing on the new page saves under its own key');

	// --- sidebar: thumbnails + outline ---------------------------------------
	await tb('button[aria-label="Pages and outline"]');
	await page.waitForTimeout(500);
	check((await page.locator('.pdf-ink-thumb').count()) === 5, 'sidebar shows 5 thumbnails');
	await page.locator('.pdf-ink-sidebar button', { hasText: 'Outline' }).click();
	await page.waitForTimeout(300);
	check((await page.locator('.pdf-ink-outline-item').count()) === 3, "sidebar shows the PDF's outline");
	await page.locator('.pdf-ink-outline-item', { hasText: 'Slides' }).click();
	await page.waitForTimeout(300);
	check((await page.locator('.pdf-ink-indicator').textContent()).startsWith('4 /'), 'an outline entry jumps to its page');
	await page.locator('.pdf-ink-sidebar button', { hasText: 'Pages' }).click();
	await page.waitForTimeout(400);
	await page.screenshot({ path: `${shots}/v2-2-sidebar.png` });
	await tb('button[aria-label="Pages and outline"]');

	// --- links -------------------------------------------------------------------
	await page.evaluate(() => (document.querySelector('.pdf-ink-scroller').scrollTop = 0));
	await page.waitForTimeout(300);
	await fingerTap(0, 100, 114);
	await page.waitForTimeout(300);
	check((await page.evaluate(() => window.__openedUrls ?? [])).includes('https://example.com/'), 'tapping a web link in the PDF opens it');
	await fingerTap(0, 230, 114);
	await page.waitForTimeout(400);
	check((await page.locator('.pdf-ink-indicator').textContent()).startsWith('3 /'), 'tapping an internal link jumps to that page');

	// --- select text and highlight it ------------------------------------------
	await page.evaluate(() => (document.querySelector('.pdf-ink-scroller').scrollTop = 0));
	await tool('Select text');
	await page.waitForSelector('.pdf-ink-page .textLayer span', { timeout: 8000 });
	const highlightsBefore = (await allStrokes()).filter((s) => s.tool === 'highlighter').length;
	await page.evaluate(() => {
		const span = [...document.querySelectorAll('.pdf-ink-page .textLayer span')].find((s) => s.textContent.includes('quick brown'));
		const range = document.createRange();
		range.selectNodeContents(span);
		const sel = document.getSelection();
		sel.removeAllRanges();
		sel.addRange(range);
	});
	await page.waitForTimeout(100);
	await page.locator('.pdf-ink-toolbar button', { hasText: 'Highlight' }).click();
	await settle();
	const hl = (await allStrokes()).filter((s) => s.tool === 'highlighter');
	check(hl.length === highlightsBefore + 1 && hl[hl.length - 1].shape === 'line', 'selected PDF text becomes a highlight');
	await page.screenshot({ path: `${shots}/v2-3-text.png` });
	await tool('Pen');

	// --- export ----------------------------------------------------------------
	const exported = await page.evaluate(async () => Array.from(await window.__ink.editor.exportAnnotated(window.__ink.data.slice(0))));
	writeFileSync(`${shots}/exported.pdf`, Buffer.from(exported));
	check(exported.length > 1000, `export produced a PDF (${exported.length} bytes; checked separately)`);

	// --- reopen ----------------------------------------------------------------
	const total = await count();
	await page.reload();
	await page.waitForSelector('body[data-ready="1"]');
	await page.waitForSelector('.pdf-ink-page canvas.pdf-ink-ink', { timeout: 10000 });
	check((await page.locator('.pdf-ink-page').count()) === 5 && (await count()) === total, 'after reopening: the added page and all ink are back');
	await page.waitForTimeout(400);
	await page.screenshot({ path: `${shots}/v2-4-reopened.png` });

	// --- v0.3: width slider, easier scribble, follow palette, add-page tile, ⋯ menu, practice pad
	await page.evaluate(() => (document.querySelector('.pdf-ink-scroller').scrollTop = 0));
	await page.waitForTimeout(200);
	await tool('Pen');
	await openStyleMenu();
	await setSlider('Width', 0);
	await closeMenu();
	check((await chipText()).includes('0.1 pt'), 'width slider (in the pen panel) goes down to 0.1 pt');
	await pencil(0, line(100, 790, 300, 795));
	await settle();
	check((await allStrokes()).some((s) => s.width === 0.1), 'a hair-thin stroke is saved at 0.1 pt');
	await page.locator('.pdf-ink-toolbar button[aria-label="Medium"]').click();
	check((await chipText()).includes('1.2 pt'), 'presets still work');

	await pencil(0, line(140, 745, 220, 745));
	await settle();
	const beforeVertical = await count();
	// a real-sized up-and-down scribble (~100 px tall on screen, like the ones drawn on the iPad)
	await pencil(0, densify(Array.from({ length: 9 }, (_, j) => [130 + j * 12, j % 2 ? 785 : 705]), 10));
	await settle();
	check((await count()) === beforeVertical - 1, 'an up-and-down scribble erases too');

	// Pen palette (replaced the edge strip in v0.8): floats at 2 o'clock from the pen tip.
	await tb('button[aria-label^="Pen palette"]');
	check((await page.evaluate(() => window.__ink.settings.followPalette)) === true, 'the pen palette is switched on from the toolbar');
	const palette = () =>
		page.evaluate(() => {
			const e = document.querySelector('.pdf-ink-pen-palette');
			const b = e.getBoundingClientRect();
			return { shown: e.classList.contains('is-shown'), left: b.left, top: b.top, bottom: b.bottom, east: e.classList.contains('is-east') };
		});
	const penAt = (x, y) => page.evaluate(([x, y]) => { const r = document.querySelector('.pdf-ink-page').getBoundingClientRect(); const k = r.width / 595; return { x: r.left + x * k, y: r.top + y * k }; }, [x, y]);
	await pencil(0, line(200, 600, 260, 602));
	await settle();
	await page.waitForTimeout(400);
	const p1 = await palette();
	const tip1 = await penAt(260, 602);
	check(p1.shown && p1.east && p1.left > tip1.x && p1.bottom < tip1.y, `it appears at 2 o'clock from the pen (pen ${Math.round(tip1.x)},${Math.round(tip1.y)} → palette ${Math.round(p1.left)},${Math.round(p1.bottom)})`);
	await pencil(0, line(120, 700, 180, 702));
	await settle();
	await page.waitForTimeout(500);
	const p2 = await palette();
	const tip2 = await penAt(180, 702);
	check(p2.top > p1.top + 80 && p2.left > tip2.x && p2.bottom < tip2.y, 'it follows the pen to the next line');
	// Pencil hover: still while hovering idly, gone when the Pencil leaves hover range, back by the pen
	const hover = (x, y) => page.evaluate(([x, y]) => { const r = document.querySelector('.pdf-ink-page').getBoundingClientRect(); const k = r.width / 595; document.querySelector('.pdf-ink-page canvas').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'pen', buttons: 0, clientX: r.left + x * k, clientY: r.top + y * k })); }, [x, y]);
	await page.waitForTimeout(800);
	for (let j = 0; j < 8; j++) await hover(200 + j * 10, 660 - j * 8);
	await page.waitForTimeout(300);
	const p3 = await palette();
	check(Math.abs(p3.left - p2.left) < 1 && Math.abs(p3.top - p2.top) < 1, 'hovering without writing, it stands still (so it can be tapped)');
	await page.evaluate(() => document.querySelector('.pdf-ink-stage').dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'pen' })));
	await page.waitForTimeout(700);
	check(!(await palette()).shown, 'lifting the Pencil out of hover range hides it');
	await hover(150, 400);
	await page.waitForTimeout(300);
	const p4 = await palette();
	const tip4 = await penAt(150, 400);
	check(p4.shown && p4.left > tip4.x && p4.bottom < tip4.y, 'it comes back next to the pen');
	await page.locator('.pdf-ink-pen-palette button[aria-label="Highlighter"]').click();
	check((await currentTool()) === 'highlighter', 'tools can be picked from the pen palette');
	await page.screenshot({ path: `${shots}/v8-pen-palette.png` });
	await tool('Pen');
	await tb('button[aria-label^="Pen palette"]');
	check(!(await palette()).shown, 'and switched off again');

	const pagesBefore = await page.locator('.pdf-ink-page').count();
	await page.locator('.pdf-ink-add-page').scrollIntoViewIfNeeded();
	await page.locator('.pdf-ink-add-page').click();
	await settle();
	const lastInserted = await page.evaluate(() => [...document.querySelectorAll('.pdf-ink-page')].pop().classList.contains('is-inserted'));
	check((await page.locator('.pdf-ink-page').count()) === pagesBefore + 1 && lastInserted, '"＋ Add page" adds a page at the end');

	await page.locator('.pdf-ink-toolbar button[aria-label="More"]').click();
	const items = await page.locator('.pdf-ink-more-menu .pdf-ink-menu-item').allTextContents();
	check(items.some((t) => t.includes('Practise scribble to erase')) && items.some((t) => t.includes('pen palette')), '⋯ menu lists the practice pad and pen palette');
	await page.locator('.pdf-ink-more-menu .pdf-ink-menu-item', { hasText: 'Practise' }).click();
	const pad = await page.locator('.pdf-ink-pad-canvas').boundingBox();
	await page.mouse.move(pad.x + 40, pad.y + 60);
	await page.mouse.down();
	for (let j = 1; j <= 8; j++) await page.mouse.move(pad.x + (j % 2 ? 200 : 40), pad.y + 60 + j * 3, { steps: 6 });
	await page.mouse.up();
	await page.waitForTimeout(200);
	check((await page.locator('.pdf-ink-pad-result.is-good').count()) === 1 && (await page.locator('.pdf-ink-pad-result').first().textContent()).startsWith('✓ Would erase'), 'practice pad says the scribble would erase');
	check((await page.evaluate(() => window.__ink.samples.length)) === 1, 'practice strokes are kept for tuning');
	await page.screenshot({ path: `${shots}/v3-2-pad.png` });
	await page.locator('.pdf-ink-harness-overlay button', { hasText: 'Close' }).click();

	// --- v0.4: triple-tap one-shot eraser, dots still work, fountain pen
	await page.evaluate(() => (document.querySelector('.pdf-ink-scroller').scrollTop = 0));
	await page.waitForTimeout(200);
	await tool('Pen');
	const tapCount = await count();
	await pencil(0, [[480, 300, 0.5]]);
	await page.waitForTimeout(600); // a tap waits briefly in case it's a triple-tap
	await settle();
	check((await count()) === tapCount + 1, 'a single Pencil tap still leaves a dot');
	await pencil(0, [[500, 300, 0.5]]);
	await pencil(0, [[501, 300, 0.5]]);
	await page.waitForTimeout(600);
	await settle();
	check((await count()) === tapCount + 3, 'a double tap leaves two dots');
	await pencil(0, line(380, 330, 460, 330));
	await settle();
	const beforeTriple = await count();
	for (let k = 0; k < 3; k++) await pencil(0, [[420 + k * 0.6, 360, 0.5]]);
	await page.waitForTimeout(100);
	check((await currentTool()) === 'eraser', 'three quick taps on one spot switch to the eraser');
	await page.waitForTimeout(600);
	check((await count()) === beforeTriple, 'the three taps leave no dots');
	await pencil(0, line(420, 318, 420, 342, 6));
	await settle();
	check((await count()) === beforeTriple - 1, 'the next stroke erases');
	check((await currentTool()) === 'pen', 'lifting the Pencil goes back to the pen');
	// switch to double-tap in the ✋ menu
	await tb('button[aria-label^="Gestures"]');
	await page.locator('.pdf-ink-gesture-menu button[aria-label="2 taps for the eraser"]').click();
	await page.keyboard.press('Escape');
	check((await page.evaluate(() => window.__ink.settings.eraserTapCount)) === 2, 'the ✋ menu switches the eraser to double-tap');
	await pencil(0, line(380, 380, 460, 380));
	await settle();
	const beforeDouble = await count();
	for (let k = 0; k < 2; k++) await pencil(0, [[420 + k * 0.6, 410, 0.5]]);
	await page.waitForTimeout(100);
	check((await currentTool()) === 'eraser', 'with double-tap set, two taps switch to the eraser');
	await pencil(0, line(420, 368, 420, 392, 6));
	await settle();
	check((await count()) === beforeDouble - 1 && (await currentTool()) === 'pen', 'erase one stroke, lift, back to the pen');
	await page.evaluate(() => (window.__ink.settings.eraserTapCount = 3));

	await nib('Fountain pen');
	const cursive = Array.from({ length: 120 }, (_, j) => {
		const t = (j / 120) * Math.PI * 2 * 6;
		return [90 + 2.4 * t + 4 * Math.sin(t), 600 - 9 * (1 - Math.cos(t)), 0.35 + 0.3 * Math.sin(t / 2) ** 2];
	});
	await pencil(0, cursive);
	await settle();
	check((await allStrokes()).some((s) => s.nib === 'fountain'), 'fountain pen strokes are saved with their nib');
	await nib('Ballpoint pen');
	await pencil(0, cursive.map(([x, y, q]) => [x, y + 40, q]));
	await settle();
	await page.locator('.pdf-ink-page').first().screenshot({ path: `${shots}/v4-fountain-vs-ball.png` });

	// --- v0.5: Pencil tool shades with tilt; fountain nib follows the Pencil's angle
	await page.evaluate(() => (document.querySelector('.pdf-ink-scroller').scrollTop = 0));
	await page.waitForTimeout(200);
	await tool('Pencil');
	check((await currentTool()) === 'pencil', 'Pencil tool is on the toolbar');
	// start upright, lean over towards the end (shading)
	const shade = Array.from({ length: 40 }, (_, j) => [90 + j * 6, 140 + Math.sin(j / 3) * 4, 0.5, Math.PI / 2 - (j / 39) * (Math.PI / 2 - 0.35), 0.8]);
	await pencil(0, shade);
	await settle();
	const pencilStroke = (await allStrokes()).find((x) => x.tool === 'pencil');
	check(!!pencilStroke && pencilStroke.tilt?.length === pencilStroke.pts.length / 3, 'pencil strokes keep how upright the Pencil was at every point');
	check(!!pencilStroke && Math.max(...pencilStroke.tilt) >= 0.95 && Math.min(...pencilStroke.tilt) <= 0.3, 'from upright (1.0) to tilted (~0.2)');
	await tool('Pen');
	await nib('Fountain pen');
	await pencil(0, Array.from({ length: 30 }, (_, j) => [100 + j * 5, 120 + Math.sin(j / 2) * 6, 0.5, 0.6, 0.3]));
	await settle();
	const nibbed = (await allStrokes()).filter((x) => x.nib === 'fountain').pop();
	const expected = 0.3 + Math.PI / 2 - Math.PI; // nib edge across the barrel, folded into (-90°, 90°]
	check(!!nibbed && Math.abs(nibbed.nibAngle - expected) < 0.05, `fountain nib follows the Pencil's direction (nib ${nibbed?.nibAngle} ≈ ${expected.toFixed(2)})`);
	await nib('Ballpoint pen');
	for (let z = 0; z < 2; z++) await tb('button[aria-label="Zoom in"]');
	await page.waitForTimeout(500);
	await page.evaluate(() => { const sc = document.querySelector('.pdf-ink-scroller'); const k = document.querySelector('.pdf-ink-page').getBoundingClientRect().width / 595; sc.scrollTop = 80 * k; sc.scrollLeft = 60 * k; });
	await page.waitForTimeout(600);
	await page.screenshot({ path: `${shots}/v5-pencil.png` });
	await tb('button[aria-label="Fit width"]');

	// --- v0.6: ink prediction draws ahead of the Pencil (but is never saved)
	await page.evaluate(() => (document.querySelector('.pdf-ink-scroller').scrollTop = 0));
	await page.waitForTimeout(200);
	await tool('Pen');
	const probe = (predict) => page.evaluate(async (predict) => {
		window.__ink.settings.inkPrediction = predict;
		const pageEl = document.querySelector('.pdf-ink-page');
		const r = pageEl.getBoundingClientRect();
		const k = r.width / 595;
		const target = pageEl.querySelector('canvas') ?? pageEl;
		const y = predict ? 560 : 600;
		const t = (x) => ({ identifier: 4, clientX: r.left + x * k, clientY: r.top + y * k, force: 0.5, touchType: 'stylus', target });
		const fire = (type, x) => {
			const ev = new Event(type, { bubbles: true, cancelable: true });
			Object.defineProperty(ev, 'changedTouches', { value: [t(x)] });
			Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [t(x)] });
			target.dispatchEvent(ev);
		};
		const wait = (ms) => new Promise((res) => setTimeout(res, ms));
		let x = 100;
		fire('touchstart', x);
		for (let i = 0; i < 12; i++) {
			await wait(8);
			x += 8; // fast stroke to the right
			fire('touchmove', x);
		}
		await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
		// Is there wet ink ~4 px past the last real point?
		const wet = pageEl.querySelector('canvas.pdf-ink-wet');
		const d = wet.width / r.width;
		const px = Math.round((x * k + 4) * d);
		const py = Math.round(y * k * d);
		const alpha = wet.getContext('2d').getImageData(px, py, 1, 1).data[3];
		fire('touchend', x);
		return { alpha, lastX: x };
	}, predict);
	const ahead = await probe(true);
	await settle();
	const savedEnd = (await allStrokes()).filter((st) => Math.abs(st.pts[1] - 560) < 1).pop();
	check(ahead.alpha > 0, 'with prediction, ink is drawn just ahead of the Pencil while writing');
	check(!!savedEnd && Math.abs(savedEnd.pts[savedEnd.pts.length - 3] - ahead.lastX) < 0.01, 'the saved stroke ends at the real last point (prediction is never saved)');
	const noPredict = await probe(false);
	await settle();
	check(noPredict.alpha === 0, 'with prediction off, nothing is drawn ahead');
	await page.evaluate(() => (window.__ink.settings.inkPrediction = true));

	// --- v0.6.1: dots and tiny dashes stay (they vanished with the fountain pen and pencil)
	await page.evaluate(() => (document.querySelector('.pdf-ink-scroller').scrollTop = 0));
	await page.waitForTimeout(200);
	/** Inked pixels on page i's ink layer within r pt of (x, y). */
	const inkNear = (i, x, y, r = 3) =>
		page.evaluate(({ i, x, y, r }) => {
			const c = document.querySelectorAll('.pdf-ink-page')[i].querySelector('canvas.pdf-ink-ink');
			if (!c) return 0;
			const k = c.width / 595;
			const data = c.getContext('2d').getImageData(Math.round((x - r) * k), Math.round((y - r) * k), Math.round(2 * r * k), Math.round(2 * r * k)).data;
			let n = 0;
			for (let j = 3; j < data.length; j += 4) if (data[j] > 40) n++;
			return n;
		}, { i, x, y, r });
	await tool('Pen');
	await nib('Fountain pen');
	const marks = [
		['tap', [[540, 740, 0.3]]],
		['tiny dash', [[540, 770, 0.4], [541, 770.4, 0.45], [542, 770.8, 0.45], [543, 771, 0.4]]],
	];
	for (const [what, pts] of marks) {
		const [x, y] = pts[0];
		check((await inkNear(0, x, y)) === 0, `the spot for the ${what} starts empty`);
		const before = await count();
		await pencil(0, pts);
		await page.waitForTimeout(600); // a tap waits briefly in case more follow
		await settle();
		await page.waitForTimeout(100);
		const st = (await allStrokes()).find((s) => Math.abs(s.pts[0] - x) < 0.01 && Math.abs(s.pts[1] - y) < 0.01);
		check((await count()) === before + 1 && !!st && st.pts.length === pts.length * 3, `a fountain-pen ${what} is saved as drawn (${st?.pts.length / 3} of ${pts.length} points)`);
		const inked = await inkNear(0, x, y);
		check(inked > 4, `a fountain-pen ${what} shows on the page (${inked} px)`);
	}
	await page.locator('.pdf-ink-page').first().screenshot({ path: `${shots}/v6-1-dots.png` });

	// Wet ink dries in place: the stroke just before lifting is, pixel for pixel, the saved one.
	const wetVsDry = await page.evaluate(async () => {
		window.__ink.settings.inkPrediction = false;
		const pageEl = document.querySelector('.pdf-ink-page');
		const r = pageEl.getBoundingClientRect();
		const k = r.width / 595;
		const target = pageEl.querySelector('canvas');
		const t = ([x, y, f]) => ({ identifier: 5, clientX: r.left + x * k, clientY: r.top + y * k, force: f, touchType: 'stylus', target });
		const fire = (type, p) => {
			const ev = new Event(type, { bubbles: true, cancelable: true });
			Object.defineProperty(ev, 'changedTouches', { value: [t(p)] });
			Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [t(p)] });
			target.dispatchEvent(ev);
		};
		const frame = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
		const ink = () => pageEl.querySelector('canvas.pdf-ink-ink');
		let top = 0;
		const box = (c) => {
			const s = c.width / 595;
			return [Math.floor(100 * s), Math.floor(top * s), Math.ceil(170 * s), Math.ceil(30 * s)];
		};
		const empty = () => !ink() || ink().getContext('2d').getImageData(...box(ink())).data.every((v, i) => i % 4 !== 3 || v === 0);
		// an empty strip of paper to write on
		for (top = 120; top < 800 && !empty(); top += 10);
		const emptyBefore = empty();
		const pts = Array.from({ length: 50 }, (_, j) => [110 + j * 3, top + 15 + 7 * Math.sin(j / 3), 0.35 + 0.3 * Math.sin(j / 8) ** 2]);
		fire('touchstart', pts[0]);
		for (const p of pts.slice(1)) {
			await new Promise((res) => setTimeout(res, 6));
			fire('touchmove', p);
		}
		await frame();
		const w = pageEl.querySelector('canvas.pdf-ink-wet');
		const wetPx = w.getContext('2d').getImageData(...box(w)).data;
		fire('touchend', pts[pts.length - 1]);
		const dryPx = ink().getContext('2d').getImageData(...box(ink())).data;
		const wetAfter = w.getContext('2d').getImageData(...box(w)).data;
		let differ = 0;
		let inked = 0;
		for (let i = 3; i < wetPx.length; i += 4) {
			if (wetPx[i]) inked++;
			if (wetPx[i] !== dryPx[i] || wetPx[i - 1] !== dryPx[i - 1]) differ++;
		}
		window.__ink.settings.inkPrediction = true;
		return { emptyBefore, sameSize: w.width === ink().width && w.height === ink().height, inked, differ, wetLeft: wetAfter.some((v, i) => i % 4 === 3 && v > 0) };
	});
	await settle();
	check(wetVsDry.emptyBefore && wetVsDry.sameSize && wetVsDry.inked > 100, `wet ink is drawn on a layer matching the page's ink (${wetVsDry.inked} px, area empty: ${wetVsDry.emptyBefore}, same size: ${wetVsDry.sameSize})`);
	check(wetVsDry.differ === 0, `lifting the Pencil changes no pixels (${wetVsDry.differ} differ)`);
	check(!wetVsDry.wetLeft, 'nothing is left on the wet layer after lifting');
	await nib('Ballpoint pen');

	// --- v0.7: brush pen, opacity, fountain thick–thin
	await page.evaluate(() => (document.querySelector('.pdf-ink-scroller').scrollTop = 0));
	await page.waitForTimeout(200);
	/** Top of an empty 170×30 pt strip of page 0 (x 100–270), searching down from `from`. */
	const freeStrip = (from = 120) =>
		page.evaluate((from) => {
			const c = document.querySelector('.pdf-ink-page canvas.pdf-ink-ink');
			const s = c.width / 595;
			for (let top = from; top < 800; top += 10) {
				const d = c.getContext('2d').getImageData(Math.floor(100 * s), Math.floor(top * s), Math.ceil(170 * s), Math.ceil(30 * s)).data;
				if (d.every((v, i) => i % 4 !== 3 || v === 0)) return top;
			}
			return -1;
		}, from);
	/** Inked pixels and the darkest alpha in a strip. */
	const stripInk = (top) =>
		page.evaluate((top) => {
			const c = document.querySelector('.pdf-ink-page canvas.pdf-ink-ink');
			const s = c.width / 595;
			const d = c.getContext('2d').getImageData(Math.floor(100 * s), Math.floor(top * s), Math.ceil(170 * s), Math.ceil(30 * s)).data;
			let n = 0;
			let max = 0;
			for (let i = 3; i < d.length; i += 4) {
				if (d[i] > 20) n++;
				max = Math.max(max, d[i]);
			}
			return { n, max };
		}, top);
	const wave = (top, f) => Array.from({ length: 40 }, (_, j) => [110 + j * 3.5, top + 15 + 5 * Math.sin(j / 4), f]);
	const strokeAt = async (top) => (await allStrokes()).find((st) => st.page === '1' && Math.abs(st.pts[0] - 110) < 0.01 && Math.abs(st.pts[1] - (top + 15)) < 0.01);

	await tool('Pen');
	await nib('Brush pen');
	check((await page.evaluate(() => window.__ink.editor.prefs.pen.nib)) === 'brush' && (await chipText()).startsWith('Brush'), 'the pen has a Brush type next to Ball and Fountain');
	const lightTop = await freeStrip();
	await pencil(0, wave(lightTop, 0.1));
	await settle();
	const heavyTop = await freeStrip(lightTop + 30);
	await pencil(0, wave(heavyTop, 0.9));
	await settle();
	const brushes = (await allStrokes()).filter((st) => st.nib === 'brush');
	const light = await stripInk(lightTop);
	const heavy = await stripInk(heavyTop);
	check(brushes.length === 2, 'brush strokes are saved as brush');
	check(heavy.n > light.n * 2, `pressing harder makes the brush broader (${light.n} → ${heavy.n} px)`);
	check(JSON.parse(await page.evaluate(() => localStorage.getItem(`ink:${window.__ink.pdfName}.ink.json`))).version >= 3, 'a file with brush strokes is saved as format v3 or newer');

	await openStyleMenu();
	check((await page.locator('.pdf-ink-style-menu canvas.pdf-ink-style-preview').count()) === 1, 'the style panel shows a preview stroke');
	check(await page.locator('.pdf-ink-style-menu input[aria-label="Thick–thin"]').evaluate((i) => i.closest('.pdf-ink-style-row').classList.contains('is-hidden')), 'thick–thin is only offered for the fountain pen');
	await setSlider('Opacity', 50);
	check((await page.evaluate(() => window.__ink.editor.prefs.pen.opacity)) === 0.5, 'the opacity slider sets the pen to 50%');
	check((await chipText()).includes('50%'), 'the toolbar shows the opacity next to the width');
	await closeMenu();
	const halfTop = await freeStrip(heavyTop + 30);
	await pencil(0, wave(halfTop, 0.9));
	await settle();
	const half = await stripInk(halfTop);
	const halfStroke = await strokeAt(halfTop);
	check(halfStroke?.opacity === 0.5 && half.n > 50 && half.max < 160, `a 50% stroke is saved with its opacity and drawn see-through (darkest ${half.max}/255)`);

	await nib('Fountain pen');
	await openStyleMenu();
	check(!(await page.locator('.pdf-ink-style-menu input[aria-label="Thick–thin"]').evaluate((i) => i.closest('.pdf-ink-style-row').classList.contains('is-hidden'))), 'the fountain pen offers thick–thin');
	await setSlider('Thick–thin', 20);
	await setSlider('Opacity', 100);
	await page.locator('.pdf-ink-style-menu').screenshot({ path: `${shots}/v7-style-menu.png` });
	await closeMenu();
	const evenTop = await freeStrip(halfTop + 30);
	await pencil(0, wave(evenTop, 0.5));
	await settle();
	const even = await strokeAt(evenTop);
	check(even?.nib === 'fountain' && even.contrast === 0.2 && even.opacity === undefined, 'a fountain stroke keeps its thick–thin; opacity back to solid');
	await page.locator('.pdf-ink-page').first().screenshot({ path: `${shots}/v7-brush-opacity.png` });
	// put things back for anything that runs after
	await openStyleMenu();
	await setSlider('Thick–thin', 80);
	await closeMenu();
	await nib('Ballpoint pen');
	check((await page.evaluate(() => window.__ink.editor.prefs.pen.contrast)) === undefined, 'thick–thin back at the default is not stored');

	// --- v0.9: dashed and dotted lines, for strokes and snapped shapes
	await page.evaluate(() => (document.querySelector('.pdf-ink-scroller').scrollTop = 0));
	await page.waitForTimeout(200);
	await tool('Pen');
	await nib('Ballpoint pen');
	await openStyleMenu();
	check((await page.locator('.pdf-ink-style-menu .pdf-ink-line-chip').count()) === 3, 'the pen panel offers solid, dashed and dotted lines');
	await page.locator('.pdf-ink-style-menu button[aria-label="Dashed line"]').click();
	await closeMenu();
	check((await chipText()).includes('– –'), 'the toolbar chip shows a dashed line is on');
	const dashTop = await freeStrip(120);
	const dashLine = Array.from({ length: 50 }, (_, j) => [110 + j * 3.2, dashTop + 15, 0.4]);
	await pencil(0, dashLine);
	await settle();
	const dashed = await strokeAt(dashTop);
	check(dashed?.dash === 'dash', 'a dashed stroke is saved as dashed');
	// along the line: inked, then a gap, then inked again
	const runs = await page.evaluate((top) => {
		const c = document.querySelector('.pdf-ink-page canvas.pdf-ink-ink');
		const s = c.width / 595;
		const row = c.getContext('2d').getImageData(Math.floor(110 * s), Math.round((top + 15) * s), Math.ceil(150 * s), 1).data;
		let changes = 0;
		let prev = row[3] > 60;
		for (let i = 7; i < row.length; i += 4) {
			const on = row[i] > 60;
			if (on !== prev) changes++;
			prev = on;
		}
		return changes;
	}, dashTop);
	check(runs >= 20, `and is drawn with gaps (${runs / 2} dashes along 150 pt)`);
	check(JSON.parse(await page.evaluate(() => localStorage.getItem(`ink:${window.__ink.pdfName}.ink.json`))).version >= 4, 'a file with dashed lines is saved as format v4 or newer');
	// hold still at the end of a box: it snaps to a dashed rectangle
	await openStyleMenu();
	await page.locator('.pdf-ink-style-menu button[aria-label="Dotted line"]').click();
	await closeMenu();
	const boxTop = await freeStrip(dashTop + 30);
	const box = [];
	for (const [a, b] of [[110, boxTop + 2], [200, boxTop + 3], [199, boxTop + 28], [111, boxTop + 27], [110, boxTop + 2]]) {
		const last = box[box.length - 1] ?? [a, b, 0.4];
		for (let j = 1; j <= 12; j++) box.push([last[0] + ((a - last[0]) * j) / 12, last[1] + ((b - last[1]) * j) / 12, 0.4]);
	}
	await pencil(0, box.slice(1), { holdEnd: 700 });
	await settle();
	const snapped = (await allStrokes()).find((st) => st.shape && Math.abs(st.pts[1] - (boxTop + 2)) < 6);
	check(snapped?.dash === 'dot' && snapped.shape === 'rect', `a shape snapped while dotted stays dotted (${snapped?.shape}, ${snapped?.dash})`);
	const pdfBytes = Buffer.from(await page.evaluate(async () => Array.from(await window.__ink.editor.exportAnnotated(window.__ink.data.slice(0)))));
	writeFileSync(`${shots}/exported-dashes.pdf`, pdfBytes);
	// Page content is compressed: inflate every stream and look for a dash pattern operator.
	const raw = pdfBytes.toString('latin1');
	let contents = '';
	for (const m of raw.matchAll(/stream\r?\n/g)) {
		const start = m.index + m[0].length;
		const end = raw.indexOf('endstream', start);
		try {
			contents += inflateSync(pdfBytes.subarray(start, end)).toString('latin1');
		} catch {
			/* not a flate stream */
		}
	}
	check(/\[[\d. ]+\] 0 d/.test(contents), 'the exported PDF keeps dashes (dash pattern in the page)');
	await page.locator('.pdf-ink-page').first().screenshot({ path: `${shots}/v9-dashes.png` });
	await openStyleMenu();
	await page.locator('.pdf-ink-style-menu button[aria-label="Solid line"]').click();
	await closeMenu();
	check((await page.evaluate(() => window.__ink.editor.prefs.pen.dash)) === undefined, 'back to solid');

	// --- v0.9.3: the fountain pen's hover tip is a short line along the nib's edge
	await nib('Fountain pen');
	/** Hover the Pencil (no touch) at a page point, tilted by tiltX/tiltY degrees; returns the drawn tip's direction. */
	const hoverTip = (x, y, tiltX, tiltY) =>
		page.evaluate(
			async ({ x, y, tiltX, tiltY }) => {
				const pageEl = document.querySelector('.pdf-ink-page');
				const r = pageEl.getBoundingClientRect();
				const k = r.width / 595;
				const target = pageEl.querySelector('canvas');
				for (let i = 0; i < 4; i++) {
					target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'pen', buttons: 0, clientX: r.left + x * k + i * 0.2, clientY: r.top + y * k, tiltX, tiltY }));
				}
				await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
				const live = document.querySelector('.pdf-ink-live');
				const stage = live.getBoundingClientRect();
				const d = live.width / stage.width;
				const cx = (r.left + x * k - stage.left) * d;
				const cy = (r.top + y * k - stage.top) * d;
				const R = Math.round(30 * d);
				const img = live.getContext('2d').getImageData(Math.round(cx - R), Math.round(cy - R), 2 * R, 2 * R).data;
				let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
				for (let j = 0; j < 2 * R; j++)
					for (let i = 0; i < 2 * R; i++)
						if (img[(j * 2 * R + i) * 4 + 3] > 60) {
							n++; sx += i; sy += j; sxx += i * i; syy += j * j; sxy += i * j;
						}
				if (n < 5) return { n, angle: NaN };
				const mx = sx / n, my = sy / n;
				const vxx = sxx / n - mx * mx, vyy = syy / n - my * my, vxy = sxy / n - mx * my;
				return { n, angle: 0.5 * Math.atan2(2 * vxy, vxx - vyy), long: Math.sqrt(Math.max(vxx, vyy) / Math.max(1e-6, Math.min(vxx, vyy))) };
			},
			{ x, y, tiltX, tiltY },
		);
	const sameAxis = (a, b) => Math.abs(Math.sin(a - b)) < 0.2;
	const leanRight = await hoverTip(300, 500, 40, 0); // Pencil pointing right → nib edge vertical
	check(leanRight.n > 5 && leanRight.long > 2.5 && sameAxis(leanRight.angle, Math.PI / 2), `hovering with the fountain pen shows a nib line, turned with the Pencil (${leanRight.angle.toFixed(2)} rad, vertical)`);
	const leanDown = await hoverTip(300, 500, 0, 40); // pointing down → edge horizontal
	check(sameAxis(leanDown.angle, 0), `turn the Pencil and the line turns (${leanDown.angle.toFixed(2)} rad, horizontal)`);
	// Upright Pencil (no usable direction): the line keeps the last fountain stroke's nib angle.
	await page.evaluate(() => document.querySelector('.pdf-ink-scroller').dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'pen' })));
	const lastNib = (await allStrokes()).filter((st) => st.nib === 'fountain' && st.nibAngle !== undefined).at(-1)?.nibAngle;
	const upright = await hoverTip(300, 500, 0, 0);
	check(lastNib !== undefined && sameAxis(upright.angle, lastNib), `held upright, it shows the last stroke's nib angle (${upright.angle.toFixed(2)} ≈ ${lastNib})`);
	await page.evaluate(() => document.querySelector('.pdf-ink-scroller').dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'pen' })));
	await nib('Ballpoint pen');
	const ball = await hoverTip(300, 500, 40, 0);
	check(ball.n > 0 && ball.long < 1.6, 'other pens keep a round tip');
	await page.evaluate(() => document.querySelector('.pdf-ink-scroller').dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'pen' })));

	// --- v0.10: a real nib: the stroke is what the nib sweeps, and it turns with the Pencil
	await nib('Fountain pen');
	const turnTop = await freeStrip(120);
	// Straight to the right, turning the Pencil a quarter turn: nib edge from upright (across
	// the motion: full width) to flat (along it: a hairline). The nib line shows at the tip.
	const turning = await page.evaluate(async (top) => {
		window.__ink.settings.inkPrediction = false;
		const pageEl = document.querySelector('.pdf-ink-page');
		const r = pageEl.getBoundingClientRect();
		const k = r.width / 595;
		const target = pageEl.querySelector('canvas');
		const n = 60;
		const at = (i) => ({ x: 110 + i * 2.5, y: top + 15, az: (Math.PI / 2) * (i / (n - 1)) });
		const t = (q) => ({ identifier: 8, clientX: r.left + q.x * k, clientY: r.top + q.y * k, force: 0.45, touchType: 'stylus', altitudeAngle: 0.8, azimuthAngle: q.az, target });
		const fire = (type, q) => {
			const ev = new Event(type, { bubbles: true, cancelable: true });
			Object.defineProperty(ev, 'changedTouches', { value: [t(q)] });
			Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [t(q)] });
			target.dispatchEvent(ev);
		};
		const frame = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
		fire('touchstart', at(0));
		for (let i = 1; i < n; i++) {
			await new Promise((res) => setTimeout(res, 4));
			fire('touchmove', at(i));
		}
		await frame();
		// the nib line at the tip, on the live layer: which way does it run?
		const live = document.querySelector('.pdf-ink-live');
		const stage = live.getBoundingClientRect();
		const d = live.width / stage.width;
		const tip = at(n - 1);
		const cx = (r.left + tip.x * k - stage.left) * d;
		const cy = (r.top + tip.y * k - stage.top) * d;
		const R = Math.round(24 * d);
		const img = live.getContext('2d').getImageData(Math.round(cx - R), Math.round(cy - R), 2 * R, 2 * R).data;
		let m = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
		for (let j = 0; j < 2 * R; j++)
			for (let i = 0; i < 2 * R; i++)
				if (img[(j * 2 * R + i) * 4 + 3] > 40) {
					m++; sx += i; sy += j; sxx += i * i; syy += j * j; sxy += i * j;
				}
		const mx = sx / m, my = sy / m;
		const tipAngle = m > 5 ? 0.5 * Math.atan2(2 * (sxy / m - mx * my), sxx / m - mx * mx - (syy / m - my * my)) : NaN;
		fire('touchend', at(n - 1));
		window.__ink.settings.inkPrediction = true;
		await frame();
		// thick at the start, a hairline at the end
		const c = pageEl.querySelector('canvas.pdf-ink-ink');
		const s = c.width / 595;
		const column = (x) => {
			const col = c.getContext('2d').getImageData(Math.round(x * s), Math.round((top + 5) * s), 1, Math.round(20 * s)).data;
			let h = 0;
			for (let j = 3; j < col.length; j += 4) if (col[j] > 40) h++;
			return h / s;
		};
		return { tipAngle, tipPixels: m, start: column(118), end: column(250) };
	}, turnTop);
	await settle();
	const turned = await strokeAt(turnTop);
	const nibsSaved = turned?.nibs ?? [];
	check(nibsSaved.length === turned?.pts.length / 3 && Math.abs(nibsSaved.at(-1)) < 0.2 && Math.abs(nibsSaved[8]) > 1.2, `the nib angle is saved at every point, turning with the Pencil (${nibsSaved[8]} → ${nibsSaved.at(-1)})`);
	check(turning.start > turning.end * 2.5, `the stroke is what the nib sweeps: full width across it, a hairline along it (${turning.start.toFixed(2)} → ${turning.end.toFixed(2)} pt)`);
	check(turning.tipPixels > 5 && Math.abs(Math.sin(turning.tipAngle)) < 0.35, `while writing, the nib line stays at the tip and turns with the Pencil (${turning.tipAngle.toFixed(2)} rad)`);
	// Partial eraser: the pieces keep the nib angle they had at each point.
	await tool('Eraser');
	await page.locator('.pdf-ink-toolbar button[aria-label="Erase only the part you touch"]').click();
	await pencil(0, [[185, turnTop + 5, 0.5], [185, turnTop + 25, 0.5]]);
	await settle();
	const nibPieces = (await allStrokes()).filter((st) => st.page === '1' && st.nib === 'fountain' && Math.abs(st.pts[1] - (turnTop + 15)) < 1);
	check(nibPieces.length === 2 && nibPieces.every((p) => p.nibs?.length === p.pts.length / 3) && nibPieces[0].nibs[0] === nibsSaved[0], `erasing the middle leaves two pieces that keep their nib angles (${nibPieces.length} pieces)`);
	await page.locator('.pdf-ink-toolbar button[aria-label="Erase whole strokes"]').click();
	await tool('Pen');
	await page.locator('.pdf-ink-page').first().screenshot({ path: `${shots}/v10-turning-nib.png` });
	await nib('Ballpoint pen');

	// --- v0.8: one-row toolbar (no jumping), » menu, tap the pen again for its settings
	await page.evaluate(() => (document.querySelector('.pdf-ink-scroller').scrollTop = 0));
	const bar = () =>
		page.evaluate(() => {
			const t = document.querySelector('.pdf-ink-toolbar').getBoundingClientRect();
			const m = document.querySelector('.pdf-ink-more').getBoundingClientRect();
			const u = document.querySelector('.pdf-ink-toolbar button[aria-label="Undo"]').getBoundingClientRect();
			return { h: Math.round(t.height), pinned: m.bottom <= t.bottom && m.width > 0 && u.width > 0 && u.bottom <= t.bottom, stageTop: Math.round(document.querySelector('.pdf-ink-stage').getBoundingClientRect().top) };
		});
	const bars = [];
	for (const t of ['pen', 'pencil', 'highlighter', 'eraser', 'lasso', 'laser', 'text', 'pen']) {
		await page.evaluate((t) => window.__ink.editor.setTool(t), t);
		await page.waitForTimeout(60);
		bars.push(await bar());
	}
	check(new Set(bars.map((b) => b.h)).size === 1 && new Set(bars.map((b) => b.stageTop)).size === 1, `the toolbar keeps one height for every tool, so the pages never jump (${bars.map((b) => b.h).join(', ')} px)`);
	check(bars.every((b) => b.pinned), 'undo, redo and ⋯ always stay on the bar');
	await page.locator('.pdf-ink-toolbar button[aria-label="More tools"]').click();
	const overflowed = await page.locator('.pdf-ink-overflow-menu button').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')));
	check(overflowed.includes('Zoom in'), `what doesn't fit is in the » menu (${overflowed.length} buttons)`);
	await page.locator('.pdf-ink-overflow-menu button[aria-label="Zoom in"]').click();
	await closeMenu();
	check((await page.locator('.pdf-ink-overflow-menu').count()) === 0 && (await page.locator('.pdf-ink-toolbar-row button[aria-label="Zoom in"]').count()) === 1, 'the buttons go back to the bar when the » menu closes');
	await tb('button[aria-label="Fit width"]');
	await page.locator('.pdf-ink-toolbar button[aria-label="Pen"]').click();
	check((await page.locator('.pdf-ink-style-menu').count()) === 1, 'tapping the pen you already hold opens its settings');
	await closeMenu();
	await page.locator('.pdf-ink-toolbar').screenshot({ path: `${shots}/v8-toolbar.png` });

	// --- v0.10.1: palm and hand rejection: a resting hand doesn't scroll or zoom ----
	// Touches carry a radius (fingertip ~21 px, palm ~52 px, as iPadOS reports them).
	// `touch` returns true when the editor blocked the browser's own scrolling.
	await page.evaluate(() => {
		const sc = document.querySelector('.pdf-ink-scroller');
		const at = (id, dx, dy, r, stylus) => {
			const b = sc.getBoundingClientRect();
			const x = b.left + b.width / 2 + dx;
			const y = b.top + b.height / 2 + dy;
			return { identifier: id, clientX: x, clientY: y, radiusX: r, radiusY: r, force: stylus ? 0.5 : 0, touchType: stylus ? 'stylus' : 'direct', target: document.elementFromPoint(x, y) };
		};
		const live = new Map();
		window.__touch = (type, id, dx, dy, r = 21, stylus = false) => {
			const t = at(id, dx, dy, r, stylus);
			if (type === 'touchend') live.delete(id);
			else live.set(id, t);
			const ev = new Event(type, { bubbles: true, cancelable: true });
			Object.defineProperty(ev, 'changedTouches', { value: [t] });
			Object.defineProperty(ev, 'touches', { value: [...live.values()] });
			return !t.target.dispatchEvent(ev);
		};
		window.__gesture = (type, scale) => {
			const ev = new Event(type, { bubbles: true, cancelable: true });
			Object.assign(ev, { scale });
			sc.dispatchEvent(ev);
			return document.querySelector('.pdf-ink-pages').style.transform;
		};
		window.__hover = () => sc.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'pen', buttons: 0, clientX: 300, clientY: 500 }));
	});
	const touch = (type, id, dx, dy, r, stylus) => page.evaluate((a) => window.__touch(...a), [type, id, dx, dy, r, stylus]);
	const gesture = (type, scale = 1) => page.evaluate((a) => window.__gesture(...a), [type, scale]);
	const scrollTop = (v) => page.evaluate((v) => { const sc = document.querySelector('.pdf-ink-scroller'); if (v !== undefined) sc.scrollTop = v; return Math.round(sc.scrollTop); }, v);
	const locked = () => page.evaluate(() => document.querySelector('.pdf-ink-scroller').classList.contains('is-touch-locked'));
	const zoomNow = () => page.evaluate(() => window.__ink.editor.zoom);
	const pencilAway = () => page.waitForTimeout(650);

	await pencil(0, line(100, 700, 250, 720));
	await settle();
	await pencilAway();
	await scrollTop(400);
	check(!(await touch('touchstart', 1, 0, 0)) && !(await touch('touchmove', 1, 0, -20)), 'a fingertip still scrolls the page when the Pencil is away');
	await scrollTop(420); // what the browser's own scrolling would have done
	const spread = await touch('touchmove', 1, 0, -22, 52);
	check(spread && (await scrollTop()) === 400 && (await locked()), `a touch that spreads into a palm stops scrolling and puts the page back (${await scrollTop()})`);
	await touch('touchend', 1, 0, -22, 52);
	check(!(await locked()), 'scrolling comes back when the hand lifts');

	const inked = await count();
	const zoom0 = await zoomNow();
	check(await touch('touchstart', 1, 0, 0, 52), 'a palm laid on the page does not scroll');
	check(await touch('touchstart', 2, 120, -60), 'nor does a finger that lands with it');
	await gesture('gesturestart');
	check((await gesture('gesturechange', 2)) === '', 'palm + finger is not a pinch: no zoom preview');
	await gesture('gestureend', 2);
	await touch('touchend', 2, 120, -60);
	await touch('touchend', 1, 0, 0, 52);
	await page.waitForTimeout(300);
	check((await zoomNow()) === zoom0 && (await count()) === inked, 'and neither zooms nor undoes anything');

	await page.evaluate(() => window.__hover());
	check(await touch('touchstart', 1, 0, 0), 'with the Pencil hovering, a finger does not scroll');
	await touch('touchend', 1, 0, 0);
	await page.evaluate(() => window.__hover());
	await touch('touchstart', 1, -40, 0);
	await touch('touchstart', 2, 40, 0);
	await touch('touchend', 1, -40, 0);
	await touch('touchend', 2, 40, 0);
	await settle();
	check((await count()) === inked - 1, 'but a two-finger tap still undoes');
	await page.locator('.pdf-ink-toolbar button[aria-label="Redo"]').click();
	await settle();

	// The hand settles (the page drifts 20 px), then the Pencil writes: the drift is undone.
	await pencilAway();
	await scrollTop(400);
	await touch('touchstart', 1, 150, 150);
	await scrollTop(420);
	await touch('touchmove', 1, 150, 130);
	await page.waitForTimeout(700);
	await touch('touchstart', 9, -100, -50, 1, true);
	for (let j = 1; j <= 8; j++) await touch('touchmove', 9, -100 + j * 10, -50 + j * 3, 1, true);
	check((await scrollTop()) === 400 && (await locked()), `the Pencil landing undoes the scroll the resting hand made (${await scrollTop()})`);
	await touch('touchend', 9, -20, -26, 1, true);
	check(await locked(), 'scrolling stays off while the hand is still down');
	await touch('touchend', 1, 150, 130);
	await settle();
	check(!(await locked()) && (await count()) === inked + 1, 'the stroke is written, and scrolling comes back when the hand lifts');

	// A pinch in progress gives way to the Pencil; a pinch with no hand still zooms.
	await pencilAway();
	await touch('touchstart', 1, -60, 0);
	await touch('touchstart', 2, 60, 0);
	await gesture('gesturestart');
	check((await gesture('gesturechange', 1.5)) !== '', 'two fingers pinch (zoom preview shows)');
	await touch('touchstart', 9, -100, 100, 1, true);
	check((await gesture('gesturechange', 1.7)) === '', 'the Pencil touching cancels the pinch');
	for (let j = 1; j <= 8; j++) await touch('touchmove', 9, -100 + j * 10, 100, 1, true);
	await touch('touchend', 9, -20, 100, 1, true);
	await gesture('gestureend', 1.7);
	await touch('touchend', 1, -60, 0);
	await touch('touchend', 2, 60, 0);
	await settle();
	check((await zoomNow()) === zoom0 && (await count()) === inked + 2, 'no zoom, and the Pencil wrote');
	await pencilAway();
	await touch('touchstart', 1, -60, 0);
	await touch('touchstart', 2, 60, 0);
	await gesture('gesturestart');
	await gesture('gesturechange', 1.5);
	await gesture('gestureend', 1.5);
	await touch('touchend', 1, -60, 0);
	await touch('touchend', 2, 60, 0);
	check(Math.abs((await zoomNow()) - zoom0 * 1.5) < 0.01, `a pinch with no hand still zooms (${zoom0.toFixed(2)} → ${(await zoomNow()).toFixed(2)})`);
	await tb('button[aria-label="Fit width"]');

	check(errors.length === 0,`no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
} catch (err) {
	console.error(err);
	failed++;
	await page.screenshot({ path: `${shots}/failure.png` }).catch(() => {});
} finally {
	await browser.close();
	await ctx.dispose();
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
