import test from 'node:test';
import assert from 'node:assert/strict';
import * as pull from '../src/pull.mjs';
import { listDesignSystems } from '../src/list-systems.mjs';

function paging(total, type = 'PROJECT_TYPE_PROJECT') {
  let calls = 0;
  const call = async (_page, method, body) => {
    assert.equal(method, 'ListProjects');
    calls++;
    const start = Number(body.cursor ?? 0);
    return { items: Array.from({ length: Math.min(20, total - start) }, (_, offset) => ({ projectId: `id-${start + offset}`, name: `name-${start + offset}`, type, viewedAt: '2026-01-01T00:00:00Z' })), cursor: start + 20 < total ? String(start + 20) : undefined };
  };
  return { call, count: () => calls };
}

test('Given 50 projects over three pages, when listing, then all are returned', async () => {
  const source = paging(50);
  const session = { page: {}, org: 'org' };
  assert.equal((await pull.readAllProjectItems(session, source.call)).length, 50);
  assert.equal(source.count(), 3);
  assert.equal((await pull.listProjects(session, {}, source.call))[49].viewedAt, '2026-01-01T00:00:00Z');
  assert.equal(source.count(), 6);
  await pull.listProjects(session, {}, source.call);
  assert.equal(source.count(), 6);
  await pull.listProjects(session, { refresh: true }, source.call);
  assert.equal(source.count(), 9);
});

test('Given endless cursor, when paginating, then guard caps calls at fifty', async () => {
  let calls = 0;
  const call = async () => ({ items: [{ projectId: `id-${++calls}` }], cursor: String(calls) });
  assert.equal((await pull.readAllProjectItems({ page: {} }, call)).length, 50);
  assert.equal(calls, 50);
});

test('Given an id absent from listing, when resolving, then GetProjectData supplies the name', async () => {
  const data = { data: Buffer.from(JSON.stringify({ name: 'Remote project' })).toString('base64') };
  const project = await pull.resolveProject({ page: {}, org: 'org', projects: [] }, { projectId: 'unknown' }, async (_page, method) => { assert.equal(method, 'GetProjectData'); return data; });
  assert.deepEqual(project, { projectId: 'unknown', name: 'Remote project', type: 'PROJECT_TYPE_PROJECT' });
});

test('Given design systems on later pages, when listing, then all are returned', async () => {
  const source = paging(50, 'PROJECT_TYPE_DESIGN_SYSTEM');
  const systems = await listDesignSystems({ ensureSession: async () => ({ page: {}, org: 'org' }), withRpcPage: async (session, fn) => fn(session.page), callOmelette: source.call });
  assert.equal(systems.length, 50);
});

test('Given a limit of 20 over three pages, when reading, then one page is fetched and 20 returned', async () => {
  const source = paging(50);
  const items = await pull.readAllProjectItems({ page: {} }, source.call, { limit: 20 });
  assert.equal(items.length, 20);
  assert.equal(source.count(), 1);
  const five = await pull.readAllProjectItems({ page: {} }, source.call, { limit: 5 });
  assert.deepEqual(five.map((item) => item.projectId), ['id-0', 'id-1', 'id-2', 'id-3', 'id-4']);
});
