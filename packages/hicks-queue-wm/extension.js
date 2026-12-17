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
const HICKS_DBUS_PATH = '/org/gnome/Shell/Extensions/HicksQueue';
const HICKS_DBUS_IFACE = `
<node>
  <interface name="org.disclosures.HicksQueue1">
    <method name="AgentCall">
      <arg type="s" direction="in" name="request"/>
      <arg type="s" direction="out" name="response"/>
    </method>
  </interface>
</node>`;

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
        this._pinWaiting = [];
        this._sidebar = null;
        this._sidebarTimer = 0;
        this._menuTargetWin = null;
        this._identityCache = new WeakMap();
        this._ignoreClassCache = null;
        this._ignoreClassCacheSrc = null;
        this._ignoreClassCacheLen = -1;
        this._cachedNamedWorkspaces = null;
        this._cachedPlacementRules = null;
        this._cachedSavedReferences = null;
        this._resizeGrabOps = null;
        this._chromeAppCache = new Map();
        this._programCache = new Map();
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

        this._agentWindowIds = new WeakMap();
        this._nextAgentWinId = 1;
        this._dbusImpl = null;
        if (typeof Gio !== 'undefined' && Gio.DBusExportedObject && Gio.DBus?.session) {
            try {
                this._dbusImpl = Gio.DBusExportedObject.wrapJSObject(HICKS_DBUS_IFACE, this);
                this._dbusImpl.export(Gio.DBus.session, HICKS_DBUS_PATH);
            } catch (error) {
                console.warn(`[HicksQueue] Could not export D-Bus service: ${error.message}`);
            }
        }

        console.log('[HicksQueue] Enabled — window-size=%d', this._windowSize);
    }

    disable() {
        if (this._dbusImpl) {
            try { this._dbusImpl.unexport(); } catch (_e) {}
            this._dbusImpl = null;
        }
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
        this._pinWaiting = [];
        this._menuTargetWin = null;
        this._cachedNamedWorkspaces = null;
        this._cachedPlacementRules = null;
        this._cachedSavedReferences = null;
        this._chromeAppCache?.clear();
        this._programCache?.clear();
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
                this._pinWaiting ??= [];
                if (pin === this._sidebar) {
                    if (win.minimized) {
                        if (this._pinWaiting.length > 0)
                            this._advancePinOnMinimize(pin);
                        else
                            this._setSidebarCollapsed(true);
                    } else if (pin.collapsed) {
                        this._setSidebarCollapsed(false);
                    }
                } else if (!win.minimized) {
                    this._showPin(pin);
                }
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
        ids.push(win.connect('notify::wm-class', () => this._identityCache?.delete(win)));
        ids.push(win.connect('unmanaged', () => {
            this._identityCache?.delete(win);
            if (this._lastFocused === win) this._lastFocused = null;
            if (this._menuTargetWin === win) this._menuTargetWin = null;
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
                if (layout.lanes) {
                    for (const lane of Object.values(layout.lanes)) {
                        const idx = lane.slots.indexOf(win);
                        if (idx >= 0)
                            lane.slots[idx] = lane.waiting.shift() ?? null;
                        lane.waiting = lane.waiting.filter(candidate => candidate !== win);
                    }
                }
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
        if (!win) return;
        if (this._pins.has(win)) {
            this._lastFocused = win;
            return;
        }
        if (!isNormalWindow(win)) return;
        this._lastFocused = win;
        const layout = this._currentLayout();
        if (layout) {
            if (layout.lanes) {
                if (layout.lanes.focus.slots.includes(win) ||
                    layout.lanes.reference.slots.includes(win))
                    return;
            } else if (win === layout.main || layout.references?.includes(win)) {
                return;
            }
            if (this._isIgnored(win) || !this._canTile(win, layout, true))
                return;
            this._scheduleFocusLayout();
            return;
        }
        if (this._isIgnored(win)) return;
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
            this._cachedPlacementRules = null;
            this._scheduleFocusLayout();
            break;
        case 'named-workspaces':
            this._cachedNamedWorkspaces = null;
            this._updateIndicator();
            break;
        case 'saved-reference-pair':
            this._cachedSavedReferences = null;
            break;
        case 'ignore-classes':
            this._ignoreClasses = this._settings.get_strv('ignore-classes');
            this._ignoreClassCache = null;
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

    _toggleFocusRatio() {
        const layout = this._currentLayout();
        if (!layout?.lanes)
            return;
        const current = layout.focusRatio ?? 2 / 3;
        layout.focusRatio = Math.abs(current - 2 / 3) < 0.03 ? 0.5 : 2 / 3;
        this._scheduleFocusLayout();
    }

    _cycleLane(key) {
        if (key === 'pinned') {
            this._cyclePinQueue();
            return;
        }
        const layout = this._currentLayout();
        const lane = layout?.lanes?.[key];
        if (!lane || lane.waiting.length === 0)
            return;
        const next = lane.waiting.shift();
        const current = lane.slots[0];
        if (current)
            lane.waiting.push(current);
        lane.slots[0] = next;
        layout.activateNext = next;
        this._scheduleFocusLayout();
    }

    _targetWindow() {
        const candidate = this._menuTargetWin;
        const workspace = global.workspace_manager.get_active_workspace();
        if (candidate) {
            if (this._pins.has(candidate))
                return candidate;
            if (isNormalWindow(candidate) && candidate.located_on_workspace?.(workspace))
                return candidate;
        }
        const focused = this._focusedWorkspaceWindow();
        if (focused)
            return focused;
        if (this._sidebar && !this._sidebar.collapsed)
            return this._sidebar.win;
        return null;
    }

    _windowRole(win) {
        if (!win)
            return null;
        if (this._pins.has(win))
            return 'pinned';
        const layout = this._currentLayout();
        if (layout?.lanes) {
            if (layout.lanes.focus.slots.includes(win) || layout.lanes.focus.waiting.includes(win))
                return 'focus';
            if (layout.lanes.reference.slots.includes(win) || layout.lanes.reference.waiting.includes(win))
                return 'reference';
        } else if (layout) {
            if (layout.main === win)
                return 'focus';
            if (layout.references?.includes(win))
                return 'reference';
        }
        return null;
    }

    _designateWindow(win = this._targetWindow(), role, preferred) {
        if (!win || this._peek)
            return;
        if (role === 'pinned') {
            this._pinWindow(win);
            return;
        }
        if (role !== 'focus' && role !== 'reference')
            return;
        if (this._pins.has(win))
            this._releasePin(this._pins.get(win));
        if (!this._canTile(win, this._layoutContext())) {
            Main.notify("Hick's Queue", 'Select a resizable window on the layout monitor first.');
            return;
        }
        if (!this._currentLayout()?.lanes)
            this._toggleQueueLayout();
        this._assignQueueWindow(role, win, preferred);
    }

    _focusedWorkspaceWindow() {
        const win = global.display.get_focus_window() ?? this._lastFocused;
        const workspace = global.workspace_manager.get_active_workspace();
        return isNormalWindow(win) && !this._pins.has(win) && win.located_on_workspace(workspace) ? win : null;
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

    _hasIgnoredClass(win) {
        if (!win) return true;
        const wmClass = win.get_wm_class();
        if (!wmClass) return false;
        const list = this._ignoreClasses;
        if (!list?.length) return false;
        if (!this._ignoreClassCache || this._ignoreClassCacheSrc !== list ||
            this._ignoreClassCacheLen !== list.length) {
            this._ignoreClassCache = new Set(list.map(cls => cls.toLowerCase()));
            this._ignoreClassCacheSrc = list;
            this._ignoreClassCacheLen = list.length;
        }
        return this._ignoreClassCache.has(wmClass.toLowerCase());
    }

    _isIgnored(win) {
        return (this._workspaceDialog && /zenity/i.test(win.get_wm_class() ?? '')) ||
            this._hasIgnoredClass(win) ||
            this._unmanagedApps.has(this._windowIdentity(win));
    }

    _placementRules() {
        if (!this._cachedPlacementRules) {
            try {
                this._cachedPlacementRules = Object.entries(
                    JSON.parse(this._settings.get_string('app-placements'))
                );
            } catch {
                this._cachedPlacementRules = [];
            }
        }
        return new Map(this._cachedPlacementRules);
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
        this._cachedPlacementRules = [...rules.entries()];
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

    _findChromeApp(name) {
        this._chromeAppCache ??= new Map();
        if (this._chromeAppCache.has(name))
            return this._chromeAppCache.get(name);
        let app = (name === 'Todoist' && Gio.DesktopAppInfo?.new?.(TODOIST_DESKTOP_ID)) || null;
        if (!app && Gio.DesktopAppInfo?.search) {
            for (const group of Gio.DesktopAppInfo.search(name)) {
                for (const id of group) {
                    if (!id.startsWith('chrome-'))
                        continue;
                    const entry = Gio.DesktopAppInfo.new(id);
                    if (entry && entry.get_name().toLowerCase() === name.toLowerCase() &&
                        /^crx_[a-p]{32}$/i.test(entry.get_startup_wm_class?.())) {
                        app = entry;
                        break;
                    }
                }
                if (app) break;
            }
        }
        if (!app) {
            app = Gio.AppInfo.get_all().find(entry => entry.get_id()?.startsWith('chrome-') &&
                entry.get_name().toLowerCase() === name.toLowerCase() &&
                /^crx_[a-p]{32}$/i.test(entry.get_startup_wm_class?.())) ?? null;
        }
        if (app)
            this._chromeAppCache.set(name, app);
        return app;
    }

    _pinChromeApp(name) {
        if (this._sidebarTimer)
            return;
        const {monitor} = this._layoutContext();
        const app = this._findChromeApp(name);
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

    _vacateFromLayouts(win) {
        for (const queue of this._queues.values())
            queue.remove(win);
        for (const layout of this._focusLayouts.values()) {
            layout.hidden.delete(win);
            layout.placements?.delete(win);
            layout.swapSlots?.delete(win);
            layout.references = layout.references.filter(reference => reference !== win);
            if (layout.main === win)
                layout.main = null;
            if (layout.lanes) {
                for (const lane of Object.values(layout.lanes)) {
                    const idx = lane.slots.indexOf(win);
                    if (idx >= 0)
                        lane.slots[idx] = lane.waiting.shift() ?? null;
                    lane.waiting = lane.waiting.filter(candidate => candidate !== win);
                }
                layout.main = layout.lanes.focus.slots[0];
                layout.references = layout.lanes.reference.slots.filter(Boolean);
            }
        }
    }

    _pinWindow(win, name = this._name(win), monitor = this._layoutContext().monitor, shortcut = null) {
        this._pinWaiting ??= [];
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
        this._vacateFromLayouts(win);

        if (win.is_fullscreen())
            win.unmake_fullscreen();
        win.stick();
        win.make_above();
        this._showPin(pin);
    }

    _showPin(pin) {
        if (!this._pins.has(pin.win))
            return;
        this._pinWaiting ??= [];
        this._pinWaiting = this._pinWaiting.filter(candidate => candidate !== pin);
        if (this._sidebar !== pin) {
            const previous = this._sidebar;
            this._sidebar = pin;
            if (previous) {
                this._removeSidebarTab(previous);
                previous.collapsed = false;
                this._pinWaiting = this._pinWaiting.filter(candidate => candidate !== previous);
                this._pinWaiting.unshift(previous);
                if (!previous.win.minimized) {
                    this._evicting = true;
                    try {
                        previous.win.minimize();
                    } finally {
                        this._evicting = false;
                    }
                }
            }
        }
        if (pin.collapsed) {
            this._setSidebarCollapsed(false);
            return;
        }
        if (pin.win.minimized) {
            this._evicting = true;
            try {
                pin.win.unminimize();
            } finally {
                this._evicting = false;
            }
        }
        this._scheduleFocusLayout();
        this._updateIndicator();
    }

    _advancePinOnMinimize(pin) {
        this._pinWaiting ??= [];
        const next = this._pinWaiting.shift();
        if (!next)
            return;
        this._removeSidebarTab(pin);
        pin.collapsed = false;
        this._pinWaiting.push(pin);
        this._sidebar = next;
        next.collapsed = false;
        this._evicting = true;
        try {
            if (next.win.minimized)
                next.win.unminimize();
            if (this._lastFocused === pin.win)
                next.win.activate?.(global.get_current_time?.() ?? 0);
        } finally {
            this._evicting = false;
        }
        this._scheduleFocusLayout();
        this._updateIndicator();
    }

    _cyclePinQueue() {
        if (!this._sidebar)
            return;
        this._pinWaiting ??= [];
        if (this._pinWaiting.length === 0) {
            this._setSidebarCollapsed(!this._sidebar.collapsed);
            return;
        }
        const current = this._sidebar;
        const next = this._pinWaiting.shift();
        this._removeSidebarTab(current);
        current.collapsed = false;
        this._pinWaiting.push(current);
        this._sidebar = next;
        next.collapsed = false;
        this._evicting = true;
        try {
            if (!current.win.minimized)
                current.win.minimize();
            if (next.win.minimized)
                next.win.unminimize();
            next.win.activate?.(global.get_current_time?.() ?? 0);
        } finally {
            this._evicting = false;
        }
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
        this._pinWaiting = (this._pinWaiting ?? []).filter(candidate => candidate !== pin);
        if (pin === this._sidebar) {
            this._removeSidebarTab(pin);
            this._sidebar = null;
            const next = this._pinWaiting.shift() ?? this._pins.values().next().value;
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
        if (!this._cachedSavedReferences) {
            try {
                const saved = JSON.parse(this._settings.get_string('saved-reference-pair'));
                this._cachedSavedReferences = Array.isArray(saved)
                    ? saved.filter(entry => typeof entry?.app === 'string' && typeof entry?.title === 'string').slice(0, 2)
                    : [];
            } catch {
                this._cachedSavedReferences = [];
            }
        }
        return this._cachedSavedReferences;
    }

    _saveReferencePair() {
        const layout = this._currentLayout();
        if (layout?.references.length !== 2)
            return;
        const pair = layout.references.map(win => ({
            app: this._windowIdentity(win), title: win.get_title() ?? '',
        }));
        this._cachedSavedReferences = pair;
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
        this._identityCache ??= new WeakMap();
        let cached = this._identityCache.get(win);
        if (cached === undefined) {
            cached = [win.get_wm_class(), win.get_wm_class_instance(),
                win.get_gtk_application_id()].filter(Boolean).join(' ').toLowerCase();
            this._identityCache.set(win, cached);
        }
        return cached;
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
            .filter(win => this._canTile(win, context, true))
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
        if (!this._cachedNamedWorkspaces) {
            try {
                const entries = JSON.parse(this._settings.get_string('named-workspaces'));
                this._cachedNamedWorkspaces = Array.isArray(entries) ? entries.filter(entry =>
                    typeof entry?.id === 'string' && typeof entry.name === 'string' &&
                    typeof entry.folder === 'string' && GLib.path_is_absolute(entry.folder)) : [];
            } catch {
                this._cachedNamedWorkspaces = [];
            }
        }
        return this._cachedNamedWorkspaces;
    }

    _saveNamedWorkspaces(workspaces) {
        this._cachedNamedWorkspaces = workspaces;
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

    _programPath(name) {
        this._programCache ??= new Map();
        if (!this._programCache.has(name))
            this._programCache.set(name, GLib.find_program_in_path(name) ?? null);
        return this._programCache.get(name);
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
            command: [this._programPath('code') ?? '/snap/bin/code', '--new-window',
                ...(inProject ? [editorTarget] : [])],
        };
        const terminalCommand = this._programPath('gnome-terminal')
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

    _canTile(win, layout, prechecked = false) {
        if (!prechecked && (!isNormalWindow(win) || this._pins.has(win) || this._isIgnored(win)))
            return false;
        return !win.is_on_all_workspaces() && !win.is_fullscreen() &&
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
        const pinOrder = [
            ...(this._sidebar ? [this._sidebar.win] : []),
            ...(this._pinWaiting ?? []).map(pin => pin.win),
        ];
        return {
            state: captureLayout(layout),
            frames: new Map(windows.map(win => [win, this._windowState(win)])),
            active: this._focusedWorkspaceWindow(),
            sidebar: this._sidebar?.win,
            pinOrder,
            collapsed: this._sidebar?.collapsed,
        };
    }

    _beforeStart(layout, context, previous) {
        const saved = this._snapshot(previous ?? layout, this._layoutWindows(context));
        saved.start = true;
        saved.previousLayout = previous;
        return saved;
    }

    _savePlaceImmediate(note = '', overwrite = false) {
        let layout = this._currentLayout();
        if (!layout?.lanes) {
            this._toggleQueueLayout();
            layout = this._currentLayout();
        }
        if (!layout?.lanes || this._peek)
            return null;
        if (layout.checkpoint && !overwrite)
            return null;
        const saved = this._snapshot(layout, this._layoutWindows(this._layoutContext()));
        saved.label = layout.main ? this._name(layout.main) : 'Queue';
        saved.note = String(note ?? '').trim().slice(0, 160);
        layout.checkpoint = saved;
        this._updateIndicator();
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
        const samePins = (a, b) => (a?.length ?? 0) === (b?.length ?? 0) &&
            (a ?? []).every((win, idx) => win === b?.[idx]);
        const pinChanged = previous && (!samePins(previous.pinOrder, next.pinOrder) ||
            (previous.sidebar && previous.sidebar === next.sidebar &&
                previous.collapsed !== next.collapsed));
        if (!previous || layout.restoring || (!pinChanged && sameLayout(previous.state, next.state))) {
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

    _restorePinSnapshot(saved) {
        if (!saved?.pinOrder?.length || !this._pins.size)
            return;
        const ordered = saved.pinOrder
            .map(win => this._pins.get(win))
            .filter(Boolean);
        for (const pin of this._pins.values()) {
            if (!ordered.includes(pin))
                ordered.push(pin);
        }
        if (!ordered.length)
            return;
        const [active, ...waiting] = ordered;
        const prev = this._sidebar;
        if (prev && prev !== active) {
            this._removeSidebarTab(prev);
            prev.collapsed = false;
        }
        this._sidebar = active;
        this._pinWaiting = waiting;
        this._evicting = true;
        try {
            for (const pin of waiting) {
                this._removeSidebarTab(pin);
                pin.collapsed = false;
                if (!pin.win.minimized)
                    pin.win.minimize();
            }
            if (!saved.collapsed && active.win.minimized)
                active.win.unminimize();
        } finally {
            this._evicting = false;
        }
        this._setSidebarCollapsed(Boolean(saved.collapsed));
    }

    _restoreSnapshot(layout, saved) {
        const live = this._layoutWindows(this._layoutContext()).filter(win =>
            !layout.lanes || !win.minimized || this._laneForWindow(layout, win) ||
            this._laneForWindow(saved.state, win));
        restoreLayout(layout, saved.state, live);
        if (saved.pinOrder?.length)
            this._restorePinSnapshot(saved);
        else if (saved.sidebar && saved.sidebar === this._sidebar?.win)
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
            const file = Gio.File.new_for_path(path);
            const payload = new TextEncoder().encode(JSON.stringify(entry) + '\n');
            if (file.append_to_async) {
                file.append_to_async(Gio.FileCreateFlags.PRIVATE, GLib.PRIORITY_DEFAULT, null, (source, res) => {
                    try {
                        const stream = source.append_to_finish(res);
                        const bytes = new GLib.Bytes(payload);
                        stream.write_bytes_async(bytes, GLib.PRIORITY_DEFAULT, null, (out, writeRes) => {
                            try {
                                out.write_bytes_finish(writeRes);
                                Main.notify("Hick's Queue", `Saved layout flag to ${path}`);
                            } catch (error) {
                                Main.notify("Hick's Queue", `Could not save layout flag: ${error.message}`);
                            } finally {
                                out.close_async(GLib.PRIORITY_DEFAULT, null, (s, closeRes) => {
                                    try { s.close_finish(closeRes); } catch (_e) {}
                                });
                            }
                        });
                    } catch (error) {
                        Main.notify("Hick's Queue", `Could not save layout flag: ${error.message}`);
                    }
                });
            } else {
                const stream = file.append_to(Gio.FileCreateFlags.PRIVATE, null);
                try {
                    stream.write_all(payload, null);
                } finally {
                    stream.close(null);
                }
                Main.notify("Hick's Queue", `Saved layout flag to ${path}`);
            }
        } catch (error) {
            Main.notify("Hick's Queue", `Could not save layout flag: ${error.message}`);
        }
    }

    _isResizeGrabOp(op) {
        if (!this._resizeGrabOps) {
            this._resizeGrabOps = new Set();
            for (const [name, value] of Object.entries(Meta.GrabOp)) {
                if (name.includes('RESIZING_'))
                    this._resizeGrabOps.add(value);
            }
        }
        const unconstrained = Meta.GrabOp.MOVING_UNCONSTRAINED & ~Meta.GrabOp.MOVING;
        return this._resizeGrabOps.has(op & ~unconstrained);
    }

    _beginQueueResize(win, op) {
        const layout = this._currentLayout();
        if (this._peek || !layout?.lanes || !layout.queueArea || !layout.placements.has(win))
            return;
        if (this._isResizeGrabOp(op))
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
            .filter(win => this._canTile(win, layout, true));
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
            .filter(win => this._canTile(win, layout, true));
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
        for (const key of ['queue-set-focus', 'queue-set-reference', 'queue-set-pin',
            'queue-swap', 'queue-save-place', 'queue-peek']) {
            if (this._queueBindings.has(key))
                continue;
            if (!this._settings.get_strv(key)?.some(Boolean))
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
        if (open) {
            const focused = global.display.get_focus_window() ?? this._lastFocused;
            this._menuTargetWin = focused && (this._pins.has(focused) || isNormalWindow(focused))
                ? focused : null;
        }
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
        const focused = global.display.get_focus_window() ?? this._lastFocused;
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
        if (key === 'queue-set-pin') {
            if (focused && this._pins.has(focused) && this._sidebar?.win === focused && !this._sidebar.collapsed) {
                this._cyclePinQueue();
            } else if (win) {
                this._pinWindow(win);
            } else if (this._sidebar) {
                this._cyclePinQueue();
            } else {
                Main.notify("Hick's Queue", 'Select a resizable window to pin first.');
            }
            return;
        }
        if (key === 'queue-swap') {
            const ref = layout?.references?.[0];
            if (ref && this._canSwapReference(ref, layout))
                this._swapReference(ref);
            else
                Main.notify("Hick's Queue", 'Swap needs both a Focus and a Reference window.');
            return;
        }
        const lane = key === 'queue-set-focus' ? 'focus' : 'reference';
        if (focused && this._pins.has(focused)) {
            this._designateWindow(focused, lane);
            return;
        }
        if (!win || win.minimized || !this._canTile(win, this._layoutContext())) {
            Main.notify("Hick's Queue", 'Select a resizable window on the layout monitor first.');
            return;
        }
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

    // ── Local D-Bus Agent Bridge (for MCP / AGY / Codex integrations) ────

    _windowAgentId(win) {
        const nativeId = win?.get_id?.();
        if (typeof nativeId === 'number' || (typeof nativeId === 'string' && nativeId.length > 0))
            return nativeId;
        this._agentWindowIds ??= new WeakMap();
        let id = this._agentWindowIds.get(win);
        if (id === undefined) {
            id = this._nextAgentWinId = (this._nextAgentWinId ?? 0) + 1;
            this._agentWindowIds.set(win, id);
        }
        return id;
    }

    _agentAllWindows() {
        const context = this._layoutContext();
        const wsWindows = this._getWorkspaceWindows(context.workspace.index());
        const pins = [
            ...(this._sidebar ? [this._sidebar.win] : []),
            ...(this._pinWaiting ?? []).map(pin => pin.win),
        ];
        const all = [];
        for (const win of [...wsWindows, ...pins]) {
            if (win && !all.includes(win))
                all.push(win);
        }
        return all;
    }

    _agentFindWindow(spec, used = new Set()) {
        const candidates = this._agentAllWindows().filter(win => !used.has(win));
        if (spec?.windowId !== undefined && spec.windowId !== null) {
            const target = String(spec.windowId);
            const exact = candidates.find(win => String(this._windowAgentId(win)) === target);
            if (exact)
                return exact;
        }
        if (typeof spec?.app === 'string' && spec.app.trim()) {
            const needle = spec.app.trim().toLowerCase();
            const exact = candidates.find(win =>
                this._windowIdentity(win).split(/\s+/).includes(needle));
            if (exact)
                return exact;
            const partial = candidates.find(win =>
                this._windowIdentity(win).includes(needle) ||
                (this._nicknames?.get(win) ?? '').toLowerCase().includes(needle));
            if (partial)
                return partial;
        }
        return null;
    }

    _agentState(includeTitles = false) {
        const layout = this._currentLayout();
        const named = this._currentNamedWorkspace();
        const isPrivate = Boolean(named?.private);
        const allowTitles = Boolean(includeTitles && !isPrivate);
        const workspaceWindows = this._agentAllWindows();
        const describeWindow = win => {
            const role = this._windowRole(win);
            let laneState = 'unassigned';
            let slot = null;
            if (role === 'pinned') {
                const pin = this._pins.get(win);
                if (this._sidebar?.win === win) {
                    laneState = pin?.collapsed ? 'collapsed' : 'active';
                    slot = 0;
                } else {
                    laneState = 'waiting';
                    slot = (this._pinWaiting ?? []).findIndex(p => p.win === win);
                }
            } else if (layout?.lanes && role) {
                const lane = layout.lanes[role];
                const slotIdx = lane.slots.indexOf(win);
                if (slotIdx >= 0) {
                    laneState = 'active';
                    slot = slotIdx;
                } else {
                    const waitIdx = lane.waiting.indexOf(win);
                    if (waitIdx >= 0) {
                        laneState = 'waiting';
                        slot = waitIdx;
                    }
                }
            } else if (layout && role) {
                laneState = 'active';
                slot = role === 'focus' ? 0 : layout.references.indexOf(win);
            }
            const nickname = this._nicknames?.get(win) ?? null;
            return {
                id: this._windowAgentId(win),
                app: this._windowIdentity(win),
                nickname,
                ...(allowTitles ? {title: win.get_title?.() ?? ''} : {}),
                role,
                laneState,
                slot,
                minimized: Boolean(win.minimized),
            };
        };

        return {
            ok: true,
            backend: 'gnome-dbus',
            mode: layout ? (layout.lanes ? 'queue' : 'focus') : 'fifo',
            focusRatio: layout?.focusRatio ?? 2 / 3,
            topRatio: layout?.topRatio ?? 0.5,
            splitReference: Boolean(layout?.lanes && layout.lanes.reference.slots.length === 2),
            pinCollapsed: Boolean(this._sidebar?.collapsed),
            checkpoint: layout?.checkpoint ? {
                active: true,
                label: isPrivate ? 'Saved place' : layout.checkpoint.label,
                note: isPrivate ? '' : (layout.checkpoint.note ?? ''),
            } : {active: false},
            currentWorkspace: {
                index: this._activeWorkspaceIndex(),
                namedWorkspace: named ? {
                    id: named.id,
                    name: named.name,
                    preset: named.preset ?? null,
                    private: Boolean(named.private),
                    hasRememberedQueue: Boolean(named.queue),
                } : null,
            },
            namedWorkspaces: this._namedWorkspaces().map(entry => ({
                id: entry.id,
                name: entry.name,
                folder: entry.folder,
                preset: entry.preset ?? null,
                private: Boolean(entry.private),
                queue: entry.queue ?? null,
            })),
            windows: workspaceWindows.map(describeWindow),
            pinQueue: [
                ...(this._sidebar ? [{
                    id: this._windowAgentId(this._sidebar.win),
                    name: isPrivate ? this._windowIdentity(this._sidebar.win) : this._sidebar.name,
                    app: this._windowIdentity(this._sidebar.win),
                    active: true,
                    collapsed: Boolean(this._sidebar.collapsed),
                }] : []),
                ...(this._pinWaiting ?? []).map(pin => ({
                    id: this._windowAgentId(pin.win),
                    name: isPrivate ? this._windowIdentity(pin.win) : pin.name,
                    app: this._windowIdentity(pin.win),
                    active: false,
                    collapsed: false,
                })),
            ],
        };
    }

    _pinnedIdentities() {
        return [
            ...(this._sidebar ? [this._sidebar.win] : []),
            ...(this._pinWaiting ?? []).map(pin => pin.win),
        ].map(win => this._windowIdentity(win)).filter(Boolean);
    }

    _handleAgentRequest(req) {
        const action = req?.action;
        if (action === 'get_state')
            return this._agentState(Boolean(req.includeTitles));

        if (action === 'designate_window') {
            const win = this._agentFindWindow(req);
            if (!win)
                return {ok: false, error: 'No matching window found on the active workspace.'};
            this._designateWindow(win, req.role, Number.isInteger(req.slot) ? req.slot : undefined);
            return this._agentState(Boolean(req.includeTitles));
        }

        if (action === 'apply_layout') {
            let named = null;
            if (req.workspaceId || req.workspaceName || req.folder) {
                const workspaces = this._namedWorkspaces();
                named = workspaces.find(entry =>
                    (req.workspaceId && entry.id === req.workspaceId) ||
                    (req.folder && entry.folder === req.folder) ||
                    (req.workspaceName && entry.name.toLowerCase() === String(req.workspaceName).toLowerCase())
                ) ?? null;
                if (!named && req.folder && GLib.path_is_absolute(req.folder) &&
                    GLib.file_test?.(req.folder, GLib.FileTest.IS_DIR)) {
                    const name = String(req.workspaceName || GLib.path_get_basename(req.folder)).trim();
                    const entry = {
                        id: GLib.uuid_string_random?.() ?? `ws-${Date.now()}`,
                        name,
                        folder: req.folder,
                        ...(req.preset ? {preset: req.preset} : {}),
                        private: req.private !== false,
                    };
                    this._saveNamedWorkspaces([...workspaces, entry]);
                    named = entry;
                }
                if (named && req.launchPreset) {
                    this._openNamedWorkspace(named.id);
                } else if (named) {
                    this._namedWorkspaceSessions.set(
                        global.workspace_manager.get_active_workspace(),
                        named.id
                    );
                }
            }

            if (!this._currentLayout()?.lanes)
                this._toggleQueueLayout();
            const layout = this._currentLayout();
            if (layout?.lanes) {
                if (typeof req.splitReference === 'boolean') {
                    const isSplit = layout.lanes.reference.slots.length === 2;
                    if (req.splitReference !== isSplit)
                        this._toggleReferenceSplit();
                }
                if (typeof req.focusRatio === 'number' && Number.isFinite(req.focusRatio))
                    layout.focusRatio = Math.max(0.2, Math.min(0.8, req.focusRatio));
            }

            const used = new Set();
            const designations = Array.isArray(req.designations) ? req.designations : [];
            const pinnedSpecs = designations.filter(d => d?.role === 'pinned');
            const laneSpecs = designations.filter(d => d?.role === 'focus' || d?.role === 'reference');

            for (const spec of laneSpecs) {
                const win = this._agentFindWindow(spec, used);
                if (!win)
                    continue;
                used.add(win);
                this._designateWindow(win, spec.role, Number.isInteger(spec.slot) ? spec.slot : undefined);
            }
            // Pin in reverse so the first listed pin becomes active in the sidebar queue.
            for (const spec of [...pinnedSpecs].reverse()) {
                const win = this._agentFindWindow(spec, used);
                if (!win)
                    continue;
                used.add(win);
                this._designateWindow(win, 'pinned');
            }

            if (req.rememberForWorkspace) {
                const currentNamed = named ?? this._currentNamedWorkspace();
                if (layout?.lanes && currentNamed) {
                    const queue = rememberApps(layout.lanes, win => this._windowIdentity(win));
                    this._updateNamedWorkspace(currentNamed.id, {queue});
                }
            }
            this._scheduleFocusLayout();
            return this._agentState(Boolean(req.includeTitles));
        }

        if (action === 'save_layout') {
            if (req.mode === 'checkpoint') {
                const saved = this._savePlaceImmediate(req.note ?? '', true);
                if (!saved)
                    return {ok: false, error: 'Could not save place right now.'};
                return this._agentState(Boolean(req.includeTitles));
            }
            const layout = this._currentLayout();
            let named = this._currentNamedWorkspace();
            if (!named && req.folder && GLib.path_is_absolute(req.folder)) {
                const workspaces = this._namedWorkspaces();
                named = workspaces.find(e => e.folder === req.folder) ?? null;
                if (!named) {
                    const name = String(req.workspaceName || GLib.path_get_basename(req.folder)).trim();
                    named = {
                        id: GLib.uuid_string_random?.() ?? `ws-${Date.now()}`,
                        name,
                        folder: req.folder,
                        ...(req.preset ? {preset: req.preset} : {}),
                        private: req.private !== false,
                    };
                    this._saveNamedWorkspaces([...workspaces, named]);
                }
                this._namedWorkspaceSessions.set(
                    global.workspace_manager.get_active_workspace(),
                    named.id
                );
            }
            if (!named)
                return {ok: false, error: 'Provide a folder or activate a named workspace before saving.'};
            if (layout?.lanes) {
                const queue = rememberApps(layout.lanes, win => this._windowIdentity(win), this._pinnedIdentities());
                // Explicit app lists from the caller win over what is on screen.
                for (const [key, list] of [['focus', req.focusApps], ['reference', req.referenceApps], ['pinned', req.pinnedApps]]) {
                    if (Array.isArray(list))
                        queue[key] = list.map(String);
                }
                this._updateNamedWorkspace(named.id, {
                    queue,
                    ...(req.preset ? {preset: req.preset} : {}),
                });
            }
            return this._agentState(Boolean(req.includeTitles));
        }

        if (action === 'manage_queue') {
            const layout = this._currentLayout();
            switch (req.op) {
            case 'swap': {
                const ref = layout?.references?.[0];
                if (ref && this._canSwapReference(ref, layout))
                    this._swapReference(ref);
                break;
            }
            case 'cycle_focus':
                this._cycleLane('focus');
                break;
            case 'cycle_reference':
                this._cycleLane('reference');
                break;
            case 'cycle_pinned':
                this._cyclePinQueue();
                break;
            case 'toggle_split':
                this._toggleReferenceSplit();
                break;
            case 'toggle_ratio':
                this._toggleFocusRatio();
                break;
            case 'collapse_pin':
                this._setSidebarCollapsed(true);
                break;
            case 'expand_pin':
                this._setSidebarCollapsed(false);
                break;
            case 'resume_place':
                this._resumePlace();
                break;
            case 'discard_place':
                this._discardPlace();
                break;
            case 'undo':
                this._undoLayoutChange();
                break;
            case 'stop_layout':
                if (layout?.lanes)
                    this._toggleQueueLayout();
                else if (layout)
                    this._toggleFocusLayout();
                break;
            default:
                return {ok: false, error: `Unknown queue op: ${req.op}`};
            }
            return this._agentState(Boolean(req.includeTitles));
        }

        return {ok: false, error: `Unknown action: ${action}`};
    }

    AgentCall(requestJson) {
        try {
            const req = JSON.parse(requestJson);
            return JSON.stringify(this._handleAgentRequest(req));
        } catch (error) {
            return JSON.stringify({ok: false, error: error.message});
        }
    }
}
