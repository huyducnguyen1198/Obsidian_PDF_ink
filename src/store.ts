import { IncompatibleInkVersionError, InkData, InkDocument, mergeInk, parseInk, serializeInk, SyncBase } from './model';

/** Minimal text-file access, so the store can run inside Obsidian or a test. */
export interface TextStorage {
	/** Returns the file's text, or null if it does not exist. */
	read(path: string): Promise<string | null>;
	write(path: string, text: string): Promise<void>;
}

export interface InkStoreCallbacks {
	/** Called when ink changed because of an edit that came from disk (another device). */
	onRemoteChange(): void;
	onError(error: unknown): void;
}

/**
 * Keeps an InkDocument in sync with its sidecar file.
 *
 * `sync()` is the only operation: read disk → merge anything that changed on
 * disk since our last sync → write if we have local edits. Calls are queued so
 * two syncs never overlap. Writing never discards strokes from either side.
 */
export class InkStore {
	/** Exact text of the file at our last successful read/write (null = no file). */
	private lastText: string | null = null;
	/** Ids at our last successful sync: the merge base. */
	private base: SyncBase = { strokes: new Set(), pages: new Set() };
	private savedRevision = 0;
	private queue: Promise<void> = Promise.resolve();
	private readOnly = false;

	constructor(
		private readonly storage: TextStorage,
		private readonly getPath: () => string,
		readonly doc: InkDocument,
		private readonly callbacks: InkStoreCallbacks,
	) {}

	/** True if there are local edits that are not on disk yet. */
	get dirty(): boolean {
		return this.doc.revision !== this.savedRevision;
	}

	get isReadOnly(): boolean {
		return this.readOnly;
	}

	/** First load. Same as sync, but also resets the "saved" marker. */
	async load(): Promise<void> {
		await this.sync();
		this.savedRevision = this.doc.revision;
	}

	sync(): Promise<void> {
		const run = this.queue.then(() => this.doSync());
		this.queue = run.catch((err) => this.callbacks.onError(err));
		return this.queue;
	}

	private async doSync(): Promise<void> {
		if (this.readOnly) return;
		const path = this.getPath();
		const disk = await this.storage.read(path);

		let diskCorrupt = false;
		if (disk !== null && disk !== this.lastText) {
			let remote: InkData | null = null;
			try {
				remote = parseInk(disk);
			} catch (err) {
				if (err instanceof IncompatibleInkVersionError) {
					this.readOnly = true;
					throw err;
				}
				diskCorrupt = true;
			}
			if (remote) {
				this.doc.replaceAll(mergeInk(this.base, this.doc.data(), remote));
				this.callbacks.onRemoteChange();
			}
		}

		const text = serializeInk(this.doc.data());
		const ids = this.doc.ids();
		const revision = this.doc.revision;

		if (text === disk) {
			this.markSynced(disk, ids, revision);
			return;
		}
		if (!this.dirty) {
			// Nothing of ours to persist. If the file only differs in formatting
			// (e.g. edited by hand, or an older format version), adopt it as the base.
			if (disk !== null && !diskCorrupt) {
				this.lastText = disk;
				this.base = ids;
			}
			return;
		}
		if (disk === null && this.doc.isEmpty()) {
			// Never create an empty ink file just because a PDF was opened.
			this.markSynced(null, ids, revision);
			return;
		}
		if (diskCorrupt && disk !== null) {
			// Keep the unreadable file instead of overwriting it.
			await this.storage.write(path.replace(/\.json$/, '') + `.corrupt-${Date.now()}.json`, disk);
		}
		await this.storage.write(path, text);
		this.markSynced(text, ids, revision);
	}

	private markSynced(text: string | null, ids: SyncBase, revision: number): void {
		this.lastText = text;
		this.base = ids;
		this.savedRevision = revision;
	}
}
