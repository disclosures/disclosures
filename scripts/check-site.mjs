import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = 'dist';
const origin = 'http://localhost';
// The site is served under this path on GitHub Pages; dist/ holds it at its root.
const base = '/disclosures';
const files = readdirSync(root, { recursive: true });
const pages = files.filter((path) => path.endsWith('.html'));
const missing = new Set();

function check(path, link) {
	const url = new URL(link, `${origin}/${path}`);
	if (url.origin !== origin) return;
	let pathname = decodeURIComponent(url.pathname);
	if (pathname === base || pathname.startsWith(`${base}/`)) pathname = pathname.slice(base.length) || '/';
	let target = join(root, pathname);
	if (existsSync(target) && statSync(target).isDirectory()) target = join(target, 'index.html');
	if (!existsSync(target)) missing.add(`${path} → ${link}`);
}
for (const path of pages) {
	const html = readFileSync(join(root, path), 'utf8');
	for (const [, link] of html.matchAll(/<(?:a|script|link|img)\s[^>]*?\b(?:href|src)="([^"]+)"/g)) {
		check(path, link);
	}
}
for (const path of [
	'workspace/index.js',
	'space.woff2',
	'docs/',
	'field-guide/schema.json',
	'hicks-queue-source.zip',
]) {
	check('index.html', path);
}
const index = JSON.parse(readFileSync(join(root, 'field-guide/index.json'), 'utf8'));
assert(index.length > 0);
for (const item of index) {
	assert(!('body' in item));
	assert.equal(item.path, `${item.id}.md`);
	check('field-guide/index.json', item.path);
}
assert.deepEqual([...missing], []);
console.log(`Checked local links across ${pages.length} pages and ${index.length} field guides.`);
