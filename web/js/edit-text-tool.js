// Ferramenta Texto do modo Editar (editor.js), carregada pela lista TOOL_MODULES. O texto é escrito num painel que
// abre de baixo e fica acima do teclado virtual (keyboard-panel.js): textarea com letra de 16 px (abaixo disso o iPhone
// dá zoom), tamanho, letra e cor. "Pôr na página" cria a caixa onde a pessoa tocou, ou no meio da página pelo "Novo";
// Enter na caixa, ou um toque a mais nela, reabre o painel. A caixa anda e muda de tamanho como as outras edições.
// Letra que as fontes do PDF não têm (emoji, alfabetos não latinos) é avisada na hora e não entra (edit-text.js).
// O que a pessoa escreve fica só na memória da aba.
import { registerTool, propertyOf } from './editor.js';
import {
  winAnsiText, droppedMessage, textEdit, retext, editTextSize, textOpacity, nearestTextSize, nearestTextOpacity,
  lastTextFamily, rememberTextFamily, ensureTextFont, TEXT_FAMILIES, TEXT_SIZES, TEXT_OPACITIES, TEXT_MAX,
} from './edit-text.js';
import { followKeyboard } from './keyboard-panel.js';
import { t } from './i18n.js';

const state = { size: 14, color: '#000000', opacity: 1 }; // a última escolha, para o próximo texto (família em edit-text.js)
let ui = null; // o painel, montado na primeira vez
let target = null; // {api, index, at}: a edição que o painel muda (index -1: texto novo, no ponto at)
let stop = null; // para de acompanhar o teclado
let before = null; // o que tinha o foco antes de o painel abrir
let chosenColor = state.color;

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (/^(aria|data)-/.test(key) || key === 'role') node.setAttribute(key, value);
    else node[key] = value;
  }
  node.append(...children);
  return node;
}

function build() {
  const viewer = document.querySelector('#viewer');
  const title = el('p', { id: 'text-panel-title', className: 'edit-props-title' });
  const area = el('textarea', {
    id: 'text-input', className: 'text-input', rows: 3, maxLength: TEXT_MAX, spellcheck: true,
    'aria-labelledby': 'text-panel-title', 'aria-describedby': 'text-warning',
  });
  const warning = el('p', { id: 'text-warning', className: 'field-note text-warning', role: 'status' });
  const size = el('select', { id: 'text-size' }, TEXT_SIZES.map((value) => el('option', { value: String(value), textContent: `${value} pt` })));
  const family = el('select', { id: 'text-family' }, Object.entries(TEXT_FAMILIES).map(([value, name]) => el('option', { value, textContent: name })));
  const presetOptions = propertyOf('color').options;
  const presets = new Set(presetOptions.map(([value]) => value.toLowerCase()));
  const customSample = el('span', { className: 'edit-sample edit-sample-custom', 'aria-hidden': 'true' });
  const customInput = el('input', {
    type: 'color', id: 'text-color-custom', className: 'text-color-custom',
    value: state.color, 'aria-label': t('Outra cor'),
  });
  const customLabel = el('label', { className: 'edit-option edit-option-custom', title: t('Outra cor') }, [
    customInput, customSample, el('span', { className: 'text-color-custom-label', textContent: t('Outra cor') }),
  ]);
  const colors = el('fieldset', { className: 'edit-prop edit-prop-swatch' }, [
    el('legend', { textContent: t('Cor') }),
    ...presetOptions.map(([value, name]) => {
      const sample = el('span', { className: 'edit-sample', 'aria-hidden': 'true' });
      sample.style.background = value;
      return el('label', { className: 'edit-option', title: name }, [
        el('input', { type: 'radio', name: 'text-color', value }), sample, el('span', { className: 'sr-only', textContent: name }),
      ]);
    }),
    customLabel,
  ]);
  const opacities = el('fieldset', { className: 'edit-prop edit-prop-opacity' }, [
    el('legend', { textContent: t('Intensidade') }),
    ...TEXT_OPACITIES.map((value) => {
      const label = `${Math.round(value * 100)}%`;
      return el('label', { className: 'edit-option', title: label }, [
        el('input', { type: 'radio', name: 'text-opacity', value: String(value) }),
        el('span', { textContent: label }),
      ]);
    }),
  ]);
  const cancel = el('button', { type: 'button', className: 'btn', textContent: t('Cancelar') });
  const put = el('button', { type: 'button', id: 'text-put', className: 'btn btn-primary' });
  const panel = el('section', { id: 'text-panel', className: 'text-panel', role: 'group', 'aria-labelledby': 'text-panel-title', hidden: true }, [
    title, area, warning,
    el('div', { className: 'text-options' }, [
      el('label', { className: 'field' }, [el('span', { textContent: t('Tamanho') }), size]),
      el('label', { className: 'field' }, [el('span', { textContent: t('Letra') }), family]),
      colors,
      opacities,
    ]),
    el('div', { className: 'sheet-actions' }, [cancel, put]),
  ]);
  viewer.append(panel);

  function setColor(hex) {
    chosenColor = String(hex || '#000000').toLowerCase();
    const isPreset = presets.has(chosenColor);
    for (const input of colors.querySelectorAll('input[type="radio"]')) {
      input.checked = isPreset && input.value.toLowerCase() === chosenColor;
    }
    customInput.value = chosenColor;
    customLabel.classList.toggle('selected', !isPreset);
    customSample.style.background = isPreset ? '' : chosenColor;
  }

  colors.addEventListener('change', (event) => {
    if (event.target.type === 'radio') setColor(event.target.value);
  });
  customInput.addEventListener('input', () => setColor(customInput.value));
  customInput.addEventListener('change', () => setColor(customInput.value));

  // As fontes extras (Carlito, Caladea e Caveat) carregam só quando escolhidas.
  family.addEventListener('change', () => {
    const picked = family.value;
    ensureTextFont(picked).catch(() => {
      if (family.value === picked) warning.textContent = t('Não deu para carregar esta letra. Confira a conexão e tente de novo.');
    });
  });

  // Só as letras que as fontes do PDF têm: o resto sai na hora, com o aviso, e o cursor fica onde estava.
  area.addEventListener('input', () => {
    const { text, dropped } = winAnsiText(area.value);
    if (text !== area.value) {
      const caret = winAnsiText(area.value.slice(0, area.selectionStart)).text.length;
      area.value = text;
      area.setSelectionRange(caret, caret);
    }
    // O aviso fica até a próxima letra recusada (ou até o painel abrir de novo): digitando rápido, dá para ler.
    if (dropped.length) warning.textContent = droppedMessage(dropped);
  });
  // Ctrl+Enter (⌘Enter no Mac) põe na página; Enter sozinho quebra a linha.
  area.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      apply();
    }
  });
  put.addEventListener('click', apply);
  cancel.addEventListener('click', () => close(true));
  // Esc fecha só o painel (antes que a tela cheia pergunte se descarta as edições).
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || panel.hidden || !event.target.closest?.('#viewer')) return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  }, true);
  // O modo Editar fechou (Aplicar, Cancelar, outra página): o painel fecha junto, sem guardar nada.
  const surface = document.querySelector('#edit');
  new MutationObserver(() => {
    if (surface.hidden) close(false);
  }).observe(surface, { attributes: true, attributeFilter: ['hidden'] });
  return { panel, title, area, warning, size, family, colors, opacities, setColor, put };
}

function open(api, index = -1, at = null) {
  ui ??= build();
  const item = index >= 0 ? api.items[index] : null;
  const wasOpen = !ui.panel.hidden;
  // Painel aberto para um texto novo e um toque em outro lugar: o texto escrito continua, e vai para o lugar novo.
  if (!(wasOpen && target?.index < 0 && !item)) ui.area.value = item?.text ?? '';
  target = { api, index, at };
  ui.size.value = String(nearestTextSize(item ? editTextSize(item, api.page) : state.size));
  const pickedFamily = item?.family ?? lastTextFamily();
  ui.family.value = Object.hasOwn(TEXT_FAMILIES, pickedFamily) ? pickedFamily : 'sans';
  ui.setColor(item?.color ?? state.color);
  const opacity = String(nearestTextOpacity(item ? textOpacity(item) : state.opacity));
  for (const input of ui.opacities.querySelectorAll('input')) input.checked = input.value === opacity;
  ui.title.textContent = item ? t('Mudar o texto') : t('Texto novo');
  ui.put.textContent = item ? t('Trocar o texto') : t('Pôr na página');
  ui.warning.textContent = '';
  if (!wasOpen) {
    before = document.activeElement;
    ui.panel.hidden = false;
    stop = followKeyboard(ui.panel);
  }
  ui.area.focus();
  api.say(item ? t('Mude o texto e use "Trocar o texto".') : t('Escreva o texto e use "Pôr na página".'));
}

function close(restore) {
  if (!ui || ui.panel.hidden) return;
  ui.panel.hidden = true;
  stop?.();
  stop = null;
  target = null;
  if (restore && before?.isConnected) before.focus();
  before = null;
}

async function apply() {
  if (!target) return;
  const text = ui.area.value.replace(/^\n+/, '').replace(/\s+$/, '');
  if (!text.trim()) {
    ui.warning.textContent = t('Escreva o texto antes.');
    ui.area.focus();
    return;
  }
  const content = {
    text,
    size: Number(ui.size.value),
    family: ui.family.value,
    color: chosenColor,
    opacity: Number(ui.opacities.querySelector('input:checked')?.value ?? state.opacity),
  };
  const current = target;
  ui.put.disabled = true;
  try {
    await ensureTextFont(content.family);
  } catch {
    ui.put.disabled = false;
    if (target === current) ui.warning.textContent = t('Não deu para carregar esta letra. Confira a conexão e tente de novo.');
    return;
  }
  ui.put.disabled = false;
  if (target !== current) return;
  Object.assign(state, { size: content.size, color: content.color, opacity: content.opacity });
  rememberTextFamily(content.family);
  const { api, index, at } = current;
  close(false);
  if (index >= 0) {
    api.replace(index, retext(api.items[index], content, api.page));
    api.select(index);
    api.say(t('Texto trocado.'));
  } else {
    api.add(textEdit(content, at ?? [0.5, 0.5], api.page), t('Texto na página. Para mudar, toque ou clique nele de novo, ou use Enter.'));
  }
}

registerTool({
  id: 'text', after: 'select', label: t('Texto'), icon: 'text', type: 'text', props: [],
  // Tocar na página abre o painel para um texto novo naquele ponto; tocar num texto abre o painel com ele.
  pointer(api, point, event) {
    const box = event.target.closest?.('.edit-box');
    const index = box ? Number(box.dataset.index) : -1;
    return { up: () => (index >= 0 && api.items[index]?.type === 'text' ? open(api, index) : open(api, -1, point)) };
  },
  keyboard: (api) => open(api),
  open: (api, index) => open(api, index),
  hint: t('Toque ou clique onde vai o texto, ou use "Novo" para pôr no meio da página.'),
});
