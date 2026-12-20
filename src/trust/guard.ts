import { BidiError, type BidiEvent, type JsonObject } from '../bidi.ts';

/** What the policy says about a page load: let it go, or stop it (with why, for the agent and the audit log). */
export type Verdict = { allow: true } | { allow: false; site?: string; rule?: string; reason: string };
export type BlockedLoad = { site: string; rule?: string; reason: string };

type GuardBidi = {
  command(method: string, params?: JsonObject, timeoutMs?: number): Promise<JsonObject>;
  subscribe(events: string[], contexts?: string[]): Promise<void>;
  onEvent(listener: (event: BidiEvent) => void): () => void;
};

const ANSWER_TIMEOUT_MS = 5_000;
const isUnsupported = (error: unknown) => error instanceof BidiError && error.error === 'unsupported operation';
const siteOf = (url: string) => { try { return new URL(url).origin; } catch { return url.split(/[?#]/)[0] ?? url; } };

/**
 * Holds every top-level page load of the tabs an agent works in, for as long as it has them, and lets each one go
 * only once the policy agrees: a redirect hop, a clicked link, a page script, a meta refresh, or an iframe that
 * navigates the top page are judged like the agent's own `navigate`. Requests for anything else (images, scripts,
 * iframes' own documents) are let through at once. The broker fails whatever is still held if this client goes away.
 */
export class NavigationGuard {
  #tabs = new Map<string, Promise<string | undefined>>();   // top-level context -> its intercept
  #intercepts = new Set<string>();
  #stopListening?: () => void;
  readonly blocked = new Map<string, BlockedLoad[]>();        // top-level context -> loads stopped since last reported

  constructor(private readonly bidi: GuardBidi, private readonly judge: (url: string, context: string) => Promise<Verdict>) {}

  /**
   * Starts holding the tab's top-level loads (once per tab). A tab showing one of the browser's own pages refuses
   * intercepts; `leave` (for an action that is about to navigate) first takes it to about:blank, which loads nothing
   * from the network, so the next load is held. Returns false when the tab can't be guarded.
   */
  async guard(context: string, leave = false): Promise<boolean> {
    let pending = this.#tabs.get(context);
    if (!pending) {
      this.#stopListening ??= this.bidi.onEvent((event) => { void this.#event(event); });
      pending = this.#install(context, leave);
      this.#tabs.set(context, pending);
    }
    const intercept = await pending;
    if (!intercept) this.#tabs.delete(context);
    return intercept !== undefined;
  }

  async #install(context: string, leave: boolean): Promise<string | undefined> {
    try {
      await this.bidi.subscribe(['network.beforeRequestSent'], [context]);
      const added = await this.bidi.command('network.addIntercept', { phases: ['beforeRequestSent'], contexts: [context] });
      if (typeof added.intercept !== 'string') return undefined;
      this.#intercepts.add(added.intercept);
      return added.intercept;
    } catch (error) {
      if (!leave || !isUnsupported(error)) return undefined;
      await this.bidi.command('browsingContext.navigate', { context, url: 'about:blank', wait: 'complete' });
      return await this.#install(context, false);
    }
  }

  forget(context: string): void { this.#tabs.delete(context); this.blocked.delete(context); }

  /** Loads stopped in this tab since the last call. */
  drain(context: string): BlockedLoad[] {
    const loads = this.blocked.get(context) ?? [];
    this.blocked.delete(context);
    return loads;
  }

  async #event(event: BidiEvent): Promise<void> {
    if (event.method !== 'network.beforeRequestSent' || event.params.isBlocked !== true) return;
    const intercepts = Array.isArray(event.params.intercepts) ? event.params.intercepts : [];
    if (!intercepts.some((id) => typeof id === 'string' && this.#intercepts.has(id))) return;
    const request = event.params.request as { request?: unknown; url?: unknown } | undefined;
    if (typeof request?.request !== 'string') return;
    const context = typeof event.params.context === 'string' ? event.params.context : undefined;
    const url = typeof request.url === 'string' ? request.url : '';
    // Only the tab's own documents: a navigation of the top-level context, redirect hops included.
    const topLevel = context !== undefined && this.#tabs.has(context) && typeof event.params.navigation === 'string';
    let verdict: Verdict = { allow: true };
    if (topLevel) {
      try { verdict = await this.judge(url, context); } catch (error) {
        verdict = { allow: false, reason: `the policy could not be checked (${error instanceof Error ? error.message : String(error)})` };
      }
    }
    if (verdict.allow) {
      await this.bidi.command('network.continueRequest', { request: request.request }, ANSWER_TIMEOUT_MS).catch(() => undefined);
      return;
    }
    await this.bidi.command('network.failRequest', { request: request.request }, ANSWER_TIMEOUT_MS).catch(() => undefined);
    const stopped = { site: verdict.site ?? siteOf(url), ...(verdict.rule ? { rule: verdict.rule } : {}), reason: verdict.reason };
    this.blocked.set(context!, [...(this.blocked.get(context!) ?? []), stopped]);
  }

  async shutdown(): Promise<void> {
    this.#stopListening?.();
    await Promise.allSettled([...this.#intercepts].map((intercept) => this.bidi.command('network.removeIntercept', { intercept })));
    this.#intercepts.clear();
    this.#tabs.clear();
  }
}
