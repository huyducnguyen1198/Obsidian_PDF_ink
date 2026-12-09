import { App, PluginSettingTab, Setting } from 'obsidian';
import { GESTURES } from './editor/editor';
import type PdfInkPlugin from './main';
import type { PaperSize } from './notebook';
import { NewNoteMode } from './settings-data';
import type { ScribbleSensitivity } from './shapes';

export { DEFAULT_GESTURES, loadSettings } from './settings-data';
export type { NewNoteMode, PdfInkSettings } from './settings-data';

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
			.setName('Taps for the eraser')
			.setDesc('Tap this many times on one spot to erase with your next stroke. Double-tap is quicker; triple-tap is harder to trigger by accident.')
			.addDropdown((d) =>
				d
					.addOption('2', 'Double-tap (2)')
					.addOption('3', 'Triple-tap (3)')
					.setValue(String(settings.gestures.eraserTapCount))
					.onChange(async (value) => {
						settings.gestures.eraserTapCount = value === '2' ? 2 : 3;
						await save();
					}),
			);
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

		new Setting(containerEl).setName('Pens').setHeading();
		new Setting(containerEl)
			.setName('Fountain nib follows the Pencil\'s angle')
			.setDesc('Turn your hand and the thick and thin strokes turn with it, like a real nib. Off: the nib stays at 45°. (The Pencil tool always shades when you tilt it.)')
			.addToggle((t) =>
				t.setValue(settings.gestures.followPencilAngle).onChange(async (value) => {
					settings.gestures.followPencilAngle = value;
					await save();
				}),
			);

		new Setting(containerEl)
			.setName('Predict ink (less lag)')
			.setDesc('Draws a few milliseconds ahead of the Pencil so the line keeps up with the tip, like native note apps. The guess is never saved.')
			.addToggle((t) =>
				t.setValue(settings.gestures.inkPrediction).onChange(async (value) => {
					settings.gestures.inkPrediction = value;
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
