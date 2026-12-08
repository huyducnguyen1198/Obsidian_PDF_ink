import esbuild from 'esbuild';
import { builtinModules } from 'node:module';
import process from 'node:process';

const prod = process.argv[2] === 'production';
// `npm run dev:deploy`: after every rebuild, copy the plugin into the vaults in deploy.local.json
// (an iCloud vault then carries each change to the iPad).
const deploy = process.argv.includes('--deploy');

const deployPlugin = {
	name: 'deploy-to-vaults',
	setup(build) {
		build.onEnd(async (result) => {
			if (!deploy || result.errors.length) return;
			const { deployTargets, installInto } = await import('./scripts/install-plugin.mjs');
			for (const vault of deployTargets()) {
				try {
					console.log(`[deploy] ${installInto(vault)}`);
				} catch (err) {
					console.error(`[deploy] ${err.message}`);
				}
			}
		});
	},
};

const context = await esbuild.context({
	entryPoints: ['src/main.ts'],
	bundle: true,
	external: [
		'obsidian',
		'electron',
		'@codemirror/autocomplete',
		'@codemirror/collab',
		'@codemirror/commands',
		'@codemirror/language',
		'@codemirror/lint',
		'@codemirror/search',
		'@codemirror/state',
		'@codemirror/view',
		'@lezer/common',
		'@lezer/highlight',
		'@lezer/lr',
		...builtinModules,
	],
	format: 'cjs',
	// Obsidian on iPad runs in Safari's engine; ES2020 is safe for iPadOS 15+.
	target: 'es2020',
	logLevel: 'info',
	sourcemap: prod ? false : 'inline',
	treeShaking: true,
	outfile: 'main.js',
	minify: prod,
	plugins: [deployPlugin],
});

if (prod) {
	await context.rebuild();
	process.exit(0);
} else {
	await context.watch();
}
