import type { Environment } from '../../config.ts';
import { requestApproval, type ApprovalDeps, type ApprovalRequest } from '../../trust/approve.ts';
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

/**
 * Per-site allow/ask/deny for read, write, and irreversible actions (`policy` settings key, docs/policy.md).
 * The settings file is read on every call, so edits apply at once; an invalid file refuses everything.
 */
export function policyFeature(options: PolicyFeatureOptions = {}): ToolFeature {
  return {
    name: 'policy',
    description: [
      'Policy: the user decides per site which actions run, need their approval, or are refused. Irreversible actions (submit_form, `commit`, clicking or pressing Enter on submit/pay/delete/send/… controls or inside POST forms) ask the user by default and block until they answer. A refusal has `actionPerformed: false` and `policy: {decision, reason}`: nothing ran; do not retry or work around it.',
    ],
    async before(call, runtime) {
      const loaded = loadPolicy(options.env);
      if (!loaded.ok) throw refusal(call, { decision: 'deny', reason: `the policy configuration is invalid, so every action is refused. ${loaded.reason}` });
      const { policy } = loaded;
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
    },
    // A navigation can end somewhere else than where it was judged (a redirect, a link, a script): nothing from a site
    // whose reads are denied goes back to the agent, and the listing of tabs leaves such tabs' titles and paths out.
    async after(call, outcome, runtime) {
      if (!outcome.result) return;
      const loaded = loadPolicy(options.env);
      if (!loaded.ok || allowedEverywhere(loaded.policy, 'read')) return;
      return await hideUnreadable(call, outcome, runtime, loaded.policy);
    },
  };
}
