import test from 'node:test';
import assert from 'node:assert/strict';
import * as turn from '../src/artifacts/turn.mjs';
import { artifactsCheck } from '../src/artifacts/check.mjs';
import { ArtifactsHttpError } from '../src/artifacts/api.mjs';

const prompt = (seq) => ({ sequence_num: String(seq), payload: { type: 'user', message: { content: 'make a card' } } });
const result = (seq, cost = 2) => ({ sequence_num: String(seq), payload: { type: 'result', subtype: 'success', num_turns: 1, total_cost_usd: cost } });
const assistant = (seq) => ({ sequence_num: String(seq), payload: { type: 'assistant' } });
const state = { worker_status: 'idle', status_bucket: 'completed', last_event_at: '2026-10-09T14:00:00Z' };

function pageReader(pages) {
  const paths = [];
  return { paths, ccrRequest: async (_scope, path) => {
    paths.push(path);
    assert.ok(paths.length <= pages.length, 'unexpected extra page');
    return pages[paths.length - 1];
  } };
}

function checkDeps(patch = {}) {
  const paths = [];
  const delays = [];
  let turnReads = 0;
  let allReads = 0;
  const deps = {
    ensureSession: async () => ({ org: 'test', page: {} }),
    withRpcPage: async (session, fn) => fn(session.page),
    resolveSessionId: async () => 'cse_test',
    readIndex: () => ({ byArtifact: {} }),
    ccrRequest: async (_scope, path) => { paths.push(path); return state; },
    readTurnEvents: async () => { turnReads++; return [result(20), prompt(10), result(9, 1)]; },
    readAllEvents: async () => { allReads++; return [result(20), prompt(10)]; },
    readManifest: async () => ({ updatedAt: state.last_event_at, files: [{ path: 'project/main.html', size: 1, sha256: 'hash' }] }),
    signature: () => 'changed',
    now: () => Date.parse(state.last_event_at),
    delay: async (ms) => { delays.push(ms); },
    ...patch,
  };
  return { deps, paths, delays, reads: () => ({ turnReads, allReads }) };
}

test('(a) Given descending pages, when latest prompt and earlier cost arrive, then reading stops after two requests', async () => {
  const reader = pageReader([
    { data: Array.from({ length: 100 }, (_, i) => assistant(300 - i)), next_cursor: 'older +/1' },
    { data: [result(180), prompt(150), result(120, 1)], next_cursor: 'unused' },
  ]); // Given
  const events = await turn.readTurnEvents({}, 'cse/test', reader); // When
  assert.equal(events.length, 103); // Then
  assert.deepEqual(reader.paths, ['/v1/code/sessions/cse%2Ftest/events?limit=100', '/v1/code/sessions/cse%2Ftest/events?limit=100&cursor=older%20%2B%2F1']);
});

test('(b) Given a prompt without an earlier numeric cost, when reading, then all pages are read', async () => {
  const reader = pageReader([
    { data: [result(30), prompt(20)], next_cursor: 'two' },
    { data: [result(19, '1')], next_cursor: 'three' },
    { data: [assistant(18)], next_cursor: null },
  ]); // Given
  const events = await turn.readTurnEvents({}, 'cse_test', reader); // When
  assert.equal(reader.paths.length, 3); // Then
  assert.equal(events.length, 4);
});

test('(c) Given an ascending page, when prompt and earlier cost are present, then fallback keeps reading all pages', async () => {
  const reader = pageReader([
    { data: [assistant(31), assistant(32)], next_cursor: 'two' },
    { data: [result(30), prompt(20), result(19)], next_cursor: 'three' },
    { data: [assistant(18)], next_cursor: null },
  ]); // Given
  const events = await turn.readTurnEvents({}, 'cse_test', reader); // When
  assert.equal(reader.paths.length, 3); // Then
  assert.equal(events.length, 6);
});

test('(d) Given a repeated cursor, when reading events, then it rejects instead of looping', async () => {
  const reader = pageReader([{ data: [assistant(30)], next_cursor: 'same' }, { data: [assistant(29)], next_cursor: 'same' }]); // Given
  await assert.rejects(async () => turn.readTurnEvents({}, 'cse_test', reader), /Repeated Cowork events cursor: same/); // When / Then
});

test('(e) Given a running worker, when checking, then it generates without event requests', async () => {
  const fixture = checkDeps({ ccrRequest: async (_scope, path) => { fixture.paths.push(path); return { ...state, worker_status: 'running' }; } }); // Given
  const actual = await artifactsCheck({ projectId: 'id' }, fixture.deps); // When
  assert.equal(actual.status, 'generating'); // Then
  assert.deepEqual(fixture.reads(), { turnReads: 0, allReads: 0 });
  assert.equal(fixture.paths.filter((path) => path.includes('/events')).length, 0);
});

test('(f) Given required action, when checking, then it awaits input without event requests', async () => {
  const fixture = checkDeps({ ccrRequest: async (_scope, path) => { fixture.paths.push(path); return { ...state, requires_action_details_list: [{ type: 'permission' }] }; } }); // Given
  const actual = await artifactsCheck({ projectId: 'id' }, fixture.deps); // When
  assert.equal(actual.status, 'awaiting_input'); // Then
  assert.deepEqual(fixture.reads(), { turnReads: 0, allReads: 0 });
  assert.equal(fixture.paths.filter((path) => path.includes('/events')).length, 0);
});

test('(g) Given idle completed state, when checking, then it finishes using only the turn reader', async () => {
  const fixture = checkDeps(); // Given
  const actual = await artifactsCheck({ projectId: 'id' }, fixture.deps); // When
  assert.equal(actual.status, 'done'); // Then
  assert.deepEqual(fixture.reads(), { turnReads: 1, allReads: 0 });
  assert.equal(actual.costUsd, 1);
});

test('(h) Given one locator timeout, when checking, then it retries after 2000ms and returns the result', async () => {
  let attempts = 0;
  const fixture = checkDeps({ ensureSession: async () => {
    if (++attempts === 1) throw new Error('locator: Timeout 30000ms exceeded');
    return { org: 'test', page: {} };
  } }); // Given
  const actual = await artifactsCheck({ projectId: 'id' }, fixture.deps); // When
  assert.equal(actual.status, 'done'); // Then
  assert.equal(attempts, 2);
  assert.deepEqual(fixture.delays, [2000]);
});

test('(i) Given an HTTP error containing timeout text, when checking, then it rejects after one attempt', async () => {
  let attempts = 0;
  const error = new ArtifactsHttpError(504, '/test', 'signal timed out');
  const fixture = checkDeps({ ensureSession: async () => { attempts++; throw error; } }); // Given
  await assert.rejects(artifactsCheck({ projectId: 'id' }, fixture.deps), (actual) => actual === error); // When / Then
  assert.equal(attempts, 1);
  assert.deepEqual(fixture.delays, []);
});

test('(j) Given two timeouts, when checking, then the second error is rethrown after two attempts', async () => {
  let attempts = 0;
  const errors = [new Error('TimeoutError'), new Error('signal timed out')];
  const fixture = checkDeps({ ensureSession: async () => { throw errors[attempts++]; } }); // Given
  await assert.rejects(artifactsCheck({ projectId: 'id' }, fixture.deps), (actual) => actual === errors[1]); // When / Then
  assert.equal(attempts, 2);
  assert.deepEqual(fixture.delays, [2000]);
});
