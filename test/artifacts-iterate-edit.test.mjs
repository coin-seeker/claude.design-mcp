import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactsIterate, artifactsEdit, artifactsVariants, confirmSubmitted, monitorUntilSettled } from '../src/artifacts/generate.mjs';
import { PICKER_MISSING } from '../src/artifacts/composer.mjs';
import { waitForArtifactTurn } from '../src/artifacts/generation-wait.mjs';

function iterateDeps(patch = {}) {
  let pages = 0;
  return {
    ensureSession: async () => ({ org: 'org', page: {} }),
    withRpcPage: async (session, fn) => fn(session.page),
    withOperationPage: async (_session, fn) => { pages++; return fn({}); },
    resolveSessionId: async () => 'cse_test', ccrRequest: async () => ({ worker_status: 'idle' }),
    openDesignSession: async () => {}, applyModelArtifacts: async () => ({ apiId: 'claude-opus-5-5' }),
    applyEffortArtifacts: async () => 'high', pickerState: async () => ({ visible: false }),
    getManifest: async () => ({ files: [] }), readAllEvents: async () => [],
    sendPrompt: async () => {}, confirmSubmitted: async () => {}, updateEntry: () => {},
    monitorUntilSettled: () => {}, pages: () => pages, ...patch,
  };
}
test('Given a running worker, when iterating, then no operation page opens', async () => {
  const deps = iterateDeps({ ccrRequest: async () => ({ worker_status: 'running' }) });
  await assert.rejects(artifactsIterate({ projectId: 'id', prompt: 'change' }, deps), /turn is still running/);
  assert.equal(deps.pages(), 0);
});
test('Given a hidden grounding picker, when iterating with designSystem, then the picker error propagates', async () => {
  await assert.rejects(artifactsIterate({ projectId: 'id', prompt: 'change', designSystem: 'Brand' }, iterateDeps()), { message: PICKER_MISSING });
});
test('Given an idle worker, when iterating asynchronously, then baseline and prompt count are recorded', async () => {
  let recorded;
  const deps = iterateDeps({ readAllEvents: async () => [{ payload: { type: 'user', message: { content: 'old' } } }, { payload: { type: 'user', message: { content: [{ type: 'tool_result' }] } } }], updateEntry: (_id, entry) => { recorded = entry; } });
  const actual = await artifactsIterate({ projectId: 'id', prompt: 'change', wait: false }, deps);
  assert.equal(recorded.promptCountAtSubmit, 2);
  assert.equal(actual.pending, true);
  assert.equal(actual.sessionId, 'cse_test');
});
// A conversation backed by a Cowork session has no effort control in its composer (measured 2026-11-15);
// the session keeps the effort it was created with.
const noEffortControl = async () => { throw new Error('This conversation composer has no effort control.'); };
test('Given a chat without an indexed workspace or effort control, when iterating, then the workspace effort is used once', async () => {
  let sent = 0;
  const deps = iterateDeps({
    readIndex: () => ({ byArtifact: { id: { surface: 'chat', chatId: 'chat_test' } } }),
    readChatMessages: async () => [{ index: 1, sender: 'human' }, { index: 2, sender: 'assistant', stop_reason: 'end_turn' }],
    applyEffortArtifacts: noEffortControl, findWorkspaceSessionId: async () => 'cse_ws',
    ccrRequest: async (_scope, path) => path.includes('cse_ws') ? { worker_status: 'idle', config: { effort_level: 'xhigh' } } : null,
    ensureBypassMode: async () => false, sendPrompt: async () => { sent++; },
  });
  const actual = await artifactsIterate({ projectId: 'id', prompt: 'change', wait: false }, deps);
  assert.equal(actual.effort, 'extra');
  assert.equal(sent, 1);
});
test('Given no effort control and a session already at the requested effort, when iterating, then the prompt is sent at that effort', async () => {
  let sent = 0;
  const deps = iterateDeps({ applyEffortArtifacts: noEffortControl, sendPrompt: async () => { sent++; },
    ccrRequest: async () => ({ worker_status: 'idle', config: { effort_level: 'xhigh' } }) });
  const actual = await artifactsIterate({ projectId: 'id', prompt: 'change', effort: 'extra', wait: false }, deps);
  assert.equal(actual.effort, 'extra');
  assert.equal(sent, 1);
});
test('Given no effort control and a session at another effort, when iterating, then it fails before the prompt is sent', async () => {
  let sent = 0;
  const deps = iterateDeps({ applyEffortArtifacts: noEffortControl, sendPrompt: async () => { sent++; },
    ccrRequest: async () => ({ worker_status: 'idle', config: { effort_level: 'medium' } }) });
  await assert.rejects(artifactsIterate({ projectId: 'id', prompt: 'change', effort: 'extra', wait: false }, deps), /Effort "extra" cannot be applied: .*runs at "medium"/);
  assert.equal(sent, 0);
});
test('Given no effort control and no requested effort, when iterating, then the prompt is sent at the session effort', async () => {
  let sent = 0;
  const deps = iterateDeps({ applyEffortArtifacts: noEffortControl, sendPrompt: async () => { sent++; },
    ccrRequest: async () => ({ worker_status: 'idle', config: { effort_level: 'xhigh' } }) });
  const actual = await artifactsIterate({ projectId: 'id', prompt: 'change', wait: false }, deps);
  assert.equal(actual.effort, 'extra');
  assert.equal(sent, 1);
});
test('Given no effort control and an unreadable session effort, when iterating without an effort, then it fails before the prompt is sent', async () => {
  let sent = 0;
  const deps = iterateDeps({ applyEffortArtifacts: noEffortControl, sendPrompt: async () => { sent++; } });
  await assert.rejects(artifactsIterate({ projectId: 'id', prompt: 'change', wait: false }, deps), /Effort "extra" cannot be applied: .*runs at "unknown"/);
  assert.equal(sent, 0);
});
test('Given a nonunique replacement, when editing, then no iterate is invoked', async () => {
  let calls = 0;
  await assert.rejects(artifactsEdit({ projectId: 'id', path: 'x', edits: [{ oldString: 'a', newString: 'b' }] }, { artifactsGet: async () => ({ text: 'aa' }), artifactsIterate: async () => { calls++; } }), /found 2/);
  assert.equal(calls, 0);
});
test('Given an unchanged file after editing, when verifying, then verification fails', async () => {
  await assert.rejects(artifactsEdit({ projectId: 'id', path: 'x', edits: [{ oldString: 'a', newString: 'b' }] }, { artifactsGet: async () => ({ text: 'a' }), artifactsIterate: async () => ({ sessionId: 'cse_test' }) }), /design_edit verification failed/);
});
test('Given an applied replacement, when editing, then a verified result carries the new version', async () => {
  let reads = 0;
  let submitted;
  const result = await artifactsEdit({ projectId: 'id', path: 'x', edits: [{ oldString: 'a', newString: 'b' }] }, { artifactsGet: async () => ({ text: reads++ ? 'b' : 'a', version: 2 }), artifactsIterate: async (args) => { submitted = args; return { sessionId: 'cse_test' }; } });
  // No override: the iterate defaults apply.
  assert.equal(submitted.effort, undefined);
  assert.equal(submitted.model, undefined);
  assert.equal(submitted.wait, true);
  assert.deepEqual(result, { projectId: 'id', path: 'x', sessionId: 'cse_test', backend: 'artifacts', applied: 1, verified: true, version: 2 });
});
// Live QA 2026-10-09: "backend smoke check" -> "backend smoke check edited" was applied but rejected.
test('Given a newString that contains the oldString, when the edit is applied, then verification passes', async () => {
  let reads = 0;
  const before = '<p>backend smoke check</p>';
  const after = '<p>backend smoke check edited</p>';
  const result = await artifactsEdit({ projectId: 'id', path: 'x', edits: [{ oldString: 'backend smoke check', newString: 'backend smoke check edited' }] }, { artifactsGet: async () => ({ text: reads++ ? after : before, version: 3 }), artifactsIterate: async () => ({ sessionId: 'cse_test' }) });
  assert.equal(result.verified, true);
});
test('Given a re-serialised file, when the occurrence delta matches, then verification passes', async () => {
  let reads = 0;
  const result = await artifactsEdit({ projectId: 'id', path: 'x', edits: [{ oldString: 'Title', newString: 'Title v2' }] }, { artifactsGet: async () => ({ text: reads++ ? '<h1>\n  Title v2\n</h1>' : '<h1>Title</h1>', version: 4 }), artifactsIterate: async () => ({ sessionId: 'cse_test' }) });
  assert.equal(result.verified, true);
});
test('Given a deletion edit, when Claude re-serialises the file, then the oldString delta alone verifies it', async () => {
  let reads = 0;
  const result = await artifactsEdit({ projectId: 'id', path: 'x', edits: [{ oldString: ' draft', newString: '' }] }, { artifactsGet: async () => ({ text: reads++ ? '<h1>\n  Title\n</h1>' : '<h1>Title draft</h1>', version: 5 }), artifactsIterate: async () => ({ sessionId: 'cse_test' }) });
  assert.equal(result.verified, true);
});
test('Given a new prompt event, when confirming submission, then synthetic/tool events are excluded', async () => {
  await confirmSubmitted({}, 'cse_test', 0, { ccrRequest: async () => ({ worker_status: 'idle' }), readAllEvents: async () => [{ payload: { type: 'user', message: { content: 'new' } } }] });
});
test('Given no submission signal, when the deadline expires, then confirmation fails', async () => {
  let time = 0;
  await assert.rejects(confirmSubmitted({}, 'cse_test', 0, { timeoutMs: 2, now: () => time++, delay: async () => {}, ccrRequest: async () => ({ worker_status: 'idle' }), readAllEvents: async () => [] }), /submit was not confirmed/);
});
test('Given a generating turn, when monitoring, then awaiting input stops checks without approving', async () => {
  let checks = 0;
  const logs = []; // Given
  await monitorUntilSettled('id', { artifactsCheck: async () => ({ status: checks++ ? 'awaiting_input' : 'generating', files: [] }), delay: async () => {}, beginActivity: () => {}, endActivity: () => {}, scheduleRecount: () => {}, logEvent: (event, fields) => logs.push({ event, ...fields }) }); // When
  assert.equal(checks, 2); // Then
  assert.equal(logs.at(-1).status, 'awaiting_input');
});
test('Given opt-out variants, when generating, then all variants are fresh artifact creates', async () => {
  const creates = [];
  const result = await artifactsVariants({ prompt: 'card', count: 2, withoutDesignSystem: true, preview: false }, { artifactsCreate: async (args) => { creates.push(args); return { projectId: args.name, backend: 'artifacts' }; } });
  assert.equal(result.variants.length, 2);
  assert.equal(creates.every((args) => args.fresh && args.withoutDesignSystem), true);
});
// Live QA 2026-10-10: a blocking fan-out (74 s) outlived the MCP client timeout.
test('Given grounded variants, when generating, then every create is submitted without waiting and nothing is previewed', async () => {
  const creates = [];
  let previews = 0;
  const result = await artifactsVariants({ prompt: 'card', count: 2, designSystem: 'Brand' }, { artifactsCreate: async (args) => { creates.push(args); return { projectId: args.name, backend: 'artifacts', submitted: true, pending: true }; }, artifactsPreview: async () => { previews++; return { image: 'x' }; } });
  assert.equal(creates.every((args) => args.wait === false && args.designSystem === 'Brand'), true);
  assert.equal(previews, 0);
  assert.equal(result.variants.every((variant) => variant.pending === true), true);
});
test('Given a changed artifact, when waiting for completion, then wait shape omits submission flags', async () => {
  const result = await waitForArtifactTurn({}, { projectId: 'id', baseline: 'before', timeoutMs: 10 }, { artifactsCheck: async () => ({ status: 'done', files: [{ path: 'x' }], signature: 'after' }), now: () => 0 });
  assert.deepEqual(result, { status: 'done', released: true, stable: true, hasFiles: true, changed: true, answered: false, ms: 0, files: [{ path: 'x' }] });
});
test('Given a still-running artifact, when wait times out, then timeout is reported', async () => {
  let time = 0;
  const result = await waitForArtifactTurn({}, { projectId: 'id', baseline: 'before', timeoutMs: 1 }, { artifactsCheck: async () => ({ status: 'generating', files: [], signature: 'before' }), now: () => time++, delay: async () => {} });
  assert.equal(result.timedOut, true);
  assert.equal(result.released, false);
});
