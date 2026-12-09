import { addIcon } from 'obsidian';

/**
 * A wooden pencil, so the Pencil tool doesn't look like the pen (Lucide's pencil and
 * pen icons are near twins). Drawn flat and turned 45°: a body, a sharpened cone, a
 * graphite point and the metal band, in Lucide's round-line style (100×100 box).
 */
const PENCIL = `<g transform="rotate(-45 50 50)" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" style="stroke-width:7.5px">
<path d="M28 38H91a5 5 0 0 1 5 5V57a5 5 0 0 1-5 5H28L4 50Z"/>
<path d="M28 38V62"/>
<path d="M81 38V62"/>
<path d="M4 50L13 45.5V54.5Z" fill="currentColor"/>
</g>`;

export const ICON_IDS = { pencil: 'pdf-ink-pencil' } as const;

export function registerIcons(): void {
	addIcon(ICON_IDS.pencil, PENCIL);
}
