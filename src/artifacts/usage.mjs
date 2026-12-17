import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { accountConfig, listAccounts, withAccount } from '../accounts.mjs';
import { readChromeMode } from '../chrome-launch.mjs';
import { expandHome } from '../helpers.mjs';
import { ensureSession, withRpcPage } from '../session.mjs';
import { createPool } from '../variants.mjs';
import { ccrRequest, frameRequest } from './api.mjs';
import { resolveTypeSlugs } from './types.mjs';
import { readIndex } from './index-store.mjs';
import { readSessionQuota } from './quota.mjs';
import { readAccountState, writeAccountState } from '../account-state.mjs';
import { blockedReasons, blockScope, readSelectionConfig } from './account-select.mjs';
import { collectItems, sessionsFor, isPublishTool } from './usage-sessions.mjs';
import { dirtyAt, scheduleRecount as queueRecount } from './usage-dirty.mjs';
export { isPublishInput } from './usage-sessions.mjs';
export { markUsageDirty } from './usage-dirty.mjs';

// claude.ai allows 200 Artifact publish calls per account per UTC day and exposes no counter, so this
// counts publish tool calls in the account's Cowork sessions that touched an artifact today.
export const DAILY_PUBLISH_LIMIT = 200;
export const USAGE_TTL_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const memory = new Map();
const inflight = new Map();

const USAGE_DEPS = {
  ensureSession, withRpcPage, ccrRequest, frameRequest, resolveTypeSlugs, listAccounts, accountConfig, withAccount, readChromeMode,
  now: Date.now, fetchImpl: fetch, readCache, writeCache, readIndex, readSessionQuota, readAccountState, writeAccountState, readSelectionConfig,
};

const cachePath = () => path.join(expandHome(process.env.CLAUDE_DESIGN_STATE_DIR || '~/.cache/claude-design-mcp'), 'usage.json');

function readCache() {
  try {
    const value = JSON.parse(readFileSync(cachePath(), 'utf8'));
    return value && typeof value === 'object' && value.accounts && typeof value.accounts === 'object' ? value.accounts : {};
  } catch {
    // A missing or corrupt cache only means nothing was counted yet.
    return {};
  }
}

function writeCache(accounts) {
  const file = cachePath();
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ v: 1, accounts }, null, 2)}\n`);
  renameSync(temporary, file);
}

export function utcDay(now) {
  const start = Math.floor(now / DAY_MS) * DAY_MS;
  return { day: new Date(start).toISOString().slice(0, 10), start, resetsAt: new Date(start + DAY_MS).toISOString() };
}

function blocks(event) {
  const content = event?.payload?.message?.content;
  return Array.isArray(content) ? content : [];
}

// Publishes rejected with `publish 429` do not consume the allowance, but a rejection today proves the
// account is exhausted even when some publishes were not counted (sessions outside the listing).
export function countPublishes(events, since) {
  const rejected = new Set();
  for (const event of events) for (const block of blocks(event)) {
    if (block?.type === 'tool_result' && /publish 429/.test(JSON.stringify(block.content ?? ''))) rejected.add(block.tool_use_id);
  }
  let publishes = 0;
  let rejections = 0;
  for (const event of events) {
    if (!(Date.parse(event?.created_at) >= since)) continue;
    for (const block of blocks(event)) {
      if (!isPublishTool(block)) continue;
      if (rejected.has(block.id)) rejections++;
      else publishes++;
    }
  }
  return { publishes, rejections };
}

// Event pages are newest first, so reading stops at the first page that reaches before `since`.
async function readEventsSince(scoped, sessionId, since, deps) {
  const events = [];
  let cursor = null;
  for (let pages = 0; pages < 20; pages++) {
    const page = await deps.ccrRequest(scoped, `/v1/code/sessions/${encodeURIComponent(sessionId)}/events?limit=100${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`);
    if (!Array.isArray(page?.data)) throw new TypeError('Invalid Cowork events page: expected data array');
    events.push(...page.data);
    cursor = page.next_cursor ?? null;
    if (cursor === null || page.data.some((event) => Date.parse(event?.created_at) < since)) break;
  }
  return events;
}

async function touchedToday(scoped, since, deps) {
  const slugs = await deps.resolveTypeSlugs(scoped);
  const items = [];
  for (const type of [slugs.design, slugs.designSystem]) {
    const response = await deps.frameRequest(scoped, 'GET', `/api/frame/artifacts?rel=mine&type=${encodeURIComponent(type)}&limit=100`);
    if (!Array.isArray(response?.artifacts)) throw new TypeError('Invalid artifacts listing');
    for (const item of response.artifacts) if (Date.parse(item?.updated_at) >= since) items.push(item);
  }
  return items;
}

async function countAccount(account, window, deps) {
  const session = await deps.ensureSession({ visible: false });
  return deps.withRpcPage(session, async (page) => {
    const scoped = { ...session, page };
    const index = deps.readIndex().byArtifact;
    const items = collectItems(await touchedToday(scoped, window.start, deps), index, account, window.start);
    const quota = await deps.readSessionQuota(scoped).catch(() => null);
    if (quota) deps.writeAccountState(account, { session: quota });
    const seen = new Set();
    const acquire = createPool(4);
    const projects = [];
    let unresolved = 0;
    let rejections = 0;
    await Promise.all(items.map((item) => acquire(async () => {
      const entry = (index[item.id]?.account ?? 'main') === account ? index[item.id] : null;
      const sessions = sessionsFor(item, entry);
      if (!sessions.length) { unresolved++; return; }
      let publishes = 0;
      for (const sessionId of sessions) {
        if (seen.has(sessionId)) continue;
        seen.add(sessionId);
        const counted = countPublishes(await readEventsSince(scoped, sessionId, window.start, deps), window.start);
        publishes += counted.publishes;
        rejections += counted.rejections;
      }
      if (publishes) projects.push({ projectId: item.id, name: item.title, publishes });
    })));
    projects.sort((a, b) => b.publishes - a.publishes);
    const publishes = projects.reduce((sum, item) => sum + item.publishes, 0);
    return { account, day: window.day, publishes, rejections, projects, unresolved, session: quota, checkedAt: new Date(deps.now()).toISOString() };
  });
}

async function cdpUp(account, deps) {
  try {
    const response = await deps.fetchImpl(`http://127.0.0.1:${deps.accountConfig(account).port}/json/version`, { signal: AbortSignal.timeout(1_000) });
    return response.ok;
  } catch {
    // An unreachable port means the account's Chrome is not running.
    return false;
  }
}

function present(entry, account, window, stale, thresholds, loggedIn, error) {
  const current = entry?.day === window.day ? entry : null;
  const publishes = current?.publishes ?? 0;
  const limitHit = publishes >= DAILY_PUBLISH_LIMIT || (current?.rejections ?? 0) > 0;
  const remaining = limitHit ? 0 : DAILY_PUBLISH_LIMIT - publishes;
  const session = current?.session ?? null;
  const status = { loggedIn, publish: { publishes, remaining, limitHit, limit: DAILY_PUBLISH_LIMIT, resetsAt: window.resetsAt }, session };
  return {
    account, publishes, remaining, limitHit, session,
    blocked: blockedReasons(status, { turns: 1 }, thresholds),
    blockedScope: blockScope(status, { turns: 1 }, thresholds),
    projects: current?.projects ?? [], unresolved: current?.unresolved ?? 0, checkedAt: current?.checkedAt ?? null, stale,
    ...(error ? { error } : {}),
  };
}

// account given: count that account (launching its Chrome if needed). No account: every registered account,
// but polling skips stopped Chromes and visible login windows.
export function artifactsUsage(args = {}, overrides = {}) {
  const deps = { ...USAGE_DEPS, ...overrides };
  const window = utcDay(deps.now());
  const explicit = typeof args.account === 'string' && args.account.trim() ? [args.account.trim()] : null;
  if (explicit || args.cacheOnly === true) return collectUsage(args, deps, window, explicit);
  const key = `all:${window.day}:${args.refresh === true ? 'refresh' : 'poll'}`;
  if (inflight.has(key)) return inflight.get(key);
  const promise = collectUsage(args, deps, window, explicit).finally(() => {
    if (inflight.get(key) === promise) inflight.delete(key);
  });
  inflight.set(key, promise);
  return promise;
}

async function collectUsage(args, deps, window, explicit) {
  const { thresholds } = deps.readSelectionConfig();
  const accounts = explicit ?? deps.listAccounts();
  const cache = deps.readCache();
  const recounted = {};
  const result = await Promise.all(accounts.map(async (account) => {
    const known = memory.get(account) ?? cache[account];
    const loggedIn = deps.readAccountState(account)?.loggedIn ?? null;
    if (args.cacheOnly === true) return present(known, account, window, true, thresholds, loggedIn);
    const fresh = known?.day === window.day && Date.parse(known.checkedAt) > dirtyAt(account) && deps.now() - Date.parse(known.checkedAt) < USAGE_TTL_MS;
    if (fresh && args.refresh !== true) return present(known, account, window, false, thresholds, loggedIn);
    try {
      if (!explicit && (!(await cdpUp(account, deps)) || (await deps.readChromeMode(deps.accountConfig(account).profile)) === 'visible')) {
        return present(known, account, window, true, thresholds, loggedIn);
      }
      const counted = await deps.withAccount(account, () => countAccount(account, window, deps));
      memory.set(account, counted);
      recounted[account] = counted;
      // A successful count ran on a live session, so a persisted logged-out flag is stale.
      return present(counted, account, window, false, thresholds, true);
    } catch (error) {
      return present(known, account, window, true, thresholds, loggedIn, String(error?.message ?? error));
    }
  }));
  try {
    if (!args.cacheOnly && Object.keys(recounted).length) deps.writeCache({ ...deps.readCache(), ...recounted });
  } catch { /* The cache is an optimisation; counts are still returned. */ }
  return { day: window.day, resetsAt: window.resetsAt, limit: DAILY_PUBLISH_LIMIT, accounts: result };
}

export function resetUsageMemory() {
  memory.clear();
  inflight.clear();
}

export function scheduleRecount(account) { queueRecount(account, () => artifactsUsage({ account, refresh: true })); }
