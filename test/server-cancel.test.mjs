import assert from 'node:assert/strict';
import test from 'node:test';
import { handle } from '../src/server.mjs';

function fixture(check) {
  const sent = [];
  const records = [];
  const deps = {
    IMPL: { design_check: check },
    resolveAccountFor: () => 'main',
    snapshotForToolCall: () => null,
    recordToolCall: (record) => records.push(record),
    send: (message) => sent.push(message),
  };
  return { sent, records, deps };
}

test('cancelling a pending check shortens the wait but still replies and records once', async () => {
  // Given
  let aborted;
  const { sent, records, deps } = fixture(async (_args, { signal }) => {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2000);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
    });
    aborted = signal.aborted;
    return { status: 'generating' };
  });
  const start = performance.now();
  const pending = handle({ id: 7, method: 'tools/call', params: { name: 'design_check' } }, deps);

  // When
  await handle({ method: 'notifications/cancelled', params: { requestId: 7 } }, deps);
  await pending;

  // Then
  assert.ok(performance.now() - start < 1000);
  assert.equal(aborted, true);
  assert.deepEqual(sent.map(({ id }) => id), [7]);
  assert.deepEqual(JSON.parse(sent[0].result.content[0].text), { status: 'generating' });
  assert.equal(records.length, 1);
});

test('a normal check gets a live signal and replies once', async () => {
  let observed;
  const { sent, deps } = fixture(async (_args, { signal }) => {
    observed = signal;
    return { status: 'done' };
  }); // Given
  await handle({ id: 8, method: 'tools/call', params: { name: 'design_check' } }, deps); // When
  assert.deepEqual(sent.map(({ id }) => id), [8]); // Then
  assert.equal(observed.aborted, false);
});

test('cancelling an unknown request sends nothing', async () => {
  const { sent, deps } = fixture(); // Given
  await handle({ method: 'notifications/cancelled', params: { requestId: 99 } }, deps); // When
  assert.deepEqual(sent, []); // Then
});

test('initialize advertises server version 0.25.1', async () => {
  const { sent, deps } = fixture(); // Given
  await handle({ id: 1, method: 'initialize' }, deps); // When
  assert.equal(sent[0].result.serverInfo.version, '0.25.1'); // Then
});
