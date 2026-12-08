// End-to-end check of the editor in a real browser (Chrome via Playwright).
//   node scripts/e2e.mjs [screenshotDir]
// Covers: PDF renders, mouse drawing, simulated Apple Pencil touches (finger
// touches must stay scrollable), eraser, undo/redo, two-finger-tap undo,
// auto-save, merge of an external edit, zoom, and reload persistence.
import esbuild from 'esbuild';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const shots = process.argv[2] ?? 'test-results';
mkdirSync(shots, { recursive: true });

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
const inkFile = () => page.evaluate(() => localStorage.getItem(`ink:${window.__ink.pdfName}.ink.json`));
const strokeCount = async () => {
	const t = await inkFile();
	if (!t) return 0;
	return Object.values(JSON.parse(t).pages).reduce((n, l) => n + l.length, 0);
};
const waitSaved = () => page.waitForFunction(() => document.querySelector('.pdf-ink-status')?.textContent === 'Saved', null, { timeout: 8000 });

try {
	await page.goto(url);
	await page.evaluate(() => localStorage.clear());
	await page.reload();
	await page.waitForSelector('body[data-ready="1"]');
	await page.waitForSelector('.pdf-ink-page canvas.pdf-ink-pdf', { timeout: 10000 });
	check(true, 'PDF page rendered');
	check((await page.locator('.pdf-ink-page').count()) === 4, 'all 4 pages laid out');
	check((await inkFile()) === null, 'opening a PDF does not create an ink file');

	// --- mouse stroke on page 1 ---
	const p1 = await page.locator('.pdf-ink-page').first().boundingBox();
	await page.mouse.move(p1.x + 80, p1.y + 200);
	await page.mouse.down();
	for (let i = 1; i <= 30; i++) await page.mouse.move(p1.x + 80 + i * 10, p1.y + 200 + Math.sin(i / 3) * 15);
	await page.mouse.up();
	await waitSaved();
	check((await strokeCount()) === 1, 'mouse stroke auto-saved (1 stroke)');
	const saved = JSON.parse(await inkFile());
	const s = saved.pages['1'][0];
	check(s.tool === 'pen' && s.pts.length >= 30 * 3 - 3 && s.pts.length % 3 === 0, `stroke stored as vector points (${s.pts.length / 3} points)`);
	check(Math.abs(s.pts[0] - 80 / (p1.width / 595)) < 1.5, 'coordinates are in PDF points (zoom-independent)');

	// --- simulated Apple Pencil (touchType = stylus) ---
	const pencil = await page.evaluate(async () => {
		const pageEl = document.querySelectorAll('.pdf-ink-page')[0];
		const r = pageEl.getBoundingClientRect();
		const target = pageEl.querySelector('canvas') ?? pageEl;
		const touch = (x, y, force, type = 'stylus', id = 7) => ({ identifier: id, clientX: r.left + x, clientY: r.top + y, force, touchType: type, target });
		const fire = (type, t, all = [t]) => {
			const ev = new Event(type, { bubbles: true, cancelable: true });
			Object.defineProperty(ev, 'changedTouches', { value: [t] });
			Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : all });
			target.dispatchEvent(ev);
			return ev.defaultPrevented;
		};
		const blockedStart = fire('touchstart', touch(100, 320, 0.2));
		let blockedMove = true;
		for (let i = 1; i <= 25; i++) blockedMove = fire('touchmove', touch(100 + i * 8, 320 + i * 2, 0.1 + i * 0.03)) && blockedMove;
		fire('touchend', touch(300, 370, 0));
		await new Promise((res) => requestAnimationFrame(res));
		// A finger touch must NOT be blocked (so it can scroll the page).
		const fingerBlocked = fire('touchstart', touch(100, 500, 0, 'direct', 1));
		fire('touchend', touch(100, 500, 0, 'direct', 1));
		return { blockedStart, blockedMove, fingerBlocked };
	});
	check(pencil.blockedStart && pencil.blockedMove, 'Pencil touches are captured (no scrolling while writing)');
	check(!pencil.fingerBlocked, 'finger touches are left alone (finger scrolls)');
	await waitSaved();
	check((await strokeCount()) === 2, 'Pencil stroke auto-saved (2 strokes)');
	const pencilStroke = JSON.parse(await inkFile()).pages['1'][1];
	const pressures = pencilStroke.pts.filter((_, i) => i % 3 === 2);
	check(Math.max(...pressures) - Math.min(...pressures) > 0.3, 'Pencil pressure is recorded per point');

	// --- highlighter ---
	await page.locator('button[aria-label="Highlighter"]').click();
	await page.mouse.move(p1.x + 60, p1.y + 120);
	await page.mouse.down();
	for (let i = 1; i <= 20; i++) await page.mouse.move(p1.x + 60 + i * 15, p1.y + 120);
	await page.mouse.up();
	await waitSaved();
	const hl = JSON.parse(await inkFile()).pages['1'].find((x) => x.tool === 'highlighter');
	check(!!hl, 'highlighter stroke saved');
	await page.screenshot({ path: `${shots}/1-drawn.png` });

	// --- eraser through the first (mouse) stroke ---
	await page.locator('button[aria-label^="Eraser"]').click();
	await page.mouse.move(p1.x + 200, p1.y + 170);
	await page.mouse.down();
	await page.mouse.move(p1.x + 200, p1.y + 230, { steps: 8 });
	await page.mouse.up();
	await waitSaved();
	check((await strokeCount()) === 2, 'eraser removed the stroke it touched (3 → 2)');

	// --- undo / redo ---
	await page.locator('button[aria-label="Undo"]').click();
	await waitSaved();
	check((await strokeCount()) === 3, 'undo brings the erased stroke back');
	await page.locator('button[aria-label="Redo"]').click();
	await waitSaved();
	check((await strokeCount()) === 2, 'redo erases it again');

	// --- two-finger tap = undo ---
	await page.evaluate(() => {
		const el = document.querySelector('.pdf-ink-page');
		const r = el.getBoundingClientRect();
		const t = (id, x) => ({ identifier: id, clientX: r.left + x, clientY: r.top + 600, force: 0, touchType: 'direct', target: el });
		const fire = (type, changed, all) => {
			const ev = new Event(type, { bubbles: true, cancelable: true });
			Object.defineProperty(ev, 'changedTouches', { value: changed });
			Object.defineProperty(ev, 'touches', { value: all });
			el.dispatchEvent(ev);
		};
		const a = t(1, 100);
		const b = t(2, 200);
		fire('touchstart', [a], [a]);
		fire('touchstart', [b], [a, b]);
		fire('touchend', [a], [b]);
		fire('touchend', [b], []);
	});
	await waitSaved();
	check((await strokeCount()) === 3, 'two-finger tap undoes');

	// --- an edit arriving from another device is merged, not overwritten ---
	await page.evaluate(() => {
		const key = `ink:${window.__ink.pdfName}.ink.json`;
		const data = JSON.parse(localStorage.getItem(key));
		data.pages['2'] = [{ id: 'from-ipad', tool: 'pen', color: '#d62f2f', width: 2, t: 1, pts: [100, 100, 0.5, 300, 160, 0.5, 400, 120, 0.5] }];
		localStorage.setItem(key, JSON.stringify(data));
		window.__ink.editor.externalChange();
	});
	await page.waitForTimeout(300);
	// Now draw locally on page 1 and make sure the remote stroke survives the save.
	await page.locator('button[aria-label="Pen"]').click();
	await page.mouse.move(p1.x + 100, p1.y + 650);
	await page.mouse.down();
	await page.mouse.move(p1.x + 300, p1.y + 660, { steps: 10 });
	await page.mouse.up();
	await waitSaved();
	const merged = JSON.parse(await inkFile());
	check(merged.pages['2']?.[0]?.id === 'from-ipad' && (await strokeCount()) === 5, 'external edit merged with local edit (nothing lost)');

	// --- colours: palette swatch, then the custom colour picker ---
	await page.locator('button[aria-label="#2457d6"]').click();
	await page.mouse.move(p1.x + 120, p1.y + 720);
	await page.mouse.down();
	await page.mouse.move(p1.x + 260, p1.y + 730, { steps: 8 });
	await page.mouse.up();
	await waitSaved();
	let all = Object.values(JSON.parse(await inkFile()).pages).flat();
	check(all.some((x) => x.color === '#2457d6'), 'blue swatch → stroke saved in blue');
	const pickerKept = await page.evaluate(() => {
		const input = document.querySelector('.pdf-ink-swatch-custom input');
		input.value = '#aa00ff';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		input.value = '#00aaff';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		const same = document.querySelector('.pdf-ink-swatch-custom input') === input;
		const active = document.querySelector('.pdf-ink-swatch-custom').classList.contains('is-active');
		return same && active;
	});
	check(pickerKept, 'custom colour picker stays open while picking (not rebuilt)');
	await page.mouse.move(p1.x + 120, p1.y + 760);
	await page.mouse.down();
	await page.mouse.move(p1.x + 260, p1.y + 770, { steps: 8 });
	await page.mouse.up();
	await waitSaved();
	all = Object.values(JSON.parse(await inkFile()).pages).flat();
	check(all.some((x) => x.color === '#00aaff'), 'custom colour → stroke saved in that colour');
	const total = all.length;

	// --- zoom ---
	const before = (await page.locator('.pdf-ink-page').first().boundingBox()).width;
	await page.locator('button[aria-label="Zoom in"]').click();
	await page.waitForTimeout(600);
	const after = (await page.locator('.pdf-ink-page').first().boundingBox()).width;
	check(after > before * 1.2, `zoom in enlarges pages (${Math.round(before)} → ${Math.round(after)} px)`);
	await page.screenshot({ path: `${shots}/2-zoomed.png` });
	await page.locator('button[aria-label="Fit width"]').click();
	await page.waitForTimeout(400);

	// --- scroll to the landscape page; it should get its real size ---
	await page.evaluate(() => document.querySelectorAll('.pdf-ink-page')[2].scrollIntoView());
	await page.waitForTimeout(800);
	const land = await page.locator('.pdf-ink-page').nth(2).boundingBox();
	const port = await page.locator('.pdf-ink-page').nth(1).boundingBox();
	check(land.width > land.height, 'landscape page laid out with its own size');
	check(Math.abs(land.width - port.width) <= 2, `all pages share one display width (${Math.round(port.width)} / ${Math.round(land.width)} px)`);
	check(port.width > 820 - 40, 'fit width fills the view');
	check(await page.evaluate(() => { const s = document.querySelector('.pdf-ink-scroller'); return s.scrollWidth <= s.clientWidth + 1; }), 'no sideways overflow at fit width');
	await page.screenshot({ path: `${shots}/3-page2-3.png` });

	// --- reopen: ink is still there ---
	await page.reload();
	await page.waitForSelector('body[data-ready="1"]');
	await page.waitForSelector('.pdf-ink-page canvas.pdf-ink-ink', { timeout: 10000 });
	check((await strokeCount()) === total, `ink layer re-rendered after reopening (${total} strokes)`);
	await page.waitForTimeout(400);
	await page.screenshot({ path: `${shots}/4-reopened.png` });

	check(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
} catch (err) {
	console.error(err);
	failed++;
} finally {
	await browser.close();
	await ctx.dispose();
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
