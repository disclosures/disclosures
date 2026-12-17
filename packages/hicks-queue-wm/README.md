# Hick's Queue Window Manager

Keep the window you're working in on the left and one or two references on
the right. Minimize a window to bring up the next one in that column.
Keep Calendar, Todoist or a folder alongside both columns.

Maintained by [watthem](https://github.com/watthem). For help, contact
[support@matthewhendricks.net](mailto:support@matthewhendricks.net).

## Try it with Chrome and Obsidian

1. Open Obsidian and Chrome on the same workspace and monitor. Leave both
   unminimized, with Chrome active. Open Hick's Queue in the top bar: the
   active window card at the top shows **Focus**, **Reference** and **Pin**.
2. Click **Focus** (or press **Super+Shift+F**) on Chrome, or select Obsidian
   and click **Reference** (or press **Super+Shift+R**). Queue Layout starts
   automatically and places Chrome on the left and Obsidian on the right.
3. To write in Obsidian while reading Chrome, click **⇄ Swap** beside Obsidian
   or press **Super+Shift+X**. The windows trade places. **Undo Last Change**
   puts them back.
4. Click **Split** on the **Reference** header (or **67% / 50%** on the
   **Focus** header to toggle equal halves without dragging a border). Open a
   terminal and use **⋯ → Move to Bottom Reference** to put it under the first
   reference. **1 Pane** puts the second reference back in the queue.

## Resize Queue Layout

Drag the right edge of Focus or the left edge of a reference. Release to
resize both columns. With **Split Reference**, drag the bottom edge of the
upper reference or the top edge of the lower one. If the edge is hard to
grab, try **Super + middle-button drag** inside the window near that edge.

Each side can take 20–80% of the available space. Apps can impose larger
minimum sizes. **Undo Last Change** and **Save Place** include both splits.
Stopping the layout resets the proportions.

## Pin Calendar or a folder (Sidebar Pin Queue)

Choose **Pin Sidebar → Pin Google Calendar Sidebar** or **Pin Todoist
Sidebar** for an installed Chrome shortcut. The extension looks for the
shortcut's own window and launches it if needed. An ordinary browser tab
cannot be pinned separately.

For a folder of files—or any ordinary window—select it and click **Pin** at
the top of the menu, press **Super+Shift+S**, or click **Pin** / **⋯ → Pin to
Sidebar** on its row. Repeat for another window. Pins operate as their own
FIFO queue: minimizing the active pin (or clicking **↻ Next** / pressing
**Super+Shift+S** while focused on it) moves it to the back of the **Pinned**
queue and brings up the **Next** pin. When only one pin is present, minimizing
it collapses it to the edge tab. Use **Collapse / Expand** on the **Pinned**
header to fold or reopen the sidebar rail at any time, **⋯** on a pin row to
promote it directly to Focus or Reference, or **×** to unpin it. **Undo Last
Change** and **Save Place** preserve pin queue order. Closing the window or
disabling the extension removes its pin. Folder paths are not saved.

Dialogs, transient windows and windows marked as popups stay out of the
queues. A browser popup with no identifying hints may still tile. Ordinary
Files and Settings windows can take either role. Check **Ignored Applications**
if you previously excluded Settings.

## Choose a window

A **●** marks a visible window. **Next** tells you what will appear
when you minimize a window in that column. If nobody is waiting, the window
stays minimized until you bring it back. Click a row to show that window.

To open a row's actions, click **⋯**, right-click the row, or press
**Shift+F10** or the **Menu** key on a selected row. Use **Rename…** to tell
two terminals apart, for example *Build* and *Server*. Clear the nickname
to show the original title. You can move each window independently.
**Swap with Focus** exchanges both windows. **Move to Focus** moves only
the selected window into that queue.

## Keyboard shortcuts

Open **Keyboard Shortcuts** at the top of the menu to see the current
bindings. You can press them while reading that menu or directly from an
app. **Super** is usually the Windows key or ⌘ on an Apple keyboard.
**⇧** means Shift.

With two ordinary windows open, select one and press **Super+Shift+R**.
It moves to the right and the other window takes Focus. Press **Super+Shift+F**
to bring the selected window back to Focus. Use **⇄ Swap** to trade places
while keeping both visible.

| Action | Default shortcut |
|---|---|
| Designate the active window as Focus | Super+Shift+F |
| Designate the active window as Reference | Super+Shift+R |
| Pin to Sidebar (or cycle pins when sidebar is focused) | Super+Shift+S |
| Swap Focus and Reference | Super+Shift+X |
| Peek at the next Focus window | Super+Shift+P, then release Shift to return |
| Save your place before switching tasks | Super+Shift+B |

The Focus, Reference and Save commands start Queue Layout if needed,
including from a preset. Save opens a dialog and starting the layout can
change which windows are visible. Peek leaves the layout alone. It needs
a **Next** row in Focus. The shortcuts page shows **Unavailable** when a
binding is empty or GNOME reports a registration failure.

For a timed preview, click the eye on a waiting row or choose **Peek for 3 Seconds**.
Both previews bring the live window forward, so it receives anything you
type until you return.

Before an interruption, choose **Save Place…** and optionally add a short
note like *Check the failing login test*. The top bar shows **↩ Resume**.
Choose **Resume** at the top of the menu to restore the remaining windows
and clear the note, or **Discard Saved Place** to clear it without switching.
Each running layout holds one saved place. It expires when you end the
layout or sign out.

## Install or update

**Upgrading from an earlier ID?** GNOME treats the new ID as a separate
extension. Run `gnome-extensions list --enabled | grep '^hicks-queue-wm@'`
in a desktop terminal. If an older ID appears, run
`gnome-extensions disable OLD_ID` with the ID you found. Leave its files in
place for rollback. Both versions share the same saved settings. Finish
any active layout first because a live queue ends when you disable it.

Run the installer as your desktop user from the repository root. Install
`zenity` for the dialogs that take text or folder input.

```bash
cd packages/hicks-queue-wm
bash install.sh install
```

On **Wayland**, save your work, sign out and sign back in when convenient.
On **X11**, you can use Alt+F2, type `r` and press Enter. After signing in, repeat
the check above, especially if you installed over SSH. Enable only the new ID.

```bash
gnome-extensions enable hicks-queue-wm@matthewhendricks.net
```

To roll back, disable the new ID first and re-enable the previous one.
See the [desktop checks](TESTING.md) to confirm the update.

## Settings

Use **Settings** in the top-bar menu for rules, FIFO controls and the
flag summary. Open **Window Capacity & Preferences…** to adjust capacity,
or run the command below.

```bash
gnome-extensions prefs hicks-queue-wm@matthewhendricks.net
```

| Setting | Default | Description |
|---|---|---|
| Window Capacity | `4` | Max visible windows per workspace |
| Per-Monitor Queues | `false` | Separate queue per monitor |
| Panel Indicator | `true` | Show `⧉ 3/4` in the top bar |
| Eviction Notifications | `false` | Notify when a window is auto-minimized |
| Ignored Applications | `Gnome-screenshot, Gnome-calculator, gjs` | WM_CLASS values exempt from the queue |

## Other ways to arrange windows

Choose **Stop Queue Layout** to return to the standard window limit.
By default, focusing a fifth window minimizes the least recently focused
of the previous four. The panel shows the queue size and capacity, such as
`⧉ 3/4`.

Choose **Layouts → Start Focus Layout** to use the earlier layout mode.
You can also open presets and saved reference pairs under **Layouts**.
**Matchstick Dev** looks for VS Code, Chrome, Terminal and Obsidian.
**Research & Notes** looks for Chrome and Obsidian. Select a named workspace to scope the development preset to a project folder. Presets try to open
missing apps. Saving a reference pair stores app identities and window
titles in local settings so you can recall the pair when both are open.

## Named workspaces

Use **Workspaces → Add Folder Workspace…** to pick a local folder and give it
a name. The first open starts VS Code and Terminal in that folder. VS Code uses
a matching or sole `.code-workspace` file when available. Opening the saved
name later switches to its live GNOME workspace, or recreates it when needed.
Picking a preset in a named workspace remembers it for the next open. Slot
rules in a named workspace are scoped to that workspace.

In Queue Layout, choose **Workspaces → Remember Queue for This Workspace**
to save the app order, roles and split. The next time that named workspace
is recreated, its preset launches as usual and matching windows take their
saved roles. Extra apps are not launched. Multiple windows from the same
app match in most-recently-used order. Only app identities and split state
are saved for this feature. **Forget Saved Queue** clears the arrangement.
Choosing a different preset also clears it.

Named workspaces are private by default. **Allow Local Layout Flags Here**
enables manual QA flags for future layout changes in that workspace. Folder
paths and workspace names stay in local settings and are omitted from the
feedback file. Browser tabs and terminal processes are not saved.

## Layout feedback

Choose **Flag Last Action** after an unexpected change. The extension records
app identities and before/after window states locally in
`~/.local/state/hicks-queue/layout-feedback.jsonl` (or under
`$XDG_STATE_HOME`). It omits window titles and contents. **Undo Last Change**
restores the previous arrangement, including queue order and the reference
split.

## Agent & MCP integration

The extension exports a local user-session D-Bus interface (`org.disclosures.HicksQueue1` at `/org/gnome/Shell/Extensions/HicksQueue`) so AI agents such as Antigravity (`agy`) or Codex can connect via the zero-dependency MCP server in [`@disclosures/hicks-queue-core`](../hicks-queue-core/README.md#mcp-server-for-antigravity-agy-codex-and-claude-code) (`node packages/hicks-queue-core/mcp.mjs`). Agents can inspect current lanes, suggest a Focus / Reference / Pinned layout for a task, set up the workspace, cycle pins, and save named workspace layouts or non-interactive Save Place checkpoints. Window titles are omitted by default and always redacted inside private named workspaces.

## Next steps

The [handoff matrix](ROADMAP.md) tracks current behavior, verification gaps and proposed ports.

- Give Slack and Discord a shared slot that follows whichever chat app is in use.
- Allow a temporary split when comparing Slack and Discord, or keeping notes and
  an editor visible together. Return to the shared slot when the split closes.

## Dev workflow

```bash
bash install.sh install    # Copy files + compile schemas
bash install.sh test       # Install and enable, then attempt a restart on X11
bash install.sh log        # Tail journal for [HicksQueue] messages
bash install.sh pack       # Create .zip for distribution
bash install.sh uninstall  # Remove completely
```

## Requirements

- GNOME Shell 46 (Ubuntu 24.04 LTS) on Wayland or X11
- GNOME Shell 50 (Ubuntu 26.04 LTS) on Wayland

## Part of Disclosures

This extension is part of [@disclosures](https://github.com/disclosures/disclosures), a collection of progressive disclosure components. It proves the pattern works beyond the web — the same FIFO queue logic that manages accordion panels can manage your desktop windows.

## License

GPL-2.0-or-later
