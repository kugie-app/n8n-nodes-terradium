// Copies the icons and codex files that tsc does not emit into dist, keeping
// their paths, the way `n8n-node build` does.
import { cpSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const exts = new Set(['.svg', '.png', '.json']);

function walk(dir) {
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) walk(path);
		else if (exts.has(extname(name))) {
			const target = join(dist, relative(root, path));
			mkdirSync(dirname(target), { recursive: true });
			cpSync(path, target);
		}
	}
}

for (const dir of ['credentials', 'nodes', 'icons']) walk(join(root, dir));
