import { setTimeout as delay } from 'node:timers/promises';
import { homeUrl } from '../backend.mjs';
import { matchDesignSystem } from '../design-system.mjs';
import { extractModelLabel, findModelCandidate, selectModelCandidate, matchEffortOption } from '../model.mjs';
import { artifactUrl } from './listing.mjs';
import { parseDesignLocation } from './surface.mjs';

export const PICKER_MISSING = 'Design system picker is unavailable in this Cowork composer, so the design system cannot be (re)selected for this turn. Omit designSystem, or start a new artifact with design_create.';
// A conversation backed by a Cowork session (opened before the account moved to the chat surface) has no
// effort item in its model menu (measured 2026-11-15); the session keeps the effort it was created with.
export const EFFORT_CONTROL_MISSING = 'This conversation composer has no effort control.';
const MODEL = '[data-testid=model-selector-dropdown]';
// Base UI keeps a closed popup mounted (data-closed) while its exit animation is pending, and a
// background tab never finishes that animation, so only items of an open popup (data-open) count.
const MODEL_RADIOS = '[role=menu][data-open]:not([data-nested]) [role=menuitemradio]';
const MODEL_ITEMS = '[role=menu][data-open]:not([data-nested]) [role=menuitem]';
// Shared by both submenus (effort, more models): only one nested popup is open at a time.
const NESTED_RADIOS = '[role=menu][data-open][data-nested] [role=menuitemradio]';
const DS_OPTIONS = '[role=menuitemcheckbox]';
// The trigger reads "Design system:\n<name>" with a selection and "No design system" without one
// (measured 2026-10-10); "Choose design system" is the older empty label.
// Korean UI (2026-10-15): "디자인 시스템:\n<name>".
const PICKER_TEXT = 'Choose design system|Design system:|No design system|디자인 시스템:|디자인 시스템 선택|디자인 시스템 없음';
const PICKER = { selector: 'button', text: PICKER_TEXT };

async function poll(read, message, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    const value = await read();
    if (value) return value;
    await delay(500);
  } while (Date.now() < deadline);
  throw new Error(typeof message === 'function' ? message() : message);
}

// Self-contained callbacks are serialized by Playwright. No locator actions depend on rAF.
export function domClick(page, target) {
  return page.evaluate(({ selector, text, index = 0 }) => {
    const inOpenPopup = (element) => { const menu = element.closest?.('[role=menu]'); return !menu || menu.hasAttribute('data-open'); };
    const matches = [...document.querySelectorAll(selector)].filter((element) =>
      element.getClientRects().length && inOpenPopup(element) && (!text || new RegExp(text, 'i').test(element.innerText)));
    const element = matches[index];
    if (!element || element.disabled || element.getAttribute('aria-disabled') === 'true') return false;
    element.click();
    return true;
  }, target);
}

async function clickRequired(page, target) {
  await poll(() => domClick(page, target), `Composer control unavailable: ${target.selector}`);
}

function triggerState(page, { selector, text }) {
  return page.evaluate(({ selector, text }) => {
    const trigger = [...document.querySelectorAll(selector)].find((element) =>
      element.getClientRects().length && (!text || new RegExp(text, 'i').test(element.innerText)));
    return trigger ? { expanded: trigger.getAttribute('aria-expanded') === 'true', label: trigger.getAttribute('aria-label') || trigger.innerText || '' } : null;
  }, { selector, text });
}

// Escape does not close these popups in a background tab; toggling the trigger does (aria-expanded).
async function setMenuOpen(page, trigger, open) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const state = await triggerState(page, trigger);
    if (!state) throw new Error(`Composer control unavailable: ${trigger.selector}`);
    if (state.expanded === open) return;
    await domClick(page, trigger);
    await delay(400);
  }
  if ((await triggerState(page, trigger))?.expanded !== open) throw new Error(`Composer menu did not ${open ? 'open' : 'close'}: ${trigger.selector}`);
}

const closeQuietly = (page, trigger) => setMenuOpen(page, trigger, false).catch(() => {});

export async function waitForInput(page) {
  await poll(() => page.evaluate(() => !!document.querySelector('[data-testid=chat-input]')), 'Design composer input unavailable');
}

// Home "new artifact" cards (Slides / Design / Design System) carry no aria-label; their label is
// prefixed with an icon-font glyph and a newline (U+E0B8, seen 2026-10-25), so Private Use Area
// characters are dropped before an exact-label comparison. `ariaLabels` keeps older home layouts working.
function clickHomeCard(page, labels, ariaLabels = []) {
  return page.evaluate(({ labels, ariaLabels }) => {
    const label = (element) => String(element.innerText ?? '').replace(/[\uE000-\uF8FF]/g, '').trim();
    const usable = (element) => element.getClientRects().length && !element.disabled;
    const buttons = [...document.querySelectorAll('button')].filter(usable);
    const button = buttons.find((element) => labels.includes(label(element)))
      ?? buttons.find((element) => ariaLabels.includes(element.getAttribute('aria-label')));
    if (!button) return false;
    button.click();
    return true;
  }, { labels, ariaLabels });
}

// A home card click first routes to a client placeholder id (a57e1d00-0000-…), then replaces it with the id
// returned by POST /api/frame/types/<type>/create about 0.7 s later (measured 2026-12-05). The placeholder is
// unknown to the server (retitle and delete answer 404), so only an id seen on two consecutive polls counts.
const PLACEHOLDER_ARTIFACT = /^a57e1d00-0000-/i;
// Several creates on one Chrome delay the home cards: with five tabs the click landed after 2.4–29.1 s
// (measured 2026-12-06), so the default 30 s poll gave "card unavailable" on the slowest tab.
const HOME_CARD_TIMEOUT_MS = 90_000;
function createdLocation(page, message) {
  let previous = null;
  return poll(() => {
    const location = parseDesignLocation(page.url());
    if (!location || PLACEHOLDER_ARTIFACT.test(location.projectId)) { previous = null; return null; }
    if (previous === location.projectId) return location;
    previous = location.projectId;
    return null;
  }, message);
}

export async function openNewDesign(page) {
  await page.goto(homeUrl(), { waitUntil: 'domcontentloaded' });
  // 2026-11-05 home: a "Design"/"디자인" card. Before that: "Design, New" (en) / "디자인, 신규" (ko) aria-labels.
  await poll(() => clickHomeCard(page, ['Design', '디자인'], ['Design, New', '디자인, 신규']), 'New Design card unavailable', HOME_CARD_TIMEOUT_MS);
  return createdLocation(page, 'New Design artifact URL unavailable');
}

export async function openNewDesignSystem(page) {
  await page.goto('https://claude.ai/artifacts/design', { waitUntil: 'domcontentloaded' });
  await poll(() => clickHomeCard(page, ['Design System', '디자인 시스템']), 'New Design System card unavailable', HOME_CARD_TIMEOUT_MS);
  return createdLocation(page, 'New Design System URL unavailable');
}

export async function openDesignSystemChat(page, artifactId) {
  await page.goto(artifactUrl(artifactId), { waitUntil: 'domcontentloaded' });
  await clickRequired(page, { selector: 'button[aria-label^="Claude와 채팅"], button[aria-label^="Chat with Claude"]' });
  return poll(() => {
    const location = parseDesignLocation(page.url());
    return location?.projectId === artifactId ? location : null;
  }, 'Design System chat URL unavailable');
}

export async function attachFile(page, filePath, name) {
  await page.setInputFiles('[data-testid=file-upload]', filePath);
  await poll(() => page.evaluate((filename) => [...document.querySelectorAll('[data-testid=file-thumbnail]')]
    .some((element) => element.innerText.includes(filename)), name), `Attachment thumbnail unavailable: ${name}`, 60_000);
}

export async function openDesignSession(page, sessionId, projectId) {
  const location = typeof sessionId === 'object' && sessionId !== null ? sessionId : { sessionId, projectId };
  await page.goto(artifactUrl(projectId ?? location.projectId, location.sessionId, location.chatId), { waitUntil: 'domcontentloaded' });
  await waitForInput(page);
  return parseDesignLocation(page.url());
}

export function pickerState(page) {
  return page.evaluate((text) => {
    const button = [...document.querySelectorAll('button')].find((element) =>
      element.getClientRects().length && new RegExp(text).test(element.innerText));
    return { visible: !!button, label: button?.innerText || '' };
  }, PICKER_TEXT);
}

function menuOptions(page, selector) {
  return page.evaluate((query) => [...document.querySelectorAll(query)]
    .filter((element) => { const menu = element.closest?.('[role=menu]'); return element.getClientRects().length && (!menu || menu.hasAttribute('data-open')); })
    .map((element) => ({ label: element.innerText, checked: element.getAttribute('aria-checked') === 'true' })), selector);
}

// A row reads "<check glyph>\n<name>\n, Enter selects only this one, …"; the name is its first real line.
export function designSystemRowName(label) {
  return String(label).replaceAll(/[\uE000-\uF8FF]/gu, '').split('\n').map((line) => line.trim()).find(Boolean) ?? '';
}

async function systemRows(page) {
  return (await menuOptions(page, DS_OPTIONS)).map((row) => ({ name: designSystemRowName(row.label), checked: row.checked }));
}

const checkedKey = (rows) => rows.map((row) => (row.checked ? '1' : '0')).join('');
const selectionError = (wanted, rows) => new Error(`Design system selection was not applied: wanted ${wanted ?? 'no design system'}; options: ${
  rows.map((row) => `${row.name}${row.checked ? ' [checked]' : ''}`).join(', ') || 'none'}`);

export async function applyDesignSystemArtifacts(page, requested) {
  if (!(await pickerState(page)).visible) throw new Error(PICKER_MISSING);
  try {
    await setMenuOpen(page, PICKER, true);
    let rows = await poll(async () => {
      const current = await systemRows(page);
      return current.length ? current : null;
    }, 'Design system options unavailable');
    const match = requested === null ? null : matchDesignSystem(rows.map((row, index) => ({ name: row.name, index })), requested);
    // Echo and verify the row's own name: a partial or differently-cased request is not what the trigger renders.
    const selected = match && { index: match.index, name: rows[match.index].name };
    const wanted = (index) => index === selected?.index;
    // A plain click selects ONLY an unchecked row and unchecks a checked one, so one click can flip
    // other rows too. Re-read the menu after every click instead of trusting the first read.
    for (let step = 0; !rows.every((row, index) => row.checked === wanted(index)); step++) {
      const index = selected && !rows[selected.index].checked ? selected.index : rows.findIndex((row, i) => row.checked && !wanted(i));
      if (index < 0 || step > rows.length) throw selectionError(selected?.name, rows);
      const before = checkedKey(rows);
      let latest = rows;
      await clickRequired(page, { selector: DS_OPTIONS, index });
      rows = await poll(async () => {
        latest = await systemRows(page);
        return latest.length === rows.length && checkedKey(latest) !== before ? latest : null;
      }, () => selectionError(selected?.name, latest).message);
    }
    await setMenuOpen(page, PICKER, false);
    await poll(async () => {
      const state = await pickerState(page);
      return selected ? state.label.includes(selected.name) : /No design system|Choose design system|디자인 시스템 없음|디자인 시스템 선택/.test(state.label);
    }, 'Design system picker label verification failed');
    return { name: selected?.name ?? null };
  } catch (error) {
    await closeQuietly(page, PICKER);
    throw error;
  }
}

// Accounts that never dismissed it get "중간 노력 수준을 권장합니다" after picking Extra/Max (measured on
// sub 2026-10-27): a test-id-less dialog whose "<effort> 사용" button applies the pick and "중간 사용" reverts it.
const DIALOG_BUTTONS = '[role=dialog] button, [role=alertdialog] button';

async function confirmSelection(page, confirmText) {
  // A dialog may mount after the radio click; bound this optional observation to 2 seconds.
  const deadline = Date.now() + 2_000;
  do {
    if (await domClick(page, { selector: '[data-testid=confirm-dialog-confirm]' })) return;
    if (confirmText && await domClick(page, { selector: DIALOG_BUTTONS, text: confirmText })) return;
    await delay(500);
  } while (Date.now() < deadline);
}

const MODEL_TRIGGER = { selector: MODEL };
// The trigger label reads "<model> <effort>" (e.g. "모델: Opus 5.5 낮음"), so it verifies both selections.
const triggerLabel = async (page) => (await triggerState(page, MODEL_TRIGGER))?.label || '';

const MORE_MODELS = '^(더 많은 모델|More models)';
const EFFORT_ITEM = '^(노력|Effort)';

// Same rows and matching as domClick sees, so "present" here means clickable there.
async function hasMenuItem(page, text) {
  return (await menuOptions(page, MODEL_ITEMS)).some((row) => new RegExp(text, 'i').test(row.label));
}

// A conversation composer lists only its current model at the top level and keeps every other model
// under "더 많은 모델" (measured 2026-11-15); a new-chat composer lists the main four at the top.
// Rows come back unfiltered so a candidate index is also the click index.
async function moreModelOptions(page) {
  if (!(await hasMenuItem(page, MORE_MODELS))) return [];
  await clickRequired(page, { selector: MODEL_ITEMS, text: MORE_MODELS });
  const modelRows = async () => {
    const rows = await menuOptions(page, NESTED_RADIOS);
    return rows.some((row) => extractModelLabel(row.label)) ? rows : null;
  };
  try {
    return await poll(modelRows, 'More models submenu unavailable', 2_000);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'More models submenu unavailable') throw error;
    await page.evaluate(({ query, text }) => [...document.querySelectorAll(query)]
      .find((element) => new RegExp(text).test(element.innerText))?.focus(), { query: MODEL_ITEMS, text: MORE_MODELS });
    await page.keyboard.press('ArrowRight');
  }
  return poll(modelRows, 'More models options unavailable');
}

export async function applyModelArtifacts(page, request) {
  try {
    await setMenuOpen(page, MODEL_TRIGGER, true);
    const options = await poll(async () => {
      const rows = await menuOptions(page, MODEL_RADIOS);
      return rows.length ? rows : null;
    }, 'Model options unavailable');
    const labels = options.map((row) => row.label);
    let selected = findModelCandidate(labels, request);
    if (selected) {
      if (!options[selected.index].checked) {
        await clickRequired(page, { selector: MODEL_RADIOS, index: selected.index });
        await confirmSelection(page);
      }
    } else {
      const more = await moreModelOptions(page);
      const moreLabels = more.map((row) => row.label);
      selected = findModelCandidate(moreLabels, request) ?? selectModelCandidate([...labels, ...moreLabels], request);
      await clickRequired(page, { selector: NESTED_RADIOS, index: selected.index });
      await confirmSelection(page);
    }
    await setMenuOpen(page, MODEL_TRIGGER, false);
    await poll(async () => (await triggerLabel(page)).includes(selected.uiLabel), 'Model selection verification failed', 10_000);
    return { uiLabel: selected.uiLabel, apiId: selected.apiId };
  } catch (error) {
    await closeQuietly(page, MODEL_TRIGGER);
    throw error;
  }
}

async function openEffortMenu(page) {
  await setMenuOpen(page, MODEL_TRIGGER, true);
  await poll(async () => (await menuOptions(page, MODEL_RADIOS)).length > 0, 'Model options unavailable');
  try {
    // The items render with the radios; the short wait only covers an item that mounts a moment later.
    await poll(() => hasMenuItem(page, EFFORT_ITEM), EFFORT_CONTROL_MISSING, 1_500);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== EFFORT_CONTROL_MISSING) throw error;
    // Callers may go on to send the prompt after this error, so a menu that will not close must fail instead.
    await setMenuOpen(page, MODEL_TRIGGER, false);
    throw error;
  }
  const item = { selector: MODEL_ITEMS, text: EFFORT_ITEM };
  await clickRequired(page, item);
  try {
    await poll(async () => (await menuOptions(page, NESTED_RADIOS)).length > 0, 'Effort submenu unavailable', 2_000);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'Effort submenu unavailable') throw error;
    await page.evaluate((query) => [...document.querySelectorAll(query)].find((element) => /^(노력|Effort)/.test(element.innerText))?.focus(), MODEL_ITEMS);
    await page.keyboard.press('ArrowRight');
  }
  return poll(async () => {
    const rows = await menuOptions(page, NESTED_RADIOS);
    return rows.some((row) => matchEffortOption([row.label], 'low')) ? rows : null;
  }, 'Effort options unavailable');
}

export async function applyEffortArtifacts(page, effort) {
  try {
    const rows = await openEffortMenu(page);
    const selected = matchEffortOption(rows.map((row) => row.label), effort);
    if (!selected) throw new Error(`Effort "${effort}" not available. Available efforts: ${rows.map((row) => row.label).join(', ')}`);
    if (!rows[selected.index].checked) {
      await clickRequired(page, { selector: NESTED_RADIOS, index: selected.index });
      const word = rows[selected.index].label.trim().split(/\s+/)[0];
      await confirmSelection(page, `^\\s*(${word} 사용|Use ${word})\\s*$`);
    }
    await setMenuOpen(page, MODEL_TRIGGER, false);
    await poll(async () => {
      const words = (await triggerLabel(page)).trim().split(/\s+/);
      return matchEffortOption([words.at(-1) || ''], selected.effort);
    }, 'Effort selection verification failed', 10_000);
    return selected.effort;
  } catch (error) {
    await closeQuietly(page, MODEL_TRIGGER);
    throw error;
  }
}

export async function sendPrompt(page, prompt) {
  await page.evaluate(() => {
    const input = document.querySelector('[data-testid=chat-input]');
    if (!input) throw new Error('Design composer input unavailable');
    input.focus();
    document.execCommand('selectAll');
    document.execCommand('delete');
  });
  await page.keyboard.insertText(prompt);
  if (!(await domClick(page, { selector: '[data-testid=chat-input-send]' }))) await page.keyboard.press('Enter');
}
