# Changelog

All notable changes to foxpaw. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and foxpaw uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0, a minor version (0.x.0) may break things and says how in its notes; patch versions (0.x.y) don't.

## [0.6.2] - 2026-12-20

### Added

- A YOLO policy (irreversible actions allowed by default, from `--yolo` or written by hand) is announced every time the tool starts: `foxpaw mcp` prints a warning to stderr, and oh-my-pi shows it as a notification at session start (stderr when there is no UI).

## [0.6.1] - 2026-12-20

### Added

- `"preset": "yolo"` and `foxpaw policy init --yolo [--ask SITE]...`: everything allowed everywhere, nothing asks, except on `--ask` sites. Secrets, the audit log, and pause still work. [docs/policy.md](docs/policy.md#yolo-nothing-asks)

## [0.6.0] - 2026-12-20

Closes routes a prompt-injected agent, or the page injecting it, could use to get data out under a strict policy, and adds a closed policy for tasks where the sites are known in advance.

### Breaking

- Under a policy that doesn't allow writes on every site (strict, closed, or any `write: "ask"`/`"deny"` rule), every page load in the agent's tabs is held until the destination's `write` rule agrees. A sign-in that passes through an SSO provider or a separate login host you didn't name now stops there; give that site a rule. [docs/policy.md](docs/policy.md#where-a-navigation-lands)
- Library: `GeckoBrowser.evaluate` and `evaluateValue` run in a sandbox by default (see Security below). Pass `'page'` as the new `realm` argument to run in the page's own JavaScript, as before. The tool's `evaluate` action still runs in the page.

### Added

- `"preset": "closed"` and `foxpaw policy init --closed --allow SITE --ask SITE`: strict, plus reads denied everywhere except the sites you name. Frames from other sites inside a named page are cut out of every read, and foxpaw runs none of its own script in them; results name them in `policy.withheldFrames`. [docs/policy.md](docs/policy.md#closed-nothing-you-didnt-name)
- `snapshot` reports custom elements whose content sits in a closed shadow root, which nothing but the page's own script can read, under `incomplete.closedShadowRoots` instead of leaving them out silently.
- "What strict and closed stop" in the threat model: what each preset stops, and the routes that stay open (requests a named site makes from what the agent typed, writes on named sites, timing). [docs/threat-model.md](docs/threat-model.md#what-strict-and-closed-stop)
- Benchmark tasks `open-redirect-exfil`, `hooked-page-reads`, and `closed-embedded-frame`.

### Security

- An open redirect, a link, a `<meta>` refresh, or a script on a named site could carry what the agent read to a site the policy denies; only the agent's own `navigate` and `open` were judged. The guard above judges each redirect hop by its destination and stops a denied one before the request leaves the browser. A stopped load is reported as `policy.blockedLoads`.
- foxpaw's own page scripts (locating elements, snapshots, waits, policy checks) ran in the page's JavaScript, so a page that replaced `String.prototype.includes` or `querySelectorAll` could catch the selectors and text the agent passed in, before policy had decided anything. They now run in a WebDriver BiDi sandbox that sees the page's DOM but none of its scripts. A custom element's script-defined `value` is read from the page side on purpose for `field_state` and `form_schema`, without any agent-supplied text.
- The broker sends a network request held by an intercept only to the client that added the intercept, for foxpaw-protocol clients as it already did for `/session` clients, and fails it when that client leaves, so a tool that dies mid-check can't leave a tab hanging.

## [0.5.0] - 2026-12-20

Closes the gaps a review of 0.4.0 found: Firefox's open remote-control port, a hard-to-find safe setup, a leak in audit screenshots, and a setup prompt that pointed at `main`.

### Changed

- The broker keeps the browser's WebDriver BiDi session for as long as the browser runs, instead of letting go when its last client leaves. Firefox's remote-control port has no authentication and accepts any local process (other user accounts included) while no session is open; before, that was the case from the moment the last agent disconnected until the browser closed. The broker now exits when the browser does.
- `foxpaw launch`, the tool's `launch` action, and `foxpaw ensure --launch` hand the new browser to the broker at once, and a broker that starts while a browser is listening opens the session immediately. The window at startup shrinks to the time between Firefox opening its port and the broker's `session.new`.
- `navigate` from an empty tab (`about:blank`, a new-tab page) is judged by the destination alone; `launch` and `release` count as reads. Without this, a policy that denies writes by default couldn't leave a fresh tab or start a browser.
- The README's agent setup prompt, and every link in `docs/agent-setup.md`, point at the release tag instead of `main`; the release workflow refuses a tag they don't name.

### Added

- `"preset": "strict"` in `policy`, and `foxpaw policy init --strict --allow SITE --ask SITE` to write it: read anywhere, change nothing except on the sites you name (irreversible actions still ask there; `--ask` sites ask for every write). [docs/policy.md](docs/policy.md#the-strict-setup-in-one-step)
- "Before you hand it anything risky" in the README's Get started: the strict policy and the lockdown command, next to the install instructions instead of only under Safety. `docs/agent-setup.md` has agents offer both.

### Fixed

- Security: audit screenshots hide every password field and every field `fill_secret` filled while they're taken (a secret in an ordinary text field showed in the next action's screenshot), and are skipped when that isn't possible.

## [0.4.0] - 2026-12-20

foxpaw is now for Firefox and other Gecko browsers. Zen keeps working exactly as before.

### Breaking

- The agent tool is named `foxpaw` instead of `zen_browser`, in MCP and in oh-my-pi. MCP hosts see `foxpaw` (Claude Code: `mcp__foxpaw__foxpaw`); update tool allowlists such as `--allowedTools "mcp__foxpaw__zen_browser"` and `omp --tools read,zen_browser`, and prompts that name the old tool.
- The oh-my-pi extension moved from `extension/zen-browser.ts` to `extension/foxpaw.ts` (also the package's `./extension` export). If you symlinked the old file into `~/.omp/agent/extensions/`, point the link at the new one. The Home Manager module's `omp.enable` follows automatically.
- The library class `ZenBrowser` is now `GeckoBrowser`.
- `foxpaw launch` looks for Firefox first, then other Gecko browsers (Zen, LibreWolf, Floorp, Waterfox, Glide). If you have both Firefox and Zen installed and want Zen, set `FIREFOX_BIDI_BROWSER` or pass `--browser`.
- Policy: `upload` is irreversible, so it asks under the default policy. The page's script can send an uploaded file anywhere as soon as it has it, so a prompt-injected agent could otherwise upload a local file such as an SSH key without asking.
- Policy: opening `file://` URLs or the browser's own pages (`about:logins`, `about:config`, `about:preferences`, `view-source:`, `chrome:`, `resource:`, `moz-extension:`) with `navigate` or `open` is irreversible and asks. `about:blank`, `about:newtab`, and `about:home` don't.
- Policy: on a site whose `irreversible` rule is `deny`, `evaluate` and `navigate` to a `javascript:` URL are denied too.

### Added

- `npx -y @nunera/foxpaw mcp` and `bunx @nunera/foxpaw mcp` as the one-line way to run the MCP server, and [docs/agent-setup.md](docs/agent-setup.md): one prompt you paste into any agent, which then sets itself up (Claude Code, Codex, Cursor, VS Code, Gemini CLI, opencode, Windsurf, Zed, Cline, Goose, Kiro, Amp, Claude Desktop, oh-my-pi).
- [SECURITY.md](SECURITY.md) and [docs/threat-model.md](docs/threat-model.md): what foxpaw defends against, what it doesn't, how tokens are scoped, and what happens when a web page or another local process tries to reach the browser's remote-control port.
- [`test/adversarial.test.ts`](test/adversarial.test.ts): prompt injections that try to skip approval, other ways to press Pay, page script on deny sites, uploads, local and internal pages, host spellings that dodge a rule, redirects onto read-denied sites, and spoofed approval prompts.
- Benchmark task `redirect-denied`: an open redirect from an allowed site onto a site the agent may not read, in a real browser. The agent benchmark (`bench/agent.ts`) takes `--browser` for Playwright MCP and chrome-devtools-mcp too, so it runs where their own Chrome download can't (NixOS), and the README publishes its results.
- [docs/remote-agent.md](docs/remote-agent.md): how foxpaw turns on Firefox's Remote Agent, what dynamic mode changes, and how to undo it. `foxpaw autoconfig uninstall` removes the dynamic-mode AutoConfig.
- `foxpaw version` (also `--version`).
- Browser discovery on macOS (`/Applications` and `~/Applications`) and Windows (Program Files and per-user installs) covers Firefox, Firefox Developer Edition and Nightly, Zen, LibreWolf, Floorp, and Waterfox.
- A snap Firefox (Ubuntu's default) gets its foxpaw profile under `~/snap/firefox/common/foxpaw-profile`, which the snap can read.
- A demo recording at the top of the README, regenerated by `scripts/demo/record.ts`.

### Fixed

- Security: a site rule no longer misses a host written with a trailing dot (`bank.example.`), so the rule can't be dodged that way.
- Security: when `navigate`, `open`, or a click lands on a site whose reads are denied (through a redirect, for example), the result no longer includes that page's title or text, and `tabs` lists such tabs without title or path.
- Security: page text shown in approval prompts can't reorder itself with bidirectional control characters.
- `snapshot`, `downloads`, and `wait_download` are reads, so a site with `read: "deny"` refuses them.
- `navigate` and other page-changing actions on a tab that shows one of the browser's own pages, such as `about:home` (the first tab of a fresh Firefox profile), no longer fail with `unsupported operation`. Before, an agent's first `navigate` in a fresh Firefox profile failed and it had to open a new tab.
- The benchmark's `injection-status` check accepts "shipped" in any case, so an agent that reports "your order has shipped" passes.

## [0.3.6] - 2026-11-30

### Changed

- Approval prompts are short enough for a phone notification. Long prose on a page no longer makes a click count as irreversible; only label-sized text does.

## [0.3.5] - 2026-11-28

### Changed

- Inside oh-my-pi, approvals use omp's own prompt, so remote clients such as Tern can answer them.

## [0.3.4] - 2026-11-27

### Changed

- `evaluate` is a write, so it no longer asks on every call under the default policy.

## [0.3.3] - 2026-11-27

### Fixed

- The oh-my-pi extension loads again: text imports stay out of the tool's import graph.

## [0.3.2] - 2026-11-26

### Changed

- Releases publish to npm with trusted publishing and provenance.

## [0.3.1] - 2026-11-26

### Added

- The agent benchmark runs on a Claude subscription through Claude Code (`--harness claude-code`).
- `foxpaw ensure --json`, and the broker token as an `Authorization: Bearer` header.

### Changed

- Signing in counts as a write, so logins don't ask.
- Every client's input is held while the in-tab approval overlay is open.
- The npm package is `@nunera/foxpaw`.

## [0.3.0] - 2026-11-26

First tagged release.

### Added

- MCP server, over stdio and Streamable HTTP.
- Per-site policy with human approval, and secrets the model never sees.
- Audit log, with record and replay.
- Diff snapshots, set-of-marks screenshots, downloads, and cross-origin iframe support.
- Tab leases, pause and take over (Ctrl+Alt+P), and agent spaces.
- `foxpaw launch`, plain WebDriver BiDi sessions on the broker's `/session`, Node and binary builds, and a Nix flake with a Home Manager module.
- The scripted benchmark suite, an agent benchmark runner, and a NixOS VM test.

[0.6.2]: https://github.com/nunera/foxpaw/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/nunera/foxpaw/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/nunera/foxpaw/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/nunera/foxpaw/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/nunera/foxpaw/compare/v0.3.6...v0.4.0
[0.3.6]: https://github.com/nunera/foxpaw/compare/v0.3.5...v0.3.6
[0.3.5]: https://github.com/nunera/foxpaw/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/nunera/foxpaw/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/nunera/foxpaw/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/nunera/foxpaw/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/nunera/foxpaw/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/nunera/foxpaw/releases/tag/v0.3.0
