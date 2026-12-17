// Package rules n8n checks for community nodes, plus our own, enforced in lint:
//   - zero runtime dependencies; n8n-workflow only as a peer
//   - every path in the n8n block has a source file
//   - node and credential code imports only n8n-workflow, crypto and relative files
//   - no environment or filesystem access in node and credential code
//   - no em or en dashes anywhere in the package
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const problems = [];

if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
	problems.push(`package.json has runtime dependencies: ${Object.keys(pkg.dependencies).join(', ')}`);
}
const peers = Object.keys(pkg.peerDependencies ?? {});
if (peers.length !== 1 || peers[0] !== 'n8n-workflow') {
	problems.push('peerDependencies must be exactly n8n-workflow');
}
if (!pkg.keywords?.includes('n8n-community-node-package')) {
	problems.push('keywords must include n8n-community-node-package');
}
if (pkg.n8n?.n8nNodesApiVersion !== 1) problems.push('n8n.n8nNodesApiVersion must be 1');
for (const entry of [...(pkg.n8n?.credentials ?? []), ...(pkg.n8n?.nodes ?? [])]) {
	if (!entry.startsWith('dist/')) problems.push(`${entry} must point into dist/`);
	const source = entry.replace(/^dist\//, '').replace(/\.js$/, '.ts');
	if (!existsSync(join(root, source))) problems.push(`${entry} has no source file ${source}`);
	if (existsSync(join(root, 'dist')) && !existsSync(join(root, entry))) {
		problems.push(`${entry} is missing from the build output`);
	}
}

function walk(dir, out = []) {
	for (const name of readdirSync(dir)) {
		if (name === 'node_modules' || name === 'dist' || name.startsWith('.turbo')) continue;
		const path = join(dir, name);
		if (statSync(path).isDirectory()) walk(path, out);
		else out.push(path);
	}
	return out;
}

const DASHES = /[\u2013\u2014]/;
const textExts = new Set(['.ts', '.mjs', '.js', '.json', '.md', '.svg', '.yml', '.yaml']);
for (const file of walk(root)) {
	if (!textExts.has(extname(file))) continue;
	const rel = relative(root, file);
	const text = readFileSync(file, 'utf8');
	if (DASHES.test(text)) problems.push(`${rel} contains an em or en dash`);
	const isRuntime = (rel.startsWith('nodes/') || rel.startsWith('credentials/')) && rel.endsWith('.ts');
	if (!isRuntime) continue;
	for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)) {
		const spec = m[1];
		if (spec === 'n8n-workflow' || spec === 'crypto' || spec.startsWith('.')) continue;
		problems.push(`${rel} imports ${spec}; only n8n-workflow, crypto and relative files are allowed`);
	}
	if (/process\.env|\bfs\b\.|readFileSync|writeFileSync|['"]node:fs['"]|['"]fs['"]/.test(text)) {
		problems.push(`${rel} touches the environment or the filesystem`);
	}
	if (/console\./.test(text)) problems.push(`${rel} logs to the console`);
}

if (problems.length) {
	for (const p of problems) console.error(`check-package: ${p}`);
	process.exit(1);
}
console.log('check-package: ok');
