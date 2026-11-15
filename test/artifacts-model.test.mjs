import test from 'node:test';
import assert from 'node:assert/strict';
import { matchEffortOption, parseModelRequest, selectModelCandidate } from '../src/model.mjs';
import { applyDesignSystemArtifacts, applyModelArtifacts, applyEffortArtifacts, sendPrompt } from '../src/artifacts/composer.mjs';

for (const [effort, index] of [['low', 0], ['medium', 1], ['high', 2], ['xhigh', 3], ['max', 4]]) {
  test(`Given Korean effort labels, when selecting ${effort}, then its radio is matched`, () => {
    const labels = ['낮음', '중간권장', '높음', '엑스트라', '최대 6× 이상 사용량'];
    const selected = matchEffortOption(labels, effort);
    assert.equal(selected.index, index);
  });
}
test('Given artifact model labels, when selecting opus, then the newest family version is used', () => {
  const labels = ['Fable 5.1', 'Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5'];
  const selected = selectModelCandidate(labels, parseModelRequest('opus'));
  assert.equal(selected.uiLabel, 'Opus 5.5');
  assert.equal(selected.apiId, 'claude-opus-5-5');
});
test('Given multiple versions, when requesting a pinned version, then newer alternatives are not selected', () => {
  const selected = selectModelCandidate(['Opus 5.1', 'Opus 5.5'], parseModelRequest('opus-5.1'));
  assert.equal(selected.index, 0);
});
test('Given an unavailable family, when selecting it, then selection fails', () => {
  assert.throws(() => selectModelCandidate(['Opus 5.5'], parseModelRequest('sonnet')), /not available/);
});

// A DOM-level fake that mirrors the measured background-tab behaviour (2026-10-09): Escape never closes a
// popup, toggling the trigger flips aria-expanded, and a closed popup stays mounted with data-closed.
// The design-system menu mirrors the live composer measured 2026-10-10: a plain click on an unchecked row
// selects only that row ("Enter selects only this one"), a click on a checked row unchecks it, and with
// nothing selected the trigger reads "No design system".
// `more` mirrors a conversation composer measured 2026-11-15: the top level lists only the current model
// and every other model sits in the nested "더 많은 모델" menu, whose radio click selects it and closes the menu.
// `noEffort` mirrors a conversation backed by a Cowork session (measured 2026-11-15): its model menu has no effort item.
async function withComposer(action, { systems = ['Default', 'Brand'], checked = [0, 1], confirmEfforts = [], more = null, noEffort = false } = {}) {
  const state = { ds: false, model: false, effort: false, more: false, everOpened: new Set(), dialog: null };
  let text = '';
  let checkedModel = 0;
  let checkedEffort = 1;
  const checkedSystems = new Set(checked);
  const commands = [];
  const MODELS = more ? ['Opus 5.5', ...more] : ['Fable 5.1', 'Opus 5.5'];
  const EFFORTS = ['낮음', '중간', '높음', '엑스트라', '최대 6× 이상 사용량'];
  const menu = (key) => ({ hasAttribute: (name) => name === 'data-open' ? state[key] : name === 'data-closed' ? !state[key] : false });
  const element = (label, onClick, { checked = false, popup = null, attrs = {} } = {}) => ({
    innerText: label, getClientRects: () => [1], disabled: false,
    getAttribute: (name) => name === 'aria-checked' ? String(checked) : (attrs[name] ?? null),
    closest: (selector) => (selector === '[role=menu]' && popup ? menu(popup) : null),
    click: onClick, focus: () => {},
  });
  const mounted = (key) => state[key] || state.everOpened.has(key);
  const toggle = (key) => { state[key] = !state[key]; if (state[key]) state.everOpened.add(key); if (key === 'model' && !state.model) { state.effort = false; state.more = false; } };
  const picker = () => element(checkedSystems.size ? `Design system:\n${[...checkedSystems].map((index) => systems[index]).join(', ')}\n\uE027` : 'No design system\n\uE027', () => toggle('ds'), { attrs: { 'aria-expanded': String(state.ds) } });
  const systemRow = (name, index) => {
    const on = checkedSystems.has(index);
    const label = on ? `\uE03B\n${name}\n, open in a new tab, right arrow\n\uE00E` : `${name}\n, Enter selects only this one, Shift+Enter adds it\n, open in a new tab, right arrow\n\uE00E`;
    return element(label, () => { if (on) checkedSystems.delete(index); else { checkedSystems.clear(); checkedSystems.add(index); } }, { checked: on, popup: 'ds' });
  };
  const modelRadio = (label, index) => element(label, () => { checkedModel = index; state.model = false; state.effort = false; state.more = false; }, { checked: checkedModel === index, popup: 'model' });
  const modelRadios = () => MODELS.map(modelRadio).filter((_, index) => !more || index === checkedModel);
  const moreRadios = () => MODELS.map(modelRadio).filter((_, index) => index !== checkedModel);
  const submenu = (label, key, other) => element(label, () => { state[key] = true; state[other] = false; state.everOpened.add(key); }, { popup: 'model' });
  const effortRadios = () => EFFORTS.map((label, index) => element(label, () => {
    state.model = false; state.effort = false;
    if (confirmEfforts.includes(index)) state.dialog = index; else checkedEffort = index;
  }, { checked: checkedEffort === index, popup: 'effort' }));
  // Mirrors the test-id-less "중간 노력 수준을 권장합니다" dialog measured on the sub account (2026-10-27).
  const dialogButtons = () => state.dialog === null ? [] : [
    element('', () => { state.dialog = null; }, { attrs: { 'aria-label': '닫기' } }),
    element(`${EFFORTS[state.dialog].split(' ')[0]} 사용`, () => { checkedEffort = state.dialog; state.dialog = null; }),
    element('중간 사용', () => { checkedEffort = 1; state.dialog = null; }),
  ];
  const query = (selector) => {
    switch (selector) {
      case 'button': return [picker()];
      case '[role=menuitemcheckbox]': return mounted('ds') ? systems.map(systemRow) : [];
      case '[data-testid=model-selector-dropdown]': return [element('Model', () => toggle('model'), { attrs: { 'aria-expanded': String(state.model), 'aria-label': `모델: ${MODELS[checkedModel]} ${EFFORTS[checkedEffort].split(' ')[0]}` } })];
      case '[role=menu][data-open]:not([data-nested]) [role=menuitemradio]': return state.model ? modelRadios() : [];
      case '[role=menu][data-open]:not([data-nested]) [role=menuitem]': return state.model ? [...(noEffort ? [] : [submenu('노력', 'effort', 'more')]), ...(more ? [submenu('더 많은 모델', 'more', 'effort')] : [])] : [];
      case '[role=menu][data-open][data-nested] [role=menuitemradio]': return state.effort ? effortRadios() : state.more ? moreRadios() : [];
      case '[data-testid=confirm-dialog-confirm]': return [];
      case '[role=dialog] button, [role=alertdialog] button': return dialogButtons();
      case '[data-testid=chat-input]': return [element('input', () => {})];
      case '[data-testid=chat-input-send]': return [];
      default: return [];
    }
  };
  const previous = globalThis.document;
  globalThis.document = { querySelectorAll: query, querySelector: (selector) => query(selector)[0], execCommand: (command) => { commands.push(command); } };
  const page = { evaluate: async (fn, arg) => fn(arg), keyboard: { insertText: async (value) => { text = value; }, press: async (key) => { commands.push(key); } } };
  try { await action({ page, checkedSystems, commands, inserted: () => text, state, checked: () => ({ model: checkedModel, effort: checkedEffort }) }); }
  finally { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; }
}

test('Given two preselected systems, when grounding in Brand, then only Brand remains checked', async () => {
  await withComposer(async ({ page, checkedSystems }) => {
    const result = await applyDesignSystemArtifacts(page, 'Brand');
    assert.deepEqual([...checkedSystems], [1]);
    assert.equal(result.name, 'Brand');
  });
});
test('Given selected systems, when opting out, then all systems are unchecked', async () => {
  await withComposer(async ({ page, checkedSystems }) => {
    await applyDesignSystemArtifacts(page, null);
    assert.equal(checkedSystems.size, 0);
  });
});
test('Given a system preselected after the target, when grounding in the target, then the target stays the only selection', async () => {
  await withComposer(async ({ page, checkedSystems }) => {
    const result = await applyDesignSystemArtifacts(page, 'opencode-dashboard Design System');
    assert.deepEqual([...checkedSystems], [1]);
    assert.equal(result.name, 'opencode-dashboard Design System');
  }, { systems: ['crm Design System', 'opencode-dashboard Design System', 'theddari Design System'], checked: [2] });
});
test('Given a differently-cased partial name, when grounding, then the full row name is echoed', async () => {
  await withComposer(async ({ page, checkedSystems }) => {
    assert.equal((await applyDesignSystemArtifacts(page, 'OPENCODE-DASHBOARD')).name, 'opencode-dashboard Design System');
    assert.deepEqual([...checkedSystems], [1]);
  }, { systems: ['crm Design System', 'opencode-dashboard Design System'], checked: [0] });
});
test('Given no system selected, when grounding in Brand, then the No design system trigger is still used', async () => {
  await withComposer(async ({ page, checkedSystems, state }) => {
    assert.equal((await applyDesignSystemArtifacts(page, 'Brand')).name, 'Brand');
    assert.deepEqual([...checkedSystems], [1]);
    assert.equal(state.ds, false);
  }, { checked: [] });
});
test('Given artifact menus, when applying a model and Korean effort, then checked state is verified', async () => {
  await withComposer(async ({ page }) => {
    assert.equal((await applyModelArtifacts(page, parseModelRequest('opus'))).apiId, 'claude-opus-5-5');
    assert.equal(await applyEffortArtifacts(page, 'max'), 'max');
  });
});
test('Given a model listed only under more models, when applying it, then the nested radio is selected', async () => {
  await withComposer(async ({ page, state, checked }) => {
    assert.equal((await applyModelArtifacts(page, parseModelRequest('fable-5.2'))).apiId, 'claude-fable-5-2');
    assert.equal(checked().model, 1);
    assert.equal(state.model, false);
    assert.equal(await applyEffortArtifacts(page, 'extra'), 'extra');
  }, { more: ['Fable 5.2', 'Sonnet 5.5'] });
});
test('Given a model in neither menu, when applying it, then the error lists top-level and nested models', async () => {
  await withComposer(async ({ page, state }) => {
    await assert.rejects(applyModelArtifacts(page, parseModelRequest('haiku')), /Available models: Opus 5\.5, Fable 5\.2, Sonnet 5\.5/);
    assert.equal(state.model, false);
  }, { more: ['Fable 5.2', 'Sonnet 5.5'] });
});
test('Given a model menu without an effort item, when applying effort, then it fails at once and the menu is closed', async () => {
  await withComposer(async ({ page, state }) => {
    await assert.rejects(applyEffortArtifacts(page, 'extra'), /no effort control/);
    assert.equal(state.model, false);
  }, { more: ['Fable 5.2'], noEffort: true });
});
test('Given the effort recommendation dialog, when applying extra, then its extra button confirms the pick', async () => {
  await withComposer(async ({ page, state, checked }) => {
    assert.equal(await applyEffortArtifacts(page, 'xhigh'), 'extra');
    assert.equal(state.dialog, null);
    assert.equal(checked().effort, 3);
  }, { confirmEfforts: [3, 4] });
});
test('Given the model already selected, when applying model then effort, then menus are closed by the trigger, not Escape', async () => {
  await withComposer(async ({ page, state, commands, checked }) => {
    await applyModelArtifacts(page, parseModelRequest('fable'));
    assert.equal(state.model, false);
    assert.equal(await applyEffortArtifacts(page, 'low'), 'low');
    assert.equal(state.model, false);
    assert.deepEqual(checked(), { model: 0, effort: 0 });
    assert.equal(commands.includes('Escape'), false);
  });
});
test('Given a left-open model menu, when applying effort, then it still reaches the effort submenu', async () => {
  await withComposer(async ({ page, state }) => {
    state.model = true; state.everOpened.add('model');
    assert.equal(await applyEffortArtifacts(page, 'high'), 'high');
    assert.equal(state.model, false);
  });
});
test('Given systems grounding, when the picker is toggled, then the popup ends closed', async () => {
  await withComposer(async ({ page, state }) => {
    await applyDesignSystemArtifacts(page, 'Brand');
    assert.equal(state.ds, false);
  });
});
test('Given no send button, when submitting, then text insertion falls back to Enter', async () => {
  await withComposer(async ({ page, commands, inserted }) => {
    await sendPrompt(page, 'prompt');
    assert.equal(inserted(), 'prompt');
    assert.deepEqual(commands, ['selectAll', 'delete', 'Enter']);
  });
});
