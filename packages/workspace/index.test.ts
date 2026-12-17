import { afterEach, expect, test } from 'vitest';
import './index.js';

function mount(slots = ['focus', 'reference', 'reference-secondary', 'pinned']) {
	const host = document.createElement('disclosure-workspace');
	for (const name of slots) {
		const panel = document.createElement('input');
		panel.slot = name;
		panel.value = name;
		host.append(panel);
	}
	document.body.append(host);
	const inside = (id: string) => {
		const element = host.shadowRoot?.getElementById(id);
		if (!element) throw new Error(`Missing ${id}`);
		return element;
	};
	return { host, inside };
}

afterEach(() => document.body.replaceChildren());

test('swap leaves the panel instances, names and edited values intact', () => {
	const { host, inside } = mount();
	const original = host.querySelector<HTMLInputElement>('[slot="focus"]');
	if (!original) throw new Error('Missing focus content');
	original.value = 'half written';
	inside('swap').click();
	expect(inside('main').getAttribute('name')).toBe('reference');
	expect(inside('primary').getAttribute('name')).toBe('focus');
	expect(inside('swap').getAttribute('aria-pressed')).toBe('true');
	expect(host.querySelector('[slot="focus"]')).toBe(original);
	expect(original.value).toBe('half written');
	host.swap();
	expect(inside('main').getAttribute('name')).toBe('focus');
});

test('the second reference and pinned rail are independent of swap', () => {
	const { host, inside } = mount();
	const detail: unknown[] = [];
	host.addEventListener('workspacechange', (event) => detail.push(event.detail));
	inside('split').click();
	inside('pin').click();
	host.swap();
	expect(detail).toEqual([
		{ split: true, swapped: false, pinCollapsed: false },
		{ split: true, swapped: false, pinCollapsed: true },
		{ split: true, swapped: true, pinCollapsed: true },
	]);
	expect(inside('secondary').hidden).toBe(false);
	expect(inside('split').getAttribute('aria-expanded')).toBe('true');
	expect(inside('tasks').hidden).toBe(true);
	expect(inside('pin').getAttribute('aria-expanded')).toBe('false');
	host.togglePin();
	host.toggleSplit();
	expect(inside('tasks').hidden).toBe(false);
	expect(inside('secondary').hidden).toBe(true);
});

test('restoring attributes updates the UI without a feedback loop', () => {
	const { host, inside } = mount();
	let changed = false;
	host.addEventListener('workspacechange', () => {
		changed = true;
	});
	host.setAttribute('pin-collapsed', '');
	host.setAttribute('split', '');
	host.setAttribute('swapped', '');
	expect(changed).toBe(false);
	expect(inside('main').getAttribute('name')).toBe('reference');
	expect(inside('secondary').hidden).toBe(false);
	expect(inside('tasks').hidden).toBe(true);
});

test('absent panels leave no empty columns or unreachable actions', () => {
	const { host, inside } = mount(['focus']);
	host.setAttribute('swapped', '');
	expect(inside('swap').hidden).toBe(true);
	expect(inside('side').hidden).toBe(true);
	expect(inside('sidebar').hidden).toBe(true);
	expect(inside('main').getAttribute('name')).toBe('focus');
});

test('one reference needs no split control', () => {
	const { inside } = mount(['focus', 'reference']);
	expect(inside('side').hidden).toBe(false);
	expect(inside('split').hidden).toBe(true);
	expect(inside('swap').hidden).toBe(false);
});
