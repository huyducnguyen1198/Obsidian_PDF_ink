import { App, PluginSettingTab, Setting } from 'obsidian';
import { EditorSettings, GESTURES } from './editor/editor';
import type PdfInkPlugin from './main';
import { clonePrefs, ToolPrefs } from './prefs';

export interface PdfInkSettings {
	/** Open .pdf files with PDF Ink instead of Obsidian's viewer. */
	openPdfsByDefault: boolean;
	/** Finger and Pencil gestures (also switchable from the toolbar's ✋ button). */
	gestures: EditorSettings;
	prefs: ToolPrefs;
}

export const DEFAULT_GESTURES: EditorSettings = {
	twoFingerUndo: true,
	fingerTapToggle: false,
	holdPalette: true,
	holdShapes: true,
	scribbleErase: true,
};

export function loadSettings(raw: (Partial<PdfInkSettings> & { twoFingerUndo?: boolean }) | null | undefined): PdfInkSettings {
	const gestures: EditorSettings = { ...DEFAULT_GESTURES, ...(raw?.gestures ?? {}) };
	// v0.1 stored this one at the top level.
	if (typeof raw?.twoFingerUndo === 'boolean' && raw.gestures?.twoFingerUndo === undefined) gestures.twoFingerUndo = raw.twoFingerUndo;
	return {
		openPdfsByDefault: raw?.openPdfsByDefault ?? true,
		gestures,
		prefs: clonePrefs(raw?.prefs),
	};
}

export class PdfInkSettingTab extends PluginSettingTab {
	constructor(app: App, private readonly plugin: PdfInkPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName('Open PDFs with PDF Ink')
			.setDesc(
				'Tapping a PDF opens it ready to write on. Turn off to keep Obsidian\'s PDF viewer as the default; ' +
					'you can still use "Write on PDF" from the file menu.',
			)
			.addToggle((t) =>
				t.setValue(this.plugin.settings.openPdfsByDefault).onChange(async (value) => {
					this.plugin.settings.openPdfsByDefault = value;
					if (value) this.plugin.claimPdfExtension();
					else this.plugin.releasePdfExtension();
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl).setName('Gestures').setHeading();
		containerEl.createEl('p', {
			cls: 'setting-item-description',
			text: 'You can also switch these on and off from the ✋ button on the PDF toolbar.',
		});
		for (const g of GESTURES) {
			new Setting(containerEl)
				.setName(g.label)
				.setDesc(g.desc)
				.addToggle((t) =>
					t.setValue(this.plugin.settings.gestures[g.key]).onChange(async (value) => {
						this.plugin.settings.gestures[g.key] = value;
						await this.plugin.saveSettings();
					}),
				);
		}

		containerEl.createEl('p', {
			cls: 'setting-item-description',
			text:
				'Your handwriting is saved automatically as editable strokes in a small text file next to each PDF ' +
				'("Lecture.pdf" → "Lecture.pdf.ink.json"). The PDF itself is never modified.',
		});
	}
}
