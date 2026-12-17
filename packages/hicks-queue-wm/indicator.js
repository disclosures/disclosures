import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const ROLE_ICONS = {focus: 'find-location', reference: 'view-dual', pinned: 'view-pin'};
const ROLE_LABELS = {focus: 'Focus', reference: 'Reference', pinned: 'Pinned'};

function icon(name) {
    return new St.Icon({
        icon_name: name + '-symbolic', icon_size: 16, y_align: Clutter.ActorAlign.CENTER,
    });
}

function windowIcon(win) {
    const app = Shell.WindowTracker.get_default().get_window_app(win);
    const image = app?.create_icon_texture(18) ?? icon('window-new');
    image.y_align = Clutter.ActorAlign.CENTER;
    return image;
}

function short(text, limit = 34) {
    const chars = Array.from(text.replace(/\s+/g, ' '));
    return chars.length <= limit ? chars.join('') : chars.slice(0, limit - 1).join('') + '…';
}

// A menu page replaces the list in place, without emitting the activation
// signal that closes a GNOME popup. This also avoids nested scroll areas.
const PageLink = GObject.registerClass(class PageLink extends PopupMenu.PopupMenuItem {
    _init(label, open) {
        super._init(label);
        this._open = open;
    }

    activate() {
        this._open();
    }
});

const WindowRow = GObject.registerClass(class WindowRow extends PopupMenu.PopupMenuItem {
    activate(event) {
        if (event?.type() === Clutter.EventType.BUTTON_RELEASE && event.get_button() === 3) {
            this.options();
            return;
        }
        super.activate(event);
    }
});

export const HicksQueueIndicator = GObject.registerClass(
class HicksQueueIndicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0, "Hick's Queue", false);
        this._ext = extension;
        this._label = new St.Label({
            text: '⧉ Queue', y_align: Clutter.ActorAlign.CENTER,
            style_class: 'hicks-queue-indicator',
        });
        this.add_child(this._label);

        // PopupMenu.open() refuses empty menus before emitting open-state-changed.
        this._heading("Hick's Queue");
        this.menu.connect('open-state-changed', (_menu, open) => {
            extension._shortcutMenuChanged(open);
            if (open) {
                extension._endPeek();
                extension._updateIndicator();
                this._home();
            }
        });
    }

    update(count, limit, cooling, paused) {
        const layout = this._ext._currentLayout();
        const name = this._ext._currentNamedWorkspace()?.name;
        this._queueStatus = paused ? 'Queue paused' : cooling ? 'Next out · ' + short(cooling) : 'Queue has room';
        let label = paused ? 'Paused' : count + '/' + limit;
        if (layout)
            label = name ?? (layout.lanes ? 'Queue' : 'Focus');
        if (layout?.checkpoint)
            label = '↩ Resume · ' + (name ?? layout.checkpoint.label);
        if (this._ext._peek)
            label = 'Peek';
        this._label.set_text('⧉ ' + short(label, 26));
    }

    _heading(text, symbol) {
        const heading = new PopupMenu.PopupMenuItem(text, {
            reactive: false, can_focus: false, style_class: 'hicks-heading',
        });
        heading.remove_style_class_name('popup-inactive-menu-item');
        if (symbol)
            heading.insert_child_below(icon(symbol), heading.label);
        this.menu.addMenuItem(heading);
        heading.remove_style_pseudo_class('insensitive');
        return heading;
    }

    _hint(row, key) {
        const text = this._ext._shortcutLabel(key);
        row.label.x_expand = true;
        row.add_child(new St.Label({
            text, style_class: 'hicks-shortcut', y_align: Clutter.ActorAlign.CENTER,
        }));
        row.accessible_name = row.label.text + ', ' + text;
    }

    _action(label, callback, symbol) {
        const row = this.menu.addAction(label, callback);
        row.add_style_class_name('hicks-row');
        if (symbol)
            row.insert_child_below(icon(symbol), row.label);
        return row;
    }

    _link(label, callback, symbol) {
        const row = new PageLink(label, callback);
        row.add_style_class_name('hicks-row');
        if (symbol)
            row.insert_child_below(icon(symbol), row.label);
        this.menu.addMenuItem(row);
        return row;
    }

    _page(title) {
        this.menu.removeAll();
        this._link('‹  Back to queue', () => this._home(true)).grab_key_focus();
        this._heading(title);
    }

    _button(row, content, name, callback, extraClass = null) {
        row.label.x_expand = true;
        const button = new St.Button({
            accessible_name: name, can_focus: true, reactive: true,
            style_class: extraClass ? `hicks-button ${extraClass}` : 'hicks-button',
            y_align: Clutter.ActorAlign.CENTER,
        });
        if (typeof content === 'string')
            button.label = content;
        else
            button.set_child(content);
        button.connect('clicked', callback);
        row.add_child(button);
        return button;
    }

    _shortcuts() {
        this._page('Keyboard Shortcuts');
        for (const [title, key, symbol] of [
            ['Designate as Focus', 'queue-set-focus', ROLE_ICONS.focus],
            ['Designate as Reference', 'queue-set-reference', ROLE_ICONS.reference],
            ['Pin to Sidebar / Cycle Pins', 'queue-set-pin', ROLE_ICONS.pinned],
            ['Swap Focus & Reference', 'queue-swap', 'object-flip-horizontal'],
            ['Peek at next Focus', 'queue-peek', 'view-reveal'],
            ['Save Place', 'queue-save-place', 'document-save'],
        ]) {
            const row = this._heading(title, symbol);
            row.add_style_class_name('hicks-row');
            this._hint(row, key);
        }
        this._heading('Super = Windows key or Command (⌘).');
        this._heading('⇧ = Shift. Release it to end Peek.');
    }

    _targetRoleBar(target) {
        const ext = this._ext;
        const name = ext._name(target);
        const role = ext._windowRole(target);
        const badgeText = role ? ROLE_LABELS[role] : 'Unassigned';

        const header = this._heading(short(name, 26));
        header.add_style_class_name('hicks-target-header');
        header.insert_child_below(windowIcon(target), header.label);
        header.label.x_expand = true;
        header.add_child(new St.Label({
            text: badgeText,
            style_class: role ? `hicks-badge hicks-role-${role}` : 'hicks-badge',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        const bar = new PopupMenu.PopupBaseMenuItem({
            reactive: false, can_focus: false, style_class: 'hicks-role-bar',
        });
        bar.remove_style_class_name('popup-inactive-menu-item');
        const waitingPins = ext._pinWaiting?.length ?? 0;
        const roles = [
            ['focus', 'Focus', 'hicks-role-focus', () => ext._designateWindow(target, 'focus')],
            ['reference', 'Reference', 'hicks-role-reference', () => ext._designateWindow(target, 'reference')],
            ['pinned', 'Pin', 'hicks-role-pin', () => {
                if (target === ext._sidebar?.win && waitingPins > 0)
                    ext._cyclePinQueue();
                else
                    ext._designateWindow(target, 'pinned');
            }],
        ];
        for (const [key, label, roleClass, action] of roles) {
            const active = role === key;
            const btn = new St.Button({
                label: active ? `● ${label}` : label,
                accessible_name: `Designate ${name} as ${label}`,
                can_focus: true,
                reactive: true,
                x_expand: true,
                style_class: active
                    ? `hicks-role-pill ${roleClass} hicks-role-active`
                    : `hicks-role-pill ${roleClass}`,
            });
            btn.connect('clicked', () => this._run(action));
            bar.add_child(btn);
        }
        this.menu.addMenuItem(bar);
        bar.remove_style_pseudo_class('insensitive');
    }

    _home(focus = false) {
        this.menu.removeAll();
        const ext = this._ext;
        const layout = ext._currentLayout();
        const lanes = layout?.lanes;
        const name = ext._currentNamedWorkspace()?.name;

        // Compact top bar with mode/workspace title and 1-click Shortcuts button.
        const title = lanes
            ? (name ? `Queue · ${short(name, 18)}` : 'Queue Layout')
            : layout ? short(name ?? layout.profile ?? 'Focus Layout', 22) : this._queueStatus;
        const top = this._heading(title, lanes ? ROLE_ICONS.focus : 'focus-windows');
        top.add_style_class_name('hicks-top-bar');
        this._button(top, icon('input-keyboard'), 'Keyboard Shortcuts',
            () => this._shortcuts(), 'hicks-header-btn');

        // Immediate recovery banner if a place is saved.
        if (layout?.checkpoint) {
            const saved = layout.checkpoint;
            const resume = this._action('↩  Resume · ' + short(saved.note || saved.label, 22),
                () => ext._resumePlace(), 'edit-undo');
            this._button(resume, '×', 'Discard Saved Place', () => this._run(() => ext._discardPlace()));
        }

        // Persistent anchor: active window + direct 3-role designation bar.
        const target = ext._targetWindow();
        if (target) {
            this._targetRoleBar(target);
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }

        if (lanes) {
            const hasRef = lanes.reference.slots.some(Boolean);
            for (const [key, label] of [['focus', 'Focus'], ['reference', 'Reference']]) {
                const {slots, waiting} = lanes[key];
                const shown = slots.filter(Boolean);
                const heading = this._heading(label, ROLE_ICONS[key]);
                heading.add_style_class_name(`hicks-lane-heading hicks-lane-${key}`);
                this._hint(heading, 'queue-set-' + key);

                if (key === 'focus' && hasRef) {
                    const ratio = Math.round((layout.focusRatio ?? 2 / 3) * 100);
                    this._button(heading, `${ratio}%`,
                        'Toggle Focus width between 67% and 50%',
                        () => {
                            ext._toggleFocusRatio();
                            this._home(false);
                        }, 'hicks-header-btn');
                }
                if (key === 'reference') {
                    const split = slots.length === 2;
                    this._button(heading, split ? '1 Pane' : 'Split',
                        split ? 'Use One Reference Pane' : 'Split Reference',
                        () => {
                            ext._toggleReferenceSplit();
                            this._home(false);
                        }, 'hicks-header-btn');
                }
                if (waiting.length > 0) {
                    this._button(heading, '↻', `Cycle to next ${label} window`,
                        () => this._run(() => ext._cycleLane(key)), 'hicks-header-btn');
                }

                for (const [slotIdx, win] of slots.entries()) {
                    if (win)
                        this._window(win, key, false, slots.length === 2 ? slotIdx : -1);
                }
                if (!shown.length && !waiting.length)
                    this._action('Move current here', () => ext._assignQueueWindow(key), 'list-add');
                if (waiting.length)
                    this._window(waiting[0], key, true);
                if (waiting.length > 1)
                    this._link('All ' + waiting.length + ' waiting  ›', () => this._waiting(key), 'view-list');
            }
        } else {
            if (!layout)
                this._action('Start Queue Layout', () => ext._toggleQueueLayout(), 'media-playback-start');
            const {visible, parked} = ext._queueMenuWindows();
            for (const win of visible.slice(0, 4))
                this._window(win, null, false);
            if (parked.length || visible.length > 4)
                this._link('Window Queue  ›', () => this._waiting(null), 'view-list');
            if (layout) {
                this._action('Pin Current as Reference', () => ext._pinFocusedWindow(), ROLE_ICONS.reference);
                if (layout.references.length)
                    this._action('Unpin Reference', () => ext._unpinReference(), 'list-remove');
                this._action('Start Queue Layout', () => ext._toggleQueueLayout(), 'media-playback-start');
            }
        }

        // Pinned Sidebar Queue section.
        const pinWaiting = ext._pinWaiting ?? [];
        if (ext._sidebar) {
            const totalPins = 1 + pinWaiting.length;
            const pinTitle = totalPins > 1 ? `Pinned · ${totalPins}` : 'Pinned';
            const pinHeading = this._heading(pinTitle, ROLE_ICONS.pinned);
            pinHeading.add_style_class_name('hicks-lane-heading hicks-lane-pinned');
            this._hint(pinHeading, 'queue-set-pin');
            if (pinWaiting.length > 0) {
                this._button(pinHeading, '↻ Next', 'Cycle to next pinned sidebar window',
                    () => this._run(() => ext._cyclePinQueue()), 'hicks-header-btn');
            }
            this._button(pinHeading, ext._sidebar.collapsed ? 'Expand' : 'Collapse',
                ext._sidebar.collapsed ? 'Expand Pinned Sidebar' : 'Collapse Pinned Sidebar',
                () => this._run(() => ext._setSidebarCollapsed(!ext._sidebar.collapsed)), 'hicks-header-btn');

            this._pinRow(ext._sidebar, false);
            if (pinWaiting.length > 0)
                this._pinRow(pinWaiting[0], true, 0);
            const manageLabel = pinWaiting.length > 1
                ? `All ${totalPins} pins & apps  ›`
                : 'Manage Pins  ›';
            this._link(manageLabel, () => this._pins(), ROLE_ICONS.pinned);
        } else {
            const pinLink = this._link('Pin Sidebar  ›', () => this._pins(), ROLE_ICONS.pinned);
            this._hint(pinLink, 'queue-set-pin');
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        if (lanes && !layout.checkpoint)
            this._hint(this._action('Save Place…', () => ext._savePlace(), 'document-save'), 'queue-save-place');
        const last = layout?.lastChange;
        if (last && !last.undone) {
            const undo = this._action('Undo Last Change', () => ext._undoLayoutChange(), 'edit-undo');
            if (!ext._isPrivateAction(last)) {
                this._button(undo, icon('emoji-flags'), 'Flag Last Action',
                    () => this._run(() => ext._flagLayoutChange()));
            }
        } else if (last && !ext._isPrivateAction(last)) {
            this._action('Flag Last Action', () => ext._flagLayoutChange(), 'emoji-flags');
        }

        this._link('Workspaces  ›', () => this._workspaces(), 'folder');
        this._link('Layouts  ›', () => this._layouts(), 'view-grid');
        this._link('Settings  ›', () => this._settings(), 'preferences-system');
        if (layout)
            this._action(lanes ? 'Stop Queue Layout' : 'Stop Focus Layout',
                () => lanes ? ext._toggleQueueLayout() : ext._toggleFocusLayout(), 'media-playback-stop');
        if (focus)
            this.menu.box.get_children().find(child => child.can_focus)?.grab_key_focus();
    }

    _run(callback) {
        this.menu.close();
        callback();
    }

    _window(win, key, waiting, splitSlot = -1) {
        const ext = this._ext;
        const label = ext._name(win);
        const index = key ? ext._currentLayout().lanes[key].waiting.indexOf(win) : -1;
        const activeMark = splitSlot === 0 ? '▲' : splitSlot === 1 ? '▼' : '●';
        const prefix = !waiting ? activeMark : !key ? 'Parked' : index === 0 ? 'Next' : String(index + 1);
        const row = new WindowRow(prefix + '   ' + short(label, 22));
        row.add_style_class_name('hicks-row');
        if (!waiting && key)
            row.add_style_class_name(`hicks-visible hicks-lane-${key}`);
        else if (!waiting)
            row.add_style_class_name('hicks-visible');
        row.insert_child_below(windowIcon(win), row.label);
        this.menu.addMenuItem(row);
        row.connect('activate', () => {
            if (key)
                ext._selectQueueWindow(win, key);
            else
                ext._activateQueueWindow(win);
        });
        row.accessible_name = (key ? key + ', ' : '') + (waiting ? prefix : 'Visible') + ', ' + label;

        if (waiting && key) {
            this._button(row, icon('view-reveal'), 'Peek at ' + label + ' for 3 seconds',
                () => this._run(() => ext._startPeek(win, key)));
        }
        if (ext._canSwapReference(win, ext._currentLayout())) {
            const swap = this._button(row, '⇄ Swap', 'Swap ' + label + ' with Focus',
                () => this._run(() => ext._swapReference(win)), 'hicks-swap');
            swap.add_style_class_name('hicks-swap');
        }
        if (!key) {
            this._button(row, 'F', `Designate ${label} as Focus`,
                () => this._run(() => ext._designateWindow(win, 'focus')), 'hicks-role-focus');
            this._button(row, 'R', `Designate ${label} as Reference`,
                () => this._run(() => ext._designateWindow(win, 'reference')), 'hicks-role-reference');
            this._button(row, 'P', `Pin ${label} to Sidebar`,
                () => this._run(() => ext._designateWindow(win, 'pinned')), 'hicks-role-pin');
        } else if (key === 'focus') {
            this._button(row, 'Ref', `Move ${label} to Reference`,
                () => this._run(() => ext._designateWindow(win, 'reference')), 'hicks-role-reference');
            if (!waiting) {
                this._button(row, 'Pin', `Pin ${label} to Sidebar`,
                    () => this._run(() => ext._designateWindow(win, 'pinned')), 'hicks-role-pin');
            }
        } else if (key === 'reference' && waiting) {
            this._button(row, 'Focus', `Move ${label} to Focus`,
                () => this._run(() => ext._designateWindow(win, 'focus')), 'hicks-role-focus');
        }

        const options = () => this._options(win, key, waiting);
        this._button(row, '⋯', 'Options for ' + label, options);
        row.options = options;
        row.connect('key-press-event', (_row, event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Menu &&
                !(event.get_key_symbol() === Clutter.KEY_F10 && event.get_state() & Clutter.ModifierType.SHIFT_MASK))
                return Clutter.EVENT_PROPAGATE;
            options();
            return Clutter.EVENT_STOP;
        });
    }

    _waiting(key, offset = 0) {
        const ext = this._ext;
        this._page(key ? (key === 'focus' ? 'Focus' : 'Reference') + ' · Waiting' : 'Window Queue');
        const {visible, parked} = ext._queueMenuWindows();
        const windows = key ? ext._currentLayout()?.lanes?.[key].waiting ?? [] : [...visible, ...parked];
        if (offset)
            this._link('‹  Previous', () => this._waiting(key, offset - 8));
        for (const win of windows.slice(offset, offset + 8))
            this._window(win, key, Boolean(key) || parked.includes(win));
        if (windows.length > offset + 8)
            this._link('More  ›', () => this._waiting(key, offset + 8));
    }

    _options(win, key, waiting) {
        const ext = this._ext;
        this._page(short(ext._name(win)));
        const layout = ext._currentLayout();
        if (waiting && key && layout?.lanes)
            this._action('Peek for 3 Seconds', () => ext._startPeek(win, key), 'view-reveal');
        if (key !== 'focus')
            this._action('Move to Focus', () => ext._designateWindow(win, 'focus'), ROLE_ICONS.focus);
        const split = layout?.lanes?.reference.slots.length === 2;
        if (split && (key !== 'reference' || waiting)) {
            for (const [i, slot] of ['Top', 'Bottom'].entries()) {
                this._action('Move to ' + slot + ' Reference',
                    () => ext._designateWindow(win, 'reference', i), i === 0 ? 'go-top' : 'go-bottom');
            }
        } else if (key !== 'reference') {
            this._action('Move to Reference', () => ext._designateWindow(win, 'reference'), ROLE_ICONS.reference);
        }
        if (ext._canSwapReference(win, layout))
            this._action('⇄  Swap with Focus', () => ext._swapReference(win));
        if (key !== 'pinned')
            this._action('Pin to Sidebar', () => ext._designateWindow(win, 'pinned'), ROLE_ICONS.pinned);
        this._action('Rename…', () => ext._rename(win), 'document-edit');
    }

    _pinOptions(pin) {
        const ext = this._ext;
        this._page(short(pin.name));
        if (pin !== ext._sidebar)
            this._action('Show in Sidebar', () => ext._showPin(pin), ROLE_ICONS.pinned);
        else
            this._action(pin.collapsed ? 'Expand Sidebar' : 'Collapse Sidebar',
                () => ext._setSidebarCollapsed(!pin.collapsed), ROLE_ICONS.pinned);
        if ((ext._pinWaiting?.length ?? 0) > 0)
            this._action('↻  Cycle Next Pin', () => ext._cyclePinQueue(), 'view-refresh');
        this._action('Move to Focus', () => ext._designateWindow(pin.win, 'focus'), ROLE_ICONS.focus);
        this._action('Move to Reference', () => ext._designateWindow(pin.win, 'reference'), ROLE_ICONS.reference);
        this._action('Rename…', () => ext._rename(pin.win), 'document-edit');
        this._action('Unpin from Sidebar', () => ext._releasePin(pin), 'window-close');
    }

    _pinRow(pin, waiting = false, waitIdx = -1) {
        const ext = this._ext;
        const prefix = !waiting
            ? (pin.collapsed ? 'Collapsed' : '●')
            : (waitIdx === 0 ? 'Next' : String(waitIdx + 1));
        const row = new WindowRow(prefix + '   ' + short(pin.name, 22));
        row.add_style_class_name('hicks-row');
        if (!waiting && !pin.collapsed)
            row.add_style_class_name('hicks-visible hicks-lane-pinned');
        row.insert_child_below(windowIcon(pin.win), row.label);
        this.menu.addMenuItem(row);
        row.connect('activate', () => {
            if (pin === ext._sidebar)
                ext._setSidebarCollapsed(!pin.collapsed);
            else
                ext._showPin(pin);
        });
        row.accessible_name = `Pinned, ${waiting ? prefix : (pin.collapsed ? 'Collapsed' : 'Visible')}, ${pin.name}`;
        this._button(row, '×', 'Unpin ' + pin.name, () => this._run(() => ext._releasePin(pin)));
        const options = () => this._pinOptions(pin);
        this._button(row, '⋯', 'Options for pinned ' + pin.name, options);
        row.options = options;
    }

    _pins() {
        const ext = this._ext;
        this._page('Sidebar Pins');
        if (ext._sidebar)
            this._pinRow(ext._sidebar, false);
        const waiting = ext._pinWaiting ?? [];
        for (const [idx, pin] of waiting.entries())
            this._pinRow(pin, true, idx);
        if (waiting.length > 0)
            this._action('↻  Cycle to Next Pin', () => ext._cyclePinQueue(), 'view-refresh');
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        if (!ext._sidebarTimer) {
            for (const name of ['Google Calendar', 'Todoist'])
                this._action('Pin ' + name + ' Sidebar', () => ext._pinChromeApp(name), ROLE_ICONS.pinned);
        }
        this._heading('Minimize the active pin or press Super ⇧ S to cycle pins.');
    }

    _layouts() {
        const ext = this._ext;
        const layout = ext._currentLayout();
        this._page('Layouts');
        if (!layout)
            this._action('Start Focus Layout', () => ext._toggleFocusLayout());
        for (const preset of ['Matchstick Dev', 'Research & Notes'])
            this._action(preset, () => ext._openPreset(preset));
        if (layout?.references.length === 2)
            this._action('Save Reference Pair', () => ext._saveReferencePair());
        if (ext._savedReferences().length)
            this._action('Recall Saved Pair', () => ext._recallReferencePair());
    }

    _workspaces() {
        const ext = this._ext;
        this._page('Workspaces');
        this._action('Add Folder Workspace…', () => ext._addFolderWorkspace());
        for (const preset of ext._namedWorkspaces())
            this._action(short(preset.name), () => ext._openNamedWorkspace(preset.id));
        const current = ext._currentNamedWorkspace();
        if (current) {
            if (ext._currentLayout()?.lanes)
                this._action('Remember Queue for This Workspace', () => ext._rememberQueue());
            if (current.queue)
                this._action('Forget Saved Queue', () => ext._updateNamedWorkspace(current.id, {queue: undefined}));
            this._action(current.private ? 'Allow Local Layout Flags Here' : 'Keep Workspace Private',
                () => ext._updateNamedWorkspace(current.id, {private: !current.private}));
            this._action('Forget This Workspace', () => ext._forgetNamedWorkspace(current.id));
        }
    }

    _settings() {
        const ext = this._ext;
        this._page('Settings');
        const pause = new PopupMenu.PopupSwitchMenuItem('Pause FIFO Queue', ext._paused);
        pause.connect('toggled', (_item, state) => ext._settings.set_boolean('paused', state));
        this.menu.addMenuItem(pause);
        this._action('Window Capacity & Preferences…', () => ext.openPreferences());
        const {placement, manageable, unmanaged, canPlace} = ext._ruleTarget();
        if (manageable) {
            this._heading('Current app');
            if (placement || canPlace)
                this._action(placement ? 'Remove Slot Rule' : 'Keep in This Slot', () => ext._togglePlacement());
            this._action(unmanaged ? 'Include in Layouts' : 'Keep Out of Layouts', () => ext._toggleUnmanaged());
        }
        this._action('Flag Summary · Last 7 Days', () => ext._summarizeLayoutFlags());
    }
});
