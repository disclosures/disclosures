---
title: Use Hick’s Queue on GNOME
description: Move between windows without losing your place on the desktop.
---

The GNOME Shell extension supports versions 46 and 50. Save your work before signing out.
The source installer copies the extension into your own GNOME Shell extensions directory.
It replaces an existing installation with the same ID.

**Upgrading from an earlier ID?** GNOME treats the new ID as a separate extension.
Finish your current layout, then run `gnome-extensions list --enabled | grep '^hicks-queue-wm@'`.
If an older ID appears, run `gnome-extensions disable OLD_ID` using that ID.
Leave the older files in place for rollback. Your saved settings carry over.

## Install from source

[Download the source archive](/disclosures/hicks-queue-source.zip), extract it and open a terminal
in the extracted directory. Use the same commands from a repository checkout.

```sh
cd packages/hicks-queue-wm
bash install.sh install
```

Install Zenity for naming and note dialogs. Sign out and back in, then check
that the previous ID is disabled before enabling the new one.

```sh
gnome-extensions enable hicks-queue-wm@matthewhendricks.net
```

If you need to roll back, disable the new ID first and then enable the previous one.
For support, contact [watthem](mailto:support@matthewhendricks.net).

## Try the switch

1. Open a browser and a notes app. Open **Hick’s Queue** in the top bar and use the active-window role bar (**Focus · Reference · Pin**), or press `Super+Shift+R` on the notes app to place it in **Reference** and start Queue Layout automatically.
2. Select **⇄ Swap** beside the notes (or press `Super+Shift+X`). The notes and browser trade places.
3. Choose **Undo Last Change**. The previous roles and queue order return.

Minimizing a window advances only that column. Click **Split** on the **Reference** header for two panes, or **67% / 50%** on the **Focus** header to toggle column width without dragging a border. Drag the right edge of Focus or the bottom edge of the upper reference for custom proportions. **Save Place** remembers both proportions and your pinned queue order until you resume or end the layout.

Choose **Pin Sidebar** to pin the Google Calendar or Todoist Chrome shortcut, or press `Super+Shift+S` (or click **Pin**) on any ordinary window such as a Files folder. When two or more windows are pinned, the sidebar operates as its own queue: minimizing the active pin, clicking **↻ Next**, or pressing `Super+Shift+S` while focused on the sidebar advances to the **Next** pinned window. With a single pin, minimizing folds it into the edge tab. Closing a window removes its pin.

Ordinary Files and Settings windows can take either role. Dialogs and windows
marked as popups stay outside the queues.

## Let an AI agent suggest and set up layouts (MCP)

The zero-dependency MCP server (`packages/hicks-queue-core/mcp.mjs`) connects Antigravity (`agy`), Codex, or other local MCP clients to the live GNOME extension over your local user session D-Bus (and falls back to the portable core state engine outside GNOME). Agents can call `hicks_suggest_layout` for a task and folder, set up Focus, Reference, and Pinned sidebar queues with `hicks_apply_layout`, and save reusable workspace arrangements or non-interactive `Save Place` checkpoints with `hicks_save_layout`. Window titles stay omitted by default and are always redacted in private named workspaces.

## Leave the layout

Choose **Stop Queue Layout** to return to the standard window limit.
Disable the extension in GNOME Extensions to stop window management entirely.
