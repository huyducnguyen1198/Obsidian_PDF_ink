import type { ToolPrefs } from '../prefs';
import { iconButton, IconFn, StyleActions, StyleControls, ToolButtons } from './controls';

export interface ToolbarActions extends StyleActions {
	undo(): void;
	redo(): void;
	zoomOut(): void;
	zoomIn(): void;
	fitWidth(): void;
	toggleSidebar(): void;
	openPageMenu(anchor: HTMLElement): void;
	openGestureMenu(anchor: HTMLElement): void;
	toggleFollow(): void;
	openMoreMenu(anchor: HTMLElement): void;
	highlightSelection(): void;
	copySelection(): void;
}

/** The tool bar above the pages. Pure DOM; state lives in the editor. */
export class Toolbar {
	readonly el: HTMLDivElement;
	private tools: ToolButtons;
	private style: StyleControls;
	private textGroup: HTMLDivElement;
	private highlightBtn: HTMLButtonElement;
	private copyBtn: HTMLButtonElement;
	private undoBtn: HTMLButtonElement;
	private redoBtn: HTMLButtonElement;
	private sidebarBtn: HTMLButtonElement;
	private followBtn: HTMLButtonElement;
	private statusEl: HTMLSpanElement;

	constructor(parent: HTMLElement, icon: IconFn, actions: ToolbarActions) {
		this.el = parent.createDiv({ cls: 'pdf-ink-toolbar' });

		const pages = this.el.createDiv({ cls: 'pdf-ink-group' });
		this.sidebarBtn = iconButton(pages, icon, 'panel-left', 'Pages and outline', () => actions.toggleSidebar());

		this.tools = new ToolButtons(this.el.createDiv({ cls: 'pdf-ink-group' }), icon, actions);
		this.style = new StyleControls(this.el.createDiv({ cls: 'pdf-ink-group pdf-ink-style' }), actions, icon);

		this.textGroup = this.el.createDiv({ cls: 'pdf-ink-group pdf-ink-text-actions' });
		this.highlightBtn = this.textGroup.createEl('button', { cls: 'pdf-ink-chip', text: 'Highlight', attr: { type: 'button', 'aria-label': 'Highlight the selected text' } });
		this.highlightBtn.addEventListener('click', (e) => {
			e.preventDefault();
			actions.highlightSelection();
		});
		this.copyBtn = this.textGroup.createEl('button', { cls: 'pdf-ink-chip', text: 'Copy', attr: { type: 'button', 'aria-label': 'Copy the selected text' } });
		this.copyBtn.addEventListener('click', (e) => {
			e.preventDefault();
			actions.copySelection();
		});

		const edit = this.el.createDiv({ cls: 'pdf-ink-group' });
		this.undoBtn = iconButton(edit, icon, 'undo-2', 'Undo', () => actions.undo());
		this.redoBtn = iconButton(edit, icon, 'redo-2', 'Redo', () => actions.redo());

		const add = this.el.createDiv({ cls: 'pdf-ink-group' });
		const addBtn: HTMLButtonElement = iconButton(add, icon, 'file-plus-2', 'Add or delete pages', () => actions.openPageMenu(addBtn));

		const gestures: HTMLButtonElement = iconButton(add, icon, 'hand', 'Gestures: turn finger and Pencil gestures on or off', () => actions.openGestureMenu(gestures));
		this.followBtn = iconButton(add, icon, 'move-vertical', 'Follow palette: a tool strip that moves with your pen', () => actions.toggleFollow());

		const zoom = this.el.createDiv({ cls: 'pdf-ink-group' });
		iconButton(zoom, icon, 'zoom-out', 'Zoom out', () => actions.zoomOut());
		iconButton(zoom, icon, 'move-horizontal', 'Fit width', () => actions.fitWidth());
		iconButton(zoom, icon, 'zoom-in', 'Zoom in', () => actions.zoomIn());

		this.statusEl = this.el.createSpan({ cls: 'pdf-ink-status' });
		const more: HTMLButtonElement = iconButton(this.el.createDiv({ cls: 'pdf-ink-group pdf-ink-more' }), icon, 'more-horizontal', 'More', () => actions.openMoreMenu(more));
	}

	update(prefs: ToolPrefs, canUndo: boolean, canRedo: boolean, sidebarOpen: boolean, followOn: boolean): void {
		this.followBtn.toggleClass('is-active', followOn);
		this.tools.update(prefs.tool);
		this.style.update(prefs);
		this.textGroup.toggleClass('is-hidden', prefs.tool !== 'text');
		this.undoBtn.disabled = !canUndo;
		this.redoBtn.disabled = !canRedo;
		this.sidebarBtn.toggleClass('is-active', sidebarOpen);
	}

	setHasSelection(has: boolean): void {
		this.highlightBtn.disabled = !has;
		this.copyBtn.disabled = !has;
	}

	setStatus(text: string, title = ''): void {
		this.statusEl.setText(text);
		this.statusEl.setAttr('title', title);
	}
}
