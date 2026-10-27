import test from 'node:test';
import assert from 'node:assert/strict';
import { designBackend, homeUrl } from '../src/backend.mjs';
import { browserFetch, frameRequest, ccrRequest, designApiRequest, ArtifactsHttpError, frameFileUrl, frameOrigin } from '../src/artifacts/api.mjs';
import { resolveTypeSlugs } from '../src/artifacts/types.mjs';
import { NotLoggedInError } from '../src/session.mjs';

function backendEnv(t, value) {
  const previous = process.env.CLAUDE_DESIGN_BACKEND;
  t.after(() => {
    if (previous === undefined) delete process.env.CLAUDE_DESIGN_BACKEND;
    else process.env.CLAUDE_DESIGN_BACKEND = previous;
  });
  if (value === undefined) delete process.env.CLAUDE_DESIGN_BACKEND;
  else process.env.CLAUDE_DESIGN_BACKEND = value;
}

for (const value of [undefined, '', '  ', ' ARTIFACTS ', ' Standalone ']) {
  test(`Given backend ${JSON.stringify(value)}, when resolving, then backend and home agree`, (t) => {
    backendEnv(t, value); // Given
    const backend = designBackend(); // When
    const expected = value?.trim().toLowerCase() === 'standalone' ? 'standalone' : 'artifacts';
    assert.equal(backend, expected); // Then
    assert.equal(homeUrl(), expected === 'artifacts' ? 'https://claude.ai/artifacts/design' : 'https://claude.ai/design');
  });
}

test('Given invalid backend, when resolving, then it throws', (t) => {
  backendEnv(t, ' OTHER '); // Given
  assert.throws(() => designBackend(), { message: 'Invalid CLAUDE_DESIGN_BACKEND "other": expected artifacts | standalone' }); // When / Then
});

function fetchStub(t, response, observe = () => {}) {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  globalThis.fetch = async (url, options) => {
    observe(url, options);
    return response;
  };
  return { org: 'org & one', page: { evaluate: (fn, arg) => fn(arg) } };
}

test('Given frame request, when fetching, then exactly frame headers and encoded org are sent', async (t) => {
  let request;
  const scoped = fetchStub(t, new Response('{"ok":true}'), (url, options) => { request = { url, options }; }); // Given
  const result = await frameRequest(scoped, 'GET', '/api/frame/types?limit=2'); // When
  assert.deepEqual(result, { ok: true }); // Then
  assert.equal(request.url, 'https://claude.ai/api/frame/types?limit=2&org=org%20%26%20one');
  assert.deepEqual(request.options.headers, { 'x-frame-platform': 'web', 'x-frame-surface': 'cowork', 'x-frame-cp': 'go' });
  assert.equal(request.options.credentials, 'include');
  assert.ok(request.options.signal instanceof AbortSignal);
});

test('Given wrapped CCR session, when fetching, then headers are correct and body is unwrapped', async (t) => {
  let headers;
  const scoped = fetchStub(t, new Response('{"response_shape":{"worker_status":"idle"}}'), (_url, options) => { headers = options.headers; }); // Given
  const result = await ccrRequest(scoped, '/v1/code/sessions/cse_test'); // When
  assert.deepEqual(result, { worker_status: 'idle' }); // Then
  assert.deepEqual(headers, { 'anthropic-beta': 'ccr-byoc-2025-07-29', 'anthropic-version': '2023-06-01', 'x-organization-uuid': 'org & one' });
});

test('Given CCR events, when fetching, then cursor and string sequences stay unchanged', async (t) => {
  const events = { data: [{ sequence_num: '72' }, { sequence_num: '71' }], next_cursor: '70' };
  const scoped = fetchStub(t, Response.json(events)); // Given
  const result = await ccrRequest(scoped, '/v1/code/sessions/cse_test/events?cursor=73'); // When
  assert.deepEqual(result, events); // Then
});

test('Given migration request, when posting, then credentials-only auth and JSON body are sent', async (t) => {
  let options;
  const scoped = fetchStub(t, Response.json({ items: [] }), (_url, init) => { options = init; }); // Given
  await designApiRequest(scoped, 'POST', '/v1/design/org/design-system-migration/run', {}); // When
  assert.deepEqual(options.headers, { 'content-type': 'application/json' }); // Then
  assert.equal(options.credentials, 'include');
  assert.equal(options.body, '{}');
});

for (const status of [401, 403, 500]) {
  test(`Given HTTP ${status}, when requesting a frame, then the typed error is thrown`, async (t) => {
    const scoped = fetchStub(t, new Response('failure', { status })); // Given
    await assert.rejects(frameRequest(scoped, 'GET', '/api/frame/types'), (error) => { // When / Then
      if (status !== 500) return error instanceof NotLoggedInError;
      return error instanceof ArtifactsHttpError && error.status === 500 && error.path === '/api/frame/types';
    });
  });
}

test('Given non-JSON body, when browserFetch runs, then text is capped and JSON is null', async (t) => {
  fetchStub(t, new Response('x'.repeat(600))); // Given
  const result = await browserFetch({ url: 'https://claude.ai/api/frame/types', method: 'GET', headers: {}, timeoutMs: 1000 }); // When
  assert.deepEqual(result, { status: 200, json: null, text: 'x'.repeat(500) }); // Then
});

test('Given file path and token, when building the URL, then path segments and token are encoded', () => {
  const url = frameFileUrl('artifact', 'v 1', 'project/a #.html', 'a&b'); // When
  assert.equal(frameOrigin('artifact'), 'https://artifact.frame.claudeusercontent.com'); // Then
  assert.equal(url, 'https://artifact.frame.claudeusercontent.com/_f/v%201/project/a%20%23.html?__frame_t=a%26b');
});

test('Given types with exact titles, when resolving twice, then slugs are cached', async () => {
  let calls = 0;
  const scoped = { org: 'types-exact' };
  const deps = { frameRequest: async () => { calls++; return { types: [{ title: 'Design', slug: 'design-new' }, { title: 'Design System', slug: 'system-new' }, { title: 'Design extra', slug: 'wrong' }] }; } }; // Given
  const result = await resolveTypeSlugs(scoped, deps); // When
  assert.deepEqual(result, { design: 'design-new', designSystem: 'system-new' }); // Then
  assert.deepEqual(await resolveTypeSlugs(scoped, deps), result);
  assert.equal(calls, 1);
});

for (const failure of [false, true]) {
  test(`Given ${failure ? 'failed' : 'missing'} type lookup, when resolving, then fallback slugs are used`, async () => {
    const scoped = { org: `types-fallback-${failure}` };
    const deps = { frameRequest: async () => { if (failure) throw new Error('offline'); return { types: [{ title: 'design', slug: 'wrong' }] }; } }; // Given
    const result = await resolveTypeSlugs(scoped, deps); // When
    assert.deepEqual(result, { design: 'bcd2878f-a88d-4094-a616-8e39d8a5fd8a', designSystem: '23336be2-ea67-47fa-abc1-ead8c645a326' }); // Then
  });
}
