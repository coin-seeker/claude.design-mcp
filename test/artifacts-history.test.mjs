import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { artifactsHistory } from '../src/artifacts/history-tool.mjs';
import { STANDALONE_IMPL, buildTools, ARTIFACTS_IMPL } from '../src/tools.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/artifacts/events-done.json', import.meta.url)));
const base = {
  ensureSession: async () => ({ org: 'fixture' }),
  withRpcPage: async (_session, fn) => fn({}),
  readIndex: () => ({ byArtifact: {} }),
  resolveSessionId: async () => 'cse_fixture',
};
const prompt = (sequence_num, text, extra = {}) => ({ sequence_num: String(sequence_num), payload: { type: 'user', message: { content: text }, ...extra } });
const result = (sequence_num, total, extra = {}) => ({ sequence_num: String(sequence_num), payload: { type: 'result', subtype: 'success', num_turns: 3, total_cost_usd: total, ...extra } });
const history = (events) => artifactsHistory({ projectId: 'id' }, { ...base, readAllEvents: async () => events });

test('Given fixture and another prompt, when reading history, then costs are turn deltas and synthetic events are excluded', async () => {
  const events = [...fixture.data, prompt(73, '<local-command-stdout>ignored'), prompt(74, 'next'), result(75, 0.8)];
  const actual = await history(events);
  assert.equal(actual.turns.length, 2);
  assert.equal(actual.turns[0].text, fixture.data.find((event) => event.sequence_num === '24').payload.message.content);
  assert.deepEqual(actual.turns[0].result, { status: 'success', costUsd: 0.48612279999999997, numTurns: 7 });
  assert.equal(actual.turns[1].result.costUsd, 0.8 - 0.48612279999999997);
  assert.equal(actual.turns[0].reply, fixture.data.find((event) => event.sequence_num === '55').payload.message.content[0].text);
});

test('Given a first prompt sent with attachments, when reading history, then its text blocks form the turn prompt', async () => {
  const attachment = prompt(1, [{ type: 'image', source: { type: 'file' } }, { type: 'text', text: 'make X' }], { file_attachments: [{ file_name: 'ref.png' }] });
  const actual = await history([attachment, result(2, 0.5)]);
  assert.equal(actual.turns.length, 1);
  assert.equal(actual.turns[0].text, 'make X');
  assert.equal(actual.turns[0].result.status, 'success');
});

test('Given routing prefixes, when reading history, then origins distinguish sync and edit from direct prompts', async () => {
  const texts = ['Sync the attached materialized design-system package. extra', 'Correct the previous sync. extra', 'Apply exactly these literal replacements to the project file x', 'direct'];
  const actual = await history(texts.map((text, index) => prompt(index, text)));
  assert.deepEqual(actual.turns.map((turn) => turn.origin), ['mcp-sync', 'mcp-sync', 'mcp-edit', 'unknown']);
});

// Read-only db283bb3 probe 2026-10-10: user payload.server_received_wall_ms=1791566308550;
// event.created_at also exists; result payload has no server_received_wall_ms.
test('Given timestamps and missing metadata, when reading history, then received milliseconds precede created_at and absence stays null', async () => {
  const events = [
    { ...prompt(1, 'a', { server_received_wall_ms: 1791583200000 }), created_at: '2020-01-01T00:00:00Z' },
    { ...prompt(2, 'b'), created_at: '2026-10-10T00:00:00Z' }, prompt(3, 'c'),
  ];
  const actual = await history(events);
  assert.deepEqual(actual.turns.map((turn) => turn.ts), ['2026-10-09T22:00:00.000Z', '2026-10-10T00:00:00Z', null]);
  assert.equal(actual.turns[2].result, null);
});

test('Given long content and tool-only assistant events, when reading history, then the last text survives with bounded lengths', async () => {
  const actual = await history([prompt(1, 'x'.repeat(8100)),
    { sequence_num: '2', payload: { type: 'assistant', message: { content: [{ type: 'text', text: 'y'.repeat(600) }] } } },
    { sequence_num: '3', payload: { type: 'assistant', message: { content: [{ type: 'tool_use' }] } } },
    result(4, 1, { is_error: true, subtype: 'error' })]);
  assert.equal(actual.turns[0].text.length, 8000);
  assert.equal(actual.turns[0].reply, 'y'.repeat(500));
  assert.equal(actual.turns[0].result.status, 'error');
});

test('Given result totals before a prompt and handshake-only turns, when reading history, then baselines are preserved without treating handshakes as completion', async () => {
  const actual = await history([result(1, 2), prompt(2, 'a'), result(3, 2, { num_turns: 0 }), result(4, 2.5), prompt(5, 'b'), result(6, 2.5, { num_turns: 0 })]);
  assert.equal(actual.turns[0].result.costUsd, 0.5);
  assert.equal(actual.turns[1].result, null);
});

test('Given chat index entry, when reading history, then human messages map to prompt turns without Cowork requests', async () => {
  const messages = [
    { index: 3, sender: 'assistant', content: [{ type: 'text', text: 'reply' }] },
    { index: 2, sender: 'human', created_at: '2026-10-10T00:00:00Z', content: [{ type: 'text', text: 'chat prompt' }] },
    { index: 1, sender: 'assistant', content: [{ type: 'text', text: 'prep' }] },
  ];
  const actual = await artifactsHistory({ projectId: 'id' }, { ...base,
    readIndex: () => ({ byArtifact: { id: { surface: 'chat', chatId: 'chat' } } }),
    resolveSessionId: async () => { throw new Error('no Cowork request'); },
    readChatMessages: async (_scope, id) => { assert.equal(id, 'chat'); return messages; },
  });
  assert.deepEqual(actual, { projectId: 'id', backend: 'artifacts', surface: 'chat', sessionId: null, chatId: 'chat', turns: [{ index: 0, ts: '2026-10-10T00:00:00Z', text: 'chat prompt', origin: 'unknown', reply: 'reply', result: null }] });
});

test('Given missing session, when reading history, then the artifact-specific error is returned', async () => {
  await assert.rejects(artifactsHistory({ projectId: 'missing' }, { ...base, resolveSessionId: async () => null }), /no Cowork session found for artifact missing/);
});

test('Given standalone backend, when calling history, then artifacts-only support is explicit', async () => {
  await assert.rejects(STANDALONE_IMPL.design_history({ projectId: 'id' }), /design_history requires the artifacts backend/);
});

test('Given tool discovery, when exposing history, then required projectId and implementations are available', () => {
  const tool = buildTools('artifacts').find((item) => item.name === 'design_history');
  assert.deepEqual(tool.inputSchema.required, ['projectId']);
  assert.equal(tool.inputSchema.properties.account.type, 'string');
  assert.equal(ARTIFACTS_IMPL.design_history, artifactsHistory);
});
