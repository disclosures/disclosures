# @disclosures/hicks-queue-core

Platform-neutral state machine and geometry engine for Hick’s Queue, written in zero-dependency Rust.

## Why a separate package

`@disclosures/hicks-queue-wm` is a GPL-2.0-or-later GNOME Shell GJS extension coupled to `gi://Meta`, `St`, and `GSettings`. Non-GNOME Linux compositors (Sway, Hyprland, KDE Plasma, Niri, X11), Windows (Win32), and macOS (Accessibility) cannot load GNOME Shell extensions. This MIT-licensed crate extracts the pure queue rules, 3-lane FIFO transitions (**Focus**, **Reference**, and **Pinned** sidebar queue), divider geometry math, and snapshot/undo state machine with opaque `u64` window IDs.

## Targets

1. **Native Rust library (`rlib` / `cdylib`)** — embed directly in Windows (`windows-rs`), macOS (`objc2`), or Wayland/X11 native hosts.
2. **Stdio JSON-lines engine (`hicks-queue-core` binary)** — drive from any lightweight compositor script (Sway/i3 IPC, Hyprland socket, KWin, Hammerspoon, AutoHotkey) by sending newline-delimited JSON commands on `stdin` and reading updated lane states or rectangles on `stdout`.
3. **WebAssembly (`wasm32-unknown-unknown`)** — compile without `wasm-bindgen` for JS runtimes (Node.js, GJS 1.80+, KWin JS, browser).

## Verify

```sh
pnpm --filter @disclosures/hicks-queue-core test
```

The conformance test runs the shared scenarios in `fixtures/conformance.json` against the GNOME extension’s in-process JS engine (`packages/hicks-queue-wm/history.js`) and, when `cargo` is installed, against native Rust tests, the compiled `hicks-queue-core` stdio binary, and the compiled `wasm32-unknown-unknown` module in Node’s `WebAssembly` runtime (building in a temporary directory so no build artifacts remain in the tree).

## MCP Server for Antigravity (AGY), Codex, and Claude Code

`mcp.mjs` is a zero-dependency MCP JSON-RPC 2.0 stdio server (`pnpm hicks:mcp` or `node packages/hicks-queue-core/mcp.mjs`). When the GNOME Shell extension is running, it talks live over the local session D-Bus (`org.disclosures.HicksQueue1` at `/org/gnome/Shell/Extensions/HicksQueue`); outside GNOME (or on Windows/macOS/other Linux compositors), it runs on the portable core engine and persists named workspace layouts under `$XDG_CONFIG_HOME/hicks-queue/mcp-workspaces.json`.

**Antigravity (`~/.gemini/config/mcp_config.json`)**

```json
{
  "mcpServers": {
    "hicks-queue": {
      "command": "node",
      "args": ["/path/to/disclosures/packages/hicks-queue-core/mcp.mjs"]
    }
  }
}
```

**Codex (`~/.codex/config.toml`)**

```toml
[mcp_servers.hicks_queue]
command = "node"
args = ["/path/to/disclosures/packages/hicks-queue-core/mcp.mjs"]
```

### Exposed MCP tools

| Tool | Purpose |
| --- | --- |
| `hicks_get_desktop_state` | Inspect current lanes, Sidebar Pin Queue, checkpoint status, and saved workspaces (private workspaces redact window titles) |
| `hicks_suggest_layout` | Analyze a task and optional project folder to propose Focus, Reference (with split/ratio), and Pinned sidebar queue |
| `hicks_apply_layout` | Set up or switch to a workspace layout and designate live windows into Focus, Reference, and Pinned |
| `hicks_designate_window` | Assign a specific window (by opaque `windowId` or `app`) to `focus`, `reference`, or `pinned` |
| `hicks_save_layout` | Save a Named Workspace arrangement (`mode: "workspace"`) or non-interactive Save Place checkpoint (`mode: "checkpoint"`) |
| `hicks_manage_queue` | Run `swap`, `cycle_focus`, `cycle_reference`, `cycle_pinned`, `toggle_split`, `toggle_ratio`, `collapse_pin`, `expand_pin`, `resume_place`, or `undo` |
