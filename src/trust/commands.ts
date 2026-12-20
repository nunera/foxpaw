import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { readSettings, settingsPath } from '../settings.ts';
import { decide, loadPolicy, parseMatch, parsePolicy, possibleClasses } from './policy.ts';
import { loadSecrets, parseSource, resolveSecret } from './secrets.ts';

const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));
const POLICY_USAGE = 'Usage: foxpaw policy show | foxpaw policy check <url> <action> | foxpaw policy init [--strict] [--allow SITE]... [--ask SITE]... [--force]';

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
 */
function policyInit(args: string[]): void {
  let strict = false;
  let force = false;
  const sites: Array<{ match: string; write: 'allow' | 'ask'; irreversible: 'ask' }> = [];
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--strict') strict = true;
    else if (flag === '--force') force = true;
    else if (flag === '--allow' || flag === '--ask') {
      const match = args[++index];
      if (!match) throw new Error(`${flag} needs a site: example.com, *.example.com, or https://example.com\n${POLICY_USAGE}`);
      const parsed = parseMatch(match);
      if (typeof parsed === 'string') throw new Error(`${flag} ${JSON.stringify(match)} ${parsed}`);
      sites.push({ match, write: flag === '--allow' ? 'allow' : 'ask', irreversible: 'ask' });
    } else throw new Error(`Unknown option ${flag}\n${POLICY_USAGE}`);
  }
  if (sites.length && !strict) throw new Error(`--allow and --ask go with --strict (without it, every site already allows writes)\n${POLICY_USAGE}`);
  const path = settingsPath();
  const settings = readSettings();
  if (settings.policy !== undefined && !force) throw new Error(`${path} already has a "policy"; pass --force to replace it (foxpaw policy show prints it)`);
  const policy = strict ? { preset: 'strict', sites } : { default: { read: 'allow', write: 'allow', irreversible: 'ask' } };
  const checked = parsePolicy(policy, path);
  if (!checked.ok) throw new Error(checked.reason);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ ...settings, policy }, null, 2)}\n`);
  print({ config: path, policy, next: strict ? 'Give the agent only the foxpaw tool for tasks you don\'t trust: docs/lockdown.md' : undefined });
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
