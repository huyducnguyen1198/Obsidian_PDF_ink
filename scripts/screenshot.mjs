// Regenerates the README screenshot (docs/images/screenshot.png):
// builds a demo lecture PDF, opens it in the real Obsidian app (separate
// profile + throw-away vault), annotates it with simulated Apple Pencil
// strokes, and captures the window.
//
//   npm run build && node scripts/screenshot.mjs [workDir]
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const work = resolve(process.argv[2] ?? join(tmpdir(), 'pdf-ink-screenshot'));
const vault = join(work, 'Notes');
const profile = join(work, 'profile');
const out = resolve('docs/images/screenshot.png');
const PORT = 9341;
const APP = process.env.OBSIDIAN_APP ?? '/Applications/Obsidian.app/Contents/MacOS/Obsidian';

// ---------------------------------------------------------------- demo PDF
function demoPdf() {
	const W = 595;
	const H = 842;
	const esc = (s) => s.replace(/[\\()]/g, (c) => `\\${c}`);
	let s = '';
	const text = (x, y, size, str, font = 'F1', gray = 0) =>
		(s += `BT /${font} ${size} Tf ${gray} g ${x} ${H - y} Td (${esc(str)}) Tj ET\n`);
	text(56, 84, 24, 'The Mitochondrion', 'F2');
	text(56, 108, 11, 'Cell Biology  \xb7  Lecture 3  \xb7  Energy in the cell', 'F1', 0.45);
	s += `0.85 G 0.8 w 56 ${H - 122} m ${W - 56} ${H - 122} l S\n`;
	const para = [
		'Mitochondria are membrane-bound organelles found in almost all eukaryotic',
		'cells. Their main job is to turn the energy stored in food into ATP, the',
		'molecule that powers nearly every process in the cell.',
		'',
		'This happens through cellular respiration, in three stages: glycolysis in',
		'the cytoplasm, the Krebs cycle in the matrix, and the electron transport',
		'chain on the inner membrane.',
	];
	para.forEach((line, i) => line && text(56, 150 + i * 18, 12, line));
	text(56, 300, 15, 'Key terms', 'F2');
	const terms = [
		['Matrix', 'the inner space where the Krebs cycle runs'],
		['Cristae', 'folds of the inner membrane; more surface area'],
		['ATP synthase', 'the enzyme that actually makes ATP'],
		['Oxidative phosphorylation', 'ATP made using oxygen'],
	];
	terms.forEach(([term, def], i) => {
		// One text object: the regular-weight definition continues right after the bold term.
		const y = 328 + i * 22;
		s += `BT /F2 12 Tf 0 g 72 ${H - y} Td (${esc(`\x95  ${term}`)}) Tj /F1 12 Tf (${esc(`  -  ${def}`)}) Tj ET\n`;
	});
	text(56, 440, 15, 'Question', 'F2');
	text(56, 466, 12, 'Why do muscle cells contain many more mitochondria than skin cells?');
	s += '0.78 0.84 0.95 RG 0.6 w\n';
	for (let y = 500; y < 800; y += 28) s += `56 ${H - y} m ${W - 56} ${H - y} l S\n`;

	const objs = [];
	const add = (b) => (objs.push(b), objs.length);
	const cat = add(null);
	const pages = add(null);
	const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
	const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
	const content = add(`<< /Length ${s.length} >>\nstream\n${s}endstream`);
	const page = add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`);
	objs[cat - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
	objs[pages - 1] = `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`;
	let pdf = '%PDF-1.4\n';
	const offs = objs.map((b, i) => {
		const o = pdf.length;
		pdf += `${i + 1} 0 obj\n${b}\nendobj\n`;
		return o;
	});
	const xref = pdf.length;
	pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
	pdf += `trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(pdf, 'latin1');
}

// ------------------------------------------------------- annotation strokes
// Polylines in PDF points; densified, jittered and given a pressure curve.
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
function hand(points, step = 2.2, wobble = 0.35) {
	const out = [];
	for (let i = 0; i < points.length - 1; i++) {
		const [x0, y0] = points[i];
		const [x1, y1] = points[i + 1];
		const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
		for (let k = 0; k < n; k++) out.push([x0 + ((x1 - x0) * k) / n + rand() * wobble, y0 + ((y1 - y0) * k) / n + rand() * wobble]);
	}
	out.push(points[points.length - 1]);
	return out.map(([x, y], i) => {
		const t = i / Math.max(1, out.length - 1);
		return [x, y, 0.18 + 0.5 * Math.sin(Math.PI * Math.min(1, t * 1.15))];
	});
}
const arc = (cx, cy, rx, ry, a0, a1, n = 40) =>
	Array.from({ length: n + 1 }, (_, i) => {
		const a = a0 + ((a1 - a0) * i) / n;
		return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
	});

const annotations = [
	// highlighter
	{ tool: 'Highlighter', color: '#ffe66d', size: 'Medium', strokes: [[[118, 167], [428, 168]], [[56, 185], [126, 185]]] },
	{ tool: 'Highlighter', color: '#9ad7ff', size: 'Medium', strokes: [[[178, 222], [315, 222]]] },
	// red: underline + margin "ATP!" + arrow
	{
		tool: 'Pen', color: '#d62f2f', size: 'Medium',
		strokes: [
			[[362, 245], [390, 246.5], [415, 245.5], [434, 247]],
			[[478, 154], [487, 128], [496, 154]], [[482, 144], [492, 144]],
			[[503, 128], [519, 128]], [[511, 128], [511, 155]],
			[[527, 155], [527, 128], ...arc(533, 135, 9, 7, -Math.PI / 2, Math.PI / 2, 16).slice(0), [527, 142]],
			[[548, 126], [547, 147]], [[547.5, 154], [547.6, 155]],
			[[470, 142], [446, 163], [432, 166]], [[432, 166], [441, 157]], [[432, 166], [444, 168]],
		],
	},
	// blue: circle around "ATP synthase" + bracket
	{
		tool: 'Pen', color: '#2457d6', size: 'Medium',
		strokes: [
			arc(125, 368, 58, 13, Math.PI * 0.95, Math.PI * 3.05, 60),
			[[468, 318], [476, 322], [476, 352], [482, 357], [476, 362], [476, 392], [468, 396]],
		],
	},
	// green check marks
	{
		tool: 'Pen', color: '#1f8a4c', size: 'Thick',
		strokes: [0, 1, 2].map((i) => [[52, 324 + i * 22], [57, 330 + i * 22], [66, 316 + i * 22]]),
	},
];

/** A fresh vault that ships plugins asks "Do you trust the author of this vault?" — it's our test vault. */
async function trustTestVault(page) {
	for (let i = 0; i < 10; i++) {
		const trust = page.locator('.modal-container button', { hasText: 'Trust author' });
		if (await trust.count()) {
			await trust.first().click();
			await page.waitForTimeout(500);
			return;
		}
		await page.waitForTimeout(200);
	}
}

// ------------------------------------------------------------------- run
rmSync(work, { recursive: true, force: true });
mkdirSync(join(vault, '.obsidian/plugins/pdf-ink'), { recursive: true });
mkdirSync(join(vault, 'Biology'), { recursive: true });
mkdirSync(profile, { recursive: true });
for (const f of ['main.js', 'manifest.json', 'styles.css']) copyFileSync(f, join(vault, '.obsidian/plugins/pdf-ink', f));
writeFileSync(join(vault, 'Biology/Lecture 3 - Mitochondria.pdf'), demoPdf());
writeFileSync(join(vault, 'Biology/Lecture 2 - Cell membrane.md'), '# Cell membrane\n');
writeFileSync(join(vault, 'Biology/Lecture 4 - Photosynthesis.md'), '# Photosynthesis\n');
writeFileSync(join(vault, 'Welcome.md'), '# Welcome\n');
writeFileSync(join(vault, '.obsidian/community-plugins.json'), '["pdf-ink"]');
writeFileSync(join(profile, 'obsidian.json'), JSON.stringify({ vaults: { screenshotvault01: { path: vault, ts: Date.now(), open: true } } }));

const child = spawn(APP, [`--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`], { stdio: 'ignore' });
let browser;
for (let i = 0; i < 60 && !browser; i++) {
	try {
		browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
	} catch {
		await new Promise((r) => setTimeout(r, 500));
	}
}
try {
	let page = null;
	for (let i = 0; i < 60 && !page; i++) {
		for (const c of browser.contexts()) for (const p of c.pages()) if (p.url().startsWith('app://')) page = p;
		if (!page) await new Promise((r) => setTimeout(r, 500));
	}
	await page.waitForFunction(() => window.app?.workspace?.layoutReady, null, { timeout: 30000 });
	await trustTestVault(page);
	if (resolve(await page.evaluate(() => window.app.vault.adapter.basePath)).replace(/^\/private/, '') !== vault.replace(/^\/private/, '')) {
		throw new Error('Obsidian did not open the demo vault');
	}
	await page.setViewportSize({ width: 1180, height: 820 });
	await page.evaluate(async () => {
		await window.app.plugins.setEnable(true);
		await window.app.plugins.loadManifests();
		await window.app.plugins.enablePluginAndSave('pdf-ink');
	});
	await page.waitForTimeout(600);
	await page.evaluate(async () => {
		window.app.setting?.close?.();
		document.querySelectorAll('.modal-close-button').forEach((b) => b.click());
		const file = window.app.vault.getFileByPath('Biology/Lecture 3 - Mitochondria.pdf');
		window.app.workspace.getLeavesOfType('file-explorer')[0]?.view?.revealInFolder?.(file);
		await window.app.workspace.getLeaf(false).openFile(file);
	});
	await page.waitForSelector('.pdf-ink-page canvas.pdf-ink-pdf', { timeout: 15000 });

	for (const group of annotations) {
		await page.locator(`.pdf-ink-toolbar button[aria-label^="${group.tool}"]`).click();
		await page.locator(`.pdf-ink-toolbar button[aria-label="${group.color}"]`).click();
		await page.locator(`.pdf-ink-toolbar button[aria-label="${group.size}"]`).click();
		for (const poly of group.strokes) {
			await page.evaluate((pts) => {
				const pageEl = document.querySelector('.pdf-ink-page');
				const r = pageEl.getBoundingClientRect();
				const k = r.width / 595;
				const target = pageEl.querySelector('canvas');
				const fire = (type, [x, y, f]) => {
					const t = { identifier: 3, clientX: r.left + x * k, clientY: r.top + y * k, force: f, touchType: 'stylus', target };
					const ev = new Event(type, { bubbles: true, cancelable: true });
					Object.defineProperty(ev, 'changedTouches', { value: [t] });
					Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [t] });
					target.dispatchEvent(ev);
				};
				fire('touchstart', pts[0]);
				for (const p of pts.slice(1)) fire('touchmove', p);
				fire('touchend', pts[pts.length - 1]);
			}, hand(poly));
			await page.waitForTimeout(30);
		}
	}
	await page.locator('.pdf-ink-toolbar button[aria-label="Pen"]').click();
	await page.locator('.pdf-ink-toolbar button[aria-label="#1e1e1e"]').click();
	await page.waitForFunction(() => document.querySelector('.pdf-ink-status')?.textContent === 'Saved', null, { timeout: 8000 });
	await page.evaluate(() => {
		const s = document.querySelector('.pdf-ink-scroller');
		s.scrollTop = 40;
	});
	await page.waitForTimeout(700);
	mkdirSync('docs/images', { recursive: true });
	await page.screenshot({ path: out });
	console.log(`Saved ${out}`);
} finally {
	await browser?.close().catch(() => {});
	child.kill();
}
