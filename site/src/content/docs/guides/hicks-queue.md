---
title: Use Hick’s Queue on GNOME
description: Move between windows without losing your place on the desktop.
---

The GNOME Shell extension supports versions 46 and 50. Save your work before signing out.
The source installer copies the extension into your own GNOME Shell extensions directory.
It replaces an existing installation with the same ID.

## Install from source

[Download the source archive](/hicks-queue-source.zip), extract it and open a terminal
in the extracted directory. Use the same commands from a repository checkout.

```sh
cd packages/hicks-queue-wm
bash install.sh install
```

Install Zenity for naming and note dialogs. Sign out and back in, then enable the extension.

```sh
gnome-extensions enable hicks-queue-wm@westmark.dev
```

## Try the switch

1. Open a browser and a notes app. Choose **Start Queue Layout**.
2. On the notes row choose **⋯ → Move to Reference**.
3. Select **⇄** beside the notes. The notes and browser swap places.
4. Choose **Undo Last Change**. The previous roles and queue order return.

Minimizing a window advances only that column. **Split Reference** gives you two panes.
If you have the Todoist Chrome app, **Pin Todoist Sidebar** keeps its window alongside
both queues. **Save Place** stores a short interruption note until you resume or end the layout.

## Leave the layout

Choose **Stop Queue Layout** to return to the standard window limit.
Disable the extension in GNOME Extensions to stop window management entirely.
