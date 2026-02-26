/**
 * Hick's Queue Window Manager — GNOME Shell Extension
 *
 * FIFO queue-managed window visibility. When the number of visible (non-minimized)
 * normal windows on the active workspace exceeds `window-size`, the oldest window
 * in the queue is automatically minimized.
 *
 * Targets: GNOME Shell 46 (Ubuntu 24.04 LTS), Wayland + X11
 *
 * Signals used:
 *   global.display  'notify::focus-window'  — a window gained focus
 *   global.display  'window-created'        — a new window appeared
 *   workspace       'window-removed'        — a window left the workspace
 *   Meta.Window     'notify::minimized'     — user manually minimized/unminimized
 */

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import Gio from 'gi://Gio';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function windowLabel(win) {
    if (!win) return '?';
    return win.get_title() || win.get_wm_class() || `window-${win.get_id()}`;
}

function isNormalWindow(win) {
    if (!win) return false;
    return win.get_window_type() === Meta.WindowType.NORMAL;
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

// ─── Panel Indicator ─────────────────────────────────────────────────────────

const HicksQueueIndicator = GObject.registerClass(
class HicksQueueIndicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0.0, 'Hick\'s Queue', false);
        this._extension = extension;

        this._label = new St.Label({
            text: '⧉ 0/0',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'hicks-queue-indicator',
        });
        this.add_child(this._label);

        this._statusItem = new PopupMenu.PopupMenuItem('', {reactive: false});
        this.menu.addMenuItem(this._statusItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._pauseItem = new PopupMenu.PopupSwitchMenuItem('Paused', false);
        this._pauseItem.connect('toggled', (_item, state) => {
            this._extension._settings.set_boolean('paused', state);
        });
        this.menu.addMenuItem(this._pauseItem);

        const sizeItem = new PopupMenu.PopupSubMenuMenuItem('Window Capacity');
        for (let n = 1; n <= 8; n++) {
            const item = new PopupMenu.PopupMenuItem(`  ${n} windows`);
            item.connect('activate', () => {
                this._extension._settings.set_int('window-size', n);
            });
            sizeItem.menu.addMenuItem(item);
        }
        this.menu.addMenuItem(sizeItem);
    }

    update(queueLen, windowSize, coolingName, isPaused) {
        this._label.set_text(
            isPaused ? '⧉ ⏸' : `⧉ ${queueLen}/${windowSize}`
        );

        const cooling = coolingName ? `Next out: ${coolingName}` : 'Queue has room';
        this._statusItem.label.set_text(
            isPaused ? 'Queue paused' : cooling
        );

        this._pauseItem.setToggleState(isPaused);
    }
});

// ─── Main Extension ──────────────────────────────────────────────────────────

export default class HicksQueueExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._signalIds = [];
        this._windowSignals = new Map();
        this._queues = new Map();
        this._evicting = false;

        this._windowSize = this._settings.get_int('window-size');
        this._ignoreClasses = this._settings.get_strv('ignore-classes');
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

        this._connectSignal(global.display, 'window-created', (_display, win) => {
            this._onWindowCreated(win);
        });

        this._connectSignal(
            global.workspace_manager,
            'active-workspace-changed',
            () => this._onWorkspaceChanged()
        );

        this._seedCurrentWorkspace();

        console.log('[HicksQueue] Enabled — window-size=%d', this._windowSize);
    }

    disable() {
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
            if (this._evicting) return;
            if (win.minimized) {
                this._onWindowMinimized(win);
            } else {
                this._onWindowUnminimized(win);
            }
        }));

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

        if (!this._paused) {
            this._enforce(queue);
        }

        this._updateIndicator();
    }

    _getWorkspaceWindows(wsIndex) {
        const workspace = global.workspace_manager.get_workspace_by_index(wsIndex);
        if (!workspace) return [];

        return global.get_window_actors()
            .map(a => a.get_meta_window())
            .filter(w => w && isNormalWindow(w) && !isIgnored(w, this._ignoreClasses))
            .filter(w => w.located_on_workspace(workspace));
    }

    // ── Event handlers ───────────────────────────────────────────────────

    _onFocusChanged() {
        const win = global.display.get_focus_window();
        if (!win || !isNormalWindow(win) || isIgnored(win, this._ignoreClasses)) return;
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

    _onWindowCreated(_win) {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            return GLib.SOURCE_REMOVE;
        });
    }

    _onWindowMinimized(win) {
        const queue = this._activeQueue();
        queue.remove(win);
        this._updateIndicator();
    }

    _onWindowUnminimized(win) {
        if (this._paused) return;
        if (!isNormalWindow(win) || isIgnored(win, this._ignoreClasses)) return;

        const queue = this._activeQueue();
        const evicted = queue.push(win, this._windowSize);
        this._evictWindows(evicted);
        this._updateIndicator();
    }

    _onWorkspaceChanged() {
        this._seedCurrentWorkspace();
    }

    _onSettingsChanged(key) {
        switch (key) {
        case 'window-size':
            this._windowSize = this._settings.get_int('window-size');
            if (!this._paused) {
                this._enforce(this._activeQueue());
            }
            this._updateIndicator();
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
                this._indicator.destroy();
                this._indicator = null;
            }
            break;
        case 'notify-evict':
            this._notifyEvict = this._settings.get_boolean('notify-evict');
            break;
        case 'paused':
            this._paused = this._settings.get_boolean('paused');
            this._updateIndicator();
            break;
        }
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

    _updateIndicator() {
        if (!this._indicator) return;

        const queue = this._activeQueue();
        const cooling = queue.coolingWindow;
        const coolingName = cooling ? windowLabel(cooling) : null;

        this._indicator.update(
            queue.length,
            this._windowSize,
            coolingName,
            this._paused
        );
    }
}
