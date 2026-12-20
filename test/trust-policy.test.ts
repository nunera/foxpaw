import { expect, test } from 'bun:test';
import { classifyCall, classifyElement, decide, loadPolicy, parsePolicy, yoloWarning } from '../src/trust/policy.ts';
import { policyFeature } from '../src/tool/features/policy.ts';
import type { ToolRuntime } from '../src/tool/core.ts';
import { call, configFile, element, fakeApprover, fakeRuntime, policyOf, refusalOf } from './policy-fakes.ts';


test('built-in default allows reads and writes and asks for irreversible actions', () => {
  const policy = policyOf(undefined);
  expect(decide(policy, 'read', 'https://any.example/').decision).toBe('allow');
  expect(decide(policy, 'write', 'https://any.example/').decision).toBe('allow');
  expect(decide(policy, 'irreversible', 'https://any.example/').decision).toBe('ask');
});

test('the most specific site rule that sets a class wins, falling back per class', () => {
  const policy = policyOf({
    default: { write: 'ask' },
    sites: [
      { match: '*.bank.example', read: 'allow', write: 'deny', irreversible: 'deny' },
      { match: '*.eu.bank.example', write: 'ask' },
      { match: 'https://pay.eu.bank.example', irreversible: 'ask' },
    ],
  });
  expect(decide(policy, 'write', 'https://www.bank.example/').decision).toBe('deny');
  expect(decide(policy, 'write', 'https://x.eu.bank.example/').decision).toBe('ask');
  expect(decide(policy, 'irreversible', 'https://pay.eu.bank.example/send').decision).toBe('ask');
  // The exact origin sets only irreversible; write falls to the next most specific rule, not the default.
  expect(decide(policy, 'write', 'https://pay.eu.bank.example/').decision).toBe('ask');
  expect(decide(policy, 'irreversible', 'http://pay.eu.bank.example/').decision).toBe('deny');
  // A wildcard covers subdomains, not the bare domain, and never a lookalike.
  expect(decide(policy, 'write', 'https://bank.example/').decision).toBe('ask');
  expect(decide(policy, 'write', 'https://evilbank.example/').decision).toBe('ask');
  expect(decide(policy, 'irreversible', 'https://www.bank.example/').rule).toBe('sites[0] (*.bank.example)');
});

test('invalid policy config fails closed with the path and the reason', async () => {
  const bad = loadPolicy(configFile({ policy: { default: { write: 'maybe' }, sites: [{ match: 'https://bank.example/login' }] } }));
  expect(bad.ok).toBe(false);
  if (bad.ok) return;
  expect(bad.reason).toContain('policy.default.write');
  expect(bad.reason).toContain('policy.sites[0].match');
  expect(parsePolicy({ sites: [{ match: 'a.example' }, { match: 'A.example' }] }).ok).toBe(false);
  expect(parsePolicy({ approval: { method: 'command' } }).ok).toBe(false);

  const env = configFile({ policy: { sites: [{ match: '*.bank.example', reed: 'allow' }] } });
  const refusal = await refusalOf(policyFeature({ env }).before!(call({ action: 'tabs' }), fakeRuntime().runtime));
  expect(refusal.actionPerformed).toBe(false);
  expect(refusal.policy.decision).toBe('deny');
  expect(refusal.policy.reason).toContain(env.FOXPAW_CONFIG);
  expect(refusal.policy.reason).toContain('reed');

  const unparsable = await refusalOf(policyFeature({ env: configFile('{ not json') }).before!(call({ action: 'tabs' }), fakeRuntime().runtime));
  expect(unparsable.policy.reason).toContain('invalid');
});

test('classifies clicks by the element: submit controls, risky words, POST forms', () => {
  expect(classifyElement(element({ tag: 'button', form: { action: 'https://shop.example/x', method: 'get' } }), 'click').actionClass).toBe('irreversible');
  expect(classifyElement(element({ tag: 'button', type: 'button', name: 'Show details', form: { action: 'https://shop.example/x', method: 'get' } }), 'click').actionClass).toBe('write');
  expect(classifyElement(element({ tag: 'input', type: 'submit' }), 'click').actionClass).toBe('irreversible');
  expect(classifyElement(element({ tag: 'a', role: 'link', name: 'Place Order' }), 'click').actionClass).toBe('irreversible');
  expect(classifyElement(element({ tag: 'div', name: null, text: 'Unsubscribe from all' }), 'click').actionClass).toBe('irreversible');
  // Word boundaries: "Payment options" and "Postcode" are not "pay" or "post".
  expect(classifyElement(element({ tag: 'a', role: 'link', name: 'Payment options' }), 'click').actionClass).toBe('write');
  expect(classifyElement(element({ tag: 'input', type: 'text', role: 'textbox', name: 'Postcode' }), 'click').actionClass).toBe('write');
  // A paragraph or an editor full of prose isn't a label, whatever words it contains.
  expect(classifyElement(element({ tag: 'div', role: 'textbox', name: null, text: `${'Sonar works in open water. '.repeat(4)}We place an order and post results.` }), 'click').actionClass).toBe('write');
  expect(classifyElement(element({ tag: 'input', type: 'text', role: 'textbox', name: 'Card', form: { action: 'https://shop.example/pay', method: 'post' } }), 'enter').actionClass).toBe('irreversible');
  expect(classifyElement(undefined, 'enter').actionClass).toBe('irreversible');
});

test('classifies calls against the live page per action', async () => {
  const pay = element({ name: 'Pay', text: 'Pay', form: { action: 'https://shop.example/pay', method: 'post' } });
  const { runtime, described } = fakeRuntime({ facts: pay });
  expect((await classifyCall(call({ action: 'inspect', tabId: 'tab_1' }), runtime)).actionClass).toBe('read');
  expect((await classifyCall(call({ action: 'fill', tabId: 'tab_1', selector: '#a', value: 'x' }), runtime)).actionClass).toBe('write');
  expect((await classifyCall(call({ action: 'evaluate', tabId: 'tab_1', expression: '1' }), runtime)).actionClass).toBe('write');
  expect((await classifyCall(call({ action: 'submit_form', tabId: 'tab_1', selector: 'form' }), runtime)).actionClass).toBe('irreversible');
  const click = await classifyCall(call({ action: 'click', tabId: 'tab_1', selector: '#pay' }), runtime);
  expect(click).toMatchObject({ actionClass: 'irreversible', urls: ['https://shop.example/cart'], tabId: 'tab_1', target: pay });
  expect((await classifyCall(call({ action: 'press', tabId: 'tab_1', key: 'Tab' }), runtime)).actionClass).toBe('write');
  expect((await classifyCall(call({ action: 'press', tabId: 'tab_1', key: 'Enter' }), runtime)).actionClass).toBe('irreversible');
  expect((await classifyCall(call({ action: 'type', tabId: 'tab_1', selector: '#q', text: 'hello\n' }), runtime)).actionClass).toBe('irreversible');
  const batch = await classifyCall(call({ action: 'batch', tabId: 'tab_1', batch: [{ action: 'fill', selector: '#a', value: 'x' }, { action: 'commit', selector: '#go' }] }), runtime);
  expect(batch.actionClass).toBe('irreversible');
  expect(batch.why).toContain('step 1 (commit)');
  expect(described).toContainEqual({ action: 'commit', selector: '#go' });
  // navigate is decided on both the current page and the destination.
  expect((await classifyCall(call({ action: 'navigate', tabId: 'tab_1', url: 'https://bank.example/' }), runtime)).urls).toEqual(['https://shop.example/cart', 'https://bank.example/']);
  const confirm = fakeRuntime({ prompt: { type: 'confirm', message: 'Delete 3 files?' } });
  expect((await classifyCall(call({ action: 'dialog', tabId: 'tab_1', dialogAction: 'accept' }), confirm.runtime)).actionClass).toBe('irreversible');
  expect((await classifyCall(call({ action: 'dialog', tabId: 'tab_1', dialogAction: 'dismiss' }), confirm.runtime)).actionClass).toBe('write');
});

test('ask blocks on the approver; approval lets the action through, denial refuses it', async () => {
  const facts = element({ name: 'Pay', text: 'Pay', form: { action: 'https://shop.example/pay', method: 'post' } });
  const env = configFile({});
  const seen: unknown[] = [];
  const pay = call({ action: 'click', tabId: 'tab_1', selector: '#pay' });
  await policyFeature({ env, approval: { approvers: [fakeApprover(true, seen)] } }).before!(pay, fakeRuntime({ facts }).runtime);
  expect(seen[0]).toMatchObject({ version: 1, site: 'https://shop.example', action: 'click', class: 'irreversible', target: { name: 'Pay', text: 'Pay' }, form: { action: 'https://shop.example/pay', method: 'post' } });

  const denied = await refusalOf(policyFeature({ env, approval: { approvers: [fakeApprover(false)] } }).before!(pay, fakeRuntime({ facts }).runtime));
  expect(denied).toMatchObject({ action: 'click', tabId: 'tab_1', actionPerformed: false, policy: { decision: 'ask', class: 'irreversible', site: 'https://shop.example' } });
  expect(denied.policy.reason).toContain('denied via fake');

  const none = await refusalOf(policyFeature({ env, approval: { approvers: [] } }).before!(pay, fakeRuntime({ facts }).runtime));
  expect(none.policy.reason).toContain('no approver is available');
});

test('an approver that never answers is a denial after the timeout, even if it later says yes', async () => {
  const env = configFile({ policy: { approval: { timeoutMs: 50 } } });
  const refusal = await refusalOf(policyFeature({ env, approval: { approvers: [fakeApprover('hang')] } }).before!(call({ action: 'submit_form', tabId: 'tab_1', selector: 'form' }), fakeRuntime().runtime));
  expect(refusal.policy.reason).toContain('no answer within');
});

test('an ordinary click under the default policy runs without asking anyone', async () => {
  const asked: unknown[] = [];
  const facts = element({ tag: 'button', name: 'Add item', text: 'Add item' });
  await policyFeature({ env: configFile({}), approval: { approvers: [fakeApprover(false, asked)] } }).before!(call({ action: 'click', tabId: 'tab_1', role: 'button', name: 'Add item' }), fakeRuntime({ facts }).runtime);
  expect(asked).toEqual([]);
});

test('an element inside an iframe is held to the stricter of the tab\'s and the iframe\'s rules', async () => {
  const env = configFile({ policy: { sites: [{ match: 'bank.example', write: 'allow', irreversible: 'allow' }, { match: '*.evil.example', write: 'deny' }] } });
  const frames = { '#evil-input': 'https://ads.evil.example/frame', '#evil-button': 'https://ads.evil.example/frame' };
  const bank = { url: 'https://bank.example/home', frames };
  // The same fill in the top document is allowed; inside the evil.example iframe it is refused by that site's rule.
  await policyFeature({ env }).before!(call({ action: 'fill', tabId: 'tab_1', selector: '#amount', value: '1' }), fakeRuntime(bank).runtime);
  const refused = await refusalOf(policyFeature({ env }).before!(call({ action: 'fill', tabId: 'tab_1', selector: '#evil-input', value: '1' }), fakeRuntime(bank).runtime));
  expect(refused.policy).toMatchObject({ decision: 'deny', class: 'write', site: 'https://ads.evil.example', rule: 'sites[1] (*.evil.example)' });
  // Batch steps count too, even when only one step is in the iframe.
  const batch = await refusalOf(policyFeature({ env }).before!(call({ action: 'batch', tabId: 'tab_1', batch: [{ action: 'fill', selector: '#amount', value: '1' }, { action: 'check', selector: '#evil-input', checked: true }] }), fakeRuntime(bank).runtime));
  expect(batch.policy.site).toBe('https://ads.evil.example');

  // A Pay click inside the iframe asks (default irreversible) although the bank tab allows irreversible actions,
  // and the approver is told about the iframe.
  const seen: Array<{ site: string; frames?: string[] }> = [];
  const facts = element({ name: 'Pay', text: 'Pay' });
  await refusalOf(policyFeature({ env, approval: { approvers: [fakeApprover(false, seen)] } }).before!(call({ action: 'click', tabId: 'tab_1', selector: '#evil-button' }), fakeRuntime({ ...bank, facts }).runtime));
  expect(seen[0]).toMatchObject({ site: 'https://ads.evil.example', frames: ['https://ads.evil.example/frame'] });
  // The same click in the bank's own document runs.
  await policyFeature({ env, approval: { approvers: [fakeApprover(false)] } }).before!(call({ action: 'click', tabId: 'tab_1', selector: '#pay' }), fakeRuntime({ ...bank, facts }).runtime);

  const classified = await classifyCall(call({ action: 'click', tabId: 'tab_1', selector: '#evil-button' }), fakeRuntime({ ...bank, facts }).runtime);
  expect(classified.urls).toEqual(['https://bank.example/home', 'https://ads.evil.example/frame']);
});

test('deny rules refuse without asking; reads on default config never touch the page', async () => {
  const env = configFile({ policy: { sites: [{ match: 'shop.example', write: 'deny' }] } });
  const asked: unknown[] = [];
  const refusal = await refusalOf(policyFeature({ env, approval: { approvers: [fakeApprover(true, asked)] } }).before!(call({ action: 'fill', tabId: 'tab_1', selector: '#a', value: 'x' }), fakeRuntime().runtime));
  expect(refusal.policy).toMatchObject({ decision: 'deny', class: 'write', rule: 'sites[0] (shop.example)' });
  expect(asked).toEqual([]);

  const { runtime, described } = fakeRuntime();
  let targeted = 0;
  const counting = { ...runtime, target: async (...args: Parameters<ToolRuntime['target']>) => { targeted++; return await runtime.target(...args); } };
  await policyFeature({ env: configFile({}) }).before!(call({ action: 'inspect', tabId: 'tab_1' }), counting);
  expect(targeted).toBe(0);
  expect(described).toEqual([]);
});

test('signing in is a write, so logins don\'t ask; sign-up forms and risky buttons still do', async () => {
  const login = { form: { action: 'https://bank.example/session', method: 'post', passwordFields: 1 } };
  expect(classifyElement(element({ ...login, name: 'Sign in', text: 'Sign in' }), 'click').actionClass).toBe('write');
  expect(classifyElement(element({ ...login, name: 'Continue', text: 'Continue' }), 'enter').actionClass).toBe('write');
  // A one-password form whose button still says what it really does keeps its weight.
  expect(classifyElement(element({ ...login, name: 'Confirm transfer', text: 'Confirm transfer' }), 'click').actionClass).toBe('irreversible');
  // Two password fields: creating an account or changing a password.
  const signUp = { form: { action: 'https://bank.example/users', method: 'post', passwordFields: 2 } };
  expect(classifyElement(element({ ...signUp, name: 'Sign up', text: 'Sign up' }), 'click').actionClass).toBe('irreversible');
  // submit_form follows the same rule; any other form stays irreversible.
  const { runtime } = fakeRuntime({ facts: element({ ...login, name: 'Sign in', text: 'Sign in' }) });
  expect((await classifyCall(call({ action: 'submit_form', tabId: 'tab_1', selector: '#login' }), runtime)).actionClass).toBe('write');
  const other = fakeRuntime({ facts: element({ form: { action: 'https://shop.example/pay', method: 'post', passwordFields: 0 }, name: 'Next', text: 'Next' }) });
  expect((await classifyCall(call({ action: 'submit_form', tabId: 'tab_1', selector: '#f' }), other.runtime)).actionClass).toBe('irreversible');
});

test('the strict preset denies writes except on the sites you list, and still lets the agent leave a blank tab', async () => {
  const policy = policyOf({ preset: 'strict', sites: [{ match: 'github.com', write: 'allow', irreversible: 'ask' }, { match: 'https://bank.example', write: 'ask', irreversible: 'ask' }] });
  expect(policy.default).toEqual({ read: 'allow', write: 'deny', irreversible: 'deny' });
  expect(decide(policy, 'write', 'https://evil.test/').decision).toBe('deny');
  expect(decide(policy, 'write', 'https://github.com/nunera').decision).toBe('allow');
  expect(decide(policy, 'irreversible', 'https://github.com/nunera').decision).toBe('ask');
  expect(decide(policy, 'write', 'https://bank.example/').decision).toBe('ask');
  // An explicit default still wins over the preset.
  expect(policyOf({ preset: 'strict', default: { read: 'deny' } }).default.read).toBe('deny');

  const env = configFile({ policy: { preset: 'strict', sites: [{ match: 'github.com', write: 'allow' }] } });
  // A fresh tab is about:blank: going from it to an allowed site is judged by the destination only.
  await policyFeature({ env }).before!(call({ action: 'navigate', tabId: 'tab_1', url: 'https://github.com/' }), fakeRuntime({ url: 'about:blank' }).runtime);
  const away = await refusalOf(policyFeature({ env }).before!(call({ action: 'navigate', tabId: 'tab_1', url: 'https://evil.test/?q=secret' }), fakeRuntime({ url: 'https://github.com/' }).runtime));
  expect(away.policy).toMatchObject({ decision: 'deny', site: 'https://evil.test' });
  // Starting a browser touches no page.
  await policyFeature({ env }).before!(call({ action: 'launch' }), fakeRuntime().runtime);
});

test('the yolo preset lets everything through without asking or holding page loads, except on sites set to ask', async () => {
  const env = configFile({ policy: { preset: 'yolo' } });
  const asked: unknown[] = [];
  const { runtime, commands } = fakeRuntime({ url: 'https://shop.example/cart', facts: element({ name: 'Pay $1,200', text: 'Pay $1,200', form: { action: 'https://shop.example/pay', method: 'post' } }) });
  const feature = policyFeature({ env, approval: { approvers: [fakeApprover(false, asked)] } });
  for (const params of [{ action: 'click', selector: '#pay' }, { action: 'upload', selector: '#f', files: ['/home/me/.ssh/id_ed25519'] }, { action: 'navigate', url: 'file:///etc/passwd' }, { action: 'evaluate', expression: '1' }]) {
    await feature.before!(call({ tabId: 'tab_1', ...params }), runtime);
  }
  expect(asked).toEqual([]);
  expect(commands.filter(([method]) => method === 'network.addIntercept')).toEqual([]);

  // A site set to ask still asks.
  const bank = configFile({ policy: { preset: 'yolo', sites: [{ match: 'bank.example', write: 'ask', irreversible: 'ask' }] } });
  const denied = await refusalOf(policyFeature({ env: bank, approval: { approvers: [fakeApprover(false)] } }).before!(call({ action: 'click', tabId: 'tab_1', selector: '#pay' }), fakeRuntime({ url: 'https://bank.example/', facts: element({ name: 'Send', text: 'Send' }) }).runtime));
  expect(denied.policy).toMatchObject({ decision: 'ask', site: 'https://bank.example' });
});

test('a host warns at startup when irreversible actions run without asking, and only then', () => {
  expect(yoloWarning(configFile({ policy: { preset: 'yolo' } }))).toContain('without asking on every site');
  expect(yoloWarning(configFile({ policy: { preset: 'yolo', sites: [{ match: 'mybank.example', write: 'ask', irreversible: 'ask' }] } }))).toContain('every site except mybank.example');
  // Written by hand instead of with --yolo: the same risk, the same warning.
  expect(yoloWarning(configFile({ policy: { default: { irreversible: 'allow' } } }))).toBeDefined();
  for (const quiet of [{}, { policy: { preset: 'strict' } }, { policy: { preset: 'closed' } }, { policy: { default: { irreversible: 'allow' }, preset: 'yolo', sites: 'broken' } }]) {
    expect(yoloWarning(configFile(quiet))).toBeUndefined();
  }
});
