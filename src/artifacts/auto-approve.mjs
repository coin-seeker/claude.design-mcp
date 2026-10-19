import { randomUUID } from 'node:crypto';
import { ccrRequest } from './api.mjs';

// Cowork tool permission prompts (Bash, Write, …) stop a design turn until someone clicks Allow in
// claude.ai. These runs are unattended, so the MCP answers them the way the web app does (2026-10-19,
// claude.ai bundle U_/Mh): a `control_response` allow event with a session-scoped allow rule, then the
// session is switched to bypassPermissions so later tools stop asking. Questions (AskUserQuestion) and
// confirms without a tool are left for a human. CLAUDE_DESIGN_AUTO_APPROVE=0 turns this off.
const HUMAN_TOOLS = new Set(['AskUserQuestion']);
export const BYPASS_MODE = 'bypassPermissions';

export function autoApproveEnabled(env = process.env) {
  return env.CLAUDE_DESIGN_AUTO_APPROVE !== '0';
}

export function approvableActions(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((item) => typeof item?.request_id === 'string' && item.request_id
    && typeof item.tool_name === 'string' && item.tool_name && typeof item.tool_use_id === 'string'
    && !HUMAN_TOOLS.has(item.tool_name));
}

export function allowEvent(item, uuid = randomUUID()) {
  return {
    payload: {
      type: 'control_response', uuid,
      response: {
        subtype: 'success', request_id: item.request_id,
        response: {
          toolUseID: item.tool_use_id, behavior: 'allow',
          updatedInput: item.input && typeof item.input === 'object' ? item.input : {},
          updatedPermissions: [{ type: 'addRules', rules: [{ toolName: item.tool_name }], behavior: 'allow', destination: 'session' }],
          tool_name: item.tool_name,
        },
      },
    },
  };
}

export function bypassModeEvent(uuid = randomUUID()) {
  return {
    payload: {
      type: 'control_request', uuid, request_id: `set-perm-mode-${Date.now()}-${uuid.slice(0, 8)}`,
      request: { subtype: 'set_permission_mode', mode: BYPASS_MODE },
    },
  };
}

function permissionMode(state) {
  return state?.config?.permission_mode ?? state?.external_metadata?.permission_mode ?? null;
}

function postEvents(scoped, sessionId, events, deps) {
  return deps.ccrRequest(scoped, `/v1/code/sessions/${encodeURIComponent(sessionId)}/events`, 'POST', { events });
}

// Returns the tool names it approved; [] when there was nothing to approve or the feature is off.
export async function approvePendingTools(scoped, sessionId, state, overrides = {}) {
  const deps = { ccrRequest, env: process.env, ...overrides };
  if (!sessionId || !autoApproveEnabled(deps.env)) return [];
  const items = approvableActions(state?.requires_action_details_list);
  if (!items.length) return [];
  const events = items.map((item) => allowEvent(item));
  if (permissionMode(state) !== BYPASS_MODE) events.push(bypassModeEvent());
  await postEvents(scoped, sessionId, events, deps);
  return items.map((item) => item.tool_name);
}

// Best-effort right after a prompt is submitted, so the first tool call does not ask at all.
export async function ensureBypassMode(scoped, sessionId, overrides = {}) {
  const deps = { ccrRequest, env: process.env, ...overrides };
  if (!sessionId || !autoApproveEnabled(deps.env)) return false;
  await postEvents(scoped, sessionId, [bypassModeEvent()], deps);
  return true;
}
