import type { IconFn } from './controls';

export interface OutlineItem {
	title: string;
	dest?: unknown;
	url?: string;
	items?: OutlineItem[];
}

export interface SidebarPage {
	key: string;
	label: string;
	inserted: boolean;
	w: number;
	h: number;
}

export interface SidebarHost {
	icon: IconFn;
	pages(): SidebarPage[];
	currentKey(): string | null;
	goTo(key: string): void;
	renderThumb(key: string, canvas: HTMLCanvasElement, cssWidth: number): Promise<void>;
	outline(): Promise<OutlineItem[]>;
	goToDest(item: OutlineItem): void;
}

const THUMB_WIDTH = 132;

/** Left panel with page thumbnails and the PDF's outline (table of contents). */
export class Sidebar {
	readonly el: HTMLDivElement;
	private list: HTMLDivElement;
	private outlineEl: HTMLDivElement;
	private tabPages: HTMLButtonElement;
	private tabOutline: HTMLButtonElement;
	private items = new Map<string, { el: HTMLElement; canvas: HTMLCanvasElement; visible: boolean; rendered: boolean }>();
	private observer: IntersectionObserver;
	private queue: string[] = [];
	private rendering = false;
	private outlineLoaded = false;
	private openState = false;
	private dirtyKeys = new Set<string>();
	private dirtyTimer = 0;

	constructor(parent: HTMLElement, private readonly host: SidebarHost) {
		this.el = parent.createDiv({ cls: 'pdf-ink-sidebar' });
		const tabs = this.el.createDiv({ cls: 'pdf-ink-sidebar-tabs' });
		this.tabPages = tabs.createEl('button', { cls: 'pdf-ink-chip is-active', text: 'Pages', attr: { type: 'button' } });
		this.tabOutline = tabs.createEl('button', { cls: 'pdf-ink-chip', text: 'Outline', attr: { type: 'button' } });
		this.tabPages.addEventListener('click', () => this.showTab('pages'));
		this.tabOutline.addEventListener('click', () => this.showTab('outline'));
		this.list = this.el.createDiv({ cls: 'pdf-ink-thumbs' });
		this.outlineEl = this.el.createDiv({ cls: 'pdf-ink-outline is-hidden' });
		this.observer = new IntersectionObserver((entries) => this.onIntersect(entries), { root: this.list, rootMargin: '200px 0px' });
	}

	get isOpen(): boolean {
		return this.openState;
	}

	toggle(): void {
		if (this.openState) this.close();
		else this.open();
	}

	open(): void {
		this.openState = true;
		this.el.addClass('is-open');
		if (!this.items.size) this.refreshPages();
		this.setCurrent(this.host.currentKey());
	}

	close(): void {
		this.openState = false;
		this.el.removeClass('is-open');
	}

	destroy(): void {
		this.observer.disconnect();
		window.clearTimeout(this.dirtyTimer);
		for (const item of this.items.values()) item.canvas.width = item.canvas.height = 0;
		this.items.clear();
		this.el.remove();
	}

	private showTab(tab: 'pages' | 'outline'): void {
		this.tabPages.toggleClass('is-active', tab === 'pages');
		this.tabOutline.toggleClass('is-active', tab === 'outline');
		this.list.toggleClass('is-hidden', tab !== 'pages');
		this.outlineEl.toggleClass('is-hidden', tab !== 'outline');
		if (tab === 'outline' && !this.outlineLoaded) void this.loadOutline();
	}

	/** Rebuilds the thumbnail list (pages were added or removed). */
	refreshPages(): void {
		this.observer.disconnect();
		for (const item of this.items.values()) item.canvas.width = item.canvas.height = 0;
		this.items.clear();
		this.queue = [];
		this.list.empty();
		for (const page of this.host.pages()) {
			const el = this.list.createDiv({ cls: 'pdf-ink-thumb', attr: { 'data-key': page.key } });
			const frame = el.createDiv({ cls: 'pdf-ink-thumb-frame' });
			frame.style.aspectRatio = `${page.w} / ${page.h}`;
			const canvas = frame.createEl('canvas');
			el.createDiv({ cls: 'pdf-ink-thumb-label', text: page.inserted ? `${page.label} ＋` : page.label });
			el.addEventListener('click', () => this.host.goTo(page.key));
			this.items.set(page.key, { el, canvas, visible: false, rendered: false });
			this.observer.observe(el);
		}
		this.setCurrent(this.host.currentKey());
	}

	setCurrent(key: string | null): void {
		for (const [k, item] of this.items) item.el.toggleClass('is-current', k === key);
		if (this.openState && key) {
			const item = this.items.get(key);
			if (item) {
				const r = item.el.getBoundingClientRect();
				const lr = this.list.getBoundingClientRect();
				if (r.top < lr.top || r.bottom > lr.bottom) item.el.scrollIntoView({ block: 'nearest' });
			}
		}
	}

	/** Ink changed on these pages: refresh their thumbnails (batched). */
	inkChanged(keys: Iterable<string>): void {
		for (const k of keys) this.dirtyKeys.add(k);
		window.clearTimeout(this.dirtyTimer);
		this.dirtyTimer = window.setTimeout(() => {
			for (const k of this.dirtyKeys) {
				const item = this.items.get(k);
				if (item?.visible) this.enqueue(k);
				else if (item) item.rendered = false;
			}
			this.dirtyKeys.clear();
		}, 600);
	}

	private onIntersect(entries: IntersectionObserverEntry[]): void {
		for (const e of entries) {
			const key = (e.target as HTMLElement).dataset.key!;
			const item = this.items.get(key);
			if (!item) continue;
			item.visible = e.isIntersecting;
			if (item.visible && !item.rendered) this.enqueue(key);
			if (!item.visible && item.rendered) {
				item.canvas.width = item.canvas.height = 0;
				item.rendered = false;
			}
		}
	}

	private enqueue(key: string): void {
		if (!this.queue.includes(key)) this.queue.push(key);
		void this.pump();
	}

	private async pump(): Promise<void> {
		if (this.rendering) return;
		this.rendering = true;
		try {
			while (this.queue.length) {
				const key = this.queue.shift()!;
				const item = this.items.get(key);
				if (!item?.visible) continue;
				try {
					await this.host.renderThumb(key, item.canvas, THUMB_WIDTH);
					item.rendered = true;
				} catch {
					/* page gone */
				}
			}
		} finally {
			this.rendering = false;
		}
	}

	private async loadOutline(): Promise<void> {
		this.outlineLoaded = true;
		this.outlineEl.empty();
		let items: OutlineItem[] = [];
		try {
			items = await this.host.outline();
		} catch {
			/* no outline */
		}
		if (!items.length) {
			this.outlineEl.createDiv({ cls: 'pdf-ink-empty', text: 'This PDF has no outline.' });
			return;
		}
		const render = (parent: HTMLElement, list: OutlineItem[], depth: number) => {
			for (const item of list) {
				const row = parent.createDiv({ cls: 'pdf-ink-outline-item', text: item.title || 'Untitled' });
				row.style.paddingLeft = `${8 + depth * 12}px`;
				row.addEventListener('click', () => this.host.goToDest(item));
				if (item.items?.length) render(parent, item.items, depth + 1);
			}
		};
		render(this.outlineEl, items, 0);
	}
}
