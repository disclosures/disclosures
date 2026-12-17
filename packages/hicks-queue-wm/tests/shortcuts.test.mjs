import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import * as history from '../history.js';

// Run the extension itself with Shell imports supplied by a fresh context per test.
// Keep line numbers intact for failures in extension.js.
const source = readFileSync(new URL('../extension.js', import.meta.url), 'utf8')
	.replace(/^import [^;]*;$/gm, '')
	.replace('export default class', 'class');
const ActionMode = { NORMAL: 1, POPUP: 128 };
const shortcuts = {
	'queue-set-focus': 'f',
	'queue-set-reference': 'r',
	'queue-save-place': 'b',
	'queue-peek': 'p',
};

function start({ unavailable } = {}) {
	const signals = { connect: () => 1, disconnect() {} };
	const settings = {
		...signals,
		get_boolean: () => false, // Keep the top-bar menu hidden.
		get_int: () => 4,
		get_strv: (key) => (shortcuts[key] ? [`<Super><Shift>${shortcuts[key]}`] : []),
	};
	const handlers = new Map();
	const modes = new Map();
	const added = [];
	const removed = [];
	const messages = [];
	const wm = {
		addKeybinding(key, schema, _flags, mode, callback) {
			assert.equal(schema, settings);
			assert.equal(mode, ActionMode.NORMAL);
			added.push(key);
			if (key === unavailable) return 0;
			handlers.set(key, callback);
			modes.set(key, mode);
			return added.length;
		},
		allowKeybinding(key, mode) {
			modes.set(key, mode);
		},
		removeKeybinding(key) {
			modes.delete(key);
			removed.push(key);
			handlers.delete(key);
		},
	};

	const workspace = { index: () => 0 };
	const terminal = () => ({
		...signals,
		get_user_time: () => 1,
		get_window_type: () => 0,
		get_wm_class: () => 'Terminal',
		get_title: () => 'Terminal',
		get_wm_class_instance: () => 'terminal',
		get_gtk_application_id: () => null,
		is_on_all_workspaces: () => false,
		is_fullscreen: () => false,
		allows_move: () => true,
		allows_resize: () => true,
		can_minimize: () => true,
		located_on_workspace: (ws) => ws === workspace,
		get_monitor: () => 0,
		get_frame_rect: () => ({ x: 0, y: 0, width: 640, height: 480 }),
		get_maximize_flags: () => 0,
		activate() {},
	});
	const active = terminal();
	const other = terminal();
	const Extension = runInNewContext(
		`${source}\nHicksQueueExtension`,
		{
			...history,
			Extension: class {},
			Main: { wm, notify: (_title, message) => messages.push(message) },
			Meta: {
				KeyBindingFlags: { NONE: 0 },
				KeyBindingAction: { NONE: 0 },
				WindowType: { NORMAL: 0 },
			},
			Shell: { ActionMode },
			global: {
				display: { ...signals, get_focus_window: () => active },
				workspace_manager: {
					...signals,
					get_active_workspace: () => workspace,
					get_active_workspace_index: () => 0,
				},
				get_current_time: () => 1,
			},
		},
		{ filename: 'extension.js' },
	);
	const extension = new Extension();
	extension.getSettings = () => settings;
	extension._scheduleFocusLayout = () => {};
	extension._getWorkspaceWindows = () => [other, active];
	extension.enable();

	function press(key) {
		assert.ok(handlers.has(key), `${key} must be registered before starting a layout`);
		handlers.get(key)();
	}
	return { extension, active, other, handlers, added, removed, messages, press, modes };
}

test('a hidden menu and layout changes do not affect shortcut ownership', () => {
	const { extension, handlers, added, removed } = start();
	const keys = Object.keys(shortcuts).sort();
	assert.deepEqual([...handlers.keys()].sort(), keys);
	extension._syncQueueBindings(true);
	extension._toggleQueueLayout();
	extension._toggleQueueLayout();
	assert.deepEqual(added.sort(), keys);
	assert.deepEqual(removed, []);
	extension.disable();
	assert.deepEqual(removed.sort(), keys);
	assert.equal(handlers.size, 0);
	extension.enable();
	assert.deepEqual([...handlers.keys()].sort(), keys);
});

test('only registered shortcuts are enabled in popup mode while the Queue menu is open', () => {
	const { extension, modes } = start({ unavailable: 'queue-set-reference' });
	const keys = ['queue-set-focus', 'queue-save-place', 'queue-peek'];
	extension._shortcutMenuChanged(true);
	assert.deepEqual(modes, new Map(keys.map((key) => [key, ActionMode.NORMAL | ActionMode.POPUP])));
	extension._shortcutMenuChanged(false);
	assert.deepEqual(modes, new Map(keys.map((key) => [key, ActionMode.NORMAL])));
});

test('a failed grab is identified and leaves other shortcuts usable', () => {
	const { extension, active, press, removed } = start({ unavailable: 'queue-set-reference' });
	assert.match(extension._shortcutLabel('queue-set-reference'), /unavailable/i);
	assert.equal(extension._shortcutLabel('queue-set-focus'), 'Super ⇧ F');
	press('queue-set-focus');
	assert.equal(extension._currentLayout().lanes.focus.slots[0], active);
	extension.disable();
	assert.deepEqual(removed.sort(), ['queue-peek', 'queue-save-place', 'queue-set-focus']);
});

for (const lane of ['focus', 'reference']) {
	for (const mode of ['FIFO', 'Focus Layout']) {
		test(`move to ${lane} keeps the selected terminal when leaving ${mode}`, () => {
			const { extension, active, other, press } = start();
			if (mode === 'Focus Layout') {
				extension._toggleFocusLayout();
				extension._currentLayout().main = other;
			}
			press(`queue-set-${lane}`);
			const layout = extension._currentLayout();
			assert.equal(layout.lanes[lane].slots[0], active);
			press(lane === 'focus' ? 'queue-set-reference' : 'queue-set-focus');
			assert.equal(extension._currentLayout(), layout);
			assert.equal(layout.lanes[lane].slots.includes(active), false);
		});
	}
}

test('move shortcuts leave the layout alone when the active window cannot be tiled', () => {
	const { extension, active, press, messages } = start();
	active.is_fullscreen = () => true;
	press('queue-set-reference');
	assert.ok(!extension._currentLayout());
	assert.equal(messages.length, 1);
});

test('save enters Queue Layout and captures a place without a menu', () => {
	const { extension, press } = start();
	extension._runWorkspaceDialog = (_args, save) => save('Continue here');
	press('queue-save-place');
	assert.equal(extension._currentLayout().checkpoint.note, 'Continue here');
});

test('peek explains empty states and previews only the next waiting Focus window', () => {
	const { extension, other, messages, press } = start();
	const previews = [];
	extension._startPeek = (...args) => previews.push(args);
	press('queue-peek');
	assert.ok(!extension._currentLayout());
	assert.equal(messages.length, 1);
	extension._toggleQueueLayout();
	const focus = extension._currentLayout().lanes.focus;
	focus.waiting = [];
	press('queue-peek');
	assert.equal(messages.length, 2);
	assert.deepEqual(previews, []);
	other.minimized = true;
	focus.waiting.push(other);
	press('queue-peek');
	assert.deepEqual(previews, [[other, 'focus', true]]);
});

test('a shortcut from the open menu uses the window selected before closing', () => {
	const { extension, active, other, press, messages } = start();
	extension._toggleQueueLayout();
	const menu = {
		isOpen: true,
		close() {
			this.isOpen = false;
			extension._focusedWorkspaceWindow = () => other;
		},
	};
	extension._indicator = { menu };
	press('queue-set-reference');
	assert.equal(menu.isOpen, false);
	assert.equal(extension._currentLayout().lanes.reference.slots[0], active);
	press('queue-set-focus');
	assert.match(messages.at(-1), /already in focus/i);
});
