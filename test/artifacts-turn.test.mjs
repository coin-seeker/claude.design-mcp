import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyArtifactTurn, readAllEvents, isRealPrompt, promptText, EMPTY_SIGNATURE } from '../src/artifacts/turn.mjs';
import { artifactsCheck } from '../src/artifacts/check.mjs';

const session = JSON.parse(readFileSync(new URL('./fixtures/artifacts/session-done.json', import.meta.url), 'utf8'));
const events = JSON.parse(readFileSync(new URL('./fixtures/artifacts/events-done.json', import.meta.url), 'utf8')).data;
const now = Date.parse(session.last_event_at);
const signature = 'changed-signature';
const prompt = (seq) => ({ sequence_num: String(seq), payload: { type: 'user', message: { content: 'make a card' } } });
const result = (seq, patch = {}) => ({ sequence_num: String(seq), payload: { type: 'result', subtype: 'success', is_error: false, ...patch } });
const classify = (patch = {}) => classifyArtifactTurn({ session, events, signature, submitSignature: null, now, stallMs: 600_000, ...patch });

test('Given idle review_ready Cowork session, when classifying successful output, then it finishes', () => {
  const input = { session: { ...session, status_bucket: 'review_ready' } }; // Given
  const actual = classify(input); // When
  assert.equal(actual.status, 'done'); // Then
});

test('Given descending real fixtures, when classifying changed output, then latest result supplies completion and usage', () => {
  const actual = classify();
  assert.deepEqual(actual, { status: 'done', lastMessageRole: 'assistant', numTurns: 7, costUsd: 0.48612279999999997 });
});

test('Given successful output, when signature equals submission baseline, then it has no new output', () => {
  assert.equal(classify({ submitSignature: signature }).status, 'no_output');
});

test('Given successful turn, when no project files exist, then it has no output', () => {
  assert.equal(classify({ signature: EMPTY_SIGNATURE }).status, 'no_output');
});

test('Given older result at sequence 9, when a newer prompt at 10 is running, then old success cannot finish it', () => {
  const actual = classify({ session: { ...session, worker_status: 'running' }, events: [prompt(10), result(9)] });
  assert.deepEqual(actual, { status: 'generating', lastMessageRole: 'user' });
});

test('Given idle worker but incomplete bucket, when checking unfinished turn, then it is generating', () => {
  assert.equal(classify({ session: { ...session, status_bucket: 'running' }, events: [prompt(1)] }).status, 'generating');
});

test('Given stale running turn, when inactivity exceeds threshold, then it is stalled', () => {
  assert.equal(classify({ session: { ...session, worker_status: 'running' }, events: [prompt(1)], now: now + 600_001 }).status, 'stalled');
});

// Live 2026-10-27: an xhigh Cowork turn was silent for 15m31s while claude.ai reported it connected and working.
test('Given a connected working session silent for 16 minutes, when classifying, then it is still generating', () => {
  const working = { ...session, worker_status: 'running', status_bucket: 'working', connection_status: 'connected' };
  assert.equal(classify({ session: working, events: [prompt(1)], now: now + 16 * 60_000 }).status, 'generating');
});

test('Given a connected working session silent past the active ceiling, when classifying, then it is stalled', () => {
  const working = { ...session, worker_status: 'running', status_bucket: 'working', connection_status: 'connected' };
  assert.equal(classify({ session: working, events: [prompt(1)], now: now + 1_800_001 }).status, 'stalled');
});

test('Given a working session that is no longer connected, when silent past the threshold, then it is stalled', () => {
  const lost = { ...session, worker_status: 'running', status_bucket: 'working', connection_status: 'disconnected' };
  assert.equal(classify({ session: lost, events: [prompt(1)], now: now + 600_001 }).status, 'stalled');
});

test('Given running turn, when inactivity equals threshold, then it is still generating', () => {
  assert.equal(classify({ session: { ...session, worker_status: 'running' }, events: [prompt(1)], now: now + 600_000 }).status, 'generating');
});

test('Given configured stall threshold, when no explicit threshold is supplied, then environment controls stalling', () => {
  const previous = process.env.CLAUDE_DESIGN_STALL_MS;
  process.env.CLAUDE_DESIGN_STALL_MS = '100';
  try {
    const actual = classify({ session: { ...session, worker_status: 'running' }, events: [prompt(1)], now: now + 101, stallMs: undefined });
    assert.equal(actual.status, 'stalled');
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_DESIGN_STALL_MS;
    else process.env.CLAUDE_DESIGN_STALL_MS = previous;
  }
});

test('Given pending permission and a result, when checking, then awaiting input takes precedence and strips action details', () => {
  const actual = classify({ session: { ...session, requires_action_details_list: [{ type: 'permission', secret: 'omit' }] } });
  assert.deepEqual(actual, { status: 'awaiting_input', lastMessageRole: 'assistant', requiresAction: [{ type: 'permission', fields: ['secret', 'type'] }] });
});

test('Given a pending action without type, when checking, then it reports unknown with tool name and key names only', () => {
  const actual = classify({ session: { ...session, requires_action_details_list: [{}, { tool_name: 'replace_artifact', input: { token: 'omit' } }] } });
  assert.deepEqual(actual.requiresAction, [{ type: 'unknown', fields: [] }, { type: 'unknown', toolName: 'replace_artifact', fields: ['input', 'tool_name'] }]);
});

for (const [patch, problem] of [[{ subtype: 'error_max_turns' }, 'result_error_max_turns'], [{ subtype: undefined, is_error: true }, 'result_error'], [{ is_error: true }, 'result_success']]) {
  test(`Given failed result, when checking ${problem}, then it is interrupted`, () => {
    const actual = classify({ events: [result(10, patch), prompt(9)] });
    assert.equal(actual.status, 'interrupted');
    assert.equal(actual.problem, problem);
  });
}

test('Given idle completed session, when real prompt has no following result, then it is interrupted', () => {
  assert.deepEqual(classify({ events: [prompt(10), result(9)] }), { status: 'interrupted', problem: 'idle_without_result', lastMessageRole: 'user' });
});

test('Given only synthetic and tool-result users, when checking idle session, then no real prompt exists', () => {
  const synthetic = { ...prompt(12), payload: { ...prompt(12).payload, isSynthetic: true } };
  const tool = { sequence_num: '11', payload: { type: 'user', message: { content: [{ type: 'tool_result' }] } } };
  assert.deepEqual(classify({ events: [synthetic, tool, result(10)] }), { status: 'stalled', lastMessageRole: 'user' });
});

test('Given tool-result and synthetic users after real completion, when checking, then they do not start a new turn', () => {
  const actual = classify({ events: [{ ...prompt(12), payload: { ...prompt(12).payload, isSynthetic: true } }, { sequence_num: '11', payload: { type: 'user', message: { content: [] } } }, result(10), prompt(9)] });
  assert.equal(actual.status, 'done');
});

test('Given unsorted large numeric sequences, when classifying, then numeric chronology determines latest message and result', () => {
  const actual = classify({ events: [prompt('90071992547409929'), result('90071992547409930'), result(9)] });
  assert.equal(actual.status, 'done');
  assert.equal(actual.lastMessageRole, 'assistant');
});

test('Given no conversation events, when checking idle session, then role is null', () => {
  assert.deepEqual(classify({ events: [] }), { status: 'stalled', lastMessageRole: null });
});

test('Given descending pages with resume cursor, when reading events, then older next_cursor pages are followed', async () => {
  const paths = [];
  const request = async (_scoped, path) => {
    paths.push(path);
    return paths.length === 1 ? { data: [result(10)], next_cursor: 'older +/9', resume_cursor: 'newest' } : { data: [prompt(9)], next_cursor: null, resume_cursor: 'ignore' };
  };
  const actual = await readAllEvents({}, 'cse_test', { ccrRequest: request });
  assert.deepEqual(actual, [result(10), prompt(9)]);
  assert.deepEqual(paths, ['/v1/code/sessions/cse_test/events?limit=100', '/v1/code/sessions/cse_test/events?limit=100&cursor=older%20%2B%2F9']);
});

test('Given long event history, when reading pages, then at most 2000 events are returned', async () => {
  let calls = 0;
  const actual = await readAllEvents({}, 'cse_test', { ccrRequest: async () => ({ data: Array.from({ length: 100 }, (_, i) => prompt(3000 - calls * 100 - i)), next_cursor: String(++calls) }) });
  assert.equal(actual.length, 2000);
  assert.equal(calls, 20);
});

test('Given cyclic cursor, when reading history, then it terminates with an error instead of silently truncating', async () => {
  await assert.rejects(readAllEvents({}, 'cse_test', { ccrRequest: async () => ({ data: [prompt(1)], next_cursor: 'same' }) }), /cursor/i);
});

test('Given malformed event page, when reading history, then it rejects instead of classifying missing history', async () => {
  await assert.rejects(readAllEvents({}, 'cse_test', { ccrRequest: async () => ({ next_cursor: null }) }), TypeError);
});

function checkDeps(patch = {}) {
  const scoped = { org: 'org', page: {} };
  return {
    ensureSession: async () => scoped,
    withRpcPage: async (_session, fn) => fn(scoped.page),
    resolveSessionId: async () => 'cse_fixture',
    readTurnEvents: async () => events,
    readIndex: () => ({ byArtifact: { id: { lastSubmitSignature: 'baseline' } } }),
    ccrRequest: async (_scoped, path) => path.endsWith('/events?limit=100') ? { data: events } : session,
    readManifest: async () => ({ updatedAt: '2026-10-09T14:04:56Z', files: [{ path: 'project/Main.dc.html', size: 30, sha256: 'hash' }, { path: 'artifact-type/dc-runtime.js', size: 10, sha256: 'runtime' }] }),
    signature: () => signature,
    now: () => now,
    ...patch,
  };
}

test('Given fixture session and manifest, when artifactsCheck runs, then C2 output has project-only stripped files and matched usage', async () => {
  const actual = await artifactsCheck({ projectId: 'id' }, checkDeps());
  assert.deepEqual(actual, {
    projectId: 'id', sessionId: 'cse_fixture', backend: 'artifacts', status: 'done',
    fileCount: 1,
    progress: { workerStatus: session.worker_status, statusBucket: session.status_bucket, lastEventAt: session.last_event_at,
      elapsedSec: null, changedFromSubmit: true, fileCount: 1 },
    files: [{ path: 'Main.dc.html', size: 30, sha256: 'hash' }], lastMessageRole: 'assistant',
    answeredQuestions: false, checkPath: 'artifacts', signature, remoteUpdatedAt: '2026-10-09T14:04:56.000Z', numTurns: 7, costUsd: 0.48612279999999997,
  });
});

test('Given saved submission baseline, when checking unchanged manifest, then index signature makes no_output', async () => {
  const actual = await artifactsCheck({ projectId: 'id' }, checkDeps({ readIndex: () => ({ byArtifact: { id: { lastSubmitSignature: signature } } }) }));
  assert.equal(actual.status, 'no_output');
});

test('Given no saved baseline, when checking fixture output, then success is done', async () => {
  const actual = await artifactsCheck({ projectId: 'id' }, checkDeps({ readIndex: () => ({ byArtifact: {} }) }));
  assert.equal(actual.status, 'done');
});

test('Given no Cowork session, when checking artifact, then it rejects before session API or manifest reads', async () => {
  const deps = checkDeps({ resolveSessionId: async () => null, ccrRequest: () => assert.fail('unexpected API read'), readManifest: () => assert.fail('unexpected manifest read') });
  await assert.rejects(artifactsCheck({ projectId: 'id' }, deps), { message: 'no Cowork session found for artifact id' });
});

// Measured 2026-10-09: after the prompt, session init handshakes emit zero-turn success results while the
// worker is still running; a check one second after submit must not finish the turn on them.
test('Given handshake zero-turn results after the prompt, when the worker is running, then it is generating', () => {
  const running = { ...session, worker_status: 'running', status_bucket: 'working' };
  const handshake = (seq) => result(seq, { num_turns: 0, total_cost_usd: 0 });
  assert.equal(classify({ session: running, events: [handshake(31), handshake(29), prompt(22)] }).status, 'generating');
});
test('Given only handshake results, when the worker is idle again, then the turn is interrupted, not done', () => {
  const handshake = (seq) => result(seq, { num_turns: 0, total_cost_usd: 0 });
  assert.deepEqual(classify({ events: [handshake(31), prompt(22)] }).status, 'interrupted');
});
test('Given a prompt received moments ago, when the worker still reads idle, then it is generating', () => {
  const fresh = { sequence_num: '22', payload: { type: 'user', message: { content: 'make a card' }, server_received_wall_ms: now - 5_000 } };
  assert.equal(classify({ events: [fresh] }).status, 'generating');
});

// Live QA 2026-10-10 (reuse turn on cse_01DQA3…): prompt 93, model-switch echo 113, handshake 117
// (num_turns 0, cumulative cost 0.784), finished result 130 (cumulative 0.914); previous turn ended at 87 (0.753).
const echo = (seq) => ({ sequence_num: String(seq), payload: { type: 'user', message: { content: '<local-command-stdout>Set model to `claude-haiku-5-5`</local-command-stdout>' } } });
test('Given a model-switch echo, when classifying, then it is not a prompt', () => {
  assert.equal(classify({ events: [echo(113)] }).status, 'stalled');
});
test('Given a reuse turn with cumulative session cost, when it finishes, then costUsd is the turn delta and the handshake is ignored', () => {
  const evts = [result(130, { num_turns: 3, total_cost_usd: 0.91393215 }), result(117, { num_turns: 0, total_cost_usd: 0.7840014 }), echo(113), prompt(93), result(87, { num_turns: 3, total_cost_usd: 0.75308 })];
  const actual = classify({ events: evts });
  assert.equal(actual.status, 'done');
  assert.equal(actual.numTurns, 3);
  assert.ok(Math.abs(actual.costUsd - 0.16085215) < 1e-9);
});
test('Given a running worker after a cumulative-cost handshake, when classifying, then it is generating', () => {
  const running = { ...session, worker_status: 'running', status_bucket: 'working' };
  assert.equal(classify({ session: running, events: [result(117, { num_turns: 0, total_cost_usd: 0.78 }), prompt(93)] }).status, 'generating');
});

// Live QA 2026-10-10 (cse_01ArdzTA…): result success at 57, worker idle, bucket "blocked",
// post_turn_summary.status_category "need_input" — the turn is over, Claude asked a follow-up.
const blocked = (extra = {}) => ({ ...session, status_bucket: 'blocked', external_metadata: { post_turn_summary: { status_category: 'need_input', needs_action: 'Tell me the palette of the other variants' } }, ...extra });
test('Given a blocked bucket with new files, when classifying, then it is done and carries the question', () => {
  const actual = classify({ session: blocked(), events: [result(57, { num_turns: 8, total_cost_usd: 0.1 }), prompt(19)] });
  assert.equal(actual.status, 'done');
  assert.match(actual.problem, /^need_input: Tell me the palette/);
});
test('Given a blocked bucket and a finished turn without new files, when classifying, then it awaits input instead of no_output', () => {
  const actual = classify({ session: blocked(), events: [result(57, { num_turns: 2, total_cost_usd: 0.1 }), prompt(19)], signature: EMPTY_SIGNATURE });
  assert.equal(actual.status, 'awaiting_input');
});

// Live 2026-10-16 (cse_01B3NM63…): a design_create with attachments sends its first prompt as an
// image/text block array with file_attachments, and the idle completed session read as stalled.
const attachmentPrompt = (seq, text = 'make X') => ({ sequence_num: String(seq), payload: {
  type: 'user', file_attachments: [{ file_name: 'ref.png', is_image: true }],
  message: { content: [{ type: 'image', source: { type: 'file' } }, { type: 'text', text }] },
} });
test('Given an attachment prompt with image and text blocks, when checking, then it is a real prompt', () => {
  assert.equal(isRealPrompt(attachmentPrompt(53)), true);
  assert.equal(promptText(attachmentPrompt(53).payload.message.content), 'make X');
});
test('Given an idle completed session started by an attachment prompt, when its turn succeeded, then it is done', () => {
  const evts = [result(142, { num_turns: 20, total_cost_usd: 1.2 }), { sequence_num: '139', payload: { type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } } }, attachmentPrompt(53)];
  assert.equal(classify({ events: evts }).status, 'done');
});
test('Given user block arrays that are not typed prompts, when checking, then they are not real prompts', () => {
  const user = (content, extra = {}) => ({ sequence_num: '1', payload: { type: 'user', message: { content }, ...extra } });
  assert.equal(isRealPrompt(user([{ type: 'text', text: 'x' }, { type: 'tool_result', content: 'y' }])), false);
  assert.equal(isRealPrompt(user([{ type: 'image' }])), false);
  assert.equal(isRealPrompt(user([{ type: 'text', text: '<local-command-stdout>Set model</local-command-stdout>' }])), false);
  assert.equal(isRealPrompt(user([{ type: 'text', text: 'x' }], { isSynthetic: true })), false);
});
