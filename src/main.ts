import { debounce, Notice, Plugin, TFile, WorkspaceLeaf } from 'obsidian';
import { inkPathFor } from './model';
import { PdfInkView, VIEW_TYPE_BUILTIN_PDF, VIEW_TYPE_PDF_INK } from './obsidian/view';
import { loadSettings, PdfInkSettings, PdfInkSettingTab } from './settings';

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

	saveSettingsSoon = debounce(() => void this.saveSettings(), 500, true);

	async onload(): Promise<void> {
		this.settings = loadSettings(await this.loadData());

		this.registerView(VIEW_TYPE_PDF_INK, (leaf) => new PdfInkView(leaf, this));
		this.addSettingTab(new PdfInkSettingTab(this.app, this));

		if (this.settings.openPdfsByDefault) this.claimPdfExtension();
		this.app.workspace.onLayoutReady(() => {
			// Tabs restored from the last session still point at the built-in viewer.
			if (this.ownsPdfExtension) this.convertOpenPdfTabs();
		});

		this.registerEvent(
			this.app.workspace.on('file-menu', (menu, file, _source, leaf) => {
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
