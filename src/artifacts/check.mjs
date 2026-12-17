import { setTimeout as delay } from 'node:timers/promises';
import { ensureSession } from '../session.mjs';
import { withRpcPage } from '../operation-pages.mjs';
import { ccrRequest, ArtifactsHttpError } from './api.mjs';
import { readIndex, updateEntry } from './index-store.mjs';
import { classifyArtifactTurn, readAllEvents, readTurnEvents, EMPTY_SIGNATURE, FINISHED_BUCKETS, isActivelyWorking } from './turn.mjs';
import { readChatMessages, classifyChatTurn, findChatWorkspace } from './chat-turn.mjs';
import { approvePendingTools } from './auto-approve.mjs';
import { logEvent } from '../log.mjs';

export { readAllEvents } from './turn.mjs';

// Lazy imports keep classifier/check tests independent of the concurrent T3 work.
const CHECK_DEPS = {
  delay,
  ensureSession,
  withRpcPage,
  ccrRequest,
  readIndex,
  updateEntry,
  findChatWorkspace,
  readAllEvents,
  readTurnEvents,
  readChatMessages,
  approvePendingTools,
  logEvent,
  resolveSessionId: async (scoped, id) => (await import('./listing.mjs')).resolveSessionId(scoped, id),
  readManifest: async (scoped, id) => (await import('./manifest.mjs')).getManifest(scoped, id),
  signature: async (files) => (await import('./manifest.mjs')).artifactSignature(files),
  now: Date.now,
};

export async function artifactsCheck(args = {}, overrides = {}) {
  const deps = { ...CHECK_DEPS, ...overrides };
  const waitSec = Math.min(240, Math.max(0, Math.trunc(Number(args.waitSec) || 0)));
  const includeFiles = args.includeFiles !== false;
  const { signal } = deps;
  const started = deps.now();
  let waitedMs = 0;
  let result = await checkWithRetry(args, deps);
  while (waitSec > 0 && result.status === 'generating' && !signal?.aborted) {
    const remaining = waitSec * 1000 - (deps.now() - started);
    if (remaining <= 0) break;
    const delayMs = Math.min(15_000, remaining);
    try {
      await deps.delay(delayMs, undefined, signal ? { signal } : undefined);
    } catch (error) {
      if (error?.name === 'AbortError') break;
      throw error;
    }
    waitedMs += delayMs;
    if (signal?.aborted) break;
    result = await checkWithRetry(args, deps);
  }
  if (args.waitSec !== undefined) result.waitedSec = Math.round(waitedMs / 1000);
  if (!includeFiles) delete result.files;
  return result;
}

async function checkWithRetry(args, deps) {
  const projectId = String(args.projectId ?? '').trim();
  if (!projectId) throw new Error('projectId is required');
  try {
    return await checkOnce({ ...args, projectId }, deps);
  } catch (error) {
    if (error instanceof ArtifactsHttpError || error?.name === 'NotLoggedInError'
      || !/TimeoutError|signal timed out|Timeout \d+ms exceeded/.test(String(error?.message))) throw error;
    await deps.delay(2000);
    return checkOnce({ ...args, projectId }, deps);
  }
}

// An answered tool prompt resumes the turn, so the check reports it as still generating.
async function autoApprove(scoped, projectId, sessionId, state, deps) {
  try {
    const approved = await deps.approvePendingTools(scoped, sessionId, state, deps);
    if (!approved.length) return state;
    deps.logEvent('artifacts.auto_approved', { projectId, sessionId, tools: approved });
    return { ...state, worker_status: 'running', status_bucket: 'working', requires_action_details_list: [], last_event_at: new Date(deps.now()).toISOString(), autoApproved: approved };
  } catch (error) {
    deps.logEvent('artifacts.auto_approve_failed', { projectId, sessionId, error: String(error?.message ?? error) });
    return state;
  }
}

function checkResult({ state, entry, manifest, signature, now }, turn) {
  const files = manifest.files.filter(({ path }) => path.startsWith('project/'))
    .map(({ path, size, sha256 }) => ({ path: path.slice('project/'.length), size, sha256 }));
  const fileCount = files.length;
  const submittedAt = Date.parse(entry?.submittedAt);
  const progress = {
    workerStatus: state?.worker_status ?? null,
    statusBucket: state?.status_bucket ?? null,
    lastEventAt: state?.last_event_at ?? null,
    elapsedSec: Number.isFinite(submittedAt) ? Math.max(0, Math.floor((now - submittedAt) / 1000)) : null,
    changedFromSubmit: entry?.lastSubmitSignature == null ? null
      : signature !== EMPTY_SIGNATURE && signature !== entry.lastSubmitSignature,
    fileCount,
  };
  return {
    backend: 'artifacts', ...turn, ...(state?.autoApproved ? { autoApproved: state.autoApproved } : {}),
    files, fileCount, progress, answeredQuestions: false, checkPath: 'artifacts', signature,
    remoteUpdatedAt: new Date(manifest.updatedAt).toISOString(),
  };
}

async function checkOnce(args, deps) {
  const { projectId } = args;
  const session = await deps.ensureSession({ visible: false });
  return deps.withRpcPage(session, async (page) => {
    const scoped = { ...session, page };
    const indexed = deps.readIndex().byArtifact[projectId];
    if (indexed?.surface === 'chat' && indexed.chatId) {
      const [messages, manifest] = await Promise.all([
        deps.readChatMessages(scoped, indexed.chatId, deps), deps.readManifest(scoped, projectId),
      ]);
      const signature = await deps.signature(manifest.files);
      let state;
      let workspace;
      try {
        if (!indexed.workspaceSessionId) workspace = await deps.findChatWorkspace(scoped, indexed.chatId, deps);
        const workspaceSessionId = indexed.workspaceSessionId ?? workspace?.id;
        if (workspaceSessionId) {
          if (!indexed.workspaceSessionId) deps.updateEntry(projectId, { workspaceSessionId });
          state = await deps.ccrRequest(scoped, `/v1/code/sessions/${encodeURIComponent(workspaceSessionId)}`);
          state = await autoApprove(scoped, projectId, workspaceSessionId, state, deps);
        }
      } catch (error) {
        deps.logEvent('artifacts.chat_session_unavailable', { projectId, error: error.name });
      }
      const turn = classifyChatTurn({ messages, signature, session: state, submitSignature: indexed.lastSubmitSignature, now: deps.now(), sessionStallMs: deps.stallMs, ...(deps.chatStallMs === undefined ? {} : { stallMs: deps.chatStallMs }) });
      // Long tool calls can leave last_event_at frozen while the conversation is still live.
      if (turn.status === 'stalled' && isActivelyWorking(state)) {
        try {
          const live = workspace ?? await deps.findChatWorkspace(scoped, indexed.chatId, deps);
          if (live?.running && live.id === (indexed.workspaceSessionId ?? workspace?.id)) turn.status = 'generating';
        } catch (error) {
          deps.logEvent('artifacts.chat_liveness_unavailable', { projectId, error: error.name });
        }
      }
      return checkResult({ state, entry: indexed, manifest, signature, now: deps.now() }, { projectId, ...turn });
    }
    const sessionId = await deps.resolveSessionId(scoped, projectId);
    if (!sessionId) throw new Error(`no Cowork session found for artifact ${projectId}`);
    const [rawState, manifest] = await Promise.all([
      deps.ccrRequest(scoped, `/v1/code/sessions/${encodeURIComponent(sessionId)}`),
      deps.readManifest(scoped, projectId),
    ]);
    const state = await autoApprove(scoped, projectId, sessionId, rawState, deps);
    const idle = state.worker_status === 'idle' && FINISHED_BUCKETS.has(state.status_bucket);
    const events = (state.requires_action_details_list?.length || !idle)
      ? [] : await deps.readTurnEvents(scoped, sessionId, { ccrRequest: deps.ccrRequest });
    const signature = await deps.signature(manifest.files);
    const entry = deps.readIndex().byArtifact[projectId];
    const turn = classifyArtifactTurn({
      session: state, events, signature, submitSignature: entry?.lastSubmitSignature,
      now: deps.now(), stallMs: deps.stallMs,
    });
    return checkResult({ state, entry, manifest, signature, now: deps.now() }, { projectId, sessionId, ...turn });
  });
}
