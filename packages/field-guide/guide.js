import {
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const schema = JSON.parse(readFileSync(new URL('./schema.json', import.meta.url), 'utf8'));

// Only implement the constraints used by this package's metadata schema.
function validString(value, rule) {
	return (
		typeof value === 'string' &&
		Array.from(value).length <= rule.maxLength &&
		new RegExp(rule.pattern).test(value)
	);
}

export function parseGuide(filename, source) {
	const fail = (message) => {
		throw new Error(`${filename}: ${message}`);
	};
	const parts = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source.replaceAll('\r\n', '\n'));
	if (!parts) fail('wrap the JSON header between two --- lines');
	let data;
	try {
		data = JSON.parse(parts[1]);
	} catch {
		fail('invalid JSON header');
	}
	if (!data || typeof data !== 'object' || Array.isArray(data)) fail('expected a metadata object');
	for (const key of Object.keys(data)) {
		if (!Object.hasOwn(schema.properties, key)) fail(`unknown field "${key}"`);
	}
	for (const key of schema.required) {
		const rule = schema.properties[key];
		const value = data[key];
		if (rule.type === 'array') {
			if (
				!Array.isArray(value) ||
				value.length < rule.minItems ||
				value.length > rule.maxItems ||
				new Set(value).size !== value.length ||
				!value.every((item) => validString(item, rule.items))
			)
				fail(`${key} must contain ${rule.minItems}–${rule.maxItems} unique lowercase slugs`);
		} else if (!validString(value, rule)) {
			fail(`invalid ${key} (max ${rule.maxLength} characters). ${rule.description}`);
		}
	}
	if (`${data.id}.md` !== filename) fail('id must match the filename without .md');
	const body = parts[2].replace(/^(?:[ \t]*\n)+/, '').trimEnd();
	if (!body) fail('add a Markdown body below the header');
	return { entry: { ...data, path: filename }, body: `${body}\n` };
}

function files(dir) {
	return readdirSync(dir, { withFileTypes: true })
		.filter((file) => file.isFile() && file.name.endsWith('.md'))
		.map((file) => file.name)
		.sort();
}

function load(dir, filename) {
	return parseGuide(filename, readFileSync(join(dir, filename), 'utf8'));
}

export function readGuides(dir) {
	const entries = files(dir);
	if (entries.length === 0) throw new Error('expected at least one Markdown guide');
	return entries.map((file) => load(dir, file));
}

export function show(dir, id) {
	// Resolve against the directory listing. An argument is never used as a filesystem path.
	const file = files(dir).find((name) => name === `${id}.md`);
	if (!file) throw new Error('unknown guide ID. Run list to find an available ID.');
	return load(dir, file).body;
}

export function build(dir, output) {
	const guides = readGuides(dir);
	const index = join(output, 'index.json');
	const previous = existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')) : [];
	mkdirSync(output, { recursive: true });
	for (const { entry, body } of guides) writeFileSync(join(output, entry.path), body);
	// Retired guides must also disappear from the static site. Only remove files
	// listed in the prior build, using names from the actual output directory.
	const retired = new Set(previous.map((entry) => entry.path));
	for (const { entry } of guides) retired.delete(entry.path);
	for (const file of files(output)) {
		if (retired.has(file)) unlinkSync(join(output, file));
	}
	const entries = guides.map((guide) => guide.entry);
	writeFileSync(index, `${JSON.stringify(entries, null, 2)}\n`);
	return entries.length;
}
