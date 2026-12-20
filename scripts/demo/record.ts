#!/usr/bin/env bun
/**
 * Records the README demo: docs/assets/demo.gif and docs/assets/demo.mp4.
 *
 * A real, headed Firefox runs inside a headless sway (nothing touches your screen or session), next to a terminal
 * following `foxpaw log --follow`. A scripted "agent" calls the real foxpaw tool in-process against the bench fixture
 * sites; a "human" answers the in-tab approval prompt with a real pointer click and presses Ctrl+Alt+P through a
 * virtual keyboard. wf-recorder captures the compositor output, ffmpeg burns in captions and makes the GIF.
 *
 *   nix shell nixpkgs#sway nixpkgs#wf-recorder nixpkgs#foot nixpkgs#python3 nixpkgs#grim nixpkgs#ffmpeg nixpkgs#firefox \
 *     -c env FOXPAW_DEMO_FONT="$(nix build --no-link --print-out-paths nixpkgs#dejavu_fonts)/share/fonts/truetype/DejaVuSans-Bold.ttf" \
 *     bun scripts/demo/record.ts [--out docs/assets]
 *
 * Tools come from PATH, or from SWAY, SWAYMSG, WF_RECORDER, FOOT, PYTHON3, GRIM, FFMPEG, FIREFOX_BIDI_BROWSER;
 * the caption font from FOXPAW_DEMO_FONT (a .ttf), else `fc-match`. Everything runs on random loopback ports in a temp
 * directory (HOME, XDG_*, FOXPAW_CONFIG, browser profile): the ports 9222 and 9223 and your own browser are never used.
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
import { startKeyboard } from './virtual-keyboard.ts';
import { holdVirtualPointer, type VirtualPointer } from './virtual-pointer.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const { values: args } = parseArgs({ options: { out: { type: 'string' } } });
const outDir = resolve(args.out ?? join(REPO, 'docs/assets'));

const WIDTH = 1600;
const HEIGHT = 900;
const CAPTION_HEIGHT = 56;           // bottom strip the captions are burned into; sway leaves it empty
const LOG_PANE_WIDTH = 540;
const ZOOM = '1.25';                  // Firefox page and UI scale, so text survives the GIF's downscale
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
const FFMPEG = tool('ffmpeg', 'FFMPEG');
const BROWSER = findBrowser();
if (!BROWSER) { console.error('Missing Firefox: put firefox on PATH or set FIREFOX_BIDI_BROWSER.'); process.exit(2); }
function findFont(): string {
  const configured = process.env.FOXPAW_DEMO_FONT;
  if (configured && existsSync(configured)) return configured;
  const matched = spawnSync('fc-match', ['-f', '%{file}', 'DejaVu Sans:bold'], { encoding: 'utf8' });
  if (matched.status === 0 && matched.stdout && existsSync(matched.stdout)) return matched.stdout;
  console.error('No caption font: set FOXPAW_DEMO_FONT to a .ttf file (the nix shell line at the top of this file does).');
  process.exit(2);
}
const FONT = findFont();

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
const baseEnv: Record<string, string | undefined> = { ...clean, ...bench.vars, HOME: home };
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
  `output HEADLESS-1 resolution ${WIDTH}x${HEIGHT} bg #0f1419 solid_color`,
  `gaps bottom ${CAPTION_HEIGHT}`,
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
const site = fixtures.origins.a;

// The throwaway profile (bench/env.ts wrote its prefs): scaled up, quiet, offline-friendly.
const extraPrefs: Record<string, string | number | boolean> = {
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

// The terminal shows each audit entry as it is written; awk only drops the columns that do not fit the pane.
const compact = `{ rest = ""; for (i = 6; i <= NF; i++) rest = rest " " $i; gsub(/, → [^ ]+/, "", rest); gsub(/http:\\/\\/127\\.0\\.0\\.1:[0-9]+/, "", rest); printf "%s  %-9s%s\\n", $1, $4, rest; fflush() }`;
const logCommand = `printf '\\033[1;36m$ foxpaw log --follow\\033[0m\\n'; '${process.execPath}' '${join(REPO, 'src/cli.ts')}' log --follow | awk '${compact}'`;
spawnGroup(FOOT, [
  '--app-id', LOG_APP_ID, '--title', 'foxpaw log',
  '-o', 'main.font=DejaVu Sans Mono:size=11', '-o', 'main.pad=12x10', '-o', 'colors-dark.background=0f1419', '-o', 'colors-dark.foreground=d6deeb',
  '-o', 'colors-dark.cursor=0f1419 d6deeb',
  'sh', '-c', logCommand,
], guiEnv, log('foot'));
await until('the terminal window', () => windows().some((window) => window.app_id === LOG_APP_ID));
swaymsg(`[app_id="${LOG_APP_ID}"]`, 'resize', 'set', 'width', String(LOG_PANE_WIDTH), 'px');
swaymsg(`[app_id="${LOG_APP_ID}"]`, 'focus');
swaymsg('focus', 'left');
swaymsg('seat', 'seat0', 'cursor', 'set', String(WIDTH - 40), String(HEIGHT - CAPTION_HEIGHT - 20));
await until('Firefox to be focused and laid out', () => windows().some((window) => window.app_id?.toLowerCase().includes(FIREFOX_APP_ID) && window.focused && window.rect.width > 0));
await call({ action: 'navigate', tabId, url: `${site}/account`, waitFor: '#who' });
await sleep(1500);

// ---- real input ----------------------------------------------------------------------------------------------------

const hotkey = () => keyboard.send('chord ctrl+alt+p');
const typeText = (text: string) => keyboard.send(`text ${text}`);
let cursor = { x: WIDTH - 40, y: HEIGHT - CAPTION_HEIGHT - 20 };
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

const rawVideo = join(root, 'raw.mkv');
const recorder = spawnGroup(WF_RECORDER, ['-o', 'HEADLESS-1', '-r', '15', '-c', 'libx264', '-p', 'preset=ultrafast', '-p', 'crf=14', '-f', rawVideo], guiEnv, log('wf-recorder'));
// wf-recorder prints its output description right before the first frame; the file itself stays empty until later.
await until('the recording to start', () => existsSync(log('wf-recorder')) && readFileSync(log('wf-recorder'), 'utf8').includes('Output #0'), 15_000, 10);
const t0 = performance.now();
const now = () => (performance.now() - t0) / 1000;
const captions: Array<{ at: number; text: string }> = [];
const caption = (text: string) => { captions.push({ at: now(), text }); console.error(`[${now().toFixed(1)}s] ${text}`); };
const step = async (params: Record<string, unknown>, pauseMs = 1000): Promise<Details> => { await sleep(pauseMs); return await call({ tabId, ...params }); };

let approved = false;
try {
  // 1. Signed in; the agent fills the checkout.
  caption('Firefox, signed in. The agent works through foxpaw.');
  await sleep(4500);
  await step({ action: 'navigate', url: `${site}/checkout`, waitFor: '#name' }, 0);
  await step({ action: 'fill', selector: '#name', value: 'Ada Lovelace' }, 1400);
  await step({ action: 'fill', selector: '#address', value: '12 Analytical Way' }, 1400);
  await step({ action: 'click', role: 'button', name: 'Continue to shipping', waitFor: '#shipping' }, 1400);
  await step({ action: 'select', selector: '#shipping', value: 'express' }, 1400);
  await step({ action: 'click', role: 'button', name: 'Continue to review', waitFor: '#pay' }, 1400);
  await sleep(2000);

  // 2. Pay is irreversible: the in-tab prompt, answered with a real click.
  const paying = call({ action: 'click', tabId, role: 'button', name: 'Pay $42.00', timeoutMs: 30_000 });
  paying.catch(() => undefined);
  const button = await until('the approval prompt', () => findApproveButton(), 15_000, 250);
  caption('Irreversible: foxpaw asks you first');
  await sleep(3500);
  await movePointer(button.x, button.y);
  await sleep(700);
  click();
  await paying;
  approved = true;
  await until('the order', () => fixtures.state.orders.length === 1, 5000);
  caption('Approved by you, then the order goes through');
  await sleep(3500);

  // 3. Another page; the human takes over with Ctrl+Alt+P, clicks and types, hands back.
  await step({ action: 'navigate', url: `${site}/spa`, waitFor: '#list li' }, 0);
  const { context } = await agent.runtime.target('evaluate', tabId);
  const field = await agent.runtime.browser.evaluateValue(context.id, `(() => { const box = document.getElementById('filter').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, innerWidth, innerHeight, dpr: devicePixelRatio }; })()`) as { x: number; y: number; innerWidth: number; innerHeight: number; dpr: number };
  await sleep(2000);
  caption('Ctrl+Alt+P: you take over');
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
  await sleep(2500);
  if (fillDone) throw new Error('The agent was not paused by Ctrl+Alt+P');
  caption('Press it again: the agent carries on');
  await sleep(1200);
  await hotkey();
  await filling;
  await sleep(3500);

  // End card.
  caption('foxpaw — github.com/nunera/foxpaw');
  await sleep(4000);
} finally {
  captions.push({ at: now(), text: '' });
}
const duration = now();
await stopGroup(recorder.pid, 'SIGINT', 15_000);
if (!approved) throw new Error('The approval was never given');

// ---- encode --------------------------------------------------------------------------------------------------------

const ffmpeg = (...argv: string[]) => {
  const done = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...argv], { encoding: 'utf8' });
  if (done.status !== 0) throw new Error(`ffmpeg ${argv.join(' ')}\n${done.stderr}`);
};
const drawtext = captions.flatMap((entry, index) => {
  if (!entry.text) return [];
  const end = captions[index + 1]?.at ?? duration;
  const file = join(root, `caption-${index}.txt`);
  writeFileSync(file, entry.text);
  return [`drawtext=fontfile=${FONT}:textfile=${file}:fontsize=30:fontcolor=white:x=(w-text_w)/2:y=${HEIGHT - CAPTION_HEIGHT}+(${CAPTION_HEIGHT}-text_h)/2:enable='between(t,${entry.at.toFixed(2)},${end.toFixed(2)})'`];
});
const captioned = [`drawbox=x=0:y=${HEIGHT - CAPTION_HEIGHT}:w=${WIDTH}:h=${CAPTION_HEIGHT}:color=0x0f1419:t=fill`, ...drawtext].join(',');
mkdirSync(outDir, { recursive: true });
const mp4 = join(outDir, 'demo.mp4');
const gif = join(outDir, 'demo.gif');
ffmpeg('-i', rawVideo, '-t', duration.toFixed(2), '-vf', captioned, '-c:v', 'libx264', '-preset', 'slow', '-crf', '26', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', mp4);

const MAX_GIF_BYTES = 8 * 1024 * 1024;
for (const [fps, width] of [[12, 960], [10, 960], [10, 880], [8, 800]] as const) {
  ffmpeg('-i', mp4, '-vf', `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`, '-loop', '0', gif);
  const size = statSync(gif).size;
  console.error(`gif ${fps} fps, ${width} px: ${(size / 1e6).toFixed(2)} MB`);
  if (size <= MAX_GIF_BYTES) break;
}
console.error(`wrote ${gif} (${(statSync(gif).size / 1e6).toFixed(2)} MB) and ${mp4} (${(statSync(mp4).size / 1e6).toFixed(2)} MB), ${duration.toFixed(1)} s`);
await cleanup();
process.exit(0);
