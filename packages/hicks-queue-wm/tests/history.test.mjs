import assert from 'node:assert/strict';
import test from 'node:test';

import {captureLayout, restoreLayout, sameLayout, rememberApps, recallApps} from '../history.js';

// Identical metadata intentionally exercises window identity, not titles.
const windows = Array.from({length: 6}, () => ({title: 'Terminal'}));
const [editor, browser, notes, logs, shell, docs] = windows;

function splitLayout() {
    return {
        main: editor,
        references: [notes, logs],
        hidden: new Set([browser, shell, docs]),
        lanes: {
            focus: {slots: [editor], waiting: [browser]},
            reference: {slots: [notes, logs], waiting: [shell, docs]},
        },
        placements: new Map([editor, notes, logs].map((win, index) => [win, {count: 3, index}])),
    };
}

test('undo restores split pane order, roles and both waiting lists without sharing state', () => {
    const layout = splitLayout();
    const saved = captureLayout(layout);
    layout.lanes.reference.slots.pop();
    layout.lanes.reference.waiting.reverse();
    layout.lanes.focus.slots[0] = notes;
    layout.lanes.focus.waiting.length = 0;
    layout.main = notes;
    layout.references.splice(0, 2, editor);
    layout.placements.get(editor).index = 1;
    layout.hidden.clear();
    layout.activateNext = browser;
    assert.equal(sameLayout(saved, captureLayout(layout)), false);
    assert.equal(restoreLayout(layout, saved, windows), layout);
    assert.equal(layout.activateNext, null);
    assert.equal(sameLayout(splitLayout(), layout), true);
    layout.placements.clear();
    layout.hidden.clear();
    layout.references.pop();
    layout.lanes.reference.waiting.pop();
    assert.equal(sameLayout(saved, splitLayout()), true);
});

test('closed windows are replaced from their own lanes and new arrivals wait behind saved windows', () => {
    const layout = splitLayout();
    const saved = captureLayout(layout);
    const newcomer = {};
    restoreLayout(layout, saved, [newcomer, browser, editor, docs, logs, newcomer]);
    assert.equal(layout.main, editor);
    assert.equal(layout.references[0], docs);
    assert.equal(layout.references[1], logs);
    assert.equal(layout.lanes.focus.waiting[0], browser);
    assert.equal(layout.lanes.focus.waiting[1], newcomer);
    assert.equal(layout.lanes.focus.waiting.length, 2);
    assert.deepEqual(layout.lanes.reference.waiting, []);
    assert.equal(layout.hidden.size, 1);
    assert.equal(layout.hidden.has(browser), true);
    assert.equal(layout.placements.has(notes), false);
    restoreLayout(layout, saved, [browser, logs]);
    assert.equal(layout.main, browser);
    assert.equal(layout.lanes.reference.slots[0], null);
    assert.equal(layout.lanes.reference.slots[1], logs);
    assert.equal(layout.references[0], logs);
    assert.equal(layout.hidden.size, 0);
});

test('newcomers already parked by the extension can be restored when the layout stops', () => {
    const layout = splitLayout();
    const saved = captureLayout(layout);
    const newcomer = {};
    layout.hidden.add(newcomer);
    layout.hidden.add(editor);
    restoreLayout(layout, saved, [...windows, newcomer]);
    assert.equal(layout.hidden.has(newcomer), true);
    assert.equal(layout.hidden.has(editor), false);
    assert.equal(layout.lanes.focus.waiting.at(-1), newcomer);
});

test('a deliberately minimized last window stays parked', () => {
    const layout = splitLayout();
    layout.main = null;
    layout.lanes.focus = {slots: [null], waiting: [editor]};
    layout.placements.delete(editor);
    const saved = captureLayout(layout);
    restoreLayout(layout, saved, windows);
    assert.equal(layout.main, null);
    assert.equal(layout.lanes.focus.waiting[0], editor);
    assert.equal(layout.lanes.focus.waiting[1], browser);
    assert.equal(layout.hidden.has(editor), false);
});

test('Focus Layout restores swap assignments and ordered hidden windows, ignoring closed windows', () => {
    const layout = splitLayout();
    layout.lanes = undefined;
    layout.swapSlots = new Map(layout.placements);
    const saved = captureLayout(layout);
    layout.swapSlots.get(editor).index = 1;
    layout.hidden.clear();
    restoreLayout(layout, saved, windows);
    assert.equal(layout.keepMain, true);
    assert.equal(layout.lanes, undefined);
    assert.equal(layout.swapSlots.get(editor).index, 0);
    assert.equal([...layout.hidden].at(-1), docs);
    assert.equal(sameLayout(saved, captureLayout(layout)), true);
    restoreLayout(layout, saved, [notes, browser]);
    assert.equal(layout.main, null);
    assert.equal(layout.references.length, 1);
    assert.equal(layout.references[0], notes);
    assert.equal(layout.swapSlots.size, 1);
    assert.equal(layout.swapSlots.has(notes), true);
    assert.equal(layout.hidden.size, 1);
    assert.equal(layout.hidden.has(browser), true);
});

test('logical changes are detected even if window rectangles do not change', () => {
    const saved = captureLayout(splitLayout());
    for (const mutate of [
        state => { state.lanes.reference.waiting.reverse(); },
        state => state.lanes.reference.slots.reverse(),
        state => state.references.reverse(),
        state => { state.hidden = new Set([...state.hidden].reverse()); },
        state => state.placements.get(editor).index++,
        state => { state.swapSlots = new Map(state.placements); },
        state => { state.main = {...editor}; },
        state => { state.lanes = undefined; },
    ]) {
        const changed = captureLayout(saved);
        mutate(changed);
        assert.equal(sameLayout(saved, changed), false);
    }
});

test('named workspace stores only app roles and restores split without reusing a window', () => {
    const identity = win => win.app;
    const make = app => ({app, title: 'Private document'});
    const saved = rememberApps({
        focus: {slots: [make('code')], waiting: [make('terminal')]},
        reference: {slots: [make('notes'), make('terminal')], waiting: [make('browser')]},
    }, identity);
    assert.deepEqual(saved, {focus: ['code', 'terminal'], reference: ['notes', 'terminal', 'browser'], split: true});
    const [one, two, extra, code, chrome] = ['terminal', 'terminal', 'chat', 'code', 'browser'].map(make);
    const lanes = recallApps(saved, [one, two, extra, code, chrome], identity);
    assert.equal(lanes.focus.slots[0], code);
    assert.equal(lanes.focus.waiting[0], one);
    assert.equal(lanes.focus.waiting[1], extra);
    assert.equal(lanes.reference.slots[0], two);
    assert.equal(lanes.reference.slots[1], chrome);
    assert.equal(recallApps(saved, [extra], identity), null);
    assert.equal(recallApps({}, [extra], identity), null);
});
