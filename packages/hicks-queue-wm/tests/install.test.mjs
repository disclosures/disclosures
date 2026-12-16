import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const uuid = 'hicks-queue-wm@matthewhendricks.net';
const legacy = 'hicks-queue-wm@previous.example';
const metadata = JSON.parse(readFileSync(new URL('../metadata.json', import.meta.url)));

test('installer detects an older active extension without changing its files or enabling anything', (t) => {
	const home = mkdtempSync(join(tmpdir(), 'hicks-migration-'));
	t.after(() => rmSync(home, { recursive: true }));
	const extensions = join(home, '.local/share/gnome-shell/extensions');
	const old = join(extensions, legacy);
	mkdirSync(old, { recursive: true });
	writeFileSync(join(old, 'metadata.json'), JSON.stringify({ ...metadata, uuid: legacy }));
	// Mock the shell and compiler. Run the installer in a disposable source tree.
	for (const name of [
		'install.sh',
		'metadata.json',
		'extension.js',
		'history.js',
		'indicator.js',
		'prefs.js',
		'stylesheet.css',
	])
		writeFileSync(join(home, name), readFileSync(new URL(`../${name}`, import.meta.url)));
	mkdirSync(join(home, 'schemas'));
	writeFileSync(join(home, 'schemas', 'test.xml'), '');
	writeFileSync(join(home, 'glib-compile-schemas'), '#!/bin/sh\ntouch "$1/gschemas.compiled"\n', {
		mode: 0o700,
	});
	writeFileSync(
		join(home, 'gnome-extensions'),
		`#!/bin/sh
echo "$*" >> "$HOME/calls"
[ "$*" = "list --enabled" ] || exit 1
[ "$ACTIVE" != offline ] || exit 1
echo "$ACTIVE"
`,
		{ mode: 0o700 },
	);
	const install = (active, command = 'install') =>
		spawnSync('bash', ['install.sh', command], {
			cwd: home,
			env: { HOME: home, PATH: `${home}:/usr/bin:/bin`, ACTIVE: active },
			encoding: 'utf8',
		});
	const blocked = install(legacy);
	assert.notEqual(blocked.status, 0);
	assert.ok(blocked.stderr.includes(`gnome-extensions disable ${legacy}`));
	assert.equal(existsSync(join(extensions, uuid)), false);
	assert.notEqual(install('offline', 'test').status, 0);
	const fresh = install('offline');
	assert.ok(fresh.stderr.includes('after signing in'));
	assert.equal(fresh.status, 0, fresh.stderr);
	assert.ok(fresh.stdout.includes(`gnome-extensions enable ${uuid}`));
	assert.equal(JSON.parse(readFileSync(join(extensions, uuid, 'metadata.json'))).uuid, uuid);
	assert.equal(metadata['settings-schema'], 'org.gnome.shell.extensions.hicks-queue-wm');
	assert.equal(install(uuid).status, 0);
	assert.equal(JSON.parse(readFileSync(join(old, 'metadata.json'))).uuid, legacy);
	assert.deepEqual(
		readFileSync(join(home, 'calls'), 'utf8').trim().split('\n'),
		Array(4).fill('list --enabled'),
	);
});
