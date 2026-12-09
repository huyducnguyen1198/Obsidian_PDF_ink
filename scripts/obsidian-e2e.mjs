// Tests the built plugin inside the real Obsidian desktop app, using a
// throw-away vault and a separate Obsidian profile (your own vaults and
// settings are never touched).
//
//   npm run build && node scripts/obsidian-e2e.mjs [workDir]
//
// Set OBSIDIAN_CDP=<port> to attach to an Obsidian you started yourself with
// --user-data-dir=<workDir>/profile --remote-debugging-port=<port>.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const work = resolve(process.argv[2] ?? join(tmpdir(), 'pdf-ink-obsidian-e2e'));
const vault = join(work, 'e2e-vault');
const profile = join(work, 'obsidian-profile');
const shots = join(work, 'shots');
const attachPort = process.env.OBSIDIAN_CDP;
const port = Number(attachPort ?? 9339);
const APP = process.env.OBSIDIAN_APP ?? '/Applications/Obsidian.app/Contents/MacOS/Obsidian';

function setupVault() {
	rmSync(vault, { recursive: true, force: true });
	rmSync(profile, { recursive: true, force: true });
	mkdirSync(join(vault, '.obsidian/plugins/pdf-ink'), { recursive: true });
	mkdirSync(join(vault, 'Notes'), { recursive: true });
	mkdirSync(profile, { recursive: true });
	for (const f of ['main.js', 'manifest.json', 'styles.css']) copyFileSync(f, join(vault, '.obsidian/plugins/pdf-ink', f));
	copyFileSync('dev/harness/sample.pdf', join(vault, 'Lecture.pdf'));
	writeFileSync(join(vault, 'Welcome.md'), '# Welcome\n');
	writeFileSync(join(vault, '.obsidian/community-plugins.json'), '["pdf-ink"]');
	writeFileSync(join(profile, 'obsidian.json'), JSON.stringify({ vaults: { e2etestvault0001: { path: vault, ts: Date.now(), open: true } } }));
	// Use the newest Obsidian app update you have installed (the version you actually run),
	// not just the one bundled with the .app.
	const support = join(homedir(), 'Library/Application Support/obsidian');
	const asar = existsSync(support) ? readdirSync(support).filter((f) => /^obsidian-[\d.]+\.asar$/.test(f)).sort().pop() : null;
	if (asar) copyFileSync(join(support, asar), join(profile, asar));
}

async function connect() {
	for (let i = 0; i < 60; i++) {
		try {
			return await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
		} catch {
			await new Promise((r) => setTimeout(r, 500));
		}
	}
	throw new Error(`Could not connect to Obsidian on port ${port}`);
}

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

let child = null;
if (!attachPort) {
	if (!existsSync('main.js')) throw new Error('Run `npm run build` first.');
	setupVault();
	child = spawn(APP, [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`], { stdio: 'ignore' });
}
mkdirSync(shots, { recursive: true });

let failed = 0;
const check = (cond, msg) => {
	console.log(`${cond ? '✓' : '✗'} ${msg}`);
	if (!cond) failed++;
};

const browser = await connect();
let page = null;
try {
	// Find Obsidian's main window.
	for (let i = 0; i < 60 && !page; i++) {
		for (const c of browser.contexts()) for (const p of c.pages()) if (p.url().startsWith('app://')) page = p;
		if (!page) await new Promise((r) => setTimeout(r, 500));
	}
	if (!page) throw new Error('Obsidian window not found');
	await page.waitForFunction(() => window.app?.workspace?.layoutReady, null, { timeout: 30000 });
	await trustTestVault(page);

	// Safety: only ever touch the throw-away vault.
	const basePath = await page.evaluate(() => window.app.vault.adapter.basePath);
	if (resolve(basePath) !== resolve(vault) && resolve(basePath) !== resolve(vault).replace(/^\/private/, '')) {
		throw new Error(`Refusing to run: Obsidian opened ${basePath}, not the test vault`);
	}
	check(true, `Obsidian ${await page.evaluate(() => window.require?.('electron')?.ipcRenderer?.sendSync?.('version') ?? '?')} opened the test vault`);

	const errors = [];
	page.on('pageerror', (e) => errors.push(String(e)));

	// Turn off restricted mode and enable the plugin (as a user would in Settings).
	await page.evaluate(async () => {
		const plugins = window.app.plugins;
		await plugins.setEnable(true);
		await plugins.loadManifests();
		await plugins.enablePluginAndSave('pdf-ink');
	});
	await page.waitForFunction(() => !!window.app.plugins.plugins['pdf-ink'], null, { timeout: 10000 });
	check(true, 'plugin loaded');
	// A fresh profile pops up Settings after enabling plugins; close any dialog.
	await page.waitForTimeout(500);
	await page.evaluate(() => {
		window.app.setting?.close?.();
		document.querySelectorAll('.modal-close-button').forEach((b) => b.click());
	});
	check((await page.evaluate(() => window.app.viewRegistry.getTypeByExtension('pdf'))) === 'pdf-ink', '.pdf files now open with PDF Ink');

	// Open the PDF the normal way (like tapping it in the file list).
	await page.evaluate(async () => {
		const file = window.app.vault.getFileByPath('Lecture.pdf');
		await window.app.workspace.getLeaf(false).openFile(file);
	});
	await page.waitForSelector('.pdf-ink-page canvas.pdf-ink-pdf', { timeout: 15000 });
	check((await page.evaluate(() => window.app.workspace.activeLeaf.view.getViewType())) === 'pdf-ink', 'opening Lecture.pdf shows the PDF Ink view');
	const blank = await page.evaluate(() => [...document.querySelectorAll('.pdf-ink-toolbar .pdf-ink-btn')].filter((b) => !b.querySelector('svg')).map((b) => b.getAttribute('aria-label')));
	check(blank.length === 0, `every toolbar button has an icon${blank.length ? ' — missing: ' + blank.join(', ') : ''}`);
	const icons = await page.evaluate(() => {
		const svg = (label) => document.querySelector(`.pdf-ink-toolbar .pdf-ink-tools button[aria-label^="${label}"] svg, .pdf-ink-toolbar button[aria-label^="${label}"] svg`);
		const pen = svg('Pen');
		const pencil = svg('Pencil');
		return { pencil: pencil?.classList.contains('pdf-ink-pencil') ?? false, differs: !!pen && !!pencil && pen.innerHTML !== pencil.innerHTML, paths: pencil?.querySelectorAll('path').length ?? 0 };
	});
	check(icons.pencil && icons.differs && icons.paths === 4, `the Pencil tool has its own pencil icon, unlike the pen (${JSON.stringify(icons)})`);
	console.log(`  (pdf.js ${await page.evaluate(() => window.pdfjsLib?.version ?? '?')})`);

	// Write with the mouse.
	const box = await page.locator('.pdf-ink-page').first().boundingBox();
	await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.3);
	await page.mouse.down();
	for (let i = 1; i <= 25; i++) await page.mouse.move(box.x + box.width * (0.15 + i * 0.02), box.y + box.height * 0.3 + Math.sin(i / 2) * 12);
	await page.mouse.up();
	await page.waitForFunction(() => document.querySelector('.pdf-ink-status')?.textContent === 'Saved', null, { timeout: 8000 });
	const sidecar = join(vault, 'Lecture.pdf.ink.json');
	check(existsSync(sidecar), 'ink auto-saved to Lecture.pdf.ink.json in the vault');
	const data = existsSync(sidecar) ? JSON.parse(readFileSync(sidecar, 'utf8')) : null;
	check(data?.pages?.['1']?.length === 1, 'the file holds 1 editable stroke on page 1');
	await page.screenshot({ path: join(shots, 'obsidian-1-written.png') });

	// Title bar hidden; ⋯ menu.
	const titleHidden = await page.evaluate(() => {
		const leaf = document.querySelector('.workspace-leaf.mod-active .workspace-leaf-content[data-type="pdf-ink"]');
		return !!leaf?.classList.contains('pdf-ink-no-title') && getComputedStyle(leaf.querySelector('.view-header')).display === 'none';
	});
	check(titleHidden, 'the title bar above the PDF is hidden');
	await page.locator('.pdf-ink-toolbar button[aria-label="More"]').click();
	const more = await page.locator('.pdf-ink-more-menu .pdf-ink-menu-item').allTextContents();
	check(['Show title bar', 'Open in Obsidian PDF viewer', 'Export annotated PDF', 'Practise scribble to erase…'].every((t) => more.includes(t)), '⋯ menu has title bar, Obsidian viewer, export and practice');
	await page.locator('.pdf-ink-more-menu .pdf-ink-menu-item', { hasText: 'Show title bar' }).click();
	check(await page.evaluate(() => getComputedStyle(document.querySelector('.workspace-leaf.mod-active .workspace-leaf-content[data-type="pdf-ink"] .view-header')).display !== 'none'), '"Show title bar" brings it back');
	await page.locator('.pdf-ink-toolbar button[aria-label="More"]').click();
	await page.locator('.pdf-ink-more-menu .pdf-ink-menu-item', { hasText: 'Hide title bar' }).click();

	// One-row toolbar: buttons that don't fit live behind ».
	const tb = async (selector) => {
		const onBar = page.locator(`.pdf-ink-toolbar ${selector}`).first();
		if ((await onBar.count()) && (await onBar.isVisible())) return onBar.click();
		await page.locator('.pdf-ink-toolbar button[aria-label="More tools"]').click();
		await page.locator(`.pdf-ink-overflow-menu ${selector}`).first().click();
		if (await page.locator('.pdf-ink-overflow-menu').count()) await page.keyboard.press('Escape');
	};
	const toolbarRows = await page.evaluate(() => {
		const t = document.querySelector('.pdf-ink-toolbar').getBoundingClientRect();
		return [...document.querySelectorAll('.pdf-ink-toolbar .pdf-ink-btn')].filter((b) => b.getClientRects().length).every((b) => b.getBoundingClientRect().bottom <= t.bottom + 1) && t.height < 60;
	});
	check(toolbarRows, 'the toolbar is a single row in Obsidian');

	// Gestures menu, text selection, adding a page, export.
	await tb('button[aria-label^="Gestures"]');
	check((await page.locator('.pdf-ink-gesture-menu input').count()) === 6, 'Gestures menu opens with 6 switches (incl. triple-tap)');
	await page.keyboard.press('Escape');
	await tb('button[aria-label^="Select text"]');
	const spans = await page.waitForSelector('.pdf-ink-page .textLayer span', { timeout: 10000 }).then(() => true).catch(() => false);
	check(spans, "text selection works with Obsidian's pdf.js (text layer rendered)");
	await page.locator('.pdf-ink-toolbar button[aria-label="Pen"]').click();
	await page.evaluate(() => window.app.commands.executeCommandById('pdf-ink:add-page-after'));
	await page.waitForFunction(() => document.querySelectorAll('.pdf-ink-page').length === 5, null, { timeout: 5000 });
	await page.waitForFunction(() => document.querySelector('.pdf-ink-status')?.textContent === 'Saved', null, { timeout: 8000 });
	check(JSON.parse(readFileSync(sidecar, 'utf8')).inserted?.length === 1, '"Add a page" command adds a page (saved in the ink file)');
	await page.evaluate(() => window.app.commands.executeCommandById('pdf-ink:export-annotated-pdf'));
	const exportedPath = join(vault, 'Lecture (annotated).pdf');
	for (let i = 0; i < 40 && !existsSync(exportedPath); i++) await page.waitForTimeout(250);
	check(existsSync(exportedPath) && readFileSync(exportedPath).subarray(0, 5).toString() === '%PDF-', '"Export annotated PDF" writes Lecture (annotated).pdf');
	await page.screenshot({ path: join(shots, 'obsidian-1b-v2.png') });

	// Rename/move the PDF: the ink file must follow.
	await page.evaluate(async () => {
		const file = window.app.vault.getFileByPath('Lecture.pdf');
		await window.app.fileManager.renameFile(file, 'Notes/Lecture (week 1).pdf');
	});
	await page.waitForTimeout(800);
	check(existsSync(join(vault, 'Notes/Lecture (week 1).pdf.ink.json')) && !existsSync(sidecar), 'ink file moved with the renamed PDF');

	// Write again after the rename: must save to the new location.
	await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.5);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.52, { steps: 10 });
	await page.mouse.up();
	await page.waitForFunction(() => document.querySelector('.pdf-ink-status')?.textContent === 'Saved', null, { timeout: 8000 });
	const moved = JSON.parse(readFileSync(join(vault, 'Notes/Lecture (week 1).pdf.ink.json'), 'utf8'));
	check(Object.values(moved.pages).flat().length === 2 && !existsSync(sidecar), 'new strokes save to the moved ink file');

	// Close and reopen: ink is back.
	await page.evaluate(() => window.app.workspace.activeLeaf.detach());
	await page.evaluate(async () => {
		const file = window.app.vault.getFileByPath('Notes/Lecture (week 1).pdf');
		await window.app.workspace.getLeaf(false).openFile(file);
	});
	await page.waitForSelector('.pdf-ink-page canvas.pdf-ink-ink', { timeout: 15000 });
	check(true, 'ink shows again after closing and reopening the PDF');
	await page.waitForTimeout(500);
	await page.screenshot({ path: join(shots, 'obsidian-2-reopened.png') });

	// Notebooks.
	await page.evaluate(() => window.app.commands.executeCommandById('pdf-ink:new-notebook'));
	await page.waitForFunction(() => window.app.workspace.activeLeaf?.view?.file?.path === 'Untitled notebook.pdf', null, { timeout: 10000 });
	await page.waitForSelector('.workspace-leaf.mod-active .pdf-ink-page canvas.pdf-ink-pdf', { timeout: 10000 });
	check((await page.evaluate(() => window.app.workspace.activeLeaf.view.getViewType())) === 'pdf-ink', '"New notebook" creates Untitled notebook.pdf and opens it to write on');
	await page.evaluate(() => window.app.commands.executeCommandById('file-explorer:new-file'));
	await page.waitForTimeout(800);
	check((await page.evaluate(() => window.app.workspace.activeLeaf?.view?.file?.extension)) === 'md', 'on a Mac, "New note" still makes a Markdown note (setting: iPad only)');
	await page.evaluate(async () => {
		const plugin = window.app.plugins.plugins['pdf-ink'];
		plugin.settings.newNoteCreatesNotebook = 'always';
		await plugin.saveSettings();
		window.app.commands.executeCommandById('file-explorer:new-file');
	});
	await page.waitForFunction(() => window.app.workspace.activeLeaf?.view?.file?.path === 'Untitled notebook 1.pdf', null, { timeout: 10000 }).catch(() => {});
	check((await page.evaluate(() => window.app.workspace.activeLeaf?.view?.getViewType())) === 'pdf-ink', 'with "Everywhere", "New note" makes a PDF notebook');
	await page.evaluate(async () => {
		const plugin = window.app.plugins.plugins['pdf-ink'];
		plugin.settings.newNoteCreatesNotebook = 'tablet';
		await plugin.saveSettings();
		const leaf = window.app.workspace.getLeaf('tab');
		window.app.workspace.setActiveLeaf(leaf, { focus: true });
	});
	await page.waitForTimeout(800);
	const emptyAction = await page.locator('.workspace-leaf-content[data-type="empty"] .pdf-ink-empty-action').first().textContent().catch(() => '');
	check(emptyAction === 'New notebook (PDF)', `the new-tab page offers "New notebook (PDF)"`);

	// Switch this tab to Obsidian's own viewer and back.
	await page.evaluate(() => window.app.commands.executeCommandById('pdf-ink:open-current-pdf-in-builtin-viewer'));
	await page.waitForTimeout(800);
	check((await page.evaluate(() => window.app.workspace.activeLeaf.view.getViewType())) === 'pdf', '"Open in Obsidian PDF viewer" switches to the built-in viewer');

	// Disabling the plugin gives .pdf back to Obsidian.
	await page.evaluate(() => window.app.plugins.disablePluginAndSave('pdf-ink'));
	await page.waitForTimeout(500);
	check((await page.evaluate(() => window.app.viewRegistry.getTypeByExtension('pdf'))) === 'pdf', 'disabling the plugin restores the built-in PDF viewer');

	check(errors.length === 0, `no uncaught errors${errors.length ? ': ' + errors.join(' | ') : ''}`);

	// iPad: switch Obsidian to its tablet layout; "New note" on the new-tab page makes a notebook.
	await page.evaluate(() => window.app.plugins.enablePluginAndSave('pdf-ink'));
	await page.waitForTimeout(500);
	await page.setViewportSize({ width: 1180, height: 820 });
	await page.evaluate(() => window.app.emulateMobile(true));
	await page.waitForTimeout(3000);
	page = null;
	for (let i = 0; i < 60 && !page; i++) {
		for (const c of browser.contexts()) for (const p of c.pages()) if (p.url().startsWith('app://')) page = p;
		if (!page) await new Promise((r) => setTimeout(r, 500));
	}
	await page.waitForFunction(() => window.app?.workspace?.layoutReady && window.app.plugins.plugins['pdf-ink'], null, { timeout: 30000 });
	await page.waitForTimeout(800);
	check(await page.evaluate(() => document.body.classList.contains('is-tablet')), 'Obsidian is in iPad (tablet) layout');
	await page.evaluate(() => {
		const leaf = window.app.workspace.getLeaf('tab');
		window.app.workspace.setActiveLeaf(leaf, { focus: true });
	});
	await page.waitForTimeout(800);
	const newNote = page.locator('.workspace-leaf.mod-active [aria-label="New note"]');
	const labelled = await newNote.textContent().catch(() => '');
	await newNote.click();
	await page.waitForFunction(() => window.app.workspace.activeLeaf?.view?.getViewType() === 'pdf-ink', null, { timeout: 10000 }).catch(() => {});
	const made = await page.evaluate(() => window.app.workspace.activeLeaf?.view?.file?.path ?? '');
	check(/^Untitled notebook.*\.pdf$/.test(made), `on iPad, tapping "New note" makes a PDF notebook (${made}; button reads "${labelled.trim()}")`);
	await page.waitForTimeout(800);
	await page.screenshot({ path: join(shots, 'obsidian-3-ipad-notebook.png') });
	// The pen panel on iPad: the width chip opens it, with solid / dashed / dotted, and no
	// chip may be cut off, even with big text (on an iPad, Obsidian scales button text
	// with the note font size and iOS text size).
	const clipped = () =>
		page.evaluate(() => {
			const menu = document.querySelector('.pdf-ink-style-menu').getBoundingClientRect();
			return [...document.querySelectorAll('.pdf-ink-style-menu .pdf-ink-chip')]
				.filter((b) => b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().right > menu.right + 0.5 || b.getBoundingClientRect().left < menu.left - 0.5)
				.map((b) => b.textContent);
		});
	for (const [label, size] of [['normal', null], ['big', '21px'], ['huge', '26px']]) {
		await page.evaluate((size) => {
			for (const [k, f] of [['--font-ui-smaller', 0.8], ['--font-ui-small', 0.937], ['--font-ui-medium', 1]]) {
				if (size) document.body.style.setProperty(k, `calc(${size} * ${f})`);
				else document.body.style.removeProperty(k);
			}
		}, size);
		await page.locator('.pdf-ink-toolbar .pdf-ink-style-chip').click();
		await page.waitForSelector('.pdf-ink-style-menu', { timeout: 3000 }).catch(() => {});
		const lines = await page.locator('.pdf-ink-style-menu .pdf-ink-line-chip').evaluateAll((bs) => bs.map((b) => b.textContent));
		const cut = await clipped();
		check(lines.join(',') === 'Solid,Dashed,Dotted' && cut.length === 0, `on iPad with ${label} text, the pen panel shows Solid / Dashed / Dotted, nothing cut off${cut.length ? ' — cut: ' + cut.join(', ') : ''}`);
		await page.locator('.pdf-ink-style-menu').screenshot({ path: join(shots, `obsidian-4-ipad-pen-panel-${label}.png`) });
		await page.keyboard.press('Escape');
	}
	await page.evaluate(() => {
		for (const k of ['--font-ui-smaller', '--font-ui-small', '--font-ui-medium']) document.body.style.removeProperty(k);
	});
} catch (err) {
	console.error(err);
	failed++;
	await page?.screenshot({ path: join(shots, 'obsidian-failure.png') }).catch(() => {});
} finally {
	await browser.close().catch(() => {});
	child?.kill();
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
console.log(`Screenshots: ${shots}`);
process.exit(failed ? 1 : 0);
