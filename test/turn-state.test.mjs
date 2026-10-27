import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { turnStateOf } from '../src/helpers.mjs';
import { checkDesign, classifyPollStatus } from '../src/check.mjs';
import { checkDesignRpc } from '../src/check-rpc.mjs';
import { monitorPendingTurn } from '../src/pending-monitor.mjs';

const tool = (name) => ({ type: 'tool_call', toolCall: { name } });
const prompt = { role: 'user', kind: 'chat', timestamp: '2026-10-05T12:22:44.620718567Z' };
const doneTurn = { role: 'assistant', contentBlocks: [tool('write_file'), { type: 'text' }], turnChanges: { created: ['a.html'], edited: [] } };
const cutOffTurn = { role: 'assistant', timestamp: '2026-10-05T12:33:54.157Z', contentBlocks: [tool('read_file'), tool('read_file'), tool('list_files'), { type: 'thinking', text: '' }] };
const chat = (...messages) => ({ chats: { a: { messages } } });
const files = [{ path: 'Settings 5.html', type: 'file', version: '1' }];

test('Given an iterate turn that stops in thinking without writing, when reading the turn, then it is a cut-off even with older output', () => {
  const state = turnStateOf(chat(prompt, doneTurn, prompt, cutOffTurn));
  assert.equal(state.role, 'assistant');
  assert.equal(state.produced, false);
  assert.equal(state.cutOff, true);
  assert.equal(state.lastAt, Date.parse('2026-10-05T12:33:54.157Z'));
});

test('Given the captured done fixture, when reading the turn, then it produced output and waits for verification', async () => {
  const data = JSON.parse(await readFile(new URL('./fixtures/project-data/done.json', import.meta.url), 'utf8'));
  const state = turnStateOf(data);
  assert.deepEqual([state.cutOff, state.produced, state.verificationPending], [false, true, true]);
});

test('Given an async verifier result pill, when reading the turn, then the earlier write still counts for the same turn', () => {
  const pill = { role: 'user', kind: 'chat', pill: true };
  const followUp = { role: 'assistant', contentBlocks: [tool('run_script'), { type: 'thinking' }] };
  const state = turnStateOf(chat(prompt, { role: 'assistant', contentBlocks: [tool('str_replace_edit'), tool('ready_for_verification')] }, pill, followUp));
  assert.deepEqual([state.produced, state.cutOff, state.verificationPending], [true, false, false]);
  assert.equal(turnStateOf(chat(prompt, { role: 'assistant', contentBlocks: [{ type: 'text' }], turnChanges: { created: [], edited: ['x'] } })).produced, true);
});

test('Given a stable cut-off turn, when classifying, then only the holder keeps generating', () => {
  const base = { history: ['x', 'x', 'x'], files, lastMessageRole: 'assistant', cutOff: true };
  assert.equal(classifyPollStatus({ ...base, isHeld: false }), 'no_output');
  assert.equal(classifyPollStatus({ ...base, isHeld: true }), 'generating');
  assert.equal(classifyPollStatus({ ...base, cutOff: false, isHeld: false }), 'done');
});

test('Given a cut-off turn with older files, when checking over RPC, then it falls back instead of reporting done', async () => {
  const result = await checkDesignRpc({ page: {}, org: 'o' }, 'p', {
    callOmelette: async (_page, method) => method === 'GetProjectData' ? chat(prompt, doneTurn, prompt, cutOffTurn) : { entries: files },
    sleep: async () => {},
  });
  assert.deepEqual(result, { fallback: 'no-output' });
});

function fakePage() {
  return { on() {}, off() {}, waitForTimeout: async () => {} };
}
const fastMonitor = { pollIntervalMs: 0, quietMs: -1, minWatchMs: 0, stableCycles: 2 };

test('Given a held iterate that is cut off, when monitoring, then it completes as no_output despite existing files', async () => {
  const result = await monitorPendingTurn({ page: fakePage() }, 'p', {
    ...fastMonitor,
    listFiles: async () => files,
    getTurnState: async () => turnStateOf(chat(prompt, doneTurn, prompt, cutOffTurn)),
  });
  assert.equal(result.status, 'no_output');
  assert.equal(result.cutOff, true);
});

test('Given a pending verifier, when monitoring, then the tab stays held until the follow-up turn lands', async () => {
  let polls = 0;
  const verifying = { role: 'assistant', verificationPending: true, cutOff: false, lastAt: Date.now() };
  const finished = { role: 'assistant', verificationPending: false, cutOff: false, lastAt: Date.now() };
  const result = await monitorPendingTurn({ page: fakePage() }, 'p', {
    ...fastMonitor,
    verifyGraceMs: 60_000,
    baselineSignature: 'empty',
    listFiles: async () => files,
    getTurnState: async () => (++polls < 6 ? verifying : finished),
  });
  assert.equal(result.status, 'done');
  assert.ok(polls >= 6, `settled after ${polls} polls`);
});

test('Given an expired verifier grace, when monitoring, then it finishes instead of holding forever', async () => {
  const result = await monitorPendingTurn({ page: fakePage() }, 'p', {
    ...fastMonitor,
    verifyGraceMs: 1,
    baselineSignature: 'empty',
    listFiles: async () => files,
    getTurnState: async () => ({ role: 'assistant', verificationPending: true, cutOff: false, lastAt: Date.now() - 10 }),
  });
  assert.equal(result.status, 'done');
});

test('Given transient RPC timeouts, when monitoring, then it keeps watching instead of failing the hold', async () => {
  let calls = 0;
  const result = await monitorPendingTurn({ page: fakePage() }, 'p', {
    ...fastMonitor,
    baselineSignature: 'empty',
    listFiles: async () => { calls += 1; if (calls <= 2) throw new Error('page.evaluate: RPC timed out: ListFiles'); return files; },
    getTurnState: async () => ({ role: 'assistant', verificationPending: false, cutOff: false, lastAt: null }),
  });
  assert.equal(result.status, 'done');
  await assert.rejects(monitorPendingTurn({ page: fakePage() }, 'p', {
    ...fastMonitor,
    baselineSignature: 'empty',
    listFiles: async () => { throw new Error('Target page, context or browser has been closed'); },
  }), /has been closed/);
});

function harnessDeps(log, messages = [prompt, doneTurn]) {
  return {
    awaitReady: async () => {},
    interruptionState: async () => ({ interrupted: false, resumeButton: null }),
    questionFormVisible: async () => false,
    callOmelette: async (_page, method) => method === 'GetProjectData' ? chat(...messages) : { entries: files },
    monitorPending: () => { log.push('monitor'); return new Promise(() => {}); },
    holdPage: () => { log.push('hold'); },
    isHeldPage: () => false,
    sleep: async () => {},
  };
}

function checkHarness(messages, projectId) {
  const log = [];
  const deps = {
    awaitReady: async () => {},
    interruptionState: async () => ({ interrupted: false, resumeButton: null }),
    questionFormVisible: async () => false,
    verificationBanner: async () => ({ visible: true, rerunButton: { click: async () => { log.push('rerun'); } } }),
    callOmelette: async (_page, method) => method === 'GetProjectData' ? chat(...messages) : { entries: files },
    monitorPending: () => { log.push('monitor'); return new Promise(() => {}); },
    holdPage: () => { log.push('hold'); },
    isHeldPage: () => false,
    sleep: async () => {},
  };
  return { run: () => checkDesign({ page: {}, org: 'o' }, projectId, deps), log };
}

test('Given the background-check banner after a finished turn, when checking, then Re-run check is clicked at most twice', async () => {
  const { run, log } = checkHarness([prompt, doneTurn], 'p-rerun');
  const first = await run();
  assert.equal(first.status, 'generating');
  assert.equal(first.verificationRerun, true);
  assert.deepEqual(log, ['rerun', 'monitor', 'hold']);
  await run();
  const third = await run();
  assert.equal(third.status, 'done');
  assert.equal(log.filter((entry) => entry === 'rerun').length, 2);
});

test('Given the banner on a cut-off turn, when checking, then it reports turn_cut_off without re-running the check', async () => {
  const { run, log } = checkHarness([prompt, doneTurn, prompt, cutOffTurn], 'p-cut');
  const result = await run();
  assert.equal(result.status, 'no_output');
  assert.equal(result.problem, 'turn_cut_off');
  assert.deepEqual(log, []);
});

test('Given a re-run check long after the turn message, when monitoring, then the grace counts from the re-run', async () => {
  let polls = 0;
  const old = { role: 'assistant', verificationPending: true, cutOff: false, lastAt: Date.now() - 30 * 60_000 };
  const result = await monitorPendingTurn({ page: fakePage() }, 'p', {
    ...fastMonitor,
    verifyGraceMs: 60_000,
    verifySince: Date.now(),
    baselineSignature: 'empty',
    listFiles: async () => files,
    getTurnState: async () => (++polls < 5 ? old : { ...old, verificationPending: false }),
  });
  assert.equal(result.status, 'done');
  assert.ok(polls >= 5, `settled after ${polls} polls`);
});

test('Given the Re-run button vanishes before the click, when checking, then the attempt is refunded and the check still classifies', async () => {
  const log = [];
  let clicks = 0;
  const flaky = async () => ({ visible: true, rerunButton: { click: async () => { clicks += 1; if (clicks === 1) throw new Error('locator.click: Timeout 15000ms exceeded'); log.push('rerun'); } } });
  const deps = { verificationBanner: flaky };
  const first = await checkDesign({ page: {}, org: 'o' }, 'p-vanish', { ...harnessDeps(log), ...deps });
  assert.equal(first.status, 'done');
  const second = await checkDesign({ page: {}, org: 'o' }, 'p-vanish', { ...harnessDeps(log), ...deps });
  assert.equal(second.verificationRerun, true);
  assert.equal(second.verificationRerunAttempts, 1);
});
