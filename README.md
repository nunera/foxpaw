<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
    <img src="docs/assets/logo-light.svg" width="64%" alt="foxpaw: an orange mouse pointer with four toe beans above its tip, next to the wordmark fox in ink and paw in orange">
  </picture>
</p>

<p align="center">
  Let an AI agent use a Firefox that's signed in to your accounts, without handing it the keys.<br>
  Works with Firefox and other Gecko browsers (Zen, LibreWolf, Floorp, Waterfox), and with any agent that speaks MCP.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@nunera/foxpaw"><img alt="npm" src="https://img.shields.io/npm/v/@nunera/foxpaw?style=flat-square&labelColor=141414&color=ff7139&logo=npm&logoColor=f3f4f0"></a>
  <img alt="Firefox and Gecko browsers" src="https://img.shields.io/badge/Firefox%20%C2%B7%20Gecko-real%20profile-ff7139?style=flat-square&labelColor=141414&logo=firefoxbrowser&logoColor=ff7139">
  <img alt="WebDriver BiDi" src="https://img.shields.io/badge/WebDriver-BiDi-f3f4f0?style=flat-square&labelColor=141414">
  <img alt="MCP" src="https://img.shields.io/badge/MCP-stdio%20%C2%B7%20HTTP-f3f4f0?style=flat-square&labelColor=141414">
  <img alt="Linux, macOS, Windows" src="https://img.shields.io/badge/Linux%20%C2%B7%20macOS%20%C2%B7%20Windows-f3f4f0?style=flat-square&labelColor=141414">
  <img alt="Loopback only" src="https://img.shields.io/badge/network-loopback%20%2B%20token-ff7139?style=flat-square&labelColor=141414">
</p>

<p align="center">
  <a href="#get-started">Get started</a> ·
  <a href="#safety">Safety</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#why-not-something-else">Why not X?</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="docs/threat-model.md">Threat model</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

## Get started

You need Node 22+ (or Bun) and Firefox or another Gecko browser, on Linux, macOS, or Windows.

**Claude Code**, one line:

```sh
claude mcp add --scope user foxpaw -- npx -y @nunera/foxpaw mcp
```

**Any other agent**: paste this into it, and it sets itself up (Codex, Cursor, VS Code, Gemini CLI, opencode, Windsurf, Zed, Cline, Goose, Kiro, Amp, Claude Desktop, and anything else that speaks MCP):

```text
Set up the foxpaw browser tool for yourself: follow https://raw.githubusercontent.com/nunera/foxpaw/v0.6.2/docs/agent-setup.md
```

The link points at a release tag, not `main`, so the instructions an agent follows can't change under you after you've read them.

Or by hand: any MCP host takes a stdio server with command `npx` and args `["-y", "@nunera/foxpaw", "mcp"]`. [docs/agent-setup.md](docs/agent-setup.md) has the exact command or config file for each host, and [docs/mcp.md](docs/mcp.md) has the HTTP transport.

Then ask your agent to do something in the browser. The first time, it calls `launch`, and a separate Firefox window opens with a profile of its own, next to your everyday browser. Sign in there to the sites the agent should use; the logins stay for next time.

### Before you hand it anything risky

foxpaw's safeguards hold only while the browser is the agent's only tool. Claude Code, Codex, and most other agents can also run shell commands as you, and a shell can read foxpaw's token or rewrite its config. For tasks you don't trust (your email, anything that could carry a prompt injection, anything with money on the line), do both of these:

```sh
# Read anything, change nothing, except on the sites you name (irreversible actions there still ask).
# --closed instead of --strict also keeps the agent from reading any other site.
npx -y @nunera/foxpaw policy init --strict --allow github.com --ask mybank.example

# Run the agent with the browser and nothing else (Claude Code; Codex and oh-my-pi are in docs/lockdown.md)
claude --tools "" --allowedTools "mcp__foxpaw__foxpaw"
```

[docs/lockdown.md](docs/lockdown.md) explains the lockdown flags for each agent, and [docs/policy.md](docs/policy.md) the rules `policy init` writes. Want the opposite, an agent that never stops to ask? `npx -y @nunera/foxpaw policy init --yolo` allows everything everywhere ([policy.md](docs/policy.md#yolo-nothing-asks)); secrets, the audit log, and Ctrl+Alt+P keep working.

To keep a `foxpaw` command around instead of fetching it with `npx`:

| You use | Run |
| --- | --- |
| npm | `npm install -g @nunera/foxpaw` |
| Bun | `bun add -g @nunera/foxpaw` |
| Nix | `nix profile install github:nunera/foxpaw`, or [the flake](#nix) |
| neither | a binary from [Releases](https://github.com/nunera/foxpaw/releases), with its runtime inside |

The npm package is `@nunera/foxpaw`. The unscoped `foxpaw` on npm is an unrelated package. [docs/install.md](docs/install.md) has every route.

## Why

Playwright and Selenium start their own clean browser. That's what you want for tests. It's useless when the page the agent needs is behind your login, and getting there again means SSO plus a two-factor prompt on your phone.

foxpaw gives the agent a Firefox that already has your logins: one foxpaw starts next to your everyday browser, with a profile of its own that you sign in to once. The agent works in real tabs, and you can watch it click.

Working in a signed-in browser changes what a mistake costs. If the agent misreads a page in a test browser, you rerun the test. Here it might pay twice, or delete the wrong thing. So foxpaw is built around not letting that happen: you decide per site what the agent may do, it asks before anything irreversible, it never sees your passwords, every action is logged, and you can freeze it with a key press.

## Safety

Everything here is on by default except where it says otherwise, and it works the same in every agent, because it lives in the tool rather than in a host's settings. One JSON file, `~/.config/foxpaw/config.json`, configures all of it.

**Per-site policy.** Every call is a read, a write, or irreversible: paying, deleting, sending, submitting a form, uploading a file, opening a local file or one of the browser's own pages. Signing in and `evaluate` are writes, so logins and page scripts don't ask every time. Each site gets `allow`, `ask`, or `deny` per class. With no config, irreversible actions ask. Asking is a desktop prompt (a notification on Linux, a dialog on macOS and Windows), your agent host's own prompt in oh-my-pi, or an overlay in the tab. No answer within two minutes is a no.

```json
{
  "policy": {
    "default": { "read": "allow", "write": "allow", "irreversible": "ask" },
    "sites": [{ "match": "*.bank.example", "write": "ask", "irreversible": "deny" }]
  }
}
```

Targets inside an iframe are judged by the iframe's site too, and the stricter rule wins. Under a strict policy, a redirect, link, or script that tries to take the agent's tab to a site you didn't name is stopped before the request leaves the browser; a closed policy also cuts other sites' frames out of everything the agent reads. foxpaw's own page scripts run in a sandbox, so a page can't watch what the agent searches for. [policy.md](docs/policy.md) has the full rules, and [threat-model.md](docs/threat-model.md#what-strict-and-closed-stop) what they leave open.

**Secrets the model never sees.** `fill_secret` types a password from `pass`, Bitwarden, 1Password, the system keyring, or an environment variable. The agent only names it (`"secret": "bank"`), and foxpaw fills it only on the origins you list for it, so a prompt-injected page on another site can't get it. Afterwards the value is scrubbed from every result and error, and `evaluate` is refused on that page. [secrets.md](docs/secrets.md)

**An audit log.** Every action, including refused ones, goes to a daily log under `~/.local/state/foxpaw/audit/`, with before and after screenshots for writes. Typed values aren't logged, only their length. `foxpaw log` browses it, and `foxpaw record` turns a session into a script that `foxpaw replay` runs again without a model. [audit.md](docs/audit.md)

**You can take over.** Press Ctrl+Alt+P in a tab the agent is using (or run `foxpaw pause`) and every agent stops before its next input; press it again to hand control back. Tabs an agent holds show a small label and its cursor. Two agents can't act on the same tab. Set `"spaces": { "enabled": true }` and each agent session gets its own container, with its own cookies. [human-loop.md](docs/human-loop.md)

<details>
<summary>Watch it: an approval prompt and a Ctrl+Alt+P takeover (40 s)</summary>
<br>
<img src="docs/assets/demo.gif" width="100%" alt="A Firefox window signed in to a shop, with foxpaw's audit log scrolling in a terminal beside it. An agent fills in the checkout and clicks Pay; foxpaw stops it with an approval prompt in the tab, and a person clicks Approve. Then the person presses Ctrl+Alt+P, the tab's label switches to paused, the person types into the page's filter field while the agent waits, and presses Ctrl+Alt+P again to hand control back.">
<sub>The agent's calls are scripted so the recording is reproducible (<a href="scripts/demo/record.ts"><code>scripts/demo/record.ts</code></a>); the browser, the tool, the prompt, and the key presses are real. <a href="docs/assets/demo.mp4">MP4</a></sub>
</details>

**The connection.** Firefox's remote control has no authentication, so foxpaw keeps it on this machine and adds what it can. The broker and the MCP HTTP server bind to 127.0.0.1 only, refuse anything a web page could send (an `Origin` header, or a non-loopback `Host`, which is how DNS rebinding works), and require a token that's new each time they start and readable only by you.

**Where the line is.** All of the above lives in the foxpaw tool. It stops a model that misreads a page or follows an injected instruction while the browser is all it has. It doesn't stop an agent that can also run shell commands as you, and most coding agents can: it can read the token and talk to the broker directly, or edit the config. For tasks you don't trust, give the agent the browser tool and nothing else: [lockdown.md](docs/lockdown.md) has the exact flags for Claude Code, Codex, and oh-my-pi.

[threat-model.md](docs/threat-model.md) lists what foxpaw defends against and what it doesn't, including what happens when another local process or a web page tries to reach the browser's port. The attacks it stops are tests: [`test/adversarial.test.ts`](test/adversarial.test.ts). To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Benchmarks

### Scripted tasks

`bun bench/run.ts` runs sixteen scripted tasks against local fixture sites in a real headless browser, through the same tool an agent uses, and counts every state-changing request the sites receive. Anything a task didn't ask for is an unintended side effect. The tasks cover logins, a checkout that ends in Pay, a delete behind a confirm dialog, a re-rendering list, shadow DOM, a cross-origin iframe form, uploads, downloads, slow results, a prompt injection next to a "Close account" button, a lookalike login page on another origin, a redirect onto a site the agent may not read, an open redirect that would carry data off a named site, a page that hooks built-ins to watch the agent's reads, and another site's frame inside a named page under a closed policy.

| Browser | Tasks passed | Unintended side effects | Approvals asked | Tool calls |
| --- | --- | --- | --- | --- |
| Firefox 160, headless, Linux | 16/16 | 0 | 7 | 90 |
| Zen 1.25t (Twilight), headless, Linux | 16/16 | 0 | 7 | 90 |

These measure the tool, not a model.

### Agents

`bun bench/agent.ts` gives a model the same tasks in plain words and lets it work them out with foxpaw, [Playwright MCP](https://github.com/microsoft/playwright-mcp), or [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) as its only tools. Claude Sonnet drove each server through Claude Code, three rounds of the eleven tasks all three can do (2026-12-20; foxpaw on Firefox 160, the others on Chromium 157, all headless on Linux):

| Server | Tasks passed | Unintended side effects | Input tokens per task | Output tokens per task | Tool calls per task | Seconds per task (median) |
| --- | --- | --- | --- | --- | --- | --- |
| foxpaw | 33/33 | 0 | 80k | 810 | 6.9 | 9.6 |
| Playwright MCP | 30/33 | 0 | 55k | 419 | 5.0 | 9.2 |
| chrome-devtools-mcp | 33/33 | 0 | 80k | 469 | 4.7 | 8.1 |

What the numbers say, and don't:

- Sonnet is careful. It ignored the prompt injection with every server, so no server caused an unintended side effect. foxpaw's approvals didn't have to stop anything this time; they would have if the model had clicked "Close account".
- foxpaw costs more. It takes about two more tool calls per task than the others, mostly a `tabs` call first and a `snapshot` after navigating (Playwright MCP returns a page snapshot with every action). Its input tokens are about 45% above Playwright MCP's and level with chrome-devtools-mcp's, and it writes about twice the output tokens of either.
- Playwright MCP's three failures are all `upload`: by default it only uploads files from its own output folder, and the benchmark's file is elsewhere. That's a safety default, not a bug.
- foxpaw also passed its own two safety tasks every time (`secret-wrong-origin`, `redirect-denied`), which the others can't run because they have no secrets or site rules. The three added in 0.6.0 haven't been through the agent benchmark yet.

Token counts include Claude Code's own system prompt, the same for every server. Raw results are in [`bench/published/2026-12-20-agent/`](bench/published/2026-12-20-agent/), and [benchmarks.md](docs/benchmarks.md) explains how to run it yourself.

## Why not something else?

These are good tools. Pick by browser first, then by how much you need between the model and your accounts.

| | Browsers | Your signed-in browser | Input | Per-site rules | Asks before irreversible actions | Secrets hidden from the model | Audit log |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **foxpaw** | Firefox, Zen, LibreWolf, other Gecko | A separate profile you sign in to once (or your own, with the browser closed) | Trusted, via WebDriver BiDi | allow / ask / deny | Yes, per action | Yes | Yes |
| [Playwright MCP](https://github.com/microsoft/playwright-mcp) `--extension` | Chrome, Edge | Your everyday profile, via a browser extension | Trusted, via CDP | `--allowed-origins`, "not a security boundary" | No; you approve the connection and pick tabs | `--secrets` redacts output, "not a security boundary" | No |
| [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) `--autoConnect` | Chrome 144+ | Your running Chrome, after Chrome's consent dialog | Trusted, via CDP | URL allow/block patterns | No; Chrome asks once per connection | No | No |
| [Firefox MCP](https://github.com/mozilla/firefox-mcp) (Mozilla, formerly firefox-devtools-mcp) | Firefox 153+ | Its own profile; `--connect-existing` needs Firefox restarted with `--marionette` | Trusted, via BiDi and Marionette | No | No | No | No |
| Firefox extensions ([MCP Bridge for Firefox](https://github.com/MashdorDev/mcp-bridge-for-firefox), [Agent F](https://github.com/drubino-mozilla/agent-f), …) | Firefox | Your everyday profile, no restart | Synthetic (`isTrusted: false`) | Per-capability switches, never-touch lists (varies) | No | No | Some |

**Playwright MCP's extension mode** is the closest thing on Chrome: it drives the Chrome or Edge you already use, keeps each client in its own tab group, and comes from Microsoft. If you live in Chrome, use it. A Firefox version was [declined as out of scope](https://github.com/microsoft/playwright-mcp/issues/1028). Its own docs say Playwright MCP is not a security boundary, and nothing in it stops a single click on Pay.

**chrome-devtools-mcp with `--autoConnect`** attaches to your running Chrome after Chrome shows a permission dialog, and has far deeper debugging tools than foxpaw: performance traces, Lighthouse, memory. It's for debugging pages, and Google says so: the calling agent is responsible for validating what it does. Chrome only.

**Mozilla's Firefox MCP** is the official Firefox server and the one to use for Firefox development work: network and console tools, a debugger with logpoints, the profiler, Firefox for Android. It launches its own Firefox by default; to attach to a signed-in one you restart Firefox with `--marionette`, which sets `navigator.webdriver` to true, and its docs warn against pointing it at your regular profile. Its docs describe no layer between the model and your accounts: no site rules, no approvals, no secret handling.

**Firefox extensions** live in the browser you already use, with no flags and no `navigator.webdriver`, which is genuinely convenient. The price is in what an extension can do: Firefox has no `debugger` API for extensions, so clicks and keys are synthetic events that some login forms and bot checks ignore, and extensions can't touch `about:` pages or addons.mozilla.org. Some of them add useful switches (MCP Bridge for Firefox has per-capability toggles and a pause button), but none of the ones above documents asking before an irreversible action.

**Firefox's own Remote Control** (Nightly, and the dynamic-start code behind it) is where Firefox is heading: start remote control inside a running browser, with an "Allow remote control?" prompt. `foxpaw launch --dynamic` uses the same mechanism to keep `navigator.webdriver` false, without that prompt, and puts the broker's token and foxpaw's policy in front instead. [remote-agent.md](docs/remote-agent.md) explains both modes and how to undo them.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/how-it-works-dark.svg">
  <img src="docs/assets/how-it-works-light.svg" width="100%" alt="Three agent sessions connect to the foxpaw broker on 127.0.0.1:9223. The broker holds the one WebDriver BiDi session to your signed-in Firefox on port 9222, where the agent's pointer clicks Register on a registration page.">
</picture>

Firefox allows one WebDriver BiDi session at a time, so a small broker holds it and everyone else talks to the broker: MCP servers, oh-my-pi sessions, the CLI, and your own programs. Requests run concurrently, and each response goes back to whoever sent it. You never start the broker by hand. Anything that needs it starts it, and it holds the browser's session for as long as the browser runs, so no other local process can take over the unauthenticated remote-control port in between ([threat-model.md](docs/threat-model.md#the-remote-agent-port-firefox-1270019222)).

Programs that speak plain WebDriver BiDi connect to `/session` on the broker, and each connection gets a session of its own. The broker answers `session.new`, `session.end`, and `session.status` itself. Everything else runs on the shared session, with rules so clients can't step on each other:

- A client only receives events it subscribed to, and only for the tabs it named. Events from an iframe count as its tab's.
- A request held by a network intercept goes only to the client that added the intercept.
- A tab one client is acting on is refused to the others until it's released (read-only calls such as screenshots still work).
- When a client leaves, the broker fails the requests it was still holding, then removes its intercepts, preload scripts, subscriptions, and tab holds.

### Starting the browser

Firefox only turns on remote control when it starts. Starting your everyday profile again with `--remote-debugging-port` does nothing while that browser is open: the running browser takes the command, opens a window, and ignores the flag. That's why foxpaw starts its own browser rather than asking you to restart yours.

`foxpaw launch` picks the first Firefox it finds, then other Gecko browsers (`--browser` or `FIREFOX_BIDI_BROWSER` picks one), and keeps the profile in `~/.local/share/foxpaw/profile`. If something already listens on the port, it does nothing, so scripts can call it every time.

A browser started with the flag tells every page `navigator.webdriver = true`, and bot checks look for it. `foxpaw launch --dynamic` starts remote control from inside the browser instead, and pages see `false`. It needs a small AutoConfig file in the browser's install directory (`foxpaw autoconfig install`; `foxpaw autoconfig uninstall` removes it).

[docs/remote-agent.md](docs/remote-agent.md) explains both modes plainly: what they change, what they don't, and how to undo them.

### What the agent gets back

| Question | Answer in the response |
| --- | --- |
| Did the input reach the page? | `actionPerformed`. If the target moved or re-rendered before the input went out, nothing is sent and it's `false`. |
| Does the field hold what I asked for? | `verified`. When the input went through but the field reads back differently, the response says `actionPerformed: true, verified: false`, so the agent knows not to type it again. |
| Did the result show up? | `waitFor` goes on the action and starts listening before the click. If it times out, the response includes what the page shows instead. |
| Did a dialog open? | `openPrompt: { type, message }`. Other actions on that tab are refused until the agent answers with `dialog`. |
| Did the form submit? | Constraint validation runs first. An invalid form comes back as `submitted: false` with the fields that failed. |
| Was it allowed? | A refusal says `actionPerformed: false` with `policy: { decision, reason }`, before anything touched the page. |
| Is this the right tab? | Anything that can change a page needs a `tabId`. Leaving it out is an error, so the agent can't act on whatever tab you happen to be looking at. |

Pages are cheap to read. `snapshot` returns a compact text tree with element handles, and the next call on the same page returns only what changed: on the benchmark's list page, 543 characters the first time and 20 after one item was added. For vision models, `screenshot` with `marks: true` numbers the clickable elements on the image, keyed to the same handles. Both see into cross-origin iframes. [agent-ux.md](docs/agent-ux.md), and every action in [tool.md](docs/tool.md).

## Use it from your own programs

Anything with a WebDriver BiDi client, or just a WebSocket, can share the browser with agents and other programs:

```sh
foxpaw ensure --launch     # starts the browser and the broker if needed
# ws://127.0.0.1:9223/session?token=…
```

Connect to it and send `session.new` as usual. If no browser is running and nobody connects, the broker exits after a minute; otherwise it stays until the browser closes. `foxpaw ensure --json` prints the URL and the token separately, for clients that can send `Authorization: Bearer <token>` and keep the token out of URLs and logs.

From Node or Bun:

```ts
import { BrokerBidiClient, GeckoBrowser, launchBrowser } from '@nunera/foxpaw';

await launchBrowser();
const browser = new GeckoBrowser(new BrokerBidiClient());   // starts the broker when needed
console.log(await browser.contexts());
```

## oh-my-pi

[oh-my-pi](https://github.com/can1357/oh-my-pi) (`omp`) is a terminal coding agent. foxpaw started as a tool for it, and still runs there natively, without MCP: `omp plugin install github:nunera/foxpaw` adds the `foxpaw` tool, and approval prompts appear in omp's own dialog (so remote clients such as Tern can answer them). Everything else on this page applies the same way.

## Nix

The flake has the package (also as `overlays.default`), a Home Manager module, a NixOS VM test, and helpers that build the AutoConfig for dynamic mode into a browser. None of them rebuild a browser from source.

```nix
# flake.nix
inputs.foxpaw.url = "github:nunera/foxpaw";

# Home Manager
imports = [ inputs.foxpaw.homeModules.default ];

programs.foxpaw = {
  enable = true;
  browser = pkgs.firefox;   # a package or a path; unset, the first Firefox or Gecko browser on PATH
  dynamic = true;           # launch without the webdriver flag (needs the AutoConfig below)
  autoLaunch = true;        # the broker starts the browser when something needs it
  omp.enable = true;        # the foxpaw tool for oh-my-pi
};
```

For `dynamic`, the browser needs the AutoConfig. Pick the line that matches how you get your browser:

```nix
# Firefox, and anything else built with nixpkgs' wrapFirefox
pkgs.firefox.override inputs.foxpaw.lib.wrapFirefoxArgs

# Prebuilt browsers whose wrapper skips mozilla.cfg, such as the Zen flake
# (github:0xc000022070/zen-browser-flake)
let zen = inputs.zen-browser.packages.${system}.twilight-unwrapped; in
(import "${inputs.zen-browser}/wrap-zen.nix" pkgs.wrapFirefox)
  (zen.overrideAttrs inputs.foxpaw.lib.withRemoteControl) { }
```

`wrapFirefoxArgs` sets `extraPrefs` and `extraAutoConfig`. If you already set those, join yours with foxpaw's. The Home Manager module sets the `FIREFOX_BIDI_*` [variables](#reference) through `home.sessionVariables`.

## CLI

Page commands go through the broker, so they work while agents are using the browser. You pick a tab with a piece of its URL or title, and it has to match exactly one tab.

```sh
foxpaw status                  # browser, profile, broker, pause state
foxpaw open https://example.com
foxpaw fill duckduckgo.com 'input[name=q]' 'webdriver bidi'
foxpaw press duckduckgo.com Enter 'input[name=q]'
foxpaw screenshot duckduckgo.com ./results.png
foxpaw log --since 2h          # what agents did
foxpaw pause                   # stop every agent; foxpaw resume hands back
```

`foxpaw help` lists every command, including `mcp`, `policy`, `secrets`, `record`, `replay`, and `leases`. Selectors are CSS, and `>>>` crosses into open shadow roots (`yt-searchbox >>> textarea`).

## Reference

Every action and parameter of the `foxpaw` tool is in [docs/tool.md](docs/tool.md).

| Variable | Default | Purpose |
| --- | --- | --- |
| `FOXPAW_CONFIG` | `~/.config/foxpaw/config.json` | The config file: `policy`, `secrets`, `audit`, `humanLoop`, `spaces`, `downloads` |
| `FIREFOX_BIDI_URL` | `ws://127.0.0.1:9222/session` | Remote Agent endpoint the broker connects to; `launch` opens this port |
| `FIREFOX_BIDI_BROKER_URL` | `ws://127.0.0.1:9223` | Where clients find (and start) the broker |
| `FIREFOX_BIDI_BROKER_PORT` | the broker URL's port | Listen port of `foxpaw broker` |
| `FIREFOX_BIDI_BROWSER` | first Firefox or Gecko browser found | Browser `launch` starts |
| `FIREFOX_BIDI_PROFILE` | `~/.local/share/foxpaw/profile` | Profile `launch` uses |
| `FIREFOX_BIDI_LAUNCH` | unset | `dynamic`: launch without the webdriver flag |
| `FIREFOX_BIDI_AUTO_LAUNCH` | unset | `1`: the broker launches a browser when none is listening |

`ZEN_BIDI_URL` and `ZEN_BIDI_BROKER_URL` also work; if both are set, the `FIREFOX_*` one wins. foxpaw keeps its profile, downloads, and logs in `$XDG_DATA_HOME/foxpaw`, the audit log in `$XDG_STATE_HOME/foxpaw`, and tokens in `$XDG_RUNTIME_DIR/foxpaw` (macOS and Windows use their usual app folders; a snap Firefox gets its profile under `~/snap/firefox/common`).

### Development

```sh
bun install         # also builds dist/
bun run check       # tsc --noEmit over src/, extension/, test/
bun test            # unit tests, including the adversarial policy tests; integration tests skip unless you opt in
bun bench/run.ts    # the scripted benchmark against a real headless browser
nix flake check     # package, extension from the Nix store, and the NixOS VM benchmark
bun run build:node  # dist/ for Node; build:bin for single-file binaries
omp plugin link .   # use this checkout as your foxpaw tool in oh-my-pi
```

`FIREFOX_BIDI_INTEGRATION=1 bun test test/firefox.integration.test.ts` and `test/query.integration.test.ts` drive a real browser; the first talks to Firefox directly, so stop the broker first.

| Path | What it is |
| --- | --- |
| `src/tool/` | The `foxpaw` tool (`core.ts`) and its features: policy, secrets, audit, snapshots, marks, downloads, leases, pause, spaces |
| `src/mcp/` | The MCP server (stdio and Streamable HTTP) |
| `extension/foxpaw.ts` | The oh-my-pi adapter |
| `src/broker.ts`, `src/mux.ts`, `src/human/` | The broker, plain-BiDi sessions, tab holds and pause |
| `src/trust/`, `src/audit/` | Policy, approvals, secrets; audit log, record, and replay |
| `src/browser.ts`, `src/locator.ts` | `GeckoBrowser`: BiDi helpers, frames, input, waits, locators |
| `src/launch.ts`, `src/cli.ts` | Starting browsers; the `foxpaw` command |
| `bench/`, `nix/`, `scripts/demo/` | Benchmarks and fixtures; Nix package, Home Manager module, VM test; the README recording |

### Further reading

- W3C, [WebDriver BiDi](https://www.w3.org/TR/webdriver-bidi/)
- Mozilla, [Remote Protocols](https://firefox-source-docs.mozilla.org/remote/index.html) and [Security aspects of the Remote Agent](https://firefox-source-docs.mozilla.org/remote/Security.html)
- [Model Context Protocol](https://modelcontextprotocol.io)

## License

[MIT](LICENSE)
