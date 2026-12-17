---
{
  "id": "hicks-queue-mcp",
  "title": "Connect Antigravity or Codex to Hick’s Queue over MCP",
  "summary": "Let an AI agent suggest, set up and save Focus, Reference and Pinned desktop layouts for a task via the zero-dependency MCP server.",
  "tags": ["mcp", "agent", "desktop", "hicks-queue", "workspace", "codex"]
}
---

# Connect Antigravity or Codex to Hick’s Queue over MCP

1. Register `packages/hicks-queue-core/mcp.mjs` as a local stdio MCP server:
   - **Antigravity (`~/.gemini/config/mcp_config.json`)**: add `"hicks-queue": { "command": "node", "args": ["/path/to/disclosures/packages/hicks-queue-core/mcp.mjs"] }` under `mcpServers`.
   - **Codex (`~/.codex/config.toml`)**: add `[mcp_servers.hicks_queue]` with `command = "node"` and `args = ["/path/to/disclosures/packages/hicks-queue-core/mcp.mjs"]`.
2. When starting a task, ask the agent to call `hicks_get_desktop_state` and `hicks_suggest_layout` with the task description and project folder.
3. If you are pausing active work first, call `hicks_save_layout` with `mode: "checkpoint"` and a short note so the GNOME top bar shows **↩ Resume** without blocking on a dialog.
4. Pass the suggestion’s `applyArgs` to `hicks_apply_layout` with `dryRun: true`. Check the window IDs, unmatched requests and any saved workspace that would change. If the wrong browser window appears, select the correct ID and preview again.
5. After approval, repeat the same request with `dryRun: false`. Use `hicks_save_layout` with `mode: "workspace"` and the intended folder to save later edits. Omitting a preset preserves any existing preset.

## Check the result

Run `hicks_get_desktop_state` and confirm the active Focus, Reference and Pinned queue match the task, that private named workspaces omit raw window titles, and that your saved workspace appears in `namedWorkspaces`.
