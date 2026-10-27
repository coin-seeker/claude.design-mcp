import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDesignLocation, artifactIdFromUrl } from '../src/artifacts/surface.mjs';
import { openNewDesign, openNewDesignSystem, openDesignSystemChat, openDesignSession } from '../src/artifacts/composer.mjs';
import { classifyChatTurn, readChatMessages, chatIdle, chatLastMessageRole } from '../src/artifacts/chat-turn.mjs';
import { EMPTY_SIGNATURE } from '../src/artifacts/turn.mjs';
import { confirmSubmitted } from '../src/artifacts/generation-wait.mjs';

const ID = '11111111-1111-1111-1111-111111111111';
const CHAT = '22222222-2222-2222-2222-222222222222';
const time = '2026-10-10T00:00:00Z';
const prep = { index: 0, sender: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'prep' }], updated_at: time };
const human = { index: 1, sender: 'human', stop_reason: null, content: [{ type: 'text' }], updated_at: time };
const assistant = (stop_reason) => ({ index: 2, sender: 'assistant', stop_reason, content: [{ type: 'text' }], updated_at: time });

for (const [surface, path, sessionId, chatId] of [['cowork', 'cowork/cse_test', 'cse_test', null], ['chat', `chat/${CHAT}`, null, CHAT]]) {
  const expected = { surface, sessionId, chatId, projectId: ID };
  test(`Given ${surface} URL with extra query fields, when parsing, then its artifact and conversation are detected`, () => {
    const url = `https://claude.ai/${path}?other=1&artifact=${ID}`; // Given
    const result = parseDesignLocation(url); // When
    assert.deepEqual(result, expected); // Then
  });
  for (const open of [openNewDesign, openNewDesignSystem, openDesignSystemChat]) test(`Given ${surface} navigation, when ${open.name} opens, then both URL forms are accepted`, async () => {
    let url = 'https://claude.ai/artifacts/design';
    const page = { goto: async (value) => { url = value; }, url: () => url,
      evaluate: async () => { url = `https://claude.ai/${path}?artifact=${ID}`; return true; } }; // Given
    const result = await open(page, ID); // When
    assert.deepEqual(result, expected); // Then
  });
  test(`Given ${surface} identity, when opening a design session, then navigation and returned identity agree`, async () => {
    let url;
    const page = { goto: async (value) => { url = value; }, url: () => url, evaluate: async () => true }; // Given
    const result = await openDesignSession(page, surface === 'chat' ? expected : sessionId, ID); // When
    assert.deepEqual(result, expected); // Then
    assert.equal(url, `https://claude.ai/${path}?artifact=${ID}`);
  });
}

test('Given an incomplete session path, when parsing cleanup identity, then artifact id survives but full location is unavailable', () => {
  const url = `https://claude.ai/chat/?artifact=${ID}`; // Given
  assert.equal(parseDesignLocation(url), null); // When / Then
  assert.equal(artifactIdFromUrl(url), ID);
  assert.equal(artifactIdFromUrl(`https://other.example/chat/${CHAT}?artifact=${ID}`), null);
});

for (const [label, messages, signature, baseline, status, role, problem] of [
  ['human only running', [prep, human], 'new', 'old', 'generating', 'user'],
  ['streaming running', [prep, human, assistant(null)], 'new', 'old', 'generating', 'assistant'],
  ['tool_use running', [prep, human, assistant('tool_use')], 'new', 'old', 'generating', 'assistant'],
  ['end_turn done', [assistant('end_turn'), human, prep], 'new', 'old', 'done', 'assistant'],
  ['stop_sequence done', [prep, human, assistant('stop_sequence')], 'new', 'old', 'done', 'assistant'],
  ['no_output', [prep, human, assistant('end_turn')], 'same', 'same', 'no_output', 'assistant'],
  ['empty output', [prep, human, assistant('end_turn')], EMPTY_SIGNATURE, 'old', 'no_output', 'assistant'],
  ['max_tokens', [prep, human, assistant('max_tokens')], 'new', 'old', 'interrupted', 'assistant', 'result_max_tokens'],
  ['refusal', [prep, human, assistant('refusal')], 'new', 'old', 'interrupted', 'assistant', 'result_refusal'],
  ['prep ignored', [prep], 'new', 'old', 'stalled', null],
]) test(`Given ${label}, when classifying chat, then status and dashboard role follow the latest human turn`, () => {
  const input = { messages, signature, submitSignature: baseline, now: Date.parse(time), stallMs: 100 }; // Given
  const result = classifyChatTurn(input); // When
  assert.deepEqual(result, { lastMessageRole: role, status, ...(problem ? { problem } : {}) }); // Then
  assert.equal(Object.hasOwn(result, 'costUsd'), false);
});

test('Given old completion before a new human, when classifying, then only the new turn can finish', () => {
  const messages = [human, assistant('end_turn'), { ...human, index: 3 }]; // Given
  const result = classifyChatTurn({ messages, signature: 'new', now: Date.parse(time) }); // When
  assert.deepEqual(result, { status: 'generating', lastMessageRole: 'user' }); // Then
  assert.equal(chatIdle(messages), false);
});

test('Given stale newest message, when classifying, then chat stalls after the configured threshold', () => {
  const result = classifyChatTurn({ messages: [human], signature: 'new', now: Date.parse(time) + 101, stallMs: 100 }); // When
  assert.deepEqual(result, { status: 'stalled', lastMessageRole: 'user' }); // Then
});

test('Given a prep message newer than a terminal one, when testing idle, then the newest assistant must be terminal', () => {
  const messages = [human, assistant('end_turn'), { ...prep, index: 3 }]; // Given
  assert.equal(chatIdle(messages), false); // When / Then
  assert.equal(chatIdle([prep]), true);
  assert.equal(chatLastMessageRole([prep, human]), 'user');
});

test('Given chat API response, when reading messages, then auth is credentials-only with the measured endpoint', async (t) => {
  const previous = globalThis.fetch; t.after(() => { globalThis.fetch = previous; });
  let request;
  globalThis.fetch = async (url, options) => { request = { url, options }; return Response.json({ chat_messages: [human] }); };
  const scoped = { org: 'org', page: { evaluate: (fn, args) => fn(args) } }; // Given
  const result = await readChatMessages(scoped, CHAT); // When
  assert.deepEqual(result, [human]); // Then
  assert.equal(request.url, `https://claude.ai/api/organizations/org/chat_conversations/${CHAT}?tree=True&rendering_mode=messages&render_all_tools=true`);
  assert.deepEqual(request.options.headers, {});
  assert.equal(request.options.credentials, 'include');
});

test('Given extra prep messages but no new human, when confirming chat submission, then confirmation times out', async () => {
  let now = 0;
  const deps = { readChatMessages: async () => [prep, { ...prep, index: 1 }], now: () => now++, timeoutMs: 2, delay: async () => {},
    ccrRequest: async () => assert.fail('Cowork called') }; // Given
  await assert.rejects(confirmSubmitted({}, { surface: 'chat', chatId: CHAT }, 0, deps), /submit was not confirmed/); // When / Then
});

test('Given increased human-message count, when confirming chat submission, then it succeeds without CCR requests', async () => {
  const deps = { readChatMessages: async () => [prep, human, { ...human, index: 3 }],
    ccrRequest: async () => assert.fail('Cowork called'), delay: async () => assert.fail('should confirm immediately') }; // Given
  await confirmSubmitted({}, { surface: 'chat', chatId: CHAT }, 1, deps); // When / Then
});

// Live QA 2026-10-10: theddari DS sync turn ran 10m14s with no assistant message visible until end_turn; the old 10-minute
// threshold reported "stalled". The chat default must tolerate that.
test('Given a prompt 11 minutes old with no reply yet, when classifying with defaults, then chat is still generating', () => {
  const result = classifyChatTurn({ messages: [human], signature: 'new', now: Date.parse(time) + 11 * 60_000 });
  assert.equal(result.status, 'generating');
});
test('Given a prompt 31 minutes old with no reply, when classifying with defaults, then chat stalls', () => {
  const result = classifyChatTurn({ messages: [human], signature: 'new', now: Date.parse(time) + 31 * 60_000 });
  assert.equal(result.status, 'stalled');
});
