import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IMPL, ARTIFACTS_IMPL, STANDALONE_IMPL, buildTools } from '../src/tools.mjs';
import { probePage } from '../src/session.mjs';
import { buildToolEvent, snapshotForToolCall } from '../src/history.mjs';

for (const backend of [undefined, 'standalone']) test(`routes to ${backend ?? 'artifacts'} when that backend is selected`, async () => {
  // Given
  const previous = process.env.CLAUDE_DESIGN_BACKEND;
  const session = { org: 'org', page: {} };
  const deps = { ensureSession: async () => session, withRpcPage: async (_, fn) => fn(session.page),
    listDesigns: async () => [{ name: 'artifacts' }], listProjects: async () => [{ name: 'standalone' }] };
  try {
    if (backend === undefined) delete process.env.CLAUDE_DESIGN_BACKEND;
    else process.env.CLAUDE_DESIGN_BACKEND = backend;
    // When
    const result = await IMPL.design_list({}, deps);
    // Then
    assert.deepEqual(result, [{ name: backend ?? 'artifacts', account: 'main' }]);
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_DESIGN_BACKEND;
    else process.env.CLAUDE_DESIGN_BACKEND = previous;
  }
});

test('rejects a call when the backend is invalid', () => {
  // Given
  const previous = process.env.CLAUDE_DESIGN_BACKEND;
  process.env.CLAUDE_DESIGN_BACKEND = 'invalid';
  try {
    // When / Then
    assert.throws(() => IMPL.design_list({}), /Invalid CLAUDE_DESIGN_BACKEND/);
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_DESIGN_BACKEND;
    else process.env.CLAUDE_DESIGN_BACKEND = previous;
  }
});

test('passes the resolved artifact and default output through the pull handler when no directory is supplied', async () => {
  // Given
  const design = { projectId: 'id', name: 'Design', sessionId: 'cse_test' };
  const page = {};
  const result = { project: design, backend: 'artifacts', dir: '/unused', files: [] };
  let received;
  const deps = {
    ensureSession: async () => ({ org: 'org', page }),
    withRpcPage: async (_, fn) => fn(page),
    resolveDesign: async (scoped, args) => { assert.equal(scoped.page, page); assert.equal(args.projectId, 'id'); return design; },
    pullArtifact: async (scoped, target, dir, options) => { received = { scoped, target, dir, options }; return result; },
  };
  // When
  const pulled = await ARTIFACTS_IMPL.design_pull({ projectId: 'id' }, deps);
  // Then
  assert.equal(pulled, result);
  assert.equal(received.target, design);
  assert.equal(received.dir, undefined);
  assert.equal(received.options.zip, false);
});

test('preserves input schemas when advertising the artifacts backend', () => {
  // Given
  const standalone = buildTools('standalone');
  // When
  const artifacts = buildTools('artifacts');
  // Then
  const schemas = [artifacts, standalone].map((tools) => JSON.parse(JSON.stringify(
    tools.map(({ name, inputSchema }) => ({ name, inputSchema })),
    (key, value) => key === 'description' ? undefined : value,
  )));
  assert.deepEqual(schemas[0], schemas[1]);
  assert.deepEqual(Object.keys(ARTIFACTS_IMPL).sort(), Object.keys(STANDALONE_IMPL).sort());
});

test('uses frame types without GetMe when probing an artifacts session', async () => {
  // Given
  const previous = process.env.CLAUDE_DESIGN_BACKEND;
  process.env.CLAUDE_DESIGN_BACKEND = 'artifacts';
  const calls = [];
  const page = { evaluate: async (fn, args) => { calls.push({ fn, args }); return args ? { status: 200, json: {} } : 'org'; } };
  try {
    // When
    const probe = await probePage(page);
    // Then
    assert.deepEqual(probe.result, { org: 'org', me: null });
    assert.equal(calls.some(({ fn }) => String(fn).includes('GetMe')), false);
    assert.equal(calls[1].args.method, 'GET');
    assert.equal(calls[1].args.url, 'https://claude.ai/api/frame/types?org=org');
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_DESIGN_BACKEND;
    else process.env.CLAUDE_DESIGN_BACKEND = previous;
  }
});

test('includes ordered backend and session fields when recording artifacts results', () => {
  // Given
  const result = { projectId: 'id', backend: 'artifacts', sessionId: 'cse_test' };
  // When
  const event = buildToolEvent({ tool: 'design_check', result });
  // Then
  const keys = Object.keys(event);
  assert.deepEqual(keys.slice(keys.indexOf('revision')), ['revision', 'backend', 'sessionId', 'account', 'result']);
  assert.equal(event.backend, 'artifacts');
  assert.equal(event.sessionId, 'cse_test');
  assert.equal(event.result.sessionId, 'cse_test');
  assert.equal(event.result.backend, 'artifacts');
});

test('snapshots runtime and blob assets when an artifacts pull uses the default directory', () => {
  // Given
  const base = mkdtempSync(path.join(tmpdir(), 'artifacts-history-'));
  const dir = path.join(base, 'Design');
  mkdirSync(path.join(dir, '_blob'), { recursive: true });
  const bodies = { 'Main.dc.html': '<html/>', 'support.js': 'runtime', '_blob/a': 'blob' };
  for (const [name, body] of Object.entries(bodies)) writeFileSync(path.join(dir, name), body);
  const result = { backend: 'artifacts', sessionId: 'cse_test', project: { projectId: 'id', name: 'Design', sessionId: 'cse_test' }, dir, files: Object.keys(bodies).map((path) => ({ path })) };
  try {
    // When
    const revision = snapshotForToolCall({ tool: 'design_pull', args: {}, result });
    // Then
    assert.ok(revision);
    for (const [name, body] of Object.entries(bodies)) assert.equal(readFileSync(path.join(base, '.revisions', 'id', revision, name), 'utf8'), body);
    const event = buildToolEvent({ tool: 'design_pull', args: {}, result, revision });
    assert.equal(event.pullKind, 'default');
    assert.equal(event.sessionId, 'cse_test');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('Given a failed call, when building its history event, then backend and sessionId are null so a legacy row is not relabelled', () => {
  const event = buildToolEvent({ tool: 'design_pull', args: { projectId: 'legacy-standalone-id' }, error: new Error('Artifacts HTTP 404') });
  assert.equal(event.ok, false);
  assert.equal(event.backend, null);
  assert.equal(event.sessionId, null);
});
