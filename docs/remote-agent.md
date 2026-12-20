# Firefox's remote agent, and how foxpaw turns it on

Firefox has a built-in server for remote control called the Remote Agent. It speaks [WebDriver BiDi](https://www.w3.org/TR/webdriver-bidi/), the W3C protocol that Selenium, Puppeteer, and Playwright's Firefox support use. foxpaw needs it running, and Firefox keeps it off unless you ask for it. This page explains the two ways foxpaw asks, what each one changes, and how to undo it.

Since Firefox 141, WebDriver BiDi is the only remote protocol in release Firefox; the older Chrome DevTools Protocol (CDP) support was removed ([Mozilla, "CDP retirement in Firefox"](https://fxdx.dev/cdp-retirement-in-firefox/)). Zen, LibreWolf, Floorp, Waterfox, and other browsers built on Firefox's engine (Gecko) inherit the same Remote Agent, unless their build strips it (Tor Browser and Mullvad Browser do).

## The short version

```sh
foxpaw launch            # a separate Firefox with its own profile, remote control on port 9222
foxpaw status            # what's running, which profile, which port
```

To undo it, quit that Firefox window. Nothing about your everyday Firefox changed. To remove foxpaw's profile too, delete the directory `foxpaw status` shows (`~/.local/share/foxpaw/profile` on Linux).

## Mode 1: the command-line flag (default)

`foxpaw launch` starts the browser like this:

```sh
firefox --new-instance --profile ~/.local/share/foxpaw/profile --remote-debugging-port=9222
```

- `--remote-debugging-port=9222` turns on the Remote Agent, listening on 127.0.0.1:9222 for this run only. The next time you start Firefox without the flag, it's off again.
- `--new-instance --profile …` starts a second Firefox process with its own profile, next to your everyday one. Your logins, history, and extensions there aren't visible to the agent; you sign in to the sites you want in foxpaw's window, once, and those logins persist in its profile.
- foxpaw writes a few prefs into its own profile's `user.js` (no default-browser check, no welcome screen, no timer throttling in background windows). It never edits a profile you bring.

You can do the same by hand with any Gecko browser; foxpaw then just connects:

```sh
/path/to/firefox --new-instance --profile /some/dir --remote-debugging-port=9222
```

Firefox only reads `--remote-debugging-port` when the process starts. If that profile is already open, Firefox hands the command to the running process, which opens a window and ignores the flag. That's why foxpaw uses its own profile instead of asking you to restart your everyday browser. To use your everyday profile anyway, quit that browser completely, then `foxpaw launch --profile <path from about:profiles>`. `launch` refuses a profile that's still open.

On Ubuntu, Firefox is a snap, which can't read profile directories under hidden folders in your home directory. foxpaw notices and keeps the profile in `~/snap/firefox/common/foxpaw-profile` instead.

The catch with the flag: Firefox marks the whole session as automated, so every page sees `navigator.webdriver === true` and Firefox shows a striped address bar with a robot icon. Bot checks such as Cloudflare Turnstile and hCaptcha read that flag and may refuse you.

## Mode 2: dynamic (no webdriver flag)

Recent Firefox versions can start the Remote Agent from inside a running browser (`RemoteAgent.startAtRuntime`). Mozilla built this for AI assistants: on Nightly it shows up as a Remote Control panel, and it asks "Allow remote control?" every time a program connects. Started that way, as a non-automation session, pages see `navigator.webdriver === false`.

`foxpaw launch --dynamic` uses that path. It needs two small files in the browser's install directory (the one that contains `omni.ja`), which foxpaw writes for you:

```sh
foxpaw autoconfig install      # finds the browser; or pass its install directory
foxpaw launch --dynamic
```

| File | What it does |
| --- | --- |
| `defaults/pref/foxpaw-autoconfig.js` | Tells Firefox to load `foxpaw.cfg` at startup (Firefox's [AutoConfig](https://support.mozilla.org/kb/customizing-firefox-using-autoconfig) mechanism, the same one enterprises use to lock prefs). |
| `foxpaw.cfg` | Enables dynamic start, turns off its consent prompt and its "remote control is on" banners, and calls `RemoteAgent.startAtRuntime({ isBrowserAutomation: false })` once the first window has finished starting. |

Read `foxpaw autoconfig print` before installing it; it's 30 lines.

What changes for you:

- The files apply to every profile started from that install, but `foxpaw.cfg` only starts remote control when the browser process has `FOXPAW_REMOTE_CONTROL=1` in its environment, which `foxpaw launch --dynamic` sets. Starting Firefox from your dock or menu leaves remote control off, exactly as before.
- Mozilla's consent prompt is off. foxpaw replaces it with its own guards (the broker's token and per-site policy, [threat-model.md](threat-model.md)), and the environment variable means only a browser you started for foxpaw opens the port. If you'd rather keep Mozilla's prompt, use mode 1.
- Remote control always listens on 127.0.0.1:9222 in this mode; the port can't be changed.
- The install directory is usually owned by root or a package manager. `foxpaw autoconfig install` needs write access to it; with a distro package, Flatpak, or snap the directory is read-only or replaced on update. Build the files into the package instead (the README's Nix section shows how), or use mode 1.
- If the browser already has an AutoConfig file of its own, `install` refuses and tells you which file to append to; a browser reads only one.

### Undo dynamic mode

```sh
foxpaw autoconfig uninstall    # removes exactly the two files above
```

Pass the install directory if foxpaw can't find the browser (`foxpaw autoconfig uninstall /opt/firefox`). With Nix, drop `foxpaw.lib.wrapFirefoxArgs` or `withRemoteControl` from your browser package and rebuild. A browser update that replaces the install directory removes the files too; run `install` again afterwards if you still want dynamic mode.

## Checking what's running

```sh
foxpaw status
```

reports the browser executable, the profile, whether something listens on the remote-control port, whether the AutoConfig is installed, and the broker. In a browser started with the flag, the robot icon and striped address bar show that remote control is on.

## Turning it off for good

1. Quit the browser foxpaw launched (or close all its windows).
2. `foxpaw autoconfig uninstall`, if you ever installed the AutoConfig.
3. Delete foxpaw's profile directory, if you don't want to keep its logins.
4. Remove `FIREFOX_BIDI_AUTO_LAUNCH` from your environment if you set it; with it, the broker starts a browser on its own when an agent needs one.

Never add `--remote-allow-hosts`, `--remote-allow-origins`, or `--remote-allow-system-access` to a browser foxpaw drives: they let other machines, web pages, or privileged code reach the Remote Agent, which has no authentication of its own. Mozilla's [Security aspects of the Remote Agent](https://firefox-source-docs.mozilla.org/remote/Security.html) has the details.
