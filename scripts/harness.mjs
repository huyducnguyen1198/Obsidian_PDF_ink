// Builds the browser harness into dev/harness/out and serves it.
//   node scripts/harness.mjs          → build + serve (prints URL)
//   node scripts/harness.mjs --build  → build only
import esbuild from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

const outdir = 'dev/harness/out';
mkdirSync(outdir, { recursive: true });
copyFileSync('dev/harness/index.html', `${outdir}/index.html`);
copyFileSync('dev/harness/sample.pdf', `${outdir}/sample.pdf`);
copyFileSync('styles.css', `${outdir}/styles.css`);
copyFileSync('node_modules/pdfjs-dist/build/pdf.worker.min.mjs', `${outdir}/pdf.worker.min.mjs`);

const options = {
	entryPoints: { harness: 'dev/harness/harness.ts' },
	bundle: true,
	format: 'esm',
	target: 'es2022',
	sourcemap: 'inline',
	outdir,
	logLevel: 'warning',
};

if (process.argv.includes('--build')) {
	await esbuild.build(options);
} else {
	const ctx = await esbuild.context(options);
	await ctx.watch();
	const { hosts, port } = await ctx.serve({ servedir: outdir, port: Number(process.env.PORT ?? 8765) });
	console.log(`Harness: http://${hosts[0] ?? 'localhost'}:${port}/`);
}
