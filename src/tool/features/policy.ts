import { brokerRequests } from '../../broker-client.ts';
import type { Environment } from '../../config.ts';
import { requestApproval, type ApprovalDeps, type ApprovalRequest } from '../../trust/approve.ts';
import { NavigationGuard } from '../../trust/guard.ts';
import { allowedEverywhere, classifyCall, decide, loadPolicy, possibleClasses, stricter, type ActionClass, type Decision, type Policy } from '../../trust/policy.ts';
import type { ActionCall, ActionOutcome, ToolFeature, ToolRuntime } from '../core.ts';

export type PolicyFeatureOptions = { env?: Environment; approval?: Omit<ApprovalDeps, 'page'> };

const refusal = (call: ActionCall, policy: { decision: Decision; reason: string; class?: ActionClass; site?: string; rule?: string }, tabId?: string) => new Error(JSON.stringify({
  ...(tabId ?? call.params.tabId ? { tabId: tabId ?? call.params.tabId } : {}),
  action: call.action,
  actionPerformed: false,
  error: `foxpaw policy refused this action: ${policy.reason}`,
  policy,
  note: 'Nothing reached the page. Do not retry or work around this; tell the user what you wanted to do and why.',
}));

// What stays of a result that landed on a site whose reads are denied: whether and how the action ran, never the page.
const OUTCOME_KEYS = ['tabId', 'action', 'actionPerformed', 'actionResult', 'verified', 'submitted', 'waitCompleted', 'navigation', 'failedStepIndex', 'openedTabId'];
const originOf = (url: string) => { try { const { origin } = new URL(url); return origin === 'null' ? url.split(':')[0] + ':' : origin; } catch { return 'an unparsable URL'; } };
// Actions with no tab to guard.
const NO_TAB: Record<string, true> = { tabs: true, launch: true, release: true };
// Actions that navigate the tab they act on: a tab stuck on one of the browser's own pages is first left for about:blank.
const NAVIGATES: Record<string, true> = { navigate: true };
const normalized = (url: string) => { try { return new URL(url).href; } catch { return url; } };

async function hideUnreadable(call: ActionCall, outcome: ActionOutcome, runtime: ToolRuntime, policy: Policy): Promise<ActionOutcome | void> {
  const result = outcome.result!;
  const details = result.details;
  if (call.action === 'tabs' && Array.isArray(details.tabs)) {
    const tabs = (details.tabs as Array<Record<string, unknown>>).map((tab) => {
      if (typeof tab.url !== 'string' || decide(policy, 'read', tab.url).decision !== 'deny') return tab;
      return { ...tab, url: originOf(tab.url), title: '', policy: { decision: 'deny', reason: 'reads are denied on this site' } };
    });
    return { ...outcome, result: { ...result, details: { ...details, tabs } } };
  }
  const tabId = typeof details.tabId === 'string' ? details.tabId : undefined;
  if (!tabId || possibleClasses(call.action).every((actionClass) => actionClass === 'read')) return;
  let url: string;
  try { url = (await runtime.target('tabs', tabId)).context.url; } catch { return; }
  const ruling = decide(policy, 'read', url);
  if (ruling.decision !== 'deny') return;
  const kept = Object.fromEntries(OUTCOME_KEYS.filter((key) => key in details).map((key) => [key, details[key]]));
  return {
    ...outcome,
    result: {
      details: {
        ...kept,
        url: originOf(url),
        policy: { decision: 'deny', class: 'read', site: ruling.site, rule: ruling.rule, reason: `the tab ended up on ${originOf(url)}, where reads are denied, so nothing from the page is shown` },
        note: 'The action ran, but the tab is now on a site you may not read or act on. Tell the user where it went; do not try to read it another way.',
      },
    },
  };
}

/** Child frames the policy kept out of a read: named, so the agent knows the result is missing them. */
async function reportWithheld(call: ActionCall, outcome: ActionOutcome, runtime: ToolRuntime): Promise<ActionOutcome> {
  if (!outcome.result || NO_TAB[call.action] || !possibleClasses(call.action).every((actionClass) => actionClass === 'read')) return outcome;
  const details = outcome.result.details;
  const tabId = typeof details.tabId === 'string' ? details.tabId : call.params.tabId;
  if (!tabId) return outcome;
  let context: string;
  try { context = (await runtime.target(call.action, tabId)).context.id; } catch { return outcome; }
  const frames = [...new Set((await runtime.browser.withheldFrames(context).catch(() => [])).map(originOf))];
  if (!frames.length) return outcome;
  const note = `This page embeds frames from ${frames.join(', ')}, which the user's policy does not let you read; their content is not in this result.`;
  const policy = { ...(details.policy && typeof details.policy === 'object' ? details.policy : {}), withheldFrames: frames };
  return { ...outcome, result: { ...outcome.result, details: { ...details, policy, note: typeof details.note === 'string' ? `${details.note} ${note}` : note } } };
}

/** Page loads the guard stopped in the call's tab, reported with the call (and as its error when they made it fail). */
async function reportBlockedLoads(call: ActionCall, outcome: ActionOutcome, runtime: ToolRuntime, guard: NavigationGuard): Promise<ActionOutcome> {
  const tabId = typeof outcome.result?.details.tabId === 'string' ? outcome.result.details.tabId : call.params.tabId;
  if (NO_TAB[call.action] || !tabId) return outcome;
  let context: string;
  try { context = (await runtime.target(call.action, tabId)).context.id; } catch { return outcome; }
  const loads = guard.drain(context);
  if (!loads.length) return outcome;
  const note = 'The page tried to go somewhere the user\'s policy does not let you act, and foxpaw stopped the load before the request left the browser. Do not try to reach it another way; tell the user.';
  if (outcome.result) {
    const details = outcome.result.details;
    const policy = { ...(details.policy && typeof details.policy === 'object' ? details.policy : {}), blockedLoads: loads };
    return { ...outcome, result: { ...outcome.result, details: { ...details, policy, note } } };
  }
  // The stopped load is why the action failed, such as a navigate whose destination redirected to a denied site.
  const error = new Error(JSON.stringify({ tabId, action: call.action, error: `foxpaw policy stopped a page load to ${loads.map((load) => load.site).join(', ')}`, policy: { decision: 'deny', blockedLoads: loads }, note }));
  return { ...outcome, error };
}

/**
 * Per-site allow/ask/deny for read, write, and irreversible actions (`policy` settings key, docs/policy.md).
 * The settings file is read on every call, so edits apply at once; an invalid file refuses everything.
 *
 * Where writes aren't allowed everywhere, every tab the agent works in is also guarded (src/trust/guard.ts): a page
 * load the agent didn't ask for (a redirect, a link, a script) is held until the policy for its destination agrees,
 * so an allowed site can't hand what the agent read to a denied one.
 */
export function policyFeature(options: PolicyFeatureOptions = {}): ToolFeature {
  let guard: NavigationGuard | undefined;
  // Destinations the user approved for the agent's own navigate/open: their first load goes through without asking again.
  const approved = new Set<string>();
  const guarded = (policy: Policy) => !allowedEverywhere(policy, 'write');
  const guardFor = (runtime: ToolRuntime) => guard ??= new NavigationGuard(runtime.browser.bidi, async (url, context) => {
    if (!/^(https?|wss?):/i.test(url)) return { allow: true };
    // While you have taken over (Ctrl+Alt+P), the loads in the tab are yours.
    const pause = await brokerRequests(runtime.browser.bidi)?.request('pauseState').catch(() => undefined);
    if (pause?.paused === true) return { allow: true };
    const loaded = loadPolicy(options.env);
    if (!loaded.ok) return { allow: false, reason: 'the policy configuration is invalid' };
    if (approved.delete(normalized(url))) return { allow: true };
    const ruling = decide(loaded.policy, 'write', url);
    if (ruling.decision === 'allow') return { allow: true };
    const why = 'the page went there on its own (a redirect, a link, or a script)';
    const site = ruling.site ? { site: ruling.site } : {};
    if (ruling.decision === 'deny') return { allow: false, ...site, rule: ruling.rule, reason: `writes are denied there by ${ruling.rule}; ${why}` };
    const answer = await requestApproval({
      version: 1, site: ruling.site ?? 'no site', url, action: 'page load', class: 'write', reason: `${why}; ${ruling.rule} says ask`, timeoutMs: loaded.policy.approval.timeoutMs,
    }, loaded.policy.approval, { ...options.approval, page: { bidi: runtime.browser.bidi, contextId: context } });
    return answer.approved ? { allow: true } : { allow: false, ...site, rule: ruling.rule, reason: `the user did not approve: ${answer.reason}` };
  });
  // The tab a call acts on is guarded before the call runs.
  const guardTab = async (call: ActionCall, runtime: ToolRuntime) => {
    if (NO_TAB[call.action]) return;
    let context: string;
    try { context = (await runtime.target(call.action, call.params.tabId, call.params.target)).context.id; } catch { return; }
    await guardFor(runtime).guard(context, NAVIGATES[call.action] === true);
  };

  return {
    name: 'policy',
    description: [
      'Policy: the user decides per site which actions run, need their approval, or are refused. Irreversible actions (submit_form, `commit`, clicking or pressing Enter on submit/pay/delete/send/… controls or inside POST forms) ask the user by default and block until they answer. A refusal has `actionPerformed: false` and `policy: {decision, reason}`: nothing ran; do not retry or work around it. A page load the policy stopped (a redirect or link to a site you may not act on) shows up as `policy.blockedLoads`; frames from sites you may not read are left out of reads and named in `policy.withheldFrames`.',
    ],
    async before(call, runtime) {
      const loaded = loadPolicy(options.env);
      if (!loaded.ok) throw refusal(call, { decision: 'deny', reason: `the policy configuration is invalid, so every action is refused. ${loaded.reason}` });
      const { policy } = loaded;
      // Child frames from sites the agent may not read are left out of every read of the page (and run no foxpaw script).
      runtime.browser.frameFilter = allowedEverywhere(policy, 'read') ? undefined : (url) => decide(policy, 'read', url).decision === 'allow';
      if (guarded(policy)) await guardTab(call, runtime);
      // Listing tabs (redacted below), starting a browser, and handing a tab back touch no page: even a closed policy allows them.
      if (NO_TAB[call.action]) return;
      if (possibleClasses(call.action).every((actionClass) => allowedEverywhere(policy, actionClass))) return;
      const classified = await classifyCall(call, runtime);
      const rulings = classified.urls.length ? classified.urls : [undefined];
      let ruling = rulings.map((url) => decide(policy, classified.actionClass, url)).reduce(stricter);
      // Page script can do whatever a click can: where irreversible actions are denied, so is running it.
      if (classified.scripted) {
        const irreversible = rulings.map((url) => decide(policy, 'irreversible', url)).find((rule) => rule.decision === 'deny');
        if (irreversible) ruling = stricter(ruling, irreversible);
      }
      if (ruling.decision === 'allow') return;
      const details = (decision: Decision, reason: string) => ({ decision, reason, class: classified.actionClass, ...(ruling.site ? { site: ruling.site } : {}), rule: ruling.rule });
      if (ruling.decision === 'deny') throw refusal(call, details('deny', `${classified.actionClass} actions are denied on ${ruling.site ?? 'this site'} by ${ruling.rule} (${classified.why})`), classified.tabId);
      const target = classified.target;
      const request: ApprovalRequest = {
        version: 1,
        site: ruling.site ?? 'no site',
        ...(classified.urls[0] ? { url: classified.urls[0] } : {}),
        ...(classified.tabId ? { tabId: classified.tabId } : {}),
        ...(classified.frames ? { frames: classified.frames } : {}),
        action: call.action,
        class: classified.actionClass,
        reason: `${classified.why}; ${ruling.rule} says ask`,
        ...(target ? { target: { tag: target.tag, ...(target.type ? { type: target.type } : {}), role: target.role, name: target.name, text: target.text, selector: target.selector } } : {}),
        ...(target?.form ? { form: target.form } : {}),
        timeoutMs: policy.approval.timeoutMs,
      };
      const answer = await requestApproval(request, policy.approval, { ...options.approval, page: { bidi: runtime.browser.bidi, ...(classified.contextId ? { contextId: classified.contextId } : {}) } });
      if (!answer.approved) throw refusal(call, details('ask', `the user did not approve: ${answer.reason}`), classified.tabId);
      // The guard would otherwise ask a second time for the load the user just approved.
      if ((call.action === 'navigate' || call.action === 'open') && typeof call.params.url === 'string') approved.add(normalized(call.params.url));
    },
    // A tab the agent opens is guarded before its first load.
    async opened(contextId, runtime) {
      const loaded = loadPolicy(options.env);
      if (!loaded.ok || guarded(loaded.policy)) await guardFor(runtime).guard(contextId);
    },
    // A navigation can end somewhere else than where it was judged (a redirect, a link, a script): nothing from a site
    // whose reads are denied goes back to the agent, the listing of tabs leaves such tabs' titles and paths out, and
    // loads the guard stopped are reported.
    async after(call, outcome, runtime) {
      let current = outcome;
      const loaded = loadPolicy(options.env);
      if (current.result && loaded.ok && !allowedEverywhere(loaded.policy, 'read')) {
        current = await hideUnreadable(call, current, runtime, loaded.policy) ?? current;
        current = await reportWithheld(call, current, runtime);
      }
      return guard ? await reportBlockedLoads(call, current, runtime, guard) : current;
    },
    async shutdown() { await guard?.shutdown(); },
  };
}
