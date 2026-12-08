// Writes a small multi-page PDF (A4 portrait pages + one landscape page) for testing.
import { writeFileSync } from 'node:fs';

const out = process.argv[2] ?? 'dev/harness/sample.pdf';
const pages = [
	{ w: 595, h: 842, title: 'Page 1 - Lecture notes' },
	{ w: 595, h: 842, title: 'Page 2 - Exercises' },
	{ w: 842, h: 595, title: 'Page 3 - Landscape slide' },
	{ w: 595, h: 842, title: 'Page 4 - Summary' },
];

const objects = [];
const add = (body) => (objects.push(body), objects.length);
const catalog = add(null);
const pagesObj = add(null);
const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
const kids = [];
for (const p of pages) {
	let s = `BT /F1 24 Tf 56 ${p.h - 70} Td (${p.title}) Tj ET\n`;
	s += `BT /F1 11 Tf 56 ${p.h - 100} Td (The quick brown fox jumps over the lazy dog. Write between the lines.) Tj ET\n`;
	s += '0.75 0.82 0.95 RG 0.6 w\n';
	for (let y = p.h - 130; y > 50; y -= 28) s += `56 ${y} m ${p.w - 56} ${y} l S\n`;
	const content = add(`<< /Length ${s.length} >>\nstream\n${s}endstream`);
	kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${p.w} ${p.h}] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
}
objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

let pdf = '%PDF-1.4\n';
const offsets = [];
objects.forEach((body, i) => {
	offsets.push(pdf.length);
	pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
});
const xref = pdf.length;
pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
for (const o of offsets) pdf += `${String(o).padStart(10, '0')} 00000 n \n`;
pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
writeFileSync(out, pdf, 'latin1');
console.log('wrote', out);
