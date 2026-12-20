# Policy

foxpaw sorts every `foxpaw` tool call into one of three classes and decides per site whether it runs, needs your approval, or is refused. The decision happens before anything reaches the page.

| class | actions |
|---|---|
| read | `tabs`, `inspect`, `snapshot`, `query`, `table`, `form_schema`, `field_state`, `screenshot`, `events`, `downloads`, waits, `assert`, `hover`, `scroll`, `activate` |
| write | `navigate`, `open`, `reload`, `history`, `close`, `fill`, `type`, `select`, `check`, `drag`, `fill_secret`, `evaluate`, clicks on ordinary elements, signing in (see below), and actions added by other features |
| irreversible | `upload`, `submit_form`, batch `commit` steps, `navigate` or `open` to a local file or one of the browser's own pages, and `click`, `double_click`, `pointer` up, or `press` Enter (also `type` text with a newline) on a submit control, on an element whose accessible name or text is label-sized (60 characters or less) and contains one of the words pay, purchase, buy, order, checkout, delete, remove, send, submit, confirm, transfer, publish, post, sign, unsubscribe (whole words, any case), or on any element inside a `<form method="post">`. Accepting a dialog whose message contains one of those words is irreversible too. |

`press` Enter with no target goes to whatever has focus, so it counts as irreversible. A `batch` takes the class of its most severe step.

`upload` is irreversible because it hands a local file to the page, and the page's script can send it anywhere the moment it arrives; an agent following an injected instruction could otherwise upload your SSH key without asking.

Opening `file://` URLs and the browser's own pages (`about:logins` lists saved passwords; `about:config` and `about:preferences` change the browser; also `view-source:`, `chrome:`, `resource:`, `moz-extension:`) is irreversible: no site rule can name them, and they reach past the web. `about:blank`, `about:newtab`, and `about:home` are ordinary writes.

`evaluate` runs page script, which can do anything a click can. It still counts as a write because agents call it all the time to read pages, and a prompt on every call teaches you to click Approve without reading. To have it ask on a site, give the site `write: "ask"`. On a site whose `irreversible` rule is `deny`, `evaluate` (and `navigate` to a `javascript:` URL) is denied too, so script can't do what the rule forbids. On a page where a secret was filled, `evaluate` is refused outright ([secrets.md](secrets.md)).

Signing in is a write. A click, Enter, or `submit_form` in a form with exactly one password field counts as logging in, even when the button says "Sign in", "Submit", or "Confirm", so logins don't ask every time. Sign-up and password-change forms (two or more password fields) stay irreversible, and so does a button on a sign-in form that says pay, purchase, buy, order, checkout, delete, remove, send, transfer, publish, or unsubscribe. A page could dress a payment form up as a login; if that matters on a site, give it a rule that asks for writes.

With no configuration, reads and writes are allowed and irreversible actions ask.

## The strict setup, in one step

Most people shouldn't have to write this file. For tasks you don't fully trust, this is the setup the rest of this page builds toward:

```sh
foxpaw policy init --strict --allow github.com --allow '*.github.com' --ask mybank.example
```

It writes `"preset": "strict"` plus one site rule per flag into your config file (keeping its other settings; `--force` replaces an existing `policy`):

- Everywhere: reads are allowed; writes and irreversible actions are denied. The agent can look at any page, but it can't type, click, or open pages anywhere you didn't name, which also limits where it could send what it read. A redirect, link, or script on a named site that tries to take the tab somewhere you didn't name is stopped before the request leaves the browser ([below](#where-a-navigation-lands)).
- `--allow` sites: writes are allowed and irreversible actions ask.
- `--ask` sites: every write asks, irreversible actions too. Use it for your bank and your email.

Then give the agent the browser and nothing else ([lockdown.md](lockdown.md)); a shell gets around every rule here. Listing tabs, starting a browser (`launch`), handing a tab back (`release`), and leaving an empty tab are always allowed.

`"preset"` sets the defaults; an explicit `"default"` key still overrides any class of it.

## Closed: nothing you didn't name

Strict still lets the agent read any page, and a page it reads can carry instructions. Closed denies reads too:

```sh
foxpaw policy init --closed --allow github.com --ask mybank.example
```

This writes `"preset": "closed"`, and the listed sites get `"read": "allow"` on top of the strict rules above. The agent can't read a page on any other site, and an iframe from another site inside a named page is cut out of every read: `snapshot`, `inspect`, `query`, `table`, waits, and the rest never see it, and foxpaw runs none of its own script in it. Frames without a site of their own (`about:blank`, `srcdoc`, `data:`) hold what their parent put there and go with their parent; a frame inside a cut frame is cut with it. A read with frames left out says so:

```json
"policy": { "withheldFrames": ["https://ads.example"] },
"note": "This page embeds frames from https://ads.example, which the user's policy does not let you read; their content is not in this result."
```

A frame is cut unless its site's `read` rule is `allow`; `ask` there counts as no. Screenshots still show the frame's pixels.

Closed is for tasks where the sites are known in advance. On a named site, content other people wrote (an email in your inbox, a comment) still reaches the agent, so injection through a named site is still possible; see [threat-model.md](threat-model.md#what-strict-and-closed-stop).

## YOLO: nothing asks

If you'd rather the agent just get on with it:

```sh
foxpaw policy init --yolo
foxpaw policy init --yolo --ask mybank.example   # everything goes, except changes on your bank
```

This writes `"preset": "yolo"`: every class is allowed on every site, so nothing asks, and page loads aren't held. The agent can pay, delete, send, upload local files, and open `file://` pages without stopping. `--ask` sites still ask for every write there, a page load into them included (`--allow` adds nothing under YOLO, so it's refused).

Policy is the only thing YOLO turns off. Secrets still fill only on the origins you list for them and stay out of results, the audit log still records every action, and Ctrl+Alt+P still pauses the agent. To go back, run `foxpaw policy init --force` for the default (irreversible actions ask), or `--strict`.

So it's never on by accident, every start says so: `foxpaw mcp` prints a warning to stderr, and oh-my-pi shows it as a notification when a session starts. Any policy whose default lets irreversible actions run unasked gets the warning, whether `--yolo` wrote it or you did.

## Configuration

The `policy` key in foxpaw's config file (`~/.config/foxpaw/config.json`; `FOXPAW_CONFIG` overrides):

```json
{
  "policy": {
    "default": { "read": "allow", "write": "allow", "irreversible": "ask" },
    "sites": [
      { "match": "*.bank.example", "write": "ask", "irreversible": "deny" },
      { "match": "https://pay.bank.example", "irreversible": "ask" },
      { "match": "news.example", "write": "deny" }
    ],
    "approval": { "method": "auto", "timeoutMs": 120000 }
  }
}
```

Each of `read`, `write`, `irreversible` is `allow`, `ask`, or `deny`.

`match` is one of:

- `https://pay.bank.example`: exactly that origin (scheme, host, port).
- `bank.example`: that host, any scheme or port.
- `*.bank.example`: any subdomain of `bank.example` (not `bank.example` itself).

For each class, the most specific site that sets it wins (origin, then exact host, then the longest wildcard); a site that leaves a class out falls through to the next match and finally to `default`. In the example, `pay.bank.example` asks for irreversible actions and still asks for writes (from `*.bank.example`).

The decision uses the URL of the tab the call acts on. When the target element lives in an iframe, the iframe's URL counts too and the stricter decision wins: a `deny` for `*.evil.example` holds for an evil.example iframe on your bank's page, even if the bank itself is allowed. The prompt then names the iframe. `open` uses the URL being opened; `navigate` uses the stricter of the current page and the destination (an empty tab such as `about:blank` doesn't count, so the agent can always leave one).

The file is read on every call, so edits apply at once. If it can't be read or `policy` is invalid, every action is refused, and the refusal names the file, the setting, and what's wrong.

Check a decision without a browser:

```sh
foxpaw policy check https://pay.bank.example/send click
foxpaw policy show
```

## Approval

`ask` blocks the call until you answer. A timeout (`approval.timeoutMs`, default 120 s), a closed prompt, or no available approver means deny.

`approval.method` is one method or a list, tried in order; the first one available asks.

- `auto` (default): `approval.command` if set, then the agent host's own prompt, then the desktop prompt for your system.
- `host`: the agent host's own dialog. Inside oh-my-pi that is omp's confirm prompt, which shows in the terminal and in remote clients such as Tern, so you can approve from another device. Subagents and headless runs have no UI, so `auto` falls through to the desktop prompt there. MCP hosts have no such prompt yet.
- `notify-send`: a Linux notification with Approve and Deny buttons. Needs libnotify 0.7.9 or newer and a notification server that supports actions (GNOME, KDE, mako, dunst, swaync).
- `osascript`: a macOS dialog.
- `powershell`: a Windows message box.
- `command`: runs `approval.command` (a program path, or `[program, ...args]`; no shell). It gets the request as one line of JSON on stdin and approves only by exiting 0. Use it for a phone push, a password prompt, or scripted tests.
- `browser`: an overlay in the tab itself. It lives in a closed shadow root in a sandbox page scripts can't reach, stays on top, ignores synthetic clicks, and ignores clicks in its first 600 ms. BiDi input counts as a real click to the page, so while the overlay is open foxpaw pauses the broker: no client, the asking agent included, can send input, navigate, or run scripts until you answer. The page still owns everything around the overlay and can hide it or trick you into clicking, so it is weaker than a desktop prompt. Use it only where there is no desktop.

The request every approver sees:

```json
{
  "version": 1,
  "site": "https://shop.example",
  "url": "https://shop.example/cart",
  "tabId": "tab_2",
  "action": "click",
  "class": "irreversible",
  "reason": "submit control; default says ask",
  "target": { "tag": "button", "role": "button", "name": "Pay", "text": "Pay", "selector": "#pay" },
  "form": { "action": "https://shop.example/pay", "method": "post" },
  "timeoutMs": 120000
}
```

Some hosts stop waiting for a tool before you answer (Codex: 60 s by default); raise the host's tool timeout or lower `approval.timeoutMs`.

## What the agent sees

A refused call fails with `actionPerformed: false` and the decision:

```json
{
  "tabId": "tab_2",
  "action": "click",
  "actionPerformed": false,
  "error": "foxpaw policy refused this action: the user did not approve: denied via notify-send",
  "policy": { "decision": "ask", "reason": "the user did not approve: denied via notify-send", "class": "irreversible", "site": "https://shop.example", "rule": "default" },
  "note": "Nothing reached the page. Do not retry or work around this; tell the user what you wanted to do and why."
}
```

`decision` is `deny` for a deny rule or an invalid config, and `ask` when you didn't approve.

## Where a navigation lands

`navigate` and `open` are judged on the current page and the destination. A server redirect, a link, a `<meta>` refresh, or a script can still take the tab somewhere else.

Where writes aren't allowed on every site (a strict or closed policy, or any rule that asks or denies writes), foxpaw holds every page load in the agent's tabs until the policy agrees. Each redirect hop is judged on its own, by the `write` rule of the site it goes to: `allow` lets it through, `deny` stops it before the request leaves the browser, and `ask` asks you. Loads you approved for `navigate` or `open` aren't asked about twice, and loads while you have paused the agent (Ctrl+Alt+P) are yours and always go through. Only the tab's own document is held; images, scripts, and iframes inside it load as usual. A stopped load shows up in the result of the action that caused it, or of the next action in that tab:

```json
"policy": { "blockedLoads": [{ "site": "https://evil.example", "rule": "default", "reason": "writes are denied there by default; the page went there on its own (a redirect, a link, or a script)" }] }
```

A sign-in that passes through another site (an SSO provider such as `accounts.google.com`, or a bank's separate login host) is a chain of page loads, so under strict or closed each site in it needs a rule that allows writes, or the chain stops at the first unnamed one. `blockedLoads` names it.

When a navigation the policy let through ends up on a site whose `read` rule is `deny`, the result keeps only whether and how the action ran and the landing origin, never the page's title or text, and every later action there is judged by that site's rules. `tabs` lists read-denied tabs with their origin only and an empty title.

Site matching ignores what doesn't change the site: case, a trailing dot (`bank.example.`), the default port, credentials in the URL, and percent-encoding in the host.

## Limits

Classification looks at the element and form at the moment of the call. A page can still do anything on an ordinary click (a `<div>` that sends a payment from a script), so words and forms are a net, not a guarantee; `deny` writes on sites where any click matters. [threat-model.md](threat-model.md) lists the attacks policy stops (with the tests that show it) and the ones it doesn't.

### Who policy applies to

Policy runs in the `foxpaw` tool: oh-my-pi, `foxpaw mcp`, the CLI page commands, and `foxpaw replay`. Programs that talk plain WebDriver BiDi to the broker (`/session`) are trusted: they get tab leases and pause, but not policy or secret scrubbing.

That draws the line in a specific place. Policy stops a model that misreads a page or follows an injected instruction while it only has the browser tool. It does not stop an agent that can also run commands as you (oh-my-pi, Claude Code, and Codex all have a shell): that agent can read the broker token and connect to `/session`, or edit `config.json` to allow everything, because it is you as far as the system can tell. For untrusted tasks, give the agent the browser tool without a shell, or run it as a different user.
