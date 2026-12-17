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

## Test key delivery

Run once with the menu closed and again with **Keyboard Shortcuts** open.
Use three ordinary, resizable windows on the same monitor. Check the actual
key labels, including any custom settings.

1. Start outside Queue Layout. With A active, press **Super+Shift+R**.
   Expect the menu to close, A on the right, B in Focus and C waiting.
2. Hold **Super+Shift+P**. C should appear. Release Shift and verify A
   regains keyboard focus and C still appears as **Next**.
3. Press **Super+Shift+F**. A moves left and B waits. Press it again
   and expect an “Already in Focus” notice.
4. Press **Super+Shift+B**. Expect one Save Place dialog. Cancel it and
   confirm the shortcuts still work. Repeat with a note and test Resume.
5. Change workspaces and return. Repeat with the top-bar indicator hidden.
   An unrelated panel menu should never move a window. Test a failed
   registration in the mock suite, without changing desktop keybindings.

If keys fail, record the GNOME version, session type, selected role, whether
the menu was open and the shortcut label. Look for “[HicksQueue] Could not
register” in the Shell journal. Omit window titles and document contents.

## Test a work session

- [ ] **Resize.** Drag the right edge of Focus. On release both columns
      meet at the new boundary. Split Reference and drag the upper pane's
      bottom edge. Check Undo, then resize again from the opposite side.
      Save Place, change both sizes and Resume. Repeat with the sidebar open.
- [ ] **Role designation.** From outside Queue Layout, click the top-bar menu
      and choose **Reference** on the active-window card. Confirm Queue Layout
      starts with that window on the right. Press **Super+Shift+X** to swap
      Focus and Reference, and click **67% / 50%** on the Focus header to toggle
      equal halves.
- [ ] **Pin Queue.** Choose Pin Sidebar → Pin Google Calendar Sidebar with a
      regular browser window also open. Check that only the shortcut pins.
      Pin two separate Files windows via **Pin** or **Super+Shift+S**. Minimize
      the active pin and confirm the **Next** pin advances automatically while
      the minimized pin queues behind it. Click **↻ Next** on the Pinned header
      and press **Super+Shift+S** while focused on a pin to cycle through all
      pins. Use **Undo Last Change** to restore the previous pin order. Promote
      a pin directly to Reference via **⋯ → Move to Reference**. Unpin down to
      one pin, minimize it and confirm it collapses to the edge tab. Disable
      the extension and check for stranded windows.
- [ ] **Popups.** In a test profile, open the Bitwarden popup on a login
      page in Focus. Dismiss it without entering credentials. Check the
      popup kept its native size and both queues kept their order. Repeat
      with a file chooser. Move ordinary Files and Settings windows between
      Focus and Reference. Repeat popup checks outside Queue Layout.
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
