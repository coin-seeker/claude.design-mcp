import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyChatTurn, chatIdle, findWorkspaceSessionId } from '../src/artifacts/chat-turn.mjs';
import { artifactsCheck } from '../src/artifacts/check.mjs';

const time = '2026-10-10T00:00:00Z';
const now = Date.parse(time);
const human = { index: 1, sender: 'human', content: [], created_at: time, updated_at: time };
const assistant = { index: 2, sender: 'assistant', content: [], stop_reason: 'end_turn', updated_at: time };
const idle = { worker_status: 'idle', status_bucket: 'review_ready', last_event_at: time };
const running = { ...idle, worker_status: 'running', status_bucket: 'working' };

for (const [label, patch, expected] of [
  ['running despite terminal reply', { session: running, messages: [human, assistant] }, { status: 'generating', lastMessageRole: 'assistant' }],
  ['idle completion despite stale action list', { session: { ...idle, requires_action_details_list: [{ type: 'permission' }] }, messages: [human, assistant] }, { status: 'done', lastMessageRole: 'assistant' }],
  ['idle unchanged output', { session: idle, messages: [human, assistant], signature: 'old' }, { status: 'no_output', lastMessageRole: 'assistant' }],
  ['idle refusal', { session: idle, messages: [human, { ...assistant, stop_reason: 'refusal' }] }, { status: 'interrupted', problem: 'result_refusal', lastMessageRole: 'assistant' }],
  ['connected working session silent for 16 minutes', { session: { ...running, connection_status: 'connected', last_event_at: new Date(now - 960_000).toISOString() }, messages: [{ ...human, created_at: new Date(now - 960_000).toISOString() }] }, { status: 'generating', lastMessageRole: 'user' }],
  ['running stale event despite fresh message', { session: { ...running, last_event_at: new Date(now - 600_001).toISOString() }, messages: [{ ...human, created_at: new Date(now - 600_001).toISOString() }] }, { status: 'stalled', lastMessageRole: 'user' }],
  ['new prompt while running session still has the previous turn event', { session: { ...running, last_event_at: new Date(now - 1_200_000).toISOString() } }, { status: 'generating', lastMessageRole: 'user' }],
  ['running fresh event despite old message', { session: running, messages: [{ ...human, updated_at: new Date(now - 1_800_001).toISOString() }] }, { status: 'generating', lastMessageRole: 'user' }],
  ['running requires action', { session: { ...running, requires_action_details_list: [{ type: 'permission', secret: 'omit' }] } }, { status: 'awaiting_input', requiresAction: [{ type: 'permission', fields: ['secret', 'type'] }], lastMessageRole: 'user' }],
  ['idle delayed reply within grace', { session: idle, now: now + 59_999 }, { status: 'generating', lastMessageRole: 'user' }],
  ['idle no reply at grace boundary', { session: idle, now: now + 60_000 }, { status: 'interrupted', problem: 'idle_without_result', lastMessageRole: 'user' }],
  ['new prompt while previous turn still idle', { session: { ...idle, last_event_at: new Date(now - 600_000).toISOString(), requires_action_details_list: [{ type: 'permission' }] } }, { status: 'generating', lastMessageRole: 'user' }],
  ['recent idle event with old prompt', { session: idle, messages: [{ ...human, created_at: new Date(now - 600_000).toISOString() }] }, { status: 'generating', lastMessageRole: 'user' }],
  ['session-free fallback after 11 minutes', { now: now + 660_000 }, { status: 'generating', lastMessageRole: 'user' }],
  ['session-free fallback after 31 minutes', { now: now + 1_860_000 }, { status: 'stalled', lastMessageRole: 'user' }],
]) test(`Given ${label}, when classifying Chat, then the current turn determines status`, () => {
  const input = { messages: [human], signature: 'new', submitSignature: 'old', now, ...patch }; // Given
  const result = classifyChatTurn(input); // When
  assert.deepEqual(result, expected); // Then
});

test('Given a session idle in an unfinished bucket, when testing Chat idle, then submission is gated', () => {
  const state = { ...idle, status_bucket: 'working' }; // Given
  const result = chatIdle([human, assistant], state); // When
  assert.equal(result, false); // Then
});

test('Given a running backing session and old terminal reply, when testing Chat idle, then submission is gated', () => {
  const messages = [human, assistant]; // Given
  const result = chatIdle(messages, running); // When
  assert.equal(result, false); // Then
});

test('Given review_ready session without REST reply, when testing Chat idle, then worker completion is authoritative', () => {
  const messages = [human]; // Given
  const result = chatIdle(messages, idle); // When
  assert.equal(result, true); // Then
});

test('Given workspace match on page two, when discovering, then bounded paging returns its id', async () => {
  const paths = [];
  const deps = { designApiRequest: async (_scope, method, path) => {
    assert.equal(method, 'GET'); paths.push(path);
    // Real response shape (measured 2026-10-10): { data: [...] }.
    return { data: paths.length === 1 ? Array.from({ length: 50 }, (_, i) => ({ uuid: `other-${i}` }))
      : [{ uuid: 'chat', workspace_session_id: 'cse_found', live_status: 'running', needs_input: false }] };
  } }; // Given
  const result = await findWorkspaceSessionId({ org: 'org +/' }, 'chat', deps); // When
  assert.equal(result, 'cse_found'); // Then
  assert.deepEqual(paths, [0, 50].map((offset) => `/api/organizations/org%20%2B%2F/chat_conversations_v2?limit=50&offset=${offset}&archived=false&consistency=strong`));
});

test('Given no matching conversation, when discovering, then four full pages return null', async () => {
  let calls = 0;
  const deps = { designApiRequest: async () => { calls++; return Array.from({ length: 50 }, () => ({ uuid: 'other' })); } }; // Given
  const result = await findWorkspaceSessionId({ org: 'org' }, 'chat', deps); // When
  assert.equal(result, null); // Then
  assert.equal(calls, 4);
});

test('Given a short page without a match, when discovering, then scan stops immediately', async () => {
  let calls = 0;
  const deps = { designApiRequest: async () => { calls++; return []; } }; // Given
  const result = await findWorkspaceSessionId({ org: 'org' }, 'chat', deps); // When
  assert.equal(result, null); // Then
  assert.equal(calls, 1);
});

test('Given conversation without workspace id, when discovering, then it returns null', async () => {
  const deps = { designApiRequest: async () => [{ uuid: 'chat', workspace_session_id: null }] }; // Given
  const result = await findWorkspaceSessionId({ org: 'org' }, 'chat', deps); // When
  assert.equal(result, null); // Then
});

test('Given actual request adapter with fake fetch, when discovering, then auth stays credentials-only', async (t) => {
  const previous = globalThis.fetch; t.after(() => { globalThis.fetch = previous; });
  let request;
  globalThis.fetch = async (url, options) => { request = { url, options }; return Response.json([{ uuid: 'chat', workspace_session_id: 'cse_found' }]); };
  const scoped = { org: 'org', page: { evaluate: (fn, args) => fn(args) } }; // Given
  const result = await findWorkspaceSessionId(scoped, 'chat'); // When
  assert.equal(result, 'cse_found'); // Then
  assert.equal(request.url, 'https://claude.ai/api/organizations/org/chat_conversations_v2?limit=50&offset=0&archived=false&consistency=strong');
  assert.deepEqual(request.options.headers, {});
  assert.equal(request.options.credentials, 'include');
});

const activeChat = { uuid: 'chat', workspace_session_id: 'cse_found', live_status: 'running' };
for (const [label, cached, entry, expected] of [
  ['fresh discovery', false, activeChat, 'generating'],
  ['cached workspace', true, activeChat, 'generating'],
  ['another workspace', true, { ...activeChat, workspace_session_id: 'other' }, 'stalled'],
  ['another conversation', true, { ...activeChat, uuid: 'other' }, 'stalled'],
  ['inactive chat', true, { ...activeChat, live_status: 'idle' }, 'stalled'],
  ['lookup failure', true, null, 'stalled'],
]) test(`Connected Chat silent for 33 minutes with ${label} reports ${expected}`, async () => {
  let reads = 0;
  const deps = checkDeps({
    readIndex: () => ({ byArtifact: { id: { surface: 'chat', chatId: 'chat',
      workspaceSessionId: cached ? 'cse_found' : null } } }),
    readChatMessages: async () => [human], now: () => now + 33 * 60_000,
    ccrRequest: async () => ({ ...running, connection_status: 'connected' }),
    designApiRequest: async () => {
      reads++;
      if (!entry) throw new Error('unavailable');
      return { data: [entry] };
    },
  });
  const result = await artifactsCheck({ projectId: 'id' }, deps);
  assert.equal(result.status, expected);
  assert.equal(reads, 1);
});

function checkDeps(patch = {}) {
  return {
    ensureSession: async () => ({ org: 'org' }), withRpcPage: async (_session, fn) => fn({}),
    readIndex: () => ({ byArtifact: { id: { surface: 'chat', chatId: 'chat', lastSubmitSignature: 'old' } } }),
    readChatMessages: async () => [human, assistant],
    readManifest: async () => ({ files: [], updatedAt: time }), signature: () => 'new', now: () => now,
    designApiRequest: async () => [{ uuid: 'chat', workspace_session_id: 'cse_found' }],
    updateEntry: () => {}, ccrRequest: async () => running, ...patch,
  };
}

test('Given uncached Chat workspace, when checking, then it is cached and CCR overrides stale terminal messages', async () => {
  const patches = [], paths = [];
  const deps = checkDeps({ updateEntry: (id, patch) => patches.push([id, patch]),
    ccrRequest: async (_scope, path) => { paths.push(path); return running; } }); // Given
  const result = await artifactsCheck({ projectId: 'id' }, deps); // When
  assert.equal(result.status, 'generating'); // Then
  assert.deepEqual(patches, [['id', { workspaceSessionId: 'cse_found' }]]);
  assert.deepEqual(paths, ['/v1/code/sessions/cse_found']);
  assert.deepEqual(Object.keys(result).sort(), ['answeredQuestions', 'backend', 'checkPath', 'fileCount', 'files', 'lastMessageRole', 'progress', 'projectId', 'remoteUpdatedAt', 'signature', 'status'].sort());
});

test('Given cached workspace, when checking, then conversation discovery is skipped', async () => {
  const deps = checkDeps({ readIndex: () => ({ byArtifact: { id: { surface: 'chat', chatId: 'chat', workspaceSessionId: 'cse_cached' } } }),
    designApiRequest: async () => assert.fail('unexpected discovery'), ccrRequest: async (_scope, path) => {
      assert.equal(path, '/v1/code/sessions/cse_cached'); return running;
    } }); // Given
  const result = await artifactsCheck({ projectId: 'id' }, deps); // When
  assert.equal(result.status, 'generating'); // Then
});

for (const [label, patch] of [
  ['lookup failure', { designApiRequest: async () => { throw new Error('lookup failed'); } }],
  ['malformed list', { designApiRequest: async () => ({ invalid: true }) }],
  ['cache write failure', { updateEntry: () => { throw new Error('write failed'); } }],
  ['CCR failure', { ccrRequest: async () => { throw new Error('CCR failed'); } }],
  ['no stub and no browser adapter', { designApiRequest: undefined }],
  ['no workspace match', { designApiRequest: async () => [] }],
]) test(`Given ${label}, when checking Chat, then existing message fallback finishes without throwing`, async () => {
  const deps = checkDeps(patch); // Given
  const result = await artifactsCheck({ projectId: 'id' }, deps); // When
  assert.equal(result.status, 'done'); // Then
});
