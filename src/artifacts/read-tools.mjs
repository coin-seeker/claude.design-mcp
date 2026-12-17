import { setTimeout as delay } from 'node:timers/promises';
import { ensureSession, withRpcPage, loginHelp } from '../session.mjs';
import { isTextProjectFile } from '../project-file.mjs';
import { frameRequest, ccrRequest, frameFileUrl } from './api.mjs';
import { resolveTypeSlugs } from './types.mjs';
import { removeEntry, readIndex } from './index-store.mjs';
import { getManifest, resolveFilePath, fetchFileBytes } from './manifest.mjs';
import { listDesigns, withDesignDetails, resolveSessionId, toIso } from './listing.mjs';
import { currentAccount } from '../accounts.mjs';
import { readChatMessages, chatConversation, chatLastMessageRole } from './chat-turn.mjs';
import { maskEmail, writeAccountState } from '../account-state.mjs';

const READ_DEPS = {
  ensureSession, withRpcPage, frameRequest, ccrRequest, resolveTypeSlugs, readIndex, removeEntry,
  getManifest, fetchFileBytes, listDesigns, withDesignDetails, resolveSessionId, readAllEvents, readChatMessages, delay, now: Date.now, writeAccountState,
};

function requireString(value, name) {
  const text = String(value ?? '').trim();
  if (!text) throw new Error(`${name} is required`);
  return text;
}

async function onRpc(deps, fn) {
  const session = await deps.ensureSession({ visible: false });
  return deps.withRpcPage(session, (page) => fn({ ...session, page }));
}

// Self-contained for T3; T8 can inject T4's readAllEvents through the same DI key.
export async function readAllEvents(scoped, sessionId, overrides = {}) {
  const request = overrides.ccrRequest || ccrRequest;
  const events = new Map();
  const cursors = new Set();
  let cursor = null;
  do {
    const query = `limit=100${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`;
    const page = await request(scoped, `/v1/code/sessions/${encodeURIComponent(sessionId)}/events?${query}`);
    if (!Array.isArray(page?.data)) throw new TypeError('Invalid Cowork events page');
    for (const event of page.data) {
      if (typeof event.sequence_num !== 'string' || !/^\d+$/.test(event.sequence_num) || !event.payload) throw new TypeError('Invalid Cowork event');
      if (events.size < 2_000) events.set(event.sequence_num, event);
    }
    cursor = page.next_cursor ?? null;
    if (cursor !== null && cursors.has(cursor)) throw new Error('Cowork events cursor repeated');
    cursors.add(cursor);
  } while (cursor !== null && events.size < 2_000);
  return [...events.values()].sort((a, b) => {
    const left = BigInt(a.sequence_num), right = BigInt(b.sequence_num);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

export async function artifactsList(args = {}, overrides = {}) {
  const deps = { ...READ_DEPS, ...overrides };
  return onRpc(deps, async (scoped) => {
    const items = await deps.listDesigns(scoped, { limit: args.limit, includeDesignSystems: args.includeDesignSystems === true }, deps);
    const detailed = args.details === true ? await deps.withDesignDetails(scoped, items, args.detailsFor, deps) : items;
    return detailed.map((item) => ({ ...item, account: currentAccount() }));
  });
}

export async function artifactsGet(args = {}, overrides = {}) {
  const deps = { ...READ_DEPS, ...overrides };
  const projectId = requireString(args.projectId, 'projectId');
  const path = requireString(args.path, 'path');
  return onRpc(deps, async (scoped) => {
    const manifest = await deps.getManifest(scoped, projectId, deps);
    const file = resolveFilePath(manifest.files, path);
    const bytes = await deps.fetchFileBytes(frameFileUrl(projectId, manifest.ver, file.path, manifest.assetToken), deps.fetchImpl);
    const contentType = file.contentType || 'application/octet-stream';
    const result = { projectId, path, contentType, version: manifest.ver, backend: 'artifacts' };
    return isTextProjectFile(contentType, file.path)
      ? { ...result, text: bytes.toString('utf8') }
      : { ...result, binary: true, bytes: bytes.length };
  });
}

export async function artifactsStatus(args = {}, overrides = {}) {
  const deps = { ...READ_DEPS, ...overrides };
  const projectId = requireString(args.projectId, 'projectId');
  return onRpc(deps, async (scoped) => {
    const entry = deps.readIndex().byArtifact[projectId];
    if (entry?.surface === 'chat' && entry.chatId) {
      const messages = await deps.readChatMessages(scoped, entry.chatId, deps);
      const { workspaceSessionId } = entry;
      let session = null;
      if (workspaceSessionId) {
        try { session = await deps.ccrRequest(scoped, `/v1/code/sessions/${encodeURIComponent(workspaceSessionId)}`); }
        catch { session = null; }
      }
      return { projectId, chats: 1, messages: chatConversation(messages).length, lastMessageRole: chatLastMessageRole(messages),
        account: currentAccount(), backend: 'artifacts', ...(session ? { workspaceSessionId } : {}),
        sessionStatus: session?.status ?? null, workerStatus: session?.worker_status ?? null };
    }
    const sessionId = await deps.resolveSessionId(scoped, projectId, deps);
    if (!sessionId) throw new Error(`no Cowork session found for artifact ${projectId}`);
    const [session, events] = await Promise.all([
      deps.ccrRequest(scoped, `/v1/code/sessions/${encodeURIComponent(sessionId)}`), deps.readAllEvents(scoped, sessionId, deps),
    ]);
    let messages = 0;
    let lastMessageRole = null;
    // Events include non-chat control/system payloads and result markers, not just messages.
    for (const { payload } of events) {
      switch (payload.type) {
        case 'user': messages++; lastMessageRole = 'user'; break;
        case 'assistant': messages++; lastMessageRole = 'assistant'; break;
        case 'result': lastMessageRole = 'assistant'; break;
        default: break;
      }
    }
    return { projectId, chats: 1, messages, lastMessageRole, sessionId, account: currentAccount(), backend: 'artifacts', sessionStatus: session.status, workerStatus: session.worker_status };
  });
}

export async function artifactsSystemList(_args = {}, overrides = {}) {
  const deps = { ...READ_DEPS, ...overrides };
  return onRpc(deps, async (scoped) => {
    const { designSystem } = await deps.resolveTypeSlugs(scoped);
    const response = await deps.frameRequest(scoped, 'GET', `/api/frame/types/${encodeURIComponent(designSystem)}/instances?limit=50`);
    if (!Array.isArray(response?.instances)) throw new TypeError('Invalid Design System instances');
    return response.instances.map((item) => {
      if (typeof item.title !== 'string' || typeof item.slug !== 'string') throw new TypeError('Invalid Design System instance');
      const publishedAt = toIso(item.published_at);
      return { name: item.title, id: item.slug, account: currentAccount(), ...(publishedAt ? { publishedAt } : {}), isDefault: item.slug === response.default?.slug };
    });
  });
}

export async function artifactsDelete(args = {}, overrides = {}) {
  if (args.confirm !== true) throw new Error('design_delete requires confirm: true. Only call this when the user explicitly asked to delete the project.');
  const projectId = requireString(args.projectId, 'projectId');
  const deps = { ...READ_DEPS, ...overrides };
  return onRpc(deps, async (scoped) => {
    await deps.frameRequest(scoped, 'DELETE', `/api/frame/${encodeURIComponent(projectId)}`);
    deps.removeEntry(projectId);
    return { projectId, deleted: true, backend: 'artifacts' };
  });
}

export async function artifactsLogin(args = {}, overrides = {}) {
  const deps = { ...READ_DEPS, ...overrides };
  const deadline = deps.now() + Math.max(30, Math.min(290, Number(args.timeoutSec) || 180)) * 1000;
  let last = null;
  while (deps.now() < deadline) {
    try {
      const session = await deps.ensureSession({ visible: true, force: true });
      const email = await deps.withRpcPage(session, (page) => page.evaluate(async () => {
        const response = await fetch('/api/bootstrap', { credentials: 'include', signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error(`bootstrap HTTP ${response.status}`);
        return /"email_address":"([^"]+)"/.exec(await response.text())?.[1] ?? null;
      }));
      const emailMasked = maskEmail(email);
      deps.writeAccountState(currentAccount(), { loggedIn: true, emailMasked, checkedAt: new Date(deps.now()).toISOString() });
      return { loggedIn: true, email: emailMasked, org: session.org, account: currentAccount(), backend: 'artifacts' };
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      last = error;
      await deps.delay(2_000);
    }
  }
  throw last || new Error(loginHelp('login did not complete before timeout'));
}
