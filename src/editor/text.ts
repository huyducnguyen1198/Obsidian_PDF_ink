import type { LinkArea, PageSlot } from './types';

/**
 * Selectable text over a PDF page, using pdf.js's TextLayer (pdf.js 4/5;
 * falls back to the older renderTextLayer API).
 */
export async function renderTextLayer(pdfjs: any, page: any, slot: PageSlot, scale: number): Promise<void> {
	removeTextLayer(slot);
	const div = slot.el.createDiv({ cls: 'textLayer pdf-ink-textlayer' });
	for (const [k, v] of [
		['--scale-factor', String(scale)],
		['--total-scale-factor', String(scale)],
		['--user-unit', '1'],
		['--scale-round-x', '1px'],
		['--scale-round-y', '1px'],
	]) {
		div.style.setProperty(k, v);
	}
	slot.textLayer = div;
	slot.textScale = scale;
	const viewport = page.getViewport({ scale });
	if (typeof pdfjs.TextLayer === 'function') {
		const layer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: div, viewport });
		await layer.render();
	} else if (typeof pdfjs.renderTextLayer === 'function') {
		const task = pdfjs.renderTextLayer({ textContentSource: page.streamTextContent(), container: div, viewport, textDivs: [] });
		await task.promise;
	}
}

export function removeTextLayer(slot: PageSlot): void {
	slot.textLayer?.remove();
	slot.textLayer = null;
	slot.textScale = 0;
}

export function textLayerSupported(pdfjs: any): boolean {
	return typeof pdfjs?.TextLayer === 'function' || typeof pdfjs?.renderTextLayer === 'function';
}

/** Link areas on a PDF page, in page units (scale 1). */
export async function loadLinks(page: any): Promise<LinkArea[]> {
	const annotations: any[] = await page.getAnnotations({ intent: 'display' });
	const vp = page.getViewport({ scale: 1 });
	const out: LinkArea[] = [];
	for (const a of annotations) {
		if (a?.subtype !== 'Link' || !Array.isArray(a.rect)) continue;
		const url = typeof a.url === 'string' ? a.url : undefined;
		if (!url && a.dest == null) continue;
		const [x1, y1, x2, y2] = vp.convertToViewportRectangle(a.rect);
		out.push({ x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2), url, dest: a.dest });
	}
	return out;
}

/** 0-based PDF page index of a destination (named or explicit), or null. */
export async function resolveDest(pdf: any, dest: unknown): Promise<number | null> {
	try {
		const explicit = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
		if (!Array.isArray(explicit) || !explicit.length) return null;
		const ref = explicit[0];
		if (typeof ref === 'number') return ref;
		if (ref && typeof ref === 'object') return await pdf.getPageIndex(ref);
	} catch {
		/* broken destination */
	}
	return null;
}

/** Only follow ordinary web/mail links. */
export function isSafeUrl(url: string): boolean {
	return /^(https?:|mailto:)/i.test(url);
}
