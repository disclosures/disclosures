# Queue Layout checks

Use a spare workspace with ordinary, resizable windows on one monitor. Run
these checks on GNOME 46 and GNOME 50. Use test documents
and keep any reports local.

## Confirm the new menu

After an update, save work and sign out and back in to
the **graphical session** when convenient. On Wayland, an extension can
still show as active while the old code runs. In a desktop terminal, check
the session and the extension.

```bash
gnome-shell --version
echo "$XDG_SESSION_TYPE"
gnome-extensions list --enabled | grep '^hicks-queue-wm@'
gnome-extensions info hicks-queue-wm@matthewhendricks.net
```

Expect exactly one matching ID and **ACTIVE**. When migrating, verify
that the previous window capacity and saved workspaces are still available. With Chrome and Obsidian open, choose **Start Queue
Layout**. The window names should appear directly in the top-bar menu.
The old build showed arrows next to Focus and Reference that could fail
to open. Check the names on the first menu open and after switching windows.

## Test a work session

- [ ] **Swap.** Start with Chrome in Focus and move Obsidian to Reference.
      Pin the Todoist Chrome app if installed. Click **⇄** on Obsidian.
      Chrome stays visible on the right and Todoist stays pinned.
      **Undo Last Change** restores the original roles and positions.
- [ ] **Distinguish two windows.** Open two terminals. Rename the rows
      *Build* and *Server*. Assign one to Focus with Super+Shift+F and the
      other to Reference with Super+Shift+R. Each appears only once.
- [ ] **Split.** Choose **Split Reference**. With two references visible,
      minimize the Focus window. The indicated next window fills the left
      side. Neither reference moves. Choose **Use One Reference Pane**, then
      **Undo Last Change** and check both panes and the waiting order.
- [ ] **Peek.** With at least one Focus window waiting, hold Super+Shift+P
      and release Shift. Try **Peek for 3 Seconds** on a waiting
      row too. Each preview ends at the original window with the same order.
- [ ] **Resume.** Choose **Save Place…** or press Super+Shift+B, add a
      note, then open a chat window and swap roles. Choose **Resume**.
      Verify the prior focus, references and waiting order. Repeat after
      closing a saved window. The surviving windows should remain usable.
- [ ] **Laptop display.** At normal scaling, check that you can reach the
      next window and **⋯**. Try right-click and Shift+F10 on a row.
      Minimize Todoist and expand its **✓** tab. Check Obsidian for overlap.
- [ ] **Leave the layout.** Choose **Stop Queue Layout** and check that
      windows hidden by the layout are accessible again. Check that presets,
      saved pairs and named workspaces are still reachable.
- [ ] **Privacy.** In a private named workspace, swap two windows and check
      that **Flag Last Action** stays hidden. Check that changing workspaces
      never offers another workspace's saved place.

After an unexpected change, choose **Flag Last Action** where available,
then try **Undo Last Change**. Record the GNOME version, session type,
control used, expected result and actual result. Omit window titles,
paths and private notes.
