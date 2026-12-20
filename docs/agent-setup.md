# Set up foxpaw (instructions for an AI agent)

You are an AI coding agent, and the user asked you to set up foxpaw for you. foxpaw is an MCP server that lets you drive a Firefox (or another Gecko browser such as Zen or LibreWolf) that the user is signed in to, with per-site safety rules and approval prompts. When you're done, you'll have one new tool named `foxpaw`.

Do these steps in order. Run the commands yourself; ask the user only where a step says so.

## 1. Check the prerequisites

```sh
node --version     # needs v22 or newer
```

- Node 22+ found: the server command is `npx -y @nunera/foxpaw mcp`. Use it below.
- No Node, but Bun 1.1+ (`bun --version`): use `bunx @nunera/foxpaw mcp` wherever the steps below say `npx -y @nunera/foxpaw mcp`.
- Neither: ask the user to install Node 22+ (or download a standalone binary from https://github.com/nunera/foxpaw/releases and use its path as the command), then continue.

Never install the unscoped npm package `foxpaw`; it's unrelated. The package is `@nunera/foxpaw`.

Check a browser foxpaw can launch exists:

```sh
npx -y @nunera/foxpaw status
```

If `browser` is null, ask the user to install Firefox (or tell you the path to their Gecko browser; then add `"env": {"FIREFOX_BIDI_BROWSER": "<path>"}` to the server entry in step 2).

## 2. Add the MCP server to your own configuration

Find the row for the program you are running in. If it has a command, run it. Otherwise add the entry to the file shown, creating the file if needed and keeping any servers already in it.

| You are | Do this |
| --- | --- |
| Claude Code | `claude mcp add --scope user foxpaw -- npx -y @nunera/foxpaw mcp` |
| OpenAI Codex (CLI, IDE extension, app) | `codex mcp add foxpaw -- npx -y @nunera/foxpaw mcp`, then in `~/.codex/config.toml` under `[mcp_servers.foxpaw]` add `startup_timeout_sec = 30` and `tool_timeout_sec = 150` |
| Gemini CLI | Add to `~/.gemini/settings.json`: `"mcpServers": {"foxpaw": {"command": "npx", "args": ["-y", "@nunera/foxpaw", "mcp"]}}` |
| opencode | `opencode mcp add --global foxpaw -- npx -y @nunera/foxpaw mcp` |
| Cursor | Add to `~/.cursor/mcp.json`: `"mcpServers": {"foxpaw": {"command": "npx", "args": ["-y", "@nunera/foxpaw", "mcp"]}}` |
| VS Code / GitHub Copilot | `code --add-mcp '{"name":"foxpaw","type":"stdio","command":"npx","args":["-y","@nunera/foxpaw","mcp"]}'` |
| Windsurf / Devin Desktop | Add to `~/.config/devin/mcp_config.json` (Windows: `%AppData%\devin\mcp_config.json`): `"mcpServers": {"foxpaw": {"command": "npx", "args": ["-y", "@nunera/foxpaw", "mcp"]}}` |
| Zed | Add to `~/.config/zed/settings.json`: `"context_servers": {"foxpaw": {"command": "npx", "args": ["-y", "@nunera/foxpaw", "mcp"], "timeout": 150}}` |
| Cline | `cline mcp add foxpaw --yes -- npx -y @nunera/foxpaw mcp`, then set `"timeout": 150` on the entry |
| Amp | `amp mcp add foxpaw -- npx -y @nunera/foxpaw mcp` |
| Kiro | Add to `~/.kiro/settings/mcp.json`: `"mcpServers": {"foxpaw": {"command": "npx", "args": ["-y", "@nunera/foxpaw", "mcp"]}}` |
| Goose | Add to `~/.config/goose/config.yaml` under `extensions:`: `foxpaw: {name: foxpaw, type: stdio, cmd: npx, args: ["-y", "@nunera/foxpaw", "mcp"], enabled: true, timeout: 300}` |
| Claude Desktop | Add to `claude_desktop_config.json` (macOS `~/Library/Application Support/Claude/`, Windows `%APPDATA%\Claude\`, Linux `~/.config/Claude/`): `"mcpServers": {"foxpaw": {"command": "npx", "args": ["-y", "@nunera/foxpaw", "mcp"]}}` |
| oh-my-pi (omp) | `omp plugin install github:nunera/foxpaw` (omp loads foxpaw as a native extension; no MCP entry needed) |
| Anything else that speaks MCP | Register a stdio server named `foxpaw` with command `npx` and args `["-y", "@nunera/foxpaw", "mcp"]` |

On native Windows, if the host later reports `spawn npx ENOENT` or the server closes at once, change the command to `cmd` with args `["/c", "npx", "-y", "@nunera/foxpaw", "mcp"]`.

Approval prompts can make one tool call wait up to 120 seconds for the user. Where a host has a per-call timeout below that (Codex, Zed, Cline: 60 s by default), raise it to 150 seconds as shown above.

## 3. Start the browser

```sh
npx -y @nunera/foxpaw launch
```

This opens a separate browser window with its own profile, next to the user's everyday browser. Tell the user:

> foxpaw opened a separate browser window for me. Sign in there to the sites you want me to use; the logins stay for next time. Then restart this session (or reload MCP servers) so I can see the `foxpaw` tool.

Don't ask the user to restart their everyday browser or to pass command-line flags to it.

## 4. Verify

After the restart, call the `foxpaw` tool with `{"action": "tabs"}`. A list of tabs means it works. If it says no browser is listening, call `{"action": "launch"}`.

## 5. Offer the safe setup

foxpaw's rules only hold while the browser is your only tool, and you (the agent reading this) probably also have a shell. Tell the user, in these words or close to them:

> For tasks you don't fully trust, two things make foxpaw much safer. First, a strict policy: I can read any page but only act on sites you name. Second, running me with the browser as my only tool, because with a shell I could get around foxpaw's rules. Want me to set up the strict policy? Which sites should I be allowed to act on?

If they say yes, run `npx -y @nunera/foxpaw policy init --strict` with one `--allow <site>` per site they named (and `--ask <site>` for banks, email, or anything they want to approve every change on). If they also want you kept from reading any site they didn't name, use `--closed` instead of `--strict`. If `policy init` reports an existing policy, show it to them (`npx -y @nunera/foxpaw policy show`) and ask before adding `--force`. Then give them the lockdown command for the program you're running in, from https://github.com/nunera/foxpaw/blob/v0.6.2/docs/lockdown.md. Don't change their agent's own settings yourself.

Defaults without a policy: reads and writes are allowed and irreversible actions (paying, deleting, sending) ask first. If the user says they don't want to be asked at all, run `npx -y @nunera/foxpaw policy init --yolo` (with `--ask <site>` for anything they still want to approve) after telling them that you'll then pay, delete, and send without stopping. Details: https://github.com/nunera/foxpaw/blob/v0.6.2/docs/policy.md

## Using the tool

- Call `tabs` first and pass its `tabId` on every call.
- Read pages with `snapshot` (compact, returns element handles) and act on handles (`click`, `fill`, `select`, …).
- Put `waitFor` on the action that changes the page instead of sleeping.
- A refusal with `policy` in it means the user's rules stopped the action: don't retry or work around it; tell the user what you wanted to do.

Full reference: https://github.com/nunera/foxpaw/blob/v0.6.2/docs/tool.md

These instructions are pinned to foxpaw v0.6.2. The `npx -y @nunera/foxpaw` commands fetch the newest release from npm, which is only ever published, with provenance, by the release workflow on a tagged commit.
