// Writes a small multi-page PDF for testing: A4 portrait pages + one landscape
// page, an outline (table of contents), a web link and a link to page 2.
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
const reserve = () => add(null);
const set = (n, body) => (objects[n - 1] = body);

const catalog = reserve();
const pagesObj = reserve();
const outlines = reserve();
const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
const pageIds = pages.map(() => reserve());

pages.forEach((p, i) => {
	let s = `BT /F1 24 Tf 56 ${p.h - 70} Td (${p.title}) Tj ET\n`;
	s += `BT /F1 11 Tf 56 ${p.h - 100} Td (The quick brown fox jumps over the lazy dog. Write between the lines.) Tj ET\n`;
	let annots = '';
	if (i === 0) {
		s += `BT /F1 11 Tf 0 0 0.8 rg 56 ${p.h - 118} Td (Open example.com) Tj ET\n`;
		s += `BT /F1 11 Tf 0 0 0.8 rg 200 ${p.h - 118} Td (Go to page 2) Tj ET\n`;
		const web = add(`<< /Type /Annot /Subtype /Link /Rect [54 ${p.h - 122} 150 ${p.h - 106}] /Border [0 0 0] /A << /S /URI /URI (https://example.com/) >> >>`);
		const goTo = add(`<< /Type /Annot /Subtype /Link /Rect [198 ${p.h - 122} 270 ${p.h - 106}] /Border [0 0 0] /Dest [${pageIds[1]} 0 R /XYZ 0 ${pages[1].h} 0] >>`);
		annots = ` /Annots [${web} 0 R ${goTo} 0 R]`;
	}
	s += '0.75 0.82 0.95 RG 0.6 w\n';
	for (let y = p.h - 140; y > 50; y -= 28) s += `56 ${y} m ${p.w - 56} ${y} l S\n`;
	const content = add(`<< /Length ${s.length} >>\nstream\n${s}endstream`);
	set(pageIds[i], `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${p.w} ${p.h}] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R${annots} >>`);
});

// Outline: Introduction → p1, Exercises → p2, Slides → p3
const titles = [['Introduction', 0], ['Exercises', 1], ['Slides', 2]];
const items = titles.map(() => reserve());
titles.forEach(([title, page], i) => {
	const prev = i > 0 ? ` /Prev ${items[i - 1]} 0 R` : '';
	const next = i < titles.length - 1 ? ` /Next ${items[i + 1]} 0 R` : '';
	set(items[i], `<< /Title (${title}) /Parent ${outlines} 0 R${prev}${next} /Dest [${pageIds[page]} 0 R /Fit] >>`);
});
set(outlines, `<< /Type /Outlines /First ${items[0]} 0 R /Last ${items[items.length - 1]} 0 R /Count ${items.length} >>`);
set(catalog, `<< /Type /Catalog /Pages ${pagesObj} 0 R /Outlines ${outlines} 0 R >>`);
set(pagesObj, `<< /Type /Pages /Kids [${pageIds.map((k) => `${k} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);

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
