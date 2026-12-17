import { accountConfig, listAccounts, withAccount } from '../accounts.mjs';
import { readClaudeDesignDefaults } from '../model.mjs';
import { SERVER_VERSION } from '../version.mjs';
import { readAccountState, writeAccountState, maskEmail } from '../account-state.mjs';
import { beginActivity, endActivity } from '../idle-close.mjs';
import { readChromeMode } from '../chrome-launch.mjs';
import { ensureSession, withRpcPage, NotLoggedInError } from '../session.mjs';
import { designApiRequest } from './api.mjs';
import { readSessionQuota } from './quota.mjs';
import { artifactsUsage } from './usage.mjs';
import { blockedReasons, blockScope, familyOf, readSelectionConfig } from './account-select.mjs';
import { readCookieMetadata } from './account-cookies.mjs';

const DEPS = { accountConfig, listAccounts, withAccount, readAccountState, writeAccountState, beginActivity, endActivity,
  readChromeMode, ensureSession, withRpcPage, designApiRequest, readSessionQuota, artifactsUsage,
  readClaudeDesignDefaults, readSelectionConfig, readCookieMetadata, fetchImpl: fetch, now: Date.now };

// Bootstrap varies between account and user envelopes. Only the masked address crosses this boundary.
function bootstrapEmail(value) {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.email_address === 'string') return maskEmail(value.email_address);
  for (const child of Object.values(value)) {
    const email = bootstrapEmail(child);
    if (email) return email;
  }
  return null;
}

export async function probeAccount(account, options = {}, overrides = {}) {
  const deps = { ...DEPS, ...overrides };
  const active = options.refresh === true || options.explicit === true;
  const includeUsage = options.includeUsage !== false;
  return deps.withAccount(account, async () => {
    if (active) deps.beginActivity(account);
    try {
      const cached = deps.readAccountState(account) ?? {};
      const state = { loggedIn: cached.loggedIn ?? null, expiresAt: cached.expiresAt ?? null,
        emailMasked: maskEmail(cached.emailMasked), session: cached.session ?? null, checkedAt: cached.checkedAt ?? null };
      const config = deps.accountConfig(account);
      let chromeRunning = false;
      let loginWindowOpen = false;
      let stale = true;
      let error;
      try {
        chromeRunning = (await deps.fetchImpl(`http://127.0.0.1:${config.port}/json/version`, { signal: AbortSignal.timeout(1_000) })).ok;
      } catch { /* An unreachable Chrome is normal on a passive poll. */ }
      try {
        if (chromeRunning) {
          loginWindowOpen = await deps.readChromeMode(config.profile) === 'visible';
          Object.assign(state, await deps.readCookieMetadata(config.port, { fetchImpl: deps.fetchImpl }));
          if (state.loggedIn === false) state.session = null;
          if (!active || state.loggedIn === false) stale = false;
        }
        if (active && !loginWindowOpen && (!chromeRunning || state.loggedIn === true)) {
          const session = await deps.ensureSession({ visible: false });
          chromeRunning = true;
          state.loggedIn = true;
          await deps.withRpcPage(session, async (page) => {
            const scoped = { ...session, page };
            if (includeUsage) {
              state.session = await deps.readSessionQuota(scoped).catch((cause) => {
                if (cause instanceof NotLoggedInError) throw cause;
                return null;
              });
            }
            if (!state.emailMasked) state.emailMasked = bootstrapEmail(await deps.designApiRequest(scoped, 'GET', '/api/bootstrap'));
          });
          stale = false;
        }
        if (chromeRunning) {
          state.checkedAt = new Date(deps.now()).toISOString();
          deps.writeAccountState(account, state);
        }
      } catch (cause) {
        if (cause instanceof NotLoggedInError) {
          state.loggedIn = false;
          state.expiresAt = null;
          state.session = null;
          state.checkedAt = new Date(deps.now()).toISOString();
          stale = false;
          deps.writeAccountState(account, state);
        } else error = 'Account status probe failed';
      }
      const refreshUsage = includeUsage && options.refresh === true && !loginWindowOpen && state.loggedIn === true && chromeRunning;
      const usage = await deps.artifactsUsage({ account, ...(refreshUsage ? {} : { cacheOnly: true }) });
      const entry = usage.accounts.find((item) => item.account === account);
      const publish = { publishes: entry?.publishes ?? 0, remaining: entry?.remaining ?? usage.limit,
        limit: usage.limit, limitHit: entry?.limitHit ?? false, checkedAt: entry?.checkedAt ?? null, stale: entry?.stale ?? true };
      const status = { ...state, publish: { ...publish, resetsAt: usage.resetsAt } };
      const { thresholds } = deps.readSelectionConfig();
      const turns = options.turns ?? 1;
      const blocked = blockedReasons(status, { family: options.family, turns }, thresholds);
      const blockedScope = blockScope(status, { turns }, thresholds);
      return { account, chromeRunning, loginWindowOpen, ...state, tier: state.session?.tier ?? null, publish, blocked, blockedScope, stale,
        ...(error ? { error } : includeUsage && state.loggedIn === true && !state.session ? { error: 'quota unknown' } : {}) };
    } finally { if (active) deps.endActivity(account); }
  });
}

export async function artifactsAccounts(args = {}, overrides = {}) {
  const deps = { ...DEPS, probeAccount, ...overrides };
  const model = args.model || deps.readClaudeDesignDefaults().model;
  const family = familyOf(model);
  const config = deps.readSelectionConfig();
  const names = args.account === undefined ? deps.listAccounts() : [args.account];
  const accounts = await Promise.all(names.map((account) => deps.probeAccount(account,
    { refresh: args.refresh === true, includeUsage: args.includeUsage !== false, explicit: args.account !== undefined, family }, deps)));
  return { serverVersion: SERVER_VERSION, checkedAt: new Date(deps.now()).toISOString(), model, thresholds: { autoSelect: config.autoSelect, ...config.thresholds },
    // Auto-select off means design_create always uses main; the recommendation must agree.
    recommended: config.autoSelect ? accounts.find((item) => item.blocked.length === 0)?.account ?? null : 'main', accounts };
}
