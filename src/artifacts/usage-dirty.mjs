import { logEvent } from '../log.mjs';

const dirty = new Map();
const running = new Map();

export function markUsageDirty(account, { now = Date.now } = {}) { dirty.set(account, now()); }
export function dirtyAt(account) { return dirty.get(account) ?? -Infinity; }

export function scheduleRecount(account, run, { log = logEvent } = {}) {
  const active = running.get(account);
  if (active) { active.queued = true; return; }
  const state = { queued: false };
  running.set(account, state);
  void (async () => {
    do {
      state.queued = false;
      try { await run(); } catch { log('usage.recount_failed', { account }); }
    } while (state.queued);
    running.delete(account);
  })();
}

export function resetDirty() { dirty.clear(); running.clear(); }
