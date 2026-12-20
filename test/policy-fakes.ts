import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Approver } from '../src/trust/approve.ts';
import { parsePolicy, type Policy } from '../src/trust/policy.ts';
import type { ActionCall, TargetDescription, ToolParams, ToolRuntime } from '../src/tool/core.ts';

/** Shared fakes for the policy tests: a page that answers only what classification asks of it. */
export const policyOf = (raw: unknown): Policy => {
  const loaded = parsePolicy(raw);
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.policy;
};
export const configFile = (settings: unknown) => {
  const path = join(mkdtempSync(join(tmpdir(), 'foxpaw-policy-')), 'config.json');
  writeFileSync(path, typeof settings === 'string' ? settings : JSON.stringify(settings));
  return { FOXPAW_CONFIG: path };
};
export const element = (facts: Partial<TargetDescription>): TargetDescription => ({ tabId: 'tab_1', url: 'https://shop.example/cart', selector: '#x', tag: 'button', role: 'button', name: null, text: '', ...facts });

/**
 * `frames` maps a target's selector (or handle) to the URL of the iframe it lives in; others live in the top document.
 * `url` is read on every lookup, so a test can move the tab (a redirect) between `before` and `after`.
 */
export type FakeOptions = { url?: string; facts?: TargetDescription; prompt?: { type: string; message: string }; frames?: Record<string, string> };
export function fakeRuntime(options: FakeOptions = {}) {
  const described: unknown[] = [];
  const frameUrls = new Map(Object.entries(options.frames ?? {}).map(([key, url], index) => [key, { context: `frame_${index}`, url }]));
  const frameOf = (target: { selector?: string; handle?: string }) => frameUrls.get(target.handle ?? target.selector ?? '');
  const runtime = {
    browser: {
      openPrompt: () => options.prompt,
      bidi: { command: async () => ({}) },
      evaluateValue: async (context: string, expression: string) => {
        if (expression !== 'location.href') throw new Error(`unexpected evaluate ${expression}`);
        return [...frameUrls.values()].find((frame) => frame.context === context)?.url;
      },
    },
    tabId: () => 'tab_1',
    target: async (action: string, tabId?: string) => {
      if (!tabId && action !== 'screenshot') throw new Error(`${action} requires tabId`);
      return { context: { id: 'ctx_1', url: options.url ?? 'https://shop.example/cart', parent: null }, tabId: 'tab_1' };
    },
    resolve: async (_context: unknown, _tabId: string, target: { selector?: string; handle?: string }) => ({ selector: target.selector ?? '#x', frame: { context: frameOf(target)?.context ?? 'ctx_1', documentId: 'doc' }, identity: { tag: 'button', role: 'button', name: null } }),
    describe: async (_context: unknown, _tabId: string, target: unknown) => { described.push(target); return options.facts; },
  } as unknown as ToolRuntime;
  return { runtime, described };
}
export const call = (params: Partial<ToolParams> & { action: string } & Record<string, unknown>): ActionCall => ({ action: params.action, params: params as ToolParams });
export const fakeApprover = (answer: boolean | 'hang', seen: unknown[] = []): Approver => ({
  name: 'fake',
  available: async () => true,
  ask: async (request, signal) => {
    seen.push(request);
    if (answer === 'hang') return await new Promise<boolean>((resolve) => signal.addEventListener('abort', () => resolve(true)));
    return answer;
  },
});
export const refusalOf = async (promise: Promise<unknown>) => {
  try { await promise; } catch (error) { return JSON.parse((error as Error).message) as Record<string, unknown> & { policy: Record<string, string> }; }
  throw new Error('expected a refusal');
};
