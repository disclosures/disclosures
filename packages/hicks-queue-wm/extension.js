/**
 * Hick's Queue Window Manager — GNOME Shell Extension
 *
 * FIFO queue-managed window visibility. When the number of visible (non-minimized)
 * normal windows on the active workspace exceeds `window-size`, the oldest window
 * in the queue is automatically minimized.
 *
 * Targets: GNOME Shell 46 and 50 (Ubuntu 24.04 and 26.04 LTS)
 *
 * Signals used:
 *   global.display  'notify::focus-window'  — a window gained focus
 *   global.display  'window-created'        — a new window appeared
 *   workspace       'window-removed'        — a window left the workspace
 *   Meta.Window     'notify::minimized'     — user manually minimized/unminimized
 */

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Gio from 'gi://Gio';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {HicksQueueIndicator} from './indicator.js';
import {captureLayout, restoreLayout, sameLayout, rememberApps, recallApps} from './history.js';

const TODOIST_APP_ID = 'dlgohinmglaoopaiplliaecdpmnepmga';
const TODOIST_DESKTOP_ID = `chrome-${TODOIST_APP_ID}-Default.desktop`;
const SIDEBAR_TAB_WIDTH = 28;
const SIDEBAR_GAP = 8;
const FOLDER_LAYOUT = 'Editor & Terminal';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function windowLabel(win) {
    if (!win) return '?';
    return win.get_title() || win.get_wm_class() || `window-${win.get_id()}`;
}

function isNormalWindow(win, shortcut = null) {
    // A browser popup can be NORMAL, resizable and share its parent's class.
    // Recheck window hints at admission, since they can change after creation.
    return Boolean(win && win.get_window_type() === Meta.WindowType.NORMAL &&
        !win.get_transient_for?.() && !win.is_attached_dialog?.() &&
        !win.is_override_redirect?.() && !win.is_skip_taskbar?.() &&
        (!/^pop-?up$/i.test(win.get_role?.() ?? '') ||
            // Chrome also uses pop-up for standalone app windows. Only an
            // explicit pin request may opt in its exact launcher identity.
            (shortcut && [win.get_wm_class_instance(), win.get_wm_class()]
                .some(value => value?.toLowerCase() === shortcut))));
}

function isIgnored(win, ignoreList) {
    if (!win) return true;
    const wmClass = win.get_wm_class();
    if (!wmClass) return false;
    return ignoreList.some(cls =>
        wmClass.toLowerCase() === cls.toLowerCase()
    );
}

// ─── Per-Workspace Queue ─────────────────────────────────────────────────────

/**
 * A single FIFO queue bound to a workspace (and optionally a monitor).
 * Mirrors the Hick's Queue accordion logic exactly:
 *   - Opening (focusing) pushes to the queue
 *   - Exceeding windowSize evicts (minimizes) the oldest
 *   - Closing (minimizing) removes from the queue
 *   - The item at index 0 is "cooling" — next to be evicted
 */
class WindowQueue {
    constructor() {
        /** @type {Meta.Window[]} ordered oldest-first */
        this._queue = [];
    }

    get length() {
        return this._queue.length;
    }

    get queue() {
        return [...this._queue];
    }

    get coolingWindow() {
        return this._queue.length > 0 ? this._queue[0] : null;
    }

    contains(win) {
        return this._queue.includes(win);
    }

    /**
     * Push a window into the queue. Returns windows that were evicted.
     * @param {Meta.Window} win
     * @param {number} windowSize
     * @returns {Meta.Window[]} evicted windows
     */
    push(win, windowSize) {
        const idx = this._queue.indexOf(win);
        if (idx !== -1) this._queue.splice(idx, 1);

        this._queue.push(win);

        const evicted = [];
        while (this._queue.length > windowSize) {
            evicted.push(this._queue.shift());
        }
        return evicted;
    }

    remove(win) {
        const idx = this._queue.indexOf(win);
        if (idx !== -1) this._queue.splice(idx, 1);
    }

    rebuild(windows) {
        const stillPresent = this._queue.filter(w => windows.includes(w));
        const newWindows = windows.filter(w => !this._queue.includes(w));
        this._queue = [...stillPresent, ...newWindows];
    }

    clear() {
        this._queue = [];
    }
}

// ─── Main Extension ──────────────────────────────────────────────────────────

export default class HicksQueueExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._signalIds = [];
        this._windowSignals = new Map();
        this._queues = new Map();
        this._focusLayouts = new Map();
        this._namedWorkspaceSessions = new Map();
        this._workspaceDialog = null;
        this._layoutIdle = 0;
        this._nicknames = new WeakMap();
        this._peek = null;
        this._queueBindings = new Set();
        this._presetTimer = 0;
        this._pins = new Map();
        this._sidebar = null;
        this._sidebarTimer = 0;
        const focused = global.display.get_focus_window();
        this._lastFocused = isNormalWindow(focused) ? focused : null;
        this._evicting = false;

        this._windowSize = this._settings.get_int('window-size');
        this._ignoreClasses = this._settings.get_strv('ignore-classes');
        this._unmanagedApps = new Set(this._settings.get_strv('unmanaged-apps'));
        this._perMonitor = this._settings.get_boolean('per-monitor');
        this._showIndicator = this._settings.get_boolean('show-indicator');
        this._notifyEvict = this._settings.get_boolean('notify-evict');
        this._paused = this._settings.get_boolean('paused');

        this._settingsChangedId = this._settings.connect('changed', (settings, key) => {
            this._onSettingsChanged(key);
        });

        if (this._showIndicator) {
            this._indicator = new HicksQueueIndicator(this);
            Main.panel.addToStatusArea(this.uuid, this._indicator);
        }

        this._connectSignal(global.display, 'notify::focus-window', () => {
            this._onFocusChanged();
        });

        this._connectSignal(global.display, 'grab-op-begin', (_display, win, op) => {
            this._beginQueueResize(win, op);
        });
        this._connectSignal(global.display, 'grab-op-end', (_display, win) => {
            this._endQueueResize(win);
        });

        this._connectSignal(global.display, 'window-created', (_display, win) => {
            this._onWindowCreated(win);
        });

        this._connectSignal(
            global.workspace_manager,
            'active-workspace-changed',
            () => this._onWorkspaceChanged()
        );

        this._syncQueueBindings(true);
        this._seedCurrentWorkspace();

        console.log('[HicksQueue] Enabled — window-size=%d', this._windowSize);
    }

    disable() {
        this._queueResize = null;
        this._endPeek();
        this._syncQueueBindings(false);
        this._cancelPreset();
        if (this._workspaceDialog) {
            const dialog = this._workspaceDialog;
            this._workspaceDialog = null;
            dialog.force_exit();
        }
        this._namedWorkspaceSessions.clear();
        if (this._sidebarTimer)
            GLib.Source.remove(this._sidebarTimer);
        for (const pin of [...this._pins.values()].reverse())
            this._releasePin(pin);
        for (const {obj, id} of this._signalIds) {
            try { obj.disconnect(id); } catch (_e) { /* already gone */ }
        }
        this._signalIds = [];

        for (const [win, ids] of this._windowSignals) {
            for (const id of ids) {
                try { win.disconnect(id); } catch (_e) {}
            }
        }
        this._windowSignals.clear();

        if (this._settingsChangedId) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = null;
        }

        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }

        if (this._layoutIdle)
            GLib.Source.remove(this._layoutIdle);
        for (const layout of this._focusLayouts.values())
            this._restoreLayoutWindows(layout);
        this._focusLayouts.clear();
        this._queues.clear();
        this._settings = null;

        console.log('[HicksQueue] Disabled');
    }

    // ── Signal management ────────────────────────────────────────────────

    _connectSignal(obj, signal, callback) {
        const id = obj.connect(signal, callback);
        this._signalIds.push({obj, id});
        return id;
    }

    _trackWindow(win) {
        if (this._windowSignals.has(win)) return;

        const ids = [];

        ids.push(win.connect('notify::minimized', () => {
            if (this._evicting || this._peek?.win === win) return;
            const pin = this._pins.get(win);
            if (pin) {
                if (pin === this._sidebar)
                    this._setSidebarCollapsed(win.minimized);
                else if (!win.minimized)
                    this._showPin(pin);
                return;
            }
            if (win.minimized) {
                this._onWindowMinimized(win);
            } else {
                this._onWindowUnminimized(win);
            }
        }));

        ids.push(win.connect('shown', () => this._scheduleFocusLayout()));
        ids.push(win.connect('size-changed', () => {
            if (win === this._sidebar?.win && !this._sidebar.collapsed)
                this._scheduleFocusLayout();
        }));
        ids.push(win.connect('unmanaged', () => {
            if (this._lastFocused === win) this._lastFocused = null;
            if (this._pins.has(win))
                this._forgetPin(this._pins.get(win));
            for (const queue of this._queues.values())
                queue.remove(win);
            for (const layout of this._focusLayouts.values()) {
                layout.hidden.delete(win);
                layout.placements?.delete(win);
                layout.swapSlots?.delete(win);
                if (layout.main === win) layout.main = null;
                layout.references = layout.references.filter(reference => reference !== win);
            }
            this._untrackWindow(win);
            if (this._peek?.win === win)
                this._endPeek();
            this._scheduleFocusLayout();
            this._updateIndicator();
        }));
        ids.push(win.connect('workspace-changed', () => this._scheduleFocusLayout()));
        this._windowSignals.set(win, ids);
    }

    _untrackWindow(win) {
        const ids = this._windowSignals.get(win);
        if (ids) {
            for (const id of ids) {
                try { win.disconnect(id); } catch (_e) {}
            }
            this._windowSignals.delete(win);
        }
    }

    // ── Queue access ─────────────────────────────────────────────────────

    _getQueue(workspaceIndex) {
        if (!this._queues.has(workspaceIndex)) {
            this._queues.set(workspaceIndex, new WindowQueue());
        }
        return this._queues.get(workspaceIndex);
    }

    _activeWorkspaceIndex() {
        return global.workspace_manager.get_active_workspace_index();
    }

    _activeQueue() {
        return this._getQueue(this._activeWorkspaceIndex());
    }

    // ── Seed on enable / workspace switch ────────────────────────────────

    _seedCurrentWorkspace() {
        const wsIndex = this._activeWorkspaceIndex();
        const queue = this._getQueue(wsIndex);
        const windows = this._getWorkspaceWindows(wsIndex);

        for (const win of windows) {
            this._trackWindow(win);
        }

        const visible = windows.filter(w => !w.minimized);
        queue.rebuild(visible);

        if (!this._paused && !this._currentLayout()) {
            this._enforce(queue);
        }

        this._scheduleFocusLayout();
        this._updateIndicator();
    }

    _getWorkspaceWindows(wsIndex) {
        const workspace = global.workspace_manager.get_workspace_by_index(wsIndex);
        if (!workspace) return [];

        return global.get_window_actors()
            .map(a => a.get_meta_window())
            .filter(w => w && !this._pins.has(w) && isNormalWindow(w) && !this._isIgnored(w))
            .filter(w => w.located_on_workspace(workspace));
    }

    // ── Event handlers ───────────────────────────────────────────────────

    _onFocusChanged() {
        const win = global.display.get_focus_window();
        if (!isNormalWindow(win)) return;
        this._lastFocused = win;
        if (this._currentLayout()) {
            this._scheduleFocusLayout();
            return;
        }
        if (this._pins.has(win) || this._isIgnored(win)) return;
        if (this._paused) return;

        this._trackWindow(win);

        const wsIndex = this._activeWorkspaceIndex();
        const queue = this._activeQueue();

        const workspace = global.workspace_manager.get_workspace_by_index(wsIndex);
        if (!workspace || !win.located_on_workspace(workspace)) return;

        if (win.minimized) return;

        const evicted = queue.push(win, this._windowSize);
        this._evictWindows(evicted);
        this._updateIndicator();
    }

    _onWindowCreated(win) {
        this._trackWindow(win);
    }

    _onWindowMinimized(win) {
        const layout = this._currentLayout();
        const lane = this._laneForWindow(layout, win);
        const index = lane?.slots.indexOf(win) ?? -1;
        if (index >= 0) {
            lane.slots[index] = lane.waiting.shift() ?? null;
            if (this._lastFocused === win)
                layout.activateNext = lane.slots[index];
            lane.waiting.push(win);
        }
        this._scheduleFocusLayout();
        const queue = this._activeQueue();
        queue.remove(win);
        this._updateIndicator();
    }

    _onWindowUnminimized(win) {
        const layout = this._currentLayout();
        if (layout) {
            const lane = this._laneForWindow(layout, win);
            if (lane?.waiting.includes(win))
                this._showInLane(lane, win);
            this._scheduleFocusLayout();
            return;
        }
        if (this._paused) return;
        if (!isNormalWindow(win) || this._isIgnored(win)) return;

        const queue = this._activeQueue();
        const evicted = queue.push(win, this._windowSize);
        this._evictWindows(evicted);
        this._updateIndicator();
    }

    _onWorkspaceChanged() {
        this._endPeek();
        this._pruneNamedWorkspaces();
        this._seedCurrentWorkspace();
    }

    _onSettingsChanged(key) {
        switch (key) {
        case 'window-size':
            this._windowSize = this._settings.get_int('window-size');
            if (!this._paused && !this._currentLayout()) {
                this._enforce(this._activeQueue());
            }
            this._updateIndicator();
            break;
        case 'unmanaged-apps':
            this._unmanagedApps = new Set(this._settings.get_strv('unmanaged-apps'));
            for (const layout of this._focusLayouts.values()) {
                for (const win of layout.hidden) {
                    if (this._isIgnored(win)) {
                        layout.hidden.delete(win);
                        win.unminimize();
                    }
                }
            }
            this._seedCurrentWorkspace();
            break;
        case 'app-placements':
            this._scheduleFocusLayout();
            break;
        case 'ignore-classes':
            this._ignoreClasses = this._settings.get_strv('ignore-classes');
            this._seedCurrentWorkspace();
            break;
        case 'per-monitor':
            this._perMonitor = this._settings.get_boolean('per-monitor');
            break;
        case 'show-indicator':
            this._showIndicator = this._settings.get_boolean('show-indicator');
            if (this._showIndicator && !this._indicator) {
                this._indicator = new HicksQueueIndicator(this);
                Main.panel.addToStatusArea(this.uuid, this._indicator);
            } else if (!this._showIndicator && this._indicator) {
                this._shortcutMenuChanged(false);
                this._indicator.destroy();
                this._indicator = null;
            }
            break;
        case 'notify-evict':
            this._notifyEvict = this._settings.get_boolean('notify-evict');
            break;
        case 'paused':
            this._paused = this._settings.get_boolean('paused');
            this._scheduleFocusLayout();
            this._updateIndicator();
            break;
        }
    }

    _currentLayout() {
        return this._focusLayouts.get(global.workspace_manager.get_active_workspace());
    }

    _toggleFocusLayout() {
        this._cancelPreset();
        const workspace = global.workspace_manager.get_active_workspace();
        const current = this._currentLayout();
        if (current) {
            this._restoreLayoutWindows(current);
            this._focusLayouts.delete(workspace);
        } else {
            const win = this._focusedWorkspaceWindow();
            const monitor = win ? win.get_monitor() : global.display.get_current_monitor();
            const layout = {
                monitor, main: null, references: [], hidden: new Set(),
                ruleScope: this._currentNamedWorkspace()?.id,
            };
            layout.settled = this._beforeStart(layout, {workspace, monitor}, null);
            this._focusLayouts.set(workspace, layout);
            this._scheduleFocusLayout();
        }
        this._updateIndicator();
    }

    _toggleQueueLayout(remembered = null) {
        this._cancelPreset();
        const context = this._layoutContext();
        const current = this._currentLayout();
        if (current?.lanes) {
            this._restoreLayoutWindows(current);
            this._focusLayouts.delete(context.workspace);
        } else {
            const focus = {slots: [null], waiting: []};
            const reference = {slots: [null], waiting: []};
            const layout = {
                monitor: context.monitor, main: null, references: [], hidden: new Set(),
                profile: 'Queue Layout', ruleScope: 'Queue Layout', lanes: {focus, reference},
            };
            layout.settled = this._beforeStart(layout, context, current);
            if (current)
                this._restoreLayoutWindows(current);
            const visible = this._layoutWindows(context).filter(win => !win.minimized);
            const active = current?.main ?? this._focusedWorkspaceWindow();
            if (visible.includes(active))
                this._showInLane(focus, active);
            for (const win of current?.references ?? []) {
                if (visible.includes(win) && win !== active)
                    reference.waiting.push(win);
            }
            if (reference.waiting.length > 1)
                reference.slots.push(null);
            for (let index = 0; index < reference.slots.length; index++)
                reference.slots[index] = reference.waiting.shift() ?? null;
            for (const win of visible) {
                if (!this._laneForWindow(layout, win))
                    focus.waiting.push(win);
            }
            focus.slots[0] ??= focus.waiting.shift() ?? null;
            const recalled = recallApps(remembered, visible, win => this._windowIdentity(win));
            if (recalled) {
                layout.lanes = recalled;
                layout.activateNext = recalled.focus.slots[0];
            }
            // Save Place can run before the first idle reflow.
            layout.main = layout.lanes.focus.slots[0];
            layout.references = layout.lanes.reference.slots.filter(Boolean);
            this._focusLayouts.set(context.workspace, layout);
            this._scheduleFocusLayout();
        }
        this._updateIndicator();
    }

    _laneForWindow(layout, win) {
        if (!layout?.lanes || !win)
            return null;
        return Object.values(layout.lanes).find(lane =>
            lane.slots.includes(win) || lane.waiting.includes(win)) ?? null;
    }

    _showInLane(lane, win, preferred) {
        if (lane.slots.includes(win))
            return;
        lane.waiting = lane.waiting.filter(candidate => candidate !== win);
        const empty = lane.slots.indexOf(null);
        const index = preferred ?? (empty >= 0 ? empty : 0);
        const displaced = lane.slots[index];
        if (displaced)
            lane.waiting.unshift(displaced);
        lane.slots[index] = win;
    }

    _assignQueueWindow(key, win = this._focusedWorkspaceWindow(), preferred) {
        const layout = this._currentLayout();
        if (this._peek || !win?.located_on_workspace(global.workspace_manager.get_active_workspace()))
            return;
        if (!layout?.lanes || !this._canTile(win, layout))
            return;
        const old = this._laneForWindow(layout, win);
        const lane = layout.lanes[key];
        if (old && old !== lane) {
            const index = old.slots.indexOf(win);
            if (index >= 0)
                old.slots[index] = old.waiting.shift() ?? null;
            old.waiting = old.waiting.filter(candidate => candidate !== win);
        }
        this._selectQueueWindow(win, key, preferred);
    }

    _selectQueueWindow(win, key, preferred) {
        const layout = this._currentLayout();
        if (!layout?.lanes || !this._canTile(win, layout) ||
            !win.located_on_workspace(global.workspace_manager.get_active_workspace()))
            return;
        this._showInLane(layout.lanes[key], win, preferred);
        if (win.minimized)
            win.unminimize();
        win.activate(global.get_current_time());
        this._scheduleFocusLayout();
    }

    _toggleReferenceSplit() {
        const layout = this._currentLayout();
        if (!layout?.lanes)
            return;
        const lane = layout.lanes.reference;
        if (lane.slots.length === 1) {
            lane.slots.push(lane.waiting.shift() ?? null);
        } else {
            const second = lane.slots.pop();
            if (second)
                lane.waiting.unshift(second);
        }
        this._scheduleFocusLayout();
    }

    _focusedWorkspaceWindow() {
        const win = global.display.get_focus_window() ?? this._lastFocused;
        const workspace = global.workspace_manager.get_active_workspace();
        return isNormalWindow(win) && win.located_on_workspace(workspace) ? win : null;
    }

    _pinFocusedWindow() {
        const layout = this._currentLayout();
        const win = this._focusedWorkspaceWindow();
        if (!layout || !this._canTile(win, layout))
            return;
        if (layout.references.includes(win))
            return;
        if (layout.references.length >= 2) {
            Main.notify("Hick's Queue", 'Unpin a reference before pinning another.');
            return;
        }
        layout.references.push(win);
        layout.swapSlots?.clear();
        if (layout.main === win)
            layout.main = null;
        this._scheduleFocusLayout();
    }

    _unpinReference() {
        const layout = this._currentLayout();
        if (!layout?.references.length)
            return;
        const focused = this._focusedWorkspaceWindow();
        const reference = layout.references.includes(focused)
            ? focused
            : layout.references.at(-1);
        layout.references = layout.references.filter(win => win !== reference);
        layout.swapSlots?.clear();
        if (!layout.main || focused === reference)
            layout.main = reference;
        layout.keepMain = true;
        this._scheduleFocusLayout();
    }

    _canSwapReference(win, layout) {
        const main = layout?.main;
        if (!main || !layout.references.includes(win) || !layout.placements?.has(win) ||
            !layout.placements.has(main))
            return false;
        if (layout.lanes)
            return layout.lanes.reference.slots.includes(win);
        const locked = this._lockedWindows(layout, [...layout.placements.keys()]);
        return !locked.has(main) && !locked.has(win);
    }

    _swapReference(win) {
        const layout = this._currentLayout();
        if (!this._canSwapReference(win, layout))
            return;
        const main = layout.main;
        if (layout.lanes) {
            const {focus, reference} = layout.lanes;
            const index = reference.slots.indexOf(win);
            reference.slots[index] = main;
            focus.slots[0] = win;
            layout.activateNext = win;
            this._scheduleFocusLayout();
            return;
        }
        const mainSlot = layout.placements.get(main);
        const referenceSlot = layout.placements.get(win);
        layout.main = win;
        layout.references = layout.references.map(reference => reference === win ? main : reference);
        layout.swapSlots = new Map([[win, mainSlot], [main, referenceSlot]]);
        layout.keepMain = true;
        win.activate(global.get_current_time());
        this._scheduleFocusLayout();
    }

    _queueMenuWindows() {
        const layout = this._currentLayout();
        if (layout) {
            const eligible = this._layoutWindows({workspace: global.workspace_manager.get_active_workspace(),
                monitor: layout.monitor});
            return {
                visible: eligible.filter(win => !win.minimized),
                parked: [...layout.hidden].reverse().filter(win => win.minimized && eligible.includes(win)),
                focusMode: true,
            };
        }
        const queue = this._activeQueue();
        return {visible: queue.queue.filter(win => !win.minimized), parked: [], focusMode: false};
    }

    _activateQueueWindow(win) {
        const {visible, parked} = this._queueMenuWindows();
        if (!visible.includes(win) && !parked.includes(win))
            return;
        if (win.minimized)
            win.unminimize();
        win.activate(global.get_current_time());
    }

    _isIgnored(win) {
        return (this._workspaceDialog && /zenity/i.test(win.get_wm_class() ?? '')) ||
            isIgnored(win, this._ignoreClasses) ||
            this._unmanagedApps.has(this._windowIdentity(win));
    }

    _placementRules() {
        try {
            return new Map(Object.entries(JSON.parse(this._settings.get_string('app-placements'))));
        } catch {
            return new Map();
        }
    }

    _ruleTarget() {
        const win = this._focusedWorkspaceWindow();
        const layout = this._currentLayout();
        const manageable = isNormalWindow(win) && !this._pins.has(win);
        const app = manageable ? this._windowIdentity(win) : '';
        const profile = layout?.ruleScope ?? 'Focus Layout';
        const rules = this._placementRules();
        const key = JSON.stringify([profile, app]);
        const placement = app ? rules.get(key) : null;
        const slot = layout?.placements?.get(win);
        const unmanaged = this._unmanagedApps.has(app);
        return {
            app, profile, key, rules, placement, slot, unmanaged,
            manageable: Boolean(app),
            canPlace: Boolean(app && !layout?.lanes && !unmanaged && slot?.count > 1),
        };
    }

    _toggleUnmanaged() {
        const {app, manageable, unmanaged} = this._ruleTarget();
        if (!manageable)
            return;
        const apps = new Set(this._unmanagedApps);
        if (unmanaged)
            apps.delete(app);
        else
            apps.add(app);
        this._settings.set_strv('unmanaged-apps', [...apps]);
    }

    _togglePlacement() {
        const {app, profile, rules, key, placement, slot, canPlace} = this._ruleTarget();
        if (placement) {
            rules.delete(key);
        } else if (canPlace) {
            for (const [otherKey, other] of rules) {
                if (other?.profile === profile && other.count === slot.count && other.index === slot.index)
                    rules.delete(otherKey);
            }
            rules.set(key, {app, profile, ...slot});
        } else {
            return;
        }
        this._settings.set_string('app-placements', JSON.stringify(Object.fromEntries(rules)));
    }

    _lockedWindows(layout, visible) {
        const profile = layout.ruleScope ?? 'Focus Layout';
        const rules = [...this._placementRules().values()].filter(rule =>
            rule?.profile === profile && Number.isInteger(rule.count) &&
            rule.count >= 2 && rule.count <= 4 && Number.isInteger(rule.index) &&
            rule.index >= 0 && rule.index < rule.count);
        const windows = new Map();
        for (const rule of rules) {
            const matches = visible.filter(win => this._windowIdentity(win) === rule.app);
            const win = matches.find(candidate => layout.placements?.has(candidate)) ?? matches[0];
            if (win)
                windows.set(win, rule);
        }
        return windows;
    }

    _pinChromeApp(name) {
        if (this._sidebarTimer)
            return;
        const {monitor} = this._layoutContext();
        const app = (name === 'Todoist' && Gio.DesktopAppInfo.new(TODOIST_DESKTOP_ID)) ||
            Gio.AppInfo.get_all().find(entry => entry.get_id()?.startsWith('chrome-') &&
                entry.get_name().toLowerCase() === name.toLowerCase() &&
                /^crx_[a-p]{32}$/i.test(entry.get_startup_wm_class?.()));
        // Never capture an ordinary browser window, even if the title matches.
        const marker = app?.get_startup_wm_class()?.toLowerCase() ??
            (name === 'Todoist' ? 'crx_' + TODOIST_APP_ID : null);
        const find = () => global.get_window_actors().map(actor => actor.get_meta_window())
            .find(win => marker && isNormalWindow(win, marker) &&
                this._windowIdentity(win).split(' ').includes(marker));
        const existing = find();
        if (existing) {
            this._pinWindow(existing, name, monitor, marker);
            return;
        }

        try {
            if (!app?.launch([], null))
                throw new Error(`Open ${name} in its own Chrome window and choose ⋯ → Pin to Sidebar.`);
        } catch (error) {
            Main.notify(name + ' Sidebar', error.message);
            return;
        }

        const deadline = GLib.get_monotonic_time() + 10000000;
        this._sidebarTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
            const win = find();
            if (!win && GLib.get_monotonic_time() < deadline)
                return GLib.SOURCE_CONTINUE;
            this._sidebarTimer = 0;
            if (win)
                this._pinWindow(win, name, monitor, marker);
            else
                Main.notify(name + ' Sidebar', 'Choose ⋯ → Pin to Sidebar on the window you want.');
            return GLib.SOURCE_REMOVE;
        });
    }

    _pinWindow(win, name = this._name(win), monitor = this._layoutContext().monitor, shortcut = null) {
        if (this._pins.has(win)) {
            this._showPin(this._pins.get(win));
            return;
        }
        if (!isNormalWindow(win, shortcut) || this._isIgnored(win) ||
            !win.allows_move() || !win.allows_resize() || !win.can_minimize()) {
            Main.notify('Sidebar', 'Choose a resizable, managed window.');
            return;
        }
        const pin = {
            win, name, monitor, rect: win.get_frame_rect(),
            maximized: this._maximizeFlags(win), fullscreen: win.is_fullscreen(),
            above: win.is_above(), sticky: win.is_on_all_workspaces(),
            collapsed: false, tab: null,
        };
        this._pins.set(win, pin);
        this._trackWindow(win);
        for (const queue of this._queues.values())
            queue.remove(win);
        for (const layout of this._focusLayouts.values()) {
            layout.hidden.delete(win);
            layout.references = layout.references.filter(reference => reference !== win);
            if (layout.main === win)
                layout.main = null;
        }

        if (win.is_fullscreen())
            win.unmake_fullscreen();
        win.stick();
        win.make_above();
        this._showPin(pin);
    }

    _showPin(pin) {
        if (!this._pins.has(pin.win))
            return;
        if (this._sidebar !== pin) {
            const previous = this._sidebar;
            this._sidebar = pin;
            if (previous) {
                this._removeSidebarTab(previous);
                previous.collapsed = false;
                if (!previous.win.minimized)
                    previous.win.minimize();
            }
        }
        if (pin.collapsed) {
            this._setSidebarCollapsed(false);
            return;
        }
        if (pin.win.minimized)
            pin.win.unminimize();
        this._scheduleFocusLayout();
        this._updateIndicator();
    }

    _setSidebarCollapsed(collapsed) {
        const sidebar = this._sidebar;
        if (!sidebar || sidebar.collapsed === collapsed)
            return;
        sidebar.collapsed = collapsed;
        if (collapsed) {
            const tab = new St.Button({
                label: sidebar.name === 'Todoist' ? '✓' : '‹',
                accessible_name: 'Expand ' + sidebar.name,
                style_class: 'hicks-queue-sidebar-tab',
                reactive: true,
                can_focus: true,
            });
            tab.connect('clicked', () => this._setSidebarCollapsed(false));
            Main.layoutManager.addChrome(tab, {trackFullscreen: true});
            sidebar.tab = tab;
            if (!sidebar.win.minimized)
                sidebar.win.minimize();
        } else {
            this._removeSidebarTab(sidebar);
            if (sidebar.win.minimized)
                sidebar.win.unminimize();
            sidebar.win.activate(global.get_current_time());
        }
        this._scheduleFocusLayout();
        this._updateIndicator();
    }

    _removeSidebarTab(sidebar) {
        if (!sidebar.tab)
            return;
        Main.layoutManager.removeChrome(sidebar.tab);
        sidebar.tab.destroy();
        sidebar.tab = null;
    }

    _positionSidebar() {
        const sidebar = this._sidebar;
        const {win, monitor, tab} = sidebar;
        const area = win.get_work_area_for_monitor(monitor);
        const right = area.x + area.width;
        if (tab) {
            const height = 88;
            tab.set_size(SIDEBAR_TAB_WIDTH, height);
            tab.set_position(right - SIDEBAR_TAB_WIDTH, area.y + Math.round((area.height - height) / 2));
            return SIDEBAR_TAB_WIDTH + SIDEBAR_GAP;
        }

        const preferred = Math.min(400, Math.round(area.width * 0.25));
        if (sidebar.preferred !== preferred) {
            sidebar.preferred = preferred;
            this._placeWindow(win, right - preferred, area.y, preferred, area.height);
        }
        // Chromium may refuse to shrink to the requested width. Anchor and reserve its real frame.
        const frame = win.get_frame_rect();
        const actual = Math.max(preferred, frame.width);
        if (frame.x !== right - actual || frame.y !== area.y)
            win.move_frame(false, right - actual, area.y);
        return Math.min(area.width - 1, actual + SIDEBAR_GAP);
    }

    _forgetPin(pin) {
        this._pins.delete(pin.win);
        if (pin === this._sidebar) {
            this._removeSidebarTab(pin);
            this._sidebar = null;
            const next = this._pins.values().next().value;
            if (next)
                this._showPin(next);
        }
    }

    _releasePin(sidebar) {
        if (!this._pins.has(sidebar.win))
            return;
        this._forgetPin(sidebar);
        const {win, rect} = sidebar;
        if (win.minimized)
            win.unminimize();
        if (!sidebar.above)
            win.unmake_above();
        if (!sidebar.sticky)
            win.unstick();
        this._placeWindow(win, rect.x, rect.y, rect.width, rect.height);
        if (sidebar.maximized)
            this._restoreMaximizeFlags(win, sidebar.maximized);
        if (sidebar.fullscreen)
            win.make_fullscreen();
        this._scheduleFocusLayout();
        this._updateIndicator();
    }

    _savedReferences() {
        try {
            const saved = JSON.parse(this._settings.get_string('saved-reference-pair'));
            return Array.isArray(saved)
                ? saved.filter(entry => typeof entry?.app === 'string' && typeof entry?.title === 'string').slice(0, 2)
                : [];
        } catch {
            return [];
        }
    }

    _saveReferencePair() {
        const layout = this._currentLayout();
        if (layout?.references.length !== 2)
            return;
        const pair = layout.references.map(win => ({
            app: this._windowIdentity(win), title: win.get_title() ?? '',
        }));
        this._settings.set_string('saved-reference-pair', JSON.stringify(pair));
        this._updateIndicator();
        Main.notify("Hick's Queue", 'Saved this reference pair.');
    }

    _recallReferencePair() {
        this._cancelPreset();
        const context = this._layoutContext();
        const windows = this._layoutWindows(context);
        const references = [];
        for (const {app, title} of this._savedReferences()) {
            const matches = windows.filter(win => !references.includes(win) &&
                this._windowIdentity(win) === app);
            const match = matches.find(win => win.get_title() === title) ??
                (matches.length === 1 ? matches[0] : null);
            if (match)
                references.push(match);
        }
        if (references.length)
            this._showLayout(context, null, references);
        if (references.length < 2)
            Main.notify("Hick's Queue", 'Some saved references could not be identified on this workspace and monitor.');
    }

    _windowIdentity(win) {
        return [win.get_wm_class(), win.get_wm_class_instance(),
            win.get_gtk_application_id()].filter(Boolean).join(' ').toLowerCase();
    }

    _layoutContext() {
        return {
            workspace: global.workspace_manager.get_active_workspace(),
            monitor: this._currentLayout()?.monitor ??
                this._focusedWorkspaceWindow()?.get_monitor() ??
                global.display.get_current_monitor(),
        };
    }

    _layoutWindows(context) {
        return this._getWorkspaceWindows(context.workspace.index())
            .filter(win => this._canTile(win, context))
            .sort((a, b) => b.get_user_time() - a.get_user_time());
    }

    _showLayout(context, main, references, profile = 'Focus Layout') {
        const {workspace, monitor} = context;
        const old = this._focusLayouts.get(workspace);
        if (old?.lanes)
            this._restoreLayoutWindows(old);
        const layout = {
            monitor, main, references, profile,
            ruleScope: this._currentNamedWorkspace()?.id ?? profile,
            hidden: old?.hidden ?? new Set(), keepMain: Boolean(main),
        };
        this._focusLayouts.set(workspace, layout);
        this._evicting = true;
        try {
            for (const win of [main, ...references].filter(Boolean)) {
                layout.hidden.delete(win);
                if (win.minimized)
                    win.unminimize();
            }
            if (main)
                main.activate(global.get_current_time());
        } finally {
            this._evicting = false;
        }
        this._scheduleFocusLayout();
        this._updateIndicator();
    }

    _cancelPreset() {
        if (this._presetTimer) {
            GLib.Source.remove(this._presetTimer);
            this._presetTimer = 0;
        }
    }

    _namedWorkspaces() {
        try {
            const entries = JSON.parse(this._settings.get_string('named-workspaces'));
            return Array.isArray(entries) ? entries.filter(entry =>
                typeof entry?.id === 'string' && typeof entry.name === 'string' &&
                typeof entry.folder === 'string' && GLib.path_is_absolute(entry.folder)) : [];
        } catch {
            return [];
        }
    }

    _saveNamedWorkspaces(workspaces) {
        this._settings.set_string('named-workspaces', JSON.stringify(workspaces));
        this._updateIndicator();
    }

    _updateNamedWorkspace(id, changes) {
        this._saveNamedWorkspaces(this._namedWorkspaces().map(entry =>
            entry.id === id ? {...entry, ...changes} : entry));
    }

    _currentNamedWorkspace() {
        const current = global.workspace_manager.get_active_workspace();
        const id = this._namedWorkspaceSessions.get(current);
        return id ? this._namedWorkspaces().find(entry => entry.id === id) : null;
    }

    _pruneNamedWorkspaces() {
        const manager = global.workspace_manager;
        const live = new Set(Array.from({length: manager.n_workspaces}, (_item, index) =>
            manager.get_workspace_by_index(index)));
        for (const workspace of new Set([...this._namedWorkspaceSessions.keys(), ...this._focusLayouts.keys()])) {
            if (!live.has(workspace)) {
                this._namedWorkspaceSessions.delete(workspace);
                this._focusLayouts.delete(workspace);
            }
        }
    }

    _forgetNamedWorkspace(id) {
        for (const [workspace, savedId] of this._namedWorkspaceSessions) {
            if (savedId === id)
                this._namedWorkspaceSessions.delete(workspace);
        }
        this._saveNamedWorkspaces(this._namedWorkspaces().filter(entry => entry.id !== id));
    }

    _runWorkspaceDialog(args, onAccept) {
        if (this._workspaceDialog)
            return;
        try {
            const process = Gio.Subprocess.new(['zenity', ...args], Gio.SubprocessFlags.STDOUT_PIPE);
            this._workspaceDialog = process;
            process.communicate_utf8_async(null, null, (dialog, result) => {
                if (this._workspaceDialog !== dialog)
                    return;
                this._workspaceDialog = null;
                try {
                    const [, output] = dialog.communicate_utf8_finish(result);
                    if (dialog.get_successful())
                        onAccept(output.replace(/\n$/, ''));
                } catch (error) {
                    Main.notify("Hick's Queue", error.message);
                }
            });
        } catch (error) {
            Main.notify("Hick's Queue", error.message);
        }
    }

    _addFolderWorkspace() {
        this._runWorkspaceDialog(['--file-selection', '--directory', '--title=Choose a workspace folder'], folder => {
            if (!GLib.file_test(folder, GLib.FileTest.IS_DIR))
                return;
            this._runWorkspaceDialog(['--entry', '--title=Name this workspace',
                '--text=Workspace name', `--entry-text=${GLib.path_get_basename(folder)}`], input => {
                const name = input.trim();
                if (!name)
                    return;
                const workspaces = this._namedWorkspaces();
                if (workspaces.some(entry => entry.name.toLowerCase() === name.toLowerCase())) {
                    Main.notify("Hick's Queue", 'There is already a workspace with that name.');
                    return;
                }
                const entry = {id: GLib.uuid_string_random(), name, folder, preset: FOLDER_LAYOUT, private: true};
                this._saveNamedWorkspaces([...workspaces, entry]);
                this._openNamedWorkspace(entry.id);
            });
        });
    }

    _openNamedWorkspace(id) {
        const entry = this._namedWorkspaces().find(candidate => candidate.id === id);
        if (!entry)
            return;
        if (!GLib.file_test(entry.folder, GLib.FileTest.IS_DIR)) {
            Main.notify("Hick's Queue", 'The saved workspace folder is unavailable.');
            return;
        }
        this._pruneNamedWorkspaces();
        const manager = global.workspace_manager;
        const time = global.get_current_time();
        let workspace = [...this._namedWorkspaceSessions].find(([, savedId]) => id === savedId)?.[0];
        if (!workspace) {
            workspace = manager.append_new_workspace(false, time);
            this._namedWorkspaceSessions.set(workspace, id);
        }
        workspace.activate(time);
        if (!this._focusLayouts.has(workspace))
            this._openPreset(entry.preset ?? FOLDER_LAYOUT, entry, entry.queue);
    }

    _editorTarget(folder) {
        const preferred = GLib.build_filenamev([folder, `${GLib.path_get_basename(folder)}.code-workspace`]);
        if (GLib.file_test(preferred, GLib.FileTest.IS_REGULAR))
            return preferred;
        try {
            const dir = Gio.File.new_for_path(folder).enumerate_children(
                'standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
            let match = null;
            try {
                for (let info; (info = dir.next_file(null));) {
                    const name = info.get_name();
                    if (!name.endsWith('.code-workspace') || info.get_file_type() !== Gio.FileType.REGULAR)
                        continue;
                    if (match)
                        return folder;
                    match = name;
                }
            } finally {
                dir.close(null);
            }
            if (match)
                return GLib.build_filenamev([folder, match]);
        } catch (error) {
            console.warn(`[HicksQueue] Could not read workspace folder: ${error.message}`);
        }
        return folder;
    }

    _rememberQueue() {
        const layout = this._currentLayout();
        const named = this._currentNamedWorkspace();
        if (layout?.lanes && named) {
            const queue = rememberApps(layout.lanes, win => this._windowIdentity(win));
            this._updateNamedWorkspace(named.id, {queue});
            Main.notify("Hick's Queue", 'Saved app roles and reference split for this workspace.');
        }
    }

    _openPreset(name, named = this._currentNamedWorkspace(), remembered = null) {
        this._cancelPreset();
        const context = this._layoutContext();
        const project = named?.folder ?? '';
        const dev = name === 'Matchstick Dev';
        const folderLayout = name === FOLDER_LAYOUT;
        const projectName = project ? GLib.path_get_basename(project) : '';
        const inProject = Boolean(project) && GLib.file_test(project, GLib.FileTest.IS_DIR);
        const editorTarget = (dev || folderLayout) && inProject ? this._editorTarget(project) : project;
        const chrome = {
            name: 'Chrome', app: /^(google-chrome|com\.google\.chrome)( |$)/,
            command: ['google-chrome', '--new-window'],
        };
        const notes = {
            name: 'Obsidian', app: /obsidian/, command: ['gtk-launch', 'md.obsidian.Obsidian'],
        };
        const editor = {
            name: 'VS Code', app: /^(code(?:_code)?|com\.visualstudio\.code)( |$)/,
            command: [GLib.find_program_in_path('code') ?? '/snap/bin/code', '--new-window',
                ...(inProject ? [editorTarget] : [])],
        };
        const terminalCommand = GLib.find_program_in_path('gnome-terminal')
            ? ['gnome-terminal']
            : ['ptyxis', '--new-window'];
        const terminal = {
            name: 'Terminal', app: /gnome-terminal|org\.gnome\.terminal|ptyxis/,
            command: [...terminalCommand, ...(inProject ? [`--working-directory=${project}`] : [])],
        };
        const slots = (dev ? [editor, chrome, terminal, notes]
            : folderLayout ? [editor, terminal] : [chrome, notes])
            .filter(slot => ![...this._unmanagedApps].some(app => slot.app.test(app)));
        const findWindows = () => {
            const windows = this._layoutWindows(context);
            return slots.map(slot => {
                const matches = windows.filter(win => slot.app.test(this._windowIdentity(win)));
                return (inProject && (dev || folderLayout) && slot === editor
                    ? matches.find(win => win.get_title()?.toLowerCase().includes(projectName.toLowerCase()))
                    : null) ?? matches[0];
            });
        };

        const initial = findWindows();
        for (const [index, slot] of slots.entries()) {
            if (initial[index])
                continue;
            try {
                Gio.Subprocess.new(slot.command, Gio.SubprocessFlags.NONE);
            } catch (error) {
                console.error(`[HicksQueue] Failed to launch ${slot.name}: ${error.message}`);
            }
        }

        const finish = matches => {
            const available = matches.filter(Boolean);
            if (available.length) {
                this._showLayout(context, available[0], available.slice(1), name);
                if (named && named.preset !== name)
                    this._updateNamedWorkspace(named.id, {preset: name, queue: undefined});
                if (remembered)
                    this._toggleQueueLayout(remembered);
            }
            const missing = slots.filter((_slot, index) => !matches[index]).map(slot => slot.name);
            if (missing.length)
                Main.notify(name, `Could not find on this workspace: ${missing.join(', ')}. Reopen the layout to try again.`);
        };

        if (initial.every(Boolean)) {
            finish(initial);
            return;
        }
        Main.notify(name, 'Opening missing apps…');
        const deadline = GLib.get_monotonic_time() + 15000000;
        this._presetTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            if (global.workspace_manager.get_active_workspace() !== context.workspace) {
                this._presetTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            const matches = findWindows();
            if (matches.every(Boolean) || GLib.get_monotonic_time() >= deadline) {
                this._presetTimer = 0;
                finish(matches);
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _canTile(win, layout) {
        return isNormalWindow(win) && !this._pins.has(win) && !this._isIgnored(win) &&
            !win.is_on_all_workspaces() && !win.is_fullscreen() &&
            win.get_monitor() === layout.monitor &&
            win.allows_move() && win.allows_resize() && win.can_minimize();
    }

    _scheduleFocusLayout() {
        if (this._layoutIdle || (!this._currentLayout() && !this._sidebar))
            return;
        this._layoutIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._layoutIdle = 0;
            const sidebarWidth = this._sidebar ? this._positionSidebar() : 0;
            const layout = this._currentLayout();
            if (layout && !this._peek && this._queueResize?.layout !== layout)
                this._applyFocusLayout(layout,
                    this._sidebar?.monitor === layout.monitor ? sidebarWidth : 0);
            return GLib.SOURCE_REMOVE;
        });
    }

    _windowState(win) {
        const {x, y, width, height} = win.get_frame_rect();
        return {x, y, width, height, minimized: win.minimized, maximized: this._maximizeFlags(win)};
    }

    _name(win) {
        return this._nicknames.get(win) ?? windowLabel(win);
    }

    _rename(win) {
        this._runWorkspaceDialog(['--entry', '--title=Rename in Hick’s Queue',
            '--text=Window nickname (leave blank to clear)',
            '--entry-text=' + (this._nicknames.get(win) ?? '')], input => {
            const name = input.trim().slice(0, 80);
            if (name)
                this._nicknames.set(win, name);
            else
                this._nicknames.delete(win);
        });
    }

    _snapshot(layout, windows) {
        return {
            state: captureLayout(layout),
            frames: new Map(windows.map(win => [win, this._windowState(win)])),
            active: this._focusedWorkspaceWindow(),
            sidebar: this._sidebar?.win,
            collapsed: this._sidebar?.collapsed,
        };
    }

    _beforeStart(layout, context, previous) {
        const saved = this._snapshot(previous ?? layout, this._layoutWindows(context));
        saved.start = true;
        saved.previousLayout = previous;
        return saved;
    }

    _savePlace() {
        const layout = this._currentLayout();
        if (!layout?.lanes || this._peek)
            return;
        if (layout.checkpoint) {
            Main.notify("Hick's Queue", 'Resume or discard your saved place first.');
            return;
        }
        const saved = this._snapshot(layout, this._layoutWindows(this._layoutContext()));
        saved.label = layout.main ? this._name(layout.main) : 'Queue';
        this._runWorkspaceDialog(['--entry', '--title=Save Place',
            '--text=What were you doing? (optional)', '--ok-label=Save'], input => {
            if (![...this._focusLayouts.values()].includes(layout))
                return;
            saved.note = input.trim().slice(0, 160);
            layout.checkpoint = saved;
            this._updateIndicator();
        });
    }

    _discardPlace() {
        const layout = this._currentLayout();
        if (layout)
            layout.checkpoint = null;
        this._updateIndicator();
    }

    _resumePlace() {
        const layout = this._currentLayout();
        if (!layout?.checkpoint)
            return;
        const saved = layout.checkpoint;
        layout.checkpoint = null;
        this._restoreSnapshot(layout, saved);
    }

    // Preview the real window on top of its pane without advancing either
    // queue. While previewing, suppress the usual unminimize and reflow.
    _startPeek(win, key, held = false) {
        const layout = this._currentLayout();
        const lane = layout?.lanes?.[key];
        if (this._peek || !win || !lane?.waiting.includes(win) || !win.minimized)
            return;
        const target = lane.slots.find(Boolean) ?? layout.main ?? layout.references[0];
        if (!target)
            return;
        const {x, y, width, height} = target.get_frame_rect();
        const peek = {win, active: this._focusedWorkspaceWindow(), layout, frame: this._windowState(win)};
        this._peek = peek;
        this._evicting = true;
        try {
            this._placeWindow(win, x, y, width, height);
            win.unminimize();
            win.activate(global.get_current_time());
        } finally {
            this._evicting = false;
        }
        const until = GLib.get_monotonic_time() + (held ? 30000000 : 3000000);
        peek.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, held ? 50 : 3000, () => {
            if (held && GLib.get_monotonic_time() < until &&
                (global.get_pointer()[2] & Clutter.ModifierType.SHIFT_MASK))
                return GLib.SOURCE_CONTINUE;
            peek.timer = 0;
            this._endPeek();
            return GLib.SOURCE_REMOVE;
        });
        this._updateIndicator();
    }

    _endPeek() {
        const peek = this._peek;
        if (!peek)
            return;
        this._peek = null;
        if (peek.timer)
            GLib.Source.remove(peek.timer);
        const {layout, active, win, frame} = peek;
        this._evicting = true;
        try {
            if (this._windowSignals.has(win) && this._laneForWindow(layout, win)?.waiting.includes(win) &&
                this._focusLayouts.get(win.get_workspace()) === layout) {
                win.minimize();
                this._placeWindow(win, frame.x, frame.y, frame.width, frame.height);
                if (frame.maximized)
                    this._restoreMaximizeFlags(win, frame.maximized);
            }
            if (this._currentLayout() === layout && this._windowSignals.has(active) && !active.minimized &&
                active.located_on_workspace(global.workspace_manager.get_active_workspace()))
                active.activate(global.get_current_time());
        } finally {
            this._evicting = false;
        }
        this._scheduleFocusLayout();
        this._updateIndicator();
    }

    // Keep the last settled state per workspace. Minimize and focus signals
    // arrive after Mutter has already changed a window's visible state.
    _recordLayoutChange(layout, windows) {
        const previous = layout.settled;
        const next = this._snapshot(layout, windows);
        layout.settled = next;
        const toggled = previous?.sidebar && previous.sidebar === next.sidebar &&
            previous.collapsed !== next.collapsed;
        if (!previous || layout.restoring || (!toggled && sameLayout(previous.state, next.state))) {
            layout.restoring = false;
            return;
        }
        const changes = [];
        for (const [win, after] of next.frames) {
            const before = previous.frames.get(win);
            if (before && Object.keys(before).some(key => before[key] !== after[key]))
                changes.push({app: this._windowIdentity(win), before, after});
        }
        const named = this._currentNamedWorkspace();
        layout.lastChange = {
            layout, previous, changes, timestamp: new Date().toISOString(), undone: false,
            workspaceId: named?.id, privateWorkspace: named?.private ?? false,
        };
    }

    _restoreSnapshot(layout, saved) {
        const live = this._layoutWindows(this._layoutContext()).filter(win =>
            !layout.lanes || !win.minimized || this._laneForWindow(layout, win) ||
            this._laneForWindow(saved.state, win));
        restoreLayout(layout, saved.state, live);
        if (saved.sidebar && saved.sidebar === this._sidebar?.win)
            this._setSidebarCollapsed(saved.collapsed);
        const shown = [layout.main, ...layout.references].filter(Boolean);
        const active = shown.includes(saved.active) ? saved.active : shown[0];
        this._evicting = true;
        try {
            for (const win of live) {
                const frame = saved.frames.get(win);
                if (shown.includes(win)) {
                    if (win.minimized)
                        win.unminimize();
                    if (frame && !frame.minimized)
                        this._placeWindow(win, frame.x, frame.y, frame.width, frame.height);
                } else if (layout.hidden.has(win) || (frame?.minimized && this._laneForWindow(layout, win))) {
                    win.minimize();
                }
            }
            active?.activate(global.get_current_time());
        } finally {
            this._evicting = false;
        }
        this._scheduleFocusLayout();
        this._updateIndicator();
    }

    _undoStart(layout, saved) {
        const context = this._layoutContext();
        this._restoreLayoutWindows(layout);
        if (saved.previousLayout) {
            this._focusLayouts.set(context.workspace, saved.previousLayout);
            this._restoreSnapshot(saved.previousLayout, saved);
            return;
        }
        // No prior tiling mode. Put the original windows back exactly once
        // before returning control to the ordinary capacity queue.
        const live = this._layoutWindows(context);
        this._evicting = true;
        try {
            for (const win of live) {
                const frame = saved.frames.get(win);
                if (!frame || frame.minimized)
                    continue;
                if (win.minimized)
                    win.unminimize();
                this._placeWindow(win, frame.x, frame.y, frame.width, frame.height);
                if (frame.maximized)
                    this._restoreMaximizeFlags(win, frame.maximized);
            }
            if (live.includes(saved.active) && !saved.active.minimized)
                saved.active.activate(global.get_current_time());
        } finally {
            this._evicting = false;
        }
        this._focusLayouts.delete(context.workspace);
        this._activeQueue().rebuild(this._getWorkspaceWindows(context.workspace.index()).filter(win => !win.minimized));
        this._updateIndicator();
    }

    _undoLayoutChange() {
        const layout = this._currentLayout();
        const action = layout?.lastChange;
        if (!action || action.undone)
            return;
        action.undone = true;
        if (action.previous.start) {
            this._undoStart(layout, action.previous);
            return;
        }
        layout.restoring = true;
        this._restoreSnapshot(layout, action.previous);
    }

    _isPrivateAction(action) {
        return action.privateWorkspace || (action.workspaceId && this._namedWorkspaces()
            .some(entry => entry.id === action.workspaceId && entry.private));
    }

    _feedbackPath() {
        return GLib.build_filenamev([GLib.get_user_state_dir(), 'hicks-queue', 'layout-feedback.jsonl']);
    }

    _summarizeLayoutFlags() {
        const path = this._feedbackPath();
        if (!GLib.file_test(path, GLib.FileTest.IS_REGULAR)) {
            Main.notify("Hick's Queue", 'No layout flags in the last seven days.');
            return;
        }
        const file = Gio.File.new_for_path(path);
        file.load_contents_async(null, (source, result) => {
            if (!this._settings)
                return;
            try {
                const [, contents] = source.load_contents_finish(result);
                const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
                const counts = new Map();
                let flags = 0;
                for (const line of new TextDecoder().decode(contents).split('\n')) {
                    let entry;
                    try {
                        entry = JSON.parse(line);
                    } catch {
                        continue;
                    }
                    const time = Date.parse(entry?.flaggedAt);
                    if (!Number.isFinite(time) || time < cutoff || !Array.isArray(entry.changes))
                        continue;
                    flags++;
                    const labels = new Set();
                    for (const {app, before, after} of entry.changes) {
                        if (!app || !before || !after)
                            continue;
                        const change = before.minimized !== after.minimized
                            ? after.minimized ? 'minimized' : 'restored'
                            : 'moved or resized';
                        labels.add(`${app.split(' ')[0]} ${change}`);
                    }
                    for (const label of labels)
                        counts.set(label, (counts.get(label) ?? 0) + 1);
                }
                const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
                Main.notify("Hick's Queue", flags
                    ? [`${flags} layout flag${flags === 1 ? '' : 's'} in the last seven days`,
                        ...top.map(([label, count]) => `${count} × ${label}`)].join('\n')
                    : 'No layout flags in the last seven days.');
            } catch (error) {
                Main.notify("Hick's Queue", `Could not read layout flags: ${error.message}`);
            }
        });
    }

    _flagLayoutChange() {
        const action = this._currentLayout()?.lastChange;
        if (!action || this._isPrivateAction(action))
            return;
        const path = this._feedbackPath();
        const directory = GLib.path_get_dirname(path);
        const entry = {
            flaggedAt: new Date().toISOString(),
            actionAt: action.timestamp,
            layout: action.layout.profile ?? 'Focus Layout',
            monitor: action.layout.monitor,
            undone: action.undone,
            changes: action.changes.map(({app, before, after}) => ({app, before, after})),
        };
        try {
            if (GLib.mkdir_with_parents(directory, 0o700) !== 0)
                throw new Error('Could not create the feedback directory.');
            const stream = Gio.File.new_for_path(path).append_to(Gio.FileCreateFlags.PRIVATE, null);
            try {
                stream.write_all(new TextEncoder().encode(JSON.stringify(entry) + '\n'), null);
            } finally {
                stream.close(null);
            }
            Main.notify("Hick's Queue", `Saved layout flag to ${path}`);
        } catch (error) {
            Main.notify("Hick's Queue", `Could not save layout flag: ${error.message}`);
        }
    }

    _beginQueueResize(win, op) {
        const layout = this._currentLayout();
        if (this._peek || !layout?.lanes || !layout.queueArea || !layout.placements.has(win))
            return;
        // Super + middle drag adds Mutter's unconstrained flag to the direction.
        const unconstrained = Meta.GrabOp.MOVING_UNCONSTRAINED & ~Meta.GrabOp.MOVING;
        const resizing = Object.entries(Meta.GrabOp).some(([name, value]) =>
            value === (op & ~unconstrained) && name.includes('RESIZING_'));
        if (resizing)
            this._queueResize = {layout, win, before: win.get_frame_rect()};
    }

    _endQueueResize(win) {
        const drag = this._queueResize;
        if (!drag)
            return;
        this._queueResize = null;
        const {layout, before} = drag;
        if (drag.win === win && layout === this._currentLayout() && layout.placements.has(win))
            this._resizeQueueDividers(layout, win, before, win.get_frame_rect());
        this._scheduleFocusLayout();
    }

    _resizeQueueDividers(layout, win, before, after) {
        // Only changed interior edges count. Corners can move both dividers.
        const {x, y, width, height} = layout.queueArea;
        const clamp = ratio => Math.max(0.2, Math.min(0.8, ratio));
        const ref = layout.references.indexOf(win);
        if (layout.main && layout.references.length) {
            const edge = frame => win === layout.main ? frame.x + frame.width : frame.x;
            if (edge(before) !== edge(after))
                layout.focusRatio = clamp((edge(after) - x) / width);
        }
        if (ref >= 0 && layout.references.length === 2) {
            const edge = frame => ref === 0 ? frame.y + frame.height : frame.y;
            if (edge(before) !== edge(after))
                layout.topRatio = clamp((edge(after) - y) / height);
        }
    }

    _queueRect(layout, win) {
        const {x, y, width, height} = layout.queueArea;
        const left = layout.main && layout.references.length
            ? Math.round(width * (layout.focusRatio ?? 2 / 3)) : 0;
        if (win === layout.main)
            return [x, y, left || width, height];
        const top = layout.references.length === 2
            ? Math.round(height * (layout.topRatio ?? 0.5)) : height;
        if (win === layout.references[0])
            return [x + left, y, width - left, top];
        return [x + left, y + top, width - left, height - top];
    }

    _applyQueueLayout(layout, sidebarWidth) {
        const windows = this._getWorkspaceWindows(this._activeWorkspaceIndex())
            .filter(win => this._canTile(win, layout));
        const eligible = new Set(windows);
        const {focus, reference} = layout.lanes;

        for (const lane of [focus, reference]) {
            lane.waiting = lane.waiting.filter(win => eligible.has(win));
            lane.slots = lane.slots.map(win => win && !eligible.has(win)
                ? lane.waiting.shift() ?? null : win);
        }
        const focused = this._focusedWorkspaceWindow();
        for (const win of windows) {
            if (win.minimized || this._laneForWindow(layout, win))
                continue;
            if (win === focused || !focus.slots[0])
                this._showInLane(focus, win);
            else
                focus.waiting.push(win);
        }

        layout.main = focus.slots[0];
        layout.references = reference.slots.filter(Boolean);
        const shown = [layout.main, ...layout.references].filter(Boolean);
        if (shown.length) {
            const workArea = shown[0].get_work_area_for_monitor(layout.monitor);
            layout.queueArea = {x: workArea.x, y: workArea.y,
                width: workArea.width - sidebarWidth, height: workArea.height};
            this._evicting = true;
            try {
                const split = reference.slots.length === 2 && layout.references.length === 2;
                const count = layout.main && layout.references.length ? (split ? 3 : 2) : 1;
                const placements = new Map();
                for (const [index, win] of shown.entries()) {
                    this._trackWindow(win);
                    layout.hidden.delete(win);
                    if (win.minimized)
                        win.unminimize();
                    this._placeWindow(win, ...this._queueRect(layout, win));
                    placements.set(win, {count, index});
                }
                layout.placements = placements;
                if (placements.has(layout.activateNext))
                    layout.activateNext.activate(global.get_current_time());
                for (const win of windows) {
                    if (!win.minimized && !placements.has(win)) {
                        this._trackWindow(win);
                        layout.hidden.add(win);
                        win.minimize();
                    }
                }
            } finally {
                this._evicting = false;
            }
        } else {
            layout.placements = new Map();
        }
        layout.activateNext = null;
        this._recordLayoutChange(layout, windows);
        this._updateIndicator();
    }

    _applyFocusLayout(layout, sidebarWidth = 0) {
        if (layout.lanes) {
            this._applyQueueLayout(layout, sidebarWidth);
            return;
        }
        const windows = this._getWorkspaceWindows(this._activeWorkspaceIndex())
            .filter(win => this._canTile(win, layout));
        const visible = windows.filter(win => !win.minimized);
        for (const win of visible) {
            this._trackWindow(win);
            layout.hidden.delete(win);
        }
        layout.references = layout.references.filter(win => visible.includes(win));

        const locked = this._lockedWindows(layout, visible);
        const references = [...new Set([...locked.keys(), ...layout.references])].slice(0, 3);
        const orderedReferences = [...layout.references.filter(win => references.includes(win)),
            ...references.filter(win => !layout.references.includes(win))];
        const focused = global.display.get_focus_window();
        const candidates = visible.filter(win => !references.includes(win));
        if (!layout.keepMain && candidates.includes(focused))
            layout.main = focused;
        else if (!candidates.includes(layout.main))
            layout.main = candidates[0] ?? null;
        layout.keepMain = false;

        if (!layout.main) {
            const previous = [...layout.hidden].reverse().find(win => windows.includes(win) && !references.includes(win));
            if (previous) {
                layout.hidden.delete(previous);
                this._evicting = true;
                try {
                    previous.unminimize();
                    layout.main = previous;
                } finally {
                    this._evicting = false;
                }
            }
        }

        const shown = [layout.main, ...orderedReferences].filter(Boolean);
        if (!shown.length) {
            layout.placements = new Map();
            this._recordLayoutChange(layout, windows);
            this._updateIndicator();
            return;
        }
        const workArea = shown[0].get_work_area_for_monitor(layout.monitor);
        const area = {
            x: workArea.x, y: workArea.y, width: workArea.width - sidebarWidth,
            height: workArea.height,
        };
        this._evicting = true;
        try {
            layout.placements = this._placeFocusWindows(shown, area, locked, layout.swapSlots);
            for (const win of candidates) {
                if (win !== layout.main) {
                    layout.hidden.add(win);
                    win.minimize();
                }
            }
        } finally {
            this._evicting = false;
        }
        this._recordLayoutChange(layout, windows);
        this._updateIndicator();
    }

    _placeFocusWindows(windows, area, locked, swapSlots) {
        const count = Math.max(windows.length, ...[...locked.values()].map(rule => rule.count));
        const slots = Array(count).fill(null);
        for (const win of windows) {
            const rule = locked.get(win);
            if (rule?.count === count)
                slots[rule.index] = win;
        }

        for (const win of windows) {
            const slot = swapSlots?.get(win);
            if (slot?.count === count && !slots[slot.index] && !slots.includes(win))
                slots[slot.index] = win;
        }

        const remaining = windows.filter(win => !slots.includes(win));
        if (count === 3 && !slots[0] && remaining.length &&
            this._appLayoutRole(remaining[0]) === 'compact') {
            const index = remaining.findIndex(win => this._appLayoutRole(win) === 'wide');
            if (index > 0)
                remaining.unshift(remaining.splice(index, 1)[0]);
        }
        const placements = new Map();
        for (let index = 0; index < count; index++) {
            const win = slots[index] ?? remaining.shift();
            if (!win)
                continue;
            const rect = this._slotRect(area, count, index);
            this._placeWindow(win, ...rect);
            placements.set(win, {count, index});
        }
        return placements;
    }

    _slotRect({x, y, width, height}, count, index) {
        if (count === 4) {
            const left = Math.round(width * 0.55);
            const top = Math.round(height * 0.62);
            const right = index % 2 === 1;
            const bottom = index >= 2;
            return [x + (right ? left : 0), y + (bottom ? top : 0),
                right ? width - left : left, bottom ? height - top : top];
        }
        const wide = count > 1 ? Math.round(width * 2 / 3) : width;
        if (index === 0)
            return [x, y, wide, height];
        const top = Math.round(height * (index - 1) / (count - 1));
        const bottom = Math.round(height * index / (count - 1));
        return [x + wide, y + top, width - wide, bottom - top];
    }

    _appLayoutRole(win) {
        const identity = this._windowIdentity(win);
        if (/terminal|ptyxis|kitty|alacritty|wezterm|obsidian|notepad|texteditor|gedit|slack|discord/.test(identity))
            return 'compact';
        if (/chrome|chromium|firefox|code|antigravity|chatgpt|claude/.test(identity))
            return 'wide';
        return 'neutral';
    }

    _maximizeFlags(win) {
        return win.get_maximize_flags ? win.get_maximize_flags() : win.get_maximized();
    }

    _restoreMaximizeFlags(win, flags) {
        if (win.set_maximize_flags)
            win.set_maximize_flags(flags);
        else
            win.maximize(flags);
    }

    _placeWindow(win, x, y, width, height) {
        if (this._maximizeFlags(win)) {
            if (win.get_maximize_flags)
                win.unmaximize();
            else
                win.unmaximize(Meta.MaximizeFlags.BOTH);
        }
        const frame = win.get_frame_rect();
        if (frame.x !== x || frame.y !== y || frame.width !== width || frame.height !== height)
            win.move_resize_frame(false, x, y, width, height);
    }

    _restoreLayoutWindows(layout) {
        this._evicting = true;
        try {
            for (const win of layout.hidden)
                win.unminimize();
        } finally {
            this._evicting = false;
        }
        layout.hidden.clear();
    }

    // ── Core: Eviction ───────────────────────────────────────────────────

    _evictWindows(windows) {
        if (windows.length === 0) return;

        this._evicting = true;
        for (const win of windows) {
            if (win && !win.minimized) {
                win.minimize();

                if (this._notifyEvict) {
                    Main.notify(
                        'Hick\'s Queue',
                        `Minimized "${windowLabel(win)}" — queue full`
                    );
                }
            }
        }
        this._evicting = false;
    }

    _enforce(queue) {
        const excess = queue.length - this._windowSize;
        if (excess <= 0) return;

        const toEvict = [];
        for (let i = 0; i < excess; i++) {
            const win = queue.queue[i];
            if (win) toEvict.push(win);
        }

        const keep = queue.queue.slice(excess);
        queue.clear();
        for (const w of keep) {
            queue.push(w, this._windowSize);
        }

        this._evictWindows(toEvict);
    }

    // ── Indicator ────────────────────────────────────────────────────────

    _syncQueueBindings(active) {
        if (!active) {
            for (const key of this._queueBindings)
                Main.wm.removeKeybinding(key);
            this._queueBindings.clear();
            return;
        }
        for (const key of ['queue-set-focus', 'queue-set-reference', 'queue-save-place', 'queue-peek']) {
            if (this._queueBindings.has(key))
                continue;
            try {
                const action = Main.wm.addKeybinding(key, this._settings,
                    Meta.KeyBindingFlags.IGNORE_AUTOREPEAT ?? Meta.KeyBindingFlags.NONE,
                    Shell.ActionMode.NORMAL, () => this._runQueueShortcut(key));
                if (action !== Meta.KeyBindingAction.NONE)
                    this._queueBindings.add(key);
                else
                    console.warn(`[HicksQueue] Could not register ${key}`);
            } catch (error) {
                console.warn(`[HicksQueue] Could not register ${key}: ${error.message}`);
            }
        }
    }

    _shortcutMenuChanged(open) {
        // GNOME filters NORMAL bindings while a panel menu owns the keyboard.
        // Only allow POPUP while our own menu is open.
        const mode = Shell.ActionMode.NORMAL | (open ? Shell.ActionMode.POPUP : 0);
        for (const key of this._queueBindings)
            Main.wm.allowKeybinding(key, mode);
    }

    _shortcutLabel(key) {
        const binding = this._settings.get_strv(key).find(Boolean);
        if (!this._queueBindings.has(key) || !binding)
            return 'Unavailable';
        return binding.replace(/<Shift>/gi, '⇧ ').replace(/<([^>]+)>/g, '$1 ')
            .replace(/\b[a-z]$/i, letter => letter.toUpperCase());
    }

    _runQueueShortcut(key) {
        const win = this._focusedWorkspaceWindow();
        if (this._indicator?.menu.isOpen)
            this._indicator.menu.close();
        if (this._peek || this._workspaceDialog)
            return;
        const layout = this._currentLayout();
        if (key === 'queue-peek') {
            const next = layout?.lanes?.focus.waiting[0];
            if (next?.minimized)
                this._startPeek(next, 'focus', true);
            else
                Main.notify("Hick's Queue", 'Peek needs another window waiting in Focus.');
            return;
        }
        if (key === 'queue-save-place') {
            if (!layout?.lanes)
                this._toggleQueueLayout();
            this._savePlace();
            return;
        }
        if (!win || win.minimized || !this._canTile(win, this._layoutContext())) {
            Main.notify("Hick's Queue", 'Select a resizable window on the layout monitor first.');
            return;
        }
        const lane = key === 'queue-set-focus' ? 'focus' : 'reference';
        if (layout?.lanes?.[lane].slots.includes(win)) {
            Main.notify("Hick's Queue", lane === 'focus' ? 'Already in Focus.' : 'Already in Reference.');
            return;
        }
        if (!layout?.lanes)
            this._toggleQueueLayout();
        this._assignQueueWindow(lane, win);
    }

    _updateIndicator() {
        if (!this._indicator) return;

        const queue = this._activeQueue();
        if (this._paused && !this._currentLayout()) {
            const visible = this._getWorkspaceWindows(this._activeWorkspaceIndex())
                .filter(win => !win.minimized);
            queue.rebuild(visible);
        }
        const cooling = queue.coolingWindow;
        const coolingName = cooling ? this._name(cooling) : null;

        this._indicator.update(
            queue.length,
            this._windowSize,
            coolingName,
            this._paused
        );
    }
}
