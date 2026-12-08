import { FileView, loadPdfJs, Menu, Notice, Platform, Scope, setIcon, TFile, ViewStateResult, WorkspaceLeaf } from 'obsidian';
import { PdfInkEditor } from '../editor/editor';
import { annotatedPathFor } from '../export';
import { inkPathFor } from '../model';
import type PdfInkPlugin from '../main';
import { VaultTextStorage } from './storage';

export const VIEW_TYPE_PDF_INK = 'pdf-ink';
/** Obsidian's own PDF viewer. */
export const VIEW_TYPE_BUILTIN_PDF = 'pdf';

/** Opens a .pdf like a sheet of paper: write on it with Apple Pencil, auto-saved. */
export class PdfInkView extends FileView {
	editor: PdfInkEditor | null = null;
	private loadToken = 0;
	private pendingPage: number | null = null;

	constructor(leaf: WorkspaceLeaf, private readonly plugin: PdfInkPlugin) {
		super(leaf);
		this.allowNoFile = false;
		this.scope = new Scope(this.app.scope);
		this.scope.register(['Mod'], 'z', () => {
			this.editor?.undo();
			return false;
		});
		this.scope.register(['Mod', 'Shift'], 'z', () => {
			this.editor?.redo();
			return false;
		});
		this.scope.register(['Mod'], 'y', () => {
			this.editor?.redo();
			return false;
		});
		// Tool shortcuts: P pen, H highlighter, E eraser, L lasso, K laser, T text.
		for (const key of ['p', 'h', 'e', 'l', 'k', 't']) {
			this.scope.register([], key, () => (this.editor?.handleKey(key) ? false : undefined));
		}
	}

	getViewType(): string {
		return VIEW_TYPE_PDF_INK;
	}

	getIcon(): string {
		return 'pen-line';
	}

	canAcceptExtension(extension: string): boolean {
		return extension.toLowerCase() === 'pdf';
	}

	/** Hides Obsidian's title bar above this tab when the setting is on. */
	applyTitleBar(): void {
		this.containerEl.toggleClass('pdf-ink-no-title', this.plugin.settings.gestures.hideTitleBar);
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass('pdf-ink-view-content');
		this.applyTitleBar();
		this.addAction('book-open', 'Open in Obsidian PDF viewer', () => {
			if (this.file) void this.plugin.openWithBuiltin(this.file, this.leaf);
		});
		// Pick up edits to the ink file made elsewhere (other device, sync, git…).
		const onChange = (file: { path: string }) => {
			if (this.file && file.path === inkPathFor(this.file.path)) this.editor?.externalChange();
		};
		this.registerEvent(this.app.vault.on('modify', onChange));
		this.registerEvent(this.app.vault.on('create', onChange));
	}

	onPaneMenu(menu: Menu, source: string): void {
		menu.addItem((item) =>
			item
				.setTitle('Export annotated PDF')
				.setIcon('file-output')
				.onClick(() => void this.exportAnnotated()),
		);
		super.onPaneMenu(menu, source);
	}

	async onLoadFile(file: TFile): Promise<void> {
		const token = ++this.loadToken;
		this.contentEl.empty();
		const loading = this.contentEl.createDiv({ cls: 'pdf-ink-loading', text: 'Opening PDF…' });
		try {
			const [pdfjs, data] = await Promise.all([loadPdfJs(), this.app.vault.readBinary(file)]);
			if (token !== this.loadToken) return;
			loading.remove();
			const editor = new PdfInkEditor(this.contentEl, {
				pdfjs,
				storage: new VaultTextStorage(this.app),
				inkPath: () => inkPathFor(this.file?.path ?? file.path),
				icon: (el, name) => setIcon(el, name),
				notify: (msg) => new Notice(msg),
				prefs: this.plugin.settings.prefs,
				savePrefs: () => this.plugin.saveSettingsSoon(),
				settings: this.plugin.settings.gestures,
				saveSettings: () => this.plugin.saveSettingsSoon(),
				isIOS: Platform.isIosApp,
				onPageChange: () => this.app.workspace.requestSaveLayout(),
				openUrl: (url) => window.open(url, '_blank'),
				setTitleBarHidden: () => this.plugin.applyTitleBarSetting(),
				openScribblePad: () => this.plugin.openScribblePad(),
				moreActions: () => [
					{ icon: 'book-open', label: 'Open in Obsidian PDF viewer', run: () => this.file && void this.plugin.openWithBuiltin(this.file, this.leaf) },
					{ icon: 'file-output', label: 'Export annotated PDF', run: () => void this.exportAnnotated() },
				],
			});
			this.editor = editor;
			await editor.open(data, Math.max(0, (this.pendingPage ?? 1) - 1));
			this.pendingPage = null;
		} catch (err) {
			if (token !== this.loadToken) return;
			console.error('[PDF Ink] could not open', file.path, err);
			loading.setText(`Could not open this PDF: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async onUnloadFile(_file: TFile): Promise<void> {
		this.loadToken++;
		const editor = this.editor;
		this.editor = null;
		if (editor) await editor.close();
		this.contentEl.empty();
	}

	async onClose(): Promise<void> {
		const editor = this.editor;
		this.editor = null;
		if (editor) await editor.close();
	}

	getState(): Record<string, unknown> {
		const state = super.getState();
		if (this.editor) state.page = this.editor.getCurrentPage() + 1;
		return state;
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const page = (state as { page?: unknown } | null)?.page;
		if (typeof page === 'number' && page >= 1) {
			this.pendingPage = page;
			// Same file already open: just jump.
			if (this.editor && this.file && (state as { file?: string }).file === this.file.path) {
				this.editor.goToPage(page - 1);
			}
		}
		await super.setState(state, result);
	}

	/** Supports links like [[Lecture.pdf#page=5]] (page numbers of the PDF itself). */
	setEphemeralState(state: unknown): void {
		super.setEphemeralState(state);
		const subpath = (state as { subpath?: unknown } | null)?.subpath;
		const m = typeof subpath === 'string' ? /page=(\d+)/.exec(subpath) : null;
		if (!m) return;
		const page = Number(m[1]);
		if (this.editor) this.editor.goToPdfPage(page - 1);
		else this.pendingPage = page;
	}

	/** Called when the app is about to go away; best-effort save. */
	flush(): Promise<void> {
		return this.editor?.flush() ?? Promise.resolve();
	}

	/** Writes "<name> (annotated).pdf" next to the PDF, with the ink drawn in. */
	async exportAnnotated(): Promise<void> {
		const file = this.file;
		const editor = this.editor;
		if (!file || !editor) return;
		const progress = new Notice('Exporting annotated PDF…', 0);
		try {
			await editor.flush();
			const bytes = await editor.exportAnnotated(await this.app.vault.readBinary(file));
			const path = annotatedPathFor(file.path, (p) => !!this.app.vault.getAbstractFileByPath(p));
			await this.app.vault.createBinary(path, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
			progress.hide();
			new Notice(`Saved ${path}`);
		} catch (err) {
			progress.hide();
			console.error('[PDF Ink] export failed', err);
			new Notice(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
		}
	}
}
