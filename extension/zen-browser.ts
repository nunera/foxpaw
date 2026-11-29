import type { ExtensionAPI, ExtensionContext } from '@oh-my-pi/pi-coding-agent';
import type { z as Zod } from 'zod';
import { createBrowserTool, type ToolParams } from '../src/tool/core.ts';
import { defaultFeatures } from '../src/tool/features/index.ts';
import { promptText, type Approver } from '../src/trust/approve.ts';

// The oh-my-pi host passes its own zod (pi.zod), possibly zod 3; the tool sticks to APIs both versions share.
export default function registerZenBrowser(pi: ExtensionAPI) {
  // The context of the latest call. Each session gets its own copy of this extension, so this is this session's UI.
  let context: ExtensionContext | undefined;
  // Approvals go to omp's own dialog: the terminal, and remote clients such as Tern, show it. Subagents and
  // headless runs have no UI, so the desktop prompt asks instead.
  const ompApprover: Approver = {
    name: 'omp',
    available: async () => context?.hasUI === true,
    ask: async (request, signal) => await context!.ui.confirm(`foxpaw: approve ${request.class} action?`, promptText(request), { timeout: request.timeoutMs, signal }) === true,
  };
  const tool = createBrowserTool(pi.zod as unknown as typeof Zod, { features: defaultFeatures({ host: 'omp', hostApprover: ompApprover }) });
  pi.on('session_shutdown', () => tool.shutdown());
  pi.registerTool({
    name: tool.name,
    label: tool.label,
    loadMode: 'essential',
    description: tool.description,
    parameters: tool.parameters,
    execute: (_id, params, signal, _onUpdate, ctx) => {
      if (ctx) context = ctx;
      return tool.execute(params as ToolParams, signal);
    },
  });
}
