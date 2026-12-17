import test from 'node:test';
import assert from 'node:assert/strict';
import * as generation from '../src/artifacts/generation-wait.mjs';
import { currentAccount, withAccount } from '../src/accounts.mjs';

function fixture(patch = {}) {
  const checks = [], delays = [], begins = [], ends = [], logs = [], recounts = [];
  const deps = {
    now: () => 0,
    delay: async (ms) => { delays.push(ms); },
    artifactsCheck: async (...args) => { checks.push(args); return { status: checks.length < 3 ? 'generating' : 'done' }; },
    beginActivity: (account) => { begins.push(account); },
    endActivity: (account) => { ends.push(account); },
    scheduleRecount: (account) => { recounts.push(account); },
    logEvent: (event, fields) => { logs.push({ event, ...fields }); },
    ...patch,
  };
  return { deps, checks, delays, begins, ends, logs, recounts };
}

test('Given a generating artifact, when monitoring until done, then shared checks run every 30s and activity ends once', async () => {
  const f = fixture(); // Given
  await generation.monitorUntilSettled('monitor-done', f.deps); // When
  assert.deepEqual(f.checks, Array.from({ length: 3 }, () => [{ projectId: 'monitor-done' }])); // Then
  assert.deepEqual(f.delays, [30_000, 30_000]);
  assert.deepEqual(f.recounts, ['main']);
  assert.deepEqual(f.begins, ['main']);
  assert.deepEqual(f.ends, ['main']);
  assert.deepEqual(f.logs, [
    { event: 'artifacts.monitor_start', projectId: 'monitor-done', account: 'main', intervalMs: 30_000 },
    { event: 'artifacts.monitor_complete', projectId: 'monitor-done', status: 'done' },
  ]);
});

test('Given a sub account, when monitoring outside its caller context, then every poll retains the captured account', async () => {
  const accounts = [];
  const f = fixture({ artifactsCheck: async () => { accounts.push(currentAccount()); return { status: accounts.length === 1 ? 'generating' : 'done' }; } }); // Given
  const completion = withAccount('sub', () => generation.monitorUntilSettled('monitor-sub', f.deps)); // When
  await completion;
  assert.deepEqual(accounts, ['sub', 'sub']); // Then
  assert.deepEqual(f.recounts, ['sub']);
  assert.deepEqual(f.begins, ['sub']);
  assert.deepEqual(f.ends, ['sub']);
});

test('Given a failed first poll, when monitoring retries, then failure is logged and completion never rejects', async () => {
  let checks = 0;
  const f = fixture({ artifactsCheck: async () => { if (checks++ === 0) throw new Error('temporary failure'); return { status: 'done' }; } }); // Given
  await assert.doesNotReject(generation.monitorUntilSettled('monitor-retry', f.deps)); // When
  assert.equal(checks, 2); // Then
  assert.deepEqual(f.recounts, ['main']);
  assert.deepEqual(f.logs.filter(({ event }) => event === 'artifacts.monitor_poll_failed'), [
    { event: 'artifacts.monitor_poll_failed', projectId: 'monitor-retry', error: 'temporary failure' },
  ]);
  assert.deepEqual(f.ends, ['main']);
});

test('Given an expired lease, when a poll is still generating, then monitoring times out and activity ends once', async () => {
  let time = 0;
  const f = fixture({ now: () => time, leaseMs: 10, artifactsCheck: async () => { time = 11; return { status: 'generating' }; } }); // Given
  await generation.monitorUntilSettled('monitor-timeout', f.deps); // When
  assert.deepEqual(f.logs.at(-1), { event: 'artifacts.monitor_timeout', projectId: 'monitor-timeout' }); // Then
  assert.deepEqual(f.delays, []);
  assert.deepEqual(f.recounts, []);
  assert.deepEqual(f.ends, ['main']);
});

test('Given an active project monitor, when starting it again, then the existing loop is reused and its lease extends', async () => {
  let time = 0, checks = 0;
  const gate = Promise.withResolvers();
  const polling = Promise.withResolvers();
  const f = fixture({ now: () => time, leaseMs: 10, artifactsCheck: async () => {
    checks++;
    if (checks === 1) { polling.resolve(); await gate.promise; return { status: 'generating' }; }
    return { status: 'done' };
  } }); // Given
  const first = generation.monitorUntilSettled('monitor-dedupe', f.deps);
  await polling.promise;
  time = 9;
  const second = generation.monitorUntilSettled('monitor-dedupe', f.deps); // When
  time = 11;
  gate.resolve();
  await first;
  assert.equal(first, second); // Then
  assert.equal(checks, 2);
  assert.deepEqual(f.delays, [30_000]);
  assert.deepEqual(f.begins, ['main']);
  assert.deepEqual(f.ends, ['main']);
  assert.equal(f.logs.at(-1).event, 'artifacts.monitor_complete');
});
