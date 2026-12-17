import fs from 'node:fs';
import path from 'node:path';
import { logEvent } from '../log.mjs';
import { ensureSession } from '../session.mjs';
import { withOperationPage, withRpcPage } from '../operation-pages.mjs';
import { sanitizeName } from '../helpers.mjs';
import { assertDesignSystemChoice, designSystemChoiceEcho } from '../design-system.mjs';
import { resolveOptionalModel, resolveEffort, normalizeEffort } from '../model.mjs';
import { generateVariants } from '../variants.mjs';
import { frameRequest, ccrRequest, ArtifactsHttpError } from './api.mjs';
import { findByName, updateEntry, removeEntry, readIndex } from './index-store.mjs';
import { resolveDesign, resolveSessionId, artifactUrl } from './listing.mjs';
import { getManifest, artifactSignature } from './manifest.mjs';
import { readAllEvents, isRealPrompt, EMPTY_SIGNATURE } from './turn.mjs';
import * as composer from './composer.mjs';
import { confirmSubmitted, monitorUntilSettled, waitForArtifactTurn } from './generation-wait.mjs';
import { artifactIdFromUrl, parseDesignLocation } from './surface.mjs';
import { readChatMessages, chatPromptCount, chatIdle, findWorkspaceSessionId } from './chat-turn.mjs';
import { ensureBypassMode } from './auto-approve.mjs';
import { withPublishGuidance } from './publish-guidance.mjs';

export { confirmSubmitted, monitorUntilSettled } from './generation-wait.mjs';
export { artifactsEdit } from './edit.mjs';

const FLOW_DEPS = {
  ensureSession, withOperationPage, withRpcPage, frameRequest, ccrRequest,
  findByName, updateEntry, removeEntry, readIndex, readChatMessages, findWorkspaceSessionId, resolveDesign, resolveSessionId, getManifest, artifactSignature,
  readAllEvents, ...composer, confirmSubmitted, monitorUntilSettled, waitForArtifactTurn, now: Date.now,
  artifactsIterate, logEvent, ensureBypassMode,
};

// Unattended runs: switch the Cowork session to bypassPermissions as soon as the prompt lands, so tools
// never stop the turn on a permission prompt. Failure only loses the head start — design_check still
// answers any prompt that appears (auto-approve.mjs).
async function bypassPermissions(scoped, projectId, sessionId, deps) {
  if (!sessionId) return;
  try {
    if (await deps.ensureBypassMode(scoped, sessionId, deps)) deps.logEvent('artifacts.bypass_mode_set', { projectId, sessionId });
  } catch (error) {
    deps.logEvent('artifacts.bypass_mode_failed', { projectId, sessionId, error: String(error?.message ?? error) });
  }
}

// A conversation backed by a Cowork session has no effort control in its composer, so the effort cannot be
// set from the page. Its session still runs at the effort it was created with: a call that named no effort
// takes the session's, and a named effort is accepted only when the session already runs at it — otherwise
// the turn fails before the prompt is sent.
async function applyIterateEffort(scoped, sessionId, effort, explicit, deps) {
  try {
    return await deps.applyEffortArtifacts(scoped.page, effort);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== composer.EFFORT_CONTROL_MISSING || !sessionId) throw error;
    const state = await deps.ccrRequest(scoped, `/v1/code/sessions/${encodeURIComponent(sessionId)}`);
    const level = state?.config?.effort_level;
    const actual = typeof level === 'string' && level ? normalizeEffort(level) : null;
    if (actual && !explicit) return actual;
    if (actual !== normalizeEffort(effort)) {
      throw new Error(`Effort "${effort}" cannot be applied: this conversation has no effort control and its session runs at "${actual ?? 'unknown'}"`);
    }
    return actual;
  }
}

function requireString(value, name) {
  const text = String(value ?? '').trim();
  if (!text) throw new Error(`${name} is required`);
  return text;
}

// Checked before any browser work so a typo never leaves a blank artifact behind.
function resolveAttachments(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('attachments must be an array of file paths');
  return value.map((entry) => {
    const file = path.resolve(requireString(entry, 'attachment path'));
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`attachment not found: ${file}`);
    return file;
  });
}

async function finishTurn(scoped, turn, deps) {
  const result = { projectId: turn.projectId, url: artifactUrl(turn.projectId, turn.sessionId, turn.chatId), ...(turn.surface === 'chat' ? {} : { sessionId: turn.sessionId }), backend: 'artifacts', model: turn.model, effort: turn.effort, ...turn.echo };
  if (!turn.wait) {
    deps.monitorUntilSettled(turn.projectId);
    return { ...result, submitted: true, pending: true };
  }
  const settled = await deps.waitForArtifactTurn(scoped, turn, deps);
  if (settled.timedOut) deps.monitorUntilSettled(turn.projectId);
  return { ...result, ...settled };
}

export async function artifactsCreate(args = {}, overrides = {}) {
  const choice = assertDesignSystemChoice(args);
  const deps = { ...FLOW_DEPS, ...overrides };
  const prompt = requireString(args.prompt, 'prompt');
  const request = resolveOptionalModel(args.model);
  const effort = resolveEffort(request, args.effort);
  const attachments = resolveAttachments(args.attachments);
  const name = sanitizeName(args.name || prompt.replace(/\s+/g, ' ').slice(0, 64));
  const session = await deps.ensureSession({ visible: false });
  if (args.name && args.fresh !== true) {
    let existing = deps.findByName(name);
    if (!existing) {
      existing = await deps.withRpcPage(session, async (page) => {
        try { return await deps.resolveDesign({ ...session, page }, { name }, deps); }
        catch (error) {
          if (!(error instanceof Error) || error.message !== `remote project not found by name: ${name}`) throw error;
          return null;
        }
      });
    }
    if (existing) {
      if (attachments.length) throw new Error(`attachments need a new artifact, but "${name}" already exists; use a new name or fresh: true`);
      const result = await deps.artifactsIterate({ projectId: existing.projectId, prompt, model: args.model, effort: args.effort, wait: args.wait, timeoutMs: args.timeoutMs, ...(choice.designSystem ? { designSystem: choice.designSystem } : {}) }, deps);
      return { ...result, ...designSystemChoiceEcho(choice), name, reused: true };
    }
  }
  return deps.withOperationPage(session, async (page) => {
    const scoped = { ...session, page };
    let created;
    let sent = false;
    try {
      created = await deps.openNewDesign(page);
      const { projectId, sessionId } = created;
      deps.updateEntry(projectId, { pendingCreateAt: new Date(deps.now()).toISOString() });
      await deps.frameRequest(scoped, 'POST', `/api/frame/retitle/${encodeURIComponent(projectId)}`, { title: name });
      deps.updateEntry(projectId, { name, sessionId, ...(created.surface ? { surface: created.surface, chatId: created.chatId } : {}) });
      await deps.waitForInput(page);
      const model = await deps.applyModelArtifacts(page, request);
      const selectedEffort = await deps.applyEffortArtifacts(page, effort);
      const system = await deps.applyDesignSystemArtifacts(page, choice.designSystem ?? null);
      for (const file of attachments) await deps.attachFile(page, file, path.basename(file));
      let baseline;
      try { baseline = deps.artifactSignature((await deps.getManifest(scoped, projectId, deps)).files); }
      catch (error) {
        // Only a genuinely not-yet-published empty artifact may lack a manifest.
        if (!(error instanceof ArtifactsHttpError) || error.status !== 404) throw error;
        baseline = EMPTY_SIGNATURE;
      }
      await deps.sendPrompt(page, withPublishGuidance(prompt));
      sent = true;
      deps.updateEntry(projectId, { pendingCreateAt: null });
      await deps.confirmSubmitted(scoped, created.surface === 'chat' ? created : sessionId, 0, deps);
      const workspaceSessionId = created.surface === 'chat'
        ? await deps.findWorkspaceSessionId(scoped, created.chatId, deps).catch(() => null) : null;
      await bypassPermissions(scoped, projectId, created.surface === 'chat' ? workspaceSessionId : sessionId, deps);
      deps.updateEntry(projectId, { ...(workspaceSessionId ? { workspaceSessionId } : {}), lastSubmitSignature: baseline, submittedAt: new Date(deps.now()).toISOString(), promptCountAtSubmit: 1 });
      const echo = system.name ? { designSystem: system.name } : designSystemChoiceEcho(choice);
      const result = await finishTurn(scoped, { ...created, model: model.apiId, effort: selectedEffort, echo, baseline, wait: args.wait !== false, timeoutMs: Number(args.timeoutMs ?? 360_000) }, deps);
      return { ...result, name };
    } catch (error) {
      const location = created ?? parseDesignLocation(page.url?.() ?? '');
      const projectId = location?.projectId ?? artifactIdFromUrl(page.url?.());
      if (projectId && !sent) {
        await deps.frameRequest(scoped, 'DELETE', `/api/frame/${encodeURIComponent(projectId)}`).catch((error) => deps.logEvent('create.cleanup_failed', { projectId, step: 'frame', error: String(error?.message ?? error) }));
        // Deleting the artifact leaves its Cowork session active in the sidebar; the web app deletes it separately.
        if (location?.sessionId) await deps.ccrRequest(scoped, `/v1/code/sessions/${encodeURIComponent(location.sessionId)}`, 'DELETE').catch((error) => deps.logEvent('create.cleanup_failed', { projectId, step: 'session', error: String(error?.message ?? error) }));
        try { deps.removeEntry(projectId); } catch { /* Preserve the original failure on cleanup errors. */ }
      }
      throw error;
    }
  });
}

export async function artifactsIterate(args = {}, overrides = {}) {
  const deps = { ...FLOW_DEPS, ...overrides };
  const projectId = requireString(args.projectId, 'projectId');
  const prompt = requireString(args.prompt, 'prompt');
  const request = resolveOptionalModel(args.model);
  const effort = resolveEffort(request, args.effort);
  const session = await deps.ensureSession({ visible: false });
  const entry = deps.readIndex().byArtifact[projectId];
  const chat = entry?.surface === 'chat' && entry.chatId ? { surface: 'chat', chatId: entry.chatId, sessionId: null, projectId } : null;
  const sessionId = await deps.withRpcPage(session, async (page) => {
    const scoped = { ...session, page };
    if (chat) {
      let state;
      try {
        if (entry.workspaceSessionId) state = await deps.ccrRequest(scoped, `/v1/code/sessions/${encodeURIComponent(entry.workspaceSessionId)}`);
      } catch { /* Fall back to terminal chat messages if the backing session is unavailable. */ }
      if (!chatIdle(await deps.readChatMessages(scoped, chat.chatId, deps), state)) throw new Error(`a turn is still running on ${projectId}; poll design_check first`);
      return null;
    }
    const id = await deps.resolveSessionId(scoped, projectId, deps);
    if (!id) throw new Error(`no Cowork session found for artifact ${projectId}`);
    const state = await deps.ccrRequest(scoped, `/v1/code/sessions/${encodeURIComponent(id)}`);
    if (state.worker_status !== 'idle') throw new Error(`a turn is still running on ${projectId}; poll design_check first`);
    return id;
  });
  return deps.withOperationPage(session, async (page) => {
    const scoped = { ...session, page };
    await deps.openDesignSession(page, chat ?? sessionId, projectId);
    const model = await deps.applyModelArtifacts(page, request);
    let workspaceSessionId = chat ? entry.workspaceSessionId
      ?? await deps.findWorkspaceSessionId(scoped, chat.chatId, deps).catch(() => null) : null;
    const selectedEffort = await applyIterateEffort(scoped, chat ? workspaceSessionId : sessionId, effort, args.effort != null, deps);
    let echo = {};
    if (args.designSystem !== undefined && args.designSystem !== null) {
      if (!(await deps.pickerState(page)).visible) throw new Error(composer.PICKER_MISSING);
      echo = { designSystem: (await deps.applyDesignSystemArtifacts(page, args.designSystem)).name };
    }
    const baseline = deps.artifactSignature((await deps.getManifest(scoped, projectId, deps)).files);
    const before = chat ? chatPromptCount(await deps.readChatMessages(scoped, chat.chatId, deps))
      : (await deps.readAllEvents(scoped, sessionId, deps)).filter(isRealPrompt).length;
    await deps.sendPrompt(page, withPublishGuidance(prompt));
    await deps.confirmSubmitted(scoped, chat ?? sessionId, before, deps);
    if (chat && workspaceSessionId === null) {
      workspaceSessionId = await deps.findWorkspaceSessionId(scoped, chat.chatId, deps).catch(() => null);
    }
    await bypassPermissions(scoped, projectId, chat ? workspaceSessionId : sessionId, deps);
    deps.updateEntry(projectId, { sessionId, ...(chat ? { surface: chat.surface, chatId: chat.chatId } : {}), ...(workspaceSessionId ? { workspaceSessionId } : {}), lastSubmitSignature: baseline, submittedAt: new Date(deps.now()).toISOString(), promptCountAtSubmit: before + 1 });
    return finishTurn(scoped, { projectId, sessionId, ...chat, model: model.apiId, effort: selectedEffort, echo, baseline, wait: args.wait !== false, timeoutMs: Number(args.timeoutMs ?? 240_000) }, deps);
  });
}

export async function artifactsVariants(args = {}, overrides = {}) {
  assertDesignSystemChoice(args);
  const create = overrides.artifactsCreate ?? artifactsCreate;
  const preview = overrides.artifactsPreview ?? (async (input) => (await import('./preview.mjs')).artifactsPreview(input, overrides));
  // Variants submit and return pending ids, like design_create(wait:false): blocking until every
  // generation finished outlived the MCP client timeout in live QA. Poll each id with design_check;
  // there is nothing to preview yet.
  return generateVariants({ ...args, preview: false }, { create: (input) => create({ ...input, wait: false }, overrides), preview, concurrency: overrides.concurrency });
}
