// Tests the built plugin inside the real Obsidian desktop app, using a
// throw-away vault and a separate Obsidian profile (your own vaults and
// settings are never touched).
//
//   npm run build && node scripts/obsidian-e2e.mjs [workDir]
//
// Set OBSIDIAN_CDP=<port> to attach to an Obsidian you started yourself with
// --user-data-dir=<workDir>/profile --remote-debugging-port=<port>.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
	check((await page.locator('.pdf-ink-toolbar svg').count()) >= 8, 'toolbar icons rendered (Obsidian icon set)');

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
	check(moved.pages['1'].length === 2 && !existsSync(sidecar), 'new strokes save to the moved ink file');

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

	// Switch this tab to Obsidian's own viewer and back.
	await page.evaluate(() => window.app.commands.executeCommandById('pdf-ink:open-current-pdf-in-builtin-viewer'));
	await page.waitForTimeout(800);
	check((await page.evaluate(() => window.app.workspace.activeLeaf.view.getViewType())) === 'pdf', '"Open in Obsidian PDF viewer" switches to the built-in viewer');

	// Disabling the plugin gives .pdf back to Obsidian.
	await page.evaluate(() => window.app.plugins.disablePluginAndSave('pdf-ink'));
	await page.waitForTimeout(500);
	check((await page.evaluate(() => window.app.viewRegistry.getTypeByExtension('pdf'))) === 'pdf', 'disabling the plugin restores the built-in PDF viewer');

	check(errors.length === 0, `no uncaught errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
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
