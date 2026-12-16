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

[Download the source archive](/hicks-queue-source.zip), extract it and open a terminal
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

1. Open a browser and a notes app. Choose **Start Queue Layout**.
2. On the notes row choose **⋯ → Move to Reference**.
3. Select **⇄** beside the notes. The notes and browser swap places.
4. Choose **Undo Last Change**. The previous roles and queue order return.

Minimizing a window advances only that column. **Split Reference** gives you two panes.
Drag the right edge of Focus to widen or narrow it. Drag the bottom edge of the upper
reference to give either pane more height. Release to resize the neighboring windows.
**Save Place** remembers both proportions until you resume or end the layout.

Choose **Pin Sidebar** to pin the Google Calendar or Todoist Chrome shortcut.
To work through two folders, open each in its own Files window and choose
**⋯ → Pin to Sidebar** on each row. **Manage Pins** switches between them.
Only one pin is visible at a time. Closing a window removes its pin.

Ordinary Files and Settings windows can take either role. Dialogs and windows
marked as popups stay outside the queues.

## Leave the layout

Choose **Stop Queue Layout** to return to the standard window limit.
Disable the extension in GNOME Extensions to stop window management entirely.
