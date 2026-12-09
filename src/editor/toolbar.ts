import { isInkTool, ToolPrefs } from '../prefs';
import { iconButton, IconFn, StyleActions, StyleControls, styleSummary, ToolButtons } from './controls';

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
	/**
	 * Opens the » menu. `fill` moves the groups that don't fit into it and returns a
	 * function that puts them back (call it when the menu closes).
	 */
	openOverflowMenu(anchor: HTMLElement, fill: (menu: HTMLElement) => () => void): void;
	highlightSelection(): void;
	copySelection(): void;
}

/** A toolbar group that moves into the » menu when the bar is too narrow; lower priority goes first. */
interface Overflowable {
	el: HTMLElement;
	priority: number;
}

/**
 * The tool bar above the pages. Pure DOM; state lives in the editor.
 *
 * Always one row, whatever the tool: groups that don't fit move into a » menu
 * (zoom first, then laser/text, the sidebar button, pages/gestures/palette),
 * and undo/redo, the save status and ⋯ stay pinned at the right. So the pages
 * never jump.
 */
export class Toolbar {
	readonly el: HTMLDivElement;
	/** The groups that can overflow; », undo/redo, status and ⋯ sit outside it. */
	private readonly row: HTMLDivElement;
	readonly overflowButton: HTMLButtonElement;
	private readonly overflowable: Overflowable[] = [];
	private menuOpen = false;
	private layoutKey = '';
	private layoutFrame = 0;
	private tools: ToolButtons;
	private moreTools: ToolButtons;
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
		this.row = this.el.createDiv({ cls: 'pdf-ink-toolbar-row' });

		const pages = this.row.createDiv({ cls: 'pdf-ink-group' });
		this.sidebarBtn = iconButton(pages, icon, 'panel-left', 'Pages and outline', () => actions.toggleSidebar());
		this.overflowable.push({ el: pages, priority: 3 });

		this.tools = new ToolButtons(this.row.createDiv({ cls: 'pdf-ink-group' }), icon, actions, ['pen', 'pencil', 'highlighter', 'eraser', 'lasso']);
		const extraTools = this.row.createDiv({ cls: 'pdf-ink-group' });
		this.moreTools = new ToolButtons(extraTools, icon, actions, ['laser', 'text']);
		this.overflowable.push({ el: extraTools, priority: 2 });
		this.style = new StyleControls(this.row.createDiv({ cls: 'pdf-ink-group pdf-ink-style' }), actions, true);

		this.textGroup = this.row.createDiv({ cls: 'pdf-ink-group pdf-ink-text-actions' });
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

		const add = this.row.createDiv({ cls: 'pdf-ink-group' });
		const addBtn: HTMLButtonElement = iconButton(add, icon, 'file-plus-2', 'Add or delete pages', () => actions.openPageMenu(addBtn));
		const gestures: HTMLButtonElement = iconButton(add, icon, 'hand', 'Gestures: turn finger and Pencil gestures on or off', () => actions.openGestureMenu(gestures));
		this.followBtn = iconButton(add, icon, 'palette', 'Pen palette: tools that float next to your pen', () => actions.toggleFollow());
		this.overflowable.push({ el: add, priority: 4 });

		const zoom = this.row.createDiv({ cls: 'pdf-ink-group' });
		iconButton(zoom, icon, 'zoom-out', 'Zoom out', () => actions.zoomOut());
		iconButton(zoom, icon, 'move-horizontal', 'Fit width', () => actions.fitWidth());
		iconButton(zoom, icon, 'zoom-in', 'Zoom in', () => actions.zoomIn());
		this.overflowable.push({ el: zoom, priority: 1 });

		const overflow = this.el.createDiv({ cls: 'pdf-ink-group pdf-ink-overflow' });
		this.overflowButton = iconButton(overflow, icon, 'chevrons-right', 'More tools', () => actions.openOverflowMenu(this.overflowButton, (menu) => this.fillOverflow(menu)));
		// Undo and redo are pinned at the right, always in view.
		const edit = this.el.createDiv({ cls: 'pdf-ink-group pdf-ink-edit' });
		this.undoBtn = iconButton(edit, icon, 'undo-2', 'Undo', () => actions.undo());
		this.redoBtn = iconButton(edit, icon, 'redo-2', 'Redo', () => actions.redo());
		this.statusEl = this.el.createSpan({ cls: 'pdf-ink-status' });
		const more: HTMLButtonElement = iconButton(this.el.createDiv({ cls: 'pdf-ink-group pdf-ink-more' }), icon, 'more-horizontal', 'More', () => actions.openMoreMenu(more));

		const observer = new ResizeObserver(() => this.scheduleLayout());
		observer.observe(this.el);
		this.disconnect = () => observer.disconnect();
	}

	/** Stops watching the bar's size. */
	readonly disconnect: () => void;

	private scheduleLayout(): void {
		if (this.layoutFrame) return;
		this.layoutFrame = requestAnimationFrame(() => {
			this.layoutFrame = 0;
			this.layout();
		});
	}

	private overflowing(): boolean {
		return this.row.scrollWidth > this.row.clientWidth + 1;
	}

	/** Shows every group that fits; the rest go behind ». */
	layout(): void {
		if (this.menuOpen) return;
		for (const g of this.overflowable) g.el.removeClass('is-overflowed');
		this.el.removeClass('is-tight');
		this.overflowButton.parentElement?.addClass('is-hidden');
		if (!this.overflowing()) return;
		this.overflowButton.parentElement?.removeClass('is-hidden');
		for (const g of [...this.overflowable].sort((a, b) => a.priority - b.priority)) {
			g.el.addClass('is-overflowed');
			if (!this.overflowing()) return;
		}
		// Still too wide: shorten the style chip ("Fountain · 1.2 pt" → "1.2 pt").
		this.el.addClass('is-tight');
		// Narrower still: the row scrolls sideways.
	}

	/** Moves the hidden groups into the » menu; returns how to put them back. */
	private fillOverflow(menu: HTMLElement): () => void {
		this.menuOpen = true;
		const moved: { el: HTMLElement; marker: Comment }[] = [];
		for (const g of this.overflowable) {
			if (!g.el.hasClass('is-overflowed')) continue;
			const marker = document.createComment('overflow');
			g.el.before(marker);
			g.el.removeClass('is-overflowed');
			menu.appendChild(g.el);
			moved.push({ el: g.el, marker });
		}
		return () => {
			for (const { el, marker } of moved) {
				marker.replaceWith(el);
				el.addClass('is-overflowed');
			}
			this.menuOpen = false;
			this.scheduleLayout();
		};
	}

	update(prefs: ToolPrefs, canUndo: boolean, canRedo: boolean, sidebarOpen: boolean, followOn: boolean): void {
		this.followBtn.toggleClass('is-active', followOn);
		this.tools.update(prefs.tool);
		this.moreTools.update(prefs.tool);
		this.style.update(prefs);
		this.textGroup.toggleClass('is-hidden', prefs.tool !== 'text');
		this.undoBtn.disabled = !canUndo;
		this.redoBtn.disabled = !canRedo;
		this.sidebarBtn.toggleClass('is-active', sidebarOpen);
		// Only re-fit when something that changes the bar's width changed.
		const key = `${prefs.tool}|${isInkTool(prefs.tool) ? styleSummary(prefs, prefs.tool) : ''}`;
		if (key !== this.layoutKey) {
			this.layoutKey = key;
			this.layout();
		}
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
