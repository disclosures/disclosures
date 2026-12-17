import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import * as history from '../history.js';

const source = readFileSync(new URL('../extension.js', import.meta.url), 'utf8')
	.replace(/^import [^;]*;$/gm, '')
	.replace('export default class', 'class');

function makeWindow(id, app, title) {
	const signals = new Map();
	const win = {
		minimized: false,
		above: false,
		sticky: false,
		rect: { x: 0, y: 32, width: 800, height: 600 },
		get_id: () => id,
		get_title: () => title,
		get_wm_class: () => app,
		get_wm_class_instance: () => app.toLowerCase(),
		get_gtk_application_id: () => null,
		get_user_time: () => id,
		get_window_type: () => 0,
		is_on_all_workspaces: () => win.sticky,
		is_fullscreen: () => false,
		is_above: () => win.above,
		make_above() {
			win.above = true;
		},
		unmake_above() {
			win.above = false;
		},
		stick() {
			win.sticky = true;
		},
		unstick() {
			win.sticky = false;
		},
		allows_move: () => true,
		allows_resize: () => true,
		can_minimize: () => true,
		located_on_workspace: () => true,
		get_monitor: () => 0,
		get_work_area_for_monitor: () => ({ x: 0, y: 32, width: 1440, height: 868 }),
		get_frame_rect() {
			return { ...win.rect };
		},
		move_resize_frame(_user, x, y, width, height) {
			win.rect = { x, y, width, height };
		},
		move_frame(_user, x, y) {
			win.rect.x = x;
			win.rect.y = y;
		},
		get_maximize_flags: () => 0,
		connect(key, cb) {
			const list = signals.get(key) ?? [];
			list.push(cb);
			signals.set(key, list);
			return list.length;
		},
		disconnect() {},
		minimize() {
			win.minimized = true;
			for (const cb of signals.get('notify::minimized') ?? []) cb();
		},
		unminimize() {
			win.minimized = false;
			for (const cb of signals.get('notify::minimized') ?? []) cb();
		},
		activate() {},
	};
	return win;
}

function setupAgentHarness(windows) {
	const workspace = { index: () => 0 };
	const strings = new Map([
		['named-workspaces', '[]'],
		['app-placements', '{}'],
		['saved-reference-pair', '[]'],
	]);
	let dialogCalls = 0;
	let exportedPath = null;
	const settings = {
		connect: () => 1,
		disconnect() {},
		get_boolean: () => false,
		get_int: () => 4,
		get_strv: () => [],
		get_string: (key) => strings.get(key) ?? '',
		set_string: (key, val) => strings.set(key, val),
	};

	const Extension = runInNewContext(
		`${source}\nHicksQueueExtension`,
		{
			...history,
			Extension: class {},
			Gio: {
				DBus: { session: {} },
				DBusExportedObject: {
					wrapJSObject: (_xml, impl) => ({
						export(_bus, path) {
							exportedPath = path;
						},
						unexport() {
							exportedPath = null;
						},
						impl,
					}),
				},
			},
			GLib: {
				FileTest: { IS_DIR: 1 },
				file_test: () => true,
				path_is_absolute: (p) => typeof p === 'string' && p.startsWith('/'),
				path_get_basename: (p) => p.split('/').filter(Boolean).at(-1) ?? 'ws',
				uuid_string_random: () =>
					`ws-generated-${JSON.parse(strings.get('named-workspaces')).length}`,
				Source: { remove() {} },
			},
			Main: {
				wm: { addKeybinding: () => 1, allowKeybinding() {}, removeKeybinding() {} },
				layoutManager: { addChrome() {}, removeChrome() {} },
				notify() {},
			},
			Meta: {
				GrabOp: { MOVING: 1, MOVING_UNCONSTRAINED: 1025 },
				KeyBindingFlags: { NONE: 0, IGNORE_AUTOREPEAT: 1 },
				KeyBindingAction: { NONE: 0 },
				WindowType: { NORMAL: 0 },
			},
			Shell: { ActionMode: { NORMAL: 1, POPUP: 128 } },
			St: {
				Button: class {
					connect() {}
					set_size() {}
					set_position() {}
					destroy() {}
				},
			},
			global: {
				display: {
					connect: () => 1,
					disconnect() {},
					get_focus_window: () => windows[0],
					get_current_monitor: () => 0,
				},
				workspace_manager: {
					connect: () => 1,
					disconnect() {},
					get_active_workspace: () => workspace,
					get_active_workspace_index: () => 0,
					get_workspace_by_index: () => workspace,
				},
				get_window_actors: () => windows.map((w) => ({ get_meta_window: () => w })),
				get_current_time: () => 10,
			},
		},
		{ filename: 'extension.js' },
	);

	const ext = new Extension();
	ext.getSettings = () => settings;
	ext._scheduleFocusLayout = () => {
		const layout = ext._currentLayout();
		if (layout?.lanes) ext._applyQueueLayout(layout, ext._sidebar ? 360 : 0);
	};
	ext._runWorkspaceDialog = () => {
		dialogCalls++;
	};
	ext.enable();

	const call = (req) => JSON.parse(ext.AgentCall(JSON.stringify(req)));
	return { ext, call, getDialogCalls: () => dialogCalls, getExportedPath: () => exportedPath };
}

test('D-Bus AgentCall exports interface, applies 3-lane layout, respects privacy, and checkpoints non-interactively', () => {
	const code = makeWindow(101, 'Code', 'Secret Project — VS Code');
	const term = makeWindow(102, 'gnome-terminal', 'Shell — Secret Token');
	const browser = makeWindow(103, 'Google-chrome', 'Docs — Browser');
	const todo = makeWindow(104, 'Todoist', 'Personal Tasks');
	const notes = makeWindow(105, 'Obsidian', 'Daily Notes');

	const { ext, call, getDialogCalls, getExportedPath } = setupAgentHarness([
		code,
		term,
		browser,
		todo,
		notes,
	]);

	assert.equal(getExportedPath(), '/org/gnome/Shell/Extensions/HicksQueue');

	// Default get_state omits raw window titles.
	const initial = call({ action: 'get_state' });
	assert.equal(initial.ok, true);
	assert.equal(initial.backend, 'gnome-dbus');
	assert.equal('title' in initial.windows[0], false);

	// apply_layout configures a private named workspace, split Reference, 50% ratio, and 2-item Pin Queue.
	const applied = call({
		action: 'apply_layout',
		workspaceName: 'Example App',
		folder: '/workspace/example-app',
		preset: 'Matchstick Dev',
		focusRatio: 0.5,
		splitReference: true,
		rememberForWorkspace: true,
		private: true,
		designations: [
			{ app: 'code', role: 'focus' },
			{ app: 'terminal', role: 'reference', slot: 0 },
			{ app: 'chrome', role: 'reference', slot: 1 },
			{ app: 'todoist', role: 'pinned' },
			{ app: 'obsidian', role: 'pinned' },
		],
	});
	assert.equal(applied.ok, true);
	assert.equal(applied.mode, 'queue');
	assert.equal(applied.splitReference, true);
	assert.equal(applied.focusRatio, 0.5);
	assert.equal(applied.currentWorkspace.namedWorkspace.name, 'Example App');
	assert.equal(applied.currentWorkspace.namedWorkspace.hasRememberedQueue, true);
	// First listed pin (Todoist) is active; second (Obsidian) waits in Pin Queue!
	assert.equal(applied.pinQueue.length, 2);
	assert.equal(applied.pinQueue[0].app.includes('todoist'), true);
	assert.equal(applied.pinQueue[0].active, true);
	assert.equal(applied.pinQueue[1].app.includes('obsidian'), true);
	assert.equal(applied.pinQueue[1].active, false);

	// Private workspace redacts titles even when includeTitles: true is requested!
	const privateState = call({ action: 'get_state', includeTitles: true });
	assert.equal(
		privateState.windows.every((w) => !('title' in w)),
		true,
	);

	// Non-interactive checkpoint saves note without opening Zenity dialog.
	const saved = call({
		action: 'save_layout',
		mode: 'checkpoint',
		note: 'Inspect webhook retry test',
	});
	assert.equal(saved.checkpoint.active, true);
	assert.equal(getDialogCalls(), 0);

	// manage_queue cycles Pin Queue and swaps Focus/Reference.
	const cycled = call({ action: 'manage_queue', op: 'cycle_pinned' });
	assert.equal(cycled.pinQueue[0].app.includes('obsidian'), true);
	const swapped = call({ action: 'manage_queue', op: 'swap' });
	const activeFocus = swapped.windows.find((w) => w.role === 'focus' && w.laneState === 'active');
	assert.equal(activeFocus.app.includes('terminal'), true);

	// disable() unexports D-Bus object cleanly.
	ext.disable();
	assert.equal(getExportedPath(), null);
});

test('GNOME saves without inventing presets and never falls back to an unrelated active folder', () => {
	const { ext, call } = setupAgentHarness([
		makeWindow(101, 'Code', 'Editor'),
		makeWindow(102, 'Terminal', 'Shell'),
	]);
	const a = call({ action: 'apply_layout', folder: '/one', workspaceName: 'Example' });
	assert.equal(a.currentWorkspace.namedWorkspace.preset, null);
	assert.equal(a.folderScopedWorkspaces, true);
	const b = call({ action: 'apply_layout', workspaceName: 'Missing', rememberForWorkspace: true });
	assert.equal(b.namedWorkspaces[0].queue, null);
	const c = call({ action: 'save_layout', folder: '/two', workspaceName: 'Example' });
	assert.equal(c.namedWorkspaces.length, 2);
	assert.equal(c.namedWorkspaces[1].preset, null);
	ext.disable();
});
