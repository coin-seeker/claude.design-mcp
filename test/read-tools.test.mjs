import test from 'node:test';
import assert from 'node:assert/strict';
import { STANDALONE_IMPL as IMPL } from '../src/tools.mjs';
import { listDesignSystems } from '../src/list-systems.mjs';
import { writeProjectTextFile } from '../src/project-file.mjs';
import { dispatchDeps } from './support/dispatch-deps.mjs';

test('Given injected read dependencies, when invoking eight tools, then only RPC page is used', async () => {
  const session = { page: {}, org: 'org' };
  let rpcCalls = 0;
  const deps = {
    ...dispatchDeps,
    ensureSession: async () => session,
    withOperationPage: () => { throw Error('visible page opened'); },
    withRpcPage: async (_session, fn) => { rpcCalls++; return fn(session.page); },
    listProjects: async () => [{ projectId: 'id', name: 'Project' }],
    resolveProject: async () => ({ projectId: 'id', name: 'Project' }),
    pullProject: async () => ({ project: { projectId: 'id' }, files: [] }),
    getProjectFile: async () => ({ content: Buffer.from('hello').toString('base64'), contentType: 'text/plain' }),
    omelette: async () => ({ chats: {} }),
    editProjectFile: async () => ({ ok: true }),
    deleteProject: async () => ({ ok: true }),
    previewProject: async () => ({ image: '/tmp/preview.png' }),
  };
  const calls = [
    ['design_list', {}], ['design_pull', { projectId: 'id' }], ['design_get', { projectId: 'id', path: 'index.html' }],
    ['design_status', { projectId: 'id' }], ['design_edit', { projectId: 'id', path: 'index.html', edits: [] }],
    ['design_delete', { projectId: 'id', confirm: true }], ['design_preview', { projectId: 'id' }],
  ];
  for (const [name, args] of calls) await IMPL[name](args, deps);
  await listDesignSystems({ ensureSession: deps.ensureSession, withRpcPage: deps.withRpcPage, callOmelette: async () => ({ items: [] }) });
  assert.equal(rpcCalls, 8);
});

test('Given project text mutation, when calling WriteFiles, then RPC page is used', async () => {
  let calls = 0;
  await writeProjectTextFile({ projectId: 'id', path: 'styles.css', content: 'body{}' }, {
    ensureSession: async () => ({ org: 'org' }), withRpcPage: async (_session, fn) => { calls++; return fn({}); },
    withOperationPage: () => { throw Error('visible page opened'); },
    omelette: async (_page, method) => { assert.equal(method, 'WriteFiles'); },
  });
  assert.equal(calls, 1);
});

test('Given composer calls, when creating and iterating, then operation page remains their dependency', async () => {
  let pages = 0;
  const deps = {
    ...dispatchDeps,
    ensureSession: async () => ({ org: 'org' }),
    withOperationPage: async (session, fn) => { pages++; return fn({}); },
    findOrCreateProject: async () => ({ projectId: 'id', reused: false }),
    runGenerateTurn: async () => ({ status: 'generating' }),
    applyModelToPage: async () => null,
    applyEffortToPage: async () => null,
    applyDesignSystem: async () => null,
  };
  await IMPL.design_create({ prompt: 'hello', wait: false, withoutDesignSystem: true }, deps);
  await IMPL.design_iterate({ projectId: 'id', prompt: 'hello', wait: false }, deps);
  assert.equal(pages, 2);
});
