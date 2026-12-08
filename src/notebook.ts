import { concatTransformationMatrix, PDFDocument, popGraphicsState, pushGraphicsState } from 'pdf-lib';
import { templateOps } from './export';
import type { PageTemplate } from './model';

export type PaperSize = 'A4' | 'Letter';

export const PAPER_SIZES: Record<PaperSize, [number, number]> = {
	A4: [595.28, 841.89],
	Letter: [612, 792],
};

/** A one-page PDF to write on (more pages are added from the ⊕ menu or "Add page"). */
export async function createNotebookPdf(template: PageTemplate, size: PaperSize): Promise<Uint8Array> {
	const [w, h] = PAPER_SIZES[size];
	const doc = await PDFDocument.create();
	doc.setTitle('Notebook');
	doc.setCreator('PDF Ink for Obsidian');
	const page = doc.addPage([w, h]);
	if (template !== 'blank') {
		page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, -1, 0, h), ...templateOps(template, w, h), popGraphicsState());
	}
	return doc.save();
}
