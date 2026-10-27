import test from 'node:test';
import assert from 'node:assert/strict';
import * as details from '../src/list-details.mjs';
import { fileSignature } from '../src/signature.mjs';
import * as cli from '../src/cli.mjs';
import { TOOLS } from '../src/tools.mjs';

test('Given fifty projects including design systems, when enriching, then concurrency and failures remain isolated', async () => {
  const projects = Array.from({ length: 50 }, (_, index) => ({ projectId: String(index), name: `Project ${index}`, type: index < 45 ? 'PROJECT_TYPE_PROJECT' : 'PROJECT_TYPE_DESIGN_SYSTEM', viewedAt: '2026-01-01T00:00:00Z', isOwned: true }));
  const entries = [{ path: 'index.html', version: 'v2', updatedAt: '2026-01-02T00:00:00Z', type: 'file' }, { path: 'sub', type: 'directory' }];
  let active = 0;
  let maximum = 0;
  const enriched = await details.withListDetails({}, projects, { concurrency: 4, listAllFiles: async (_session, id) => {
    active++;
    maximum = Math.max(maximum, active);
    await Promise.resolve();
    active--;
    if (id === '2') throw Error('remote failed');
    return entries;
  } });
  assert.ok(maximum <= 4 && maximum > 1);
  assert.equal(enriched[0].signature, fileSignature(entries));
  assert.equal(enriched[0].fileCount, 1);
  assert.equal(enriched[0].remoteUpdatedAt, entries[0].updatedAt);
  assert.equal(enriched[2].detailsError, 'remote failed');
  assert.equal(enriched[45].signature, undefined);
  assert.equal(enriched[45].fileCount, undefined);
});

test('Given list details flag, when parsing CLI and schema, then both expose boolean details', () => {
  assert.deepEqual(cli.parseListFlags(['--details']), { positional: [], flags: { details: true } });
  assert.equal(TOOLS.find((tool) => tool.name === 'design_list').inputSchema.properties.details.type, 'boolean');
});

test('Given an only list, when enriching, then ListFiles runs just for those project ids', async () => {
  const projects = ['a', 'b', 'c'].map((projectId) => ({ projectId, name: projectId, type: 'PROJECT_TYPE_PROJECT', viewedAt: '2026-01-01T00:00:00Z' }));
  const listed = [];
  const enriched = await details.withListDetails({}, projects, { only: ['b'], listAllFiles: async (_session, id) => { listed.push(id); return [{ path: 'x.html', version: '1', type: 'file' }]; } });
  assert.deepEqual(listed, ['b']);
  assert.equal(enriched[0].signature, undefined);
  assert.equal(typeof enriched[1].signature, 'string');
  assert.equal(enriched[2].fileCount, undefined);
});

test('Given design_list with limit and detailsFor, when called, then one ListProjects page, cache untouched, details only for requested', async () => {
  const { STANDALONE_IMPL: IMPL } = await import('../src/tools.mjs');
  let listProjectsCalls = 0;
  const omelette = async (_page, method, body) => {
    assert.equal(method, 'ListProjects');
    listProjectsCalls++;
    const start = Number(body.cursor ?? 0);
    return { items: Array.from({ length: 20 }, (_, offset) => ({ projectId: `id-${start + offset}`, name: `n${start + offset}`, type: 'PROJECT_TYPE_PROJECT', viewedAt: '2026-01-01T00:00:00Z' })), cursor: String(start + 20) };
  };
  const session = { page: {}, org: 'org', projects: [{ projectId: 'cached' }] };
  const listedFiles = [];
  const result = await IMPL.design_list({ limit: 20, details: true, detailsFor: ['id-3'] }, {
    ensureSession: async () => session,
    withRpcPage: async (current, fn) => fn(current.page),
    omelette,
    listProjects: async () => { throw new Error('limit must not use the cached full listing'); },
    listAllFiles: async (_scoped, id) => { listedFiles.push(id); return []; },
  });
  assert.equal(result.length, 20);
  assert.equal(listProjectsCalls, 1);
  assert.deepEqual(listedFiles, ['id-3']);
  assert.deepEqual(session.projects, [{ projectId: 'cached' }]);
  await assert.rejects(IMPL.design_list({ limit: 0 }, { ensureSession: async () => session, withRpcPage: async (c, fn) => fn(c.page), omelette }), /limit must be a positive integer/);
});

test('Given list limit and detailsFor, when reading the schema and CLI, then both are exposed', () => {
  const props = TOOLS.find((tool) => tool.name === 'design_list').inputSchema.properties;
  assert.equal(props.limit.type, 'number');
  assert.equal(props.detailsFor.type, 'array');
  assert.deepEqual(cli.parseListFlags(['--details', '--limit', '20']).flags, { details: true, limit: '20' });
});
