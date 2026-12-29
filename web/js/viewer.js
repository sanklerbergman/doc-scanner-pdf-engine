// Tela cheia de uma página: mostra como ela vai sair no PDF, deixa ajustar o recorte arrastando os quatro
// cantos sobre a foto original, marcar tarjas (retângulos que apagam o que está embaixo, redact.js), editar a página
// (desenho, formas e marcas que ficam fixos no PDF, editor.js), preencher os campos do formulário de uma página de PDF
// (form-panel.js) e copiar o texto da página para a área de transferência.
import { FULL_QUAD, fromRotated, toRotated, isConvex, isFullFrame } from './geometry.js';
import { normalizeRect } from './redact.js';
import {
  replacementLayout, winAnsiText, droppedMessage, lastTextFamily, rememberTextFamily, ensureTextFont, ensurePageTextFonts,
  TEXT_FAMILIES,
} from './edit-text.js';
import { followKeyboard } from './keyboard-panel.js';
import { setupPageZoom, MAX as ZOOM_MAX } from './page-zoom.js';
import { targetAt, replacementMark, fitMark, isSwapMark, applyMarkText } from './replace-text.js';
import { nudgeControls, nudgeOf } from './edit-nudge.js';
import { wordCount } from './page-text.js';
import { redactNote as noteFor, ROOM_NOTE } from './pending-notes.js';
import { t, plural } from './i18n.js';

const SVG = 'http://www.w3.org/2000/svg';

// O texto de uma tarja num SVG do tamanho da caixa dela (replacementLayout, em edit-text.js): na tela, como no PDF.
// page: o tamanho da página em qualquer unidade (a proporção é o que conta). null sem texto.
export function replacementSvg(rect, page) {
  const layout = replacementLayout(rect, page);
  if (!layout) return null;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', layout.viewBox);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  for (const line of layout.lines) {
    const text = document.createElementNS(SVG, 'text');
    text.setAttribute('x', String(line.x));
    text.setAttribute('y', String(line.y));
    text.setAttribute('font-size', String(layout.size));
    text.setAttribute('font-family', layout.font);
    text.setAttribute('fill', layout.color);
    text.setAttribute('textLength', String(line.width));
    text.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    text.textContent = line.text;
    svg.append(text);
  }
  return svg;
}

const $ = (selector) => document.querySelector(selector);
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const CORNERS = [t('Canto superior esquerdo'), t('Canto superior direito'), t('Canto inferior direito'), t('Canto inferior esquerdo')];
const START_INSET = 0.04; // sem recorte ainda: os cantos começam um pouco para dentro, fáceis de pegar
const LOUPE_SIZE = 120; // diâmetro da lupa do recorte, em px da tela
const LOUPE_ZOOM = 3; // ampliação sobre a foto como ela aparece na tela
const VIEW_TAP = 2.25; // o toque na imagem da visualização amplia direto em dois passos do + (1,5 × 1,5)
const LOUPE_GAP = 48; // do dedo até a borda da lupa: o dedo não cobre
const TAP = 6; // px da tela: menos que isso, no canto do recorte, é um toque (escolhe o canto), não um arrasto

/**
 * @param {object} deps
 * @param {(page) => Promise<Blob>} deps.renderProcessed página pronta (recorte + giro + filtro), em boa resolução
 * @param {(page) => boolean} deps.canCrop false para página sem foto (documento do Word, PDF)
 * @param {(page) => string | null} [deps.viewHint] texto de ajuda da tela cheia, se a página pedir um diferente
 * @param {(page) => Promise<Blob>} deps.renderOriginal foto girada, sem recorte nem filtro
 * @param {(page) => number[][] | null} deps.detect cantos do papel nas coordenadas da foto, ou null
 * @param {(page, quad: number[][] | null) => Promise<void>} deps.applyCrop grava o recorte e atualiza a miniatura
 * @param {(page, delta: number) => {page, label: string} | null} deps.step página vizinha (delta -1 ou +1), ou null
 * @param {(page) => Promise<Blob>} deps.renderPlain página como vai sair no PDF, mas sem as tarjas (para editá-las)
 * @param {(page) => string} deps.redactHint texto de ajuda das tarjas para a página
 * @param {(page, list: object[]) => Promise<string | void>} deps.saveRedactions grava as tarjas e atualiza a miniatura;
 *   devolve um aviso para a tela cheia (a página de PDF que vai sair como imagem, sem o OCR)
 * @param {(page, options: {signal: AbortSignal, progress: (message: string) => void, note?: (message: string) => void}) => Promise<string>} deps.copyText
 *   texto da página, sem o que está sob as tarjas (o OCR roda na hora se precisar; signal cancela)
 * @param {(page) => boolean} deps.canCopy false enquanto o app gera o PDF
 * @param {(page) => Promise<{blob: Blob, width: number, height: number, redactions: object[]}>} deps.editBase a
 *   página para o modo Editar: como vai sair no PDF, sem as edições; o tamanho dela em pontos e as tarjas nela
 * @param {(page, list: object[]) => Promise<string | void>} deps.saveEdits grava as edições e atualiza a miniatura;
 *   devolve o aviso para a tela cheia, se alguma tapou conteúdo
 * @param {(page, list: object[]) => Promise<string>} [deps.coverNote] o aviso, se estas edições tapam conteúdo; vazio, não
 * @param {(page) => boolean} [deps.canFill] a página é de um PDF com campos que dá para preencher
 * @param {(page) => Promise<{blob: Blob, width: number, height: number, form: object, index: number, rotation: number}>}
 *   [deps.fillBase] a página para o modo Preencher, como vai sair; o formulário, a página no PDF e o giro do app
 * @param {(page, changes: Map<number, unknown>, problems: object) => Promise<string>} [deps.saveForm] grava os valores
 *   do formulário (form-panel.js) e devolve o aviso
 * @param {(page) => Promise<object[] | null>} [deps.fillText] o texto da página, para os rótulos dos campos
 * @param {(page) => Promise<string | null>} [deps.formHint] a dica da página de PDF sem campos que parece um formulário
 * @param {(page) => void} deps.onClose chamado ao fechar, para devolver o foco ao cartão da página
 */
export function setupViewer({
  renderProcessed, canCrop, viewHint = () => null, renderOriginal, detect, applyCrop, step, renderPlain, redactHint,
  saveRedactions, copyText, canCopy, editBase, saveEdits, coverNote = null, onClose, textTargets = null,
  canFill = () => false, fillBase, saveForm, fillText = async () => null, formHint = async () => null,
}) {
  const dialog = $('#viewer');
  const title = $('#viewer-title');
  const stage = $('#viewer-stage');
  const image = $('#viewer-image');
  const crop = $('#crop');
  const cropImage = $('#crop-image');
  const polygon = $('#crop-polygon');
  // Traço duplo na linha do recorte: um contorno escuro por baixo da linha clara, para ela aparecer (contraste de 3:1)
  // tanto no papel branco quanto no fundo escuro.
  const halo = polygon.cloneNode();
  halo.removeAttribute('id');
  halo.classList.add('crop-halo');
  polygon.before(halo);
  const handles = [...crop.querySelectorAll('.crop-handle')];
  const loupe = $('#crop-loupe');
  const hint = $('#viewer-hint');
  const viewActions = $('#viewer-view-actions');
  const cropActions = $('#viewer-crop-actions');
  const applyButton = $('#crop-apply');
  const prevButton = $('#viewer-prev');
  const nextButton = $('#viewer-next');
  const cropButton = $('#viewer-crop');
  const redact = $('#redact');
  const redactImage = $('#redact-image');
  const redactBoxes = $('#redact-boxes');
  const redactPreview = $('#redact-preview');
  const redactActions = $('#viewer-redact-actions');
  // Aviso fixo do Tarjar em página de PDF (#54), à vista também no Substituir e no Trocar texto. A página
  // da versão anterior não tem o elemento.
  const redactNote = $('#redact-note') ?? {};
  const redactAdd = $('#redact-add');
  const redactUndo = $('#redact-undo');
  const redactApply = $('#redact-apply');
  const redactColors = [$('#redact-black'), $('#redact-white')];
  const redactWrite = $('#redact-write');
  const redactAdjust = $('#redact-adjust');
  const redactAdjustOpen = $('#redact-adjust-open');
  const redactEverywhere = $('#redact-everywhere');
  const textPanel = $('#redact-text-panel');
  const textInput = $('#redact-text');
  const textFamily = $('#redact-text-family');
  const textFamilyField = textFamily.closest('.text-options');
  const textNote = $('#redact-text-note');
  const copyButton = $('#viewer-copy');
  const replaceButton = $('#viewer-replace');
  const redactReplace = $('#redact-replace');
  const redactTargets = $('#redact-targets');
  const textTitle = $('#redact-text-title');
  const editButton = $('#viewer-edit');
  const fillButton = $('#viewer-fill');
  const discard = $('#discard-dialog');
  // Zoom da página (page-zoom.js): os botões ficam na barra do título. No Tarjar e no Editar, a página amplia em
  // passos; na visualização, entre a página inteira e a ampliada (como no toque na imagem).
  const zoom = setupPageZoom({ stage, controls: $('#page-zoom'), say: (message) => { hint.textContent = message; } });
  let viewScale = 1; // o zoom da visualização (setViewZoom)
  function resetViewZoom() {
    viewScale = 1;
    stage.classList.remove('zoomed');
    image.style.width = '';
  }

  let page = null;
  let label = '';
  let points = FULL_QUAD; // cantos sobre a foto girada, de 0 a 1
  let marks = []; // tarjas em edição, de 0 a 1 na página como aparece
  let current = -1; // a tarja selecionada (a última criada ou tocada): a cor e o texto mudam nela
  let markColor = 'black'; // a cor das próximas tarjas
  let stopKeyboard = null; // para de acompanhar o teclado (painel do texto da tarja)
  let token = 0; // invalida renderizações que terminam depois de a pessoa já ter mudado de tela
  let copying = null; // AbortController da cópia do texto em andamento (o OCR pode levar segundos)
  let loupeOwner = null; // ponteiro que arrasta o canto mostrado na lupa
  let pressed = null; // {index, id, x, y, moved}: o canto do recorte sob o ponteiro, antes de saber se é toque ou arrasto
  let armed = -1; // o canto escolhido com um toque: o próximo toque na foto o leva até lá
  let editor = null; // modo Editar (editor.js), carregado na primeira vez
  let filler = null; // modo Preencher (form-panel.js), carregado na primeira vez
  const urls = { view: '', crop: '', redact: '' };
  // Recorte, tarjas ou edição: sem trocar de página.
  const editing = () => !crop.hidden || !redact.hidden || !!editor?.active() || !!filler?.active();

  function setUrl(kind, img, blob) {
    if (urls[kind]) URL.revokeObjectURL(urls[kind]);
    urls[kind] = blob ? URL.createObjectURL(blob) : '';
    if (blob) img.src = urls[kind];
  }

  // Nova tela (outra página, recorte, tarjas ou fechar): o que ainda estava carregando não vale mais, e a cópia do
  // texto em andamento é cancelada (o OCR para na hora).
  function nextToken() {
    copying?.abort();
    copying = null;
    hint.classList.remove('tall');
    fitHint('');
    stopReplacing();
    return ++token;
  }

  // A dica fica alta o bastante para o aviso mais comprido desta tela desde a abertura até trocar de tela: quando o aviso
  // chega, no meio de um arrasto ou não, a foto não muda de tamanho.
  let longest = '';
  let measured = 0; // a largura da dica na medida
  function fitHint(text) {
    longest = text;
    hint.style.minHeight = '';
    if (!text) return;
    const said = hint.textContent;
    hint.textContent = text;
    measured = hint.clientWidth;
    hint.style.minHeight = `${hint.scrollHeight + hint.offsetHeight - hint.clientHeight}px`;
    hint.textContent = said;
  }
  // O aparelho virou, ou a janela mudou de tamanho.
  new ResizeObserver(() => requestAnimationFrame(() => {
    if (longest && hint.clientWidth !== measured) fitHint(longest);
  })).observe(dialog, { box: 'border-box' });

  // Título da tela cheia: o longo ("Tarjas: Página 2 de 10") e, no celular, o curto ("Tarjar · 2/10", css/style.css),
  // que cabe ao lado do zoom e do X (#36). Os números vêm do rótulo da página ("Página 2 de 10" ou "Page 2 of 10").
  function setTitle(long, mode) {
    const [n, total] = label.match(/\d+/g) ?? [];
    title.replaceChildren(
      Object.assign(document.createElement('span'), { className: 'title-long', textContent: long }),
      Object.assign(document.createElement('span'), { className: 'title-short', ariaHidden: 'true', textContent: n ? `${mode} · ${n}/${total}` : long }),
    );
  }

  // startInCrop: abre direto no ajuste do recorte (botão "Recortar" do cartão).
  function open(target, name, startInCrop = false) {
    page = target;
    label = name;
    dialog.showModal();
    if (startInCrop) showCrop();
    else showView();
  }

  // note: aviso que fica na dica depois de carregar (o resultado de "Aplicar" no Preencher). Como ouvinte de clique,
  // recebe o evento: aí não há aviso.
  async function showView(note = '') {
    const mine = nextToken();
    setTitle(label, t('Página'));
    crop.hidden = true;
    cropActions.hidden = true;
    redact.hidden = true;
    redactActions.hidden = true;
    redactNote.hidden = true;
    toggleAdjust(false);
    closeTextPanel(false);
    zoom.detach(redact);
    zoom.detach(crop);
    editor?.close();
    filler?.close();
    viewActions.hidden = false;
    cropButton.hidden = !canCrop(page);
    fillButton.hidden = !canFill(page);
    copyButton.hidden = !canCopy(page) || !clipboardWorks();
    replaceButton.hidden = !textTargets || !canCopy(page);
    updateNav(true);
    image.hidden = false;
    resetViewZoom();
    zoom.view(viewZoom);
    image.src = page.thumbUrl; // aparece na hora; a versão nítida entra em seguida
    image.alt = t('{label}, como vai sair no PDF', { label });
    const message = typeof note === 'string' ? note : '';
    fitHint(message || viewHint(page) || (page.redactions?.length || page.edits?.length ? ROOM_NOTE() : ''));
    hint.textContent = message || t('Carregando em alta qualidade…');
    try {
      const blob = await renderProcessed(page);
      if (mine !== token) return;
      setUrl('view', image, blob);
      // Com a cópia do texto em andamento, o aviso dela continua na tela.
      if (!copying) hint.textContent = message || (viewHint(page) ?? t('É assim que a página vai sair no PDF. Toque ou clique na imagem para ampliar.'));
      // Página de PDF sem campos que parece um formulário: a dica de sempre dá lugar à do Editar → Texto.
      if (!message && !viewHint(page)) {
        formHint(page).then((tip) => {
          if (tip && mine === token && !copying) hint.textContent = tip;
        }, () => {});
      }
    } catch (err) {
      console.error(err);
      if (mine === token && !copying) hint.textContent = t('Mostrando a miniatura (não deu para carregar em alta qualidade).');
    }
  }

  async function showCrop() {
    const mine = nextToken();
    setTitle(t('Recorte: {label}', { label }), t('Recortar'));
    updateNav(false); // no meio do recorte, trocar de página perderia os cantos arrastados
    image.hidden = true;
    viewActions.hidden = true;
    resetViewZoom();
    zoom.view(null);
    hint.textContent = t('Preparando a foto…');
    const blob = await renderOriginal(page);
    if (mine !== token) return;
    points = page.quad
      ? toRotated(page.quad, page.rotation)
      : FULL_QUAD.map(([x, y]) => [x ? 1 - START_INSET : START_INSET, y ? 1 - START_INSET : START_INSET]);
    setUrl('crop', cropImage, blob);
    await cropImage.decode().catch(() => {});
    if (mine !== token) return;
    hideLoupe(); // a tela pode ter fechado no meio de um arrasto
    pressed = null;
    arm(-1);
    crop.hidden = false;
    cropActions.hidden = false;
    const redacted = page.redactions?.length;
    const edited = page.edits?.length;
    hint.textContent = redacted && edited ? t('Arraste os quatro cantos até as bordas do papel. Mudar o recorte apaga as tarjas e as edições desta página.')
      : redacted ? t('Arraste os quatro cantos até as bordas do papel. Mudar o recorte apaga as tarjas desta página.')
      : edited ? t('Arraste os quatro cantos até as bordas do papel. Mudar o recorte apaga as edições desta página.')
      : t('Arraste os quatro cantos até as bordas do papel.');
    // Zoom (page-zoom.js) também no recorte: ajuda a pôr o canto exato na borda do papel. Com zoom 1, a área tem o
    // tamanho da foto na tela (cropBase); os cantos ficam em %, e acompanham sozinhos.
    zoom.attach({
      surface: crop, base: cropBase, resized: () => {}, cancel: cancelCorner,
      focus: () => (armed >= 0 ? points[armed] : null),
    });
    drawPoints();
    handles[0].focus();
  }

  // A pinça do zoom começou com um dedo num canto: o canto para onde está, e a lupa some.
  function cancelCorner() {
    if (pressed) {
      try { handles[pressed.index].releasePointerCapture(pressed.id); } catch { /* o dedo já saiu */ }
      pressed = null;
    }
    hideLoupe();
  }

  // A área de recorte tem exatamente o tamanho da foto na tela: assim "50%" é o meio da foto. O zoom (page-zoom.js)
  // multiplica esse tamanho.
  function cropBase() {
    const margin = 28; // espaço para os cantos não ficarem colados na borda da tela
    const maxW = stage.offsetWidth - margin * 2;
    const maxH = stage.offsetHeight - margin * 2;
    const scale = Math.min(maxW / (cropImage.naturalWidth || 1), maxH / (cropImage.naturalHeight || 1));
    return { width: (cropImage.naturalWidth || 1) * scale, height: (cropImage.naturalHeight || 1) * scale };
  }
  function fitCrop() {
    if (!crop.hidden && cropImage.naturalWidth) zoom.layout();
  }

  function drawPoints() {
    const list = points.map(([x, y]) => `${x * 100},${y * 100}`).join(' ');
    polygon.setAttribute('points', list);
    halo.setAttribute('points', list);
    handles.forEach((handle, i) => {
      handle.style.left = `${points[i][0] * 100}%`;
      handle.style.top = `${points[i][1] * 100}%`;
    });
    const valid = isConvex(points);
    crop.classList.toggle('invalid', !valid);
    applyButton.disabled = !valid;
    if (!valid) hint.textContent = t('Os cantos se cruzaram. Arraste-os de volta para formar um quadrilátero.');
  }

  function movePoint(index, x, y) {
    points = points.map((point, i) => (i === index ? [clamp01(x), clamp01(y)] : point));
    hint.textContent = t('Arraste os quatro cantos até as bordas do papel.');
    drawPoints();
  }

  // Sem arrastar (WCAG 2.5.7): tocar num canto o escolhe, e tocar na foto leva o canto escolhido até ali. Tocar de
  // novo no mesmo canto desiste. O arrasto e a lupa continuam como antes: o canto só anda depois de o dedo andar.
  function arm(index) {
    armed = index;
    handles.forEach((handle, i) => handle.classList.toggle('armed', i === index));
    crop.classList.toggle('armed', index >= 0);
  }

  handles.forEach((handle, index) => {
    handle.setAttribute('aria-label', t('{corner}: arraste, use as setas ou escolha ele e depois o lugar dele na foto', { corner: CORNERS[index] }));
    handle.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      handle.focus();
      pressed = { index, id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
      showLoupe(index, event, crop.getBoundingClientRect());
    });
    handle.addEventListener('pointermove', (event) => {
      if (!handle.hasPointerCapture(event.pointerId)) return;
      const box = crop.getBoundingClientRect();
      if (pressed?.id === event.pointerId && !pressed.moved) {
        if (Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < TAP) return;
        pressed.moved = true;
        arm(-1); // arrastou: o canto escolhido antes (este ou outro) fica para trás
      }
      movePoint(index, (event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
      showLoupe(index, event, box);
    });
    // Soltar sem ter andado é um toque: escolhe o canto (ou desiste, se já era ele).
    handle.addEventListener('pointerup', (event) => {
      if (pressed?.id !== event.pointerId) return;
      const tapped = !pressed.moved;
      pressed = null;
      if (!tapped) return;
      if (armed === index) {
        arm(-1);
        hint.textContent = t('Arraste os quatro cantos até as bordas do papel.');
      } else {
        arm(index);
        hint.textContent = t('{corner} escolhido: agora toque ou clique no lugar da foto para onde ele vai.', { corner: CORNERS[index] });
      }
    });
    // pointerup, pointercancel e perda de captura soltam o canto sozinhos (a captura acaba junto); a lupa some.
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      handle.addEventListener(type, (event) => {
        if (event.pointerId === loupeOwner) hideLoupe();
        if (type !== 'pointerup' && pressed?.id === event.pointerId) pressed = null;
      });
    }
    // Pelas setas a lupa não aparece: nada cobre o canto.
    handle.addEventListener('keydown', (event) => {
      const move = nudgeOf(event.key, event.shiftKey ? 0.05 : 0.01);
      if (!move) return;
      event.preventDefault();
      movePoint(index, points[index][0] + move[0], points[index][1] + move[1]);
    });
  });

  // O toque na foto, com um canto escolhido, leva o canto até ali; o foco fica nele.
  crop.addEventListener('click', (event) => {
    if (armed < 0 || event.target.closest('.crop-handle')) return;
    const box = crop.getBoundingClientRect();
    const index = armed;
    arm(-1);
    movePoint(index, (event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
    handles[index].focus();
    if (isConvex(points)) hint.textContent = t('{corner} no lugar novo.', { corner: CORNERS[index] });
  });

  // ---------- Lupa do recorte ----------
  // O dedo cobre o canto que está arrastando: um círculo longe dele mostra a foto ampliada em volta do canto, com
  // a mira no ponto exato e as duas linhas do recorte que saem dele. Desenha a foto que já está na memória, na
  // resolução dela e na densidade da tela; nada fica guardado.
  loupe.style.width = loupe.style.height = `${LOUPE_SIZE}px`;

  // box: retângulo da área de recorte na tela (do tamanho da foto).
  function showLoupe(index, event, box) {
    loupeOwner = event.pointerId;
    const [x, y] = points[index];
    const corner = { x: box.left + x * box.width, y: box.top + y * box.height };
    // Nem o dedo nem o canto ficam embaixo da lupa (os dois se separam quando o dedo passa da borda da foto).
    const spot = {
      left: Math.min(corner.x, event.clientX), right: Math.max(corner.x, event.clientX),
      top: Math.min(corner.y, event.clientY), bottom: Math.max(corner.y, event.clientY),
    };
    const center = loupeCenter(spot, { width: document.documentElement.clientWidth, height: window.innerHeight });
    loupe.style.left = `${center.x - LOUPE_SIZE / 2}px`;
    loupe.style.top = `${center.y - LOUPE_SIZE / 2}px`;
    drawLoupe(index, box);
    loupe.hidden = false;
  }

  function hideLoupe() {
    loupe.hidden = true;
    loupeOwner = null;
  }

  function drawLoupe(index, box) {
    const side = Math.round(LOUPE_SIZE * (window.devicePixelRatio || 1));
    const dpr = side / LOUPE_SIZE; // px do canvas por px da tela
    if (loupe.width !== side) loupe.width = loupe.height = side;
    const ctx = loupe.getContext('2d');
    ctx.clearRect(0, 0, side, side);
    const width = cropImage.naturalWidth;
    const height = cropImage.naturalHeight;
    // Px do canvas por unidade da área de recorte (0 a 1) e por px da foto original.
    const unitX = box.width * LOUPE_ZOOM * dpr;
    const unitY = box.height * LOUPE_ZOOM * dpr;
    const kx = unitX / width;
    const ky = unitY / height;
    const [cx, cy] = points[index];
    // Trecho da foto em volta do canto, cortado nas bordas dela (fora da foto aparece o fundo do canvas, no CSS).
    const x0 = cx * width - side / 2 / kx;
    const y0 = cy * height - side / 2 / ky;
    const sx = Math.max(0, x0);
    const sy = Math.max(0, y0);
    const ex = Math.min(width, x0 + side / kx);
    const ey = Math.min(height, y0 + side / ky);
    ctx.imageSmoothingQuality = 'high';
    if (ex > sx && ey > sy) ctx.drawImage(cropImage, sx, sy, ex - sx, ey - sy, (sx - x0) * kx, (sy - y0) * ky, (ex - sx) * kx, (ey - sy) * ky);
    // As duas linhas do recorte que saem do canto, na cor do polígono (vermelha quando os cantos se cruzam).
    const at = ([px, py]) => [side / 2 + (px - cx) * unitX, side / 2 + (py - cy) * unitY];
    // Com o mesmo traço duplo da tela: o contorno escuro por baixo.
    ctx.lineJoin = 'round';
    for (const [color, line] of [['rgba(0, 0, 0, 0.8)', 5], [getComputedStyle(polygon).stroke, 2]]) {
      ctx.lineWidth = line * dpr;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(...at(points[(index + 3) % 4]));
      ctx.lineTo(side / 2, side / 2);
      ctx.lineTo(...at(points[(index + 1) % 4]));
      ctx.stroke();
    }
    // Mira: um anel em volta do ponto exato, branco com contorno escuro para aparecer em qualquer foto.
    const ring = 7 * dpr;
    for (const [color, line] of [['rgba(0, 0, 0, 0.6)', 3.5], ['#fff', 1.5]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = line * dpr;
      ctx.beginPath();
      ctx.arc(side / 2, side / 2, ring, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // ---------- Tarjas ----------
  // Arrastar sobre a página marca um retângulo; arrastar uma tarja move ela, e a alça do canto muda o tamanho. Pelo teclado: "Nova tarja" cria uma no meio da página, as setas
  // movem, Shift e setas mudam o tamanho, e Delete remove. Sem arrastar nem teclado: "Nova tarja" e as setas das
  // opções da tarja selecionada (edit-nudge.js), que fazem o mesmo. Nada muda na página até "Aplicar tarjas".

  // Mover e mudar o tamanho da tarja selecionada com toques: o mesmo passo das setas do teclado.
  const redactNudge = nudgeControls({
    act: (kind, dx, dy) => {
      if (current < 0) return;
      nudgeMark(current, kind, dx, dy);
      drawMarks();
      hint.textContent = kind === 'move' ? t('Tarja {n} movida.', { n: current + 1 }) : t('Tarja {n}: tamanho mudado.', { n: current + 1 });
    },
    say: (message) => { hint.textContent = message; },
  });
  $('#redact-adjust-fields').append(redactNudge.element);

  // Painel "Ajustar tarja" (#36): abre de baixo, por cima da página, como o de cor e espessura do Editar.
  function toggleAdjust(open = redactAdjust.hidden) {
    redactAdjust.hidden = !open;
    redactAdjustOpen.setAttribute('aria-expanded', String(open));
    if (open) redactAdjust.querySelector('button:not(:disabled)')?.focus();
  }
  redactAdjustOpen.addEventListener('click', () => toggleAdjust());
  redactEverywhere.addEventListener('change', () => {
    const mark = marks[current];
    if (!mark) return;
    mark.everywhere = redactEverywhere.checked;
    drawMarks();
    hint.textContent = mark.everywhere
      ? t('Ao aplicar, esta tarja vai também para as outras páginas, no mesmo lugar.')
      : t('Esta tarja fica só nesta página.');
  });
  $('#redact-adjust-done').addEventListener('click', () => {
    toggleAdjust(false);
    redactAdjustOpen.focus();
  });

  // replace: abre direto no Trocar texto (o botão da visualização).
  async function showRedact({ replace = false } = {}) {
    const mine = nextToken();
    setTitle(t('Tarjas: {label}', { label }), t('Tarjar'));
    updateNav(false);
    image.hidden = true;
    viewActions.hidden = true;
    resetViewZoom();
    zoom.view(null);
    hint.textContent = t('Preparando a página…');
    let blob;
    try {
      blob = await renderPlain(page);
    } catch (err) {
      console.error(err);
      if (mine === token) hint.textContent = t('Não deu para preparar a página para tarjar.');
      return;
    }
    if (mine !== token) return;
    marks = (page.redactions ?? []).map((rect) => ({ ...rect }));
    current = marks.length - 1;
    setUrl('redact', redactImage, blob);
    await redactImage.decode().catch(() => {});
    if (mine !== token) return;
    redact.hidden = false;
    redactActions.hidden = false;
    redactNote.textContent = noteFor(page);
    redactNote.hidden = !redactNote.textContent; // antes do zoom: a altura dele sai da área da página
    if (redactNote.hidden) redactActions.removeAttribute('aria-describedby');
    else redactActions.setAttribute('aria-describedby', 'redact-note');
    hint.textContent = redactHint(page);
    zoom.attach({
      surface: redact, base: redactBase, resized: () => {}, cancel: cancelDrawing,
      focus: () => (marks[current] ? [(marks[current].x0 + marks[current].x1) / 2, (marks[current].y0 + marks[current].y1) / 2] : null),
    });
    fitRedact();
    drawMarks();
    ensurePageTextFonts([], marks).then(() => {
      if (!redact.hidden) drawMarks();
    }).catch(() => {});
    redactReplace.hidden = !textTargets;
    if (replace && textTargets) {
      redactReplace.focus();
      setReplacing(true);
    } else {
      redactAdd.focus();
    }
  }

  // Com zoom 1, a área das tarjas tem exatamente o tamanho da página na tela, como a do recorte; o zoom
  // (page-zoom.js) multiplica.
  function redactBase() {
    const margin = 8;
    // Sem as barras de rolagem (offsetWidth): com o zoom, a barra que aparece e some mudaria a conta e a página tremeria.
    const scale = Math.min((stage.offsetWidth - margin * 2) / redactImage.naturalWidth, (stage.offsetHeight - margin * 2) / redactImage.naturalHeight);
    return { width: redactImage.naturalWidth * scale, height: redactImage.naturalHeight * scale };
  }
  function fitRedact() {
    if (!redact.hidden && redactImage.naturalWidth) zoom.layout();
  }

  const place = (element, { x0, y0, x1, y1 }) => {
    element.style.left = `${x0 * 100}%`;
    element.style.top = `${y0 * 100}%`;
    element.style.width = `${(x1 - x0) * 100}%`;
    element.style.height = `${(y1 - y0) * 100}%`;
  };

  // A página das tarjas na unidade da imagem: o texto por cima delas guarda a proporção da página.
  const redactPage = () => ({ width: redactImage.naturalWidth || 1, height: redactImage.naturalHeight || 1 });

  // O nome da tarja para o leitor de tela: a cor e o texto escrito nela.
  function markLabel(mark, n) {
    const color = mark.color === 'white' ? t('branca') : t('preta');
    const text = mark.text?.trim();
    return text
      ? t('Tarja {n}, {color}, com o texto "{text}": as setas movem, Shift e setas mudam o tamanho, Delete remove', { n, color, text })
      : t('Tarja {n}, {color}: as setas movem, Shift e setas mudam o tamanho, Delete remove', { n, color });
  }

  // Recria as caixas. focus: posição da tarja que recebe o foco (a recém-criada ou a que mexeu pelo teclado).
  function drawMarks(focus = -1) {
    if (focus >= 0) current = focus;
    if (current >= marks.length) current = marks.length - 1;
    redactBoxes.replaceChildren(...marks.map((mark, i) => {
      const box = document.createElement('div');
      box.className = `redact-box${mark.color === 'white' ? ' white' : ''}${mark.text?.trim() ? ' has-text' : ''}${mark.everywhere ? ' everywhere' : ''}${i === current ? ' selected' : ''}`;
      box.tabIndex = 0;
      box.dataset.index = i;
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', markLabel(mark, i + 1));
      place(box, mark);
      const svg = replacementSvg(mark, redactPage());
      if (svg) box.append(svg);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'redact-remove';
      remove.dataset.index = i;
      remove.textContent = '×';
      remove.setAttribute('aria-label', t('Remover a tarja {n}', { n: i + 1 }));
      box.append(remove);
      // Alça de tamanho (canto de baixo à direita): só aparece na tarja selecionada; arrastar muda o tamanho.
      const grip = document.createElement('span');
      grip.className = 'redact-grip';
      grip.setAttribute('aria-hidden', 'true');
      box.append(grip);
      return box;
    }));
    redactUndo.disabled = !marks.length;
    if (replacing) drawTargets();
    showOptions();
    if (focus >= 0) redactBoxes.children[focus]?.focus();
  }

  // Os botões da cor mostram a da tarja selecionada (ou a das próximas, sem seleção); "Escrever por cima" pede uma.
  function showOptions() {
    const color = marks[current]?.color === 'white' || (current < 0 && markColor === 'white') ? 'white' : 'black';
    for (const button of redactColors) button.setAttribute('aria-pressed', String(button.dataset.color === color));
    // Sem tarja selecionada, escrever, mover e o tamanho não têm em que agir: somem, em vez de ficar apagados (#34).
    redactWrite.disabled = current < 0;
    redactNudge.setDisabled(current < 0);
    redactAdjustOpen.hidden = current < 0;
    if (current < 0) toggleAdjust(false);
    // Repetir nas outras páginas só faz sentido com mais de uma na lista (#37).
    $('#redact-everywhere-field').hidden = !step(page, 1) && !step(page, -1);
    redactEverywhere.checked = !!marks[current]?.everywhere;
    redactEverywhere.disabled = current < 0;
  }

  function selectMark(index) {
    current = index;
    for (const box of redactBoxes.children) box.classList.toggle('selected', Number(box.dataset.index) === index);
    showOptions();
  }

  function removeMark(index) {
    marks.splice(index, 1);
    if (current >= index) current -= 1;
    if (current < 0 && marks.length) current = 0;
    drawMarks(Math.min(index, marks.length - 1));
    if (!marks.length) redactAdd.focus();
    hint.textContent = marks.length ? t('Tarja removida. Ficam {n}.', { n: marks.length }) : t('Tarja removida. Nenhuma tarja nesta página.');
  }

  let drawing = null; // {id, x, y}: ponto onde o dedo (ou o mouse) começou a arrastar
  const pointIn = (event) => {
    const box = redact.getBoundingClientRect();
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
  };
  // Arrastar uma tarja que já existe move ela (com o texto escrito por cima); a alça do canto muda o tamanho. Um toque
  // sem arrastar seleciona. Fora das tarjas, arrastar marca uma nova.
  const DRAG_MIN = 6; // px: abaixo disso é toque, não arrasto
  let dragging = null; // {id, index, kind: 'move'|'grow', x, y, cx, cy, start, moved}
  redact.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.redact-remove') || drawing || dragging) return;
    event.preventDefault();
    finishText();
    redact.setPointerCapture(event.pointerId);
    const { x, y } = pointIn(event);
    const box = event.target.closest('.redact-box:not(.redact-preview)');
    if (box) {
      const index = Number(box.dataset.index);
      // A troca recém-tocada é sempre a última: desfazê-la (finishText) não muda a posição das outras.
      if (!marks[index]) return; // a tarja tocada era a troca que finishText acabou de desfazer
      const kind = event.target.closest('.redact-grip') && index === current ? 'grow' : 'move';
      dragging = { id: event.pointerId, index, kind, x, y, cx: event.clientX, cy: event.clientY, start: { ...marks[index] }, moved: false };
      return;
    }
    drawing = { id: event.pointerId, x, y };
    place(redactPreview, { x0: x, y0: y, x1: x, y1: y });
    redactPreview.classList.toggle('white', markColor === 'white');
    redactPreview.hidden = false;
  });
  redact.addEventListener('pointermove', (event) => {
    if (dragging?.id === event.pointerId) {
      if (!dragging.moved && Math.hypot(event.clientX - dragging.cx, event.clientY - dragging.cy) < DRAG_MIN) return;
      if (!dragging.moved) {
        dragging.moved = true;
        selectMark(dragging.index);
      }
      const { x, y } = pointIn(event);
      const { start } = dragging;
      marks[dragging.index] = start;
      nudgeMark(dragging.index, dragging.kind, x - dragging.x, y - dragging.y);
      place(redactBoxes.children[dragging.index], marks[dragging.index]);
      return;
    }
    if (drawing?.id !== event.pointerId) return;
    const { x, y } = pointIn(event);
    place(redactPreview, { x0: Math.min(x, drawing.x), y0: Math.min(y, drawing.y), x1: Math.max(x, drawing.x), y1: Math.max(y, drawing.y) });
  });
  redact.addEventListener('pointerup', (event) => {
    if (dragging?.id === event.pointerId) {
      const { index, kind, moved } = dragging;
      dragging = null;
      if (!moved) {
        // Toque sem arrastar: seleciona (para mudar a cor, escrever nela ou ajustar). No Trocar texto, o toque num
        // texto já trocado abre o painel de novo, para corrigir.
        selectMark(index);
        if (replacing && marks[index]?.text) {
          openTextPanel();
          return;
        }
        hint.textContent = t('Tarja {n} selecionada: arraste para mover, ou pela alça do canto para mudar o tamanho.', { n: index + 1 });
        return;
      }
      drawMarks(index);
      hint.textContent = kind === 'move' ? t('Tarja {n} movida.', { n: index + 1 }) : t('Tarja {n}: tamanho mudado.', { n: index + 1 });
      return;
    }
    if (drawing?.id !== event.pointerId) return;
    const { x, y } = pointIn(event);
    const rect = normalizeRect({ x0: drawing.x, y0: drawing.y, x1: x, y1: y, ...newColor() });
    drawing = null;
    redactPreview.hidden = true;
    if (!rect) {
      // Toque fora das tarjas, sem arrastar: no Trocar texto, troca o texto tocado; fora dele, nada.
      if (!replacing || !targets) return;
      const target = targetAt(visibleTargets(), x, y, redactPage());
      if (target) replaceTarget(target);
      else hint.textContent = t('Toque ou clique em cima de um dos textos contornados em azul.');
      return;
    }
    marks.push(rect);
    current = marks.length - 1;
    drawMarks();
    hint.textContent = plural(marks.length, '{n} tarja marcada. Ao terminar, use "Aplicar tarjas".', '{n} tarjas marcadas. Ao terminar, use "Aplicar tarjas".');
  });
  // O toque foi cancelado (pelo navegador, ou pelo segundo dedo da pinça do zoom): a tarja em andamento some.
  function cancelDrawing() {
    drawing = null;
    redactPreview.hidden = true;
    if (dragging) {
      // O arrasto da tarja também é desfeito: ela volta para onde estava.
      marks[dragging.index] = dragging.start;
      dragging = null;
      drawMarks();
    }
  }
  redact.addEventListener('pointercancel', cancelDrawing);

  redactBoxes.addEventListener('click', (event) => {
    const remove = event.target.closest('.redact-remove');
    if (!remove) return;
    const mark = marks[Number(remove.dataset.index)];
    finishText(); // pode desfazer a troca recém-tocada e mudar as posições: a tarja é achada de novo
    const index = marks.indexOf(mark);
    if (index >= 0) removeMark(index);
  });
  redactBoxes.addEventListener('keydown', (event) => {
    const box = event.target.closest('.redact-box');
    if (!box || event.target !== box) return;
    const index = Number(box.dataset.index);
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      removeMark(index);
      return;
    }
    const move = nudgeOf(event.key);
    if (!move) return;
    event.preventDefault();
    nudgeMark(index, event.shiftKey ? 'grow' : 'move', move[0], move[1]);
    drawMarks(index);
  });

  // Um passo das setas (do teclado ou das opções): move a tarja sem sair da página e sem mudar o tamanho, ou (grow)
  // leva o canto de baixo à direita, sem deixar a tarja pequena demais.
  function nudgeMark(index, kind, dx, dy) {
    const mark = marks[index];
    let next;
    if (kind === 'grow') {
      next = normalizeRect({ ...mark, x1: mark.x1 + dx, y1: mark.y1 + dy });
    } else {
      const mx = Math.min(1 - mark.x1, Math.max(-mark.x0, dx));
      const my = Math.min(1 - mark.y1, Math.max(-mark.y0, dy));
      next = { ...mark, x0: mark.x0 + mx, y0: mark.y0 + my, x1: mark.x1 + mx, y1: mark.y1 + my };
    }
    if (next) marks[index] = next;
  }

  redactBoxes.addEventListener('focusin', (event) => {
    if (!textPanel.hidden) return; // o painel continua com a tarja dele (textMark); a seleção não muda por baixo
    const box = event.target.closest('.redact-box');
    if (box) selectMark(Number(box.dataset.index));
  });

  // A tarja nova leva a cor escolhida (sem nada: preta).
  const newColor = () => (markColor === 'white' ? { color: 'white' } : {});

  redactAdd.addEventListener('click', () => {
    marks.push({ x0: 0.3, y0: 0.45, x1: 0.7, y1: 0.55, ...newColor() });
    drawMarks(marks.length - 1);
    hint.textContent = t('Tarja criada no meio da página: arraste, use as setas do teclado ou "Ajustar tarja".');
  });
  redactUndo.addEventListener('click', () => {
    if (!textPanel.hidden && fresh) {
      closeTextPanel(false); // desfazer com a troca recém-tocada aberta: desfaz só ela
      return;
    }
    finishText();
    if (!marks.length) return;
    marks.pop();
    current = marks.length - 1;
    drawMarks();
    hint.textContent = marks.length ? t('Última tarja desfeita.') : t('Última tarja desfeita. Nenhuma tarja nesta página.');
  });
  // Cor: muda a tarja selecionada e fica para as próximas.
  for (const button of redactColors) {
    button.addEventListener('click', () => {
      markColor = button.dataset.color;
      const mark = marks[current];
      if (mark) {
        if (markColor === 'white') mark.color = 'white';
        else delete mark.color;
        drawMarks();
      } else {
        showOptions();
      }
      hint.textContent = markColor === 'white'
        ? (noteFor(page) ? t('Tarja branca.') : t('Tarja branca: o que fica embaixo é apagado do mesmo jeito, mas quem recebe o PDF não vê que algo foi tirado.'))
        : t('Tarja preta.');
    });
  }

  // Escrever por cima: o painel abre com o texto da tarja selecionada.
  // A tarja do Trocar texto (com o tamanho da letra do original) tem outro título, outra explicação e seletor de letra.
  const isSwap = isSwapMark;
  // Com o aviso fixo à vista (redactNote), só a parte da medida.
  const textNoteFor = (mark) => (noteFor(page) ? (isSwap(mark)
    ? t('Se o texto for mais comprido, a tarja cresce para a direita.')
    : t('Para a letra ficar menor, deixe a tarja mais baixa.')) : isSwap(mark)
    ? t('O texto original sai do PDF, e este vai no lugar, com a letra do mesmo tamanho. Se ele for mais comprido, a tarja cresce para a direita.')
    : t('O que está embaixo da tarja é apagado do PDF, e este texto vai no lugar, do maior tamanho que cabe nela. Para a letra ficar menor, deixe a tarja mais baixa.'));
  function openTextPanel() {
    const mark = marks[current];
    if (!mark) return;
    textMark = mark;
    toggleAdjust(false);
    textInput.value = mark.text ?? '';
    const swap = isSwap(mark);
    textFamilyField.hidden = !swap;
    textFamily.hidden = !swap;
    if (swap) {
      const pickedFamily = mark.family ?? lastTextFamily();
      textFamily.value = Object.hasOwn(TEXT_FAMILIES, pickedFamily) ? pickedFamily : 'sans';
    }
    textTitle.textContent = swap ? t('Trocar o texto') : t('Texto por cima da tarja');
    textNote.textContent = textNoteFor(mark);
    textPanel.hidden = false;
    stopKeyboard?.();
    stopKeyboard = followKeyboard(textPanel);
    textInput.focus();
    if (fresh) textInput.select(); // troca recém-tocada: o que a pessoa digitar substitui o original
    if (swap && mark.family) {
      ensureTextFont(mark.family).then(() => {
        if (!redact.hidden) drawMarks();
      }).catch(() => {});
    }
  }

  // focus: devolve o foco à tarja (fechar pelo Cancelar ou pelo "Pôr na tarja").
  // A troca recém-tocada (fresh) que fecha sem "Pôr na tarja" (Cancelar, Esc, sair) é desfeita: a tarja some.
  function closeTextPanel(focus = true) {
    if (textPanel.hidden) return;
    textPanel.hidden = true;
    stopKeyboard?.();
    stopKeyboard = null;
    const undone = fresh;
    fresh = null;
    textMark = null;
    if (undone) {
      const index = marks.indexOf(undone);
      if (index >= 0) marks.splice(index, 1);
      current = marks.length - 1;
      drawMarks();
      hint.textContent = t('Troca cancelada: o texto original continua.');
      if (focus) (redactTargets.querySelector('.redact-target') ?? redactReplace).focus();
      return;
    }
    if (focus) (redactBoxes.children[current] ?? redactAdd).focus();
  }

  // O painel escreve na tarja que ele abriu (textMark), mesmo que a seleção tenha mudado enquanto ele estava aberto.
  function setMarkText(value) {
    const index = marks.indexOf(textMark);
    if (index < 0) {
      closeTextPanel(false);
      return;
    }
    current = index;
    const mark = marks[index];
    const swap = isSwap(mark);
    // A troca é uma linha só, como o original: a quebra vira espaço (a segunda linha cairia na linha de baixo).
    const { text, dropped } = winAnsiText(swap ? value.replace(/\s*\n\s*/g, ' ') : value);
    const updated = applyMarkText(mark, text, swap ? textFamily.value : undefined);
    if (swap && updated.text && updated.family) rememberTextFamily(updated.family);
    // Troca com texto mais comprido: a tarja cresce para a direita, e a letra fica do tamanho do original.
    const { mark: fitted, grew } = fitMark(updated, redactPage());
    marks[current] = fitted;
    const swapped = !!fresh && !!fitted.text;
    fresh = null;
    closeTextPanel(false);
    drawMarks(current);
    if (swap && fitted.text && fitted.family) {
      ensureTextFont(fitted.family).then(() => {
        if (!redact.hidden) drawMarks();
      }).catch(() => {});
    }
    const note = droppedMessage(dropped);
    // A dica tem duas linhas no celular: a da troca é curta, e a da tarja que cresceu toma o lugar dela.
    const done = grew
      ? t('Texto trocado. A tarja cresceu para ele caber: confira se ela não cobre nada ao lado.')
      : swapped ? t('Texto trocado. Toque em outro texto, ou use "Aplicar tarjas".')
        : fitted.text ? t('Texto posto na tarja {n}.', { n: current + 1 }) : t('Texto tirado da tarja {n}.', { n: current + 1 });
    hint.textContent = done + (note ? ` ${note}` : '');
  }

  redactWrite.addEventListener('click', openTextPanel);
  $('#redact-text-put').addEventListener('click', () => setMarkText(textInput.value));
  $('#redact-text-clear').addEventListener('click', () => setMarkText(''));
  $('#redact-text-cancel').addEventListener('click', () => closeTextPanel());
  // Na troca, Enter confirma (é uma linha só); no texto por cima de uma tarja comum, Enter quebra a linha.
  textInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || !isSwap(textMark)) return;
    event.preventDefault();
    setMarkText(textInput.value);
  });

  // Com o painel aberto, mexer na página (tocar noutro texto, noutra tarja, no ×, no Desfazer) primeiro termina o que
  // estava sendo escrito: grava o texto ou, na troca recém-tocada sem mudança nenhuma, desfaz a troca.
  function finishText() {
    if (textPanel.hidden) return;
    if (fresh && textInput.value.trim() === (fresh.text ?? '').trim()) closeTextPanel(false);
    else setMarkText(textInput.value);
  }
  textInput.addEventListener('input', () => {
    textNote.textContent = droppedMessage(winAnsiText(textInput.value).dropped) || textNoteFor(textMark);
  });
  textFamily.addEventListener('change', () => {
    if (!isSwap(textMark)) return;
    const picked = textFamily.value;
    ensureTextFont(picked).catch(() => {
      if (textFamily.value === picked) textNote.textContent = t('Não deu para carregar esta letra. Confira a conexão e tente de novo.');
    });
  });

  // ---------- Trocar texto (#38) ----------
  // Os textos da página (textTargets, em app.js) ficam contornados por cima da página do Tarjar. Tocar num deles cria
  // uma tarja branca do tamanho dele, com o texto original por cima (replace-text.js), e abre o painel para corrigir.
  // Pelo teclado, cada texto é um botão. Os textos são lidos uma vez por visita ao Tarjar (no OCR, leva segundos).

  let replacing = false;
  let targets = null; // os textos da página, depois de lidos
  let targetsJob = null; // AbortController da leitura em andamento
  let fresh = null; // a tarja que a troca acabou de criar, enquanto o painel está aberto
  let textMark = null; // a tarja em que o painel escreve

  function stopReplacing() {
    targetsJob?.abort();
    targetsJob = null;
    replacing = false;
    targets = null;
    fresh = null;
    textMark = null;
    redact.classList.remove('replacing');
    redactReplace.setAttribute('aria-pressed', 'false');
    redactTargets.hidden = true;
    redactTargets.replaceChildren();
  }

  // Os textos que ainda não estão sob uma tarja (o trocado some da lista; tirar a tarja traz ele de volta).
  const covered = (target) => marks.some((mark) => {
    const x = (target.x0 + target.x1) / 2;
    const y = (target.y0 + target.y1) / 2;
    return x > mark.x0 && x < mark.x1 && y > mark.y0 && y < mark.y1;
  });
  const visibleTargets = () => (targets ?? []).filter((target) => !covered(target));

  function drawTargets() {
    redactTargets.replaceChildren(...visibleTargets().map((target) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'redact-target';
      button.textContent = target.text;
      button.setAttribute('aria-label', t('Trocar "{text}"', { text: target.text }));
      button.targetData = target;
      place(button, target);
      return button;
    }));
  }

  async function setReplacing(on) {
    replacing = on;
    redactReplace.setAttribute('aria-pressed', String(on));
    redact.classList.toggle('replacing', on);
    redactTargets.hidden = !on;
    if (!on) {
      hint.textContent = redactHint(page);
      return;
    }
    if (!targets) {
      if (targetsJob) return; // já está lendo: ao terminar, os textos aparecem
      const mine = token;
      const job = new AbortController();
      targetsJob = job;
      hint.textContent = t('Procurando os textos da página…');
      const say = (message) => {
        if (mine === token && replacing) hint.textContent = message;
      };
      let found;
      try {
        found = await textTargets(page, { signal: job.signal, progress: say });
      } catch (err) {
        if (job.signal.aborted || mine !== token) return;
        targetsJob = null;
        const known = ['CopyError', 'OcrError'].includes(err?.name);
        if (!known) console.error(err);
        setReplacing(false);
        hint.textContent = known ? err.message : t('Não deu para ler os textos desta página.');
        return;
      }
      if (job.signal.aborted || mine !== token) return;
      targetsJob = null;
      targets = found;
    }
    if (!replacing) return;
    drawTargets();
    hint.textContent = visibleTargets().length
      ? t('Toque ou clique no texto que quer trocar. Os textos da página estão contornados em azul.')
      : t('Não achei texto nesta página para trocar.');
  }

  function replaceTarget(target) {
    marks.push(replacementMark(target, redactPage()));
    current = marks.length - 1;
    fresh = marks[current];
    drawMarks(current);
    openTextPanel();
  }

  // No mouse, o texto sob o ponteiro ganha o destaque antes do clique.
  redact.addEventListener('pointermove', (event) => {
    if (!replacing || !targets || event.pointerType === 'touch' || drawing || dragging) return;
    const { x, y } = pointIn(event);
    const over = event.target.closest('.redact-box') ? null : targetAt(visibleTargets(), x, y, redactPage());
    for (const button of redactTargets.children) button.classList.toggle('hover', button.targetData === over);
  });
  redact.addEventListener('pointerleave', () => {
    for (const button of redactTargets.children) button.classList.remove('hover');
  });
  redactReplace.addEventListener('click', () => setReplacing(!replacing));
  // Só o teclado chega aqui (os botões não recebem o toque nem o mouse, que vão pela área toda).
  redactTargets.addEventListener('click', (event) => {
    const button = event.target.closest('.redact-target');
    if (!button?.targetData) return;
    finishText();
    replaceTarget(button.targetData);
  });
  replaceButton.addEventListener('click', () => showRedact({ replace: true }));

  const redactDirty = () => !redact.hidden && JSON.stringify(marks) !== JSON.stringify(page?.redactions ?? []);
  $('#redact-cancel').addEventListener('click', () => leaveIfSure(showView));
  redactApply.addEventListener('click', async () => {
    redactApply.disabled = true;
    hint.textContent = t('Aplicando as tarjas…');
    let note = '';
    try {
      note = await saveRedactions(page, marks.map((mark) => ({ ...mark })));
    } finally {
      redactApply.disabled = false;
    }
    showView(note || ''); // o aviso da página que sai como imagem (saveRedactions), no lugar da dica de sempre
  });
  $('#viewer-redact').addEventListener('click', () => showRedact());
  new ResizeObserver(() => requestAnimationFrame(fitRedact)).observe(stage, { box: 'border-box' });

  // ---------- Editar ----------
  // O modo Editar (editor.js) carrega na primeira vez. A página aparece como vai sair no PDF, sem as edições, que o
  // editor desenha por cima, com as tarjas, na ordem em que foram criadas (#52).

  let loading = null;
  // Ao sair do modo Editar (Aplicar ou Cancelar), o foco volta para o botão "Editar"; o aviso fica na dica.
  const leaveEdit = (note) => {
    showView(note);
    editButton.focus();
  };
  const loadEditor = () => (loading ??= import('./editor.js').then(async ({ setupEditor, loadTools }) => {
    await loadTools(); // as ferramentas das outras fases, antes de a barra ser montada
    return (editor = setupEditor({ stage, hint, save: saveEdits, warn: coverNote, confirm: confirmDiscard, leave: leaveEdit, zoom }));
  }).catch((err) => {
    loading = null; // sem rede e sem cache: tenta de novo na próxima vez
    throw err;
  }));

  async function showEdit() {
    const mine = nextToken();
    setTitle(t('Editar: {label}', { label }), t('Editar'));
    updateNav(false);
    image.hidden = true;
    viewActions.hidden = true;
    resetViewZoom();
    zoom.view(null);
    hint.textContent = t('Preparando a página…');
    let base;
    try {
      [, base] = await Promise.all([loadEditor(), editBase(page)]);
    } catch (err) {
      console.error(err);
      if (mine !== token) return;
      image.hidden = false;
      viewActions.hidden = false;
      zoom.view(viewZoom);
      updateNav(true);
      hint.textContent = t('Não deu para preparar a página para editar. Confira a conexão e tente de novo.');
      return;
    }
    if (mine !== token) return;
    await editor.open(page, base, () => mine === token);
  }
  editButton.addEventListener('click', showEdit);

  // ---------- Preencher ----------
  // O modo Preencher (form-panel.js) carrega na primeira vez. A página aparece como vai sair (com os valores já
  // aplicados, as edições e as tarjas), com uma caixa sobre cada campo; os campos ficam num painel que abre de baixo.

  let fillLoading = null;
  // Ao sair do modo Preencher (Aplicar ou Cancelar), o foco volta para o botão "Preencher"; o aviso fica na dica.
  const leaveFill = (note) => {
    showView(note);
    fillButton.focus();
  };
  const loadFill = () => (fillLoading ??= import('./form-panel.js').then(({ setupFill }) => (filler = setupFill({
    stage, hint, save: saveForm, confirm: confirmDiscard, leave: leaveFill, textItems: fillText,
  }))).catch((err) => {
    fillLoading = null; // sem rede e sem cache: tenta de novo na próxima vez
    throw err;
  }));

  async function showFill() {
    if (!canFill(page)) return;
    const mine = nextToken();
    setTitle(t('Preencher: {label}', { label }), t('Preencher'));
    updateNav(false);
    image.hidden = true;
    viewActions.hidden = true;
    resetViewZoom();
    zoom.view(null);
    hint.textContent = t('Preparando a página…');
    let base;
    try {
      [, base] = await Promise.all([loadFill(), fillBase(page)]);
    } catch (err) {
      console.error(err);
      if (mine !== token) return;
      image.hidden = false;
      viewActions.hidden = false;
      zoom.view(viewZoom);
      updateNav(true);
      hint.textContent = t('Não deu para preparar a página para preencher. Confira a conexão e tente de novo.');
      return;
    }
    if (mine !== token) return;
    await filler.open(page, base, () => mine === token);
  }
  fillButton.addEventListener('click', showFill);

  // ---------- Sair sem aplicar ----------
  // Tarjas ou edições que não foram aplicadas: fechar, cancelar ou Esc perguntam antes, numa janela do próprio app.

  let settle = null; // resposta da confirmação aberta
  $('#discard-keep').addEventListener('click', () => settle?.(false));
  $('#discard-confirm').addEventListener('click', () => settle?.(true));
  discard.addEventListener('cancel', (event) => { // Esc: continua editando
    event.preventDefault();
    settle?.(false);
  });

  /** @returns {Promise<boolean>} true: descartar */
  function confirmDiscard(message) {
    if (settle) return Promise.resolve(false);
    return new Promise((resolve) => {
      settle = (ok) => {
        settle = null;
        discard.close();
        resolve(ok);
      };
      $('#discard-text').textContent = message;
      discard.showModal();
      $('#discard-keep').focus();
    });
  }

  const unsaved = () => (editor?.dirty() ? t('As edições desta página ainda não foram aplicadas. Se sair agora, elas se perdem.')
    : redactDirty() ? t('As tarjas desta página ainda não foram aplicadas. Se sair agora, elas se perdem.')
    : filler?.dirty() ? t('Os valores desta página ainda não foram aplicados. Se sair agora, eles se perdem.') : '');

  async function leaveIfSure(action) {
    const message = unsaved();
    if (message && !(await confirmDiscard(message))) return;
    action();
  }

  // Esc: no modo Editar, fecha antes o painel ou o traço em andamento; com mudança não aplicada, pergunta. O keydown
  // cancelado não chega a fechar a tela; o cancel é a reserva, para o navegador que fechar mesmo assim.
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !dialog.open) return;
    if (!textPanel.hidden) { // o painel do texto da tarja fecha antes
      event.preventDefault();
      closeTextPanel();
      return;
    }
    if ((editor?.active() && editor.escape()) || (filler?.active() && filler.escape())) {
      event.preventDefault();
      return;
    }
    if (unsaved()) {
      event.preventDefault();
      leaveIfSure(() => dialog.close());
    }
  }, true);
  dialog.addEventListener('cancel', (event) => {
    if (!unsaved()) return;
    event.preventDefault();
    leaveIfSure(() => dialog.close());
  });

  // ---------- Copiar o texto ----------
  // O texto vai só para a área de transferência do aparelho: nunca para o console nem para o HTML da página.

  const clipboardWorks = () => !!(navigator.clipboard?.write || navigator.clipboard?.writeText);

  // O Safari só deixa escrever na área de transferência durante o toque, e o OCR leva segundos: o ClipboardItem
  // recebe a promessa do texto, e o navegador espera por ela sem perder o toque (o Chromium também). Sem
  // ClipboardItem, o texto vai pelo writeText depois de pronto.
  function writeClipboard(text) {
    if (typeof ClipboardItem === 'function' && navigator.clipboard?.write) {
      const blob = text.then((value) => new Blob([value], { type: 'text/plain' }));
      blob.catch(() => {}); // quem explica o erro do texto é o aviso da cópia
      try {
        return navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      } catch {
        // ClipboardItem que não aceita promessa: vai pelo writeText
      }
    }
    return text.then((value) => navigator.clipboard.writeText(value));
  }

  copyButton.addEventListener('click', async () => {
    if (!page || copying || !canCopy(page)) return;
    const mine = token;
    const target = page;
    const job = new AbortController();
    copying = job;
    const say = (message) => {
      if (mine === token) hint.textContent = message;
    };
    hint.classList.add('tall'); // já, e não com o aviso: a foto não pode mudar de tamanho depois
    say(t('Copiando o texto…'));
    // Tudo dentro do toque: o pedido do texto começa e a escrita na área de transferência já fica esperando por ele.
    let note = '';
    const text = copyText(target, { signal: job.signal, progress: say, note: (message) => { note = ` ${message}`; } });
    let blocked = false;
    try {
      await writeClipboard(text);
    } catch {
      blocked = true; // se o texto falhou, a escrita falha junto; o motivo vem abaixo
    }
    const result = await text.then((value) => ({ value }), (error) => ({ error }));
    if (mine !== token) return; // fechou a tela ou trocou de página: a cópia foi cancelada
    copying = null;
    if (result.error) {
      const known = ['CopyError', 'OcrError'].includes(result.error?.name);
      if (!known) console.error(result.error);
      hint.textContent = known ? result.error.message : t('Não deu para ler o texto desta página.');
      return;
    }
    if (blocked) {
      hint.textContent = t('O navegador não liberou a área de transferência. Use "Copiar texto" de novo.');
      return;
    }
    const count = wordCount(result.value);
    const words = plural(count, '{n} palavra', '{n} palavras');
    hint.textContent = (target.redactions?.length
      ? t('Texto copiado ({words}), sem o que está sob as tarjas. Ele não sai do aparelho.', { words })
      : t('Texto copiado ({words}). Ele não sai do aparelho.', { words })) + note;
  });

  // ---------- Anterior / próxima ----------

  // As setas encostam nas bordas da página exibida, sem sair da tela (no celular, ficam nas bordas da tela).
  function placeSteps() {
    const frame = stage.parentElement.getBoundingClientRect();
    const box = image.hidden || stage.classList.contains('zoomed') || !image.complete ? frame : image.getBoundingClientRect();
    const gap = 16;
    const size = prevButton.offsetWidth || 48;
    prevButton.style.left = `${Math.max(12, box.left - frame.left - size - gap)}px`;
    nextButton.style.right = `${Math.max(12, frame.right - box.right - size - gap)}px`;
  }
  image.addEventListener('load', () => {
    sizeView(); // a versão nítida tem outro tamanho natural: a largura ampliada é refeita
    placeSteps();
    zoom.refresh(); // a versão nítida tem outro tamanho: o número do zoom acompanha
  });
  // Pela caixa inteira (border-box): a barra de rolagem que aparece ou some com o zoom não conta como mudança de tamanho.
  new ResizeObserver(() => requestAnimationFrame(() => {
    sizeView();
    placeSteps();
  })).observe(stage, { box: 'border-box' });

  // Na primeira e na última página, a seta que não leva a lugar nenhum some; no recorte, as duas.
  function updateNav(enabled) {
    prevButton.hidden = !enabled || !step(page, -1);
    nextButton.hidden = !enabled || !step(page, 1);
    placeSteps();
  }

  function go(delta) {
    if (!page || editing()) return;
    const next = step(page, delta);
    if (!next) return;
    page = next.page;
    label = next.label;
    showView();
    // Chegou na ponta e a seta clicada sumiu: o foco passa para a outra seta (ou para "Fechar").
    if (document.activeElement?.hidden) (!prevButton.hidden ? prevButton : !nextButton.hidden ? nextButton : $('#viewer-close')).focus();
  }

  prevButton.addEventListener('click', () => go(-1));
  nextButton.addEventListener('click', () => go(1));
  dialog.addEventListener('keydown', (event) => {
    if (editing() || event.target.matches('select, input')) return;
    if (event.key === 'ArrowLeft') go(-1);
    else if (event.key === 'ArrowRight') go(1);
    else return;
    event.preventDefault();
  });

  // Deslizar para o lado na imagem (sem zoom) também troca de página.
  // Sem zoom, o deslizar horizontal é nosso (ver touch-action no CSS); com zoom, rola a imagem.
  image.draggable = false; // no mouse, arrastar a imagem não pode virar "arrastar arquivo"
  let swipe = null;
  let swiped = false;
  image.addEventListener('pointerdown', (event) => { swipe = { x: event.clientX, y: event.clientY }; });
  image.addEventListener('pointerup', (event) => {
    if (!swipe || stage.classList.contains('zoomed')) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    swipe = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      swiped = true; // o "click" que vem logo depois não deve ampliar a imagem
      go(dx < 0 ? 1 : -1);
    }
  });

  $('#viewer-crop').addEventListener('click', showCrop);
  $('#viewer-close').addEventListener('click', () => leaveIfSure(() => dialog.close()));
  // O toque na imagem amplia no ponto tocado, ou volta à página inteira.
  image.addEventListener('click', (event) => {
    if (swiped) { swiped = false; return; }
    const box = image.getBoundingClientRect();
    const point = [(event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height];
    setViewZoom(viewScale > 1 ? 1 : VIEW_TAP, point, [event.clientX, event.clientY]);
  });

  // Zoom da visualização, em relação à página inteira (1). O toque na imagem e os botões de zoom da barra do título
  // (page-zoom.js, em passos, também pelo teclado) mudam o mesmo número. O ponto point da imagem (de 0 a 1) fica no
  // ponto at da tela; sem eles, o que estava no meio da tela continua no meio.
  function setViewZoom(level, point, at) {
    const frame = stage.getBoundingClientRect();
    at ??= [frame.left + stage.clientWidth / 2, frame.top + stage.clientHeight / 2];
    if (!point) {
      const box = image.getBoundingClientRect();
      point = [(at[0] - box.left) / box.width, (at[1] - box.top) / box.height].map((v) => Math.min(1, Math.max(0, v)));
    }
    viewScale = Math.min(ZOOM_MAX, Math.max(1, level));
    sizeView();
    if (viewScale > 1) {
      const box = image.getBoundingClientRect();
      stage.scrollLeft += box.left + point[0] * box.width - at[0];
      stage.scrollTop += box.top + point[1] * box.height - at[1];
    }
    placeSteps();
    zoom.refresh();
  }
  // A largura da imagem ampliada: a da página inteira na tela vezes o zoom.
  function sizeView() {
    stage.classList.toggle('zoomed', viewScale > 1);
    if (viewScale <= 1 || !image.naturalWidth) {
      image.style.width = '';
      return;
    }
    // A medida da área vai sem as barras de rolagem (offsetWidth, a caixa inteira): com o clientWidth, a barra que
    // aparece encolhia a imagem, a barra sumia, a imagem crescia de novo, e a página tremia sem parar em 400%.
    const style = getComputedStyle(stage);
    const width = stage.offsetWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height = stage.offsetHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const fit = Math.min(width, height * (image.naturalWidth / image.naturalHeight));
    image.style.width = `${fit * viewScale}px`;
  }
  // at: o ponto da tela que fica parado (a roda do mouse amplia no cursor); sem ele, o meio da tela.
  const viewZoom = { level: () => viewScale, set: (level, at) => setViewZoom(level, undefined, at) };

  $('#crop-detect').addEventListener('click', () => {
    const quad = detect(page);
    if (quad) {
      points = toRotated(quad, page.rotation);
      drawPoints();
      hint.textContent = t('Cantos encontrados. Confira e ajuste se precisar.');
    } else {
      hint.textContent = t('Não achei as bordas do papel nesta foto. Arraste os cantos manualmente.');
    }
  });
  $('#crop-full').addEventListener('click', () => {
    points = FULL_QUAD;
    drawPoints();
    hint.textContent = t('Foto inteira, sem recorte.');
  });
  $('#crop-cancel').addEventListener('click', showView);
  applyButton.addEventListener('click', async () => {
    if (!isConvex(points)) return;
    applyButton.disabled = true;
    hint.textContent = t('Aplicando o recorte…');
    try {
      await applyCrop(page, isFullFrame(points) ? null : fromRotated(points, page.rotation));
    } finally {
      applyButton.disabled = false;
    }
    showView();
  });

  // Os ajustes ao tamanho do palco rodam no quadro seguinte, fora do aviso do ResizeObserver (como no editor.js):
  // mudar o layout dentro dele dava "ResizeObserver loop" no WebKit.
  new ResizeObserver(() => requestAnimationFrame(fitCrop)).observe(stage, { box: 'border-box' });
  dialog.addEventListener('close', () => {
    nextToken();
    setUrl('view', image, null);
    setUrl('crop', cropImage, null);
    setUrl('redact', redactImage, null);
    image.removeAttribute('src');
    cropImage.removeAttribute('src');
    redactImage.removeAttribute('src');
    redact.hidden = true;
    redactActions.hidden = true;
    redactNote.hidden = true;
    toggleAdjust(false);
    closeTextPanel(false);
    zoom.detach(redact);
    zoom.detach(crop);
    zoom.view(null);
    marks = [];
    editor?.close();
    filler?.close();
    const closed = page;
    page = null;
    setTimeout(() => onClose(closed), 0); // depois de o navegador devolver o foco por conta própria
  });

  return { open };
}

/**
 * Centro da lupa do recorte, em px da tela. Fica acima do que ela não pode cobrir (o dedo e o canto arrastado), a
 * uma distância que o dedo não cobre. Sem espaço em cima, vai para o lado com mais espaço; se também não couber,
 * para baixo. Nunca sai da tela, nem com o ponteiro fora dela.
 * @param {{left: number, top: number, right: number, bottom: number}} spot o que fica descoberto
 * @param {{width: number, height: number}} screen
 * @returns {{x: number, y: number}}
 */
export function loupeCenter(spot, screen, { size = LOUPE_SIZE, gap = LOUPE_GAP, margin = 8 } = {}) {
  const radius = size / 2;
  const away = gap + radius; // da borda do que fica descoberto até o centro da lupa
  const min = margin + radius;
  const clampX = (x) => Math.max(min, Math.min(screen.width - min, x));
  const clampY = (y) => Math.max(min, Math.min(screen.height - min, y));
  const middleX = (spot.left + spot.right) / 2;
  const above = spot.top - away;
  if (above >= min) return { x: clampX(middleX), y: clampY(above) };
  const side = screen.width - spot.right >= spot.left ? spot.right + away : spot.left - away;
  const middleY = clampY((spot.top + spot.bottom) / 2);
  if (side >= min && side <= screen.width - min) return { x: side, y: middleY };
  const below = spot.bottom + away;
  if (below <= screen.height - min) return { x: clampX(middleX), y: clampY(below) };
  return { x: clampX(side), y: middleY }; // tela pequena demais: o que couber
}
