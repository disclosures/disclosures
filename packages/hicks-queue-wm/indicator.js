import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const ROLE_ICONS = {focus: 'find-location', reference: 'view-dual', pinned: 'view-pin'};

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

    _button(row, content, name, callback) {
        row.label.x_expand = true;
        const button = new St.Button({
            accessible_name: name, can_focus: true, reactive: true,
            style_class: 'hicks-button', y_align: Clutter.ActorAlign.CENTER,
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
            ['Move to Focus', 'queue-set-focus', ROLE_ICONS.focus],
            ['Move to Reference', 'queue-set-reference', ROLE_ICONS.reference],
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

    _home(focus = false) {
        this.menu.removeAll();
        const ext = this._ext;
        const layout = ext._currentLayout();
        const lanes = layout?.lanes;
        const name = ext._currentNamedWorkspace()?.name;
        if (layout?.checkpoint) {
            const saved = layout.checkpoint;
            this._action('Resume · ' + short(saved.note || saved.label), () => ext._resumePlace(), 'edit-undo');
        }
        if (!layout)
            this._action('Start Queue Layout', () => ext._toggleQueueLayout(), 'media-playback-start');
        this._link('Keyboard Shortcuts  ›', () => this._shortcuts(), 'input-keyboard');
        if (lanes) {
            for (const [key, title] of [['focus', 'Focus'], ['reference', 'Reference']]) {
                const {slots, waiting} = lanes[key];
                const shown = slots.filter(Boolean);
                const heading = this._heading(title + (key === 'focus' && name ? '   ·   ' + short(name, 20) : ''),
                    ROLE_ICONS[key]);
                this._hint(heading, 'queue-set-' + key);
                for (const win of shown)
                    this._window(win, key, false);
                if (!shown.length && !waiting.length)
                    this._action('Move current here', () => ext._assignQueueWindow(key), 'list-add');
                if (waiting.length)
                    this._window(waiting[0], key, true);
                if (waiting.length > 1)
                    this._link('All ' + waiting.length + ' waiting  ›', () => this._waiting(key), 'view-list');
            }
        } else {
            this._heading(layout ? short(name ?? layout.profile ?? 'Focus Layout') : this._queueStatus,
                layout ? ROLE_ICONS.focus : 'focus-windows');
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

        if (ext._sidebar) {
            this._heading('Pinned', ROLE_ICONS.pinned);
            this._pinRow(ext._sidebar);
        }
        this._link(ext._sidebar ? 'Manage Pins  ›' : 'Pin Sidebar  ›',
            () => this._pins(), ROLE_ICONS.pinned);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        if (lanes) {
            const split = lanes.reference.slots.length === 2;
            this._action(split ? 'Use One Reference Pane' : 'Split Reference',
                () => ext._toggleReferenceSplit(), split ? 'view-paged' : 'view-continuous');
            if (!layout.checkpoint)
                this._hint(this._action('Save Place…', () => ext._savePlace(), 'document-save'), 'queue-save-place');
            else
                this._action('Discard Saved Place', () => ext._discardPlace(), 'edit-delete');
        }
        const last = layout?.lastChange;
        if (last && !last.undone)
            this._action('Undo Last Change', () => ext._undoLayoutChange(), 'edit-undo');
        if (last && !ext._isPrivateAction(last))
            this._action('Flag Last Action', () => ext._flagLayoutChange(), 'emoji-flags');

        this._link('Layouts  ›', () => this._layouts(), 'view-grid');
        this._link('Workspaces  ›', () => this._workspaces(), 'folder');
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

    _window(win, key, waiting) {
        const ext = this._ext;
        const label = ext._name(win);
        const index = key ? ext._currentLayout().lanes[key].waiting.indexOf(win) : -1;
        const prefix = !waiting ? '●' : !key ? 'Parked' : index === 0 ? 'Next' : String(index + 1);
        const row = new WindowRow(prefix + '   ' + short(label, 26));
        row.add_style_class_name('hicks-row');
        row.insert_child_below(windowIcon(win), row.label);
        this.menu.addMenuItem(row);
        row.connect('activate', () => {
            if (key)
                ext._selectQueueWindow(win, key);
            else
                ext._activateQueueWindow(win);
        });
        row.accessible_name = (key ? key + ', ' : '') + (waiting ? prefix : 'Visible') + ', ' + label;
        if (!waiting)
            row.add_style_class_name('hicks-visible');
        if (waiting && key) {
            this._button(row, icon('view-reveal'), 'Peek at ' + label + ' for 3 seconds',
                () => this._run(() => ext._startPeek(win, key)));
        }
        if (ext._canSwapReference(win, ext._currentLayout())) {
            const swap = this._button(row, '⇄  Swap', 'Swap ' + label + ' with Focus',
                () => this._run(() => ext._swapReference(win)));
            swap.add_style_class_name('hicks-swap');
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
        if (key && layout?.lanes) {
            if (waiting)
                this._action('Peek for 3 Seconds', () => ext._startPeek(win, key), 'view-reveal');
            if (key !== 'focus')
                this._action('Move to Focus', () => ext._assignQueueWindow('focus', win), ROLE_ICONS.focus);
            const split = layout.lanes.reference.slots.length === 2;
            if (split && (key !== 'reference' || waiting)) {
                for (const [i, slot] of ['Top', 'Bottom'].entries()) {
                    this._action('Move to ' + slot + ' Reference',
                        () => ext._assignQueueWindow('reference', win, i), i === 0 ? 'go-top' : 'go-bottom');
                }
            } else if (key !== 'reference') {
                this._action('Move to Reference', () => ext._assignQueueWindow('reference', win), ROLE_ICONS.reference);
            }
        }
        if (ext._canSwapReference(win, layout))
            this._action('⇄  Swap with Focus', () => ext._swapReference(win));
        this._action('Pin to Sidebar', () => ext._pinWindow(win), ROLE_ICONS.pinned);
        this._action('Rename…', () => ext._rename(win), 'document-edit');
    }

    _pinRow(pin) {
        const ext = this._ext;
        const action = pin !== ext._sidebar ? 'Show' : pin.collapsed ? 'Expand' : 'Collapse';
        const row = this._action(short(pin.name, 24) + '  ·  ' + action, () => {
            if (pin === ext._sidebar)
                ext._setSidebarCollapsed(!pin.collapsed);
            else
                ext._showPin(pin);
        });
        row.insert_child_below(windowIcon(pin.win), row.label);
        this._button(row, '×', 'Unpin ' + pin.name, () => this._run(() => ext._releasePin(pin)));
    }

    _pins() {
        const ext = this._ext;
        this._page('Sidebar');
        for (const pin of ext._pins.values())
            this._pinRow(pin);
        if (!ext._sidebarTimer) {
            for (const name of ['Google Calendar', 'Todoist'])
                this._action('Pin ' + name + ' Sidebar', () => ext._pinChromeApp(name), ROLE_ICONS.pinned);
        }
        this._heading('For folders, use ⋯ on a Files window.');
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
