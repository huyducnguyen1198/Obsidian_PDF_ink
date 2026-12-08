import { App, PluginSettingTab, Setting } from 'obsidian';
import { EditorSettings, GESTURES } from './editor/editor';
import type PdfInkPlugin from './main';
import type { PaperSize } from './notebook';
import { clonePrefs, ToolPrefs } from './prefs';
import type { ScribbleSensitivity } from './shapes';

export type NewNoteMode = 'tablet' | 'always' | 'never';

export interface PdfInkSettings {
	/** Open .pdf files with PDF Ink instead of Obsidian's viewer. */
	openPdfsByDefault: boolean;
	/** When Obsidian's "New note" makes a PDF notebook instead of a Markdown note. */
	newNoteCreatesNotebook: NewNoteMode;
	notebookSize: PaperSize;
	/** Gestures, follow palette and title bar (also switchable from the toolbar). */
	gestures: EditorSettings;
	prefs: ToolPrefs;
}

export const DEFAULT_GESTURES: EditorSettings = {
	twoFingerUndo: true,
	fingerTapToggle: false,
	holdPalette: true,
	tripleTapEraser: true,
	holdShapes: true,
	scribbleErase: true,
	scribbleSensitivity: 'normal',
	followPalette: false,
	followSide: 'left',
	followDistance: 120,
	followTop: 4,
	followBottom: 96,
	hideTitleBar: true,
};

export function loadSettings(raw: (Partial<PdfInkSettings> & { twoFingerUndo?: boolean }) | null | undefined): PdfInkSettings {
	const gestures: EditorSettings = { ...DEFAULT_GESTURES, ...(raw?.gestures ?? {}) };
	// v0.1 stored this one at the top level.
	if (typeof raw?.twoFingerUndo === 'boolean' && raw.gestures?.twoFingerUndo === undefined) gestures.twoFingerUndo = raw.twoFingerUndo;
	if (!['easy', 'normal', 'strict'].includes(gestures.scribbleSensitivity)) gestures.scribbleSensitivity = 'normal';
	return {
		openPdfsByDefault: raw?.openPdfsByDefault ?? true,
		newNoteCreatesNotebook: raw?.newNoteCreatesNotebook === 'always' || raw?.newNoteCreatesNotebook === 'never' ? raw.newNoteCreatesNotebook : 'tablet',
		notebookSize: raw?.notebookSize === 'Letter' ? 'Letter' : 'A4',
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
		const settings = this.plugin.settings;
		const save = () => this.plugin.saveSettings();
		containerEl.empty();

		new Setting(containerEl)
			.setName('Open PDFs with PDF Ink')
			.setDesc(
				'Tapping a PDF opens it ready to write on. Turn off to keep Obsidian\'s PDF viewer as the default; ' +
					'you can still use "Write on PDF" from the file menu.',
			)
			.addToggle((t) =>
				t.setValue(settings.openPdfsByDefault).onChange(async (value) => {
					settings.openPdfsByDefault = value;
					if (value) this.plugin.claimPdfExtension();
					else this.plugin.releasePdfExtension();
					await save();
				}),
			);

		new Setting(containerEl).setName('New notebooks').setHeading();
		new Setting(containerEl)
			.setName('"New note" creates a PDF notebook')
			.setDesc('A blank page to write on, saved as a PDF in your new-note folder. "New Markdown note" stays in the command palette and on the new-tab page.')
			.addDropdown((d) =>
				d
					.addOption('tablet', 'On iPad (and tablets)')
					.addOption('always', 'Everywhere')
					.addOption('never', 'Never')
					.setValue(settings.newNoteCreatesNotebook)
					.onChange(async (value) => {
						settings.newNoteCreatesNotebook = value as NewNoteMode;
						await save();
					}),
			);
		new Setting(containerEl)
			.setName('Notebook paper size')
			.setDesc('The paper style (blank, lined, grid, dotted) follows the last one you picked when adding a page.')
			.addDropdown((d) =>
				d
					.addOption('A4', 'A4')
					.addOption('Letter', 'US Letter')
					.setValue(settings.notebookSize)
					.onChange(async (value) => {
						settings.notebookSize = value as PaperSize;
						await save();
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
					t.setValue(settings.gestures[g.key]).onChange(async (value) => {
						settings.gestures[g.key] = value;
						await save();
					}),
				);
		}
		new Setting(containerEl)
			.setName('Scribble sensitivity')
			.setDesc('Easy needs fewer back-and-forth strokes. Try it in the practice pad.')
			.addDropdown((d) =>
				d
					.addOption('easy', 'Easy')
					.addOption('normal', 'Normal')
					.addOption('strict', 'Strict')
					.setValue(settings.gestures.scribbleSensitivity)
					.onChange(async (value) => {
						settings.gestures.scribbleSensitivity = value as ScribbleSensitivity;
						await save();
					}),
			)
			.addButton((b) => b.setButtonText('Practise…').onClick(() => this.plugin.openScribblePad()));

		new Setting(containerEl).setName('Follow palette').setHeading();
		new Setting(containerEl)
			.setName('Show the follow palette')
			.setDesc('A tool strip on the edge of the page that moves up and down with your pen. Also on the toolbar (↕).')
			.addToggle((t) =>
				t.setValue(settings.gestures.followPalette).onChange(async (value) => {
					settings.gestures.followPalette = value;
					await save();
				}),
			);
		new Setting(containerEl).setName('Side').addDropdown((d) =>
			d
				.addOption('left', 'Left edge')
				.addOption('right', 'Right edge')
				.setValue(settings.gestures.followSide)
				.onChange(async (value) => {
					settings.gestures.followSide = value as 'left' | 'right';
					await save();
				}),
		);
		new Setting(containerEl)
			.setName('Starts moving when the pen is this far away')
			.setDesc('In pixels. Smaller = follows more closely; larger = moves less often.')
			.addSlider((s) =>
				s
					.setLimits(20, 400, 10)
					.setValue(settings.gestures.followDistance)
					.setDynamicTooltip()
					.onChange(async (v) => {
						settings.gestures.followDistance = v;
						await save();
					}),
			);
		new Setting(containerEl)
			.setName('Stops at (top / bottom)')
			.setDesc('How high and how low it may go, in % of the page area.')
			.addSlider((s) =>
				s
					.setLimits(0, 60, 1)
					.setValue(settings.gestures.followTop)
					.setDynamicTooltip()
					.onChange(async (v) => {
						settings.gestures.followTop = v;
						await save();
					}),
			)
			.addSlider((s) =>
				s
					.setLimits(40, 100, 1)
					.setValue(settings.gestures.followBottom)
					.setDynamicTooltip()
					.onChange(async (v) => {
						settings.gestures.followBottom = v;
						await save();
					}),
			);

		new Setting(containerEl).setName('Display').setHeading();
		new Setting(containerEl)
			.setName('Hide the title bar')
			.setDesc('Hides the bar with the file name and ← → above PDF Ink, for more room to write. "Open in Obsidian\'s viewer" and "Export" move to the ⋯ button on the toolbar.')
			.addToggle((t) =>
				t.setValue(settings.gestures.hideTitleBar).onChange(async (value) => {
					settings.gestures.hideTitleBar = value;
					this.plugin.applyTitleBarSetting();
					await save();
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
