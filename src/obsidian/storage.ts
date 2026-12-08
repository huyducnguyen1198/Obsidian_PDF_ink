import { App, TFile } from 'obsidian';
import type { TextStorage } from '../store';

/** Reads/writes sidecar files through the vault, so sync and file events work normally. */
export class VaultTextStorage implements TextStorage {
	constructor(private readonly app: App) {}

	async read(path: string): Promise<string | null> {
		const file = this.app.vault.getFileByPath(path);
		if (file) return this.app.vault.read(file);
		// Not indexed yet (e.g. just arrived from sync) but may already be on disk.
		if (await this.app.vault.adapter.exists(path)) return this.app.vault.adapter.read(path);
		return null;
	}

	async write(path: string, text: string): Promise<void> {
		const file = this.app.vault.getFileByPath(path);
		if (file instanceof TFile) {
			await this.app.vault.modify(file, text);
			return;
		}
		try {
			await this.app.vault.create(path, text);
		} catch {
			// Exists on disk but not in the index yet.
			await this.app.vault.adapter.write(path, text);
		}
	}
}
