import { App, PluginSettingTab, Setting } from 'obsidian';
import type PdfInkPlugin from './main';
import { clonePrefs, ToolPrefs } from './prefs';

export interface PdfInkSettings {
	/** Open .pdf files with PDF Ink instead of Obsidian's viewer. */
	openPdfsByDefault: boolean;
	/** Two-finger tap = undo, three-finger tap = redo. */
	twoFingerUndo: boolean;
	prefs: ToolPrefs;
}

export function loadSettings(raw: Partial<PdfInkSettings> | null | undefined): PdfInkSettings {
	return {
		openPdfsByDefault: raw?.openPdfsByDefault ?? true,
		twoFingerUndo: raw?.twoFingerUndo ?? true,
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
				'Clicking a PDF opens it ready to write on. Turn off to keep Obsidian\'s PDF viewer as the default; ' +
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

		new Setting(containerEl)
			.setName('Finger tap gestures')
			.setDesc('Two-finger tap to undo, three-finger tap to redo. Applies to PDFs opened after the change.')
			.addToggle((t) =>
				t.setValue(this.plugin.settings.twoFingerUndo).onChange(async (value) => {
					this.plugin.settings.twoFingerUndo = value;
					await this.plugin.saveSettings();
				}),
			);

		containerEl.createEl('p', {
			cls: 'setting-item-description',
			text:
				'Your handwriting is saved automatically as editable strokes in a small text file next to each PDF ' +
				'("Lecture.pdf" → "Lecture.pdf.ink.json"). The PDF itself is never modified.',
		});
	}
}
