import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { artifactsSystemSync } from '../src/artifacts/ds-sync.mjs';
import { openNewDesign, openNewDesignSystem, openDesignSystemChat, attachFile } from '../src/artifacts/composer.mjs';
import { ArtifactsHttpError } from '../src/artifacts/api.mjs';

const ID = '6837677f-340d-46ef-adb0-365073b3e0ff';
const SESSION = 'cse_test';
export function fixture({ systems = [], pin = null, status = 'done', mismatches = [], synced = false, index = { title: systems[0]?.name ?? 'frontend Design System' } } = {}) {
  const calls = [], prompts = [], counts = [];
  let cleaned = 0, submissions = 0;
  const deps = {
    readPackage: async () => ({ dir: '/package', title: 'frontend Design System', artifactId: pin,
      files: [{ path: 'styles.css', sha256: 'css', bytes: Buffer.from('css') }] }),
    ensureSession: async () => ({ org: 'org' }), artifactsSystemList: async () => systems,
    withRpcPage: async (_session, fn) => fn({}),
    withOperationPage: async (_session, fn) => { calls.push('page'); return fn({}); },
    openNewDesignSystem: async () => { calls.push('create'); return { projectId: ID, sessionId: SESSION }; },
    openDesignSystemChat: async (_page, id) => { calls.push(['chat', id]); return { projectId: id, sessionId: SESSION }; },
    frameRequest: async (_scoped, method, url, body) => calls.push([method, url, body]),
    waitForInput: async () => {}, applyModelArtifacts: async (_page, request) => calls.push(['model', request]),
    applyEffortArtifacts: async (_page, effort) => calls.push(['effort', effort]),
    attachFile: async (_page, file, name) => calls.push(['attach', file, name]),
    zipPackage: async () => ({ path: '/tmp/package.zip', cleanup: async () => { cleaned++; } }),
    readAllEvents: async () => Array.from({ length: submissions }, () => ({ payload: { type: 'user', message: { content: 'prompt' } } })),
    sendPrompt: async (_page, prompt) => { prompts.push(prompt); submissions++; },
    confirmSubmitted: async (_scoped, _id, before) => counts.push(before), updateEntry: () => {}, readIndex: () => ({ byArtifact: {} }),
    removeEntry: (id) => calls.push(['remove', id]),
    waitForArtifactTurn: async () => ({ status, costUsd: 0.12 }),
    getManifest: async () => ({ ver: '1', files: [{ path: 'project/styles.css', sha256: (submissions === 0 ? !synced : mismatches[submissions - 1]) ? 'bad' : 'css' },
      { path: 'project/README.md', sha256: 'readme' }, { path: 'project/design-system.json', sha256: 'index' }] }),
    fetchFileBytes: async () => Buffer.from(JSON.stringify(index)),
    runDesignSync: async () => assert.fail('standalone sync called'), runArtifactsMigration: async () => assert.fail('migration called'),
  };
  return { deps, calls, prompts, counts, cleaned: () => cleaned };
}

test('Given no target, when syncing, then a new DS is created, retitled, verified and cleaned', async () => {
  const f = fixture();
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps);
  assert.equal(result.ok, true);
  assert.equal(result.created, true);
  assert.equal(result.artifactId, ID);
  assert.ok(f.calls.includes('create'));
  assert.ok(f.calls.some((call) => call[0] === 'POST' && call[2].title === 'frontend Design System'));
  assert.ok(f.calls.some((call) => call[0] === 'effort' && call[1] === 'extra'));
  assert.deepEqual(f.calls.find((call) => call[0] === 'model')[1], { family: 'fable', version: '5.2' });
  assert.equal(f.cleaned(), 1);
});

test('Given identical published files, when syncing, then verification skips without an operation page or turn', async () => {
  const f = fixture({ systems: [{ id: ID, name: 'frontend Design System' }], synced: true }); // Given
  f.deps.zipPackage = async () => assert.fail('archive must not be created');
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps); // When
  assert.equal(result.ok, true); // Then
  assert.equal(result.skipped, true);
  assert.equal(result.created, false);
  assert.equal(result.account, 'main');
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.prompts, []);
});

for (const [label, exists, synced] of [
  ['matching target', true, true], ['mismatching target', true, false], ['no target', false, false],
]) test(`Given ${label}, when verifyOnly is requested, then no publishing dependency is invoked`, async () => {
  const f = fixture({ systems: exists ? [{ id: ID, name: 'frontend Design System' }] : [], synced });
  for (const name of ['openNewDesignSystem', 'openDesignSystemChat', 'attachFile', 'sendPrompt',
    'zipPackage', 'updateEntry', 'frameRequest', 'withOperationPage']) {
    f.deps[name] = () => assert.fail(`${name} must not be invoked`);
  }
  if (!exists) {
    f.deps.withRpcPage = () => assert.fail('no target must not be verified');
    f.deps.readIndex = () => assert.fail('no target must not read the index');
  }
  const result = await artifactsSystemSync({ dir: '/package', verifyOnly: true }, f.deps);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.verifyOnly, true);
  assert.equal(result.exists, exists);
  assert.equal(result.created, false);
  assert.equal(result.skipped, exists && synced);
  assert.equal(result.artifactId, exists ? ID : null);
  assert.deepEqual(result.verified, { files: exists && synced ? 1 : 0, mismatched: exists && !synced ? ['project/styles.css'] : [] });
  if (!exists) assert.equal(result.url, null);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.prompts, []);
  assert.equal(f.cleaned(), 0);
});

for (const key of ['editing', 'source']) test(`Given matching files with index ${key}, when syncing, then precheck does not skip`, async () => {
  const f = fixture({ systems: [{ id: ID, name: 'frontend Design System' }], synced: true,
    index: { title: 'frontend Design System', [key]: null } }); // Given
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps); // When
  assert.equal(result.skipped, false); // Then
  assert.equal(result.ok, false);
  assert.equal(f.prompts.length, 2);
});

for (const [kind, systems, pin] of [
  ['pinned', [{ id: ID, name: 'Frontend Design System' }], ID],
  ['title matched', [{ id: ID, name: 'frontend Design System' }], null],
  ['stale pin fallback', [{ id: ID, name: 'frontend Design System' }], 'other'],
]) test(`Given a ${kind} target, when syncing, then its current title and artifact are preserved`, async () => {
  const f = fixture({ systems, pin });
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps);
  assert.equal(result.ok, true);
  assert.equal(result.systemName, systems[0].name);
  assert.equal(result.created, false);
  assert.deepEqual(f.calls.find((call) => call[0] === 'chat'), ['chat', ID]);
  assert.equal(f.calls.some((call) => call[0] === 'POST'), false);
});

test('Given an existing DS chat without an effort control, when syncing, then the turn proceeds at the conversation effort', async () => {
  const f = fixture({ systems: [{ id: ID, name: 'frontend Design System' }] }); // Given
  f.deps.applyEffortArtifacts = async () => { throw new Error('This conversation composer has no effort control.'); };
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps); // When
  assert.equal(result.ok, true, result.error); // Then
  assert.equal(result.effortApplied, false);
  assert.equal(f.prompts.length, 1);
  assert.ok(f.calls.some((call) => call[0] === 'attach'));
});

test('Given a new DS without an effort control, when syncing, then the missing control still fails before any prompt', async () => {
  const f = fixture(); // Given
  f.deps.applyEffortArtifacts = async () => { throw new Error('This conversation composer has no effort control.'); };
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps); // When
  assert.equal(result.ok, false); // Then
  assert.match(result.error, /no effort control/);
  assert.deepEqual(f.prompts, []);
});

test('Given a reopened DS chat not yet persisted, when syncing, then the first prompt counts from zero', async () => {
  const f = fixture({ systems: [{ id: ID, name: 'frontend Design System' }] }); // Given
  f.deps.openDesignSystemChat = async (_page, id) => ({ projectId: id, sessionId: null, surface: 'chat', chatId: 'chat-new' });
  f.deps.readChatMessages = async () => { throw new ArtifactsHttpError(404, '/chat_conversations/chat-new', 'chat_conversation_not_found'); };
  f.deps.findWorkspaceSessionId = async () => null;
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps); // When
  assert.equal(result.ok, true, result.error); // Then
  assert.deepEqual(f.counts, [0]);
  assert.equal(f.prompts.length, 1);
});

test('Given a DS chat read failing with a server error, when syncing, then the error is reported before any prompt', async () => {
  const f = fixture({ systems: [{ id: ID, name: 'frontend Design System' }] }); // Given
  f.deps.openDesignSystemChat = async (_page, id) => ({ projectId: id, sessionId: null, surface: 'chat', chatId: 'chat-new' });
  f.deps.readChatMessages = async () => { throw new ArtifactsHttpError(500, '/chat_conversations/chat-new', 'boom'); };
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps); // When
  assert.equal(result.ok, false); // Then
  assert.match(result.error, /HTTP 500/);
  assert.deepEqual(f.prompts, []);
});

test('Given duplicate titles, when syncing, then ambiguity refuses before opening a page', async () => {
  const f = fixture({ systems: [{ id: ID, name: 'frontend Design System' }, { id: 'other', name: 'frontend Design System' }] });
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps);
  assert.equal(result.ok, false);
  assert.match(result.error, /ambiguous/);
  assert.deepEqual(f.calls, []);
});

test('Given one SHA mismatch, when syncing, then exactly one corrective turn succeeds with a new prompt baseline', async () => {
  const f = fixture({ mismatches: [true, false] });
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps);
  assert.equal(result.ok, true);
  assert.equal(f.prompts.length, 2);
  assert.deepEqual(f.counts, [0, 1]);
  assert.equal(result.costUsd, 0.24);
  assert.equal(f.cleaned(), 1);
});

test('Given persistent mismatch, when syncing, then it fails after only one corrective turn', async () => {
  const f = fixture({ mismatches: [true, true] });
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps);
  assert.equal(result.ok, false);
  assert.deepEqual(result.verified.mismatched, ['project/styles.css']);
  assert.equal(f.prompts.length, 2);
});

test('Given a migrated index, when cleanup did not land, then verification refuses after one retry', async () => {
  const f = fixture({ index: { title: 'frontend Design System', editing: 'off', source: {} } });
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps);
  assert.equal(result.ok, false);
  assert.deepEqual(result.verified.mismatched, ['project/design-system.json']);
  assert.equal(f.prompts.length, 2);
});

for (const [label, index, ok] of [
  ['an index without the bundle namespace', { title: 'frontend Design System', libraries: [] }, false],
  ['an index with namespace and React libraries', { title: 'frontend Design System', namespace: 'OpencodeDashboard', libraries: [{ name: 'react', version: '18' }, { name: 'react-dom', version: '18.3.1' }] }, true],
  ['docs sections still naming a removed file', { title: 'frontend Design System', namespace: 'OpencodeDashboard', libraries: [{ name: 'react', version: '18' }, { name: 'react-dom', version: '18' }], docs: { sections: ['project/guidelines/design-doc.md'] } }, false],
]) test(`Given a bundled package and ${label}, when verifying, then the index declaration decides the result`, async () => {
  const f = fixture({ synced: true, index });
  const read = f.deps.readPackage;
  f.deps.readPackage = async () => ({ ...(await read()), bundle: { namespace: 'OpencodeDashboard' }, remove: ['guidelines/design-doc.md'] });
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps);
  assert.equal(result.ok, ok);
  assert.deepEqual(result.verified.mismatched, ok ? [] : ['project/design-system.json']);
});
test('Given awaiting input, when waiting finishes, then failure retains status and URL and cleans the archive', async () => {
  const f = fixture({ status: 'awaiting_input' });
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'awaiting_input');
  assert.equal(result.url, `https://claude.ai/cowork/${SESSION}?artifact=${ID}`);
  assert.equal(f.cleaned(), 1);
});

test('Given attachment failure, when syncing, then failure is returned and the archive is removed', async () => {
  const f = fixture();
  f.deps.attachFile = async () => { throw new Error('upload failed'); };
  const result = await artifactsSystemSync({ dir: '/package' }, f.deps);
  assert.equal(result.error, 'upload failed');
  assert.equal(f.cleaned(), 1);
});

function domPage(buttons, thumbnails = []) {
  let url = 'https://claude.ai/artifacts/design';
  const uploads = [];
  const page = {
    goto: async (value) => { url = value; }, url: () => url,
    setInputFiles: async (...args) => uploads.push(args),
    evaluate: async (fn, args) => {
      const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
      Object.defineProperty(globalThis, 'document', { configurable: true, value: {
        querySelectorAll: (selector) => selector === '[data-testid=file-thumbnail]' ? thumbnails : buttons,
      } });
      try { return fn(args); }
      finally {
        if (previous) Object.defineProperty(globalThis, 'document', previous);
        else delete globalThis.document;
      }
    },
  };
  const navigate = () => { url = `https://claude.ai/cowork/${SESSION}?artifact=${ID}`; };
  return { page, navigate, uploads };
}

test('Given a DS picker and a padded DS card, when creating, then only the exact trimmed card is clicked', async () => {
  let pickerClicks = 0;
  const f = domPage([]);
  const visible = { getClientRects: () => [1], disabled: false };
  const picker = { ...visible, innerText: 'Choose design system…', click: () => { pickerClicks++; } };
  const card = { ...visible, innerText: '  Design System\n', click: f.navigate };
  f.page = domPage([picker, card]).page;
  // The card changes the same page URL, not a separate fixture's URL.
  const originalGoto = f.page.goto;
  card.click = () => originalGoto(`https://claude.ai/cowork/${SESSION}?artifact=${ID}`);
  const result = await openNewDesignSystem(f.page);
  assert.deepEqual(result, { surface: 'cowork', sessionId: SESSION, chatId: null, projectId: ID });
  assert.equal(pickerClicks, 0);
});

test('Given the 2026-11 home with Slides/Design/Design System cards, when creating a design, then only the Design card is clicked', async () => {
  const clicked = [];
  const f = domPage([]);
  const visible = { getClientRects: () => [1], disabled: false, getAttribute: () => null };
  // Cards render an icon glyph and a newline before the label and carry no aria-label (measured 2026-11-05).
  const cards = ['\n슬라이드', '\n디자인', '\n디자인 시스템'].map((innerText) => ({ ...visible, innerText, click: () => {
    clicked.push(innerText.trim());
    if (innerText.trim() === '디자인') f.navigate();
  } }));
  f.page = domPage(cards).page;
  const originalGoto = f.page.goto;
  cards[1].click = () => { clicked.push('디자인'); return originalGoto(`https://claude.ai/cowork/${SESSION}?artifact=${ID}`); };
  const result = await openNewDesign(f.page);
  assert.deepEqual(result, { surface: 'cowork', sessionId: SESSION, chatId: null, projectId: ID });
  assert.deepEqual(clicked, ['디자인']);
});

test('Given the older home with an aria-labelled New Design button, when creating a design, then that button still works', async () => {
  const f = domPage([]);
  const button = { getClientRects: () => [1], disabled: false, innerText: '', getAttribute: (name) => (name === 'aria-label' ? 'Design, New' : null) };
  f.page = domPage([button]).page;
  const originalGoto = f.page.goto;
  button.click = () => originalGoto(`https://claude.ai/cowork/${SESSION}?artifact=${ID}`);
  const result = await openNewDesign(f.page);
  assert.equal(result.projectId, ID);
});

test('Given an existing DS chat control, when opening chat, then its Cowork URL is resolved', async () => {
  const buttons = [];
  const f = domPage(buttons);
  buttons.push({ getClientRects: () => [1], closest: () => null, getAttribute: () => null, click: f.navigate });
  const result = await openDesignSystemChat(f.page, ID);
  assert.deepEqual(result, { surface: 'cowork', sessionId: SESSION, chatId: null, projectId: ID });
});

test('Given a matching thumbnail, when attaching, then the file-upload input receives the zip', async () => {
  const f = domPage([], [{ innerText: 'Uploaded package.zip' }]);
  await attachFile(f.page, '/tmp/package.zip', 'package.zip');
  assert.deepEqual(f.uploads, [['[data-testid=file-upload]', '/tmp/package.zip']]);
});

test('Given missing package CLI input, when syncing artifacts, then result ok:false and exit 1 are both emitted', () => {
  const run = spawnSync(process.execPath, ['src/server.mjs', 'sync', '/missing-ds-package'], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8', env: { ...process.env, CLAUDE_DESIGN_BACKEND: 'artifacts', CLAUDE_DESIGN_CLI_HISTORY: '0' },
  });
  const result = run.stdout.trim().split('\n').map((line) => JSON.parse(line)).find((line) => line.type === 'result');
  assert.equal(run.status, 1);
  assert.equal(result.ok, false);
  assert.equal(result.created, false);
  assert.equal(result.artifactId, null);
  assert.equal(result.account, 'main');
  assert.equal(result.skipped, false);
});
