import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { readSettings, settingsPath } from '../settings.ts';
import { decide, loadPolicy, parseMatch, parsePolicy, possibleClasses } from './policy.ts';
import { loadSecrets, parseSource, resolveSecret } from './secrets.ts';

const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));
const POLICY_USAGE = 'Usage: foxpaw policy show | foxpaw policy check <url> <action> | foxpaw policy init [--strict | --closed | --yolo] [--allow SITE]... [--ask SITE]... [--force]';

/** `foxpaw policy show | check <url> <action> | init …` */
export async function policyCommand(args: string[]): Promise<void> {
  const [sub, url, action] = args;
  if (sub === 'init') { policyInit(args.slice(1)); return; }
  const loaded = loadPolicy();
  if (!loaded.ok) throw new Error(`invalid policy, every action is refused: ${loaded.reason}`);
  if (sub === 'show') { print({ config: settingsPath(), ...loaded.policy }); return; }
  if (sub !== 'check' || !url || !action) throw new Error(POLICY_USAGE);
  try { new URL(url); } catch { throw new Error(`${JSON.stringify(url)} is not an absolute URL`); }
  const classes = possibleClasses(action);
  print({
    url,
    action,
    // Clicks, Enter, navigation, batches, and dialogs depend on the element or destination; both outcomes are shown.
    ...(classes.length > 1 ? { note: `${action} can be write or irreversible depending on its target (docs/policy.md)` } : {}),
    decisions: Object.fromEntries(classes.map((actionClass) => [actionClass, decide(loaded.policy, actionClass, url)])),
  });
}

/**
 * `foxpaw policy init`: writes the `policy` key, keeping the rest of the settings file. `--strict` denies writes
 * everywhere except the `--allow` sites (where irreversible actions ask) and the `--ask` sites (where every write asks).
 * `--closed` does the same and denies reads too, except on the listed sites. `--yolo` allows everything everywhere
 * without asking, except on `--ask` sites.
 */
function policyInit(args: string[]): void {
  const PRESET_FLAGS: Record<string, 'strict' | 'closed' | 'yolo'> = { '--strict': 'strict', '--closed': 'closed', '--yolo': 'yolo' };
  let preset: 'strict' | 'closed' | 'yolo' | undefined;
  let force = false;
  const sites: Array<{ match: string; write: 'allow' | 'ask'; irreversible: 'ask' }> = [];
  for (let index = 0; index < args.length; index++) {
    const flag = args[index]!;
    const chosen = PRESET_FLAGS[flag];
    if (chosen) {
      if (preset && preset !== chosen) throw new Error(`--strict, --closed, and --yolo are different presets; pick one\n${POLICY_USAGE}`);
      preset = chosen;
    } else if (flag === '--force') force = true;
    else if (flag === '--allow' || flag === '--ask') {
      const match = args[++index];
      if (!match) throw new Error(`${flag} needs a site: example.com, *.example.com, or https://example.com\n${POLICY_USAGE}`);
      const parsed = parseMatch(match);
      if (typeof parsed === 'string') throw new Error(`${flag} ${JSON.stringify(match)} ${parsed}`);
      sites.push({ match, write: flag === '--allow' ? 'allow' : 'ask', irreversible: 'ask' });
    } else throw new Error(`Unknown option ${flag}\n${POLICY_USAGE}`);
  }
  if (sites.length && !preset) throw new Error(`--allow and --ask go with --strict, --closed, or --yolo (without them, every site already allows writes)\n${POLICY_USAGE}`);
  if (preset === 'yolo' && sites.some((site) => site.write === 'allow')) throw new Error(`--yolo already allows everything everywhere; --allow adds nothing (use --ask for sites that should still ask)\n${POLICY_USAGE}`);
  const path = settingsPath();
  const settings = readSettings();
  if (settings.policy !== undefined && !force) throw new Error(`${path} already has a "policy"; pass --force to replace it (foxpaw policy show prints it)`);
  // A closed policy reads nothing it wasn't told about, so the listed sites need reads allowed as well.
  const listed = preset === 'closed' ? sites.map((site) => ({ match: site.match, read: 'allow', write: site.write, irreversible: site.irreversible })) : sites;
  const policy = preset ? { preset, ...(listed.length || preset !== 'yolo' ? { sites: listed } : {}) } : { default: { read: 'allow', write: 'allow', irreversible: 'ask' } };
  const checked = parsePolicy(policy, path);
  if (!checked.ok) throw new Error(checked.reason);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ ...settings, policy }, null, 2)}\n`);
  const next = preset === 'yolo'
    ? `Nothing asks now${sites.length ? ' except on the --ask sites' : ''}: the agent can pay, delete, and send on any other site. Secrets still fill only on their own origins, and Ctrl+Alt+P still pauses it.`
    : preset ? 'Give the agent only the foxpaw tool for tasks you don\'t trust: docs/lockdown.md' : undefined;
  print({ config: path, policy, next });
}

/** `foxpaw secrets list | check <name>`: never prints a value. */
export async function secretsCommand(args: string[]): Promise<void> {
  const [sub, name] = args;
  const loaded = loadSecrets();
  if (!loaded.ok) throw new Error(loaded.reason);
  if (sub === 'list') {
    print(Object.entries(loaded.secrets).map(([secret, entry]) => {
      const source = parseSource(entry.source);
      return { name: secret, source: entry.source, kind: typeof source === 'string' ? 'invalid' : source.kind, origins: entry.origins };
    }));
    return;
  }
  if (sub !== 'check' || !name) throw new Error('Usage: foxpaw secrets list | foxpaw secrets check <name>');
  const entry = loaded.secrets[name];
  if (!entry) throw new Error(`no secret named ${JSON.stringify(name)} in ${settingsPath()}`);
  await resolveSecret(entry.source);
  print({ name, source: entry.source, resolves: true, origins: entry.origins });
}
