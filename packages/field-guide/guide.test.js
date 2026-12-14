import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmdirSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, parseGuide } from './guide.js';

const metadata = {
	id: 'review',
	title: 'Review a replay',
	summary: 'Compare your notes with a replay.',
	tags: ['focus'],
};
const source = (data = metadata, body = '# Review\n\nPick a chart.') =>
	['---', JSON.stringify(data, null, 2), '---', '', body].join('\n');
const cli = (...args) =>
	spawnSync(process.execPath, [fileURLToPath(new URL('cli.js', import.meta.url)), ...args], {
		cwd: tmpdir(),
		encoding: 'utf8',
	});

test('header ends at the first delimiter, leaving further Markdown rules intact', () => {
	const text = source(metadata, 'Step one.\n\n---\n\nStep two.').replaceAll('\n', '\r\n');
	const { entry, body } = parseGuide('review.md', text);
	assert.deepEqual(entry, { ...metadata, path: 'review.md' });
	assert.equal(body, 'Step one.\n\n---\n\nStep two.\n');
});

test('the contributor example can be copied directly into a new guide', () => {
	const readme = readFileSync(new URL('./README.md', import.meta.url), 'utf8');
	const sample = readme.split('```md\n')[1].split('```')[0];
	assert.equal(parseGuide('compare-notes.md', sample).entry.id, 'compare-notes');
});

test('errors point to the offending file and field', () => {
	for (const [input, error] of [
		['Missing header', /header/],
		['---\n{\n---\nBody', /JSON/],
		[source([]), /object/],
		[source({ ...metadata, unknown: 'x' }), /unknown/],
		[source({ ...metadata, id: 'another' }), /filename/],
		[source({ ...metadata, id: '../x' }), /id/],
		[source({ ...metadata, title: '   ' }), /title/],
		[source({ ...metadata, summary: undefined }), /summary/],
		[source({ ...metadata, summary: 'a'.repeat(181) }), /summary/],
		[source({ ...metadata, tags: ['focus', 'focus'] }), /tags/],
		[source({ ...metadata, tags: ['bad tag'] }), /tags/],
		[source({ ...metadata, tags: [] }), /tags/],
		[source(metadata, '   '), /body/],
	]) {
		assert.throws(
			() => parseGuide('review.md', input),
			(err) => err.message.startsWith('review.md') && error.test(err.message),
		);
	}
});

test('list returns metadata and show retrieves only the matching body', () => {
	assert.equal(cli('check').status, 0);
	const listing = cli('list', 'KEYBOARD');
	assert.equal(listing.status, 0);
	const results = JSON.parse(listing.stdout);
	const match = results.find((row) => row.id === 'accessible-disclosure');
	assert.ok(match);
	assert.deepEqual(Object.keys(match).sort(), ['id', 'path', 'summary', 'tags', 'title']);
	assert.ok(!results.some((row) => row.id === 'focus-workspace'));
	const guide = cli('show', match.id);
	assert.equal(guide.status, 0);
	assert.match(guide.stdout, /<details>/);
	assert.doesNotMatch(guide.stdout, /"tags"|replay/);
	assert.deepEqual(JSON.parse(cli('list', 'no-matching-tag').stdout), []);
});

test('reject missing IDs, unexpected arguments and file paths', () => {
	for (const args of [
		['show'],
		['show', 'unknown'],
		['show', '../../README'],
		['show', 'review', 'other'],
		['other'],
	]) {
		const result = cli(...args);
		assert.equal(result.status, 1);
		assert.equal(result.stdout, '');
		assert.ok(result.stderr.includes('field-guide'));
	}
});

test('static build validates before writing, sorts the index and drops retired guides', (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'field-guide-'));
	const output = join(dir, 'dist');
	t.after(() => {
		for (const folder of [output, dir]) {
			for (const file of readdirSync(folder)) unlinkSync(join(folder, file));
			rmdirSync(folder);
		}
	});
	const read = (name) => readFileSync(join(output, name), 'utf8');
	writeFileSync(join(dir, 'review.md'), source());
	writeFileSync(
		join(dir, 'alpha.md'),
		source({ ...metadata, id: 'alpha' }, 'Only the first task.'),
	);
	build(dir, output);
	const index = read('index.json');
	assert.deepEqual(
		JSON.parse(index).map((row) => row.path),
		['alpha.md', 'review.md'],
	);
	assert.doesNotMatch(index, /Only the first task/);
	assert.equal(read('alpha.md'), 'Only the first task.\n');
	writeFileSync(join(dir, 'alpha.md'), 'broken');
	assert.throws(() => build(dir, output), /alpha.md/);
	assert.equal(read('index.json'), index);
	unlinkSync(join(dir, 'alpha.md'));
	build(dir, output);
	assert.equal(readdirSync(output).includes('alpha.md'), false);
});
