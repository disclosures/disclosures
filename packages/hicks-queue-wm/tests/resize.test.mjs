import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

import * as history from '../history.js';

const source = readFileSync(new URL('../extension.js', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '')
    .replace('export default class', 'class');
const GrabOp = {MOVING: 1, MOVING_UNCONSTRAINED: 1025, RESIZING_E: 2, RESIZING_W: 3, RESIZING_S: 4, RESIZING_N: 5};
const Queue = runInNewContext(source + '\nHicksQueueExtension', {
    ...history, Extension: class {}, Meta: {GrabOp},
});

function setup() {
    const queue = new Queue();
    const windows = Array.from({length: 3}, () => ({
        get_work_area_for_monitor: () => ({x: -1200, y: 32, width: 1200, height: 801}),
        get_frame_rect() { return {...this.rect}; },
        move_resize_frame(_, x, y, width, height) { this.rect = {x, y, width, height}; },
        get_maximize_flags: () => 0,
    }));
    const [focus, top, bottom] = windows;
    const layout = {
        hidden: new Set(),
        lanes: {
            focus: {slots: [focus], waiting: []},
            reference: {slots: [top, bottom], waiting: []},
        },
    };
    const apply = () => queue._applyQueueLayout(layout, 200);
    Object.assign(queue, {
        _currentLayout: () => layout,
        _activeWorkspaceIndex: () => 0,
        _getWorkspaceWindows: () => windows,
        _focusedWorkspaceWindow: () => focus,
        _canTile: () => true,
        _currentNamedWorkspace: () => null,
        _windowIdentity: () => 'app',
        _trackWindow() {},
        _updateIndicator() {},
        _scheduleFocusLayout: apply,
    });
    apply();
    function drag(win, op, rect) {
        queue._beginQueueResize(win, op);
        Object.assign(win.rect, rect);
        queue._endQueueResize(win);
    }
    return {layout, windows, focus, top, bottom, apply, drag};
}

test('resize from either column, excluding sidebar, and restore the prior split', () => {
    const {layout, windows, focus, top, bottom, apply, drag} = setup();
    assert.equal(focus.rect.width, 667);
    drag(focus, GrabOp.RESIZING_E | 1024, {width: 550});
    assert.deepEqual(top.rect, {x: -650, y: 32, width: 450, height: 401});
    assert.deepEqual(bottom.rect, {x: -650, y: 433, width: 450, height: 400});
    drag(bottom, GrabOp.RESIZING_W, {x: -600, width: 400});
    assert.equal(focus.rect.width, 600);
    assert.equal(top.rect.width, 400);
    history.restoreLayout(layout, layout.lastChange.previous.state, windows);
    apply();
    assert.equal(focus.rect.width, 550);
});

test('vertical divider survives a full-width reference column and is bounded', () => {
    const {layout, windows, focus, top, bottom, apply, drag} = setup();
    drag(top, GrabOp.RESIZING_S, {height: 500});
    assert.equal(bottom.rect.y, 532);
    assert.equal(bottom.rect.height, 301);
    windows.splice(windows.indexOf(focus), 1);
    apply();
    assert.deepEqual(top.rect, {x: -1200, y: 32, width: 1000, height: 500});
    drag(bottom, GrabOp.RESIZING_N, {y: 40, height: 793});
    assert.equal(top.rect.height, 160);
    assert.equal(bottom.rect.height, 641);
});

test('cancelled resizes, outer edges and moves leave divider history unchanged', () => {
    const {layout, focus, top, drag} = setup();
    drag(focus, GrabOp.RESIZING_E, {});
    drag(top, GrabOp.RESIZING_E, {width: 200});
    drag(focus, GrabOp.MOVING, {x: 0});
    assert.equal(layout.lastChange, undefined);
    assert.equal(layout.focusRatio, undefined);
    assert.equal(layout.topRatio, undefined);
});
