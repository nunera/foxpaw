import { z } from 'zod';
import type { Context } from '../browser.ts';
import type { Environment } from '../config.ts';
import { readSettings, settingsPath } from '../settings.ts';
import { CORE_ACTIONS, type ActionCall, type TargetDescription, type ToolRuntime } from '../tool/core.ts';

/**
 * The `policy` settings key: per-site decisions for three classes of action. Pure parts (config, matching,
 * classification of element facts) live here; src/tool/features/policy.ts applies them around every action.
 */
export type Decision = 'allow' | 'ask' | 'deny';
export type ActionClass = 'read' | 'write' | 'irreversible';
export type ClassRules = Record<ActionClass, Decision>;
export type SiteRule = { match: string; read?: Decision; write?: Decision; irreversible?: Decision };
export type ApprovalMethod = 'auto' | 'host' | 'notify-send' | 'osascript' | 'powershell' | 'command' | 'browser';
export type ApprovalConfig = { method: ApprovalMethod[]; command?: string[]; timeoutMs: number };
export type Policy = { default: ClassRules; sites: SiteRule[]; approval: ApprovalConfig };
export type LoadedPolicy = { ok: true; policy: Policy } | { ok: false; reason: string };

export const CLASSES: readonly ActionClass[] = ['read', 'write', 'irreversible'];
export const BUILTIN_DEFAULT: ClassRules = { read: 'allow', write: 'allow', irreversible: 'ask' };
/**
 * `"preset": "strict"`: the agent may read anything but change nothing, except on the sites you list. Paired with
 * lockdown (docs/lockdown.md), it also limits where a prompt-injected agent can send what it read.
 * `"preset": "closed"`: reads are denied too, so the agent sees nothing from a site you didn't list, frames included.
 * `"preset": "yolo"`: everything is allowed everywhere and nothing asks, for people who want that; sites can still ask.
 */
export const PRESETS = {
  default: BUILTIN_DEFAULT,
  strict: { read: 'allow', write: 'deny', irreversible: 'deny' },
  closed: { read: 'deny', write: 'deny', irreversible: 'deny' },
  yolo: { read: 'allow', write: 'allow', irreversible: 'allow' },
} as const satisfies Record<string, ClassRules>;
export const DEFAULT_APPROVAL_TIMEOUT_MS = 120_000;
const SEVERITY: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 };
const CLASS_SEVERITY: Record<ActionClass, number> = { read: 0, write: 1, irreversible: 2 };

// "*.bank.example" (subdomains), "bank.example" (that host, any scheme/port), or "https://bank.example" (one origin).
type Matcher = { kind: 'origin'; origin: string } | { kind: 'host'; host: string } | { kind: 'wildcard'; suffix: string };
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;
export function parseMatch(match: string): Matcher | string {
  const value = match.trim().toLowerCase();
  if (value.includes('://')) {
    let url: URL;
    try { url = new URL(value); } catch { return 'is not a valid origin URL'; }
    if (url.origin === 'null') return 'has no origin (use http:// or https://)';
    if (url.pathname !== '/' || url.search || url.hash || url.username || url.password || !(value === url.origin || value === `${url.origin}/`)) return 'must be a bare origin like https://bank.example (no path, query, or credentials)';
    return { kind: 'origin', origin: url.origin };
  }
  if (value.startsWith('*.')) return HOST.test(value.slice(2)) ? { kind: 'wildcard', suffix: value.slice(2) } : 'must be *.host, host, or an origin';
  return HOST.test(value) ? { kind: 'host', host: value } : 'must be *.host, host, or an origin';
}

// Higher is more specific: an exact origin beats an exact host beats any wildcard; longer wildcards beat shorter ones.
function specificity(matcher: Matcher): number {
  if (matcher.kind === 'origin') return 1_000_000;
  if (matcher.kind === 'host') return 1000 + matcher.host.split('.').length;
  return matcher.suffix.split('.').length;
}
function matches(matcher: Matcher, url: URL): boolean {
  // A trailing dot names the same host ("bank.example." is bank.example to DNS and to the browser), so it can't be
  // a way around a rule.
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (matcher.kind === 'origin') return url.origin !== 'null' && `${url.protocol}//${host}${url.port ? `:${url.port}` : ''}` === matcher.origin;
  if (matcher.kind === 'host') return host === matcher.host;
  return host.endsWith(`.${matcher.suffix}`);
}

const decision = z.enum(['allow', 'ask', 'deny']);
const method = z.enum(['auto', 'host', 'notify-send', 'osascript', 'powershell', 'command', 'browser']);
const classRules = { read: decision.optional(), write: decision.optional(), irreversible: decision.optional() };
const policySchema = z.object({
  preset: z.enum(['default', 'strict', 'closed', 'yolo']).optional(),
  default: z.object(classRules).strict().optional(),
  sites: z.array(z.object({
    match: z.string().superRefine((value, ctx) => {
      const parsed = parseMatch(value);
      if (typeof parsed === 'string') ctx.addIssue({ code: 'custom', message: `${JSON.stringify(value)} ${parsed}` });
    }),
    ...classRules,
  }).strict()).optional(),
  approval: z.object({
    method: z.union([method, z.array(method).min(1)]).optional(),
    command: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    timeoutMs: z.number().int().positive().max(3_600_000).optional(),
  }).strict().optional(),
}).strict().superRefine((value, ctx) => {
  const seen = new Map<string, number>();
  for (const [index, site] of (value.sites ?? []).entries()) {
    const parsed = parseMatch(site.match);
    if (typeof parsed === 'string') continue;
    const key = parsed.kind === 'origin' ? parsed.origin : parsed.kind === 'host' ? parsed.host : `*.${parsed.suffix}`;
    const first = seen.get(key);
    if (first !== undefined) ctx.addIssue({ code: 'custom', path: ['sites', index, 'match'], message: `duplicates sites.${first}.match (${key})` });
    else seen.set(key, index);
  }
  const methods = value.approval?.method === undefined ? [] : [value.approval.method].flat();
  if (methods.includes('command') && !value.approval?.command) ctx.addIssue({ code: 'custom', path: ['approval', 'command'], message: 'approval.method "command" needs approval.command' });
});

/** Validates the raw `policy` value. Any problem names its path; callers refuse every action on failure. */
export function parsePolicy(raw: unknown, source = 'config'): LoadedPolicy {
  const parsed = policySchema.safeParse(raw ?? {});
  if (!parsed.success) {
    const reason = parsed.error.issues.map((issue) => `policy${issue.path.map((part) => typeof part === 'number' ? `[${part}]` : `.${String(part)}`).join('')}: ${issue.message}`).join('; ');
    return { ok: false, reason: `${source}: ${reason}` };
  }
  const value = parsed.data;
  const methods = value.approval?.method === undefined ? ['auto' as const] : [value.approval.method].flat();
  const command = value.approval?.command === undefined ? undefined : [value.approval.command].flat();
  return {
    ok: true,
    policy: {
      default: { ...PRESETS[value.preset ?? 'default'], ...value.default },
      sites: value.sites ?? [],
      approval: { method: methods, ...(command ? { command } : {}), timeoutMs: value.approval?.timeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS },
    },
  };
}

/** Reads `policy` from the settings file. An unreadable file or invalid value fails closed with path and reason. */
export function loadPolicy(env: Environment = process.env): LoadedPolicy {
  const path = settingsPath(env);
  let settings: Record<string, unknown>;
  try { settings = readSettings(env); } catch (error) {
    return { ok: false, reason: `${path}: ${error instanceof Error ? error.message : String(error)}` };
  }
  return parsePolicy(settings.policy, path);
}

export type Ruling = { decision: Decision; rule: string; site?: string };
/** The decision for one class on one URL: the most specific matching site that sets the class, else the default. */
export function decide(policy: Policy, actionClass: ActionClass, url?: string): Ruling {
  let parsed: URL | undefined;
  try { parsed = url ? new URL(url) : undefined; } catch { parsed = undefined; }
  const site = parsed && parsed.origin !== 'null' ? parsed.origin : parsed?.href;
  if (parsed) {
    const candidates = policy.sites
      .map((rule) => ({ rule, matcher: parseMatch(rule.match) }))
      .filter((entry): entry is { rule: SiteRule; matcher: Matcher } => typeof entry.matcher !== 'string' && matches(entry.matcher, parsed))
      .sort((a, b) => specificity(b.matcher) - specificity(a.matcher));
    for (const { rule } of candidates) {
      const value = rule[actionClass];
      if (value) return { decision: value, rule: `sites[${policy.sites.indexOf(rule)}] (${rule.match})`, ...(site ? { site } : {}) };
    }
  }
  return { decision: policy.default[actionClass], rule: 'default', ...(site ? { site } : {}) };
}

/** True when this class is allowed on every site, so classifying a call further cannot change the outcome. */
export function allowedEverywhere(policy: Policy, actionClass: ActionClass): boolean {
  return policy.default[actionClass] === 'allow' && policy.sites.every((site) => site[actionClass] === undefined || site[actionClass] === 'allow');
}

/**
 * What a host prints when it starts the tool under a policy that lets irreversible actions run without asking by
 * default (`--yolo`, or the same written by hand), or undefined. The policy is read on every call; this is only the
 * reminder at startup.
 */
export function yoloWarning(env: Environment = process.env): string | undefined {
  const loaded = loadPolicy(env);
  if (!loaded.ok || loaded.policy.default.irreversible !== 'allow') return undefined;
  const careful = loaded.policy.sites.filter((site) => site.irreversible !== undefined && site.irreversible !== 'allow').map((site) => site.match);
  const where = careful.length ? `every site except ${careful.join(', ')}` : 'every site';
  return `foxpaw: YOLO policy. Paying, deleting, sending, and uploading run without asking on ${where}. Secrets, the audit log, and Ctrl+Alt+P still work. To be asked again: foxpaw policy init --force (${settingsPath(env)})`;
}

export const stricter = (a: Ruling, b: Ruling): Ruling => SEVERITY[b.decision] > SEVERITY[a.decision] ? b : a;

// Longest text still treated as a control's label for RISKY_WORDS.
const MAX_LABEL = 60;
// Word-boundary, case-insensitive: "Pay" and "Place order" match; "Payment" and "Checkbox" don't.
export const RISKY_WORDS = /\b(pay|purchase|buy|order|checkout|delete|remove|send|submit|confirm|transfer|publish|post|sign|unsubscribe)\b/i;
// The words that keep their weight even on a sign-in form ("Sign in", "Submit", "Confirm" are how people log in).
const SIGN_IN_RISKY_WORDS = /\b(pay|purchase|buy|order|checkout|delete|remove|send|transfer|publish|unsubscribe)\b/i;
// `launch` starts a browser and `release` hands a tab back: neither touches a page, so every policy allows them, and
// `tabs` too (it leaves out the titles and paths of tabs on sites whose reads are denied).
const READ_ACTIONS: Record<string, true> = { tabs: true, inspect: true, form_schema: true, field_state: true, query: true, table: true, events: true, wait_event: true, wait_for: true, wait_for_change: true, wait_url: true, assert: true, assert_many: true, screenshot: true, hover: true, scroll: true, activate: true, snapshot: true, downloads: true, wait_download: true, launch: true, release: true };
// `evaluate` is a write like `fill`, not irreversible: agents use it constantly to read pages, and asking on every
// call trains people to click Approve blindly. Sites that need more care set `write: "ask"`. Page script can do
// anything a click can, so a site that denies irreversible actions denies `evaluate` too (`scripted` below); pages
// with a filled secret refuse it outright (secrets.md).
// The class depends on the element, the key, the open dialog, or the destination.
const ELEMENT_ACTIONS: Record<string, true> = { click: true, double_click: true, press: true, type: true, pointer: true, batch: true, dialog: true, submit_form: true, navigate: true, open: true, evaluate: true };
// `upload` hands a local file to the page, whose script can send it anywhere the moment it arrives.
const IRREVERSIBLE_ACTIONS: Record<string, true> = { upload: true };

/** Every class an action could end up in; actions not listed (including other features' actions) are writes. */
export function possibleClasses(action: string): ActionClass[] {
  if (READ_ACTIONS[action]) return ['read'];
  if (IRREVERSIBLE_ACTIONS[action]) return ['irreversible'];
  if (ELEMENT_ACTIONS[action]) return ['write', 'irreversible'];
  return ['write'];
}

const INTERNAL_SCHEMES: Record<string, true> = { 'file:': true, 'about:': true, 'chrome:': true, 'resource:': true, 'view-source:': true, 'jar:': true, 'moz-extension:': true };
const EMPTY_PAGES: Record<string, true> = { 'about:blank': true, 'about:newtab': true, 'about:home': true };
/**
 * Why opening this URL reaches past the web, or undefined. Local files and the browser's own pages (about:logins
 * lists saved passwords, about:config and about:preferences change the browser) have no site a rule could name.
 */
export function pastTheWeb(url: string): string | undefined {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return undefined; }
  if (!INTERNAL_SCHEMES[parsed.protocol]) return undefined;
  if (parsed.protocol === 'file:') return 'opens a local file, which the agent could then read and send to any site';
  const page = `${parsed.protocol}${parsed.pathname}`.toLowerCase();
  return EMPTY_PAGES[page] ? undefined : `opens the browser's own page ${page}`;
}

export type Classification = { actionClass: ActionClass; why: string };

/**
 * Signing in: a form with exactly one password field (sign-up and password-change forms have two or more). Logging in
 * is a write, not irreversible, or every login would ask and people would turn the prompts off. Buttons that still
 * say pay, delete, send, and so on keep their weight.
 */
function signIn(facts: TargetDescription): Classification | undefined {
  if (facts.form?.passwordFields !== 1) return undefined;
  for (const label of [facts.name, facts.text]) if (label && SIGN_IN_RISKY_WORDS.test(label)) return undefined;
  return { actionClass: 'write', why: 'signing in (a form with one password field)' };
}

/** Classifies a click or an Enter key on an element from its facts (runtime.describe()). */
export function classifyElement(facts: TargetDescription | undefined, trigger: 'click' | 'enter'): Classification {
  if (!facts) return trigger === 'enter'
    ? { actionClass: 'irreversible', why: 'Enter without a target goes to the focused element, which may submit a form' }
    : { actionClass: 'write', why: 'no element' };
  const login = signIn(facts);
  if (login) return login;
  const type = facts.type?.toLowerCase();
  if ((facts.tag === 'input' && (type === 'submit' || type === 'image')) || (facts.tag === 'button' && facts.form && (type === undefined || type === 'submit'))) {
    return { actionClass: 'irreversible', why: 'submit control' };
  }
  // Only label-sized text counts: a button says "Pay now", while a paragraph or an editor full of prose will
  // contain "order" or "post" somewhere and mean nothing by it.
  for (const label of [facts.name, facts.text]) {
    const word = label && label.length <= MAX_LABEL ? RISKY_WORDS.exec(label)?.[1] : undefined;
    if (word) return { actionClass: 'irreversible', why: `${JSON.stringify(label!.slice(0, 60))} matches "${word.toLowerCase()}"` };
  }
  if (facts.form?.method === 'post') return { actionClass: 'irreversible', why: 'inside a form with method=post' };
  return { actionClass: 'write', why: trigger === 'enter' ? 'Enter on an ordinary element' : 'ordinary element' };
}

const isEnter = (key: unknown) => typeof key === 'string' && (/(^|\+)(enter|return)$/i.test(key.trim()) || key === '\uE007');
// Actions whose handle/selector/role/name names the element they act on (elsewhere `selector` is a query or a wait).
const ELEMENT_TARGETED: Record<string, true> = { field_state: true, assert: true, click: true, double_click: true, right_click: true, hover: true, drag: true, pointer: true, fill: true, type: true, press: true, scroll: true, select: true, check: true, upload: true, submit_form: true, screenshot: true, fill_secret: true };

export type ClassifiedCall = Classification & {
  action: string;
  /** URLs the decision applies to (tab, iframes the targets live in, destination); the strictest ruling wins. */
  urls: string[];
  /** URLs of cross-origin or same-origin iframes the call's target elements live in. */
  frames?: string[];
  tabId?: string;
  contextId?: string;
  target?: TargetDescription;
  /** Runs page script (evaluate, a javascript: URL): held to the site's irreversible rule too where that is deny. */
  scripted?: true;
};

/**
 * Classifies a call against the live page: element facts for clicks and Enter, the dialog text for `dialog`, and the
 * URL of every frame a target element lives in, so an iframe is held to its own site's rules as well as the tab's.
 */
export async function classifyCall(call: ActionCall, runtime: ToolRuntime): Promise<ClassifiedCall> {
  const { action, params } = call;
  const destination = typeof params.url === 'string' && (action === 'open' || action === 'navigate') ? [params.url] : [];
  const static_ = possibleClasses(action);
  if (action === 'tabs' || action === 'launch') return { action, actionClass: static_[0]!, why: 'no page', urls: [] };
  let tab: { context: Context; tabId: string } | undefined;
  let missing: unknown;
  // A call whose tab can't be found fails in the action itself; until then only the default rules apply.
  try { tab = await runtime.target(action, params.tabId, params.target); } catch (error) { missing = error; }
  // An empty tab (about:blank, a new-tab page) has no site to protect; leaving it is judged by the destination alone.
  const leaving = tab && !EMPTY_PAGES[`${tab.context.url.split(/[?#]/)[0]}`.toLowerCase()] ? [tab.context.url] : [];
  const urls = action === 'open' ? destination : [...leaving, ...destination];
  // Core actions without their tab can't run either: fail with the action's own error instead of asking first.
  if (!tab && (CORE_ACTIONS.includes(action) || static_.length > 1)) throw missing;
  if (!tab) return { action, urls, actionClass: static_[0]!, why: action };
  const { context, tabId } = tab;
  const frames = new Set<string>();
  const named = (target: Record<string, unknown>) => Boolean(target.handle || target.selector || target.role || target.name !== undefined || target.locator);
  const locate = async (target: Record<string, unknown>) => {
    if (!named(target)) return;
    const { frame } = await runtime.resolve(context, tabId, target);
    if (frame.context === context.id) return;
    const href = await runtime.browser.evaluateValue(frame.context, 'location.href');
    if (typeof href === 'string') frames.add(href);
  };
  const element = async (target: Record<string, unknown>, trigger: 'click' | 'enter') => {
    await locate(target);
    const facts = named(target) ? await runtime.describe(context, tabId, target) : undefined;
    return { ...classifyElement(facts, trigger), ...(facts ? { target: facts } : {}) };
  };
  const classified = (classification: Classification & { target?: TargetDescription; scripted?: true }): ClassifiedCall => ({
    action, tabId, contextId: context.id, ...classification, urls: [...urls, ...frames], ...(frames.size ? { frames: [...frames] } : {}),
  });
  if (action === 'navigate' || action === 'open') {
    const url = destination[0]?.trim();
    if (url && /^javascript:/i.test(url)) return classified({ actionClass: 'write', why: 'a javascript: URL runs page script, like evaluate', scripted: true });
    const reason = url ? pastTheWeb(url) : undefined;
    return classified(reason ? { actionClass: 'irreversible', why: reason } : { actionClass: 'write', why: action });
  }
  if (action === 'evaluate') return classified({ actionClass: 'write', why: 'evaluate runs page script', scripted: true });
  if (static_.length === 1) {
    if (ELEMENT_TARGETED[action]) await locate(params);
    if (action === 'assert_many') for (const check of params.properties ?? []) await locate(check);
    const why = action === 'upload' ? 'upload hands a local file to the page, whose script can send it anywhere' : action;
    return classified({ actionClass: static_[0]!, why });
  }
  if (action === 'click' || action === 'double_click') return classified(await element(params, 'click'));
  // Submitting a form is irreversible, except signing in.
  if (action === 'submit_form') {
    await locate(params);
    const facts = named(params) ? await runtime.describe(context, tabId, params) : undefined;
    return classified({ ...(facts && signIn(facts)) || { actionClass: 'irreversible', why: 'submit_form' }, ...(facts ? { target: facts } : {}) });
  }
  if (action === 'pointer') {
    if (params.pointer === 'up') return classified(await element(params, 'click'));
    await locate(params);
    return classified({ actionClass: 'write', why: 'pointer' });
  }
  if (action === 'press' || action === 'type') {
    if (action === 'press' ? isEnter(params.key) : typeof params.text === 'string' && /[\r\n]/.test(params.text)) return classified(await element(params, 'enter'));
    await locate(params);
    return classified({ actionClass: 'write', why: action === 'press' ? 'key press' : 'typing' });
  }
  if (action === 'dialog') {
    if (params.dialogAction !== 'accept') return classified({ actionClass: 'write', why: 'dismissing a dialog' });
    const prompt = runtime.browser.openPrompt(context.id);
    const word = prompt ? RISKY_WORDS.exec(prompt.message)?.[1] : undefined;
    return classified(word ? { actionClass: 'irreversible', why: `accepting a dialog that says ${JSON.stringify(prompt!.message.slice(0, 80))} (matches "${word.toLowerCase()}")` } : { actionClass: 'write', why: 'accepting a dialog' });
  }
  // batch: the most severe step decides; its target is the one shown to the approver. Every step's frame counts.
  let worst: Classification & { target?: TargetDescription } = { actionClass: 'read', why: 'batch' };
  for (const [index, step] of (params.batch ?? []).entries()) {
    let stepClass: Classification & { target?: TargetDescription };
    if (step.action === 'commit') stepClass = { ...(await element(step, 'click')), actionClass: 'irreversible', why: 'batch commit step' };
    else if (step.action === 'click') stepClass = await element(step, 'click');
    else if (step.action === 'press' && isEnter(step.key)) stepClass = await element(step, 'enter');
    else {
      await locate(step);
      stepClass = step.action === 'assert' || step.action === 'scroll' ? { actionClass: 'read', why: step.action } : { actionClass: 'write', why: step.action === 'press' ? 'key press' : step.action };
    }
    if (CLASS_SEVERITY[stepClass.actionClass] > CLASS_SEVERITY[worst.actionClass]) worst = { ...stepClass, why: `step ${index} (${step.action}): ${stepClass.why}` };
  }
  return classified(worst);
}
