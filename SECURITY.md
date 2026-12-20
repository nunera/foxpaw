# Security policy

foxpaw drives a browser that's signed in to your accounts, so security bugs here can cost people money. Reports are welcome, and so are reports of things that merely look wrong.

## Reporting a vulnerability

Report it privately through GitHub: [Security → Report a vulnerability](https://github.com/nunera/foxpaw/security/advisories/new). Please don't open a public issue for anything exploitable.

Include what you can of:

- the foxpaw version (`foxpaw --version` or `package.json`), browser and version, and OS;
- what an attacker controls (a web page, the model's tool calls, a local process, another user account);
- steps or a script that reproduces it, and what you expected instead.

You should get a first reply within a week. Fixes ship as a patch release with a [CHANGELOG](CHANGELOG.md) entry that credits you, unless you'd rather not be named. If a report turns out to be outside the threat model, you'll get an explanation and, where it helps, a documentation fix.

## Supported versions

foxpaw is pre-1.0. Security fixes go into the latest minor release only. Upgrade with `npm install -g @nunera/foxpaw@latest` (or your install route in [docs/install.md](docs/install.md)).

| Version | Supported |
| --- | --- |
| 0.4.x | yes |
| < 0.4 | no |

## What counts

[docs/threat-model.md](docs/threat-model.md) spells out what foxpaw defends against and what it doesn't. In short, these are vulnerabilities:

- a web page reaching the broker, the MCP HTTP server, or the browser's remote-control port through foxpaw;
- a page or a prompt-injected model getting an action past the policy layer: an irreversible action that runs without the approval your policy requires, a denied action that runs, content from a read-denied site reaching the model;
- a page or the agent answering an approval prompt, or faking the pause hotkey;
- a secret's value reaching the model, the audit log, or an origin it isn't configured for;
- another user account on the machine reaching the broker or reading foxpaw's tokens;
- anything in `foxpaw autoconfig` or `foxpaw launch` that weakens the browser beyond what [docs/remote-agent.md](docs/remote-agent.md) describes.

These are known limits, not vulnerabilities (but better ideas are welcome as issues):

- a program running as your user, including an agent with a shell, can do anything you can, including reading the token and rewriting the config;
- any local process can open a session on Firefox's remote-control port while no session is open: before the broker connects at startup (usually under a second), or on a browser you started yourself before an agent first uses it;
- the click classifier is a heuristic: a script-driven `<div>` that pays on an ordinary click looks like any other click.
