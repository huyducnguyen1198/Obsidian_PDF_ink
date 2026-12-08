import { App, Modal } from 'obsidian';
import { ScribblePad } from '../editor/scribble-pad';
import type PdfInkPlugin from '../main';

/** "Practise scribble to erase": try the gesture and see what PDF Ink makes of it. */
export class ScribblePadModal extends Modal {
	constructor(app: App, private readonly plugin: PdfInkPlugin) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText('Practise scribble to erase');
		this.modalEl.addClass('pdf-ink-pad-modal');
		const gestures = this.plugin.settings.gestures;
		new ScribblePad(this.contentEl, {
			sensitivity: () => gestures.scribbleSensitivity,
			setSensitivity: (s) => {
				gestures.scribbleSensitivity = s;
				this.plugin.saveSettingsSoon();
			},
			saveSample: (sample) => void this.plugin.saveScribbleSample(sample),
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
