import test from 'node:test';
import assert from 'node:assert/strict';
import { buildToolEvent } from '../src/history.mjs';
import './support/dispatch-deps.mjs';

// Only the external Claude operation is replaced; event normalization stays real.
function fixture(tool, result = { projectId: 'project-1' }, env = {}) {
  const calls = [], events = [], order = [];
  return {
    calls, events, order,
    deps: {
      IMPL: { [tool]: async (args) => { calls.push(args); order.push('tool'); return result; } },
      env,
      recordToolCall: (input) => { order.push('record'); events.push(buildToolEvent(input)); },
      snapshotForToolCall: () => { order.push('snapshot'); return 'revision-1'; },
    },
  };
}

for (const [argv, tool] of [
  [['create', 'p', 'n'], 'design_create'],
  [['iterate', 'project-1', 'p'], 'design_iterate'],
  [['check', 'project-1'], 'design_check'],
  [['pull', '11111111-1111-1111-1111-111111111111'], 'design_pull'],
  [['sync', '/package'], 'design_system_sync'],
  [['history', 'project-1'], 'design_history'],
]) test(`records exactly once when ${argv[0]} succeeds`, async () => {
  const { runCliCommand } = await import('../src/cli-run.mjs');
  const f = fixture(tool, { ok: true, projectId: 'project-1' }); // Given
  await runCliCommand(argv, f.deps); // When
  assert.equal(f.events.length, 1); // Then
  assert.equal(f.events[0].tool, tool);
  assert.deepEqual(f.events[0].caller, { agent: 'cli' });
});

test('normalizes caller metadata when CLI caller JSON is supplied', async () => {
  const { runCliCommand } = await import('../src/cli-run.mjs');
  const f = fixture('design_create', {}, { CLAUDE_DESIGN_CALLER: JSON.stringify({
    agent: ' dashboard-claude-sync ', project: 'opencode-dashboard', directory: '/work',
    sessionID: 'session-2', secret: 'excluded', other: 7,
  }) }); // Given
  await runCliCommand(['create', 'p', 'n'], f.deps); // When
  assert.deepEqual(f.events[0].caller, {
    directory: '/work', sessionID: 'session-2', agent: ' dashboard-claude-sync ', project: 'opencode-dashboard',
  }); // Then
  assert.equal(f.calls[0].caller, undefined);
});

for (const caller of ['{', 'null', '[]', '42', '{"secret":"excluded"}'])
  test(`uses CLI fallback when caller metadata is unusable: ${caller}`, async () => {
    const { runCliCommand } = await import('../src/cli-run.mjs');
    const f = fixture('design_create', {}, { CLAUDE_DESIGN_CALLER: caller }); // Given
    await runCliCommand(['create', 'p', 'n'], f.deps); // When
    assert.deepEqual(f.events[0].caller, { agent: 'cli' }); // Then
  });

test('skips recording and snapshots when CLI history is disabled', async () => {
  const { runCliCommand } = await import('../src/cli-run.mjs');
  const f = fixture('design_pull', {}, { CLAUDE_DESIGN_CLI_HISTORY: '0' }); // Given
  await runCliCommand(['pull', 'project'], f.deps); // When
  assert.deepEqual(f.order, ['tool']); // Then
});

test('snapshots before recording when pull completes', async () => {
  const { runCliCommand } = await import('../src/cli-run.mjs');
  const f = fixture('design_pull'); // Given
  await runCliCommand(['pull', 'project'], f.deps); // When
  assert.deepEqual(f.order, ['tool', 'snapshot', 'record']); // Then
  assert.equal(f.events[0].revision, 'revision-1');
});

test('dispatches history projectId when history is available', async () => {
  const { runCliCommand } = await import('../src/cli-run.mjs');
  const f = fixture('design_history', { turns: [] }); // Given
  const output = await runCliCommand(['history', 'project-2'], f.deps); // When
  assert.deepEqual(f.calls, [{ projectId: 'project-2' }]); // Then
  assert.deepEqual(output, { exitCode: 0, stdoutLines: [JSON.stringify({ turns: [] }, null, 2)] });
});

test('records failure when history implementation is not installed yet', async () => {
  const { runCliCommand } = await import('../src/cli-run.mjs');
  const f = fixture('unused'); // Given
  await assert.rejects(runCliCommand(['history', 'project-2'], f.deps), /design_history.*available/i); // When
  assert.equal(f.events.length, 1); // Then
  assert.equal(f.events[0].ok, false);
});

for (const [argv, tool] of [
  [['list'], 'design_list'], [['list-systems'], 'design_system_list'],
  [['status', 'project-1'], 'design_status'], [['get', 'project-1', 'index.html'], 'design_get'],
]) test(`does not record when ${argv[0]} is read-only`, async () => {
  const { runCliCommand } = await import('../src/cli-run.mjs');
  const f = fixture(tool); // Given
  const output = await runCliCommand(argv, f.deps); // When
  assert.equal(f.events.length, 0); // Then
  assert.deepEqual(output, { exitCode: 0, stdoutLines: ['{\n  "projectId": "project-1"\n}'] });
});

test('records an error once when the create operation throws', async () => {
  const { runCliCommand } = await import('../src/cli-run.mjs');
  const f = fixture('design_create');
  f.deps.IMPL.design_create = async () => { throw new Error('fixture failure'); }; // Given
  await assert.rejects(runCliCommand(['create', 'p', 'n'], f.deps), /fixture failure/); // When
  assert.equal(f.events.length, 1); // Then
  assert.equal(f.events[0].ok, false);
  assert.equal(f.events[0].error, 'fixture failure');
});

test('preserves sync NDJSON and records refusal when sync returns ok false', async () => {
  const { runCliCommand } = await import('../src/cli-run.mjs');
  const result = { ok: false, error: 'refused', systemName: 'Crm', skipped: false,
    artifactId: 'artifact-1', projectId: 'project-1', verified: { files: 4, mismatched: ['a'] } };
  const f = fixture('design_system_sync', result);
  f.deps.IMPL.design_system_sync = async (args) => { args.onProgress('working'); return result; }; // Given
  const output = await runCliCommand(['sync', '/package', '--account', 'sub'], f.deps); // When
  assert.equal(output.exitCode, 1); // Then
  assert.deepEqual(output.stdoutLines.map(JSON.parse), [
    { type: 'progress', stream: 'claude', text: 'working' },
    { type: 'result', ok: false, account: 'sub', skipped: false, systemName: 'Crm', error: 'refused',
      verified: { files: 4, mismatched: ['a'] }, flattenError: null,
      projectId: 'project-1', url: null, artifactId: 'artifact-1' },
  ]);
  assert.equal(f.events.length, 1);
  assert.equal(f.events[0].ok, false);
  assert.equal(f.events[0].error, 'refused');
  assert.equal(f.events[0].account, 'sub');
});

test('forwards --verify-only and includes verification flags in the sync result line', async () => {
  const { runCliCommand } = await import('../src/cli-run.mjs');
  const f = fixture('design_system_sync', { ok: true, verifyOnly: true, exists: true });
  f.deps.designBackend = () => 'artifacts';
  const output = await runCliCommand(['sync', '/package', '--verify-only'], f.deps);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].dir, '/package');
  assert.equal(f.calls[0].verifyOnly, true);
  assert.equal(output.exitCode, 0);
  const result = JSON.parse(output.stdoutLines[0]);
  assert.equal(result.type, 'result');
  assert.equal(result.verifyOnly, true);
  assert.equal(result.exists, true);
});

test('rejects --verify-only on standalone before invoking either sync implementation', async () => {
  const { runCliCommand } = await import('../src/cli-run.mjs');
  const f = fixture('design_system_sync');
  f.deps.designBackend = () => 'standalone';
  f.deps.runDesignSync = () => assert.fail('standalone sync must not run');
  await assert.rejects(runCliCommand(['sync', '/package', '--verify-only'], f.deps), /--verify-only requires the artifacts backend/);
  assert.deepEqual(f.calls, []);
});

test('streams progress immediately when a sync send callback is injected', async () => {
  const { runCliCommand } = await import('../src/cli-run.mjs');
  const f = fixture('design_system_sync', { ok: true });
  const sent = [];
  f.deps.send = (line) => sent.push(line);
  f.deps.IMPL.design_system_sync = async (args) => {
    args.onProgress('x'.repeat(2100));
    assert.equal(sent.length, 1);
    return { ok: true };
  }; // Given
  const output = await runCliCommand(['sync', '/package'], f.deps); // When
  assert.equal(sent[0].text.length, 2000); // Then
  assert.equal(output.stdoutLines.length, 1);
  assert.equal(JSON.parse(output.stdoutLines[0]).type, 'result');
});

test('records sync refusal on the shared MCP event path', () => {
  const input = { tool: 'design_system_sync', args: {}, result: { ok: false, error: 'verify failed', systemName: 'Crm' } }; // Given
  const event = buildToolEvent(input); // When
  assert.equal(event.ok, false); // Then
  assert.equal(event.error, 'verify failed');
  assert.equal(event.projectName, 'Crm');
});

test('records the design_check file count when includeFiles:false omits the file list', () => {
  const trimmed = buildToolEvent({ tool: 'design_check', args: { projectId: 'p1', includeFiles: false },
    result: { projectId: 'p1', status: 'generating', fileCount: 3, progress: { fileCount: 3 } } }); // Given + When
  const full = buildToolEvent({ tool: 'design_check', args: { projectId: 'p1' },
    result: { projectId: 'p1', status: 'done', files: [{}, {}], fileCount: 2 } });
  assert.equal(trimmed.result.files, 3); // Then
  assert.equal(full.result.files, 2);
});

test('records the requested model and effort verbatim, and null when the call names none', () => {
  const named = buildToolEvent({ tool: 'design_create', args: { prompt: 'p', model: 'fable-5.2', effort: 'high' } }); // Given + When
  const unnamed = buildToolEvent({ tool: 'design_iterate', args: { projectId: 'p1', prompt: 'p' } });
  assert.equal(named.model, 'fable-5.2'); // Then
  assert.equal(named.effort, 'high');
  assert.equal(unnamed.model, null);
  assert.equal(unnamed.effort, null);
});

test('summarizes sync and history results without retaining raw turn content', () => {
  const input = { tool: 'design_system_sync', args: {}, result: {
    ok: true, systemName: 'Crm', skipped: true, artifactId: 'artifact-2',
    verified: { mismatched: ['a', 'b'] }, turns: [{ text: 'private' }, {}], secret: 'excluded',
  } }; // Given
  const event = buildToolEvent(input); // When
  assert.deepEqual(event.result, { skipped: true, artifactId: 'artifact-2', verifiedMismatched: 2, turns: 2 }); // Then
  assert.equal(event.projectName, 'Crm');
});

test('collects repeated --attach flags into an attachments array for create', async () => {
  const { runCliCommand } = await import('../src/cli-run.mjs');
  const f = fixture('design_create'); // Given
  await runCliCommand(['create', 'p', 'n', '--without-design-system', '--attach', '/x.png', '--attach', '/y.png'], f.deps); // When
  assert.deepEqual(f.calls[0].attachments, ['/x.png', '/y.png']); // Then
  assert.equal(f.calls[0].withoutDesignSystem, true);
});

for (const fails of [false, true]) test(`Given auto-selected sub ${fails ? 'failure' : 'success'}, when CLI records, then history uses sub`, async () => {
  const { runCliCommand } = await import('../src/cli-run.mjs');
  const f = fixture('design_create', { account: 'sub' });
  if (fails) f.deps.IMPL.design_create = async () => { throw Object.assign(new Error('selected failure'), { account: 'sub' }); };
  if (fails) await assert.rejects(runCliCommand(['create', 'p'], f.deps), /selected failure/);
  else await runCliCommand(['create', 'p'], f.deps);
  assert.equal(f.events[0].account, 'sub');
});
for (const fails of [false, true]) test(`Given auto-selected sub ${fails ? 'failure' : 'success'}, when stdio records, then history uses sub`, async () => {
  const { handle } = await import('../src/server.mjs');
  const records = [];
  await handle({ id: 1, method: 'tools/call', params: { name: 'design_create', arguments: {} } }, {
    IMPL: { design_create: async () => { if (fails) throw Object.assign(new Error('selected failure'), { account: 'sub' }); return { account: 'sub' }; } },
    resolveAccountFor: () => 'main', send: () => {}, snapshotForToolCall: () => null,
    recordToolCall: (record) => records.push(record),
  });
  assert.equal(records[0].account, 'sub');
});
