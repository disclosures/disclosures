import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import * as history from '../history.js';

const source = readFileSync(new URL('../extension.js', import.meta.url), 'utf8')
	.replace(/^import [^;]*;$/gm, '')
	.replace('export default class', 'class');

const ActionMode = { NORMAL: 1, POPUP: 128 };
const GrabOp = {
	MOVING: 1,
	MOVING_UNCONSTRAINED: 1025,
	RESIZING_E: 2,
	RESIZING_W: 3,
	RESIZING_S: 4,
	RESIZING_N: 5,
};

function makeWindow(title, app = title) {
	const signals = new Map();
	const win = {
		title,
		app,
		minimized: false,
		above: false,
		sticky: false,
		rect: { x: 0, y: 32, width: 800, height: 600 },
		activatedCount: 0,
		get_id: () => title,
		get_title: () => win.title,
		get_wm_class: () => win.app,
		get_wm_class_instance: () => win.app.toLowerCase(),
		get_gtk_application_id: () => null,
		get_user_time: () => 1,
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
			return `${key}:${list.length}`;
		},
		disconnect() {},
		emit(key) {
			for (const cb of signals.get(key) ?? []) cb();
		},
		minimize() {
			win.minimized = true;
			win.emit('notify::minimized');
		},
		unminimize() {
			win.minimized = false;
			win.emit('notify::minimized');
		},
		activate() {
			win.activatedCount++;
		},
		close() {
			win.emit('unmanaged');
		},
	};
	return win;
}

function createHarness(windows, { focused = windows[0] } = {}) {
	const counters = {
		getString: new Map(),
		getWindowActors: 0,
		scheduleFocusLayout: 0,
	};
	const stringStore = new Map([
		['named-workspaces', '[]'],
		['app-placements', '{}'],
		['saved-reference-pair', '[]'],
	]);
	const shortcuts = {
		'queue-set-focus': ['<Super><Shift>f'],
		'queue-set-reference': ['<Super><Shift>r'],
		'queue-set-pin': ['<Super><Shift>s'],
		'queue-swap': ['<Super><Shift>x'],
		'queue-save-place': ['<Super><Shift>b'],
		'queue-peek': ['<Super><Shift>p'],
	};
	const settingsListeners = [];
	const settings = {
		connect(_sig, cb) {
			settingsListeners.push(cb);
			return settingsListeners.length;
		},
		disconnect() {},
		get_boolean: () => false,
		get_int: () => 4,
		get_strv: (key) => shortcuts[key] ?? [],
		get_string(key) {
			counters.getString.set(key, (counters.getString.get(key) ?? 0) + 1);
			return stringStore.get(key) ?? '';
		},
		set_string(key, val) {
			stringStore.set(key, val);
			for (const cb of settingsListeners) cb(settings, key);
		},
		emitChanged(key) {
			for (const cb of settingsListeners) cb(settings, key);
		},
	};

	const handlers = new Map();
	const messages = [];
	const chrome = [];
	const workspace = { index: () => 0 };
	let activeFocus = focused;

	const Extension = runInNewContext(
		`${source}\nHicksQueueExtension`,
		{
			...history,
			Extension: class {},
			GLib: {
				path_is_absolute: (p) => typeof p === 'string' && p.startsWith('/'),
				Source: { remove() {} },
			},
			Main: {
				wm: {
					addKeybinding(key, _schema, _flags, _mode, cb) {
						handlers.set(key, cb);
						return handlers.size;
					},
					allowKeybinding() {},
					removeKeybinding(key) {
						handlers.delete(key);
					},
				},
				layoutManager: {
					addChrome(actor) {
						chrome.push(actor);
					},
					removeChrome(actor) {
						const i = chrome.indexOf(actor);
						if (i >= 0) chrome.splice(i, 1);
					},
				},
				notify: (_title, message) => messages.push(message),
			},
			Meta: {
				GrabOp,
				KeyBindingFlags: { NONE: 0, IGNORE_AUTOREPEAT: 1 },
				KeyBindingAction: { NONE: 0 },
				WindowType: { NORMAL: 0 },
			},
			Shell: { ActionMode },
			St: {
				Button: class {
					constructor(props) {
						Object.assign(this, props);
					}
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
					get_focus_window: () => activeFocus,
					get_current_monitor: () => 0,
				},
				workspace_manager: {
					connect: () => 1,
					disconnect() {},
					get_active_workspace: () => workspace,
					get_active_workspace_index: () => 0,
					get_workspace_by_index: () => workspace,
				},
				get_window_actors() {
					counters.getWindowActors++;
					return windows.map((w) => ({ get_meta_window: () => w }));
				},
				get_current_time: () => 100,
			},
		},
		{ filename: 'extension.js' },
	);

	const ext = new Extension();
	ext.getSettings = () => settings;
	ext._scheduleFocusLayout = () => {
		counters.scheduleFocusLayout++;
	};
	ext.enable();

	return {
		ext,
		settings,
		stringStore,
		counters,
		handlers,
		messages,
		chrome,
		setFocus(win) {
			activeFocus = win;
		},
		press(key) {
			assert.ok(handlers.has(key), `expected shortcut ${key}`);
			handlers.get(key)();
		},
	};
}

test('Sidebar Pin Queue advances on minimize, cycles pins, collapses sole pin, and supports Undo', () => {
	const editor = makeWindow('Editor');
	const calendar = makeWindow('Calendar');
	const invoices = makeWindow('Invoices');
	const receipts = makeWindow('Receipts');
	const { ext, chrome } = createHarness([editor, calendar, invoices, receipts]);

	ext._toggleQueueLayout();
	ext._applyQueueLayout(ext._currentLayout(), 0);

	// Pin 3 windows: Receipts active, [Invoices, Calendar] waiting.
	ext._pinWindow(calendar, 'Calendar');
	ext._pinWindow(invoices, 'Invoices');
	ext._pinWindow(receipts, 'Receipts');
	assert.equal(ext._sidebar.name, 'Receipts');
	assert.deepEqual(
		Array.from(ext._pinWaiting, (p) => p.name),
		['Invoices', 'Calendar'],
	);
	assert.equal(invoices.minimized, true);
	assert.equal(calendar.minimized, true);
	assert.equal(receipts.minimized, false);

	// Record settled state before rotating pins.
	ext._applyQueueLayout(ext._currentLayout(), 360);

	// Minimizing active pin advances Invoices into sidebar and moves Receipts to back!
	receipts.minimize();
	assert.equal(ext._sidebar.name, 'Invoices');
	assert.equal(ext._sidebar.collapsed, false);
	assert.equal(invoices.minimized, false);
	assert.deepEqual(
		Array.from(ext._pinWaiting, (p) => p.name),
		['Calendar', 'Receipts'],
	);

	// Record layout change and verify Undo restores Receipts as active pin!
	ext._applyQueueLayout(ext._currentLayout(), 360);
	assert.ok(ext._currentLayout().lastChange);
	ext._undoLayoutChange();
	assert.equal(ext._sidebar.name, 'Receipts');
	assert.deepEqual(
		Array.from(ext._pinWaiting, (p) => p.name),
		['Invoices', 'Calendar'],
	);

	// Explicit cycle advances to Invoices, then Calendar.
	ext._cyclePinQueue();
	assert.equal(ext._sidebar.name, 'Invoices');
	ext._cyclePinQueue();
	assert.equal(ext._sidebar.name, 'Calendar');
	assert.deepEqual(
		Array.from(ext._pinWaiting, (p) => p.name),
		['Receipts', 'Invoices'],
	);

	// Unpin down to a single pin; minimizing that sole pin collapses to edge tab.
	ext._releasePin(ext._pins.get(receipts));
	ext._releasePin(ext._pins.get(invoices));
	assert.equal(ext._pinWaiting.length, 0);
	assert.equal(ext._sidebar.name, 'Calendar');
	calendar.minimize();
	assert.equal(ext._sidebar.collapsed, true);
	assert.equal(chrome.length, 1);
});

test('unified 3-way role designation moves windows across Focus, Reference, and Pin + shortcuts', () => {
	const editor = makeWindow('Editor');
	const browser = makeWindow('Browser');
	const notes = makeWindow('Notes');
	const folder = makeWindow('Folder');
	const { ext, setFocus, press } = createHarness([editor, browser, notes, folder], {
		focused: editor,
	});

	// From FIFO mode, designating browser as Reference starts Queue Layout directly.
	ext._designateWindow(browser, 'reference');
	const layout = ext._currentLayout();
	assert.ok(layout?.lanes);
	assert.equal(layout.lanes.reference.slots[0], browser);
	assert.equal(layout.lanes.focus.slots[0], editor);
	assert.equal(ext._windowRole(editor), 'focus');
	assert.equal(ext._windowRole(browser), 'reference');

	// Apply once so placements are populated for swap shortcut.
	ext._applyQueueLayout(layout, 0);

	// Super+Shift+X swaps Focus and Reference directly.
	press('queue-swap');
	assert.equal(layout.lanes.focus.slots[0], browser);
	assert.equal(layout.lanes.reference.slots[0], editor);

	// Designating active Focus window as Pin vacates Focus and promotes next waiting window!
	ext._designateWindow(browser, 'pinned');
	assert.equal(ext._windowRole(browser), 'pinned');
	assert.equal(ext._sidebar.win, browser);
	assert.ok(layout.lanes.focus.slots[0] === notes || layout.lanes.focus.slots[0] === folder);
	assert.equal(layout.lanes.focus.slots.includes(browser), false);

	// Pin a second window via Super+Shift+S, then press Super+Shift+S while focused on it to cycle.
	setFocus(folder);
	press('queue-set-pin');
	assert.equal(ext._sidebar.win, folder);
	assert.equal(ext._pinWaiting[0].win, browser);
	setFocus(folder);
	press('queue-set-pin');
	assert.equal(ext._sidebar.win, browser);
	assert.equal(ext._pinWaiting[0].win, folder);

	// Designating a Pinned window directly to Reference unpins it and promotes the waiting pin!
	ext._designateWindow(browser, 'reference');
	assert.equal(ext._windowRole(browser), 'reference');
	assert.equal(ext._sidebar.win, folder);
	assert.equal(layout.lanes.reference.slots[0], browser);
});

test('hot-path performance: focus switches do 0 reflows/actor scans and GSettings JSON is cached', () => {
	const editor = makeWindow('Editor');
	const browser = makeWindow('Browser');
	const sidebarWin = makeWindow('Todoist');
	const { ext, settings, stringStore, counters, setFocus } = createHarness(
		[editor, browser, sidebarWin],
		{ focused: editor },
	);

	ext._designateWindow(browser, 'reference');
	ext._designateWindow(sidebarWin, 'pinned');
	const layout = ext._currentLayout();
	ext._applyQueueLayout(layout, 360);

	// Prime caches once.
	ext._namedWorkspaces();
	ext._placementRules();
	ext._savedReferences();
	const baselineNamed = counters.getString.get('named-workspaces') ?? 0;
	const baselinePlacements = counters.getString.get('app-placements') ?? 0;
	counters.scheduleFocusLayout = 0;
	counters.getWindowActors = 0;

	// 100 focus transitions across visible Focus, Reference, and Pinned windows.
	for (let i = 0; i < 100; i++) {
		setFocus(i % 3 === 0 ? editor : i % 3 === 1 ? browser : sidebarWin);
		ext._onFocusChanged();
		ext._canSwapReference(browser, layout);
		ext._currentNamedWorkspace();
	}

	assert.equal(counters.scheduleFocusLayout, 0, 'focusing already-placed windows must not reflow');
	assert.equal(counters.getWindowActors, 0, 'focusing already-placed windows must not scan actors');
	assert.equal(
		counters.getString.get('named-workspaces') ?? 0,
		baselineNamed,
		'named-workspaces must stay cached',
	);
	assert.equal(
		counters.getString.get('app-placements') ?? 0,
		baselinePlacements,
		'app-placements must stay cached',
	);

	// Updating settings invalidates cache immediately.
	stringStore.set(
		'named-workspaces',
		JSON.stringify([{ id: 'ws1', name: 'Docs', folder: '/tmp' }]),
	);
	settings.emitChanged('named-workspaces');
	assert.equal(ext._namedWorkspaces().length, 1);
	assert.equal(ext._namedWorkspaces()[0].name, 'Docs');
});
