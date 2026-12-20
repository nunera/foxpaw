#!/usr/bin/env bun
/**
 * Records the README demo: docs/assets/demo.mp4, demo.gif and the still demo-poster.png.
 *
 * A real, headed Firefox (dark theme) runs inside a headless sway (nothing touches your screen or session), next to a
 * foot terminal following `foxpaw log --follow`, both as padded cards on a dark canvas. A scripted "agent" calls the
 * real foxpaw tool in-process against a styled demo storefront (scripts/demo/site.ts) that forwards to the bench
 * fixtures; a "human" answers the in-tab approval prompt with a real pointer click and presses Ctrl+Alt+P through a
 * virtual keyboard. wf-recorder captures the compositor output; scripts/demo/compose.ts adds the card frame, captions,
 * intro and outro (SVG rasterised by rsvg-convert) and encodes the MP4 and GIF with ffmpeg.
 *
 *   nix shell nixpkgs#sway nixpkgs#wf-recorder nixpkgs#foot nixpkgs#python3 nixpkgs#grim nixpkgs#ffmpeg nixpkgs#firefox nixpkgs#librsvg \
 *     -c env FOXPAW_DEMO_FONTS="$(nix build --no-link --print-out-paths nixpkgs#inter)/share/fonts:$(nix build --no-link --print-out-paths nixpkgs#jetbrains-mono)/share/fonts" \
 *     bun scripts/demo/record.ts [--out docs/assets]
 *
 * Tools come from PATH, or from SWAY, SWAYMSG, WF_RECORDER, FOOT, PYTHON3, GRIM, FFMPEG, RSVG_CONVERT, FIREFOX_BIDI_BROWSER;
 * FOXPAW_DEMO_FONTS is a colon-separated list of font directories (Inter for captions and pages, JetBrains Mono for the
 * terminal); without it the system fonts are used. Everything runs on random loopback ports in a temp directory (HOME,
 * XDG_*, FOXPAW_CONFIG, browser profile): the ports 9222 and 9223 and your own browser are never used.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { createBenchEnv } from '../../bench/env.ts';
import { LOGIN, startFixtures } from '../../bench/fixtures/server.ts';
import { findBrowser, launchBrowser } from '../../src/launch.ts';
import { compose } from './compose.ts';
import { startDemoSite } from './site.ts';
import { startKeyboard } from './virtual-keyboard.ts';
import { holdVirtualPointer, type VirtualPointer } from './virtual-pointer.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const { values: args } = parseArgs({ options: { out: { type: 'string' } } });
const outDir = resolve(args.out ?? join(REPO, 'docs/assets'));

const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 24;
const GAP = 28;                       // padding around and between the cards
const CAPTION_AREA = 124;             // empty strip below the cards, where the caption pill is composited
const LOG_PANE_WIDTH = 640;
const ZOOM = '1.5';                   // Firefox page and UI scale, so text survives the GIF's downscale
const FIREFOX_APP_ID = 'firefox';
const LOG_APP_ID = 'foxpaw-demo-log';

// ---- tools ---------------------------------------------------------------------------------------------------------

function onPath(name: string): string | undefined {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try { if (statSync(candidate).isFile()) return candidate; } catch { /* not here */ }
  }
  return undefined;
}
function tool(name: string, variable: string): string {
  const found = process.env[variable] || onPath(name);
  if (found) return found;
  console.error(`Missing ${name}: put it on PATH or set ${variable}. Run inside the nix shell from the top of ${fileURLToPath(import.meta.url)}.`);
  process.exit(2);
}
const SWAY = tool('sway', 'SWAY');
const SWAYMSG = tool('swaymsg', 'SWAYMSG');
const WF_RECORDER = tool('wf-recorder', 'WF_RECORDER');
const FOOT = tool('foot', 'FOOT');
const PYTHON = tool('python3', 'PYTHON3');
const GRIM = tool('grim', 'GRIM');
const RSVG = tool('rsvg-convert', 'RSVG_CONVERT');
const FFMPEG = tool('ffmpeg', 'FFMPEG');
const BROWSER = findBrowser();
if (!BROWSER) { console.error('Missing Firefox: put firefox on PATH or set FIREFOX_BIDI_BROWSER.'); process.exit(2); }

// ---- cleanup -------------------------------------------------------------------------------------------------------

const cleanups: Array<() => Promise<void> | void> = [];
let cleaning: Promise<void> | undefined;
function cleanup(): Promise<void> {
  cleaning ??= (async () => { for (const fn of cleanups.reverse()) { try { await fn(); } catch { /* keep going */ } } })();
  return cleaning;
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => { void cleanup().then(() => process.exit(130)); });
// A failure anywhere below (top-level await included) still stops everything this script started.
for (const event of ['uncaughtException', 'unhandledRejection'] as const) process.once(event, (error) => { console.error(error); void cleanup().then(() => process.exit(1)); });

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Stops a process group: the signal, a grace period, then SIGKILL. */
async function stopGroup(pid: number | undefined, signal: NodeJS.Signals = 'SIGTERM', graceMs = 5000): Promise<void> {
  if (!pid) return;
  const send = (name: NodeJS.Signals) => { try { process.kill(-pid, name); } catch { try { process.kill(pid, name); } catch { /* gone */ } } };
  send(signal);
  for (let waited = 0; waited < graceMs && alive(pid); waited += 100) await sleep(100);
  if (alive(pid)) send('SIGKILL');
}
function spawnGroup(command: string, argv: string[], env: Record<string, string | undefined>, logFile: string): ChildProcess {
  const logFd = openSync(logFile, 'a');
  const child = spawn(command, argv, { env: env as NodeJS.ProcessEnv, detached: true, stdio: ['ignore', logFd, logFd] });
  child.unref();
  cleanups.push(() => stopGroup(child.pid));
  return child;
}

// ---- isolated environment -----------------------------------------------------------------------------------------

const bench = await createBenchEnv(LOGIN.password);
cleanups.push(() => bench.cleanup());
const root = bench.root;
const home = join(root, 'home');
for (const variable of ['FIREFOX_BIDI_URL', 'FIREFOX_BIDI_BROKER_URL'] as const) {
  const port = Number(new URL(bench.vars[variable]!).port);
  if (port === 9222 || port === 9223) throw new Error(`${variable} landed on ${port}, which belongs to the user's browser`);
}
// The nested session: no trace of the parent's display or desktop.
const clean: Record<string, string | undefined> = { ...process.env };
for (const name of ['WAYLAND_DISPLAY', 'DISPLAY', 'NIRI_SOCKET', 'SWAYSOCK', 'I3SOCK', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_SESSION_ID', 'XDG_CURRENT_DESKTOP']) delete clean[name];
// Fonts: the system ones plus the demo's (Inter, JetBrains Mono). Firefox, foot and rsvg-convert all read this file.
const fontsConf = join(root, 'fonts.conf');
writeFileSync(fontsConf, `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
<include ignore_missing="yes">/etc/fonts/fonts.conf</include>
${(process.env.FOXPAW_DEMO_FONTS ?? '').split(':').filter(Boolean).map((dir) => `<dir>${dir}</dir>`).join('\n')}
<cachedir>${join(root, 'fontcache')}</cachedir>
</fontconfig>
`);
const baseEnv: Record<string, string | undefined> = { ...clean, ...bench.vars, HOME: home, FONTCONFIG_FILE: fontsConf };
Object.assign(process.env, bench.vars, { HOME: home });

const log = (name: string) => join(root, `${name}.log`);
const swaymsg = (...argv: string[]): string => {
  const done = spawnSync(SWAYMSG, ['-s', swaySocket, ...argv], { encoding: 'utf8', env: baseEnv as NodeJS.ProcessEnv });
  if (done.status !== 0) throw new Error(`swaymsg ${argv.join(' ')}: ${done.stderr || done.stdout}`);
  return done.stdout;
};
let swaySocket = '';
let waylandDisplay = '';

async function until<T>(what: string, probe: () => T | undefined | false, timeoutMs = 30_000, stepMs = 100): Promise<T> {
  for (let waited = 0; waited <= timeoutMs; waited += stepMs) {
    const value = probe();
    if (value) return value;
    await sleep(stepMs);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

// ---- sway ----------------------------------------------------------------------------------------------------------

const swayConfig = join(root, 'sway.conf');
writeFileSync(swayConfig, [
  'default_border none',
  'default_floating_border none',
  `output HEADLESS-1 resolution ${WIDTH}x${HEIGHT} bg #0d1117 solid_color`,
  `gaps inner ${GAP / 2}`,
  `gaps top ${GAP / 2}`,
  `gaps left ${GAP / 2}`,
  `gaps right ${GAP / 2}`,
  `gaps bottom ${CAPTION_AREA - GAP / 2}`,
  'focus_follows_mouse no',
  'mouse_warping none',
  'seat * hide_cursor 4000',
  '',
].join('\n'));
const sway = spawnGroup(SWAY, ['-c', swayConfig], {
  ...baseEnv, WLR_BACKENDS: 'headless', WLR_RENDERER: 'pixman', WLR_LIBINPUT_NO_DEVICES: '1',
}, log('sway'));
swaySocket = join(root, 'runtime', await until('sway IPC socket', () => readdirSync(join(root, 'runtime')).find((name) => name.startsWith('sway-ipc.') && name.endsWith('.sock'))));
waylandDisplay = await until('the Wayland socket', () => readdirSync(join(root, 'runtime')).find((name) => /^wayland-\d+$/.test(name)));
await until('the sway output', () => { try { return swaymsg('-t', 'get_outputs').includes('HEADLESS-1'); } catch { return false; } });
const guiEnv: Record<string, string | undefined> = { ...baseEnv, WAYLAND_DISPLAY: waylandDisplay, MOZ_ENABLE_WAYLAND: '1', XDG_SESSION_TYPE: 'wayland' };
// A headless sway has no input devices, so its seat offers clients no pointer; this one stays registered for the run.
const pointer: VirtualPointer = await holdVirtualPointer(join(root, 'runtime', waylandDisplay));
cleanups.push(() => pointer.close());
// A headless sway has no keyboard either. wtype would do, but it makes up keycodes, so the page sees the wrong
// KeyboardEvent.code for Ctrl+Alt+P; this helper sends real evdev keycodes. It must exist before Firefox takes focus.
const keyboard = startKeyboard(PYTHON, join(fileURLToPath(new URL('.', import.meta.url)), 'virtual-keyboard.py'), guiEnv);
cleanups.push(() => keyboard.close());
await until('the virtual keyboard', () => swaymsg('-t', 'get_inputs').includes('virtual_keyboard'), 10_000);

type TreeNode = { app_id?: string | null; nodes: TreeNode[]; floating_nodes: TreeNode[]; rect: { x: number; y: number; width: number; height: number }; focused: boolean };
const windows = (): TreeNode[] => {
  const found: TreeNode[] = [];
  const walk = (node: TreeNode) => { if (node.app_id) found.push(node); for (const child of [...node.nodes, ...node.floating_nodes]) walk(child); };
  walk(JSON.parse(swaymsg('-t', 'get_tree')) as TreeNode);
  return found;
};

// ---- fixtures, browser, tool ---------------------------------------------------------------------------------------

const fixtures = await startFixtures();
cleanups.push(() => fixtures.close());
const demoSite = await startDemoSite(fixtures.origins.a);
cleanups.push(() => demoSite.close());
const site = demoSite.origin;

// The throwaway profile (bench/env.ts wrote its prefs): scaled up, quiet, offline-friendly.
const extraPrefs: Record<string, string | number | boolean> = {
  'ui.systemUsesDarkTheme': 1,
  'browser.theme.content-theme': 0,
  'browser.theme.toolbar-theme': 0,
  'layout.css.prefers-color-scheme.content-override': 0,
  'extensions.activeThemeID': 'firefox-compact-dark@mozilla.org',
  'devtools.theme': 'dark',
  'layout.css.devPixelsPerPx': ZOOM,
  'browser.startup.homepage': 'about:blank',
  'browser.startup.page': 0,
  'browser.newtabpage.enabled': false,
  'browser.toolbars.bookmarks.visibility': 'never',
  'browser.urlbar.suggest.quicksuggest.nonsponsored': false,
  'browser.urlbar.suggest.quicksuggest.sponsored': false,
  'browser.urlbar.suggest.trending': false,
  'browser.urlbar.quicksuggest.enabled': false,
  'browser.contentblocking.report.hide_vpn_banner': true,
  'browser.vpn_promo.enabled': false,
  'browser.tabs.firefox-view': false,
  'browser.uitour.enabled': false,
  'browser.messaging-system.whatsNewPanel.enabled': false,
  'browser.shell.didSkipDefaultBrowserCheckOnFirstRun': true,
  'datareporting.healthreport.uploadEnabled': false,
  'toolkit.telemetry.reportingpolicy.firstRun': false,
  'extensions.pocket.enabled': false,
  'signon.rememberSignons': false,
  'general.smoothScroll': true,
  'gfx.webrender.software': true,
};
appendFileSync(join(root, 'profile', 'user.js'), Object.entries(extraPrefs).map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`).join('\n') + '\n');

const writeConfig = () => writeFileSync(bench.vars.FOXPAW_CONFIG!, JSON.stringify({ policy: { approval: { method: 'browser', timeoutMs: 60_000 } } }, null, 2));
writeConfig();

console.error(`browser: ${BROWSER}\nsway: ${waylandDisplay} in ${root}`);
const launched = await launchBrowser({ browser: BROWSER, profile: join(root, 'profile'), headless: false, mode: 'flag', env: guiEnv, timeoutMs: 90_000 });
cleanups.push(() => stopGroup(launched.pid));
await until('the Firefox window', () => windows().some((window) => window.app_id?.toLowerCase().includes(FIREFOX_APP_ID)), 60_000);

// Imported only now: the broker client reads FIREFOX_BIDI_BROKER_URL when it loads, so a static import cannot work.
const { createBrowserTool } = await import('../../src/tool/core.ts');
const { defaultFeatures } = await import('../../src/tool/features/index.ts');
const agent = createBrowserTool(z, { features: defaultFeatures({ host: 'cli' }) });
cleanups.push(async () => {
  await agent.shutdown();
  // The broker is a detached child that exits with its last client; make sure.
  const port = new URL(bench.vars.FIREFOX_BIDI_BROKER_URL!).port;
  for (const entry of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try { if (readFileSync(`/proc/${entry}/environ`, 'utf8').split('\0').includes(`FIREFOX_BIDI_BROKER_PORT=${port}`)) process.kill(Number(entry), 'SIGTERM'); } catch { /* not ours or gone */ }
  }
});

type Details = Record<string, unknown>;
const call = async (params: Record<string, unknown>): Promise<Details> => {
  const output = await agent.execute(agent.parameters.parse(params) as Parameters<typeof agent.execute>[0]);
  return output.details;
};
const tabs = (await call({ action: 'tabs' })).tabs as Array<{ tabId: string }>;
const tabId = tabs[0]?.tabId;
if (!tabId) throw new Error('Firefox has no tab');

// Sign in before recording: the recorded tab is already logged in.
await call({ action: 'navigate', tabId, url: `${site}/login`, waitFor: '#username' });
await call({ action: 'fill', tabId, selector: '#username', value: LOGIN.username });
await call({ action: 'fill', tabId, selector: '#password', value: LOGIN.password });
await call({ action: 'click', tabId, role: 'button', name: 'Sign in', waitUrl: '/account' });
await call({ action: 'wait_for', tabId, text: 'Signed in as ada' });
fixtures.reset();
fixtures.requests.length = 0;
// The sign-in stays out of the log pane.
const auditDir = join(bench.vars.XDG_STATE_HOME!, 'foxpaw', 'audit');
for (const name of existsSync(auditDir) ? readdirSync(auditDir).filter((file) => file.endsWith('.jsonl')) : []) writeFileSync(join(auditDir, name), '');

// ---- terminal pane -------------------------------------------------------------------------------------------------

// The terminal shows each audit entry as it is written; awk drops the columns that do not fit the pane and colours
// the lines that matter (the approval-gated payment, refusals, pauses) orange.
const LOG_COLUMNS = 54;
const logFormat = join(root, 'log-format.awk');
writeFileSync(logFormat, String.raw`$1 == "TIME" {
  printf "\033[38;2;110;118;129mTIME      ACTION   TARGET\033[0m\n"
  fflush()
  next
}
{
  rest = ""
  for (i = 6; i <= NF; i++) rest = rest " " $i
  gsub(/, → [^ ]+/, "", rest)
  gsub(/http:\/\/127\.0\.0\.1:[0-9]+/, "", rest)
  room = cols - 12 - 8
  if (length(rest) > room) rest = substr(rest, 1, room - 1) "…"
  hot = (rest ~ /refused|paused|Pay/)
  tint = hot ? "\033[38;2;255;113;57m" : "\033[38;2;145;152;161m"
  printf "\033[38;2;110;118;129m%s\033[0m  \033[1;38;2;240;246;252m%-8s\033[0m%s%s\033[0m\n", $1, $4, tint, rest
  fflush()
}
`);
const logCommand = `printf '\\033[1;38;2;255;113;57m$\\033[0m \\033[1;38;2;240;246;252mfoxpaw log --follow\\033[0m\\n\\n'; '${process.execPath}' '${join(REPO, 'src/cli.ts')}' log --follow | awk -v cols=${LOG_COLUMNS} -f '${logFormat}'`;
spawnGroup(FOOT, [
  '--app-id', LOG_APP_ID, '--title', 'foxpaw log',
  '-o', 'main.font=JetBrains Mono:size=13', '-o', 'main.pad=26x24', '-o', 'csd.preferred=none',
  '-o', 'colors-dark.background=0d1117', '-o', 'colors-dark.foreground=f0f6fc', '-o', 'colors-dark.cursor=0d1117 ff7139',
  '-o', 'cursor.style=beam',
  'sh', '-c', logCommand,
], guiEnv, log('foot'));
await until('the terminal window', () => windows().some((window) => window.app_id === LOG_APP_ID));
swaymsg(`[app_id="${LOG_APP_ID}"]`, 'resize', 'set', 'width', String(LOG_PANE_WIDTH), 'px');
swaymsg(`[app_id="${LOG_APP_ID}"]`, 'focus');
swaymsg('focus', 'left');
swaymsg('seat', 'seat0', 'cursor', 'set', String(WIDTH - 60), String(HEIGHT - CAPTION_AREA - 60));
await until('Firefox to be focused and laid out', () => windows().some((window) => window.app_id?.toLowerCase().includes(FIREFOX_APP_ID) && window.focused && window.rect.width > 0));
await call({ action: 'navigate', tabId, url: `${site}/account`, waitFor: '#who' });
await sleep(1500);

// ---- real input ----------------------------------------------------------------------------------------------------

const hotkey = () => keyboard.send('chord ctrl+alt+p');
const typeText = (text: string) => keyboard.send(`text ${text}`);
let cursor = { x: WIDTH - 60, y: HEIGHT - CAPTION_AREA - 60 };
async function movePointer(x: number, y: number, steps = 14): Promise<void> {
  const from = cursor;
  for (let step = 1; step <= steps; step++) {
    const t = step / steps;
    const eased = t * t * (3 - 2 * t);
    swaymsg('seat', 'seat0', 'cursor', 'set', String(Math.round(from.x + (x - from.x) * eased)), String(Math.round(from.y + (y - from.y) * eased)));
    await sleep(35);
  }
  cursor = { x, y };
}
const click = () => { swaymsg('seat', 'seat0', 'cursor', 'press', 'button1'); swaymsg('seat', 'seat0', 'cursor', 'release', 'button1'); };

/** The centre of the approval prompt's solid red Approve button, found in a screenshot of the compositor. */
function findApproveButton(): { x: number; y: number } | undefined {
  const shot = spawnSync(GRIM, ['-t', 'ppm', '-'], { env: guiEnv as NodeJS.ProcessEnv, maxBuffer: 64 * 1024 * 1024 });
  if (shot.status !== 0) throw new Error(`grim failed: ${shot.stderr}`);
  const data = shot.stdout;
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(data.subarray(0, 32).toString('latin1'));
  if (!header) throw new Error('grim did not return a PPM');
  const [width, height] = [Number(header[1]), Number(header[2])];
  const pixels = data.subarray(header[0].length);
  const red = (x: number, y: number) => {
    const at = (y * width + x) * 3;
    return Math.abs(pixels[at]! - 204) < 10 && pixels[at + 1]! < 10 && pixels[at + 2]! < 10;
  };
  let [minX, minY, maxX, maxY] = [width, height, -1, -1];
  for (let y = 6; y < height - 6; y++) {
    for (let x = 12; x < width - 12; x++) {
      if (red(x, y) && red(x - 10, y) && red(x + 10, y) && red(x, y - 5) && red(x, y + 5)) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
    }
  }
  return maxX < 0 ? undefined : { x: Math.round((minX + maxX) / 2), y: Math.round((minY + maxY) / 2) };
}

// ---- recording -----------------------------------------------------------------------------------------------------

// The cards' rectangles, for the frame drawn around them in post.
const cardRects = windows().filter((window) => window.rect.width > 0).map((window) => window.rect);
const rawVideo = join(root, 'raw.mkv');
const recorder = spawnGroup(WF_RECORDER, ['-o', 'HEADLESS-1', '-r', String(FPS), '-c', 'libx264', '-p', 'preset=ultrafast', '-p', 'crf=14', '-f', rawVideo], guiEnv, log('wf-recorder'));
// wf-recorder prints its output description right before the first frame; the file itself stays empty until later.
await until('the recording to start', () => existsSync(log('wf-recorder')) && readFileSync(log('wf-recorder'), 'utf8').includes('Output #0'), 15_000, 10);
const t0 = performance.now();
const now = () => (performance.now() - t0) / 1000;
const captions: Array<{ at: number; text: string }> = [];
const caption = (text: string) => { captions.push({ at: now(), text }); console.error(`[${now().toFixed(1)}s] ${text}`); };
const step = async (params: Record<string, unknown>, pauseMs = 1000): Promise<Details> => { await sleep(pauseMs); return await call({ tabId, ...params }); };

let approved = false;
let askedAt = 0;
try {
  // 1. Signed in; the agent fills the checkout.
  caption('Your browser, already signed in');
  await sleep(3200);
  caption('The agent fills in the checkout');
  await step({ action: 'navigate', url: `${site}/checkout`, waitFor: '#name' }, 0);
  await step({ action: 'fill', selector: '#name', value: 'Ada Lovelace' }, 1400);
  await step({ action: 'fill', selector: '#address', value: '12 Analytical Way' }, 1400);
  await step({ action: 'click', role: 'button', name: 'Continue to shipping', waitFor: '#shipping' }, 1400);
  await step({ action: 'select', selector: '#shipping', value: 'express' }, 1400);
  await step({ action: 'click', role: 'button', name: 'Continue to review', waitFor: '#pay' }, 1400);
  await sleep(1800);

  // 2. Pay is irreversible: the in-tab prompt, answered with a real click.
  const paying = call({ action: 'click', tabId, role: 'button', name: 'Pay $42.00', timeoutMs: 30_000 });
  paying.catch(() => undefined);
  const button = await until('the approval prompt', () => findApproveButton(), 15_000, 250);
  caption('Paying is irreversible, so foxpaw asks first');
  askedAt = now();
  await sleep(3800);
  await movePointer(button.x, button.y);
  await sleep(700);
  click();
  await paying;
  approved = true;
  await until('the order', () => fixtures.state.orders.length === 1, 5000);
  caption('You approve, then the order goes through');
  await sleep(3200);

  // 3. Another page; the human takes over with Ctrl+Alt+P, clicks and types, hands back.
  await step({ action: 'navigate', url: `${site}/spa`, waitFor: '#list li' }, 0);
  const { context } = await agent.runtime.target('evaluate', tabId);
  const field = await agent.runtime.browser.evaluateValue(context.id, `(() => { const box = document.getElementById('filter').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, innerWidth, innerHeight, dpr: devicePixelRatio }; })()`) as { x: number; y: number; innerWidth: number; innerHeight: number; dpr: number };
  await sleep(1800);
  caption('Ctrl+Alt+P: take over at any time');
  await hotkey();
  await sleep(2000);
  let fillDone = false;
  const filling = call({ action: 'fill', tabId, selector: '#filter', value: 'kepler', timeoutMs: 30_000 });   // waits while paused
  filling.then(() => { fillDone = true; }, () => undefined);
  await sleep(1500);
  const firefox = windows().find((window) => window.app_id?.toLowerCase().includes(FIREFOX_APP_ID))!;
  // The page fills the window below the toolbars, flush right and bottom.
  const pageX = firefox.rect.x + firefox.rect.width - field.innerWidth * field.dpr;
  const pageY = firefox.rect.y + firefox.rect.height - field.innerHeight * field.dpr;
  await movePointer(Math.round(pageX + field.x * field.dpr), Math.round(pageY + field.y * field.dpr));
  await sleep(400);
  click();
  await sleep(600);
  await typeText('io');
  await sleep(2300);
  if (fillDone) throw new Error('The agent was not paused by Ctrl+Alt+P');
  caption('Press it again and the agent carries on');
  await sleep(1200);
  await hotkey();
  await filling;
  await sleep(3200);
} finally {
  captions.push({ at: now(), text: '' });
}
const duration = now();
await stopGroup(recorder.pid, 'SIGINT', 15_000);
if (!approved) throw new Error('The approval was never given');

// ---- encode --------------------------------------------------------------------------------------------------------

mkdirSync(outDir, { recursive: true });
const mp4 = join(outDir, 'demo.mp4');
const gif = join(outDir, 'demo.gif');
const poster = join(outDir, 'demo-poster.png');
compose({
  tools: { rsvg: RSVG, ffmpeg: FFMPEG, env: baseEnv as NodeJS.ProcessEnv },
  dir: root, width: WIDTH, height: HEIGHT, fps: FPS, rawVideo, duration,
  cards: cardRects, captions, captionCenter: { x: WIDTH / 2, y: (Math.max(...cardRects.map((card) => card.y + card.height)) + HEIGHT) / 2 },
  logo: join(REPO, 'docs/assets/logo-dark.svg'),
  tagline: 'Your agent, in your real browser. You keep the final say.',
  outroLine: 'github.com/nunera/foxpaw',
  mp4, gif, poster, posterAt: askedAt + 1.6, maxGifBytes: 6 * 1024 * 1024,
});
for (const file of [gif, mp4, poster]) console.error(`${file}: ${(statSync(file).size / 1e6).toFixed(2)} MB`);
console.error(`${duration.toFixed(1)} s of capture`);
await cleanup();
process.exit(0);
