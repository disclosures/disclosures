# Hick’s Queue handoff

Local review build 0.2.1, GNOME extension version 3 · 2026-12-15

A writer has a draft, two source windows and a pinned task list. They can tell
what is visible, what comes next and how to return after an interruption.
Use that story to judge changes to the menu and future ports.

## Product matrix

| Area | Already done | Need to have | Nice to have |
|---|---|---|---|
| Keyboard | Focus (`Super+Shift+F`), Reference (`Super+Shift+R`), Pin/Cycle (`Super+Shift+S`), Swap (`Super+Shift+X`), Peek (`Super+Shift+P`) and Save (`Super+Shift+B`) work from an app and the open queue menu in isolated tests. | Confirm physical keyboards on both machines after reload. If a key fails, capture the session type, menu state and role using [the checklist](TESTING.md#test-key-delivery). | Rebind or disable individual keys in Preferences. Warn about conflicting shortcuts. |
| Recognition | Active-window `[Focus] [Reference] [Pin]` role bar, color-coded role pills, inline lane controls (`67%/50%`, `Split`, `↻ Next`, `Collapse`), app icons, visible dot, Next, eye preview, labeled Swap and 1-click shortcuts page. | Check real icons, duplicate terminal names, keyboard navigation, high contrast and a full menu at large text sizes. Keep labels and accessible names. | Optional compact view and custom colors for named windows. |
| Queue behavior | Per-window assignments, 3-lane FIFO queues (Focus, Reference, and Sidebar Pin Queue), minimize to advance, adjustable column/Reference splits + 67%/50% toggle, swap, undo, hot-path caching, popup exclusions and zero-dependency Rust/WASM/JSON-stdio core (`packages/hicks-queue-core`). | Test small displays, minimum window sizes, monitor changes and split panes with the sidebar expanded. The next item must stay in its own lane. | Shared Slack and Discord slot with temporary split. Optional notes sidebar with independent collapse. |
| Interruptions | One Save Place per active layout, Resume with a note, non-interactive MCP checkpoints (`hicks_save_layout`), local D-Bus agent bridge (`org.disclosures.HicksQueue1`) + zero-dependency MCP server (`packages/hicks-queue-core/mcp.mjs`), workspace presets, remembered app roles and private local flags. | Check closed windows, duplicate apps, private flags and rollback after an update. Explain that a saved place ends with the layout or session. | Opt-in recovery across login using app identities. Review privacy before saving any text. |
| Packaging | GNOME installer, shared settings schema, tests and [ID migration instructions](README.md#install-or-update). | Verify clean install, one enabled ID, upgrade and rollback with real preferences. Check the public package has no personal paths. | Distribution packages after testing the intended Shell versions. |

## Platform matrix

These are proposed experiments. The GNOME build is the only implemented desktop
integration in this package. A working web demo illustrates the roles but has
no control over native windows.

| Target | Already done | Need to have for a first port | Nice to have |
|---|---|---|---|
| Ubuntu GNOME | Isolated GNOME 46 X11 and 50 Wayland sessions exercised all four keys with virtual input. | Run [desktop checks](TESTING.md) in normal sessions, including GNOME 46 Wayland. Keep a rollback copy. | Automated nested Shell tests for each supported version. |
| Other GNOME distributions | Existing extension declares Shell 46 and 50. No other distribution verified here. | Start with one matching Shell on Fedora or Debian. Record distro, Shell, session type, theme, dialog dependency and install results. Check each new Shell version before adding it to metadata. | Distribution-specific install guides and package builds. |
| KDE Plasma and other Linux desktops | No native port. | Prototype window discovery, movement and minimize events in a KWin script. Evaluate other compositors individually. Treat a standalone X11 adapter as a separate experiment. | Native panel, per-activity queues and compositor-specific shortcuts. |
| Windows | No native port. | Prototype a tray app using Win32 window events and hotkeys. Verify stable handles, work areas, mixed DPI, and graceful handling of windows the app cannot move. | Virtual desktop profiles, startup option and a signed installer. |
| macOS | No native port. | Prototype a menu bar app with Accessibility access. Test permission denial, window identity, movement, minimize events, keyboard conflicts and Spaces. | Shortcuts integration, login item and signed distribution. |

## First task for a port

Completed in [`@disclosures/hicks-queue-core`](../hicks-queue-core/README.md) (MIT, zero-dependency Rust):

1. Platform-neutral test fixtures in `packages/hicks-queue-core/fixtures/conformance.json` exercise Focus, Reference, and Pinned lane transitions, minimize-to-advance, Swap, Split, and Snapshot/Undo with opaque `u64` window IDs.
2. Verified bit-for-bit across native Rust (`cargo test`), the standalone `hicks-queue-core` JSON-lines stdio runner (for Sway/Hyprland/i3/KWin/X11/Windows/macOS adapters), `wasm32-unknown-unknown` WebAssembly, and the GNOME Shell in-process JS engine (`history.js`).
3. Next port milestone: wire a thin OS host (KWin script, Sway/Hyprland IPC, Win32 tray app, or macOS Accessibility menu bar app) to `hicks-queue-core` and record real desktop test results here.

## Verification notes

From the repository root, run `pnpm check`. For a faster desktop-only pass,
run `node --test packages/hicks-queue-wm/tests/*.test.mjs`. The shortcut tests
mock Shell interfaces. They cannot prove delivery of physical keystrokes.

Version 2 allowed only GNOME's normal input mode. With Queue Layout running,
opening its menu blocked Save Place in an isolated X11 session. Version 3
allows popup input only while Hick’s Queue is open. It captures the active
window before closing the menu. Bindings stay registered across layout and
workspace changes. Focus, Reference and Save can enter Queue Layout. Peek
requires a waiting Focus window and returns on Shift release.
