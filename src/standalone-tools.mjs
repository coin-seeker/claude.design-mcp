import { decodeProjectData, decodeToBuffer, sanitizeName } from './helpers.mjs';
import { DEFAULT_MODEL, applyEffortToPage, applyModelToPage, rememberProjectEffort, resolveEffort, resolveOptionalModel, withResolvedModel } from './model.mjs';
import { applyDesignSystem, assertDesignSystemChoice, designSystemChoiceEcho, designSystemHook } from './design-system.mjs';
import { checkDesign } from './check.mjs';
import { checkDesignRpc } from './check-rpc.mjs';
import { listDesignSystems } from './list-systems.mjs';
import { listLimit, readListing } from './list-details.mjs';
import { previewProject } from './preview.mjs';
import { validateClip } from './preview-capture.mjs';
import { editProjectFile, getProjectFile, isTextProjectFile } from './project-file.mjs';
import { listAllFiles, listProjects, pullProject, resolveProject, deleteProject } from './pull.mjs';
import { omelette } from './rpc.mjs';
import { awaitDesignReady, ensureSession, hasHeldProjectPage, loginHelp, withOperationPage, withProjectOperationPage, withRpcPage } from './session.mjs';
import { runDesignSync } from './sync.mjs';
import { runGenerateTurn } from './turn.mjs';
import { generateVariants } from './variants.mjs';
export { createPool, variantPrompt } from './variants.mjs';
const LOGIN_TIMEOUT_MS = 180_000;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Every tool takes an optional `caller` ({ directory, sessionID, agent, project? }): transport metadata the
// client injects for the call history. The dispatcher strips it, so no handler ever receives it as an argument.
const CALLER_PROPERTY = { caller: { type: 'object' } };
const EFFORT_PROPERTY = { type: 'string', description: 'Composer effort: low | medium | high | extra | max (xhigh is an alias of extra). Defaults to extra. If the composer cannot be set to the effort (explicit or default) the call fails before the prompt is sent; question-form Continue and interruption Resume re-apply it after a page reload.' };
const schema = (properties, required = []) => ({ type: 'object', properties: { ...properties, ...CALLER_PROPERTY, account: { type: 'string' } }, required });
export const STANDALONE_TOOLS = [
  { name: 'design_login', description: 'Open Chrome for claude.ai/design login and report the active account.', inputSchema: schema({ timeoutSec: { type: 'integer' } }) },
  { name: 'design_list', description: 'List Claude Design projects from the logged-in web account. Read-only RPC in an existing background claude.ai page; never opens, focuses, or navigates a visible tab. Optional limit reads only the first N projects (ListProjects is ordered favourites first, then most recently viewed); with details:true, detailsFor restricts file stats to those projectIds.', inputSchema: schema({ details: { type: 'boolean' }, limit: { type: 'number' }, includeDesignSystems: { type: 'boolean' }, detailsFor: { type: 'array', items: { type: 'string' } } }) },
  { name: 'design_create', description: 'Create a Claude Design project and submit the initial prompt through the composer. With an explicit name, an existing project of that name is reused unless fresh is true. Grounding is mandatory: pass exactly one of designSystem (a name from design_system_list / list_claude_synced_systems) or withoutDesignSystem: true (optionally with withoutDesignSystemReason), never both, never neither. The call is refused before any browser or project is created.', inputSchema: schema({ prompt: { type: 'string' }, name: { type: 'string' }, wait: { type: 'boolean' }, model: { type: 'string' }, effort: EFFORT_PROPERTY, designSystem: { type: 'string' }, withoutDesignSystem: { type: 'boolean' }, withoutDesignSystemReason: { type: 'string' }, fresh: { type: 'boolean' }, attachments: { type: 'array', items: { type: 'string' }, description: 'Local file paths (e.g. screenshots) uploaded with the initial prompt; artifacts backend, new artifacts only.' } }, ['prompt']) },
  { name: 'design_iterate', description: 'Submit a follow-up prompt to an existing Claude Design project. designSystem only works while the project has produced no design yet, because claude.ai hides the composer picker afterwards.', inputSchema: schema({ projectId: { type: 'string' }, prompt: { type: 'string' }, wait: { type: 'boolean' }, model: { type: 'string' }, effort: EFFORT_PROPERTY, designSystem: { type: 'string' } }, ['projectId', 'prompt']) },
  { name: 'design_pull', description: 'Pull one Claude Design project by projectId or exact name into a local directory. Read-only RPC in an existing background claude.ai page; never opens, focuses, or navigates a visible tab.', inputSchema: schema({ projectId: { type: 'string' }, name: { type: 'string' }, dir: { type: 'string' }, zip: { type: 'boolean' } }) },
  { name: 'design_preview', description: 'Render a project HTML with its project assets to a PNG for visual review; renders headless. path accepts ?query/#hash; optional clip crops in CSS px. Captures are capped at 20000px high and 10000px wide (40M pixels) and report truncation when capped. Read-only RPC in an existing background claude.ai page; never opens, focuses, or navigates a visible tab.', inputSchema: schema({ projectId: { type: 'string' }, name: { type: 'string' }, path: { type: 'string' }, dir: { type: 'string' }, width: { type: 'number' }, height: { type: 'number' }, clip: { type: 'object', description: 'CSS px; bounds <= 10000w/20000h, area <= 40M pixels.', required: ['x', 'y', 'width', 'height'], properties: { x: { type: 'number', minimum: 0 }, y: { type: 'number', minimum: 0 }, width: { type: 'number', exclusiveMinimum: 0, maximum: 10000 }, height: { type: 'number', exclusiveMinimum: 0, maximum: 20000 } } } }) },
  { name: 'design_get', description: 'Read one file from a Claude Design project. Read-only RPC in an existing background claude.ai page; never opens, focuses, or navigates a visible tab.', inputSchema: schema({ projectId: { type: 'string' }, path: { type: 'string' } }, ['projectId', 'path']) },
  { name: 'design_status', description: 'Summarize project data, chat count, and last message role. Read-only RPC in an existing background claude.ai page; never opens, focuses, or navigates a visible tab.', inputSchema: schema({ projectId: { type: 'string' } }, ['projectId']) },
  { name: 'design_history', description: 'Prompt history requires the artifacts backend.', inputSchema: schema({ projectId: { type: 'string' } }, ['projectId']) },
  { name: 'design_check', description: 'Poll the completion state of a pending design generation. RPC-first; falls back to the project page only for pending questions or interruptions. Returns status: generating | awaiting_input | done | no_output | interrupted | stalled | resume_exhausted.', inputSchema: schema({ projectId: { type: 'string' } }, ['projectId']) },
  { name: 'design_edit', description: 'Apply direct string edits to one Claude Design project file. Focus-free RPC in an existing background claude.ai page; never opens, focuses, or navigates a visible tab.', inputSchema: schema({ projectId: { type: 'string' }, path: { type: 'string' }, edits: { type: 'array' } }, ['projectId', 'path', 'edits']) },
  { name: 'design_delete', description: 'Delete one Claude Design project. Only call with confirm:true when the user explicitly asked to delete the project. Focus-free RPC in an existing background claude.ai page; never opens, focuses, or navigates a visible tab.', inputSchema: schema({ projectId: { type: 'string' }, confirm: { type: 'boolean' } }, ['projectId']) },
  { name: 'design_variants', description: 'Generate multiple design variants of one prompt in parallel (max 3 concurrent), each as its own project, optionally with preview screenshots. designSystem grounds every variant in the same account design system. Grounding is mandatory: pass exactly one of designSystem or withoutDesignSystem: true (optionally with withoutDesignSystemReason), never both, never neither. The whole fan-out is refused before any project is created.', inputSchema: schema({ prompt: { type: 'string' }, count: { type: 'number' }, axis: { type: 'string' }, name: { type: 'string' }, preview: { type: 'boolean' }, model: { type: 'string' }, designSystem: { type: 'string' }, withoutDesignSystem: { type: 'boolean' }, withoutDesignSystemReason: { type: 'string' } }, ['prompt']) },
  { name: 'design_system_sync', description: 'Sync a materialized design-system package directory to claude.ai using Claude Code /design-sync. The package must contain package.json and styles.css.', inputSchema: schema({ dir: { type: 'string' }, model: { type: 'string', description: `Artifacts sync model (default ${DEFAULT_MODEL}); standalone ignores this.` }, effort: { type: 'string', description: 'Artifacts sync effort (default extra); standalone ignores this.' }, timeoutMs: { type: 'number', description: 'Sync timeout in milliseconds (default 900000).' }, verifyOnly: { type: 'boolean', description: 'Artifacts only: compare the published files with the package and return {verifyOnly, exists, verified} without opening a chat, zipping or publishing.' } }, ['dir']) },
  { name: 'design_system_list', description: 'List the claude.ai design systems visible to the logged-in account. Read-only RPC in an existing background claude.ai page; never opens, focuses, or navigates a visible tab.', inputSchema: schema({}) },
  { name: 'design_usage', description: 'Daily Artifact publish usage per account requires the artifacts backend.', inputSchema: schema({ refresh: { type: 'boolean' } }) },
  { name: 'design_accounts', description: 'Account login and quota status requires the artifacts backend.', inputSchema: schema({ refresh: { type: 'boolean' }, includeUsage: { type: 'boolean' }, model: { type: 'string' } }) },
];
function requireString(value, name) {
  const text = String(value ?? '').trim();
  if (!text) throw new Error(`${name} is required`);
  return text;
}
function derivedName(prompt, name) {
  return sanitizeName(name || String(prompt).replace(/\s+/g, ' ').slice(0, 64));
}
async function design_login() {
  const deadline = Date.now() + LOGIN_TIMEOUT_MS;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const session = await ensureSession({ visible: true, force: true });
      return { loggedIn: true, email: session.me?.email, org: session.org };
    } catch (error) {
      last = error;
      await delay(2_000);
    }
  }
  throw last || new Error(loginHelp('login did not complete before timeout'));
}
const READ_DEPS = { ensureSession, withRpcPage, resolveProject, listProjects, pullProject, getProjectFile, editProjectFile, deleteProject, previewProject, omelette };
async function design_list(args = {}, overrides = {}) {
  const deps = { ...READ_DEPS, ...overrides };
  const limit = listLimit(args.limit);
  const session = await deps.ensureSession({ visible: false });
  return deps.withRpcPage(session, (page) => readListing({ ...session, page }, args, limit, deps));
}
function recencyKey(project) {
  const value = project?.updatedAt ?? project?.createdAt ?? 0;
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

// Reuse an existing project only when the caller pinned an explicit name and did not ask for a fresh one.
// A derived (prompt-based) name stays create-only so repeated prompts never collide with old work.
export async function findOrCreateProject(scoped, name, args = {}, deps = {}) {
  const list = deps.listProjects || listProjects;
  const call = deps.omelette || omelette;
  if (args.name && args.fresh !== true) {
    const projects = await list(scoped, { refresh: true });
    const target = name.normalize('NFC');
    const matches = (Array.isArray(projects) ? projects : []).filter((project) => String(project?.name ?? '').normalize('NFC') === target);
    const found = matches.length > 1 ? [...matches].sort((a, b) => recencyKey(b) - recencyKey(a))[0] : matches[0];
    if (found?.projectId) return { projectId: String(found.projectId), reused: true };
  }
  const created = await call(scoped.page, 'CreateProject', { name, type: 'PROJECT_TYPE_PROJECT' }, scoped.org);
  return { projectId: requireString(created?.projectId, 'projectId'), reused: false };
}

// One injection point for the two composer flows, so a test can drive them without a browser.
const FLOW_DEPS = { ensureSession, withOperationPage, findOrCreateProject, awaitDesignReady, applyModelToPage, applyEffortToPage, applyDesignSystem, runGenerateTurn, listAllFiles };

function withResolvedGeneration(result, selectedModel, selectedEffort) {
  const resolved = withResolvedModel(result, selectedModel);
  return selectedEffort === null ? resolved : { ...resolved, effort: selectedEffort };
}

export async function design_create(args = {}, overrides = {}) {
  const deps = { ...FLOW_DEPS, ...overrides };
  // First statement on purpose: the choice is settled before a session, a page, or a project exists.
  const choice = assertDesignSystemChoice(args);
  const prompt = requireString(args.prompt, 'prompt');
  const modelRequest = resolveOptionalModel(args.model);
  const effort = resolveEffort(modelRequest, args.effort);
  const session = await deps.ensureSession({ visible: false });
  const name = derivedName(prompt, args.name);
  return deps.withOperationPage(session, async (page) => {
    const scoped = { ...session, page };
    const { projectId, reused } = await deps.findOrCreateProject(scoped, name, args);
    rememberProjectEffort(projectId, effort);
    const wait = args.wait !== false;
    let selectedModel = null;
    let selectedEffort = null;
    const attach = designSystemHook(choice.designSystem, deps.applyDesignSystem);
    const prepareComposer = async (target) => {
      selectedModel = await deps.applyModelToPage(target, modelRequest);
      selectedEffort = effort === null ? null : await deps.applyEffortToPage(target, effort, { required: true });
      await attach.hook?.(target);
    };
    const turn = await deps.runGenerateTurn(scoped, projectId, prompt, { timeoutMs: Number(args.timeoutMs || 360_000), wait, beforeSubmit: prepareComposer });
    const result = { projectId, name, url: `https://claude.ai/design/p/${projectId}`, ...turn, ...attach.attached(), ...designSystemChoiceEcho(choice) };
    if (reused) result.reused = true;
    return withResolvedGeneration(wait ? { ...result, files: await deps.listAllFiles(scoped, projectId) } : result, selectedModel, selectedEffort);
  });
}
export async function design_iterate(args = {}, overrides = {}) {
  const deps = { ...FLOW_DEPS, ...overrides };
  const projectId = requireString(args.projectId, 'projectId');
  const prompt = requireString(args.prompt, 'prompt');
  const modelRequest = resolveOptionalModel(args.model);
  const effort = resolveEffort(modelRequest, args.effort);
  rememberProjectEffort(projectId, effort);
  const session = await deps.ensureSession({ visible: false });
  return deps.withOperationPage(session, async (page) => {
    const scoped = { ...session, page };
    const wait = args.wait !== false;
    let selectedModel = null;
    let selectedEffort = null;
    const attach = designSystemHook(args.designSystem, deps.applyDesignSystem);
    const prepareComposer = async (target) => {
      selectedModel = await deps.applyModelToPage(target, modelRequest);
      selectedEffort = effort === null ? null : await deps.applyEffortToPage(target, effort, { required: true });
      await attach.hook?.(target);
    };
    const turn = await deps.runGenerateTurn(scoped, projectId, prompt, { timeoutMs: Number(args.timeoutMs || 240_000), wait, beforeSubmit: prepareComposer });
    const result = { projectId, ...turn, ...attach.attached() };
    return withResolvedGeneration(wait ? { ...result, files: await deps.listAllFiles(scoped, projectId) } : result, selectedModel, selectedEffort);
  });
}
async function design_pull(args = {}, overrides = {}) {
  const deps = { ...READ_DEPS, ...overrides };
  const session = await deps.ensureSession({ visible: false });
  return deps.withRpcPage(session, async (page) => {
    const scoped = { ...session, page };
    const project = await deps.resolveProject(scoped, { projectId: args.projectId, name: args.name });
    return deps.pullProject(scoped, project, args.dir, { zip: Boolean(args.zip) });
  });
}
async function design_get(args = {}, overrides = {}) {
  const deps = { ...READ_DEPS, ...overrides };
  const projectId = requireString(args.projectId, 'projectId');
  const filePath = requireString(args.path, 'path');
  const session = await deps.ensureSession({ visible: false });
  return deps.withRpcPage(session, async (page) => {
    const file = await deps.getProjectFile({ ...session, page }, projectId, filePath);
    const bytes = decodeToBuffer(file.content || '');
    const contentType = String(file.contentType || 'application/octet-stream');
    if (isTextProjectFile(contentType, filePath)) return { projectId, path: filePath, contentType, version: file.version, text: bytes.toString('utf8') };
    return { projectId, path: filePath, contentType, version: file.version, binary: true, bytes: bytes.length };
  });
}

async function design_status(args = {}, overrides = {}) {
  const deps = { ...READ_DEPS, ...overrides };
  const projectId = requireString(args.projectId, 'projectId');
  const session = await deps.ensureSession({ visible: false });
  return deps.withRpcPage(session, async (page) => {
    const raw = await deps.omelette(page, 'GetProjectData', { projectId }, session.org);
    const data = decodeProjectData(raw);
    const chats = Object.values(data.chats || {});
    const messages = chats.flatMap((chat) => Array.isArray(chat.messages) ? chat.messages : []);
    const last = messages.at(-1) || null;
    return { projectId, chats: chats.length, messages: messages.length, lastMessageRole: last?.role || null };
  });
}

async function design_check(args = {}, overrides = {}) {
  const deps = { ...READ_DEPS, withProjectOperationPage, hasHeldProjectPage, checkDesign, checkDesignRpc, ...overrides };
  const projectId = requireString(args.projectId, 'projectId');
  const session = await deps.ensureSession({ visible: false });
  const uiCheck = async (checkPath) => ({
    ...await deps.withProjectOperationPage(session, projectId, (page) => deps.checkDesign({ ...session, page }, projectId)),
    checkPath,
  });
  if (deps.hasHeldProjectPage(projectId)) return uiCheck('held');
  const result = await deps.withRpcPage(session, (page) => deps.checkDesignRpc({ ...session, page }, projectId));
  return result.fallback ? uiCheck('ui') : result;
}

async function design_edit(args = {}, overrides = {}) {
  const deps = { ...READ_DEPS, ...overrides };
  const projectId = requireString(args.projectId, 'projectId');
  const filePath = requireString(args.path, 'path');
  if (!Array.isArray(args.edits)) throw new Error('edits must be an array');
  const session = await deps.ensureSession({ visible: false });
  return deps.withRpcPage(session, (page) => deps.editProjectFile({ ...session, page }, projectId, filePath, args.edits));
}

// Deletion is irreversible, so it stays behind an explicit confirm flag the caller must opt into.
export async function design_delete(args = {}, overrides = {}) {
  const deps = { ...READ_DEPS, ...overrides };
  if (args.confirm !== true) throw new Error('design_delete requires confirm: true. Only call this when the user explicitly asked to delete the project.');
  const session = await deps.ensureSession({ visible: false });
  const projectId = requireString(args.projectId, 'projectId');
  return deps.withRpcPage(session, (page) => deps.deleteProject({ ...session, page }, projectId));
}

async function design_preview(args = {}, overrides = {}) {
  const clip = validateClip(args.clip);
  const deps = { ...READ_DEPS, ...overrides };
  const session = await deps.ensureSession({ visible: false });
  return deps.withRpcPage(session, async (page) => {
    const scoped = { ...session, page };
    const project = await deps.resolveProject(scoped, { projectId: args.projectId, name: args.name });
    return deps.previewProject(scoped, project.projectId, { path: args.path, out: args.dir, width: args.width, height: args.height, clip, projectName: project.name });
  });
}

export async function design_variants(args = {}, deps = {}) {
  // Gate here rather than inside the fan-out: generateVariants turns a failing create into a per-variant
  // error field, so a rejection down there would read as a partial success instead of a refusal.
  const choice = assertDesignSystemChoice(args);
  return generateVariants({ ...args, ...choice }, {
    create: deps.create || design_create,
    preview: deps.preview || design_preview,
    concurrency: deps.concurrency,
  });
}

async function design_system_list(_args = {}, deps = {}) {
  return listDesignSystems(deps);
}

// The package directory is produced elsewhere (dashboard materializer); this only runs the sync command in it.
async function design_system_sync(args = {}) {
  if (args.verifyOnly) throw new Error('verifyOnly requires the artifacts backend');
  return runDesignSync({ dir: requireString(args.dir, 'dir'), timeoutMs: args.timeoutMs });
}

export const STANDALONE_IMPL = { design_login, design_list, design_create, design_iterate, design_pull, design_preview, design_get, design_status, design_check, design_edit, design_delete, design_variants, design_system_sync, design_system_list,
  design_history: async () => { throw new Error('design_history requires the artifacts backend'); },
  design_usage: async () => { throw new Error('design_usage requires the artifacts backend'); },
  design_accounts: async () => { throw new Error('design_accounts requires the artifacts backend'); },
};
