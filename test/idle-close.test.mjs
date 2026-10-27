import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_IDLE_CLOSE_MS, beginActivity, endActivity, idleCloseMs, startIdleClose, stopIdleClose, whenIdleCloseSettled,
} from '../src/idle-close.mjs';
import { closeIdleChrome, ensureSession } from '../src/session.mjs';
import { withAccount } from '../src/accounts.mjs';

// Manual clock: setTimer records callbacks, run() fires the live ones.
function clock() {
  const live = new Map();
  let next = 1;
  const state = {
    unrefs: 0,
    setTimer: (fn, ms) => { const id = next++; live.set(id, { fn, ms }); return { id, unref: () => { state.unrefs += 1; } }; },
    clearTimer: (timer) => { live.delete(timer.id); },
    pending: () => [...live.values()],
    run: () => { const due = [...live.values()]; live.clear(); for (const { fn } of due) fn(); },
  };
  return state;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test.beforeEach(() => stopIdleClose());
test.afterEach(() => stopIdleClose());

test('Given CLAUDE_DESIGN_IDLE_CLOSE_MS values, when parsing, then blank/invalid use 20 minutes and 0 disables', () => {
  assert.equal(DEFAULT_IDLE_CLOSE_MS, 1_200_000);
  assert.equal(idleCloseMs({}), 1_200_000);
  assert.equal(idleCloseMs({ CLAUDE_DESIGN_IDLE_CLOSE_MS: '0' }), 0);
  assert.equal(idleCloseMs({ CLAUDE_DESIGN_IDLE_CLOSE_MS: ' 15000 ' }), 15_000);
  assert.equal(idleCloseMs({ CLAUDE_DESIGN_IDLE_CLOSE_MS: 'abc' }), 1_200_000);
  assert.equal(idleCloseMs({ CLAUDE_DESIGN_IDLE_CLOSE_MS: '-5' }), 1_200_000);
});

test('Given an idle server, when the timer fires, then each account closes once after ms with unref timers', async () => {
  const timers = clock();
  const closed = [];
  startIdleClose({ close: async (account) => { closed.push(account); return { closed: true }; }, ms: 500, ...timers });
  assert.deepEqual(timers.pending().map((timer) => timer.ms), [500, 500]);
  assert.equal(timers.unrefs, 2);
  timers.run();
  await flush();
  assert.deepEqual(closed.sort(), ['main', 'sub']);
  assert.equal(timers.pending().length, 0);
});

test('Given an in-flight call, when it ends, then the timer is disarmed meanwhile and re-armed afterwards', async () => {
  const timers = clock();
  const closed = [];
  startIdleClose({ close: async (account) => { closed.push(account); return { closed: true }; }, accounts: ['main'], ms: 500, ...timers });
  beginActivity('main');
  assert.equal(timers.pending().length, 0);
  endActivity('main');
  assert.equal(timers.pending().length, 1);
  timers.run();
  await flush();
  assert.deepEqual(closed, ['main']);
});

test('Given a held page that never ends, when time passes, then the account is never closed', async () => {
  const timers = clock();
  let closes = 0;
  startIdleClose({ close: async () => { closes += 1; return { closed: true }; }, accounts: ['main'], ms: 500, ...timers });
  beginActivity('main');
  beginActivity('main');
  endActivity('main');
  assert.equal(timers.pending().length, 0);
  timers.run();
  await flush();
  assert.equal(closes, 0);
});

test('Given foreign tabs, when the close is deferred, then the timer re-arms; closed or failed closes do not', async () => {
  const timers = clock();
  const results = [{ deferred: true }, { closed: true }];
  startIdleClose({ close: async () => results.shift(), accounts: ['main'], ms: 500, ...timers });
  timers.run();
  await flush();
  assert.equal(timers.pending().length, 1);
  timers.run();
  await flush();
  assert.equal(timers.pending().length, 0);

  stopIdleClose();
  startIdleClose({ close: async () => { throw new Error('boom'); }, accounts: ['main'], ms: 500, ...timers });
  timers.run();
  await flush();
  await whenIdleCloseSettled('main');
  assert.equal(timers.pending().length, 0);
});

test('Given a close in progress, when a caller awaits it, then it resolves only after Chrome finished closing', async () => {
  const timers = clock();
  const gate = deferred();
  startIdleClose({ close: () => gate.promise, accounts: ['main'], ms: 500, ...timers });
  timers.run();
  let settled = false;
  const waiter = whenIdleCloseSettled('main').then(() => { settled = true; });
  await flush();
  assert.equal(settled, false);
  gate.resolve({ closed: true });
  await waiter;
  assert.equal(settled, true);
});

test('Given the CLI (scheduler never started), when activity begins and ends, then no timer is created', () => {
  const timers = clock();
  beginActivity('main');
  endActivity('main');
  assert.equal(timers.pending().length, 0);
});

// test/index.js runs every file in one process; other suites leave a cached main session, so the
// closeIdleChrome cases run as the sub account on an isolated port/profile.
const ISOLATED = ['CLAUDE_DESIGN_PROFILE', 'CLAUDE_DESIGN_CDP_PORT', 'CLAUDE_DESIGN_SUB_PROFILE', 'CLAUDE_DESIGN_SUB_CDP_PORT'];

async function isolatedProfile(t) {
  const dir = await mkdtemp(join(tmpdir(), 'cd-idle-'));
  const saved = Object.fromEntries(ISOLATED.map((key) => [key, process.env[key]]));
  process.env.CLAUDE_DESIGN_PROFILE = dir;
  process.env.CLAUDE_DESIGN_CDP_PORT = '9497';
  process.env.CLAUDE_DESIGN_SUB_PROFILE = dir;
  process.env.CLAUDE_DESIGN_SUB_CDP_PORT = '9496';
  t.after(async () => {
    for (const key of ISOLATED) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

const asSub = (fn) => withAccount('sub', fn);

function fakeCdp(urls) {
  const state = { connects: 0, disconnects: 0 };
  state.fetchImpl = async () => ({ ok: true, json: async () => ({ Browser: 'Chrome/154' }) });
  state.chromium = { connectOverCDP: async () => {
    state.connects += 1;
    return { contexts: () => [{ pages: () => urls.map((url) => ({ url: () => url })) }], close: async () => { state.disconnects += 1; } };
  } };
  return state;
}

test('Given an operation tab from another process, when idle-closing, then Chrome is left running', async (t) => {
  await isolatedProfile(t);
  const cdp = fakeCdp(['https://claude.ai/artifacts/design', 'https://claude.ai/cowork/cse_1?artifact=a']);
  let closes = 0;
  const result = await asSub(() => closeIdleChrome({ ...cdp, closeChromeImpl: async () => { closes += 1; } }));
  assert.deepEqual(result, { deferred: true });
  assert.equal(closes, 0);
  assert.equal(cdp.disconnects, 1);
});

test('Given only the home tab and internal targets, when idle-closing, then Chrome is closed gracefully once', async (t) => {
  const profile = await isolatedProfile(t);
  const cdp = fakeCdp(['https://claude.ai/artifacts/design', 'about:blank', 'chrome://omnibox-popup.top-chrome/']);
  const calls = [];
  const result = await asSub(() => closeIdleChrome({ ...cdp, closeChromeImpl: async (_browser, options) => { calls.push(options.profile); } }));
  assert.deepEqual(result, { closed: true });
  assert.deepEqual(calls, [profile]);
});

test('Given Chrome already down, when idle-closing, then nothing is attached', async (t) => {
  await isolatedProfile(t);
  const cdp = fakeCdp([]);
  const result = await asSub(() => closeIdleChrome({ ...cdp, fetchImpl: async () => { throw new Error('ECONNREFUSED'); } }));
  assert.deepEqual(result, { closed: false });
  assert.equal(cdp.connects, 0);
});

test('Given an idle close in progress, when a tool needs the session, then ensureSession waits before attaching', async (t) => {
  await isolatedProfile(t);
  const timers = clock();
  const gate = deferred();
  startIdleClose({ close: () => gate.promise, accounts: ['main'], ms: 500, ...timers });
  timers.run();
  const order = [];
  const page = { url: () => 'https://claude.ai/artifacts/design', isClosed: () => false, evaluate: async (fn) => typeof fn === 'string' ? 'org-1' : { status: 200, json: {} } };
  const browser = { contexts: () => [{ pages: () => [page] }], once: () => {}, isConnected: () => true };
  const pending = ensureSession({
    force: true,
    fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    connect: async () => { order.push('attach'); return browser; },
  });
  await flush();
  order.push('close-done');
  gate.resolve({ closed: true });
  await pending;
  assert.deepEqual(order, ['close-done', 'attach']);
});
