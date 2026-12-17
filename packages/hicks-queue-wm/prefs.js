/**
 * Hick's Queue WM — Preferences (prefs.js)
 *
 * GTK4 + Adwaita preferences window.
 * Runs in a separate process — no Meta/Clutter/St imports allowed.
 */

import Gio from 'gi://Gio';
import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class HicksQueuePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        // ── Page: General ────────────────────────────────────────────────

        const page = new Adw.PreferencesPage({
            title: _('General'),
            icon_name: 'preferences-system-symbolic',
        });
        window.add(page);

        // ── Group: Queue Behavior ────────────────────────────────────────

        const behaviorGroup = new Adw.PreferencesGroup({
            title: _('Queue Behavior'),
            description: _(
                'Control how many windows can be visible at once. ' +
                'Exceeding this limit automatically minimizes the oldest window.'
            ),
        });
        page.add(behaviorGroup);

        // Window size spin row
        const windowSizeRow = new Adw.SpinRow({
            title: _('Window Capacity'),
            subtitle: _('Maximum visible windows per workspace'),
            adjustment: new Gtk.Adjustment({
                lower: 1,
                upper: 12,
                step_increment: 1,
                page_increment: 1,
            }),
        });
        settings.bind('window-size', windowSizeRow, 'value',
            Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(windowSizeRow);

        // Per-monitor toggle
        const perMonitorRow = new Adw.SwitchRow({
            title: _('Per-Monitor Queues'),
            subtitle: _('Maintain a separate FIFO queue for each monitor'),
        });
        settings.bind('per-monitor', perMonitorRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(perMonitorRow);

        // ── Group: Interface ─────────────────────────────────────────────

        const uiGroup = new Adw.PreferencesGroup({
            title: _('Interface'),
        });
        page.add(uiGroup);

        // Show indicator
        const indicatorRow = new Adw.SwitchRow({
            title: _('Panel Indicator'),
            subtitle: _('Show queue depth in the top bar (⧉ 3/4)'),
        });
        settings.bind('show-indicator', indicatorRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        uiGroup.add(indicatorRow);

        // Notify on eviction
        const notifyRow = new Adw.SwitchRow({
            title: _('Eviction Notifications'),
            subtitle: _('Show a notification when a window is auto-minimized'),
        });
        settings.bind('notify-evict', notifyRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        uiGroup.add(notifyRow);

        // ── Group: Ignore List ───────────────────────────────────────────

        const ignoreGroup = new Adw.PreferencesGroup({
            title: _('Ignored Applications'),
            description: _(
                'These WM_CLASS values are exempt from the queue. ' +
                'Use `xprop WM_CLASS` or Looking Glass to find a window\'s class.'
            ),
        });
        page.add(ignoreGroup);

        // Build a simple list of current ignore entries
        const ignoreClasses = settings.get_strv('ignore-classes');
        for (const cls of ignoreClasses) {
            const row = new Adw.ActionRow({
                title: cls,
                subtitle: _('Excluded from queue'),
            });

            const removeBtn = new Gtk.Button({
                icon_name: 'list-remove-symbolic',
                valign: Gtk.Align.CENTER,
                css_classes: ['flat'],
            });
            removeBtn.connect('clicked', () => {
                const current = settings.get_strv('ignore-classes');
                const updated = current.filter(c => c !== cls);
                settings.set_strv('ignore-classes', updated);
                ignoreGroup.remove(row);
            });
            row.add_suffix(removeBtn);

            ignoreGroup.add(row);
        }

        // Add new entry
        const addRow = new Adw.EntryRow({
            title: _('Add WM_CLASS…'),
        });
        addRow.connect('apply', () => {
            const text = addRow.get_text().trim();
            if (text.length > 0) {
                const current = settings.get_strv('ignore-classes');
                if (!current.includes(text)) {
                    current.push(text);
                    settings.set_strv('ignore-classes', current);

                    // Add a visual row
                    const newRow = new Adw.ActionRow({
                        title: text,
                        subtitle: _('Excluded from queue'),
                    });
                    ignoreGroup.add(newRow);
                }
                addRow.set_text('');
            }
        });
        ignoreGroup.add(addRow);

        // ── Group: About ─────────────────────────────────────────────────

        const aboutGroup = new Adw.PreferencesGroup({
            title: _('About'),
        });
        page.add(aboutGroup);

        const aboutRow = new Adw.ActionRow({
            title: _('Hick\'s Queue Window Manager'),
            subtitle: _(
                'FIFO-managed progressive disclosure for your desktop. ' +
                'Based on the Hick\'s Queue accordion pattern.'
            ),
        });
        aboutGroup.add(aboutRow);
    }
}
