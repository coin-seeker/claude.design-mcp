import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactsCheck } from '../src/artifacts/check.mjs';
import { EMPTY_SIGNATURE } from '../src/artifacts/turn.mjs';

const at = '2026-10-09T14:00:00Z';
const file = { path: 'project/main.html', size: 1, sha256: 'hash' };

function fixture({ doneAt = Infinity, entry = {}, signature = 'new', controller, checkMs = 0 } = {}) {
  let now = Date.parse(at);
  let checks = 0;
  const delays = [];
  const deps = {
    ensureSession: async () => ({ org: 'test', page: {} }),
    withRpcPage: async (session, fn) => fn(session.page),
    resolveSessionId: async () => 'cse_test',
    readIndex: () => ({ byArtifact: { id: entry } }),
    ccrRequest: async () => {
      now += checkMs;
      return ++checks >= doneAt
        ? { worker_status: 'idle', status_bucket: 'completed', last_event_at: at }
        : { worker_status: 'running', status_bucket: 'working', last_event_at: at };
    },
    readTurnEvents: async () => [
      { sequence_num: '2', payload: { type: 'result', subtype: 'success', num_turns: 1 } },
      { sequence_num: '1', payload: { type: 'user', message: { content: 'make a card' } } },
    ],
    readManifest: async () => ({ updatedAt: at, files: [file, { path: 'artifact-type/runtime.js' }] }),
    signature: () => signature,
    now: () => now,
    signal: controller?.signal,
    delay: async (ms, _value, options) => {
      delays.push(ms);
      if (delays.length === 2) controller?.abort();
      options?.signal.throwIfAborted();
      now += ms;
    },
  };
  return { deps, delays, checks: () => checks };
}

test('wait stops on the first completed turn', async () => {
  const { deps, delays } = fixture({ doneAt: 3 });
  const result = await artifactsCheck({ projectId: 'id', waitSec: 60 }, deps);
  assert.equal(result.status, 'done');
  assert.equal(result.waitedSec, 30);
  assert.deepEqual(delays, [15000, 15000]);
});

test('wait is capped at four minutes for a running worker', async () => {
  const { deps, delays } = fixture();
  const result = await artifactsCheck({ projectId: 'id', waitSec: 999 }, deps);
  assert.equal(result.waitedSec, 240);
  assert.equal(delays.reduce((sum, ms) => sum + ms, 0), 240000);
});

test('check time reduces the final delay but is not counted as sleep', async () => {
  const { deps, delays } = fixture({ checkMs: 1000 });
  const result = await artifactsCheck({ projectId: 'id', waitSec: 20 }, deps);
  assert.deepEqual(delays, [15000, 3000]);
  assert.equal(result.waitedSec, 18);
});

test('an already completed turn returns immediately', async () => {
  const { deps, delays } = fixture({ doneAt: 1, checkMs: 2000 });
  const result = await artifactsCheck({ projectId: 'id', waitSec: 60 }, deps);
  assert.equal(result.status, 'done');
  assert.equal(result.waitedSec, 0);
  assert.deepEqual(delays, []);
});

test('abort during a delay returns the last check and counts only completed delays', async () => {
  const { deps, checks } = fixture({ controller: new AbortController() });
  const result = await artifactsCheck({ projectId: 'id', waitSec: 60 }, deps);
  assert.equal(result.status, 'generating');
  assert.equal(result.waitedSec, 15);
  assert.equal(checks(), 2);
});

test('omitting files retains both project-only counts', async () => {
  const { deps } = fixture();
  const result = await artifactsCheck({ projectId: 'id', includeFiles: false }, deps);
  assert.equal(Object.hasOwn(result, 'files'), false);
  assert.equal(result.fileCount, 1);
  assert.equal(result.progress.fileCount, 1);
});

for (const [signature, lastSubmitSignature, submittedAt, changedFromSubmit, elapsedSec] of [
  ['new', null, 'invalid', null, null],
  ['new', 'old', '2026-10-09T13:59:18Z', true, 42],
  ['new', 'new', '2026-10-09T14:01:00Z', false, 0],
  [EMPTY_SIGNATURE, 'old', undefined, false, null],
]) test(`progress compares ${signature} against ${lastSubmitSignature} and measures submission age`, async () => {
  const { deps } = fixture({ signature, entry: { lastSubmitSignature, submittedAt } });
  const result = await artifactsCheck({ projectId: 'id' }, deps);
  assert.deepEqual(result.progress, { workerStatus: 'running', statusBucket: 'working', lastEventAt: at,
    changedFromSubmit, elapsedSec, fileCount: 1 });
});

test('chat progress uses the backing workspace worker', async () => {
  const { deps } = fixture({ entry: { surface: 'chat', chatId: 'chat', workspaceSessionId: 'cse_test' } });
  deps.readChatMessages = async () => [{ sender: 'human', index: 1, updated_at: at, content: [] }];
  const result = await artifactsCheck({ projectId: 'id' }, deps);
  assert.equal(result.progress.workerStatus, 'running');
});

test('default check returns files without waiting or reporting waitedSec', async () => {
  const { deps, checks } = fixture();
  const result = await artifactsCheck({ projectId: 'id' }, deps);
  assert.deepEqual(result.files, [{ ...file, path: 'main.html' }]);
  assert.equal(Object.hasOwn(result, 'waitedSec'), false);
  assert.equal(checks(), 1);
});
