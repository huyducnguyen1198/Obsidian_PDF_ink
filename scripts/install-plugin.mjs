// Copies the built plugin (main.js, manifest.json, styles.css) into one or more vaults.
//
//   npm run deploy                                  build, then install into the vaults in deploy.local.json
//   npm run install-plugin -- "/path/to/My Vault"   install into the given vault(s)
//
// deploy.local.json (git-ignored, machine-specific):
//   { "vaults": ["/Users/me/Library/Mobile Documents/iCloud~md~obsidian/Documents/My Vault"] }
// A vault inside iCloud Drive/Obsidian syncs to the iPad automatically.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const FILES = ['main.js', 'manifest.json', 'styles.css'];
const CONFIG = 'deploy.local.json';

export function deployTargets(args = []) {
	if (args.length) return args;
	if (!existsSync(CONFIG)) return [];
	const config = JSON.parse(readFileSync(CONFIG, 'utf8'));
	return Array.isArray(config.vaults) ? config.vaults : [];
}

export function installInto(vault) {
	const root = resolve(vault);
	if (!existsSync(join(root, '.obsidian'))) throw new Error(`Not an Obsidian vault (no .obsidian folder): ${root}`);
	const id = JSON.parse(readFileSync('manifest.json', 'utf8')).id;
	const dest = join(root, '.obsidian', 'plugins', id);
	mkdirSync(dest, { recursive: true });
	for (const f of FILES) copyFileSync(f, join(dest, f));
	return dest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const targets = deployTargets(process.argv.slice(2));
	if (!targets.length) {
		console.error(`No vault given. Pass a path, or list vaults in ${CONFIG}:\n  { "vaults": ["/path/to/My Vault"] }`);
		process.exit(1);
	}
	if (!existsSync('main.js')) {
		console.error('main.js not found — run `npm run build` first (or use `npm run deploy`).');
		process.exit(1);
	}
	let failed = false;
	for (const vault of targets) {
		try {
			console.log(`Installed PDF Ink → ${installInto(vault)}`);
		} catch (err) {
			console.error(`✗ ${err.message}`);
			failed = true;
		}
	}
	console.log('\nFirst time: Settings → Community plugins → enable "PDF Ink".');
	console.log('Updating: close and reopen Obsidian (or toggle PDF Ink off and on) to load the new version.');
	process.exit(failed ? 1 : 0);
}
