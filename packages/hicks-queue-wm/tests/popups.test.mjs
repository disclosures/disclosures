import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../extension.js', import.meta.url), 'utf8')
	.replace(/^import [^;]*;$/gm, '')
	.replace('export default class', 'class');
const schema = readFileSync(
	new URL('../schemas/org.gnome.shell.extensions.hicks-queue-wm.gschema.xml', import.meta.url),
	'utf8',
);
const defaults = schema.match(/name="ignore-classes"[^>]*>\s*<default>(.*?)<\/default>/)[1];

function windowFor(app, hints = {}) {
	return {
		get_window_type: () => 0,
		get_wm_class: () => app,
		get_wm_class_instance: () => app,
		get_gtk_application_id: () => null,
		located_on_workspace: () => true,
		get_monitor: () => 0,
		is_on_all_workspaces: () => false,
		is_fullscreen: () => false,
		allows_move: () => true,
		allows_resize: () => true,
		can_minimize: () => true,
		...hints,
	};
}

function queue(windows, active, apps = []) {
	const Extension = runInNewContext(`${source}\nHicksQueueExtension`, {
		Extension: class {},
		Gio: { AppInfo: { get_all: () => apps } },
		Meta: { WindowType: { NORMAL: 0 } },
		global: {
			display: { get_focus_window: () => active },
			workspace_manager: { get_workspace_by_index: () => ({}) },
			get_window_actors: () => windows.map((win) => ({ get_meta_window: () => win })),
		},
	});
	return Object.assign(new Extension(), {
		_ignoreClasses: JSON.parse(defaults.replaceAll("'", '"')),
		_unmanagedApps: new Set(),
		_pins: new Map(),
	});
}

test('a resizable Chrome popup leaves its parent in Focus and out of eviction danger', () => {
	const browser = windowFor('Google-chrome', { get_role: () => 'browser' });
	const popup = windowFor('Google-chrome', { get_role: () => 'pop-up' });
	const extension = queue([browser, popup], popup);
	assert.deepEqual(Array.from(extension._getWorkspaceWindows(0)), [browser]);
	extension._lastFocused = browser;
	for (const layout of [null, { monitor: 0 }]) {
		extension._currentLayout = () => layout;
		extension._onFocusChanged();
		assert.equal(extension._lastFocused, browser);
	}
});

test('dialog and utility hints override normal resize and minimize capabilities', () => {
	const extension = queue([]);
	for (const hints of [
		{ get_window_type: () => 3 },
		{ get_transient_for: () => ({}) },
		{ is_attached_dialog: () => true },
		{ is_skip_taskbar: () => true },
		{ is_override_redirect: () => true },
		{ get_role: () => 'popup' },
	]) {
		assert.equal(extension._canTile(windowFor('App', hints), { monitor: 0 }), false);
	}
});

test('regular Files, Settings and Chrome apps can tile unless explicitly ignored', () => {
	const extension = queue([]);
	for (const app of ['org.gnome.Nautilus', 'org.gnome.Settings', 'Google-chrome']) {
		const win = windowFor(app, { get_role: () => null });
		assert.equal(extension._canTile(win, { monitor: 0 }), true);
		extension._ignoreClasses.push(app);
		assert.equal(extension._canTile(win, { monitor: 0 }), false);
	}
});

function pinnable(app, hints = {}) {
	const signals = new Map();
	return windowFor(app, {
		get_title: () => app,
		get_frame_rect: () => ({ x: 0, y: 32, width: 800, height: 600 }),
		get_maximize_flags: () => 0,
		is_above() {
			return this.above;
		},
		make_above() {
			this.above = true;
		},
		unmake_above() {
			this.above = false;
		},
		stick() {
			this.sticky = true;
		},
		unstick() {
			this.sticky = false;
		},
		connect(key, callback) {
			signals.set(key, callback);
			return key;
		},
		disconnect(key) {
			signals.delete(key);
		},
		minimize() {
			this.minimized = true;
			signals.get('notify::minimized')();
		},
		unminimize() {
			this.minimized = false;
			signals.get('notify::minimized')();
		},
		close() {
			signals.get('unmanaged')();
		},
		...hints,
	});
}

function sidebar(windows, apps = []) {
	const ext = queue(windows, windows[0], apps);
	return Object.assign(ext, {
		_queues: new Map(),
		_focusLayouts: new Map(),
		_windowSignals: new Map(),
		_layoutContext: () => ({ monitor: 0 }),
		_scheduleFocusLayout() {},
		_updateIndicator() {},
	});
}

test('multiple Files pins share one sidebar and return to the queue on release', () => {
	const first = pinnable('Files');
	const second = pinnable('Files');
	const ext = sidebar([first, second]);
	ext._pinWindow(first, 'Invoices');
	ext._pinWindow(second, 'Receipts');
	assert.equal(first.minimized, true);
	assert.equal(ext._getWorkspaceWindows(0).length, 0);
	first.unminimize();
	assert.equal(ext._sidebar.name, 'Invoices');
	assert.equal(second.minimized, true);
	first.close();
	assert.equal(ext._sidebar.name, 'Receipts');
	assert.equal(second.minimized, false);
	ext._releasePin(ext._sidebar);
	assert.equal(second.sticky, false);
	assert.equal(second.above, false);
	assert.equal(ext._sidebar, null);
	assert.ok(ext._getWorkspaceWindows(0).includes(second));
});

test('explicit Calendar pin accepts only the installed shortcut, even with a popup role', () => {
	const marker = `crx_${'a'.repeat(32)}`;
	const app = {
		get_id: () => 'chrome-example-Default.desktop',
		get_name: () => 'Google Calendar',
		get_startup_wm_class: () => marker,
	};
	const browser = pinnable('Google-chrome', { get_title: app.get_name });
	const hints = { get_role: () => 'pop-up', get_wm_class_instance: () => marker };
	const dialog = pinnable('Google-chrome', { ...hints, get_transient_for: () => browser });
	const calendar = pinnable('Google-chrome', hints);
	const ext = sidebar([browser, dialog, calendar], [app]);
	assert.deepEqual(Array.from(ext._getWorkspaceWindows(0)), [browser]);
	ext._pinChromeApp('Google Calendar');
	assert.equal(ext._sidebar.win, calendar);
	assert.equal(ext._pins.size, 1);
});
