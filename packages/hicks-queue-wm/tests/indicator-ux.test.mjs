import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../indicator.js', import.meta.url), 'utf8')
	.replace(/^import .*;$/gm, '')
	.replace('export const HicksQueueIndicator', 'const HicksQueueIndicator');

function buildMockIndicator(ext) {
	class Actor {
		constructor(props = {}) {
			Object.assign(this, props);
			this.children = [];
			this._signals = new Map();
			this.styleClasses = new Set((props.style_class ?? '').split(' ').filter(Boolean));
		}
		add_child(child) {
			this.children.push(child);
		}
		insert_child_below(child, sibling) {
			const i = this.children.indexOf(sibling);
			if (i >= 0) this.children.splice(i, 0, child);
			else this.children.unshift(child);
		}
		add_style_class_name(cls) {
			for (const c of cls.split(' ').filter(Boolean)) this.styleClasses.add(c);
		}
		remove_style_class_name(cls) {
			this.styleClasses.delete(cls);
		}
		remove_style_pseudo_class() {}
		get_children() {
			return this.children;
		}
		grab_key_focus() {}
		connect(sig, cb) {
			const list = this._signals.get(sig) ?? [];
			list.push(cb);
			this._signals.set(sig, list);
			return list.length;
		}
		emit(sig, ...args) {
			for (const cb of this._signals.get(sig) ?? []) cb(this, ...args);
		}
	}

	class Label extends Actor {
		constructor(props = {}) {
			super(props);
			this.text = props.text ?? '';
		}
		set_text(text) {
			this.text = text;
		}
	}

	class Button extends Actor {
		set_child(child) {
			this.child = child;
		}
		click() {
			this.emit('clicked');
		}
	}

	class PopupBaseMenuItem extends Actor {
		_init(params = {}) {
			Object.assign(this, params);
		}
	}
	class PopupMenuItem extends PopupBaseMenuItem {
		constructor(text, params = {}) {
			super(params);
			this._init(text, params);
		}
		_init(text = '', params = {}) {
			super._init(params);
			if (!this.label) {
				this.label = new Label({ text });
				this.add_child(this.label);
			} else {
				this.label.text = text;
			}
		}
		activate() {
			this.emit('activate');
		}
	}
	class PopupSeparatorMenuItem extends PopupBaseMenuItem {}
	class PopupSwitchMenuItem extends PopupMenuItem {
		constructor(text, state) {
			super(text);
			this.state = state;
		}
	}

	class MockMenu {
		constructor() {
			this.items = [];
			this.box = { get_children: () => this.items };
			this.isOpen = true;
			this._signals = new Map();
		}
		connect(sig, cb) {
			this._signals.set(sig, cb);
		}
		addMenuItem(item) {
			this.items.push(item);
			return item;
		}
		addAction(label, cb) {
			const item = new PopupMenuItem(label);
			item.connect('activate', cb);
			this.items.push(item);
			return item;
		}
		removeAll() {
			this.items = [];
		}
		close() {
			this.isOpen = false;
		}
	}

	class PanelMenuButton extends Actor {
		_init() {
			this.menu = new MockMenu();
		}
	}

	const Indicator = runInNewContext(
		`${source}\nHicksQueueIndicator`,
		{
			Clutter: {
				ActorAlign: { CENTER: 1 },
				EventType: { BUTTON_RELEASE: 2 },
				ModifierType: { SHIFT_MASK: 1 },
				KEY_Menu: 1,
				KEY_F10: 2,
				EVENT_PROPAGATE: false,
				EVENT_STOP: true,
			},
			GObject: {
				registerClass: (cls) =>
					class extends cls {
						constructor(...args) {
							super();
							this._init?.(...args);
						}
					},
			},
			Shell: {
				WindowTracker: {
					get_default: () => ({ get_window_app: () => null }),
				},
			},
			St: { Label, Button, Icon: class extends Actor {} },
			PanelMenu: { Button: PanelMenuButton },
			PopupMenu: {
				PopupBaseMenuItem,
				PopupMenuItem,
				PopupSeparatorMenuItem,
				PopupSwitchMenuItem,
			},
		},
		{ filename: 'indicator.js' },
	);

	return new Indicator(ext);
}

function findButtons(items) {
	const out = [];
	const walk = (node) => {
		if (!node) return;
		if (typeof node.click === 'function') out.push(node);
		for (const child of node.children ?? []) walk(child);
	};
	for (const item of items) walk(item);
	return out;
}

test('home menu exposes Current Window [Focus][Reference][Pin] bar, inline lane controls, and Pin Queue', () => {
	const editor = { id: 'editor', title: 'Editor' };
	const draft = { id: 'draft', title: 'Draft' };
	const docs = { id: 'docs', title: 'Docs' };
	const cal = { win: { id: 'cal' }, name: 'Calendar', collapsed: false };
	const todo = { win: { id: 'todo' }, name: 'Todoist', collapsed: false };

	const calls = [];
	const layout = {
		lanes: {
			focus: { slots: [editor], waiting: [draft] },
			reference: { slots: [docs], waiting: [] },
		},
		focusRatio: 2 / 3,
		references: [docs],
		main: editor,
	};

	const ext = {
		_sidebar: cal,
		_pinWaiting: [todo],
		_pins: new Map([
			[cal.win, cal],
			[todo.win, todo],
		]),
		_currentLayout: () => layout,
		_currentNamedWorkspace: () => null,
		_targetWindow: () => editor,
		_windowRole: (w) => (w === editor ? 'focus' : w === docs ? 'reference' : 'pinned'),
		_name: (w) => w.title ?? w.name,
		_shortcutLabel: (key) => key,
		_shortcutMenuChanged() {},
		_endPeek() {},
		_updateIndicator() {},
		_canSwapReference: (w) => w === docs,
		_isPrivateAction: () => false,
		_designateWindow: (w, role) => calls.push(['designate', w.id, role]),
		_toggleFocusRatio: () => calls.push(['toggleRatio']),
		_toggleReferenceSplit: () => calls.push(['toggleSplit']),
		_cycleLane: (lane) => calls.push(['cycleLane', lane]),
		_cyclePinQueue: () => calls.push(['cyclePin']),
		_setSidebarCollapsed: (c) => calls.push(['collapse', c]),
		_showPin: (p) => calls.push(['showPin', p.name]),
		_releasePin: (p) => calls.push(['releasePin', p.name]),
		_swapReference: (w) => calls.push(['swap', w.id]),
	};

	const indicator = buildMockIndicator(ext);
	indicator._home();

	const buttons = findButtons(indicator.menu.items);
	const byName = (pattern) => buttons.find((b) => pattern.test(b.accessible_name ?? ''));

	// Current Window [Focus] [Reference] [Pin] role designation pills exist & fire _designateWindow.
	const focusPill = byName(/Designate Editor as Focus/);
	const refPill = byName(/Designate Editor as Reference/);
	const pinPill = byName(/Designate Editor as Pin/);
	assert.ok(focusPill && refPill && pinPill, '3-role designation bar must appear');
	assert.ok(focusPill.styleClasses.has('hicks-role-active'), 'active role pill is highlighted');
	refPill.click();
	pinPill.click();
	assert.deepEqual(calls.slice(0, 2), [
		['designate', 'editor', 'reference'],
		['designate', 'editor', 'pinned'],
	]);

	// Inline tiling & queue controls on lane headers: 67%, Split, Cycle Focus, Cycle Pin, Collapse.
	const ratioBtn = byName(/Toggle Focus width/);
	const splitBtn = byName(/Split Reference/);
	const cycleFocusBtn = byName(/Cycle to next Focus/);
	const cyclePinBtn = byName(/Cycle to next pinned/);
	const collapseBtn = byName(/Collapse Pinned Sidebar/);
	assert.ok(ratioBtn && splitBtn && cycleFocusBtn && cyclePinBtn && collapseBtn);
	cycleFocusBtn.click();
	cyclePinBtn.click();
	collapseBtn.click();
	assert.deepEqual(calls.slice(2), [
		['cycleLane', 'focus'],
		['cyclePin'],
		['collapse', true],
	]);

	// Pinned queue renders both active pin (●) and Next waiting pin (Next) directly on home menu.
	const labels = indicator.menu.items.map((item) => item.label?.text ?? '');
	assert.ok(labels.some((t) => t.includes('●') && t.includes('Calendar')));
	assert.ok(labels.some((t) => t.includes('Next') && t.includes('Todoist')));

	// Keyboard Shortcuts page lists all 6 shortcuts including Pin/Cycle & Swap.
	indicator._shortcuts();
	const shortcutLabels = indicator.menu.items.map((item) => item.label?.text ?? '');
	assert.ok(shortcutLabels.some((t) => t.includes('Pin to Sidebar / Cycle Pins')));
	assert.ok(shortcutLabels.some((t) => t.includes('Swap Focus & Reference')));
});
