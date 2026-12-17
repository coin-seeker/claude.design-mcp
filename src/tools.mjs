import { designBackend } from './backend.mjs';
import { DEFAULT_MODEL } from './model.mjs';
import { STANDALONE_IMPL, STANDALONE_TOOLS } from './standalone-tools.mjs';
import { ensureSession, withRpcPage } from './session.mjs';
import { artifactsList, artifactsGet, artifactsStatus, artifactsSystemList, artifactsDelete, artifactsLogin } from './artifacts/read-tools.mjs';
import { artifactsCheck } from './artifacts/check.mjs';
import { artifactsCreate, artifactsIterate, artifactsEdit, artifactsVariants } from './artifacts/generate.mjs';
import { pullArtifact } from './artifacts/pull.mjs';
import { resolveDesign } from './artifacts/listing.mjs';
import { artifactsPreview } from './artifacts/preview.mjs';
import { artifactsSystemSync } from './artifacts/ds-sync.mjs';
import { artifactsHistory } from './artifacts/history-tool.mjs';
import { artifactsUsage } from './artifacts/usage.mjs';
import { withAccount } from './accounts.mjs';
import { beginActivity, endActivity } from './idle-close.mjs';
import { resolveAccountFor } from './account-routing.mjs';
import { artifactsAccounts } from './artifacts/account-status.mjs';
import { selectAccount } from './artifacts/account-select.mjs';
import { afterDispatch, needsAutoAccount, turnsFor } from './dispatch-hooks.mjs';
import { maskEmail } from './account-state.mjs';

export { resolveAccountFor } from './account-routing.mjs';

export { STANDALONE_IMPL };
export { createPool, variantPrompt, design_create, design_iterate, design_delete, design_variants, findOrCreateProject } from './standalone-tools.mjs';

async function artifactsPull(args = {}, overrides = {}) {
  const deps = { ensureSession, withRpcPage, resolveDesign, pullArtifact, ...overrides };
  const session = await deps.ensureSession({ visible: false });
  return deps.withRpcPage(session, async (page) => {
    const scoped = { ...session, page };
    const design = await deps.resolveDesign(scoped, { projectId: args.projectId, name: args.name }, deps);
    return deps.pullArtifact(scoped, design, args.dir, { ...deps, zip: Boolean(args.zip) });
  });
}

export const ARTIFACTS_IMPL = {
  design_login: artifactsLogin, design_list: artifactsList, design_create: artifactsCreate,
  design_iterate: artifactsIterate, design_pull: artifactsPull, design_preview: artifactsPreview,
  design_get: artifactsGet, design_status: artifactsStatus, design_check: artifactsCheck,
  design_edit: artifactsEdit, design_delete: artifactsDelete, design_variants: artifactsVariants,
  design_system_sync: artifactsSystemSync, design_system_list: artifactsSystemList, design_history: artifactsHistory,
  design_usage: artifactsUsage, design_accounts: artifactsAccounts,
};

export const IMPL = Object.fromEntries(Object.keys(STANDALONE_IMPL).map((name) => [name,
  (args = {}, deps) => {
    const backend = designBackend();
    const execute = (account, selection) => withAccount(account, async () => {
      // In-flight calls keep the account's session Chrome from being idle-closed.
      beginActivity(account);
      try {
        const effectiveArgs = selection ? { ...args, account } : args;
        const result = await (backend === 'artifacts' ? ARTIFACTS_IMPL : STANDALONE_IMPL)[name](effectiveArgs, deps);
        if (backend === 'artifacts') await (deps?.afterDispatch ?? afterDispatch)(name, effectiveArgs, result, account, deps);
        if (backend === 'standalone') {
          if (name === 'design_list' || name === 'design_system_list') return result.map((item) => ({ ...item, account }));
          if (name === 'design_login') return { ...result, email: maskEmail(result.email), account };
          if (['design_status', 'design_system_sync'].includes(name)) return { ...result, account };
        }
        return selection ? { ...result, account, accountSelection: selection } : result;
      } catch (cause) {
        if (!selection) throw cause;
        const skipped = selection.skipped.map((item) => `${item.account}(${item.blocked.join('; ')})`).join(', ') || 'none';
        const error = new Error(`[account auto-selected: ${account}; skipped: ${skipped}] ${cause?.message ?? cause}`, { cause });
        error.account = account;
        throw error;
      } finally {
        endActivity(account);
      }
    });
    if (needsAutoAccount(name, args, backend)) {
      return Promise.resolve().then(() => (deps?.selectAccount ?? selectAccount)({ model: args.model, turns: turnsFor(name, args) }))
        .then((selection) => execute(selection.account, selection));
    }
    const account = resolveAccountFor(name, args, deps);
    if (backend === 'standalone' && account !== 'main') throw new Error(`${account} account requires the artifacts backend`);
    return execute(account);
  },
]));

const ARTIFACTS_DESCRIPTIONS = {
  design_login: 'Open Chrome for Design login; report masked account email. timeoutSec: 30–290 seconds (default 180).',
  design_accounts: 'Account login sessions, cookie expiry metadata, publish and session quotas, block reasons and recommended account. includeUsage:false uses cached quotas only (default true). refresh:true permits headless launch; visible login windows are never attached. No cookies or raw emails returned.',
  design_list: 'List artifacts. details/detailsFor add scoped file stats. Background API.',
  design_create: 'Create/reuse artifact; fresh forces new. Require designSystem XOR withoutDesignSystem:true. attachments uploads local files with the first prompt. wait:false is async.',
  design_iterate: 'Follow-up prompt; designSystem reselects if picker exists. wait:false submits async.',
  design_pull: 'Download artifact by id/name. No dir/zip records revision. Background API.',
  design_preview: 'Headless artifact PNG; path accepts ?query/#hash; optional CSS-pixel clip. Caps: 20000h/10000w/40M pixels.',
  design_get: 'Read artifact file. Background API.',
  design_status: 'Conversation summary/last role. Background API.',
  design_history: 'Prompt turns (incl. typed in claude.ai) with cost. Background API.',
  design_check: 'API status: generating|awaiting_input|done|no_output|interrupted|stalled. Tool permission prompts are auto-approved (autoApproved); questions stay awaiting_input. Never auto-resume. waitSec ≤240 waits server-side while generating (bounded, cancellable); includeFiles:false trims output; progress reports worker state and elapsed time.',
  design_edit: 'Verified literal file edits via Cowork/chat turn; consumes usage.',
  design_delete: 'Delete artifact. Requires confirm:true and explicit user request. Background API.',
  design_variants: 'Async artifacts, max 3 concurrent; poll ids with design_check. Require designSystem XOR withoutDesignSystem:true. No preview.',
  design_system_sync: 'Package zip (package.json + styles.css or components/bundle.css) to Design System Cowork/chat; SHA-256 verification. Consumes turns unless precheck skips. verifyOnly:true only verifies (no turn, no publish).',
  design_system_list: 'List account Design Systems. Background API.',
  design_usage: 'Today\'s Artifact publish count per account (limit 200/day, resets UTC midnight = 09:00 KST). No account = every account, recounting only running Chromes; account = count it (may launch). Cached 5 min; refresh:true recounts. Check before multi-draft work and split across accounts by remaining.',
};

const ARTIFACTS_PROPERTIES = {
  account: 'design_create / design_variants without projectId: omit to auto-pick (main first; skips accounts over publish/5h/weekly/Fable thresholds set in the dashboard). Explicit account bypasses auto-selection checks. Other tools default to main or the project account; design_accounts / design_usage omit to list all accounts. design_login with a new name adds one.',
  effort: 'low|medium|high|extra|max; default extra; xhigh=extra.',
  model: `Default ${DEFAULT_MODEL}.`,
};

const ARTIFACTS_EXTRA_PROPERTIES = {
  design_check: {
    waitSec: { type: 'integer', minimum: 0, maximum: 240, description: 'Bounded server-side wait: re-check every 15s while generating, up to this many seconds (0 = single check). Returns immediately on any other status; response adds waitedSec.' },
    includeFiles: { type: 'boolean', description: 'false omits files (fileCount and progress remain). Default true.' },
  },
};

export function buildTools(backend) {
  if (backend === 'standalone') return STANDALONE_TOOLS;
  return STANDALONE_TOOLS.map((tool) => ({
    ...tool,
    description: ARTIFACTS_DESCRIPTIONS[tool.name],
    inputSchema: { ...tool.inputSchema, properties: {
      ...Object.fromEntries(Object.entries(tool.inputSchema.properties).map(([name, property]) => [name,
        ARTIFACTS_PROPERTIES[name] ? { ...property, description: ARTIFACTS_PROPERTIES[name] } : property])),
      ...ARTIFACTS_EXTRA_PROPERTIES[tool.name],
    } },
  }));
}

// Invalid configuration must not prevent initialize/tools/list; dispatch still rejects it.
export const TOOLS = (() => {
  try { return buildTools(designBackend()); }
  catch (error) {
    if (!(error instanceof Error)) throw error;
    return buildTools('artifacts');
  }
})();
