import { debounce, normalizePath, Notice, Platform, Plugin, TFile, TFolder, WorkspaceLeaf } from 'obsidian';
import type { ScribbleSample } from './editor/scribble-pad';
import { inkPathFor } from './model';
import { createNotebookPdf } from './notebook';
import { ScribblePadModal } from './obsidian/scribble-modal';
import { PdfInkView, VIEW_TYPE_BUILTIN_PDF, VIEW_TYPE_PDF_INK } from './obsidian/view';
import { loadSettings, PdfInkSettings, PdfInkSettingTab } from './settings';
import { registerIcons } from './obsidian/icons';

interface CommandLike {
	callback?: () => unknown;
	checkCallback?: (checking: boolean) => boolean | void;
}

/** Obsidian's (internal, undocumented) view registry — used to take over the .pdf extension. */
interface ViewRegistry {
	getTypeByExtension?(ext: string): string | undefined;
	registerExtensions(exts: string[], type: string): void;
	unregisterExtensions(exts: string[]): void;
}

export default class PdfInkPlugin extends Plugin {
	settings!: PdfInkSettings;
	private previousPdfViewType: string | null = null;
	private ownsPdfExtension = false;
	/** Obsidian's own "New note" action, kept so Markdown notes stay one tap away. */
	private originalNewNote: (() => void) | null = null;

	saveSettingsSoon = debounce(() => void this.saveSettings(), 500, true);

	async onload(): Promise<void> {
		this.settings = loadSettings(await this.loadData());
		registerIcons();

		this.registerView(VIEW_TYPE_PDF_INK, (leaf) => new PdfInkView(leaf, this));
		this.addSettingTab(new PdfInkSettingTab(this.app, this));

		if (this.settings.openPdfsByDefault) this.claimPdfExtension();
		this.app.workspace.onLayoutReady(() => {
			// Tabs restored from the last session still point at the built-in viewer.
			if (this.ownsPdfExtension) this.convertOpenPdfTabs();
			this.hookNewNote();
			this.scheduleDecorateEmptyTabs();
		});
		this.registerEvent(this.app.workspace.on('layout-change', () => this.scheduleDecorateEmptyTabs()));
		this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.scheduleDecorateEmptyTabs()));

		this.addRibbonIcon('notebook-pen', 'New notebook (PDF)', () => void this.createNotebook());
		this.addCommand({ id: 'new-notebook', name: 'New notebook (PDF)', callback: () => void this.createNotebook() });
		this.addCommand({ id: 'new-markdown-note', name: 'New Markdown note', callback: () => void this.newMarkdownNote() });
		this.addCommand({ id: 'scribble-practice', name: 'Practise scribble to erase', callback: () => this.openScribblePad() });

		this.registerEvent(
			this.app.workspace.on('file-menu', (menu, file, _source, leaf) => {
				if (file instanceof TFolder) {
					menu.addItem((item) => item.setTitle('New notebook (PDF)').setIcon('notebook-pen').onClick(() => void this.createNotebook(file)));
					return;
				}
				if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'pdf') return;
				menu.addItem((item) =>
					item.setTitle('Write on PDF').setIcon('pen-line').onClick(() => void this.openWithInk(file, leaf)),
				);
				menu.addItem((item) =>
					item
						.setTitle('Open in Obsidian PDF viewer')
						.setIcon('book-open')
						.onClick(() => void this.openWithBuiltin(file, leaf)),
				);
			}),
		);

		this.addCommand({
			id: 'open-current-pdf-with-ink',
			name: 'Write on current PDF',
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				const view = this.app.workspace.getActiveViewOfType(PdfInkView);
				if (!file || file.extension.toLowerCase() !== 'pdf' || view) return false;
				if (!checking) void this.openWithInk(file);
				return true;
			},
		});
		this.addCommand({
			id: 'open-current-pdf-in-builtin-viewer',
			name: 'Open current PDF in Obsidian PDF viewer',
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(PdfInkView);
				if (!view?.file) return false;
				if (!checking) void this.openWithBuiltin(view.file, view.leaf);
				return true;
			},
		});
		this.addCommand({
			id: 'export-annotated-pdf',
			name: 'Export annotated PDF',
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(PdfInkView);
				if (!view?.editor) return false;
				if (!checking) void view.exportAnnotated();
				return true;
			},
		});
		for (const [where, label] of [['after', 'Add a page after this one'], ['before', 'Add a page before this one']] as const) {
			this.addCommand({
				id: `add-page-${where}`,
				name: label,
				checkCallback: (checking) => {
					const view = this.app.workspace.getActiveViewOfType(PdfInkView);
					if (!view?.editor) return false;
					if (!checking) view.editor.insertPage(where, this.settings.prefs.template);
					return true;
				},
			});
		}
		this.addCommand({
			id: 'undo',
			name: 'Undo ink',
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(PdfInkView);
				if (!view?.editor) return false;
				if (!checking) view.editor.undo();
				return true;
			},
		});
		this.addCommand({
			id: 'redo',
			name: 'Redo ink',
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(PdfInkView);
				if (!view?.editor) return false;
				if (!checking) view.editor.redo();
				return true;
			},
		});

		// Keep the ink file next to its PDF when the PDF is renamed or moved.
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'pdf') return;
				void this.moveInkFile(inkPathFor(oldPath), inkPathFor(file.path));
			}),
		);

		this.registerEvent(
			this.app.workspace.on('quit', () => {
				for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_PDF_INK)) {
					if (leaf.view instanceof PdfInkView) void leaf.view.flush();
				}
			}),
		);
	}

	onunload(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_PDF_INK)) {
			if (leaf.view instanceof PdfInkView) void leaf.view.flush();
		}
		this.releasePdfExtension();
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	applyTitleBarSetting(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_PDF_INK)) {
			if (leaf.view instanceof PdfInkView) leaf.view.applyTitleBar();
		}
	}

	openScribblePad(): void {
		new ScribblePadModal(this.app, this).open();
	}

	/** Keeps practice strokes (newest 300) in the plugin folder, to tune detection to real handwriting. */
	async saveScribbleSample(sample: ScribbleSample): Promise<void> {
		const path = normalizePath(`${this.manifest.dir}/scribble-samples.json`);
		const adapter = this.app.vault.adapter;
		let samples: ScribbleSample[] = [];
		try {
			if (await adapter.exists(path)) samples = JSON.parse(await adapter.read(path));
		} catch {
			samples = [];
		}
		samples.push(sample);
		await adapter.write(path, JSON.stringify(samples.slice(-300)));
	}

	// --- notebooks ------------------------------------------------------------

	/** Should Obsidian's "New note" make a PDF notebook on this device? */
	notebookMode(): boolean {
		const mode = this.settings.newNoteCreatesNotebook;
		return mode === 'always' || (mode === 'tablet' && Platform.isTablet);
	}

	/** Creates "Untitled notebook.pdf" (one page in your last paper style) and opens it to write on. */
	async createNotebook(folder?: TFolder): Promise<TFile | null> {
		try {
			const parent = folder ?? this.app.fileManager.getNewFileParent(this.app.workspace.getActiveFile()?.path ?? '');
			const dir = parent.isRoot() ? '' : `${parent.path}/`;
			let path = normalizePath(`${dir}Untitled notebook.pdf`);
			for (let i = 1; this.app.vault.getAbstractFileByPath(path); i++) path = normalizePath(`${dir}Untitled notebook ${i}.pdf`);
			const bytes = await createNotebookPdf(this.settings.prefs.template, this.settings.notebookSize);
			const file = await this.app.vault.createBinary(path, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
			await this.openWithInk(file, this.app.workspace.getLeaf(false));
			return file;
		} catch (err) {
			console.error('[PDF Ink] could not create notebook', err);
			new Notice(`Could not create a notebook: ${err instanceof Error ? err.message : String(err)}`);
			return null;
		}
	}

	private async newMarkdownNote(): Promise<void> {
		if (this.originalNewNote) {
			this.originalNewNote();
			return;
		}
		const parent = this.app.fileManager.getNewFileParent(this.app.workspace.getActiveFile()?.path ?? '');
		const dir = parent.isRoot() ? '' : `${parent.path}/`;
		let path = normalizePath(`${dir}Untitled.md`);
		for (let i = 1; this.app.vault.getAbstractFileByPath(path); i++) path = normalizePath(`${dir}Untitled ${i}.md`);
		const file = await this.app.vault.create(path, '');
		await this.app.workspace.getLeaf(false).openFile(file);
	}

	/**
	 * Makes Obsidian's "New note" (new-tab page, file list ✎, ⌘N) create a PDF
	 * notebook when notebookMode() is on. Uses an internal command object.
	 */
	private hookNewNote(): void {
		const commands = (this.app as unknown as { commands?: { commands?: Record<string, CommandLike> } }).commands?.commands;
		const cmd = commands?.['file-explorer:new-file'];
		if (!cmd || this.originalNewNote) return;
		const { callback, checkCallback } = cmd;
		this.originalNewNote = () => {
			if (callback) callback();
			else checkCallback?.(false);
		};
		if (callback) {
			cmd.callback = () => {
				if (this.notebookMode()) void this.createNotebook();
				else callback();
			};
		}
		if (checkCallback) {
			cmd.checkCallback = (checking: boolean) => {
				if (!this.notebookMode()) return checkCallback(checking);
				if (!checking) void this.createNotebook();
				return true;
			};
		}
		this.register(() => {
			cmd.callback = callback;
			cmd.checkCallback = checkCallback;
		});
	}

	/** Obsidian fills a new tab's page shortly after the layout event; look again a moment later. */
	private scheduleDecorateEmptyTabs(): void {
		for (const delay of [0, 120, 400]) window.setTimeout(() => this.decorateEmptyTabs(), delay);
	}

	/** Adds "New notebook" (or "New Markdown note") to Obsidian's empty new-tab page. */
	private decorateEmptyTabs(): void {
		for (const leaf of this.app.workspace.getLeavesOfType('empty')) {
			const list = leaf.view.containerEl.querySelector('.empty-state-action-list');
			if (!list || list.querySelector('.pdf-ink-empty-action')) continue;
			const template = list.querySelector('.empty-state-action') as HTMLElement | null;
			const notebooks = this.notebookMode();
			const action = document.createElement('div');
			action.className = `${template?.className ?? 'empty-state-action'} pdf-ink-empty-action`;
			action.setAttribute('aria-label', notebooks ? 'New Markdown note' : 'New notebook (PDF)');
			action.setText(notebooks ? 'New Markdown note' : 'New notebook (PDF)');
			action.addEventListener('click', () => void (notebooks ? this.newMarkdownNote() : this.createNotebook()));
			list.insertBefore(action, list.children[1] ?? null);
			if (notebooks) {
				// "New note" now makes a notebook: say so.
				const newNote = list.querySelector('[aria-label="New note"]') as HTMLElement | null;
				const label = newNote ? Array.from(newNote.querySelectorAll('*')).concat(newNote).reverse().find((el) => el.childNodes.length === 1 && el.firstChild?.nodeType === 3 && /new note/i.test(el.textContent ?? '')) : null;
				if (label) label.textContent = (label.textContent ?? '').replace(/new note/i, 'New notebook');
			}
		}
	}

	private get viewRegistry(): ViewRegistry | null {
		const reg = (this.app as unknown as { viewRegistry?: ViewRegistry }).viewRegistry;
		return reg && typeof reg.registerExtensions === 'function' && typeof reg.unregisterExtensions === 'function' ? reg : null;
	}

	/** Make .pdf files open in PDF Ink. Uses internal API; falls back to the file menu if unavailable. */
	claimPdfExtension(): void {
		if (this.ownsPdfExtension) return;
		const reg = this.viewRegistry;
		if (!reg) {
			new Notice('PDF Ink: could not become the default PDF viewer. Use "Write on PDF" from the file menu.');
			return;
		}
		this.previousPdfViewType = reg.getTypeByExtension?.('pdf') ?? VIEW_TYPE_BUILTIN_PDF;
		try {
			reg.unregisterExtensions(['pdf']);
			reg.registerExtensions(['pdf'], VIEW_TYPE_PDF_INK);
			this.ownsPdfExtension = true;
		} catch (err) {
			console.error('[PDF Ink] could not register .pdf', err);
			try {
				reg.registerExtensions(['pdf'], this.previousPdfViewType);
			} catch {
				/* leave as is */
			}
		}
	}

	/** Give .pdf back to whatever viewer had it before (normally Obsidian's). */
	releasePdfExtension(): void {
		if (!this.ownsPdfExtension) return;
		this.ownsPdfExtension = false;
		const reg = this.viewRegistry;
		if (!reg) return;
		try {
			if ((reg.getTypeByExtension?.('pdf') ?? VIEW_TYPE_PDF_INK) === VIEW_TYPE_PDF_INK) {
				reg.unregisterExtensions(['pdf']);
				reg.registerExtensions(['pdf'], this.previousPdfViewType ?? VIEW_TYPE_BUILTIN_PDF);
			}
		} catch (err) {
			console.error('[PDF Ink] could not restore .pdf viewer', err);
		}
	}

	private convertOpenPdfTabs(): void {
		this.app.workspace.iterateAllLeaves((leaf) => {
			const state = leaf.getViewState();
			if (state.type === VIEW_TYPE_BUILTIN_PDF) void leaf.setViewState({ ...state, type: VIEW_TYPE_PDF_INK });
		});
	}

	async openWithInk(file: TFile, leaf?: WorkspaceLeaf): Promise<void> {
		const target = leaf ?? this.app.workspace.getLeaf(false);
		await target.setViewState({ type: VIEW_TYPE_PDF_INK, state: { file: file.path }, active: true });
	}

	async openWithBuiltin(file: TFile, leaf?: WorkspaceLeaf): Promise<void> {
		const target = leaf ?? this.app.workspace.getLeaf(false);
		await target.setViewState({ type: VIEW_TYPE_BUILTIN_PDF, state: { file: file.path }, active: true });
	}

	private async moveInkFile(from: string, to: string): Promise<void> {
		const src = this.app.vault.getFileByPath(from);
		if (!src || this.app.vault.getAbstractFileByPath(to)) return;
		try {
			await this.app.vault.rename(src, to);
		} catch (err) {
			console.error('[PDF Ink] could not move ink file', from, '→', to, err);
		}
	}
}
