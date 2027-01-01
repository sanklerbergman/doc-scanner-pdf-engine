import { buildPdf, layoutPage, readJpegInfo, redactedEdits } from './pdf.js';
import { FILTERS, decodeFile, detectQuad, drawnSize, renderPage, renderPageAsync, canvasToBlob } from './imaging.js';
import { setupViewer } from './viewer.js';
import { quadSize, unskewRect } from './geometry.js';
import { setupCamera } from './camera.js';
import { pixPayload } from './pix.js';
import { CONFIG } from './config.js';
import { LANG, LOCALE, t, plural } from './i18n.js';
import { parseRanges } from './ranges.js';
import { paintRedactions, rotateRedactions, toUnrotated, toRotatedRects, redactLayout, filterWords, writableWords, textUnderRedactions } from './redact.js';
import { layerBoxes } from './ocr-layer.js';
import { findInPieces, padRect, TYPE_LABELS } from './find-data.js';
import { textTargets, familyOf } from './replace-text.js';
import { plainText, linesText, documentText, looksLikeForm } from './page-text.js';
import { textWidth, isExtraFont } from './fonts.js';
import { STAMP_POSITIONS, stampLayout, placeStamp, stampPageIndex, stampCharacters } from './stamp.js';
import { ocrWorkers, progressNote } from './ocr-plan.js';
import { suggestName, safeName, needsSafeName } from './suggest-name.js';
import { moveItem, setupReorder } from './reorder.js';
import { paintEdits, rotateEdits, fileExtras, editCharacters, nextOrder, isAbove } from './edits.js';
import './edit-types.js';
import { paintReplacements, paintStack, ensurePageTextFonts } from './edit-text.js';
import { setupAllPages, spotGrid } from './all-pages.js';
import { segmented, setChoice, focusChoice, hidePasswords, setupPasswordToggles, scrollEdges } from './controls.js';
import './all-pages-text.js'; // numeração, cabeçalho e rodapé (fase 2)
import './watermark.js'; // marca d'água em todas as páginas (fase 3)
import { forgetMedia, imageRecord, keepImages } from './edit-media.js';
import { pendingNotes, coverNote, redactNote, hasImage, ROOM_NOTE } from './pending-notes.js';
import { findCovered, hideCovered, measureSide, paintCovered, canCover, shownLetters, layoutLetters, keepWords, coveredLayout, paintItem, hideImages, cleanImages, ownSize, imageUnit, textOver, inkIn, addWritten, hideSize, hiddenKey, jpegQuality, flattenEdits, textLeft } from './page-cover.js';
import { MARGIN, hides, hidesLetters, hiddenParts, cleanPicture, mapOf, joinImages, meets, subtract } from './page-clean.js';
import { sourceMap, grownRect, clearAreas } from './clear-area.js';
import { requireDrawn } from './drawn-page.js';
import './rubric.js'; // rubrica em todas as páginas (fase 4)

// O site oficial já proíbe ser embutido em outro pelo cabeçalho frame-ancestors (web/_headers). Esta checagem
// fica como segunda camada, e protege cópias hospedadas onde não dá para enviar cabeçalhos: o app se recusa a
// rodar dentro de um iframe, para outro site não exibi-lo como se fosse dele nem sobrepor botões falsos (clickjacking).
if (window.top !== window.self) {
  const link = document.createElement('a');
  link.href = location.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = t('Abrir o Scanner Doc em uma aba própria');
  document.body.replaceChildren(link);
  throw new Error('O Scanner Doc não funciona embutido em outro site.');
}

const QUALITY = {
  light: { maxSide: 1600, jpeg: 0.7 },
  balanced: { maxSide: 2400, jpeg: 0.82 },
  high: { maxSide: 3508, jpeg: 0.92 },
};
const MARGINS = { none: 0, small: 18, normal: 36 };
const PREVIEW_SIDE = 1280; // cópia reduzida guardada em memória (miniaturas, detecção do papel, tela de recorte)
const THUMB_SIDE = 960; // no celular a miniatura ocupa a largura da tela, em tela de alta densidade
const VIEW_SIDE = 2000; // página em tela cheia
// OCR: a imagem do PDF serve quando o lado maior está entre 2000 e 3500 px; abaixo disso (qualidade Leve), a foto é
// desenhada de novo com 2400 px, só para o OCR. Medido em 10 fotos de documento (2026-10-17): o tempo de leitura
// cresce bem menos que os pixels (1600 → 2400 px: +19%; 2400 → 3500: +30%), e o texto certo, pouco (99,2%, 99,3% e
// 99,7%); reduzir abaixo de 2400 ganha pouco tempo e perde letra miúda. Na qualidade Alta (3508 px), a cópia
// reduzida a 3500 lê melhor que a imagem do PDF direto (98,7% contra 98,0%): o teto fica em 3500.
const OCR_MIN_SIDE = 2000;
const OCR_SIDE = 2400;
const OCR_MAX_SIDE = 3500;

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const isDocx = (file) => /\.docx$/i.test(file.name) || file.type === DOCX_TYPE;
const isOldWord = (file) => /\.doc$/i.test(file.name) || file.type === 'application/msword';
const isImage = (file) => file.type.startsWith('image/') || /\.(heic|heif)$/i.test(file.name);
const isPdf = (file) => /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
// Tipos de página: 'photo' (foto, com recorte e filtro), 'document' (Word, texto já distribuído em páginas)
// e 'pdf' (página de um PDF que já existe, copiada como está).
const isPhoto = (page) => page.kind === 'photo';
const isDocument = (page) => page.kind === 'document';

// Módulos carregados só quando aparece o primeiro arquivo do tipo. Sem rede e sem cache, a falha não fica
// guardada: tenta de novo na próxima vez.
function lazy(path) {
  let promise;
  return () => (promise ??= import(path).catch((err) => {
    promise = undefined;
    throw err;
  }));
}
const loadDocuments = lazy('./document.js'); // .docx: ZIP, XML, layout
const loadPdfTools = lazy('./pdf-open.js'); // .pdf: leitor de PDF
const loadOcr = lazy('./ocr.js'); // OCR: o motor (vendor/tesseract) só carrega quando o reconhecimento começa
const loadSigning = lazy('./sign.js'); // assinatura: PKCS#12, certificado e CMS
const loadAppend = lazy('./pdf-append.js'); // assinar um PDF que já existe sem reescrever o arquivo
const loadCrypt = lazy('./pdf-crypt.js'); // proteger o PDF gerado com senha
const loadPdfaFonts = lazy('./pdfa-fonts.js'); // PDF/A com Word ou carimbo: as fontes embutidas (vendor/liberation)

// No Mac, os atalhos usam ⌘ no lugar do Ctrl.
const IS_MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || '');
const UNDO_KEY = IS_MAC ? '⌘Z' : 'Ctrl+Z';

const $ = (selector) => document.querySelector(selector);
const els = {
  dropzone: $('#dropzone'),
  fileInput: $('#file-input'),
  cameraInput: $('#camera-input'),
  pickFiles: $('#pick-files'),
  takePhoto: $('#take-photo'),
  workspace: $('#workspace'),
  pages: $('#pages'),
  count: $('#page-count'),
  pagesTotal: $('#pages-total'),
  clear: $('#clear'),
  filterAll: $('#filter-all'),
  pageSize: $('#page-size'),
  margin: $('#margin'),
  quality: $('#quality'),
  fileName: $('#file-name'),
  fileNameNote: $('#file-name-note'),
  generate: $('#generate'),
  result: $('#result'),
  resultInfo: $('#result-info'),
  download: $('#download'),
  share: $('#share'),
  status: $('#status'),
  undo: $('#undo'),
  pasteKey: $('#paste-key'),
  qualityTip: $('#quality-tip'),
  qualityTipApply: $('#quality-tip-apply'),
  documentNote: $('#document-note'),
  outputMode: $('#output-mode'),
  ranges: $('#ranges'),
  rangesError: $('#ranges-error'),
  rangesField: $('#ranges-field'),
  resultTitle: $('#result-title'),
  resultFiles: $('#result-files'),
  downloadAll: $('#download-all'),
  outputPreview: $('#output-preview'),
  outputSummary: $('#output-summary'),
  outputFiles: $('#output-files'),
  pdfCompress: $('#pdf-compress'),
  compressTip: $('#compress-tip'),
  compressTipText: $('#compress-tip-text'),
  compressTipToggle: $('#compress-tip-toggle'),
  ocr: $('#ocr'),
  ocrField: $('#ocr-field'),
  sign: $('#sign'),
  cancel: $('#cancel'),
  signDialog: $('#sign-dialog'),
  signStepOpen: $('#sign-step-open'),
  signStepConfirm: $('#sign-step-confirm'),
  signPick: $('#sign-pick'),
  signFile: $('#sign-file'),
  signFileName: $('#sign-file-name'),
  signPassword: $('#sign-password'),
  signHolder: $('#sign-holder'),
  signIssuer: $('#sign-issuer'),
  signValid: $('#sign-valid'),
  signChain: $('#sign-chain'),
  signMode: $('#sign-mode'),
  stampField: $('#stamp-field'),
  stamp: $('#stamp'),
  stampBlocked: $('#stamp-blocked'),
  stampOptions: $('#stamp-options'),
  stampPage: $('#stamp-page'),
  stampGrid: $('#stamp-grid'),
  stampPreview: $('#stamp-preview'),
  signStatus: $('#sign-status'),
  signCancel: $('#sign-cancel'),
  signNext: $('#sign-next'),
  protect: $('#protect'),
  protectInputs: $('#protect-inputs'),
  protectPassword: $('#protect-password'),
  protectConfirm: $('#protect-confirm'),
  protectPasswordError: $('#protect-password-error'),
  protectConfirmError: $('#protect-confirm-error'),
  pdfPasswordDialog: $('#pdf-password'),
  pdfPasswordName: $('#pdf-password-name'),
  pdfPasswordInput: $('#pdf-password-input'),
  pdfPasswordStatus: $('#pdf-password-status'),
  pdfPasswordOpen: $('#pdf-password-open'),
  pdfPasswordSkip: $('#pdf-password-skip'),
  findData: $('#find-data'),
  findDialog: $('#find-dialog'),
  findSummary: $('#find-summary'),
  findHint: $('#find-hint'),
  findList: $('#find-list'),
  findApply: $('#find-apply'),
  findCancel: $('#find-cancel'),
  pdfa: $('#pdfa'),
  pdfaBlocked: $('#pdfa-blocked'),
  protectBlocked: $('#protect-blocked'),
  allPages: $('#all-pages'),
  allPagesOptions: $('#all-pages-options'),
  allPagesPreview: $('#all-pages-preview'),
  resultChecks: $('#result-checks'),
  resultNotes: $('#result-notes'),
  dock: $('#dock'),
  dockBar: $('#dock-bar'),
  dockSummary: $('#dock-summary'),
  dockChange: $('#dock-change'),
  statusDismiss: $('#status-dismiss'),
  settingsTitle: $('#settings-title'),
  moreLook: $('#more-look'),
  moreLookState: $('#more-look-state'),
  moreAll: $('#more-all'),
  moreAllState: $('#more-all-state'),
  moreOcr: $('#more-ocr'),
  moreOcrState: $('#more-ocr-state'),
  moreSecureState: $('#more-secure-state'),
};

// Tamanho, qualidade e margem em botões (js/controls.js); o <select> escondido continua guardando o valor.
for (const select of [els.pageSize, els.quality, els.margin]) segmented(select);
setupPasswordToggles();
scrollEdges($('#edit-tools'));

// Tudo que muda o PDF fica travado enquanto ele é gerado (os cartões são tratados em renderPages).
const lockedWhileBusy = [
  'filterAll', 'pageSize', 'margin', 'quality', 'fileName', 'clear', 'pickFiles', 'takePhoto', 'undo', 'qualityTipApply',
  'outputMode', 'ranges', 'pdfCompress', 'compressTipToggle', 'ocr', 'sign', 'protect', 'protectPassword', 'protectConfirm',
  'findData', 'pdfa',
].map((key) => els[key]);

// compressChosen: a pessoa já mexeu na opção de comprimir (aí o app não liga nem desliga sozinho).
// cancel: durante o OCR, interrompe a geração (botão Cancelar).
const state = { pages: [], busy: false, output: null, compressChosen: false, cancel: null }; // output: PDFs gerados, [{file, url}]
let nextId = 1;

// "Em todas as páginas" (all-pages.js): numeração, cabeçalho, rodapé, marca d'água e rubrica entram nas próximas
// fases. Mudar uma opção descarta o PDF gerado e redesenha a prévia.
const allPages = setupAllPages({
  section: els.allPages,
  container: els.allPagesOptions,
  changed() {
    discardPdf();
    drawAllPagesPreview();
    updateSummaries();
  },
});

// Texto do aviso de PDF pesado que acabou de aparecer e ainda não foi lido pelo #status (updateCompressTip, addFiles).
let compressTipNews = '';

function announce(message, kind = 'info') {
  els.status.textContent = message;
  els.status.dataset.kind = kind;
}

// ---------- Erro ligado ao campo ----------
// O erro aparece junto do campo e fica ligado a ele (aria-describedby), com aria-invalid: quem usa leitor de tela
// ouve a mensagem quando o foco chega ao campo, mesmo sem a região de aviso. As descrições que o campo já tinha
// continuam. Some quando a pessoa digita de novo no campo.

const fieldErrors = new Map(); // campo → { note, message, wasHidden }
// A mesma função para todos: o navegador não registra duas vezes o mesmo ouvinte no mesmo campo.
const onFieldInput = (event) => clearFieldError(event.currentTarget);

/**
 * Mostra o erro na mensagem `note` e liga ao `control`. Em botão (que não tem aria-invalid), só a ligação.
 * @param {HTMLElement} control o campo com o problema
 * @param {HTMLElement} note a mensagem: um <p> logo abaixo do campo, ou o aviso da janela (#sign-status)
 * @param {string} message
 */
function fieldError(control, note, message) {
  reveal(control);
  clearFieldError(control);
  fieldErrors.set(control, { note, message, wasHidden: note.hidden });
  note.textContent = message;
  note.dataset.kind = 'error';
  note.hidden = false;
  if (control.matches('input, select, textarea')) control.setAttribute('aria-invalid', 'true');
  const ids = (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  control.setAttribute('aria-describedby', [...ids.filter((id) => id !== note.id), note.id].join(' '));
  control.addEventListener('input', onFieldInput);
}

/** Tira o erro do campo: aria-invalid, a ligação com a mensagem e o texto dela. */
function clearFieldError(control) {
  const error = fieldErrors.get(control);
  if (!error) return;
  fieldErrors.delete(control);
  const { note, message, wasHidden } = error;
  control.removeAttribute('aria-invalid');
  const ids = (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((id) => id && id !== note.id);
  if (ids.length) control.setAttribute('aria-describedby', ids.join(' '));
  else control.removeAttribute('aria-describedby');
  // A mensagem pode ter sido trocada por outro aviso nesse meio-tempo (#sign-status): aí o aviso novo fica.
  if (note.textContent === message) {
    note.textContent = '';
    note.dataset.kind = 'info';
  }
  note.hidden = wasHidden;
}

// Ajuste dentro de uma seção recolhida (<details>): a seção abre antes de o foco ir para ele.
function reveal(control) {
  for (let section = control.closest('details'); section; section = section.parentElement?.closest('details')) section.open = true;
}

// Cria um elemento. Chaves "aria-*" e "data-*" viram atributos; o resto, propriedades.
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (/^(aria|data)-|^role$/.test(key)) node.setAttribute(key, value);
    else node[key] = value;
  }
  node.append(...children);
  return node;
}

// Ícone do sprite do index.html (#i-nome): decorativo, o texto ou o aria-label do botão já diz o que ele faz.
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })} MB`;
}

// ---------- Adicionar imagens e documentos ----------

async function addFiles(fileList) {
  if (state.busy) return; // arrastar ou colar durante a geração: ignora (os botões já estão travados)
  const files = [...fileList].filter((f) => isImage(f) || isDocx(f) || isOldWord(f) || isPdf(f));
  if (!files.length) {
    announce(t('Por aqui só entram imagens (JPG, PNG, WebP…), PDFs e documentos do Word (.docx).'), 'error');
    return;
  }
  discardPdf();
  finishUndo(); // a lista vai mudar: a última remoção não volta mais
  compressTipNews = '';
  const failed = [];
  const documentMessages = [];
  const documentErrors = [];
  let images = 0;
  let cropped = 0;
  for (const file of files) {
    announce(t('Lendo {name}…', { name: file.name }));
    if (!isImage(file)) {
      const result = isPdf(file) ? await addPdfFile(file) : await addDocument(file);
      if (result.error) documentErrors.push(result.error);
      else documentMessages.push(result.message);
      continue;
    }
    try {
      const { preview, width, height } = await makePreview(file);
      // width/height: tamanho da foto original. quad: recorte do papel (4 cantos, de 0 a 1, na foto sem girar)
      // ou null para usar a foto inteira.
      const page = { id: nextId++, kind: 'photo', file, preview, width, height, quad: detectQuad(preview, preview.width, preview.height), rotation: 0, filter: els.filterAll.value, thumbUrl: '' };
      if (page.quad) cropped++;
      // Sem as bordas achadas, o item mostra "Recortar" à mão até a pessoa recortar (#36).
      else page.edgesMissed = true;
      await refreshThumb(page);
      state.pages.push(page);
      renderPages();
      images++;
    } catch (err) {
      console.error(err);
      failed.push(file.name);
    }
  }

  const messages = [];
  if (failed.length) messages.push(t('Não consegui abrir: {names}. Tente exportar como JPG ou PNG.', { names: failed.join(', ') }));
  else if (images) messages.push(imagesMessage(images, cropped));
  messages.push(...documentErrors, ...documentMessages);
  // O aviso de PDF pesado acabou de aparecer e nenhuma mensagem acima falou dele: vai junto, uma vez só.
  if (compressTipNews) messages.push(compressTipNews);
  compressTipNews = '';
  announce(messages.join(' '), failed.length || documentErrors.length ? 'error' : 'info');
  await suggestFileName();
}

function imagesMessage(count, cropped) {
  const added = plural(count, '{n} imagem adicionada', '{n} imagens adicionadas');
  const missed = count - cropped;
  // Curtos de propósito: no celular, o aviso fica acima da barra e cabe em duas linhas sem cobrir o recibo.
  if (!missed) return t('{added}. Recortei o papel; se ficou torto, use "Recortar" no menu ⋯ da página.', { added });
  if (!cropped) return plural(count, '{added}. Não achei as bordas do papel: use "Recortar" na página.',
    '{added}. Não achei as bordas do papel: use "Recortar" nas páginas.', { added });
  return plural(missed, '{added}. Em uma delas não achei o papel: ela tem "Recortar" na lista.',
    '{added}. Em {n} delas não achei o papel: elas têm "Recortar" na lista.', { added });
}

// Um .docx vira várias páginas na lista, que dá para reordenar e misturar com fotos.
// O texto já sai distribuído nas páginas, com o tamanho e as margens do próprio documento.
async function addDocument(file) {
  if (isOldWord(file) && !isDocx(file)) {
    return { error: t('{name} é do Word antigo (.doc): abra no Word, use "Salvar como" e escolha .docx.', { name: file.name }) };
  }
  let module;
  try {
    module = await loadDocuments();
    const { pages, notes } = await module.openDocument(file);
    for (const [i, layout] of pages.entries()) {
      const page = { id: nextId++, kind: 'document', name: file.name, number: i + 1, total: pages.length, layout, rotation: 0, thumbUrl: '' };
      await refreshThumb(page);
      state.pages.push(page);
    }
    renderPages();
    const count = plural(pages.length, '{n} página adicionada', '{n} páginas adicionadas');
    return { message: [`${file.name}: ${count}.`, ...notes].join(' ') };
  } catch (err) {
    console.error(err);
    const reason = module && err instanceof module.DocxError ? err.message : t('Não deu para ler o documento.');
    return { error: t('Não consegui abrir {name}. {reason}', { name: file.name, reason }) };
  }
}

async function makePreview(file) {
  const image = await decodeFile(file);
  try {
    const preview = renderPage(image.source, image.width, image.height, { maxSide: PREVIEW_SIDE });
    return { preview, width: image.width, height: image.height };
  } finally {
    image.release();
  }
}

// Cada página de um PDF entra na lista, para reordenar, remover (dividir) e misturar com outros PDFs (juntar),
// fotos e documentos. No PDF novo ela sai igual ao original.
async function addPdfFile(file) {
  let module;
  try {
    module = await loadPdfTools();
    // PDF com senha: pede a senha e tenta de novo, quantas vezes a pessoa quiser (ou pula o arquivo).
    let opened;
    let password = null;
    while (!opened) {
      try {
        opened = await module.openPdfFile(file, password);
      } catch (err) {
        if (err?.name !== 'PdfPasswordError') throw err;
        announce(t('{name} está protegido por senha.', { name: file.name }));
        password = await askPdfPassword(file.name, err.wrong);
        if (password === null) return { error: t('{name} ficou de fora: ele precisa de senha para abrir.', { name: file.name }) };
      }
    }
    password = null;
    const { doc, pages, notes, heavy } = opened;
    doc.heavy = heavy;
    doc.size = file.size;
    // Valores do formulário (doc.form, pdf-form.js): gravados pelo painel de preenchimento, valem para o PDF inteiro.
    doc.form?.onChange((changed) => formChanged(doc, changed));
    for (const info of pages) {
      const page = {
        id: nextId++, kind: 'pdf', name: file.name, number: info.index + 1, total: pages.length,
        doc, index: info.index, size: { width: info.width, height: info.height }, rotation: 0, thumbUrl: '',
      };
      await refreshThumb(page);
      state.pages.push(page);
    }
    renderPages();
    const count = plural(pages.length, '{n} página adicionada', '{n} páginas adicionadas');
    // PDF pesado por causa de imagens: já liga a compressão, a não ser que a pessoa tenha escolhido antes. PDF
    // assinado fica como está: comprimir faria a assinatura dele deixar de valer (ela só se mantém se o PDF for
    // assinado sem mudar nada).
    let compress = '';
    if (heavy && !state.compressChosen && !doc.isSigned()) {
      els.pdfCompress.value = 'light';
      compress = t('É um PDF pesado ({size}): deixei a compressão das imagens ligada, para o arquivo ficar bem menor.', { size: formatBytes(file.size) });
      updateCompressTip();
      compressTipNews = ''; // a mensagem acima já diz
    }
    return { message: [`${file.name}: ${count}.`, compress, ...notes].filter(Boolean).join(' ') };
  } catch (err) {
    console.error(err);
    const reason = module && err instanceof module.PdfError ? err.message : t('Não deu para ler o PDF.');
    return { error: t('Não consegui abrir {name}. {reason}', { name: file.name, reason }) };
  }
}

async function refreshThumb(page) {
  await updateClean(page);
  await updateCover(page);
  await updateRoom(page);
  const blob = page.kind === 'pdf'
    ? await drawPdfPage(page, THUMB_SIDE)
    : isDocument(page)
    ? await drawDocument(page, THUMB_SIDE)
    : await photoThumb(page);
  if (page.thumbUrl) URL.revokeObjectURL(page.thumbUrl);
  page.thumbUrl = URL.createObjectURL(blob);
}

// Miniatura da foto: a imagem recortada, filtrada e girada; com edição, a folha inteira (photoOnSheet). Guarda o
// tamanho da imagem (page.shape): a proporção dela decide a folha (photoSheet).
async function photoThumb(page) {
  const clean = cleanPhoto(page, { source: page.preview, width: page.preview.width, height: page.preview.height }, { maxSide: THUMB_SIDE });
  const picture = renderPage(clean.source, clean.width, clean.height, {
    rotation: page.rotation, filter: page.filter, quad: page.quad, maxSide: THUMB_SIDE, redactions: barsOf(page),
  });
  clean.release();
  page.shape = { width: picture.width, height: picture.height };
  if (!page.edits?.length) writeOnPicture(picture, page);
  const canvas = page.edits?.length ? photoOnSheet(picture, page, THUMB_SIDE) : picture;
  try {
    return await canvasToBlob(canvas, 'image/jpeg', 0.8);
  } finally {
    canvas.width = canvas.height = 0;
    picture.width = picture.height = 0;
  }
}

// ---------- Folha e edições ----------
// As edições (edits.js) ficam de 0 a 1 na página como ela aparece; na foto, na folha inteira, com a margem.

// Folha da foto como vai sair no PDF (layoutPage, com o tamanho e a margem escolhidos): o tamanho em pontos e onde a
// imagem entra, com a origem em cima. shape: a foto recortada e girada (só a proporção conta).
function photoSheet(shape) {
  const { width, height, box } = layoutPage(shape.width, shape.height, els.pageSize.value, MARGINS[els.margin.value]);
  return { width, height, image: { x: box.x, y: height - box.y - box.h, w: box.w, h: box.h } };
}

// Tarjas da foto (de 0 a 1 na imagem) levadas para a folha.
const sheetRects = (rects, { width, height, image }) => (rects ?? []).map(({ x0, y0, x1, y1, ...extra }) => ({
  ...extra,
  x0: (image.x + x0 * image.w) / width, x1: (image.x + x1 * image.w) / width,
  y0: (image.y + y0 * image.h) / height, y1: (image.y + y1 * image.h) / height,
}));

// A página como aparece, em pontos (a espessura dos traços das edições). Foto: a folha.
function visibleSize(page) {
  if (isPhoto(page)) {
    const { width, height } = photoSheet(page.shape ?? { width: page.width, height: page.height });
    return { width, height };
  }
  const size = page.kind === 'pdf' ? page.size : page.layout;
  return page.rotation % 180 ? { width: size.height, height: size.width } : { width: size.width, height: size.height };
}

// Foto com edição: a folha inteira (com a margem e o formato escolhidos), a imagem no lugar, as edições e as tarjas na
// ordem de criação (paintStack, #52). É assim que ela sai no PDF. Sem edição, a miniatura e a tela cheia continuam só com a imagem.
// picture: a imagem já tarjada (nos pixels).
function photoOnSheet(picture, page, maxSide, { edits = true, redact = true } = {}) {
  const sheet = photoSheet({ width: picture.width, height: picture.height });
  const scale = maxSide / Math.max(sheet.width, sheet.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sheet.width * scale));
  canvas.height = Math.max(1, Math.round(sheet.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(picture, sheet.image.x * scale, sheet.image.y * scale, sheet.image.w * scale, sheet.image.h * scale);
  const cover = redact && edits && coverOf(page);
  if (cover) paintCovered(ctx, cover, { page: sheet, edits: editsOf(page), redactions: sheetRects(barsOf(page), sheet) });
  else if (redact) paintStack(ctx, edits ? editsOf(page) : [], sheetRects(barsOf(page), sheet), sheet);
  else if (edits) paintEdits(ctx, page.edits, sheet);
  return canvas;
}

// Edições e tarjas com o texto escrito nelas, na ordem de criação (paintStack, #52), num canvas que é a página como
// aparece (Word e página de PDF).
function paintOver(canvas, page, { redact = true, edits = true } = {}) {
  const ctx = canvas.getContext('2d');
  const size = visibleSize(page);
  const cover = redact && edits && coverOf(page);
  if (cover) paintCovered(ctx, cover, { page: size, edits: editsOf(page), redactions: barsOf(page) });
  else if (redact) paintStack(ctx, edits ? editsOf(page) : [], barsOf(page), size);
  else if (edits) paintEdits(ctx, page.edits, size);
}

// ---------- O que sai dos pixels (#87) ----------
// Antes de reduzir, recortar e filtrar, sai da imagem original o que as tarjas e as edições escondem, com a margem
// (page-clean.js). A tarja é pintada até o fim da margem (barsOf), na prévia e no PDF.

const pageKey = (page) => [page.id, page.rotation, page.quad ?? null, els.pageSize.value, els.margin.value, page.doc?.form?.pageVersion(page.index) ?? 0, page.redactions ?? []];
const keyOfClean = (page, edits = page.edits) => JSON.stringify([...pageKey(page), barsOf(page), (edits ?? []).filter(hides), everyHiding(page), storedOf(page)]);
// A base da medida das edições: a página já sem o que elas escondem. extra: as de "em todas as páginas".
const baseKey = (page, extra = []) => coverBaseKey(page) + JSON.stringify([barsOf(page), page.kind === 'pdf' ? [] : [...page.edits ?? [], ...extra].filter(hides)]);
// As imagens postas que o aparelho só limpa na cópia guardada (ownSize).
const storedOf = (page) => (page.edits ?? []).filter((edit) => edit.type === 'image' && imageRecord(edit.image)?.stored).map((edit) => edit.image);

// As edições de "em todas as páginas" desta página, uma lista para cada jeito como ela sai (allPagesByPage).
let everyPage = null;
function everyOf(page) {
  if (!allPages.active()) return [];
  if (!everyPage) {
    everyPage = allPagesByPage();
    queueMicrotask(() => { everyPage = null; }); // vale só para as contas seguidas
  }
  return [...everyPage.get(page)?.values() ?? []];
}
// As que escondem, todas juntas: a leitura do OCR é uma só para todos os arquivos.
const everyHiding = (page) => [...new Map(everyOf(page).flat().filter(hides).map((edit) => [JSON.stringify(edit), edit])).values()];

// Da página do Word como aparece, de 0 a 1, aos pixels de uma imagem dela.
function itemMap({ layout, rotation }, item, { width, height }) {
  return (point) => {
    const { x0, y0 } = toUnrotated([{ x0: point[0], y0: point[1], x1: point[0], y1: point[1] }], rotation)[0];
    return [((x0 * layout.width - item.x) / item.w) * width, ((y0 * layout.height - item.y) / item.h) * height];
  };
}

// As imagens da página, onde a tarja é marcada: de 0 a 1 na foto ou na página como aparece. grow: a tarja com a margem dali.
function picturesOf(page) {
  const list = [];
  let sheet = null;
  if (isPhoto(page)) {
    const map = sourceMap({ width: page.width, height: page.height }, page);
    sheet = photoSheet(drawnSize(page.width, page.height, page));
    list.push({ area: { x0: 0, y0: 0, x1: 1, y1: 1 }, grow: (rect) => grownRect(rect, map, MARGIN) });
  } else {
    for (const group of isDocument(page) ? layoutImages(page) : page.images?.key === imagesKey(page) ? page.images.list : []) {
      const [box] = group.boxes;
      const map = box.item ? itemMap(page, box.item, box.item.size) : ([u, v]) => [((u - box.x0) / (box.x1 - box.x0)) * box.across, ((v - box.y0) / (box.y1 - box.y0)) * box.down];
      list.push({ area: group, grow: group.boxes.length === 1 ? (rect) => grownRect(rect, map, MARGIN) : (rect) => widened(rect, reachOf(page, group)) });
    }
  }
  for (const edit of page.edits ?? []) {
    const record = edit.type === 'image' && imageRecord(edit.image);
    if (!record) continue;
    const own = mapOf(imageUnit(edit, ownSize(record)));
    if (!sheet) { list.push({ area: edit, grow: (rect) => grownRect(rect, own, MARGIN), edit }); continue; }
    const { image, width, height } = sheet;
    const map = ([u, v]) => own([(image.x + u * image.w) / width, (image.y + v * image.h) / height]);
    list.push({ edit, grow: (rect) => grownRect(rect, map, MARGIN), area: onPhoto(edit, sheet) });
  }
  return list;
}

// Uma caixa da folha na foto, de 0 a 1.
const onPhoto = ({ x0, y0, x1, y1 }, { width, height, image }) => ({ x0: (x0 * width - image.x) / image.w, x1: (x1 * width - image.x) / image.w, y0: (y0 * height - image.y) / image.h, y1: (y1 * height - image.y) / image.h });
const widened = ({ x0, y0, x1, y1 }, [across, down]) => ({ x0: Math.max(0, x0 - across), y0: Math.max(0, y0 - down), x1: Math.min(1, x1 + across), y1: Math.min(1, y1 + down) });

// As imagens de uma página do Word (joinImages).
const layoutImages = (page) => joinImages(page.layout.items.flatMap((item) => {
  if (item.type !== 'image' || !item.size) return [];
  const { width, height } = item.size;
  const sideways = page.rotation % 180 !== 0;
  return [{ ...imageArea(page, item), across: sideways ? height : width, down: sideways ? width : height, item }];
}));

// As imagens de um grupo em que algo foi escondido, e a margem dele na página: a da de pixels maiores entre elas.
const touchedIn = (page, group) => {
  const hiding = [...page.redactions ?? [], ...(page.edits ?? []).filter(hides), ...everyHiding(page)];
  return group.boxes.filter((box) => hiding.some((each) => meets(each, box)));
};
function reachOf(page, group) {
  const boxes = touchedIn(page, group);
  return [Math.max(0, ...boxes.map((box) => (MARGIN * (box.x1 - box.x0)) / box.across)), Math.max(0, ...boxes.map((box) => (MARGIN * (box.y1 - box.y0)) / box.down))];
}

// As tarjas da página como são pintadas, uma lista de caixas para cada uma, na ordem de page.redactions. Sobre uma imagem, cobrem
// também a margem, sem sair dela nem passar por cima do texto que fica: ali a margem fica só apagada.
function shownBars(page) {
  const rects = page.redactions ?? [];
  if (!rects.length) return [];
  const every = everyOf(page);
  const key = JSON.stringify([pageKey(page), page.edits ?? [], every, page.images?.key ?? '', storedOf(page)]);
  if (page.bars?.key === key) return page.bars.shown;
  const pictures = picturesOf(page);
  const areas = rects.map((rect) => pictures.filter(({ area, edit }) => meets(rect, area) && !(edit && isAbove(edit, rect))).map(({ area, grow }) => {
    const grown = grow(rect);
    const inside = rect.x0 >= area.x0 - 1e-9 && rect.x1 <= area.x1 + 1e-9 && rect.y0 >= area.y0 - 1e-9 && rect.y1 <= area.y1 + 1e-9;
    return { inside, x0: Math.max(area.x0, grown.x0), y0: Math.max(area.y0, grown.y0), x1: Math.min(area.x1, grown.x1), y1: Math.min(area.y1, grown.y1) };
  }));
  const texts = textsOver(page, areas.flat(), every);
  const shown = rects.map((rect, place) => {
    if (!areas[place].length) return [rect];
    const out = areas[place].reduce((box, area) => ({ x0: Math.min(box.x0, area.x0), y0: Math.min(box.y0, area.y0), x1: Math.max(box.x1, area.x1), y1: Math.max(box.y1, area.y1) }), rect);
    const apart = [
      ...texts.filter((run) => !(run.edit && isAbove(run.edit, rect) && legibleOn(run.edit, rect) && texts.some(({ edit, ...box }) => edit === run.edit && meets(box, rect)))),
      ...rects.filter((other, i) => i !== place && (rect.text || other.text || (rect.color ?? 'black') !== (other.color ?? 'black'))),
    ].filter((box) => meets(box, out));
    if (!apart.length && areas[place].every(({ inside }) => inside)) {
      const [w, h] = [out.x1 - out.x0, out.y1 - out.y0];
      return [{ ...rect, ...out, ...(rect.text ? { room: [(rect.x0 - out.x0) / w, (rect.y0 - out.y0) / h, (rect.x1 - out.x0) / w, (rect.y1 - out.y0) / h] } : {}) }];
    }
    const extra = { ...(rect.color ? { color: rect.color } : {}), ...(rect.order === undefined ? {} : { order: rect.order }) };
    return [...subtract(areas[place], apart).map((box) => ({ ...box, ...extra })), rect];
  });
  page.bars = { key, shown, list: shown.flat() };
  return shown;
}
// Todas as caixas, uma atrás da outra.
const barsOf = (page) => (page.redactions?.length ? shownBars(page) && page.bars.list : page.redactions ?? []);

// O texto à vista por cima das imagens, onde uma tarja cresceria, nas medidas dela.
function textsOver(page, near, every) {
  if (!near.length) return [];
  const view = { page: visibleSize(page), make: newCanvas };
  const content = { edits: page.edits ?? [], extras: every, rects: page.redactions };
  if (!isPhoto(page)) return textOver(isDocument(page) ? { ...content, layout: page.layout, rotation: page.rotation } : content, near, view);
  const sheet = photoSheet(drawnSize(page.width, page.height, page));
  return textOver({ ...content, rects: sheetRects(page.redactions, sheet) }, sheetRects(near, sheet), { ...view, page: { width: sheet.width, height: sheet.height } })
    .map((run) => ({ ...run, ...onPhoto(run, sheet) }));
}

// O texto que a pessoa escreveu por cima da tarja, em cor que se lê sobre ela: ela cresce por baixo dele.
function legibleOn({ color = '#000000' }, rect) {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  const light = 0.299 * r + 0.587 * g + 0.114 * b;
  return rect.color === 'white' ? light < 128 : light > 128;
}

// As edições da página, com as imagens postas já sem o que está escondido nelas (updateClean).
const isPosted = (page) => page.posted?.from === page.edits && page.posted.key === keyOfClean(page);
const editsOf = (page) => (page.edits && isPosted(page) ? page.posted.edits : page.edits ?? []);

// Fora do que a pessoa cobriu, a margem apagou algo escrito: o aviso vai na prévia e no resultado. seen: já foi olhado.
function setRoom(page, found) {
  const key = keyOfClean(page);
  page.room = { ...(page.room?.key === key ? page.room : { key, written: false }), ...found };
}
const hasRoom = (page) => (!!page.room?.written && page.room.key === keyOfClean(page)) || barsOverInk(page);

// O que a tarja cresceu passa por cima de algo de um desenho ou de uma imagem posta que está embaixo dela.
function barsOverInk(page) {
  const rects = page.redactions ?? [];
  if (!rects.length) return false;
  const shown = shownBars(page);
  if (page.bars.over !== undefined) return page.bars.over;
  const edits = [...page.edits ?? [], ...everyHiding(page)].filter(hides);
  const sheet = isPhoto(page) ? photoSheet(drawnSize(page.width, page.height, page)) : null;
  const onPage = (list) => (sheet ? sheetRects(list, sheet) : list);
  const [own, view] = [onPage(rects), { page: sheet ? { width: sheet.width, height: sheet.height } : visibleSize(page), make: newCanvas }];
  page.bars.over = edits.length > 0 && rects.some((rect, i) => {
    const box = onPage(shown[i]);
    // A imagem que a própria tarja pega já foi olhada ao ser limpa (cleanImages); a transparente, não.
    const under = edits.filter((edit) => !isAbove(edit, rect) && !(edit.type === 'image' && meets(edit, own[i]) && !imageRecord(edit.image)?.mask));
    return under.some((edit) => { // a tarja que está embaixo dele não conta como o que a pessoa cobriu
      const more = subtract(box, own.filter((_, k) => !isAbove(edit, rects[k])));
      return more.length > 0 && inkIn([edit], more, view);
    });
  });
  return page.bars.over;
}
const roomNote = (page) => (hasRoom(page) ? ROOM_NOTE() : '');

// As edições de uma lista da página, com as imagens postas já limpas. origins: de cada uma, a que veio na lista.
const origins = new WeakMap();
async function cleanPosted(page, list) {
  const sheet = isPhoto(page) ? photoSheet(drawnSize(page.width, page.height, page)) : null;
  const onPage = (rects) => (sheet ? sheetRects(rects, sheet) : rects);
  const found = await cleanImages(list, { page: visibleSize(page), rects: onPage(page.redactions ?? []), shown: shownBars(page).map(onPage), make: newCanvas });
  found.edits.forEach((edit, i) => { if (edit !== list[i]) origins.set(edit, list[i]); });
  return found;
}

// Limpa as imagens postas. Sem conseguir, a prévia as mostra como vieram e, ao gerar (strict), o PDF não sai.
async function updateClean(page, strict = false) {
  if (!page.redactions?.length && !page.edits?.some(hides)) return;
  if (page.kind === 'pdf' && page.redactions?.length) await findImages(page).catch((err) => console.error(err)); // ao gerar, tenta de novo
  for (let turn = 0; turn < 3; turn++) {
    if (page.posted && !page.posted.failed && isPosted(page)) return;
    const [key, from] = [keyOfClean(page), page.edits];
    let done;
    try {
      done = await cleanPosted(page, from ?? []);
    } catch (err) {
      if (strict) throw err;
      console.error(err);
      done = { edits: from ?? [], failed: true };
    }
    if (page.edits !== from) return;
    if (keyOfClean(page) !== key) continue; // a margem é outra (again)
    page.posted = { key, from, edits: done.edits, failed: !!done.failed };
    if (done.written) setRoom(page, { written: true });
    return;
  }
}

// As edições da página com estas de "em todas as páginas", as imagens postas já sem o que todas elas escondem.
async function editsWith(page, extra) {
  const all = [...page.edits ?? [], ...extra];
  for (let turn = 0; turn < 3; turn++) {
    await updateClean(page, true);
    if (!all.some((edit) => edit.type === 'image') || !(page.redactions?.length || extra.some(hides))) break;
    const { edits, written, again } = await cleanPosted(page, all);
    if (again) continue;
    if (written) setRoom(page, { written: true });
    return edits;
  }
  return [...editsOf(page), ...extra];
}

// A prévia já diz se a margem pegou algo escrito: na foto e na página de PDF, só a imagem inteira mostra.
async function updateRoom(page) {
  if (!(page.redactions?.length || page.edits?.some(hides)) || hasRoom(page) || (page.room?.seen && page.room.key === keyOfClean(page))) return;
  try {
    if (isPhoto(page)) (await openPhoto(page, { maxSide: VIEW_SIDE })).release();
    else if (isDocument(page)) await cleanLayout(page);
    else if (pdfAsImage(page)) {
      const { canvas, written, clean } = await drawCleanPdf(page, measureSide(visibleSize(page)), page.edits);
      canvas.width = canvas.height = 0;
      if (written) setRoom(page, { written: true });
      if (!clean) return;
    }
    setRoom(page, { seen: true });
  } catch (err) {
    console.error(err); // ao gerar, sem conseguir, o PDF não sai
  }
}

// A foto sem o que está escondido, para renderPage. A que não esconde nada volta como veio.
function cleanPhoto(page, image, { maxSide, edits = page.edits ?? [], extra = [] }) {
  const hiding = [...edits, ...extra].filter(hides);
  const rects = page.redactions ?? [];
  const same = { ...image, release: () => {}, written: false };
  if (!rects.length && !hiding.length) return same;
  const out = drawnSize(image.width, image.height, { rotation: page.rotation, quad: page.quad, maxSide });
  const sheet = photoSheet(out);
  const { image: at, width, height } = sheet;
  const toSource = sourceMap(image, page);
  const parts = hiddenParts({ edits: hiding, rects: sheetRects(rects, sheet) }, {
    page: { width, height }, area: onSheet(sheet), out, make: newCanvas,
    map: ([u, v]) => toSource([(u * width - at.x) / at.w, (v * height - at.y) / at.h]),
    bars: { rects, shown: shownBars(page), map: toSource },
  });
  if (!parts.length) return same;
  const scale = image.width / page.width; // na miniatura, a margem na mesma proporção
  const { canvas, written } = cleanPicture(image, parts, MARGIN * scale, newCanvas);
  return { source: canvas, width: canvas.width, height: canvas.height, written, release: () => { canvas.width = canvas.height = 0; } };
}

// A foto aberta e já sem o que está escondido. A original sai da memória antes de reduzir. image: já aberta. Com a tela cheia
// aberta, a que acabou de ser usada serve mais uma vez: aplicar e mostrar de novo é uma limpeza só.
let held = null; // {key, clean}
let viewing = false;
function dropHeld() {
  held?.clean.release();
  held = null;
}
async function openPhoto(page, { image = null, ...options }) {
  const { maxSide, edits = page.edits ?? [], extra = [] } = options;
  if (!page.redactions?.length && ![...edits, ...extra].some(hides)) return image ?? decodeFile(page.file);
  const key = JSON.stringify([keyOfClean(page, [...edits, ...extra]), maxSide]);
  if (!image && held?.key === key) {
    const { clean } = held;
    held = null;
    return clean;
  }
  dropHeld(); // a de antes da mudança não espera na memória
  const original = image ?? await decodeFile(page.file);
  let clean;
  try {
    clean = cleanPhoto(page, original, options);
  } catch (err) {
    original.release();
    console.error(err);
    throw redactionError(t('Não deu para apagar uma parte da foto da página {n}: o PDF não foi gerado. Use uma foto menor e tente de novo.', { n: state.pages.indexOf(page) + 1 }));
  }
  if (clean.written) setRoom(page, { written: true });
  if (edits === (page.edits ?? edits)) setRoom(page, { seen: true });
  if (clean.source === original.source) return original;
  original.release();
  if (image) return clean;
  return { ...clean, release() {
    if (!viewing) { clean.release(); return; }
    dropHeld();
    held = { key, clean };
  } };
}

// As imagens do Word já limpas, menores, para a prévia e a medida: só as últimas, divididas entre as páginas que perdem o mesmo.
const CLEANED_PIXELS = 12e6;
const cleaned = []; // {jpeg, key, bitmap, written, atSize}, da mais nova à mais antiga
function keepCleaned(entry) {
  cleaned.unshift(entry);
  let sum = 0;
  const last = cleaned.findIndex(({ bitmap }, i) => { sum += bitmap.width * bitmap.height; return i > 0 && sum > CLEANED_PIXELS; });
  if (last > 0) cleaned.length = last;
}

// A página do Word com as imagens sem o que está escondido: bitmap, para a prévia e a medida; clean, para refazer na original
// (rewriteImage).
async function cleanLayout(page, edits = page.edits) {
  const hiding = (edits ?? []).filter(hides);
  const rects = page.redactions ?? [];
  if (!rects.length && !hiding.length) return page.layout;
  const size = visibleSize(page);
  const shown = shownBars(page);
  const boxes = new Map(layoutImages(page).flatMap((group) => group.boxes.map((box) => [box.item, { box, group }])));
  let changed = false;
  let written = false;
  const items = [];
  for (const item of page.layout.items) {
    if (item.type !== 'image' || !item.size) { items.push(item); continue; }
    const own = readJpegInfo(item.jpeg);
    const { box = null, group = null } = boxes.get(item) ?? {}; // sem grupo: pequena e sozinha, sem margem
    const around = group?.boxes.length > 1; // o que foi escondido na vizinha alcança esta
    const reach = around ? reachOf(page, group) : [0, 0];
    const area = around ? { x0: box.x0 - reach[0], y0: box.y0 - reach[1], x1: box.x1 + reach[0], y1: box.y1 + reach[1] } : imageArea(page, item);
    if (![...rects, ...hiding].some((each) => meets(each, area))) { items.push(item); continue; }
    const margin = around ? Math.max((reach[0] * box.across) / (box.x1 - box.x0), (reach[1] * box.down) / (box.y1 - box.y0)) : group ? MARGIN : 0;
    const partsAt = ({ width, height }) => hiddenParts({ edits: hiding, rects }, {
      page: size, area, map: itemMap(page, item, { width, height }), step: [width / own.width / grow[0], height / own.height / grow[1]], bars: { rects, shown }, make: newCanvas,
    });
    // A de pixels maiores que um traço cresce antes, sem suavizar (hideSize): senão o traço levaria o pixel inteiro.
    const more = hiding.length ? hideSize(item.size, item, { scale: 8 }) : item.size;
    const grow = [more.width / item.size.width, more.height / item.size.height];
    const parts = partsAt(more);
    if (!parts.length) { items.push(item); continue; }
    const from = (source) => {
      const scale = Math.max(...grow) * (source.width / item.size.width);
      const [width, height] = [source.width * grow[0], source.height * grow[1]];
      return cleanPicture({ source, width, height }, partsAt({ width, height }), margin * scale, newCanvas, { around });
    };
    const key = JSON.stringify([parts, page.rotation, around ? margin : 0]);
    let found = cleaned.find((each) => each.jpeg === item.jpeg && each.key === key);
    if (!found) {
      try {
        found = { jpeg: item.jpeg, key, ...await cleanBitmap(item, from) };
      } catch (err) {
        console.error(err);
        throw redactionError(t('Não deu para apagar uma parte de uma imagem da página {n}: o PDF não foi gerado. Diminua essa imagem no Word e tente de novo.', { n: state.pages.indexOf(page) + 1 }));
      }
      keepCleaned(found);
    }
    written ||= found.written;
    items.push({ ...item, bitmap: found.bitmap, source: item.bitmap, clean: { from, grow, key, atSize: found.atSize } });
    changed = true;
  }
  if (written) setRoom(page, { written: true });
  return changed ? { ...page.layout, items } : page.layout;
}

// atSize: do tamanho em que foi limpa.
async function cleanBitmap(item, from) {
  const source = item.full ? await item.full() : item.bitmap;
  let done;
  try {
    done = from(source);
  } finally {
    if (item.full) source.width = source.height = 0;
  }
  const { canvas, written } = done;
  const scale = Math.min(1, VIEW_SIDE / Math.max(canvas.width, canvas.height));
  if (scale === 1) return { bitmap: canvas, written, atSize: true };
  const bitmap = newCanvas(Math.max(1, Math.round(canvas.width * scale)), Math.max(1, Math.round(canvas.height * scale)));
  const ctx = bitmap.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, bitmap.width, bitmap.height);
  canvas.width = canvas.height = 0;
  return { bitmap, written, atSize: false };
}

// Onde estão as imagens de uma página de PDF (page.images), em grupos (joinImages). null: não deu para saber agora.
const imagesKey = (page) => JSON.stringify([page.rotation, page.doc.form?.pageVersion(page.index) ?? 0]);
async function findImages(page) {
  const key = imagesKey(page);
  if (page.images?.key === key) return page.images.list;
  const tools = await loadPdfTools();
  const { canvas, real, images } = await tools.drawPdfPage(page.doc, { index: page.index, ...page.size }, { maxSide: THUMB_SIDE, rotation: page.rotation, number: page.number, images: true });
  canvas.width = canvas.height = 0;
  if (!real || !images) return null;
  page.images = { key, list: joinImages(images) };
  return page.images.list;
}

const DRAW_PIXELS = 16e6; // o que o canvas do iPhone aguenta
// Página de PDF que sai como imagem, sem o que está escondido: desenhada no tamanho da imagem de dentro e só então reduzida.
// clean: saiu tudo. Sem conseguir, a prévia mostra a página como está e, com strict, dá erro.
async function drawCleanPdf(page, maxSide, edits = [], { strict = false } = {}) {
  const tools = await loadPdfTools();
  const drawAt = (side) => tools.drawPdfPage(page.doc, { index: page.index, ...page.size }, { maxSide: side, rotation: page.rotation, number: page.number });
  const hiding = (edits ?? []).filter(hides);
  const rects = page.redactions ?? [];
  if (!rects.length && !hiding.length) return { ...await drawAt(maxSide), clean: true };
  const fail = () => redactionError(t('Não deu para apagar uma parte da página {n}: o PDF não foi gerado. Tente de novo.', { n: state.pages.indexOf(page) + 1 }));
  const images = await findImages(page);
  if (!images) {
    const drawn = await drawAt(maxSide);
    if (!strict || !drawn.real) return { ...drawn, clean: false }; // sem o desenho, quem chama já diz (requireDrawn)
    drawn.canvas.width = drawn.canvas.height = 0;
    throw fail();
  }
  const shown = shownBars(page);
  const size = visibleSize(page);
  const touched = images.map((group) => ({ group, boxes: group.boxes.filter((box) => [...rects, ...hiding].some((each) => meets(each, box))) })).filter(({ boxes }) => boxes.length);
  const finest = Math.max(0, ...touched.flatMap(({ boxes }) => boxes).map((box) => Math.max(box.across / ((box.x1 - box.x0) * size.width), box.down / ((box.y1 - box.y0) * size.height)))); // pixels por ponto
  const long = Math.max(size.width, size.height);
  const side = Math.max(maxSide, Math.min(Math.round(long * finest), Math.floor(long * Math.sqrt(DRAW_PIXELS / (size.width * size.height)))));
  const drawn = await drawAt(side);
  if (!drawn.real) return { ...drawn, clean: false };
  const { canvas } = drawn;
  const { width, height } = canvas;
  const reduce = Math.min(1, maxSide / Math.max(width, height));
  const out = { width: Math.max(1, Math.round(width * reduce)), height: Math.max(1, Math.round(height * reduce)) };
  const partsIn = (area, map) => hiddenParts({ edits: hiding, rects }, { page: size, map, area, out, bars: { rects, shown }, make: newCanvas });
  let small = canvas;
  try {
    const ctx = canvas.getContext('2d');
    let written = false;
    for (const { group, boxes } of touched) { // a margem de cada imagem, medida nela e sem sair dela
      const [left, top] = [Math.max(0, Math.floor(group.x0 * width)), Math.max(0, Math.floor(group.y0 * height))];
      const [wide, high] = [Math.min(width, Math.ceil(group.x1 * width)) - left, Math.min(height, Math.ceil(group.y1 * height)) - top];
      if (wide <= 0 || high <= 0) continue;
      const joined = group.boxes.length > 1;
      const reach = joined && reachOf(page, group);
      const margin = joined ? Math.max(reach[0] * width, reach[1] * height)
        : MARGIN * Math.max(((boxes[0].x1 - boxes[0].x0) * width) / boxes[0].across, ((boxes[0].y1 - boxes[0].y0) * height) / boxes[0].down);
      const within = joined ? group.boxes.map((box) => [Math.floor(box.x0 * width) - left, Math.floor(box.y0 * height) - top, Math.ceil(box.x1 * width) - left, Math.ceil(box.y1 * height) - top]) : null;
      const inside = { canvas: { width: wide, height: high }, getImageData: (x, y, w, h) => ctx.getImageData(x + left, y + top, w, h), putImageData: (image, x, y) => ctx.putImageData(image, x + left, y + top) };
      if (clearAreas(inside, partsIn(group, ([u, v]) => [u * width - left, v * height - top]), margin, within).written) written = true;
    }
    clearAreas(ctx, partsIn({ x0: 0, y0: 0, x1: 1, y1: 1 }, ([u, v]) => [u * width, v * height]), 0); // e o que elas escondem, em toda a página
    if (reduce < 1) {
      small = newCanvas(out.width, out.height);
      const ctx = small.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(canvas, 0, 0, out.width, out.height);
      canvas.width = canvas.height = 0;
    }
    return { ...drawn, canvas: small, written, clean: true };
  } catch (err) {
    canvas.width = canvas.height = small.width = small.height = 0;
    console.error(err);
    if (!strict) return { ...await drawAt(maxSide), clean: false };
    throw fail();
  }
}

// ---------- O que as edições taparam (#54) ----------
// A medida é a mesma para a miniatura, a tela cheia, o OCR, a cópia do texto e o PDF (page-cover.js). A das edições da
// própria página fica em page.cover, refeita com a miniatura; a que junta as de "em todas as páginas",
// ao gerar, ao copiar o texto e, em segundo plano, para o resumo do OCR (measureAllPages).

// O que as edições da página não deixam ver, com ou sem conteúdo (#81).
const hiddenOf = (page) => page.cover?.value ?? null;
// O mesmo, quando a página muda por isso: quiet é só ponto de foto ou de imagem, que sai dos pixels ao gerar.
const coverOf = (page) => (hiddenOf(page)?.quiet ? null : hiddenOf(page));
// E quando muda o que o OCR lê: traço fino numa foto não atrapalha a leitura.
const readCover = (page) => (hiddenOf(page)?.quiet && !hiddenOf(page).thick ? null : hiddenOf(page));
// A medida falhou: não se sabe se algo foi tapado, e isso nunca vale como "nada foi". O aviso e o resumo contam como
// tapado; gerar e copiar medem de novo e, sem conseguir, param (coverError e, na cópia, copyCovers).
const coverFailed = (page) => !!page.cover?.failed;
const coverError = (page) => page.cover?.reason || t('Não deu para conferir o que as edições taparam na página {n}: o PDF não foi gerado. Tente de novo.', { n: state.pages.indexOf(page) + 1 });

// O que muda a página embaixo das edições.
const coverBaseKey = (page) => JSON.stringify([page.id, page.rotation, page.redactions ?? [], isPhoto(page)
  ? [page.quad, page.filter, els.pageSize.value, els.margin.value] : page.doc?.form?.pageVersion(page.index) ?? 0]);

let lastBase = null; // {key, base}: a página medida por último, para as mudanças seguidas no Editar

function photoBase(page, picture) {
  const sheet = photoSheet({ width: picture.width, height: picture.height });
  const canvas = photoOnSheet(picture, page, measureSide(sheet), { edits: false, redact: false });
  return { canvas, page: { width: sheet.width, height: sheet.height }, redactions: sheetRects(barsOf(page), sheet), smooth: true, always: [onSheet(sheet)], photo: true };
}

// Onde a foto fica na folha, e uma imagem do Word na página como aparece, de 0 a 1.
const onSheet = ({ width, height, image }) => ({ x0: image.x / width, y0: image.y / height, x1: (image.x + image.w) / width, y1: (image.y + image.h) / height });
const imageArea = ({ layout, rotation }, item) => toRotatedRects([{ x0: item.x / layout.width, y0: item.y / layout.height, x1: (item.x + item.w) / layout.width, y1: (item.y + item.h) / layout.height }], rotation)[0];

// A página como aparece, sem as edições e com as tarjas, para medir. keep: guardada para as próximas mudanças. original: com o
// que as edições escondem nas imagens (seenIn). extra: as de "em todas as páginas", quando são medidas com as da página.
async function coverBase(page, keep = true, original = false, extra = []) {
  const key = baseKey(page, extra);
  if (!original && lastBase?.key === key) return lastBase.base;
  let base;
  if (isPhoto(page)) {
    const picture = await renderPhoto(page, true, true, { original, extra });
    base = photoBase(page, picture);
    picture.width = picture.height = 0;
  } else {
    const size = visibleSize(page);
    const redactions = barsOf(page);
    let canvas;
    let letters;
    let uncertain = false;
    let smooth = false; // só onde não há texto selecionável a perder; no Word, só sai a letra tapada
    let always = null;
    if (isDocument(page)) {
      const { drawDocumentPage } = await loadDocuments();
      canvas = drawDocumentPage(original ? page.layout : await cleanLayout(page, [...page.edits ?? [], ...extra]), { maxSide: measureSide(size), rotation: page.rotation });
      always = page.layout.items.filter((item) => item.type === 'image').map((item) => imageArea(page, item));
      letters = layoutLetters(page.layout, page.rotation, redactions);
      smooth = true;
    } else {
      const tools = await loadPdfTools();
      const drawn = await tools.drawPdfPage(page.doc, { index: page.index, ...page.size }, { maxSide: measureSide(size), rotation: page.rotation, number: page.number });
      const text = await tools.pdfPageTextItems(page.doc, page.index).catch(() => null);
      canvas = drawn.canvas;
      letters = shownLetters(text?.items ?? [], page.rotation, redactions);
      uncertain = !drawn.real || !!drawn.missing || !text || text.items.some((item) => item.loose); // sem ver tudo, o que uma edição pega vale como tapado
      smooth = !text?.items.length;
    }
    paintRedactions(canvas.getContext('2d'), redactions, canvas.width, canvas.height);
    base = { canvas, page: size, redactions, letters, uncertain, smooth, always };
  }
  if (keep) lastBase = { key, base };
  return base;
}

// O que estas edições tapam na página, ou null.
async function measureCover(page, edits, { keep = true, pause = nextFrame } = {}) {
  if (!canCover(edits)) return null;
  const extra = edits.filter((edit) => edit.everyPage && hides(edit));
  const own = !keep && lastBase?.key !== baseKey(page, extra); // desenhada só para esta medida
  const { canvas, ...base } = await coverBase(page, keep, false, extra);
  try {
    await ensurePageTextFonts(edits, base.redactions).catch(() => {});
    const cover = await findCovered({ ...base, base: canvas, edits, pause });
    if (!cover || page.kind === 'pdf' || !edits.some(hides)) return cover;
    const seen = await seenIn(page, edits, pause);
    return Object.assign(cover, { noticed: cover.noticed || !!seen?.noticed, seen: seen && !seen.quiet ? seen : null });
  } finally {
    if (own) canvas.width = canvas.height = 0;
  }
}

// O que as edições tapam em foto e Word, medido na página original, antes da limpeza. Só serve para o aviso e para a
// conferência do arquivo pronto (checkRedactions): a imagem que sai não depende disto.
async function seenIn(page, edits, pause) {
  const { canvas, ...base } = await coverBase(page, false, true);
  try {
    const own = edits.map((edit) => origins.get(edit) ?? edit); // as imagens postas como vieram
    return await findCovered({ ...base, base: canvas, edits: own, pause });
  } finally {
    canvas.width = canvas.height = 0;
  }
}

const newCanvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });

async function updateCover(page) {
  if (!canCover(page.edits)) {
    page.cover = null;
    return;
  }
  const keyOf = () => coverBaseKey(page) + JSON.stringify([page.edits, barsOf(page), storedOf(page)]);
  const key = keyOf();
  if (page.cover?.key === key && !page.cover.failed) return;
  try {
    const value = await measureCover(page, editsOf(page));
    if (keyOf() === key) page.cover = { key, value };
  } catch (err) {
    console.error(err);
    if (keyOf() === key) page.cover = { key, value: null, failed: true, reason: err?.name === 'RedactionError' ? err.message : '' }; // coverFailed
  }
}

// As edições por cima da imagem que o OCR vai ler (o canvas inteiro: na foto, só a foto), sem o que elas taparam.
function paintForOcr(canvas, page) {
  const cover = readCover(page);
  if (!cover) return;
  const ctx = canvas.getContext('2d');
  if (!isPhoto(page)) {
    paintCovered(ctx, cover, { page: visibleSize(page), edits: editsOf(page), redactions: barsOf(page), wipe: true });
    return;
  }
  const sheet = photoSheet({ width: canvas.width, height: canvas.height });
  if (cover.quiet) {
    hideCovered(ctx, cover, photoUnit(canvas, sheet), { thick: true }); // as edições vão no PDF como texto e traço
    return;
  }
  const [width, , , height, x, y] = photoUnit(canvas, sheet);
  paintCovered(ctx, cover, { page: sheet, edits: editsOf(page), redactions: sheetRects(barsOf(page), sheet), wipe: true, area: { x, y, width, height } });
}

// A matriz que leva a folha, de 0 a 1, aos pixels da foto (o canvas inteiro).
function photoUnit(canvas, sheet) {
  const [sx, sy] = [canvas.width / sheet.image.w, canvas.height / sheet.image.h];
  return [sheet.width * sx, 0, 0, sheet.height * sy, -sheet.image.x * sx, -sheet.image.y * sy];
}

// Palavras do OCR de uma página sem as que estão sobre algo tapado. shape: a imagem lida (foto). since: o que já estava
// tapado na leitura, quando o OCR não viu todas as edições (keepWords).
function wordsLeft(page, words, shape, { cover = readCover(page), edits = page.edits, since } = {}) {
  if (!cover) return words;
  if (!isPhoto(page)) return keepWords(words, cover, { edits, redactions: barsOf(page), since });
  return keepWords(words, cover, { edits, redactions: barsOf(page), since, box: onSheet(photoSheet(shape)) });
}

// O layout do Word sem as letras sob as tarjas nem sob o que foi tapado, e as imagens a pintar.
const shownLayout = (page, cover = coverOf(page), layout = page.layout) => {
  const rects = toUnrotated(barsOf(page), page.rotation);
  return cover ? coveredLayout(layout, rects, page.rotation, cover) : redactLayout(layout, rects);
};
const shownText = (page, cover = coverOf(page)) => documentText(cover ? { ...page.layout, items: shownLayout(page, cover).items } : page.layout,
  toUnrotated(barsOf(page), page.rotation));

// Alguma tarja da página tem texto escrito por cima (#24).
const hasReplacement = (page) => !!page.redactions?.some((rect) => rect.text?.trim());

// Foto sem edição na tela (só a imagem, já tarjada nos pixels): o texto das tarjas por cima.
function writeOnPicture(picture, page) {
  if (hasReplacement(page)) paintReplacements(picture.getContext('2d'), barsOf(page), picture.width, picture.height);
}

// Pede a senha de um PDF protegido. Devolve a senha, ou null se a pessoa pular o arquivo. O campo é limpo na hora.
function askPdfPassword(name, wrong) {
  return new Promise((resolve) => {
    const dialog = els.pdfPasswordDialog;
    const status = (message, kind = 'info') => {
      els.pdfPasswordStatus.textContent = message;
      els.pdfPasswordStatus.dataset.kind = kind;
    };
    const finish = (value) => {
      els.pdfPasswordOpen.removeEventListener('click', submit);
      els.pdfPasswordSkip.removeEventListener('click', skip);
      els.pdfPasswordInput.removeEventListener('keydown', onKey);
      dialog.removeEventListener('cancel', onCancel);
      els.pdfPasswordInput.value = '';
      dialog.close();
      resolve(value);
    };
    const submit = () => {
      const value = els.pdfPasswordInput.value;
      if (!value) {
        status(t('Digite a senha do PDF.'), 'error');
        els.pdfPasswordInput.focus();
        return;
      }
      finish(value);
    };
    const skip = () => finish(null);
    const onKey = (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      submit();
    };
    const onCancel = (event) => { // Esc: o mesmo que pular
      event.preventDefault();
      finish(null);
    };
    els.pdfPasswordName.textContent = name;
    els.pdfPasswordInput.value = '';
    status(wrong ? t('A senha não confere. Confira maiúsculas e minúsculas e tente de novo.') : '', wrong ? 'error' : 'info');
    els.pdfPasswordOpen.addEventListener('click', submit);
    els.pdfPasswordSkip.addEventListener('click', skip);
    els.pdfPasswordInput.addEventListener('keydown', onKey);
    dialog.addEventListener('cancel', onCancel);
    dialog.showModal();
    els.pdfPasswordInput.focus();
  });
}

// Valores do formulário de um PDF mudaram (form.setValue ou form.clear, em pdf-form.js): as páginas dele com campos
// que mudaram são desenhadas de novo, como vão sair (com os valores fixos), e o PDF gerado antes deixa de valer.
// O mesmo campo vale em todas as páginas e em todos os arquivos com ele.
async function formChanged(doc, changed) {
  discardPdf();
  const affected = state.pages.filter((page) => page.kind === 'pdf' && page.doc === doc && changed.has(page.index));
  for (const page of affected) await refreshThumb(page);
  if (affected.length) renderPages();
}

// Valores do painel de preenchimento (form-panel.js) gravados no formulário do PDF: o mesmo campo vale em todas as
// páginas e arquivos com ele, e as páginas são desenhadas de novo pelo onChange (formChanged). Devolve o aviso, que
// também vai para a tela cheia: quantos campos, o que não coube, o que não serviu para o formato e os obrigatórios que
// ficaram vazios (avisados, sem bloquear).
async function saveFormValues(page, changes, { empty = [], invalid = [] } = {}) {
  const { form } = page.doc;
  let clipped = 0;
  for (const [id, value] of changes) if (form.setValue(id, value).clipped) clipped++;
  const index = state.pages.indexOf(page) + 1;
  const names = (list) => {
    const shown = list.slice(0, 3);
    return list.length > 3 ? t('{list} e mais {n}', { list: shown.join(', '), n: list.length - 3 })
      : shown.length > 1 ? t('{a} e {b}', { a: shown.slice(0, -1).join(', '), b: shown.at(-1) }) : shown[0];
  };
  const parts = [changes.size
    ? plural(changes.size, 'Página {page}: {n} campo preenchido, fixo na página do PDF.', 'Página {page}: {n} campos preenchidos, fixos na página do PDF.', { page: index })
    : t('Página {page}: nenhum valor mudou.', { page: index })];
  if (clipped) parts.push(plural(clipped, 'Um valor não coube no campo e sai cortado.', '{n} valores não couberam no campo e saem cortados.'));
  if (invalid.length) parts.push(t('Fora do formato do formulário, como digitado: {names}.', { names: names(invalid) }));
  if (empty.length) parts.push(plural(empty.length, 'Ficou vazio o campo obrigatório {names}.', 'Ficaram vazios os campos obrigatórios {names}.', { names: names(empty) }));
  const message = parts.join(' ');
  announce(message, empty.length || invalid.length || clipped ? 'error' : 'info');
  return message;
}

// Página de PDF desenhada pelo PDF.js; se não der, um cartão com o formato da folha e o número.
// redact: com as tarjas da página por cima (false na tela de tarjar, que desenha as caixas à parte); edits: com as
// edições (false no modo Editar, que as desenha à parte).
async function drawPdfPage(page, maxSide, { redact = true, edits = true } = {}) {
  const tools = await loadPdfTools();
  const { canvas, real, missing } = await (redact && pdfAsImage(page) ? drawCleanPdf(page, maxSide, edits ? page.edits : []) : tools.drawPdfPage(page.doc, { index: page.index, ...page.size }, {
    maxSide, rotation: page.rotation, number: page.number,
  }));
  page.drawn = real && !missing;
  try {
    paintOver(canvas, page, { redact, edits });
    return await canvasToBlob(canvas, 'image/png');
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// Página de documento desenhada como vai sair no PDF. PNG: texto nítido, sem os borrões do JPEG.
async function drawDocument(page, maxSide, { redact = true, edits = true } = {}) {
  const { drawDocumentPage } = await loadDocuments();
  // Com algo tapado, as letras embaixo saem como no PDF; as tarjas entram com as edições (paintOver).
  let clean = page.layout;
  if (redact) {
    try {
      clean = await cleanLayout(page, edits ? page.edits : []);
    } catch (err) {
      if (err?.name !== 'RedactionError') throw err; // a tela mostra a imagem como veio; ao gerar, o PDF não sai
    }
  }
  const layout = redact && edits && coverOf(page) ? { ...clean, items: shownLayout(page, coverOf(page), clean).items.filter((item) => item.type !== 'redaction') } : clean;
  const canvas = drawDocumentPage(layout, { maxSide, rotation: page.rotation });
  paintOver(canvas, page, { redact, edits });
  try {
    return await canvasToBlob(canvas, 'image/png');
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// ---------- Lista de páginas ----------

const filterOptions = (selected) =>
  Object.entries(FILTERS).map(([value, label]) => el('option', { value, textContent: label, selected: value === selected }));

// ---------- Recomendação de qualidade ----------
// A qualidade limita o lado MAIOR da página. Numa página comprida (conta, cupom, extrato) sobra pouca
// largura e o texto miúdo perde definição. Quando a foto tem resolução para mais, sugere a qualidade Alta.

const NARROW_SIDE = 1000; // lado menor, em pixels, abaixo do qual texto pequeno começa a sofrer

function wouldGainFromHigh(page) {
  if (!isPhoto(page)) return false; // texto de verdade ou página de PDF: a qualidade não muda nada
  const size = page.quad
    ? quadSize(page.quad.map(([x, y]) => [x * page.width, y * page.height]), page.width, page.height)
    : { width: page.width, height: page.height };
  const long = Math.max(size.width, size.height);
  const short = Math.min(size.width, size.height);
  const scale = Math.min(1, QUALITY[els.quality.value].maxSide / long);
  const scaleHigh = Math.min(1, QUALITY.high.maxSide / long);
  return short * scale < NARROW_SIDE && scaleHigh > scale * 1.2;
}

function updateQualityTip() {
  els.qualityTip.hidden = els.quality.value === 'high' || !state.pages.some(wouldGainFromHigh);
}

els.qualityTipApply.addEventListener('click', () => {
  setChoice(els.quality, 'high');
  discardPdf();
  updateQualityTip();
  announce(t('Qualidade Alta selecionada.'));
  focusChoice(els.quality);
});

// Menu "Mais ações" aberto: o id da página (a lista é recriada a cada mudança, e o menu continua aberto nela).
let openMenu = null;

function renderPages() {
  updateQualityTip();
  const total = state.pages.length;
  els.workspace.hidden = total === 0;
  els.dockBar.hidden = total === 0;
  els.count.textContent = total ? plural(total, '{n} página', '{n} páginas') : '';

  // Filtro, tamanho, margem e qualidade só valem para fotos: documento do Word e PDF seguem o próprio arquivo.
  const hasPhotos = state.pages.some(isPhoto);
  for (const control of [els.filterAll, els.pageSize, els.margin, els.quality]) control.closest('.field').hidden = !hasPhotos;
  // OCR nas fotos e nas páginas de PDF escaneado (as de PDF que já têm texto são puladas); o Word já tem texto.
  els.ocrField.hidden = !hasPhotos && !state.pages.some((page) => page.kind === 'pdf');
  updatePdfaOption();
  els.documentNote.hidden = state.pages.every(isPhoto);
  els.pdfCompress.closest('.field').hidden = !state.pages.some((page) => page.kind === 'pdf');
  updateCompressTip();
  els.rangesField.hidden = els.outputMode.value !== 'ranges';
  renderOutputPreview();
  updateSummaries();

  // Linha do total no pé do recibo: só o que o app sabe de verdade (o tamanho do PDF só existe depois de gerar).
  els.pagesTotal.replaceChildren(...(total ? [el('span', { textContent: t('Total') }), el('b', { textContent: plural(total, '{n} página', '{n} páginas') })] : []));

  // Item do recibo: número (01, 02…), miniatura (abre a tela cheia), nome e meta em mono, Tarjar e Editar à mão; a
  // alça de arrastar e o botão "Mais ações", que abre o menu do item (recorte, mover ← →, girar, filtro e remover).
  // Mover por botão fica no menu: é a alternativa ao arrasto (WCAG 2.5.7). A alça fica fora do Tab e do leitor de
  // tela. O número desenhado não é lido: o leitor ouve "Página 2 de 3" no começo do nome.
  if (!state.pages.some((page) => page.id === openMenu)) openMenu = null;
  const dialogOpen = !!document.querySelector('dialog[open]');
  els.pages.replaceChildren(...state.pages.map((page, i) => {
    const doc = !isPhoto(page);
    // Botão do menu: texto visível, e o nome começa por ele e diz de que página é.
    const button = (action, iconName, label, disabled = false) => el('button', {
      type: 'button', className: `btn page-menu-btn page-menu-${action}`, disabled: disabled || state.busy,
      'aria-label': t('{label} (página {n})', { label, n: i + 1 }), 'data-action': action,
    }, [icon(iconName), ` ${label}`]);
    // Tarjar e Editar à mão no item: abrem a tela cheia já no modo. O nome começa pelo texto visível.
    const mode = (action, iconName, label) => el('button', {
      type: 'button', className: `btn page-mode page-mode-${action}`, 'data-action': action, disabled: state.busy,
      'aria-label': t('{label}, página {n}', { label, n: i + 1 }),
    }, [icon(iconName), ` ${label}`]);
    const menuId = `page-menu-${page.id}`;
    const open = openMenu === page.id;

    // Carimbo "Tarjado": batido uma vez só, quando aparece com a tela cheia já fechada (a página tarjada lá dentro
    // ganha o carimbo ao voltar para a lista, em viewer onClose).
    let stamp = [];
    if (!page.redactions?.length) page.stamped = false;
    else {
      const strike = !page.stamped && !dialogOpen;
      if (strike) page.stamped = true;
      stamp = [el('span', { className: `stamp stamp-sm page-stamp${strike ? ' stamp-in' : ''}`, textContent: t('Tarjado') })];
    }

    const meta = doc
      ? [
        // "PDF · pág. 2 de 5" na tela; o leitor de tela lê "PDF, página 2 de 5".
        el('span', { textContent: `${page.kind === 'pdf' ? 'PDF' : 'Word'} · ${t('pág. {n} de {total}', { n: page.number, total: page.total })}`, 'aria-hidden': 'true' }),
        el('span', { className: 'sr-only', textContent: `${page.kind === 'pdf' ? 'PDF' : 'Word'}${t(', página {n} de {total}', { n: page.number, total: page.total })}` }),
      ]
      : [el('span', { textContent: [t('Foto'), fileType(page.file), page.file?.size ? formatBytes(page.file.size) : ''].filter(Boolean).join(' · ') })];

    return el('li', { className: `page-card${open ? ' menu-open' : ''}`, 'data-id': page.id }, [
      el('span', { className: 'page-num', textContent: String(i + 1).padStart(2, '0'), 'aria-hidden': 'true' }),
      el('button', {
        type: 'button', className: 'thumb', 'data-action': 'view', disabled: state.busy,
        'aria-label': doc ? t('Ver a página {n} em tela cheia', { n: i + 1 }) : t('Ver a página {n} em tela cheia e recortar', { n: i + 1 }),
      }, [el('img', { src: page.thumbUrl, alt: '' })]),
      el('div', { className: 'page-info' }, [
        el('p', { className: 'page-name', title: page.name ?? page.file?.name ?? '' }, [
          el('span', { className: 'sr-only', textContent: `${t('Página {n} de {total}', { n: i + 1, total })}: ` }),
          page.name ?? page.file?.name ?? t('Foto'),
        ]),
        el('p', { className: 'page-meta' }, meta),
        ...stamp,
        // Bordas do papel não achadas: o "Recortar" fica à mão no item, sem ir ao menu "···" (#36).
        ...(page.edgesMissed ? [el('p', { className: 'page-edges' }, [
          el('span', { textContent: t('Bordas não achadas.') }), ' ',
          el('button', {
            type: 'button', className: 'btn btn-ghost page-edges-crop', 'data-action': 'crop', disabled: state.busy,
            'aria-label': t('{label}, página {n}', { label: t('Recortar'), n: i + 1 }),
          }, [icon('crop'), ` ${t('Recortar')}`]),
        ])] : []),
      ]),
      el('div', { className: 'page-modes' }, [mode('redact', 'redact', t('Tarjar')), mode('edit', 'edit', t('Editar'))]),
      el('span', { className: 'drag-handle', title: t('Arraste para mudar a página de lugar'), 'aria-hidden': 'true' }, [icon('grip')]),
      el('button', {
        type: 'button', className: 'icon-btn page-more', disabled: state.busy, title: t('Mais ações, página {n}', { n: i + 1 }),
        'aria-label': t('Mais ações, página {n}', { n: i + 1 }), 'aria-expanded': String(open), 'aria-controls': menuId,
      }, [icon('more')]),
      el('div', { className: 'page-menu', id: menuId, role: 'group', 'aria-label': t('Mais ações, página {n}', { n: i + 1 }), hidden: !open }, [
        // O recorte é o ajuste que mais muda o resultado da foto: primeiro do menu (e também na miniatura).
        ...(doc ? [] : [cropButton(t('Recortar'), i + 1)]),
        button('left', 'left', t('Mover para antes'), i === 0),
        button('right', 'right', t('Mover para depois'), i === total - 1),
        button('rotate', 'rotate', t('Girar')),
        ...(doc ? [] : [el('label', { className: 'page-filter-field' }, [
          el('span', { textContent: t('Filtro') }),
          el('select', {
            className: 'page-filter', 'aria-label': t('Filtro da página {n}', { n: i + 1 }), disabled: state.busy,
          }, filterOptions(page.filter)),
        ])]),
        button('remove', 'remove', t('Remover')),
      ]),
    ]);
  }));
}

// Tipo da foto para a meta do item (JPG, PNG, HEIC…): pelo tipo do arquivo ou, sem ele, pela extensão.
function fileType(file) {
  const type = /^image\/(\w+)/.exec(file?.type ?? '')?.[1] ?? /\.(\w+)$/.exec(file?.name ?? '')?.[1] ?? '';
  return type.toUpperCase().replace('JPEG', 'JPG');
}

function cropButton(label, n) {
  return el('button', {
    type: 'button', className: 'btn page-menu-btn btn-crop', 'data-action': 'crop', disabled: state.busy,
    'aria-label': t('{label}, página {n}', { label, n }),
  }, [icon('crop'), ` ${label}`]);
}

// A lista é recriada a cada mudança: devolve o foco a um controle do cartão na posição `index`.
function focusCard(index, selector, fallback = '.page-more') {
  const card = els.pages.children[Math.min(index, els.pages.children.length - 1)];
  const visible = (sel) => [...(card?.querySelectorAll(sel) ?? [])].find((node) => !node.disabled && node.offsetParent);
  const target = visible(selector) ?? visible(fallback) ?? visible('button');
  if (target) target.focus();
  else focusAddButton();
}

// Lista vazia: o foco vai para o botão principal de adicionar que estiver visível.
function focusAddButton() {
  (els.takePhoto.offsetParent ? els.takePhoto : els.pickFiles).focus();
}

function findPage(target) {
  const card = target.closest('.page-card');
  return card && state.pages.findIndex((p) => p.id === Number(card.dataset.id));
}

els.pages.addEventListener('click', async (event) => {
  const more = event.target.closest('.page-more');
  if (more && !state.busy) {
    toggleMenu(more.closest('.page-card'), more.getAttribute('aria-expanded') !== 'true');
    return;
  }
  const button = event.target.closest('button[data-action]');
  if (!button || state.busy) return;
  const index = findPage(button);
  const page = state.pages[index];
  if (button.dataset.action === 'view' || button.dataset.action === 'crop') {
    toggleMenu(button.closest('.page-card'), false);
    openViewer(page, t('Página {n} de {total}', { n: index + 1, total: state.pages.length }), button.dataset.action === 'crop');
    return;
  }
  // Tarjar e Editar: a tela cheia abre e entra no modo pelo próprio botão dela (o mesmo caminho do toque lá dentro).
  if (button.dataset.action === 'redact' || button.dataset.action === 'edit') {
    openViewer(page, t('Página {n} de {total}', { n: index + 1, total: state.pages.length }));
    document.getElementById(`viewer-${button.dataset.action}`).click();
    return;
  }
  discardPdf();

  switch (button.dataset.action) {
    case 'left':
    case 'right': {
      const to = index + (button.dataset.action === 'left' ? -1 : 1);
      finishUndo();
      [state.pages[index], state.pages[to]] = [state.pages[to], state.pages[index]];
      renderPages();
      // Na ponta da lista o mesmo botão fica desabilitado: o foco vai para o do outro lado.
      focusCard(to, `[data-action="${button.dataset.action}"]`, '[data-action="left"], [data-action="right"]');
      break;
    }
    case 'rotate':
      page.rotation = (page.rotation + 90) % 360;
      if (page.redactions?.length) page.redactions = rotateRedactions(page.redactions, 90);
      if (page.edits?.length) page.edits = rotateEdits(page.edits, 90); // a folha da foto gira junto com a imagem
      page.ocr = null; // o OCR lê a página de pé: com outro giro, lê de novo
      await refreshThumb(page);
      renderPages();
      if (focusLost()) els.pages.children[state.pages.indexOf(page)]?.querySelector('[data-action="rotate"]')?.focus();
      break;
    case 'remove':
      removePage(index);
      break;
  }
});

els.pages.addEventListener('change', async (event) => {
  if (!event.target.matches('.page-filter') || state.busy) return;
  const page = state.pages[findPage(event.target)];
  page.filter = event.target.value;
  page.ocr = null;
  discardPdf();
  await refreshThumb(page);
  renderPages();
  // Quem trocou o filtro pelo teclado continua no mesmo seletor.
  const index = state.pages.indexOf(page);
  if (index >= 0 && focusLost()) focusCard(index, '.page-filter');
});

// Arrastar pela alça (reorder.js): a ordem só muda ao soltar, e soltar no mesmo lugar não muda nada.
// Menu "Mais ações" do item: abre embaixo da linha, no lugar dela (sem cobrir nada). Esc fecha e devolve o foco ao
// botão; as setas andam entre os itens (o Tab também); tocar fora ou o foco sair do item fecham.
function toggleMenu(card, open, { focus = false } = {}) {
  if (!card) return;
  const more = card.querySelector('.page-more');
  const menu = card.querySelector('.page-menu');
  if (open) for (const other of els.pages.querySelectorAll('.page-card.menu-open')) if (other !== card) toggleMenu(other, false);
  openMenu = open ? Number(card.dataset.id) : openMenu === Number(card.dataset.id) ? null : openMenu;
  card.classList.toggle('menu-open', open);
  more.setAttribute('aria-expanded', String(open));
  menu.hidden = !open;
  if (open) menu.querySelector('button:not(:disabled), select:not(:disabled)')?.focus();
  else if (focus) more.focus();
}

els.pages.addEventListener('keydown', (event) => {
  const menu = event.target.closest('.page-menu');
  if (!menu) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    toggleMenu(menu.closest('.page-card'), false, { focus: true });
    return;
  }
  // Setas: entre os itens do menu. No seletor do filtro, as setas são dele.
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1, Home: -Infinity, End: Infinity }[event.key];
  if (!step || event.target.matches('select')) return;
  const items = [...menu.querySelectorAll('button:not(:disabled), select:not(:disabled)')];
  const at = items.indexOf(event.target);
  const next = step === -Infinity ? 0 : step === Infinity ? items.length - 1 : (at + step + items.length) % items.length;
  event.preventDefault();
  items[next]?.focus();
});

els.pages.addEventListener('focusout', (event) => {
  const card = event.target.closest('.page-card.menu-open');
  // relatedTarget nulo: a lista foi recriada ou a janela perdeu o foco; aí o menu fica como está.
  if (card && event.relatedTarget && !card.contains(event.relatedTarget)) toggleMenu(card, false);
});

document.addEventListener('pointerdown', (event) => {
  const card = els.pages.querySelector('.page-card.menu-open');
  if (card && !event.target.closest?.('.page-menu, .page-more')) toggleMenu(card, false);
});

setupReorder(els.pages, {
  enabled: () => !state.busy,
  move(from, to) {
    finishUndo();
    state.pages = moveItem(state.pages, from, to);
    discardPdf();
    renderPages();
    announce(t('Página {from} movida para a posição {to}.', { from: from + 1, to: to + 1 }));
  },
});

// ---------- Tela cheia e recorte ----------

// Página em tela cheia, como vai sair no PDF. redact e edits: com as tarjas e com as edições.
async function renderProcessed(page, { redact = true, edits = true } = {}) {
  if (redact) await updateClean(page);
  if (page.kind === 'pdf') return drawPdfPage(page, VIEW_SIDE, { redact, edits });
  if (isDocument(page)) return drawDocument(page, VIEW_SIDE, { redact, edits });
  const picture = await renderPhoto(page, redact, edits);
  const onSheet = edits && page.edits?.length;
  if (redact && !onSheet) writeOnPicture(picture, page);
  const canvas = onSheet ? photoOnSheet(picture, page, VIEW_SIDE, { redact }) : picture;
  try {
    return await canvasToBlob(canvas, 'image/jpeg', 0.9);
  } finally {
    canvas.width = canvas.height = 0;
    picture.width = picture.height = 0;
  }
}

// A foto em tela cheia: recortada, filtrada, girada e, com redact, tarjada e sem o que as tarjas e, com edits, as edições escondem.
// original: com as tarjas, mas sem a limpeza (seenIn); extra: as edições de "em todas as páginas" que também contam.
async function renderPhoto(page, redact = true, edits = true, { original = false, extra = [] } = {}) {
  const image = redact && !original ? await openPhoto(page, { maxSide: VIEW_SIDE, edits: edits ? page.edits : [], extra }) : await decodeFile(page.file);
  try {
    return await renderPageAsync(image.source, image.width, image.height, {
      rotation: page.rotation, filter: page.filter, quad: page.quad, maxSide: VIEW_SIDE,
      redactions: redact ? barsOf(page) : null,
    });
  } finally {
    image.release();
  }
}

// Foto para a tela das tarjas: só a imagem (as tarjas da foto são marcadas nela), sem as tarjas e com a parte das
// edições que cai sobre a imagem.
async function photoForRedaction(page) {
  const picture = await renderPhoto(page, false);
  try {
    if (page.edits?.length) {
      const sheet = photoSheet({ width: picture.width, height: picture.height });
      const scale = picture.width / sheet.image.w;
      paintEdits(picture.getContext('2d'), page.edits, sheet, {
        x: -sheet.image.x * scale, y: -sheet.image.y * scale, width: sheet.width * scale, height: sheet.height * scale,
      });
    }
    return await canvasToBlob(picture, 'image/jpeg', 0.9);
  } finally {
    picture.width = picture.height = 0;
  }
}

// Página para o modo Editar: como vai sair no PDF, mas sem as edições (o editor as desenha por cima), com o tamanho em
// pontos e as tarjas na página como aparece (o editor as pinta com as edições, na ordem de criação). Foto: a folha inteira.
async function editBase(page) {
  if (!isPhoto(page)) return { blob: await renderProcessed(page, { edits: false }), ...visibleSize(page), redactions: barsOf(page) };
  await updateClean(page);
  const key = baseKey(page);
  const picture = await renderPhoto(page, true, false);
  const sheet = photoSheet({ width: picture.width, height: picture.height });
  const canvas = photoOnSheet(picture, page, VIEW_SIDE, { edits: false });
  if (key === baseKey(page) && !page.edits?.some(hides)) lastBase = { key, base: photoBase(page, picture) }; // a medida das edições não desenha a foto de novo
  try {
    const blob = await canvasToBlob(canvas, 'image/jpeg', 0.9);
    return { blob, width: sheet.width, height: sheet.height, redactions: sheetRects(barsOf(page), sheet) };
  } finally {
    canvas.width = canvas.height = 0;
    picture.width = picture.height = 0;
  }
}

// Imagem que nenhuma página usa mais (removida, escolhida e cancelada, ou feita só para um PDF) sai da memória.
const dropImages = () => keepImages([...state.pages, removed?.page].flatMap((each) => [...each?.edits ?? [], ...each?.posted?.edits ?? []]));

const noTextNote = () => t('Esta página vai sair como imagem, sem texto. Para o texto continuar pesquisável, ligue o OCR nos ajustes.');

function openViewer(...args) {
  viewing = true;
  viewer.open(...args);
}
const viewer = setupViewer({
  renderProcessed,
  step(page, delta) {
    const index = state.pages.indexOf(page) + delta;
    const next = state.pages[index];
    return next ? { page: next, label: t('Página {n} de {total}', { n: index + 1, total: state.pages.length }) } : null;
  },
  canCrop: isPhoto,
  // "Formulário" sem campos (muitos dos públicos): a dica da tela cheia aponta para o Texto da v4.0.0. Só na página de
  // PDF sem campos que parece um formulário (linhas para preencher, quadrinhos), para não aparecer em todo PDF.
  formHint(page) {
    if (page.kind !== 'pdf' || page.doc.form?.fields.length) return Promise.resolve(null);
    page.formHint ??= loadPdfTools()
      .then((tools) => tools.pdfPageTextItems(page.doc, page.index))
      .then(({ items }) => (looksLikeForm(items) ? t('Este PDF não tem campos para preencher: para escrever nos espaços, use "Editar" e depois "Texto".') : null))
      .catch(() => null);
    return page.formHint;
  },
  viewHint: (page) => (page.kind === 'pdf' && !page.drawn && !pdfAsImage(page)
    ? t('Não deu para desenhar esta página aqui, mas no PDF novo ela sai igualzinha ao original.')
    : roomNote(page) || null),
  renderOriginal: (page) => canvasToBlob(
    renderPage(page.preview, page.preview.width, page.preview.height, { rotation: page.rotation }), 'image/jpeg', 0.9),
  detect: (page) => detectQuad(page.preview, page.preview.width, page.preview.height),
  async applyCrop(page, quad) {
    const changed = JSON.stringify(quad) !== JSON.stringify(page.quad);
    page.quad = quad;
    page.edgesMissed = false;
    page.ocr = null;
    // As tarjas e as edições ficam sobre a foto já recortada: com outro recorte, cobririam outro lugar. Saem, com aviso.
    const redactions = changed && !!page.redactions?.length;
    const edits = changed && !!page.edits?.length;
    if (redactions || edits) {
      page.redactions = [];
      page.edits = [];
      const n = state.pages.indexOf(page) + 1;
      announce(redactions && edits ? t('As tarjas e as edições da página {n} foram apagadas porque o recorte mudou: marque de novo.', { n })
        : redactions ? t('As tarjas da página {n} foram apagadas porque o recorte mudou: marque de novo.', { n })
        : t('As edições da página {n} foram apagadas porque o recorte mudou: marque de novo.', { n }), 'error');
    }
    discardPdf();
    await refreshThumb(page);
    renderPages();
  },
  renderPlain: (page) => (isPhoto(page) ? photoForRedaction(page) : renderProcessed(page, { redact: false })),
  redactHint: (page) => (page.kind === 'pdf'
    ? t('Arraste sobre o que esconder. Esta página é de um PDF: com tarja, ela sai como imagem, e o texto dela deixa de ser selecionável.')
    : hasImage(page) ? t('Arraste sobre o que esconder.') : t('Arraste sobre o que esconder. O que fica sob a tarja é apagado do PDF, não só coberto.')),
  async saveRedactions(page, list) {
    // Tarja marcada "Repetir em todas as páginas" (#37): cópia no mesmo lugar em cada outra página, sem repetir uma que
    // já esteja lá. As cópias são tarjas comuns, independentes: mudar uma não mexe nas outras.
    // A tarja nova ganha a ordem de criação (#52): as edições feitas antes ficam embaixo dela. A repetida leva a mesma.
    const plain = ({ everywhere, ...mark }) => mark;
    for (const mark of list) mark.order ??= nextOrder();
    const everywhere = list.filter((mark) => mark.everywhere).map(plain);
    page.redactions = list.map(plain);
    page.ocr = null;
    discardPdf();
    await refreshThumb(page);
    let copied = 0;
    for (const other of everywhere.length ? state.pages.filter((each) => each !== page) : []) {
      const have = other.redactions ?? [];
      const same = (a, b) => ['x0', 'y0', 'x1', 'y1'].every((key) => Math.abs(a[key] - b[key]) < 1e-6);
      const add = everywhere.filter((mark) => !have.some((each) => same(each, mark)));
      if (!add.length) continue;
      other.redactions = [...have, ...add.map((mark) => ({ ...mark }))];
      other.ocr = null;
      await refreshThumb(other);
      copied++;
    }
    renderPages();
    const index = state.pages.indexOf(page) + 1;
    const also = copied ? ` ${plural(copied, 'A tarja repetida foi também para a outra página.', 'A tarja repetida foi também para {n} outras páginas.')}` : '';
    // Página de PDF com tarja e o OCR desligado: sai como imagem, sem texto. O aviso vai na lista e na tela cheia.
    const noText = pdfAsImage(page) && !els.ocr.checked ? noTextNote() : '';
    announce(`${list.length
      ? redactNote(page) ? plural(list.length, 'Página {page}: {n} tarja.', 'Página {page}: {n} tarjas.', { page: index })
        : plural(list.length, 'Página {page}: {n} tarja. O que está embaixo vai ser apagado do PDF.', 'Página {page}: {n} tarjas. O que está embaixo vai ser apagado do PDF.', { page: index })
      : t('Página {page}: sem tarjas.', { page: index })}${also}${noText ? ` ${noText}` : ''}${roomNote(page) ? ` ${roomNote(page)}` : ''}`);
    return [noText, roomNote(page)].filter(Boolean).join(' ');
  },
  copyText: pageText,
  textTargets: pageTextTargets,
  canCopy: () => !state.busy, // gerando o PDF ou procurando dados, o OCR e as páginas estão em uso
  editBase,
  async saveEdits(page, list) {
    page.edits = list;
    dropImages();
    discardPdf();
    await refreshThumb(page);
    renderPages();
    const index = state.pages.indexOf(page) + 1;
    // Algo ficou tapado: o aviso vai na lista e na tela cheia. Página de PDF sem o OCR: o mesmo aviso da tarja.
    const covered = !hiddenOf(page)?.noticed && !coverFailed(page) ? '' : pdfAsImage(page) && !els.ocr.checked ? noTextNote() : coverNote(page);
    const notes = [covered, roomNote(page)].filter(Boolean).join(' ');
    announce(`${list.length
      ? plural(list.length, 'Página {page}: {n} edição, fixa na página do PDF.', 'Página {page}: {n} edições, fixas na página do PDF.', { page: index })
      : t('Página {page}: sem edições.', { page: index })}${notes ? ` ${notes}` : ''}`);
    return notes;
  },
  // Durante a edição, antes de aplicar: o aviso, se estas edições tapam conteúdo ou se não deu para medir.
  coverNote: async (page, list) => ((await measureCover(page, list).catch((err) => { console.error(err); return { noticed: true }; }))?.noticed ? coverNote(page) : ''),
  // Preencher (form-panel.js): página de PDF com campos que dá para preencher (o XFA puro não dá).
  canFill: (page) => page.kind === 'pdf' && !!page.doc.form?.fillable && page.doc.form.pageFields(page.index).length > 0,
  // A página como vai sair (com os valores já aplicados, as edições e as tarjas), o formulário e onde ela está.
  async fillBase(page) {
    return { blob: await renderProcessed(page), ...visibleSize(page), form: page.doc.form, index: page.index, rotation: page.rotation };
  },
  // O texto da página (PDF.js), para os rótulos pelo texto em volta dos campos. Sem o PDF.js, ficam os do formulário.
  async fillText(page) {
    const tools = await loadPdfTools();
    return (await tools.pdfPageTextItems(page.doc, page.index).catch(() => null))?.items ?? null;
  },
  async saveForm(page, changes, problems) {
    return saveFormValues(page, changes, problems);
  },
  // A lista pode ter sido recriada enquanto a tela cheia estava aberta: devolve o foco ao cartão da página.
  onClose(page) {
    lastBase = null; // a página medida sai da memória
    viewing = false;
    dropHeld();
    const index = state.pages.indexOf(page);
    // Tarjada lá dentro: o carimbo "Tarjado" é batido agora, à vista.
    for (const each of state.pages) {
      if (!each.redactions?.length || each.stamped) continue;
      each.stamped = true;
      els.pages.children[state.pages.indexOf(each)]?.querySelector('.page-stamp')?.classList.add('stamp-in');
    }
    if (index >= 0) focusCard(index, '.thumb');
  },
});

// A miniatura demora um pouco: se nesse meio-tempo a pessoa já foi para outro controle, não puxa o foco de volta.
function focusLost() {
  return !document.activeElement || document.activeElement === document.body;
}

// ---------- Remover com "Desfazer" ----------
// Sem prazo: o "Desfazer" fica até a próxima mudança na lista (adicionar, mover, limpar ou remover outra página, que
// toma o lugar desta). A miniatura da página removida só é descartada aí. Pelo teclado, Ctrl+Z (⌘Z no Mac) desfaz
// de qualquer lugar da página, fora dos campos de texto e das janelas.

let removed = null; // { page, index, message }

function removePage(index) {
  finishUndo();
  const [page] = state.pages.splice(index, 1);
  renderPages();
  if (state.pages.length) focusCard(index, '.page-more');
  else focusAddButton();

  // O atalho só não aparece no toque (lá não há teclado para ele).
  const message = !matchMedia('(pointer: coarse)').matches
    ? t('Página {n} removida. Para trazer de volta, use "Desfazer" ({key}).', { n: index + 1, key: UNDO_KEY })
    : t('Página {n} removida. Para trazer de volta, use "Desfazer".', { n: index + 1 });
  removed = { page, index, message };
  announce(removed.message);
  els.undo.setAttribute('aria-label', t('Desfazer: trazer de volta a página {n}', { n: index + 1 }));
  els.undo.hidden = false;
}

// A lista mudou: a remoção não dá mais para desfazer.
function finishUndo() {
  if (!removed) return;
  URL.revokeObjectURL(removed.page.thumbUrl);
  // O aviso não promete mais o que já não dá para fazer.
  if (els.status.textContent === removed.message) announce(t('Página {n} removida.', { n: removed.index + 1 }));
  removed = null;
  els.undo.hidden = true;
}

function undoRemoval() {
  if (!removed || state.busy) return;
  const { page, index } = removed;
  removed = null;
  els.undo.hidden = true;
  const at = Math.min(index, state.pages.length);
  state.pages.splice(at, 0, page);
  discardPdf();
  renderPages();
  focusCard(at, '.page-more');
  announce(t('Página {n} de volta.', { n: at + 1 }));
}

els.undo.addEventListener('click', undoRemoval);

// Campo onde Ctrl+Z desfaz a digitação: aí o atalho é dele.
function editsText(target) {
  if (!(target instanceof Element)) return false;
  if (target.isContentEditable || target.matches('textarea, select')) return true;
  return target.matches('input') && !/^(checkbox|radio|button|submit|reset|range|color|file|image)$/.test(target.type);
}

document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'z') return;
  if (!removed || state.busy || event.defaultPrevented || editsText(event.target)) return;
  if (document.querySelector('dialog[open]')) return; // tela cheia, câmera, assinatura…: o atalho não mexe na lista atrás
  event.preventDefault();
  undoRemoval();
});

// Ctrl+Enter (⌘+Enter no Mac) gera o PDF de qualquer ponto da tela principal (#37), inclusive com o foco num campo dos
// ajustes. Com uma janela aberta, o atalho é dela.
const MAC = /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform ?? navigator.platform ?? '');
els.generate.setAttribute('aria-keyshortcuts', MAC ? 'Meta+Enter' : 'Control+Enter');
els.generate.title = MAC ? t('Atalho: ⌘+Enter') : t('Atalho: Ctrl+Enter');
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || !(MAC ? event.metaKey : event.ctrlKey) || event.shiftKey || event.altKey || event.repeat) return;
  if (event.defaultPrevented || state.busy || !state.pages.length || els.generate.disabled) return;
  if (document.querySelector('dialog[open]')) return;
  event.preventDefault();
  els.generate.click();
});

els.filterAll.append(...filterOptions('document'));
els.filterAll.addEventListener('change', async () => {
  if (state.busy) return;
  discardPdf();
  for (const page of state.pages) {
    if (!isPhoto(page)) continue;
    if (page.filter !== els.filterAll.value) page.ocr = null;
    page.filter = els.filterAll.value;
    await refreshThumb(page);
  }
  renderPages();
});

for (const select of [els.pageSize, els.margin, els.quality, els.ocr]) select.addEventListener('change', discardPdf);
// A folha da foto com edição muda com o tamanho e a margem: as edições vão junto, na mesma posição relativa, e a
// miniatura é desenhada de novo.
for (const select of [els.pageSize, els.margin]) {
  select.addEventListener('change', async () => {
    const edited = state.pages.filter((page) => isPhoto(page) && page.edits?.length);
    for (const page of edited) await refreshThumb(page);
    if (edited.length) renderPages();
  });
}
// Ligou o OCR: o código e o modelo (uns 2 MB) já começam a baixar, para o reconhecimento começar mais cedo ao gerar.
els.ocr.addEventListener('change', () => {
  if (els.ocr.checked) loadOcr().then(({ preloadOcr }) => preloadOcr(), () => {});
});

// PDF/A: com fotos e páginas de Word (que levam as fontes embutidas), sem página de outro PDF (que vem como está, com
// fontes e cores que o app não converte) e sem senha (o PDF/A não permite criptografia). O motivo de estar
// indisponível aparece logo abaixo da opção.
function pdfaUnavailable() {
  if (state.pages.some((page) => page.kind === 'pdf')) return t('O PDF/A não vale para páginas de outro PDF: com elas na lista, a opção fica indisponível.');
  if (els.protect.checked) return t('O PDF/A não permite senha: desligue "Proteger o PDF com senha" para usar.');
  return '';
}

function updatePdfaOption() {
  const reason = pdfaUnavailable();
  if (reason && els.pdfa.checked) els.pdfa.checked = false;
  if (!state.busy) els.pdfa.disabled = !!reason;
  els.pdfaBlocked.hidden = !reason;
  els.pdfaBlocked.textContent = reason;
  if (!state.busy) els.protect.disabled = els.pdfa.checked;
  els.protectBlocked.hidden = !els.pdfa.checked;
  updateSummaries();
}

els.pdfa.addEventListener('change', () => {
  discardPdf();
  updatePdfaOption();
});

// Proteger com senha: os campos só aparecem com a opção ligada; desligar apaga o que foi digitado.
els.protect.addEventListener('change', () => {
  discardPdf();
  updatePdfaOption();
  els.protectInputs.hidden = !els.protect.checked;
  if (els.protect.checked) els.protectPassword.focus();
  else {
    els.protectPassword.value = els.protectConfirm.value = '';
    hidePasswords(els.protectInputs);
  }
  for (const input of [els.protectPassword, els.protectConfirm]) clearFieldError(input);
});
for (const input of [els.protectPassword, els.protectConfirm]) input.addEventListener('input', discardPdf);

// Senha para proteger o PDF, já conferida. null: sem proteção; undefined: falta ou não confere (já avisado).
function protectionPassword() {
  if (!els.protect.checked) return null;
  const password = els.protectPassword.value;
  if (!password) {
    fieldError(els.protectPassword, els.protectPasswordError, t('Digite a senha para proteger o PDF.'));
    announce('');
    els.protectPassword.focus();
    return undefined;
  }
  if (password !== els.protectConfirm.value) {
    fieldError(els.protectConfirm, els.protectConfirmError, t('As duas senhas não são iguais. Digite de novo.'));
    announce('');
    els.protectConfirm.value = '';
    els.protectConfirm.focus();
    return undefined;
  }
  return password;
}
els.quality.addEventListener('change', updateQualityTip);
els.fileName.addEventListener('input', () => {
  discardPdf();
  nameChosen = true;
  suggestRun++; // uma sugestão ainda em andamento não troca mais o campo
  const typed = baseFileName();
  showNameNote('', needsSafeName(typed) ? safeName(typed, { fallback: t('documento') }) : '');
});

// "Limpar tudo" pede um segundo toque em vez de abrir um diálogo.
let clearTimer;
els.clear.addEventListener('click', () => {
  if (!els.clear.dataset.armed) {
    els.clear.dataset.armed = '1';
    els.clear.textContent = t('Mais uma vez para confirmar');
    clearTimer = setTimeout(disarmClear, 3000);
    return;
  }
  disarmClear();
  finishUndo();
  for (const page of state.pages) URL.revokeObjectURL(page.thumbUrl);
  if (state.pages.some((page) => page.kind === 'pdf')) loadPdfTools().then((tools) => tools.releasePdfPreviews()).catch(() => {});
  state.pages = [];
  forgetMedia(); // as imagens das edições e a rubrica (edit-media.js)
  state.compressChosen = false;
  els.pdfCompress.value = 'none';
  discardPdf();
  forgetFileName();
  renderPages();
  announce(t('Tudo limpo. Nada ficou guardado.'));
});

function disarmClear() {
  clearTimeout(clearTimer);
  delete els.clear.dataset.armed;
  els.clear.textContent = t('Limpar tudo');
}

// ---------- Gerar PDF ----------

function baseFileName() {
  return els.fileName.value.trim().replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-') || t('documento');
}

// ---------- Nome do arquivo sugerido (#43) ----------
// Enquanto a pessoa não digita no campo, o nome sai do tipo do documento (texto da primeira página que tem texto) ou
// do nome do primeiro arquivo, com a data de hoje (suggest-name.js). É recalculado ao adicionar arquivos e quando o
// OCR termina de ler (gerar com OCR, procurar dados). Só usa o texto que o app já tem: não roda OCR para isso. Nada
// fica guardado: "Limpar tudo" e recarregar a página voltam ao "documento".
let nameChosen = false; // a pessoa digitou no campo: nenhuma sugestão troca mais o nome
let suggestRun = 0; // a sugestão mais nova: uma mais antiga que termine depois não vale

async function suggestFileName() {
  if (nameChosen) return;
  const run = ++suggestRun;
  let text = '';
  for (const page of [...state.pages]) {
    text = await textForName(page).catch(() => '');
    if (run !== suggestRun) return;
    if (text.trim()) break;
  }
  const first = state.pages[0];
  const suggestion = suggestName({ text, fileName: first ? (isPhoto(first) ? first.file.name : first.name) : '', date: new Date(), lang: LANG });
  const name = suggestion?.name ?? t('documento');
  if (els.fileName.value !== name) {
    els.fileName.value = name;
    discardPdf(); // o PDF já gerado tem o nome antigo
    renderOutputPreview();
  }
  showNameNote(!suggestion ? '' : suggestion.from === 'content' ? t('Sugerido pelo conteúdo') : t('Sugerido pelo nome do arquivo'));
}

// Texto da página que o app já tem: Word, pelo layout (sem o que está sob as tarjas); OCR já feito e em dia; PDF com
// texto e sem tarja, pelo PDF.js. Foto sem OCR: nenhum.
async function textForName(page) {
  if (coverFailed(page)) return '';
  if (isDocument(page)) return shownText(page);
  if (page.ocr?.key === ocrKey(page) && !page.ocr.hasText && page.ocr.words?.length) return plainText(page.ocr.words);
  if (page.kind !== 'pdf' || pdfAsImage(page)) return '';
  const tools = await loadPdfTools();
  const { items, width, height } = await tools.pdfPageTextItems(page.doc, page.index);
  return linesText(items, { width, height });
}

// A nota embaixo do campo: de onde veio a sugestão, ou o botão que troca o nome digitado pelo nome seguro.
function showNameNote(text, safe = '') {
  if (safe) {
    const button = el('button', { type: 'button', className: 'note-link', textContent: t('Usar nome seguro para sistemas ({name})', { name: safe }) });
    button.addEventListener('click', () => {
      els.fileName.value = safe;
      discardPdf();
      renderOutputPreview();
      showNameNote('');
      els.fileName.focus();
    });
    els.fileNameNote.replaceChildren(button);
  } else {
    els.fileNameNote.textContent = text;
  }
  els.fileNameNote.hidden = !text && !safe;
}

// "Limpar tudo": o campo volta ao "documento", sem nota, e a próxima leva de arquivos sugere de novo.
function forgetFileName() {
  nameChosen = false;
  suggestRun++;
  els.fileName.value = t('documento');
  showNameNote('');
}

// Um PDF com tudo, um por página ou um por intervalo: posições da lista em cada arquivo.
function outputGroups(total) {
  if (els.outputMode.value === 'each') return Array.from({ length: total }, (_, i) => [i]);
  if (els.outputMode.value === 'ranges') return parseRanges(els.ranges.value, total);
  return [Array.from({ length: total }, (_, i) => i)];
}

// Nome de cada arquivo quando são vários: documento-03.pdf, documento-1-3.pdf…
function groupFileName(base, group, total) {
  if (els.outputMode.value === 'each') return `${base}-${String(group[0] + 1).padStart(String(total).length, '0')}.pdf`;
  const first = group[0] + 1;
  const last = group[group.length - 1] + 1;
  return `${base}-${first === last ? first : `${first}-${last}`}.pdf`;
}

// button e label: o botão que mostra o trabalho (o indicador e o texto) enquanto o app trabalha. Gerar o PDF usa o
// próprio "Gerar PDF"; a busca de dados usa o "Procurar dados para tarjar", e o "Gerar PDF" só trava, sem mudar de
// nome (#35). O botão volta com o conteúdo de antes.
let busyButton = null;
let busyContent = null;
function setBusy(busy, { button = els.generate, label = t('Gerando…') } = {}) {
  state.busy = busy;
  if (busy) disarmClear();
  els.generate.disabled = busy;
  if (busy) {
    busyButton = button;
    busyContent = [...button.childNodes];
    button.classList.add('btn-loading'); // roda o indicador antes do texto (css/style.css)
    button.textContent = label;
  } else if (busyButton) {
    busyButton.classList.remove('btn-loading');
    if (busyButton !== els.generate) busyButton.replaceChildren(...busyContent);
    busyButton = busyContent = null;
  }
  if (!busy) syncGenerate();
  els.sign.hidden = busy; // o "Cancelar" toma o lugar dele na barra
  if (busy) els.workspace.setAttribute('aria-busy', 'true');
  else els.workspace.removeAttribute('aria-busy');
  for (const control of lockedWhileBusy) control.disabled = busy;
  // "Em todas as páginas" (numeração, cabeçalho, rodapé, marca d'água, rubrica e "Desenhar de novo") inteiro: o
  // fieldset desligado desliga todo controle de dentro, e cada um volta ao estado dele ao religar.
  els.allPages.disabled = busy;
  if (busy) for (const control of els.pages.querySelectorAll('button, select')) control.disabled = true;
  else renderPages(); // recria os cartões liberados (mover nas pontas da lista continua desabilitado)
}

// Intervalos que não dá para usar: o motivo fica junto do campo, e o foco vai para ele.
function rangesError(err) {
  fieldError(els.ranges, els.rangesError, err.message);
  announce('');
  els.ranges.focus();
}

function discardPdf() {
  if (!state.output) return;
  for (const { url } of state.output) URL.revokeObjectURL(url);
  state.output = null;
  els.result.hidden = true;
  els.resultFiles.replaceChildren();
  syncGenerate();
}

// Um botão cheio por vez: com o PDF à vista, o principal é o "Baixar" do resultado, e o da barra vira contorno,
// "Gerar de novo". Qualquer mudança apaga o PDF (discardPdf) e devolve o "Gerar PDF" cheio. Gerando, o texto é o do
// setBusy.
function syncGenerate() {
  const again = Boolean(state.output) && !els.result.hidden;
  els.generate.classList.toggle('btn-primary', !again);
  if (!state.busy) els.generate.textContent = again ? t('Gerar de novo') : t('Gerar PDF');
}

// Sair da página (fechar, recarregar, outro endereço) apaga as páginas: nada fica guardado. Com páginas na lista e
// sem o PDF da versão atual (discardPdf apaga o gerado a cada mudança), o navegador pergunta antes, com o texto dele.
window.addEventListener('beforeunload', (event) => {
  if (!state.pages.length || state.output) return;
  event.preventDefault();
  event.returnValue = true; // navegadores antigos, que ainda não atendem o preventDefault
});

const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 0));

// O que muda o resultado do OCR: recorte, filtro, rotação e tarjas (a qualidade não: as posições do texto são
// guardadas relativas à imagem). O OCR lê a página como ela aparece no app, com o giro escolhido: é assim que a
// pessoa deixa o texto de pé, também numa página de PDF que o scanner gravou deitada.
// Com algo tapado pelas edições, elas entram também: a leitura de antes não vale, e a de agora não vale sem elas. As que podem
// esconder, inclusive as de "em todas as páginas", contam mesmo sem nada reconhecido embaixo.
const hidingKey = (edits) => { const hiding = edits.filter(hides); return hiding.length ? JSON.stringify(hiding) : ''; };
const ocrKey = (page) => (page.kind === 'pdf'
  ? JSON.stringify(['pdf', page.rotation, page.redactions ?? [], page.doc.form?.pageVersion(page.index) ?? 0])
  : JSON.stringify([page.quad, page.filter, page.rotation, page.redactions ?? []])) + (readCover(page) ? page.cover.key : '') + hidingKey([...page.edits ?? [], ...everyHiding(page)]);

class Cancelled extends Error {}

/**
 * Gera os PDFs. Ordem de cada página: montar, reconhecer o texto (OCR), comprimir e, por último, assinar.
 * @param {{signer?: object, stamp?: object | null, append?: object | null}} [options] signer: certificado aberto em
 *   sign.js, descartado no fim, dê certo ou não; stamp: carimbo visível ({page, position}); append: o PDF da lista,
 *   quando ele é assinado sem reescrever (unchangedPdf)
 */
async function generate({ signer, stamp = null, append = null } = {}) {
  if (!state.pages.length || state.busy) {
    signer?.discard();
    return;
  }
  let groups;
  try {
    groups = outputGroups(state.pages.length);
  } catch (err) {
    signer?.discard();
    rangesError(err);
    return;
  }
  const password = protectionPassword(); // proteger com senha: conferida antes de começar
  if (password === undefined) {
    signer?.discard();
    return;
  }
  const pdfa = els.pdfa.checked && !pdfaUnavailable();
  setBusy(true);
  dropHeld();
  discardPdf();
  const quality = QUALITY[els.quality.value];
  const margin = MARGINS[els.margin.value];
  const size = els.pageSize.value;

  const list = [...state.pages]; // retrato da lista: o PDF sai igual ao que estava na tela
  // Edições de cada página em cada arquivo: as da própria página e as de "em todas as páginas" (all-pages.js), que
  // contam a posição dentro do arquivo.
  let extras;
  let covers; // o que elas taparam (#54), por arquivo e posição: null, nada
  // Páginas de PDF que só podem sair como imagem num dos arquivos, pelo que dividem com as que ficaram de fora ou
  // que têm algo escondido (pdf-view.js). Vêm antes do OCR: ele precisa ler essas também.
  let drawnIn;
  const swapped = new Map(); // o que foi tapado (Cover) → as edições, com as imagens que outra esconde já sem essa parte
  const copied = new Map(); // `${g} ${p}` → as edições de uma página de PDF que só perde pontos das imagens do Editar
  const posted = new Map(); // `${g} ${p}` → as da página e as de "em todas as páginas", as imagens postas já limpas (editsWith)
  const editsIn = (g, p) => copied.get(`${g} ${p}`) ?? swapped.get(covers?.[g][p]) ?? posted.get(`${g} ${p}`);
  try {
    if (!append) {
      await cleanPdfImages(list);
      for (const page of list) {
        await updateClean(page, true);
        await updateCover(page);
      }
    }
    extras = allPagesEdits(groups, list);
    const same = new Map(); // com as mesmas repetidas, a página é limpa uma vez
    for (const [g, group] of groups.entries()) {
      for (const [p, i] of group.entries()) {
        const key = `${i} ${JSON.stringify(extras[g][p])}`;
        if (!same.has(key)) same.set(key, append ? [...editsOf(list[i]), ...extras[g][p]] : await editsWith(list[i], extras[g][p]));
        posted.set(`${g} ${p}`, same.get(key));
      }
    }
    covers = append ? groups.map((group) => group.map(() => null)) : await coversIn(groups, list, extras, editsIn);
    for (const [g, p] of covers.flatMap((each, i) => each.map((_, k) => [i, k]))) {
      const cover = covers[g][p];
      const wiped = !append && editsIn(g, p).some((edit) => edit.type === 'image' && imageRecord(edit.image)?.clean);
      if (wiped && !cover) copied.set(`${g} ${p}`, await hideImages(editsIn(g, p), null, newCanvas));
      else if (cover && (cover.under.size || wiped) && !swapped.has(cover)) swapped.set(cover, await hideImages(editsIn(g, p), cover.under, newCanvas));
      // A página de PDF embaixo não muda: ela é copiada como as outras, com as edições já trocadas.
      if (cover?.quiet && list[groups[g][p]].kind === 'pdf') {
        copied.set(`${g} ${p}`, editsIn(g, p));
        covers[g][p] = null;
      }
    }
    drawnIn = await pagesDrawnIn(groups, list, covers);
  } catch (err) {
    signer?.discard();
    dropImages();
    setBusy(false);
    console.error(err);
    announce(err?.name === 'RedactionError' ? err.message : t('Algo deu errado ao gerar o PDF: {message}', { message: err.message }), 'error');
    focusPinned(signer ? els.sign : els.generate);
    return;
  } finally {
    lastBase = null;
  }
  // As versões de cada página: uma por conjunto do que as edições de "em todas as páginas" escondem nela. Em cada uma, a página sem
  // nada tapado (plain) e as com algo tapado, uma por medida.
  const hidingIn = (g, p) => hidingKey(extras[g][p]);
  const versions = list.map((_, i) => {
    const sets = new Map();
    groups.forEach((group, g) => group.forEach((each, p) => {
      if (each !== i) return;
      const key = hidingIn(g, p);
      if (!sets.has(key)) sets.set(key, { extra: extras[g][p].filter(hides), plain: false, covered: new Map() });
      if (covers[g][p]) sets.get(key).covered.set(covers[g][p], editsIn(g, p));
      else sets.get(key).plain = true;
    }));
    return sets;
  });
  const coveredIn = (i) => [...versions[i].values()].flatMap(({ covered }) => [...covered]);
  const alsoDrawn = new Set([...drawnIn.flatMap((each) => [...each]), ...list.flatMap((_, i) => (coveredIn(i).length ? [i] : []))]
    .map((i) => list[i]).filter((page) => page.kind === 'pdf' && !pdfAsImage(page)));
  // OCR: nas fotos e nas páginas de PDF (as que já têm texto são puladas), e só nas que ainda não foram lidas com o
  // recorte, o filtro, a rotação e as tarjas de agora (ocrKey).
  const readable = (page) => isPhoto(page) || page.kind === 'pdf';
  const useOcr = els.ocr.checked && list.some(readable);
  const toRead = useOcr ? list.filter((page) => readable(page)
    && (page.ocr?.key !== ocrKey(page) || (alsoDrawn.has(page) && page.ocr.hasText && !page.ocr.words.length))) : [];
  const workers = toRead.length ? ocrWorkers(navigator, toRead.length) : 1; // dois só onde sobra memória
  let ocr = null; // motor do OCR, encerrado no fim
  let starting = null; // o motor ligando
  let cancelled = false;
  let finished = false;
  if (toRead.length) {
    els.cancel.hidden = false;
    state.cancel = () => {
      cancelled = true;
      els.cancel.disabled = true;
      ocr?.cancel();
    };
  }
  const stopIfCancelled = () => {
    if (cancelled) throw new Cancelled();
  };
  // O motor do OCR liga uma vez, quando a primeira página precisa dele (página de PDF que já tem texto não precisa).
  // Com foto para ler, ele já liga no começo, enquanto a primeira foto é montada.
  const engine = () => {
    if (!starting) {
      starting = (async () => {
        const { startOcr } = await loadOcr().catch(() => {
          throw ocrError(t('Não deu para carregar o reconhecimento de texto. Confira a conexão e tente de novo.'));
        });
        stopIfCancelled();
        const reader = await startOcr({ workers });
        // Cancelado, ou a geração parou com erro, enquanto o motor ligava: ele sai da memória na hora.
        if (cancelled || finished) {
          reader.terminate();
          throw new Cancelled();
        }
        return (ocr = reader);
      })();
      starting.catch(() => {}); // o erro aparece para quem espera o motor
    }
    return starting;
  };
  // Leituras do OCR em andamento, no máximo uma por worker. Enquanto o worker lê uma página, o app gera o JPEG dela.
  // Com um worker só (no iPhone, por exemplo), o app também decodifica a próxima foto, mas só recorta e filtra depois
  // que a leitura termina: a memória não passa da de antes, quando a foto da página ficava aberta durante a leitura.
  // Com dois, onde sobra memória, a página seguinte já fica pronta, esperando a vez.
  const single = workers === 1;
  const reading = new Set();
  let done = 0;
  let begin = 0; // quando a primeira leitura começou: base da estimativa do tempo que falta
  const free = async () => {
    while (reading.size >= (ocr?.workers ?? workers)) await Promise.race(reading);
  };
  const turn = async (page) => {
    if (!ocr) announce(t('Preparando o reconhecimento de texto (na primeira vez, o app baixa uns 5 MB)…'));
    const reader = await engine();
    await free();
    stopIfCancelled();
    begin ||= performance.now();
    announce(t('Reconhecendo o texto: página {n} de {total}…{note}', { n: toRead.indexOf(page) + 1, total: toRead.length, note: progressNote(performance.now() - begin, done, toRead.length) }));
    return reader;
  };
  // Guarda a leitura em andamento. A falha fica no Set e aparece na próxima espera pela vez ou no fim.
  const track = (words, save) => {
    const job = words.then((list) => {
      save(list);
      done++;
      reading.delete(job);
    });
    job.catch(() => {});
    reading.add(job);
  };

  let ok = false;
  try {
    // PDF assinado sem reescrever: o original vai inteiro, e a assinatura entra no fim (pdf-append.js).
    if (signer && append) {
      announce(t('Assinando o PDF…'));
      await nextFrame();
      const bytes = await signer.signExisting(append, new Date(), { stamp });
      const file = new File([bytes], `${baseFileName()}.pdf`, { type: 'application/pdf' });
      state.output = [{ file, before: null, url: URL.createObjectURL(file) }];
      showResult(groups, signer, { checks: [t('Assinado por {name}', { name: signer.name })] });
      announce(append.isSigned()
        ? t('PDF assinado. Ele só existe aqui no seu aparelho até você baixar. As assinaturas que ele já tinha continuam valendo.')
        : t('PDF assinado. Ele só existe aqui no seu aparelho até você baixar.'), 'success');
      ok = true;
      return;
    }

    // Fotos e documentos são processados uma vez só, mesmo que a página entre em mais de um arquivo.
    const pages = list.map(() => new Map()); // de cada página, o conjunto (versions) → ela montada
    const fused = new Map(); // o que foi tapado (Cover) → a página montada sem isso
    const rewritten = new Map(); // imagem do Word → as versões regravadas dela: a mesma serve para as páginas que perdem o mesmo
    if (toRead.some(isPhoto)) engine();
    for (const [i, page] of list.entries()) {
      // Com uma leitura em andamento, a mensagem continua sendo a dela.
      if (!reading.size) announce(t('Processando página {n} de {total}…', { n: i + 1, total: list.length }));
      await nextFrame();
      stopIfCancelled();
      if (page.kind === 'pdf') {
        if (toRead.includes(page)) {
          if (single) await free();
          const key = ocrKey(page);
          const scan = await readPdfPage(turn, page, alsoDrawn.has(page));
          if (!scan.words) page.ocr = { key, words: [], hasText: true };
          else track(scan.words, (words) => { page.ocr = { key, words, hasText: scan.hasText }; });
          stopIfCancelled();
        }
        // Com tarja, a página vira imagem (com os pixels sob a tarja pintados); sem, é copiada mais abaixo, junto
        // com as outras páginas do mesmo PDF (com a camada do OCR, se ela foi lida). A que não dá para saber o que usa
        // também vira imagem (pdf-usage.js).
        if (single && (pdfAsImage(page) || coveredIn(i).length)) await free();
        for (const [key, { extra, plain, covered }] of versions[i]) {
          if (plain && pdfAsImage(page)) pages[i].set(key, await rasterizePdfPage(page, quality, { edits: [...page.edits ?? [], ...extra] }));
          for (const [cover, edits] of covered) fused.set(cover, await rasterizePdfPage(page, quality, { cover, edits }));
        }
        continue;
      }
      if (isDocument(page)) {
        // Texto: o PDF desenha direto, sem imagem. Com tarja, o texto embaixo sai da página (redact.js).
        for (const [key, { extra, plain, covered }] of versions[i]) {
          if (plain) pages[i].set(key, await redactDocumentPage(page, { edits: [...page.edits ?? [], ...extra], rewritten }));
          for (const [cover, edits] of covered) fused.set(cover, await redactDocumentPage(page, { cover, edits, rewritten }));
        }
        continue;
      }
      // Com um worker só, a foto é decodificada enquanto ele ainda lê a anterior (que já saiu da memória), mas o
      // recorte e o filtro esperam a leitura terminar.
      let read = toRead.includes(page);
      // Com mais de um conjunto, a leitura é da foto sem o que todos eles escondem.
      const sets = [...read && versions[i].size !== 1 ? [['', { extra: everyHiding(page), plain: false, covered: new Map() }]] : [], ...versions[i]];
      for (const [key, { extra, plain, covered }] of sets) {
        let image = await decodeFile(page.file);
        let canvas;
        let source = null; // imagem para o OCR
        try {
          if (single) await free();
          image = await openPhoto(page, { image, maxSide: quality.maxSide, extra });
          // O filtro roda num Web Worker: a página continua respondendo durante a geração.
          canvas = await renderPageAsync(image.source, image.width, image.height, {
            rotation: page.rotation, filter: page.filter, quad: page.quad, maxSide: quality.maxSide, redactions: barsOf(page),
          });
          if (read) source = await ocrImage(image, canvas, page);
        } finally {
          image.release(); // a foto original não espera a vez do OCR na memória
        }
        const layout = layoutPage(canvas.width, canvas.height, size, margin);
        if (source) {
          read = false;
          try {
            const reader = await turn(page);
            const key = ocrKey(page);
            const { width, height } = canvas;
            // O OCR lê a foto já tarjada; o que ele achar sobre uma tarja (a borda da caixa, ruído) também sai.
            // Resolução da imagem na página do PDF, em pontos por polegada: ajuda o Tesseract a medir as letras.
            track(reader.recognize(source, { dpi: source.width / (layout.box.w / 72) }), (words) => {
              page.ocr = { key, words: wordsLeft(page, filterWords(words, barsOf(page)), { width, height }), size: { width, height } };
            });
          } finally {
            if (source !== canvas) source.width = source.height = 0; // os pixels já foram copiados
          }
        }
        stopIfCancelled();
        // O JPEG sai enquanto o worker lê a página: o recognize já copiou os pixels.
        for (const [cover, edits] of covered) fused.set(cover, cover.quiet ? { ...await hidePhoto(canvas, page, cover, quality), ...layout } : await fusePhoto(canvas, page, quality, { cover, edits }));
        if (plain) pages[i].set(key, { jpeg: new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', quality.jpeg)).arrayBuffer()), ...layout });
        canvas.width = canvas.height = 0; // devolve a memória do canvas na hora
      }
    }
    // As que viram imagem só em algum dos arquivos: a mesma imagem serve para todos eles.
    for (const [g, p, i] of groups.flatMap((group, g) => group.flatMap((i, p) => (drawnIn[g].has(i) && !covers[g][p] ? [[g, p, i]] : [])))) {
      const key = hidingIn(g, p);
      if (pages[i].has(key)) continue;
      stopIfCancelled();
      if (single) await free();
      pages[i].set(key, await rasterizePdfPage(list[i], quality, { edits: [...list[i].edits ?? [], ...versions[i].get(key).extra] }));
    }
    // As últimas leituras; depois, as palavras entram nas páginas que viraram imagem (fotos e páginas de PDF tarjadas).
    await Promise.all(reading);
    if (useOcr) {
      list.forEach((page, i) => {
        for (const built of pages[i].values()) if (built.jpeg && page.ocr?.words.length) built.ocr = layerWords(page, page.ocr.words, built);
        // A leitura já é sem o que as edições da página taparam; o que as de "em todas as páginas" tapam sai aqui.
        for (const [cover, edits] of page.ocr?.words.length ? coveredIn(i) : []) {
          const target = fused.get(cover);
          if (!target.jpeg) continue;
          target.ocr = layerWords(page, cover === hiddenOf(page) ? page.ocr.words : wordsLeft(page, page.ocr.words, page.ocr.size, { cover, edits, since: readCover(page) }), target);
        }
      });
    }
    // A página já montada que vai num lugar do arquivo, ou null quando ela é copiada do PDF de origem.
    const builtAt = (g, p) => {
      const i = groups[g][p];
      if (covers[g][p]) return fused.get(covers[g][p]);
      return list[i].kind !== 'pdf' || pdfAsImage(list[i]) || drawnIn[g].has(i) ? pages[i].get(hidingIn(g, p)) : null;
    };
    // O motor do OCR ocupa centenas de MB: sai da memória assim que as páginas terminam.
    ocr?.terminate();
    ocr = null;
    els.cancel.hidden = true;
    state.cancel = null;
    // O OCR acabou de ler: a sugestão de nome vê o texto novo antes de o nome dos arquivos sair (#43).
    if (toRead.length) await suggestFileName();

    // Páginas montadas acima (foto, Word, PDF tarjado) recebem as edições na hora de montar cada arquivo; as de PDF
    // copiadas, pelo copyPages. As com algo tapado já vêm com elas.
    // Na foto e na página de PDF tarjada, as tarjas vão junto quando há edição (vão de novo por cima dela) ou texto
    // escrito numa tarja (vai por cima dela, em pdf.js).
    const withEdits = (built, page, edits) => {
      if (built.covered) return built;
      const covers = built.jpeg && (edits.length || hasReplacement(page)) ? { redactions: barsOf(page) } : null;
      return !edits.length && !covers ? built : { ...built, ...(edits.length ? { edits } : {}), ...covers };
    };

    // Fontes embutidas: com PDF/A, toda fonte usada (Word, edições, carimbo); fora do PDF/A, só as fontes extras das
    // edições (Carlito, Caladea e Caveat), inclusive nas páginas copiadas de outro PDF.
    let fonts = null;
    const fontPages = groups.flatMap((group, g) => group.map((i, p) => builtAt(g, p) && withEdits(builtAt(g, p), list[i], editsIn(g, p))))
      .filter(Boolean);
    // Imagem das edições que uma tarja pega só em parte: essa parte sai dos pixels antes de montar (edit-image.js, já
    // carregado pelo editor quando há imagem).
    if (fontPages.some((page) => page.edits?.some((edit) => edit.type === 'image'))) {
      const { cutImages } = await import('./edit-image.js');
      await cutImages(fontPages);
    }
    const extraChars = new Map(signer && stamp ? stampCharacters(signer.name) : []);
    groups.forEach((group, g) => group.forEach((i, p) => {
      if (builtAt(g, p)) return; // já entra por fontPages
      for (const [font, text] of editCharacters(editsIn(g, p))) {
        if (isExtraFont(font)) extraChars.set(font, (extraChars.get(font) ?? '') + text);
      }
    }));
    const hasExtra = (map) => [...map.keys()].some(isExtraFont);
    const needsExtra = hasExtra(extraChars) || fontPages.some((page) => hasExtra(editCharacters(redactedEdits(page))));
    // As letras das edições contam como vão para o arquivo, sem as tiradas pelas tarjas (redactedEdits, em pdf.js).
    const needsPdfa = pdfa && (list.some(isDocument) || (signer && stamp) || fontPages.some((page) => editCharacters(redactedEdits(page)).size));
    if (needsPdfa || needsExtra) {
      announce(pdfa ? t('Preparando as fontes do PDF/A…') : t('Preparando as fontes do texto…'));
      const { embedFonts } = await loadPdfaFonts().catch(() => {
        throw fontError(pdfa);
      });
      fonts = await embedFonts(fontPages, extraChars, { all: pdfa }).catch((err) => {
        if (!(err instanceof TypeError) && err?.name !== 'TrueTypeError') throw err;
        throw fontError(pdfa);
      });
    }

    const tools = list.some((page) => page.kind === 'pdf') ? await loadPdfTools() : null;
    const crypt = password && !signer ? await loadCrypt() : null; // com assinatura, quem protege é o sign.js

    // Valores do formulário de cada PDF de origem (os preenchidos no app e os que outro programa não desenhou, #16): a
    // aparência nova de cada widget, a mesma em todos os arquivos.
    const fills = new Map(list.filter((page) => page.kind === 'pdf' && page.doc.form).map((page) => [page.doc, null]));
    for (const doc of fills.keys()) {
      try {
        fills.set(doc, doc.form.fill());
      } catch (err) {
        // PDF estranho: sem valor preenchido no app, ele sai como na v4.0.0, com os campos como estão; com valor, não sai.
        if (doc.form.hasValues()) throw err;
        console.warn('Campos do formulário sem desenho:', err);
        fills.set(doc, undefined);
      }
    }

    // Comprimir: as imagens de cada PDF de origem são recodificadas uma vez só, para todos os arquivos.
    const level = tools ? els.pdfCompress.value : 'none';
    const replacements = new Map();
    if (level !== 'none') {
      const used = new Map();
      for (const i of new Set(groups.flatMap((group, g) => group.filter((_, p) => !builtAt(g, p))))) {
        const page = list[i];
        if (page.kind !== 'pdf') continue;
        if (!used.has(page.doc)) used.set(page.doc, new Set());
        used.get(page.doc).add(page.index);
      }
      for (const [doc, indices] of used) {
        replacements.set(doc, await tools.compressPdf(doc, [...indices], QUALITY[level], (done, total) => {
          announce(t('Comprimindo as imagens do PDF ({done} de {total})…', { done, total }));
        }));
      }
    }

    const base = baseFileName();
    const files = [];
    let notSmaller = 0;
    for (const [g, group] of groups.entries()) {
      announce(groups.length === 1 ? t('Montando o PDF…') : t('Montando o PDF {n} de {total}…', { n: g + 1, total: groups.length }));
      await nextFrame();
      // Páginas de PDF: cada PDF de origem é copiado uma vez por arquivo, só com as páginas que entram nele.
      const wanted = new Map();
      for (const [p, i] of group.entries()) {
        const page = list[i];
        if (page.kind !== 'pdf' || builtAt(g, p)) continue;
        if (!wanted.has(page.doc)) wanted.set(page.doc, []);
        wanted.get(page.doc).push(page.index);
      }
      // Edições das páginas de PDF copiadas neste arquivo, por PDF de origem: pela posição da página, com o giro do app.
      const editedCopies = new Map();
      group.forEach((i, p) => {
        const page = list[i];
        const edits = editsIn(g, p);
        if (page.kind !== 'pdf' || builtAt(g, p) || !edits.length) return;
        if (!editedCopies.has(page.doc)) editedCopies.set(page.doc, new Map());
        editedCopies.get(page.doc).set(page.index, { edits, rotation: page.rotation });
      });
      const pagesOf = (compressed) => {
        const copies = new Map([...wanted].map(([doc, indices]) => [doc, tools.copyPages(doc, indices, {
          replace: compressed ? replacements.get(doc) : undefined,
          ocr: useOcr ? scannedWords(list, doc) : undefined,
          edits: editedCopies.get(doc),
          fill: fills.get(doc),
          fonts,
        })]));
        return group.map((i, p) => {
          const page = list[i];
          if (builtAt(g, p)) return withEdits(builtAt(g, p), page, editsIn(g, p));
          const source = copies.get(page.doc);
          return { copy: { source, page: source.pages.get(page.index) }, rotation: page.rotation };
        });
      };
      // Comprimido só fica se diminuir; senão, vai a versão sem recomprimir.
      let chosen = pagesOf(false);
      let bytes = buildPdf(chosen, { pdfa, fonts });
      let before = null;
      let compressed = false;
      if (wanted.size && replacements.size) {
        const smallPages = pagesOf(true);
        const small = buildPdf(smallPages, { pdfa, fonts });
        if (small.length < bytes.length) {
          before = bytes.length;
          bytes = small;
          chosen = smallPages;
          compressed = true;
        } else {
          notSmaller++;
        }
      }
      // Tarjas: o PDF.js relê o PDF montado, e nenhum texto pode estar sob uma tarja. Se estiver, nada sai.
      await checkRedactions(bytes, group.map((i, p) => ({ page: list[i], cover: covers[g][p]?.quiet ? covers[g][p].seen : covers[g][p], edits: covers[g][p] && editsIn(g, p) })), chosen, g + 1, groups.length);
      // Assinar é sempre o último passo: qualquer mudança depois invalidaria a assinatura. Com senha, o PDF é
      // cifrado antes de ser assinado (a assinatura cobre o arquivo cifrado).
      if (signer) {
        announce(groups.length === 1 ? t('Assinando o PDF…') : t('Assinando o PDF {n} de {total}…', { n: g + 1, total: groups.length }));
        bytes = await signer.sign(chosen, new Date(), { password, pdfa, stamp, fonts });
      } else if (password) {
        announce(groups.length === 1 ? t('Protegendo o PDF com a senha…') : t('Protegendo o PDF {n} de {total} com a senha…', { n: g + 1, total: groups.length }));
        bytes = (await crypt.protectPdf(bytes, password)).bytes;
      }
      await checkContents(bytes, password, [...wanted.keys()].map((doc) => ({
        doc,
        pages: group.flatMap((i, p) => (list[i].doc === doc && !builtAt(g, p) ? [p] : [])),
        hidden: hiddenPages(doc, group, list, covers[g]),
        versions: compressed ? [...replacements.get(doc) ?? []].map(([num, { data }]) => [data, doc.object(num).data]) : [],
      })));
      const name = groups.length === 1 ? `${base}.pdf` : groupFileName(base, group, list.length);
      files.push({ file: new File([bytes], name, { type: 'application/pdf' }), before });
    }
    state.output = files.map(({ file, before }) => ({ file, before, url: URL.createObjectURL(file) }));
    if (password) els.protectPassword.value = els.protectConfirm.value = ''; // a senha não fica nos campos
    const ready = signer
      ? plural(files.length, 'PDF assinado. Ele só existe aqui no seu aparelho até você baixar.', '{n} PDFs assinados. Eles só existem aqui no seu aparelho até você baixar.')
      : plural(files.length, 'PDF pronto. Ele só existe aqui no seu aparelho até você baixar.', '{n} PDFs prontos. Eles só existem aqui no seu aparelho até você baixar.');
    const kept = !notSmaller ? '' : notSmaller === files.length && files.length === 1
      ? t('Comprimir não diminuiu este PDF (o tamanho está no texto e nas fontes, ou as imagens já eram leves): ficou sem recomprimir.')
      : plural(notSmaller, 'Um arquivo não diminuiu com a compressão e ficou sem recomprimir.', '{n} arquivos não diminuíram com a compressão e ficaram sem recomprimir.');
    // Páginas lidas pelo OCR: as fotos e as de PDF que não tinham texto (as escaneadas).
    const asBefore = (page) => page.kind === 'pdf' && page.ocr?.hasText && !alsoDrawn.has(page);
    const scanned = list.filter((page) => isPhoto(page) || (page.kind === 'pdf' && !asBefore(page)));
    const photos = scanned.every(isPhoto);
    const blank = useOcr ? scanned.filter((page) => !page.ocr?.words.length).length : 0;
    const withText = useOcr ? list.filter(asBefore).length : 0;
    // Confiança baixa (ocr.js): o Tesseract deu nota baixa a boa parte do texto da página. Numeradas como na lista.
    // O módulo do OCR já está carregado (foi ele que leu as palavras); se falhar, a mensagem só sai sem o aviso.
    const { lowConfidence } = useOcr && scanned.some((page) => page.ocr?.words.length) ? await loadOcr().catch(() => ({})) : {};
    const doubtful = !lowConfidence ? [] : list
      .map((page, i) => (scanned.includes(page) && page.ocr?.words.length && lowConfidence(page.ocr.words) ? i + 1 : 0))
      .filter(Boolean);
    const doubtfulPages = doubtful.length > 1 ? t('{a} e {b}', { a: doubtful.slice(0, -1).join(', '), b: doubtful.at(-1) }) : doubtful[0];
    const cause = doubtful.every((n) => isPhoto(list[n - 1])) ? t('foto tremida, escura, deitada ou com letra pequena') : t('imagem borrada, apagada, deitada ou com letra pequena');
    const unsure = !doubtful.length ? '' : plural(doubtful.length,
      'Na página {pages}, parte do texto pode ter saído errada ({cause}): confira antes de confiar na busca.',
      'Nas páginas {pages}, parte do texto pode ter saído errada ({cause}): confira antes de confiar na busca.', { pages: doubtfulPages, cause });
    const read = !useOcr || !scanned.length ? '' : blank === 0
      ? (photos ? t('O texto das fotos foi reconhecido: dá para buscar e copiar no PDF.') : t('O texto das páginas escaneadas foi reconhecido: dá para buscar e copiar no PDF.'))
      : photos ? plural(blank, 'Não achei texto impresso em uma das fotos.', 'Não achei texto impresso em {n} das fotos.')
      : plural(blank, 'Não achei texto impresso em uma das páginas.', 'Não achei texto impresso em {n} das páginas.');
    const hadText = !withText ? '' : plural(withText, 'Uma página de PDF já tinha texto e ficou como estava.', '{n} páginas de PDF já tinham texto e ficaram como estavam.');
    const locked = !password ? '' : plural(files.length, 'Ele só abre com a senha que você escolheu.', 'Eles só abrem com a senha que você escolheu.');
    const rasterized = list.map((page, i) => (pdfAsImage(page) || alsoDrawn.has(page) ? i + 1 : 0)).filter(Boolean);
    // Com o OCR, a página que virou imagem ganha o texto reconhecido (sem o que foi escondido).
    const pagesText = rasterized.join(', ');
    const asImage = !rasterized.length ? '' : rasterized.length === 1
      ? (useOcr ? t('A página {pages}, de PDF, saiu como imagem: o texto vem do OCR.', { pages: pagesText })
        : t('A página {pages}, de PDF, saiu como imagem: o texto dela não fica selecionável. Para ele continuar pesquisável, ligue "Texto pesquisável (OCR)" nos ajustes e gere de novo.', { pages: pagesText }))
      : (useOcr ? t('As páginas {pages}, de PDF, saíram como imagem: o texto vem do OCR.', { pages: pagesText })
        : t('As páginas {pages}, de PDF, saíram como imagem: o texto delas não fica selecionável. Para ele continuar pesquisável, ligue "Texto pesquisável (OCR)" nos ajustes e gere de novo.', { pages: pagesText }));
    // Texto que não aparece na tela (#59): fica nas páginas copiadas, e a pessoa precisa saber.
    const unseen = !append && groups.some((group, g) => group.some((i, p) => list[i].kind === 'pdf' && !pdfAsImage(list[i]) && !covers[g][p]
      && !drawnIn[g].has(i) && list[i].doc.clean?.hiddenText.has(list[i].index)));
    const hiddenText = unseen ? t('Este PDF tem texto que não aparece na tela, comum em documento escaneado com OCR. Ele continua no arquivo novo.') : '';
    // O que o app ainda não garante (#54): a nota, e os carimbos que ficam de fora.
    const pending = pendingNotes(list, groups, covers.some((each) => each.some((cover) => cover?.noticed)), extras, groups.flat().some((i) => hasRoom(list[i])));
    const signedOver = !covers.some((each, g) => each.some((cover, p) => [...cover?.rough ?? []].some((place) => { const edit = editsIn(g, p)[place]; return edit.type !== 'image' || imageRecord(edit.image)?.kind === 'flate'; }))) ? '' // imagem, só com transparência
      : t('O texto embaixo da assinatura ou do desenho pode ficar com falhas. Confira o PDF antes de enviar ou ponha a assinatura ou o desenho numa parte livre.');
    const wroteOver = covers.some((each) => each.some((cover) => cover?.written)) ? t('Um texto posto sobre a imagem cobriu algo que estava escrito nela. O que estava ao lado pode ter saído junto, inteiro ou em parte, e um valor pode ter ficado diferente. Confira os números do PDF antes de enviar.') : '';
    // O cartão mostra o que foi conferido de verdade, como carimbo, e os avisos; o leitor de tela ouve tudo uma vez só,
    // pela região de aviso (que fica escondida na tela com o sucesso: o cartão já diz).
    const checks = [
      // Sem assinatura nem PDF/A, o PDF não leva metadado nenhum (pdf.js); assinado, leva o certificado e a hora,
      // e o PDF/A leva a identificação do padrão (XMP).
      !signer && !pdfa && pending.metadata && t('Sem metadados'),
      pending.seal,
      password && t('Protegido com senha (AES-256)'),
      signer && t('Assinado por {name}', { name: signer.name }),
      pdfa && 'PDF/A-2b',
      useOcr && scanned.some((page) => page.ocr?.words.length) && t('Texto pesquisável'),
    ].filter(Boolean);
    showResult(groups, signer, { checks, notes: [pending.hidden, pending.room, signedOver, wroteOver, hiddenText, asImage, kept, read, unsure, hadText] });
    announce([ready, pending.hidden, pending.room, locked, pending.spoken, signedOver, wroteOver, hiddenText, asImage, kept, read, unsure, hadText].filter(Boolean).join(' '), 'success');
    ok = true;
  } catch (err) {
    if (cancelled || err instanceof Cancelled) {
      announce(t('Cancelado. Nenhum PDF foi gerado.'));
    } else {
      // Erros do OCR e da assinatura já vêm com a explicação; os outros, com a mensagem técnica.
      const known = ['SignError', 'OcrError', 'RedactionError', 'FontError'].includes(err?.name);
      if (!known) console.error(err);
      announce(known ? err.message : t('Algo deu errado ao gerar o PDF: {message}', { message: err.message }), 'error');
    }
  } finally {
    finished = true; // motor que ainda estiver ligando é encerrado assim que ligar
    ocr?.terminate();
    signer?.discard(); // a chave sai da memória, dê certo ou não
    dropImages();
    state.cancel = null;
    els.cancel.hidden = true;
    els.cancel.disabled = false;
    setBusy(false);
    // Foco só depois de liberar os controles (controle desabilitado não recebe foco).
    if (!ok) focusPinned(signer ? els.sign : els.generate);
    else focusPinned(state.output.length === 1 ? els.download : els.downloadAll);
  }
}

// Imagem de uma foto para o OCR. A imagem do PDF serve quando já tem resolução boa para o OCR; senão, a foto é
// desenhada de novo, maior, só para isso (ou reduzida, acima do limite). A cópia, quando há, quem chama libera.
async function ocrImage(image, canvas, page) {
  const long = Math.max(canvas.width, canvas.height);
  if (long < OCR_MIN_SIDE && Math.max(image.width, image.height) > long) {
    const larger = await renderPageAsync(image.source, image.width, image.height, {
      rotation: page.rotation, filter: page.filter, quad: page.quad, maxSide: OCR_SIDE, redactions: barsOf(page),
    });
    paintForOcr(larger, page);
    return larger;
  }
  if (long <= OCR_MAX_SIDE && !readCover(page)) return canvas;
  const scale = Math.min(1, OCR_MAX_SIDE / long);
  const temporary = document.createElement('canvas');
  temporary.width = Math.max(1, Math.round(canvas.width * scale));
  temporary.height = Math.max(1, Math.round(canvas.height * scale));
  const ctx = temporary.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, temporary.width, temporary.height);
  paintForOcr(temporary, page);
  return temporary;
}

els.cancel.addEventListener('click', () => state.cancel?.());

const redactionError = (message) => Object.assign(new Error(message), { name: 'RedactionError' });
const ocrError = (message) => Object.assign(new Error(message), { name: 'OcrError' });
// Página de PDF que o PDF.js não leu ou não desenhou para o OCR: a cópia do texto troca a mensagem por uma curta.
const pdfPageError = (message) => Object.assign(ocrError(message), { pdfPage: true });
const fontError = (pdfa = true) => Object.assign(new Error(pdfa
  ? t('Não deu para carregar as fontes do PDF/A. Confira a conexão e tente de novo.')
  : t('Não deu para carregar as fontes do texto. Confira a conexão e tente de novo.')), { name: 'FontError' });

// Página de PDF: a que já tem texto (o PDF.js acha texto nela) fica como está; a escaneada, só com imagem, é
// desenhada pelo PDF.js na resolução do OCR e lida como aparece no app (com o /Rotate dela e o giro escolhido).
// Página tarjada vira imagem: é lida sempre, com as tarjas pintadas, e o que o OCR achar sob uma tarja sai.
// @returns {Promise<{words: object[], hasText: boolean}>} words: medidas na página como aparece no app
async function recognizePdfPage(engine, page, always = false) {
  const scan = await readPdfPage(engine, page, always);
  if (scan.missing) throw drawError(page);
  return { words: scan.words ? await scan.words : [], hasText: scan.hasText };
}

const drawError = (page) => pdfPageError(t('Não deu para desenhar a página {n} (do PDF {name}) para reconhecer o texto. Confira a conexão e tente de novo.', { n: state.pages.indexOf(page) + 1, name: page.name }));

// O mesmo, sem esperar a leitura: volta assim que o OCR copiou os pixels, com a leitura em andamento.
// @param {(page: object) => Promise<object>} engine devolve o motor do OCR quando é a vez da página
// always: lê também a página que já tem texto, porque ela vai sair como imagem num dos arquivos.
// @returns {Promise<{hasText: boolean, words?: Promise<object[]>}>} sem words: a página já tem texto, e não foi lida
async function readPdfPage(engine, page, always = false) {
  const tools = await loadPdfTools();
  const number = state.pages.indexOf(page) + 1;
  let hasText = false;
  if (!pdfAsImage(page)) {
    const { items } = await tools.pdfPageTextItems(page.doc, page.index).catch(() => {
      throw pdfPageError(t('Não deu para ler a página {n} (do PDF {name}) para reconhecer o texto. Confira a conexão e tente de novo.', { n: number, name: page.name }));
    });
    hasText = items.length > 0;
    if (hasText && !always) return { hasText };
  }
  // A que sai como imagem é lida já sem o que está escondido nela.
  const { canvas, real, missing } = pdfAsImage(page) || always
    ? await drawCleanPdf(page, OCR_SIDE, [...page.edits ?? [], ...everyHiding(page)], { strict: true }).catch((err) => { throw err?.name === 'RedactionError' ? drawError(page) : err; })
    : await tools.drawPdfPage(page.doc, { index: page.index, ...page.size }, { maxSide: OCR_SIDE, rotation: page.rotation, number: page.number });
  try {
    if (!real) throw drawError(page);
    paintRedactions(canvas.getContext('2d'), barsOf(page), canvas.width, canvas.height);
    paintForOcr(canvas, page);
    // Resolução do desenho, em pontos por polegada: a largura da página como aparece, em pontos.
    const width = page.rotation % 180 !== 0 ? page.size.height : page.size.width;
    const reader = await engine(page);
    const words = reader.recognize(canvas, { dpi: canvas.width / (width / 72) })
      .then((list) => wordsLeft(page, filterWords(list, barsOf(page))));
    words.catch(() => {}); // a falha aparece para quem espera a leitura
    return { hasText, words, missing };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// Palavras do OCR das páginas escaneadas de um PDF da lista (sem as que viram imagem), por página, com
// o giro do app em que foram lidas.
function scannedWords(list, doc) {
  return new Map(list.filter((page) => page.kind === 'pdf' && page.doc === doc && !pdfAsImage(page) && !page.ocr?.hasText && page.ocr?.words.length)
    .map((page) => [page.index, { words: page.ocr.words, rotation: page.rotation }]));
}

// Página de PDF que sai como imagem (pdfAsImage): desenhada pelo PDF.js na qualidade escolhida, com os pixels sob as tarjas pintados,
// e entra no PDF como foto. Sem o desenho de verdade (só o cartão), não dá para tarjar: nada sai. Com cover (o que as
// edições taparam), elas entram na imagem, e o que ficou embaixo sai dos pixels.
async function rasterizePdfPage(page, quality, { cover = null, edits = null } = {}) {
  const { canvas, real, missing, written } = await drawCleanPdf(page, quality.maxSide, edits ?? page.edits, { strict: true });
  if (written) setRoom(page, { written: true });
  try {
    const where = { n: state.pages.indexOf(page) + 1, name: page.name };
    requireDrawn({ real, missing }, where, !!page.redactions?.length || !!cover);
    const ctx = canvas.getContext('2d');
    paintRedactions(ctx, barsOf(page), canvas.width, canvas.height);
    // O que as edições escondem já saiu: a medida só faz falta ao texto do app, que tem a regra dele.
    if (cover && edits.some((edit) => edit.type === 'text')) paintCovered(ctx, cover, { page: visibleSize(page), edits, redactions: barsOf(page) });
    else if (cover) paintStack(ctx, edits, barsOf(page), visibleSize(page));
    const jpeg = new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', quality.jpeg)).arrayBuffer());
    const sideways = page.rotation % 180 !== 0;
    const width = sideways ? page.size.height : page.size.width;
    const height = sideways ? page.size.width : page.size.height;
    return { jpeg, width, height, box: { x: 0, y: 0, w: width, h: height }, ...(cover ? { covered: true, fused: true } : {}) };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// Foto em que as edições só escondem pontos sem conteúdo reconhecido: eles saem dos pixels, e as edições vão por cima, como
// texto e traço.
async function hidePhoto(picture, page, cover, quality) {
  const canvas = withoutCovered(picture, cover);
  try {
    paintRedactions(canvas.getContext('2d'), barsOf(page), canvas.width, canvas.height); // as tarjas por último
    return { jpeg: new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', quality.jpeg)).arrayBuffer()), fused: true };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// Cópia da foto sem o que as edições não deixam ver.
function withoutCovered(picture, cover) {
  const { image } = photoSheet({ width: picture.width, height: picture.height });
  const { width, height } = hideSize(picture, image, cover);
  const canvas = newCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(picture, 0, 0, width, height);
  hideCovered(ctx, cover, photoUnit(canvas, photoSheet({ width: picture.width, height: picture.height })), { grow: Math.max(width / picture.width, height / picture.height) });
  return canvas;
}

// Foto com algo tapado: a folha inteira vira uma imagem só, com as edições, e o que ficou embaixo sai dos pixels.
// picture: a foto na qualidade do PDF, já tarjada.
async function fusePhoto(picture, page, quality, { cover, edits }) {
  const sheet = photoSheet({ width: picture.width, height: picture.height });
  // Os mesmos pixels por ponto da foto, até o que o canvas do iPhone aguenta.
  const left = withoutCovered(picture, cover);
  const scale = Math.min(left.width / sheet.image.w, Math.sqrt(16e6 / (sheet.width * sheet.height)));
  const canvas = photoOnSheet(left, page, Math.max(sheet.width, sheet.height) * scale, { edits: false, redact: false });
  left.width = left.height = 0;
  try {
    paintCovered(canvas.getContext('2d'), cover, { page: sheet, edits, redactions: sheetRects(barsOf(page), sheet), ready: true });
    const jpeg = new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', quality.jpeg)).arrayBuffer());
    const { image: { x, y, w, h }, width, height } = sheet;
    return { jpeg, width, height, box: { x: 0, y: 0, w: width, h: height }, ocrBox: { x, y: height - y - h, w, h }, covered: true, fused: true };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// Página do Word com tarja: o texto embaixo sai (redact.js), e as imagens embaixo têm os pixels pintados. Com cover (o
// que as edições taparam), o mesmo com ele, e a edição tapada por outra sai do arquivo (flattenEdits). Só com pontos de
// imagem escondidos (quiet), eles saem dela, e o texto e as edições ficam como estão. rewritten: as imagens já regravadas
// neste arquivo, para as páginas que perdem o mesmo dividirem uma só.
async function redactDocumentPage(page, { cover = null, edits = page.edits ?? [], rewritten = new Map() } = {}) {
  const clean = await cleanLayout(page, edits);
  const { items, images } = shownLayout(page, cover?.quiet ? null : cover, clean);
  if (cover || clean !== page.layout) {
    items.forEach((item, i) => {
      if (item.type !== 'image') return;
      if (!item.clean && !cover?.hides(imageArea(page, item))) return;
      if (!images.some((each) => each.item === item)) images.push({ item: (items[i] = { ...item }), areas: [] });
    });
  }
  for (const { item, areas } of images) {
    const source = item.jpeg;
    const own = cover ? hiddenKey(item, imageArea(page, item), page, cover, areas) : JSON.stringify(areas);
    const key = cover || item.clean ? JSON.stringify([own, item.clean?.key]) : null;
    if (!rewritten.has(source)) rewritten.set(source, new Map());
    const versions = rewritten.get(source);
    item.jpeg = (key && versions.get(key)) || await rewriteImage(page, item, areas, cover);
    if (key) versions.set(key, item.jpeg);
  }
  const built = { ...page.layout, items, rotation: page.rotation };
  if (!cover || cover.quiet) return built;
  const flat = await flattenEdits(cover, { page: visibleSize(page), edits, redactions: barsOf(page), make: newCanvas });
  if (flat) await import('./edit-image.js'); // as tarjas feitas depois cortam a imagem (cutImages)
  let n = 0; // as caixas das tarjas vêm na ordem de page.redactions (redactLayout)
  const said = items.map((item) => (item.type === 'redaction' && flat?.texts.has(barsOf(page)[n++]) ? { ...item, text: '' } : item));
  return { ...built, items: said, edits: flat ? flat.edits : edits, covered: true };
}

// Uma imagem do Word sem o que as tarjas e as edições escondem, feita da original, no tamanho e na qualidade da que já iria
// para o PDF (#86). Se o aparelho não a desenha inteira (grande demais para o canvas dele), nada sai.
async function rewriteImage(page, item, areas, cover) {
  let canvas = document.createElement('canvas');
  try {
    const ready = item.clean?.atSize; // já limpa neste tamanho (cleanLayout)
    let source = item.full && !ready ? await item.full() : ready ? item.bitmap : item.source ?? item.bitmap;
    if (item.clean && !ready) {
      const { canvas: left } = item.clean.from(source);
      if (item.full) source.width = source.height = 0;
      source = left;
    }
    const own = readJpegInfo(item.jpeg);
    const { width, height } = cover ? hideSize(source, item, cover) : source;
    const enlarged = item.clean?.grow.some((times) => times > 1) && { width: own.width * item.clean.grow[0], height: own.height * item.clean.grow[1] };
    const size = enlarged || (cover ? hideSize(own, item, cover) : own);
    const grown = size.width !== own.width || size.height !== own.height;
    const grow = Math.max(width / own.width, height / own.height);
    canvas.width = width;
    canvas.height = height;
    let ctx = canvas.getContext('2d');
    if (item.drawn && !item.full) { // a transparência do PNG vira branco, como na conversão
      const dot = newCanvas(1, 1); // o fundo esconderia da conferência de baixo o canvas que não desenha
      dot.getContext('2d').fillRect(0, 0, 1, 1);
      ctx.drawImage(dot, width - 1, height - 1);
      if (ctx.getImageData(width - 1, height - 1, 1, 1).data[3] !== 255) throw new Error('O canvas não desenhou a imagem');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(source, 0, 0, width, height);
    if (!ready && (item.full || item.clean)) source.width = source.height = 0;
    for (const [x, y] of [[0, 0], [width - 1, height - 1], [width >> 1, height >> 1]]) {
      if (ctx.getImageData(x, y, 1, 1).data[3] !== 255) throw new Error('O canvas não desenhou a imagem');
    }
    if (cover) paintItem(ctx, item, page, cover, grow);
    paintRedactions(ctx, areas, width, height);
    if (width !== size.width || height !== size.height) {
      const full = canvas;
      canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      ctx = canvas.getContext('2d');
      ctx.drawImage(full, 0, 0, size.width, size.height);
      full.width = full.height = 0;
      paintRedactions(ctx, areas, size.width, size.height); // a borda das tarjas, sem suavizar
    }
    const quality = !grown && (item.drawn || (cover && !areas.length)) ? jpegQuality(item.jpeg) : 0.92;
    return new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', quality)).arrayBuffer());
  } catch (err) {
    console.error(err);
    throw redactionError(t('Não deu para apagar uma parte de uma imagem da página {n}: o PDF não foi gerado. Diminua essa imagem no Word e tente de novo.', { n: state.pages.indexOf(page) + 1 }));
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// As tarjas na página montada, de 0 a 1: na foto, elas são medidas na imagem, que fica dentro da página (com margem).
function barsOn(page, { width, height, box: picture, ocrBox: box = picture }) {
  return !box ? barsOf(page) : barsOf(page).map((rect) => ({
    ...rect,
    x0: (box.x + rect.x0 * box.w) / width, x1: (box.x + rect.x1 * box.w) / width,
    y0: (height - box.y - box.h + rect.y0 * box.h) / height, y1: (height - box.y - box.h + rect.y1 * box.h) / height,
  }));
}

// As palavras do OCR que entram na camada de texto da página montada: sem as que a conferência acusaria (writableWords).
const layerWords = (page, words, built) => writableWords(words, (list) => layerBoxes(list, built.ocrBox ?? built.box, built), barsOn(page, built));

/**
 * Conferência das tarjas no PDF montado: o PDF.js lê o texto das páginas tarjadas, e nada pode estar sob uma
 * tarja. Sem o PDF.js (sem rede e sem cache), não dá para conferir, e o PDF também não sai.
 * O mesmo com o que as edições taparam (textLeft, em page-cover.js).
 * @param {Array<{page: object, cover: object | null, edits: object[]}>} sources as páginas da lista, na ordem do arquivo
 * @param {object[]} built as páginas que foram para o buildPdf (para a posição da imagem nas fotos)
 */
async function checkRedactions(bytes, sources, built, file, files) {
  const checks = sources.map(({ page, cover, edits }, n) => [n, page, cover, edits]).filter(([, page, cover]) => page.redactions?.length || cover);
  if (!checks.length) return;
  announce(files === 1 ? t('Conferindo as tarjas…') : t('Conferindo as tarjas do PDF {n} de {total}…', { n: file, total: files }));
  let texts;
  try {
    texts = await (await loadPdfTools()).pdfTextBoxes(bytes, checks.map(([n]) => n));
  } catch {
    throw redactionError(t('Não deu para conferir as tarjas (o leitor de PDF não carregou). Confira a conexão e tente de novo: o PDF não foi gerado.'));
  }
  for (const [n, page, cover, all] of checks) {
    if (cover && textLeft(texts.get(n) ?? [], cover, built[n], { edits: all, redactions: barsOf(page) }).length) {
      throw redactionError(t('A conferência achou texto sob o que você tapou na página {n}: o PDF não foi gerado. Avise a gente, por favor.', { n: state.pages.indexOf(page) + 1 }));
    }
    if (!page.redactions?.length) continue;
    // Foto e página de PDF tarjada: as tarjas ficam na imagem, que fica dentro da página (com margem). O texto das
    // edições criadas depois de uma tarja vai por cima dela (#52) e não conta, como o escrito na própria tarja.
    const { edits = all ?? [] } = built[n];
    const above = (rect) => edits.filter((edit) => typeof edit.text === 'string' && isAbove(edit, rect)).map((edit) => edit.text);
    const rects = barsOn(page, built[n]).map((rect, i) => ({ ...rect, above: above(barsOf(page)[i]) }));
    if (textUnderRedactions(texts.get(n) ?? [], rects).length) {
      throw redactionError(t('A conferência achou texto sob uma tarja na página {n}: o PDF não foi gerado. Avise a gente, por favor.', { n: state.pages.indexOf(page) + 1 }));
    }
  }
}

/**
 * Conferência do arquivo pronto, já assinado ou com senha: procura nele objeto que nenhuma página usa (unusedObjects) e
 * página copiada que devia ter virado imagem (hiddenLeft). Achou, o PDF não sai. Vale para todo PDF que o app monta.
 * @param {Array<object>} sources por PDF de origem, as páginas copiadas dele e as escondidas (hiddenLeft, em pdf-view.js)
 */
async function checkContents(bytes, password, sources) {
  let tools;
  try {
    tools = { ...await import('./pdf-usage.js'), ...(sources.length ? { ...await import('./pdf-view.js'), ...await import('./pdf-images.js') } : {}) };
  } catch (err) {
    console.error(err);
    throw redactionError(t('Não deu para conferir o PDF pronto. Confira a conexão e tente de novo: o PDF não foi gerado.'));
  }
  let left;
  try {
    const result = await tools.openPdf(bytes, { ...tools.OWN_LIMITS, password: password || null, known: sources.map(({ doc }) => doc.usage?.texts).filter(Boolean) });
    left = tools.unusedObjects(result);
    if (!left.length && sources.length) left = await tools.hiddenLeft(result, sources);
    if (!left.length && sources.length) left = await tools.dirtyImages(result, sources.flatMap(({ pages }) => pages));
  } catch (err) {
    console.error(err);
    throw redactionError(t('Não deu para conferir o PDF pronto: ele não foi gerado. Se forem muitas páginas, tente gerar em partes.'));
  }
  if (!left.length) return;
  console.error('Sem uso no PDF:', left);
  throw redactionError(t('A conferência achou no arquivo algo que nenhuma página mostra: o PDF não foi gerado. Avise a gente, por favor.'));
}

// Tira os metadados das imagens dos PDFs de origem, e a parte delas que a página não mostra (pdf-images.js). Página com
// imagem que não dá para limpar passa a sair como imagem (doc.unreadable).
async function cleanPdfImages(list) {
  for (const doc of new Set(list.filter((page) => page.kind === 'pdf').map((page) => page.doc))) {
    const { cleanImages } = await import('./pdf-images.js');
    let last = 0;
    await cleanImages(doc, [...new Set(list.filter((page) => page.doc === doc).map((page) => page.index))], (done, total) => {
      if (Date.now() - last < 1000) return;
      last = Date.now();
      announce(t('Limpando as imagens do PDF: {n} de {total}…', { n: done + 1, total }));
    });
  }
}

// As páginas de um PDF de origem que ficam fora de um arquivo, ou que vão com algo escondido (tarja ou edição que tapou).
function hiddenPages(doc, group, list, covers) {
  const shown = new Set(group.filter((i, p) => list[i].doc === doc && !list[i].redactions?.length && !covers[p]).map((i) => list[i].index));
  return [...doc.pages.keys()].filter((index) => !shown.has(index));
}

// As edições de "em todas as páginas", por arquivo e posição (fileExtras).
const allPagesEdits = (groups, list) => fileExtras(groups, (context) => allPages.produce({ ...context, page: list[context.index], size: visibleSize(list[context.index]) })
  .map((edit) => ({ ...edit, everyPage: true })));

// As mesmas, por página: uma lista para cada jeito como ela sai nos arquivos (o número muda com a posição). Com os
// intervalos por acertar, como num arquivo só.
function allPagesByPage() {
  let groups;
  try {
    groups = outputGroups(state.pages.length);
  } catch {
    groups = [state.pages.map((_, i) => i)];
  }
  const out = new Map(state.pages.map((page) => [page, new Map()]));
  if (!allPages.active()) return out;
  allPagesEdits(groups, state.pages).forEach((file, g) => file.forEach((edits, p) => {
    if (canCover(edits)) out.get(state.pages[groups[g][p]]).set(JSON.stringify(edits), edits);
  }));
  return out;
}

// ---------- As de "em todas as páginas", antes de gerar ----------
// O resumo do OCR conta também as páginas de PDF que vão sair como imagem por causa delas. Medir desenha cada página:
// é feito em segundo plano, uma por vez, com pausas, um instante depois da última mudança; a página que não mudou não é
// medida de novo. page.sheet: {key, covered}.

let sheetRun = 0; // cada mudança para a medida anterior
let sheetWait = 0;
function watchAllPages() {
  clearTimeout(sheetWait);
  const run = ++sheetRun;
  if (!allPages.active() || state.busy || els.ocr.checked || els.ocrField.hidden) return;
  sheetWait = setTimeout(() => measureAllPages(run), 400);
}

async function measureAllPages(run) {
  const stopped = () => run !== sheetRun || state.busy;
  const pause = async () => {
    await nextFrame();
    if (stopped()) throw new Cancelled();
  };
  for (const [page, lists] of allPagesByPage()) {
    if (stopped()) return;
    if (page.kind !== 'pdf' || pdfAsImage(page)) continue; // foto e Word não perdem texto; esta já conta
    const key = coverBaseKey(page) + JSON.stringify([page.edits ?? [], ...lists.keys()]);
    if (page.sheet?.key === key) continue;
    let covered = false;
    try {
      for (const edits of lists.values()) {
        const cover = await measureCover(page, [...(page.edits ?? []), ...edits], { keep: false, pause });
        covered ||= !!cover && !cover.quiet; // quiet: a página é copiada (generate)
      }
      await pause();
    } catch (err) {
      if (stopped()) return;
      console.error(err);
      covered = true; // sem conseguir medir, vale como tapado
    }
    page.sheet = { key, covered };
    showOcrState();
  }
}

// O que as edições tapam em cada página de cada arquivo. As de "em todas as páginas" mudam com a posição: cada página é
// medida com as dela.
async function coversIn(groups, list, extras, editsIn) {
  const out = [];
  for (const [g, group] of groups.entries()) {
    const covers = [];
    out.push(covers);
    for (const [p, i] of group.entries()) {
      const page = list[i];
      let cover = hiddenOf(page);
      if (coverFailed(page)) throw redactionError(coverError(page));
      if (canCover(extras[g][p])) {
        announce(t('Conferindo as edições da página {n} de {total}…', { n: i + 1, total: list.length }));
        const found = await measureCover(page, editsIn(g, p)).catch((err) => {
          console.error(err);
          throw err?.name === 'RedactionError' ? err : redactionError(coverError(page));
        });
        cover = found ?? (cover && { ...cover }); // outro objeto: esta página é só deste arquivo
      }
      covers.push(cover);
    }
  }
  return out;
}

// Por arquivo, as posições da lista com páginas de PDF que nele saem como imagem, além das que sempre saem (pdfAsImage).
async function pagesDrawnIn(groups, list, covers) {
  const out = [];
  for (const [g, group] of groups.entries()) {
    const drawn = new Set();
    out.push(drawn);
    for (const doc of new Set(group.map((i) => list[i]).filter((page) => page.kind === 'pdf').map((page) => page.doc))) {
      const copied = group.filter((i, p) => list[i].doc === doc && !pdfAsImage(list[i]) && !covers[g][p]);
      if (!copied.length || !doc.usage) continue;
      const { pagesToDraw } = await import('./pdf-view.js');
      const indices = await pagesToDraw(doc, copied.map((i) => list[i].index), hiddenPages(doc, group, list, covers[g]));
      for (const i of copied) if (indices.has(list[i].index)) drawn.add(i);
    }
  }
  return out;
}

// "1,2 MB" ou, quando comprimiu, "1,2 MB (antes 4,8 MB, −75%)".
function sizeText(size, before) {
  if (!before) return formatBytes(size);
  return t('{size} (antes {before}, −{percent}%)', { size: formatBytes(size), before: formatBytes(before), percent: Math.round((1 - size / before) * 100) });
}

/**
 * @param {{checks?: string[], notes?: string[]}} [result] checks: o que foi conferido (carimbos); notes: os avisos
 */
function showResult(groups, signer, { checks = [], notes = [] } = {}) {
  const files = state.output;
  const total = files.reduce((sum, { file }) => sum + file.size, 0);
  const totalBefore = files.some(({ before }) => before) ? files.reduce((sum, { file, before }) => sum + (before ?? file.size), 0) : null;
  const pages = (n) => plural(n, '{n} página', '{n} páginas');
  const single = files.length === 1;
  els.resultTitle.textContent = signer
    ? plural(files.length, 'PDF assinado', '{n} PDFs assinados')
    : plural(files.length, 'PDF pronto', '{n} PDFs prontos');
  els.resultInfo.textContent = single
    ? `${files[0].file.name} · ${pages(groups[0].length)} · ${sizeText(total, files[0].before)}`
    : t('{size} no total', { size: sizeText(total, totalBefore) });
  // Todo resultado leva o carimbo do topo: a página abre e fecha com a mesma garantia (só na tela, nunca no PDF).
  checks = [t('Processado no aparelho · 0 bytes enviados'), ...checks];
  // Carimbo de várias partes ("Processado no aparelho · 0 bytes enviados"): uma parte por linha, como o do topo.
  const stamp = (text) => {
    const parts = text.split(' · ');
    if (parts.length === 1) return el('span', { className: 'stamp stamp-sm stamp-in', textContent: text });
    return el('span', { className: 'stamp stamp-sm stamp-parts stamp-in' },
      // Uma parte por linha, sem o "·" sobrando no fim (#36); o leitor de tela ouve uma vírgula entre elas.
      parts.flatMap((part, i) => [el('span', { textContent: part }), ...(i < parts.length - 1 ? [el('span', { className: 'sr-only', textContent: ', ' })] : [])]));
  };
  els.resultChecks.replaceChildren(...checks.map((text) => el('li', {}, [stamp(text)])));
  els.resultChecks.hidden = false;
  const shownNotes = [single
    ? t('Ele só existe aqui no seu aparelho até você baixar.')
    : t('Eles só existem aqui no seu aparelho até você baixar.'), ...notes].filter(Boolean);
  els.resultNotes.textContent = shownNotes.join(' ');
  els.resultNotes.hidden = !shownNotes.length;
  els.download.hidden = !single;
  els.download.href = files[0].url;
  els.download.download = files[0].file.name;
  els.downloadAll.hidden = single;
  els.resultFiles.hidden = single;
  els.resultFiles.replaceChildren(...(single ? [] : files.map(({ file, url, before }, i) => el('li', {}, [
    el('a', { href: url, download: file.name, textContent: file.name }),
    el('span', { className: 'muted', textContent: ` · ${pages(groups[i].length)} · ${sizeText(file.size, before)}` }),
  ]))));
  const all = files.map(({ file }) => file);
  els.share.hidden = !(navigator.canShare && navigator.canShare({ files: all }));
  els.share.lastChild.textContent = ` ${single ? t('Compartilhar') : t('Compartilhar todos')}`;
  els.result.hidden = false;
  syncGenerate();
}

// No computador (a partir de 1100 px, css/wide.css), o resultado vai para a coluna larga, embaixo do recibo (#37): na
// coluna estreita dos ajustes ele ficava espremido, com o vazio ao lado. É o mesmo nó: o foco, o "Baixar PDF" e o
// aviso continuam iguais, e a ordem do Tab segue a da tela (recibo, resultado, ajustes, barra). No celular ele volta
// para depois da barra, como sempre.
const wideScreen = matchMedia('(min-width: 1100px)');
const resultHome = els.result.parentElement;
function placeResult() {
  const target = wideScreen.matches ? document.querySelector('.work-pages') : resultHome;
  if (els.result.parentElement === target) return;
  const focused = els.result.contains(document.activeElement) ? document.activeElement : null;
  target.append(els.result);
  focused?.focus({ preventScroll: true });
}
wideScreen.addEventListener('change', placeResult);
placeResult();

// ---------- Prévia do resultado ----------
// Mostra, antes de gerar, quais arquivos vão sair e que páginas entram em cada um. Acompanha a opção
// "Gerar", os intervalos, o nome do arquivo e qualquer mudança na lista.

const PREVIEW_THUMBS = 10; // miniaturas por arquivo; o resto vira "+N"

function renderOutputPreview() {
  const total = state.pages.length;
  // Com um PDF só, a lista de páginas já é a prévia.
  els.outputPreview.hidden = total === 0 || els.outputMode.value === 'single';
  if (!total) return;
  els.outputSummary.classList.remove('error');
  let groups;
  try {
    groups = outputGroups(total);
  } catch (err) {
    // Com o erro já embaixo do campo (depois de tentar gerar), a prévia não repete a mesma mensagem (#37).
    const shown = !els.rangesError.hidden && els.rangesError.dataset.kind === 'error';
    els.outputSummary.textContent = !els.ranges.value.trim() ? t('Escreva os intervalos para ver os arquivos que vão sair.')
      : shown ? t('Corrija os intervalos acima para ver os arquivos que vão sair.') : err.message;
    els.outputSummary.classList.toggle('error', !!els.ranges.value.trim());
    els.outputFiles.replaceChildren();
    return;
  }
  const base = baseFileName();
  const used = new Set(groups.flat());
  const left = state.pages.map((_, i) => i + 1).filter((n) => !used.has(n - 1));
  const files = plural(groups.length, '{n} arquivo', '{n} arquivos');
  els.outputSummary.textContent = left.length
    ? plural(left.length, 'Vão sair {files}. Fica de fora a página {pages}.', 'Vão sair {files}. Ficam de fora as páginas {pages}.', { files, pages: left.join(', ') })
    : t('Vão sair {files}.', { files });

  els.outputFiles.replaceChildren(...groups.map((group) => {
    const name = groups.length === 1 ? `${base}.pdf` : groupFileName(base, group, total);
    const thumbs = group.slice(0, PREVIEW_THUMBS).map((i) => el('button', {
      type: 'button', className: 'output-thumb', 'data-index': i, disabled: state.busy,
      'aria-label': t('Ver a página {n}', { n: i + 1 }), title: t('Página {n}', { n: i + 1 }),
    }, [el('img', { src: state.pages[i].thumbUrl, alt: '' }), el('span', { textContent: i + 1 })]));
    if (group.length > PREVIEW_THUMBS) thumbs.push(el('span', { className: 'output-more', textContent: `+${group.length - PREVIEW_THUMBS}` }));
    return el('li', {}, [
      el('p', { className: 'output-name' }, [icon('file'), el('strong', { textContent: name }),
        el('span', { className: 'muted', textContent: ` · ${plural(group.length, '{n} página', '{n} páginas')}` })]),
      el('div', { className: 'output-thumbs' }, thumbs),
    ]);
  }));
  drawAllPagesPreview(); // a primeira página do primeiro arquivo pode ter mudado
}

// Tocar numa miniatura da prévia abre a página em tela cheia.
els.outputFiles.addEventListener('click', (event) => {
  const thumb = event.target.closest('.output-thumb');
  if (!thumb || state.busy) return;
  const index = Number(thumb.dataset.index);
  openViewer(state.pages[index], t('Página {n} de {total}', { n: index + 1, total: state.pages.length }));
});

// Vários arquivos: um download de cada vez (o navegador pode pedir permissão para baixar vários).
els.downloadAll.addEventListener('click', async () => {
  if (!state.output) return;
  for (const link of els.resultFiles.querySelectorAll('a[download]')) {
    link.click();
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
});

els.outputMode.addEventListener('change', () => {
  discardPdf();
  clearFieldError(els.ranges);
  els.rangesField.hidden = els.outputMode.value !== 'ranges';
  renderOutputPreview();
  if (!els.rangesField.hidden) els.ranges.focus();
});
els.pdfCompress.addEventListener('change', () => {
  state.compressChosen = true;
  discardPdf();
  updateCompressTip();
});

// ---------- Aviso de PDF pesado ----------
// Aparece sozinho quando a lista tem um PDF pesado por causa de imagens. Diz o que está acontecendo
// (comprimindo ou não) e troca com um toque, sem precisar achar a opção. Não é região de aviso: quando ele aparece,
// o texto vai uma vez pelo #status, junto da mensagem de "adicionado" (addFiles), a não ser que ela já fale dele.


function updateCompressTip() {
  const heavy = [...new Set(state.pages.filter((page) => page.kind === 'pdf' && page.doc.heavy).map((page) => page.doc))];
  const appeared = els.compressTip.hidden && heavy.length > 0;
  els.compressTip.hidden = !heavy.length;
  if (!heavy.length) return;
  const size = formatBytes(heavy.reduce((sum, doc) => sum + doc.size, 0));
  const on = els.pdfCompress.value !== 'none';
  const what = heavy.length === 1 ? t('Este PDF é pesado ({size})', { size }) : t('Estes PDFs são pesados ({size} ao todo)', { size });
  els.compressTipText.replaceChildren(el('strong', { textContent: `${what}.` }), ` ${on
    ? t('As imagens vão ser comprimidas: o arquivo novo fica bem menor, bom para WhatsApp e e-mail.')
    : t('Comprimir as imagens deixa o arquivo bem menor, bom para WhatsApp e e-mail.')}`);
  els.compressTipToggle.textContent = on ? t('Manter o original') : t('Comprimir');
  els.compressTip.classList.toggle('tip-on', on);
  if (appeared) compressTipNews = els.compressTipText.textContent;
  updateSummaries();
}

els.compressTipToggle.addEventListener('click', () => {
  els.pdfCompress.value = els.pdfCompress.value === 'none' ? 'light' : 'none';
  state.compressChosen = true;
  discardPdf();
  updateCompressTip();
  announce(els.pdfCompress.value === 'none' ? t('Compressão desligada: as imagens vão como estão.') : t('Compressão ligada.'));
  els.compressTipToggle.focus();
});
els.ranges.addEventListener('input', () => {
  discardPdf();
  clearFieldError(els.ranges); // antes da prévia: digitando, o erro volta para a prévia, ao vivo
  renderOutputPreview();
});
els.fileName.addEventListener('input', renderOutputPreview);

els.generate.addEventListener('click', generate);

// ---------- Resumo dos ajustes ----------
// Cada seção recolhida mostra no <summary> o que está ligado; a barra do polegar, o resumo curto do PDF que vai sair.

// Declaradas como função (e não const): renderPages pode chamar updateSummaries antes desta parte do módulo rodar.
function chosen(select) {
  return select.selectedOptions[0]?.textContent.trim() ?? '';
}
function fieldShown(control) {
  return !control.closest('.field').hidden;
}

// Página de PDF que vai sair como imagem: a que tem tarja ou algo tapado por uma edição (o que está embaixo precisa
// sumir do arquivo) e a que tem um
// conteúdo que o app não consegue ler para saber o que ela usa (doc.unreadable, em pdf-usage.js).
const pdfAsImage = (page) => page.kind === 'pdf' && (!!page.redactions?.length || !!coverOf(page) || coverFailed(page) || !!page.doc.unreadable?.has(page.index));

// Página de PDF que sai como imagem (tarja, texto trocado ou algo tapado, também por "em todas as páginas"): sem o OCR,
// sem texto. O resumo avisa antes.
function showOcrState() {
  const asImage = state.pages.filter((page) => pdfAsImage(page) || (allPages.active() && page.kind === 'pdf' && page.sheet?.covered)).length;
  els.moreOcrState.textContent = els.ocr.checked ? t('Ligado')
    : asImage ? `${t('Desligado')} · ${plural(asImage, '{n} página sai como imagem, sem texto', '{n} páginas saem como imagem, sem texto')}`
      : t('Desligado');
  els.moreOcrState.classList.toggle('more-state-warn', !els.ocr.checked && asImage > 0);
}

function updateSummaries() {
  const look = [
    fieldShown(els.filterAll) && t('Filtro: {value}', { value: chosen(els.filterAll) }),
    fieldShown(els.margin) && t('Margem: {value}', { value: chosen(els.margin) }),
    fieldShown(els.pdfCompress) && t('Imagens dos PDFs: {value}', { value: chosen(els.pdfCompress) }),
  ].filter(Boolean);
  els.moreLook.hidden = !look.length && els.documentNote.hidden;
  els.moreLookState.textContent = look.join(' · ');

  // Em todas as páginas: o nome de cada opção ligada (as caixas de ligar marcadas; os rádios são escolhas de dentro).
  const on = [...els.allPagesOptions.querySelectorAll('label.check:has(> input[type="checkbox"]:checked)')]
    .map((label) => label.textContent.trim());
  els.moreAll.hidden = els.allPages.hidden;
  els.moreAllState.textContent = on.length ? on.join(', ') : t('Nada ligado');

  els.moreOcr.hidden = els.ocrField.hidden;
  showOcrState();
  watchAllPages();

  els.moreSecureState.textContent = [
    els.protect.checked ? t('Senha: ligada') : t('Senha: desligada'),
    els.pdfa.checked ? t('PDF/A: ligado') : t('PDF/A: desligado'),
  ].join(' · ');

  const total = state.pages.length;
  const photos = state.pages.some(isPhoto);
  els.dockSummary.textContent = [
    plural(total, '{n} página', '{n} páginas'),
    photos && chosen(els.pageSize),
    photos && chosen(els.filterAll),
    els.outputMode.value !== 'single' && chosen(els.outputMode),
    els.protect.checked ? t('com senha') : t('sem senha'),
    els.pdfa.checked && 'PDF/A',
    els.ocr.checked && !els.ocrField.hidden && 'OCR',
  ].filter(Boolean).join(' · ');
}

for (const type of ['change', 'input']) els.workspace.addEventListener(type, updateSummaries);

// "Mudar": leva aos ajustes (o título recebe o foco; dali, o Tab segue pelos campos).
els.dockChange.addEventListener('click', () => {
  const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  els.settingsTitle.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
  els.settingsTitle.focus({ preventScroll: true });
});

// Fechar o aviso: só tira o texto da tela (a região de aviso fica vazia, sem anúncio). Com o "Desfazer" à mostra, o
// botão some: o aviso é o caminho de volta da página removida.
// Aviso informativo sai na próxima ação da pessoa (toque, clique ou tecla), para não ficar cobrindo o que está acima
// da barra. Fica: erro, o "Desfazer" (é o caminho de volta da página removida), o progresso com o app ocupado e o
// próprio aviso que a pessoa está tocando. A região de aviso é a mesma: o leitor de tela já ouviu.
// No teclado, só a tecla que age (Enter, Espaço, Delete, letras…) apaga: andar com Tab, setas, Home/End e as teclas de
// página não, senão quem usa teclado (e o leitor de tela) perdia o aviso no primeiro Tab, antes de chegar a ele.
const NAVIGATION_KEYS = new Set([
  'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
  'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'Escape',
]);
function settleNotice(event) {
  if (state.busy || !els.undo.hidden || els.status.dataset.kind !== 'info' || !els.status.textContent) return;
  if (event.type === 'keydown' && (NAVIGATION_KEYS.has(event.key) || /^F\d+$/.test(event.key))) return;
  if (event.target instanceof Element && event.target.closest('.dock-notice')) return;
  announce('');
}
document.addEventListener('pointerdown', settleNotice, true);
document.addEventListener('keydown', settleNotice, true);

// Altura da barra do polegar no --dock-h, que o scroll-padding-bottom do <html> usa (style.css): o foco do Tab não
// para embaixo dela. O ResizeObserver avisa quando ela muda (aviso que aparece, resumo que quebra linha, barra que some
// sem páginas); nada é medido ao rolar. A folga do pé (bottom: 12px no computador) entra na conta.
new ResizeObserver(([entry]) => {
  const height = entry.borderBoxSize?.[0]?.blockSize ?? els.dock.offsetHeight;
  const lift = height ? parseFloat(getComputedStyle(els.dock).bottom) || 0 : 0;
  document.documentElement.style.setProperty('--dock-h', `${Math.ceil(height + lift)}px`);
}).observe(els.dock);
// Tela larga (css/wide.css): a barra do Gerar PDF e o resultado (.work-side) ficam na coluna dos ajustes, presos no pé
// da tela. A altura deles vai para --side-h (o scroll-padding, a linha da grade e, mais altos que a tela, até onde
// sobem: sem rolagem interna). No celular a .work-side é display: contents e mede 0.
const workSide = document.querySelector('.work-side');
if (workSide) new ResizeObserver(([entry]) => {
  const height = entry.borderBoxSize?.[0]?.blockSize ?? workSide.offsetHeight;
  document.documentElement.style.setProperty('--side-h', `${Math.ceil(height)}px`);
}).observe(workSide);
// Foco num controle da parte presa no pé (a barra; na tela larga, também o resultado): ela já está à vista, e o
// scroll-padding-bottom (que reserva a altura dela) faria o navegador achar que o controle está coberto por ela mesma
// e rolar a página até o fim (ao fechar o aviso, a tela descia até "O que acontece com seus documentos?"). Fora da
// parte presa (o resultado no celular), o foco rola normalmente até o controle.
function focusPinned(control) {
  const pinned = [els.dock, workSide].find((node) => node && node.contains(control) && getComputedStyle(node).position === 'sticky');
  control.focus({ preventScroll: Boolean(pinned) });
}

// O navegador só rola até o foco quando ele está fora da tela, e a barra muda de altura no mesmo instante (ela volta
// quando o foco sai de um campo de texto no celular), antes do --dock-h: um botão ficava metade embaixo dela. No foco
// (não na rolagem), se a barra presa cobre parte dele, rola só o que falta para ele ficar 12px acima dela.
document.addEventListener('focusin', (event) => {
  const target = event.target;
  if (!(target instanceof Element) || els.dock.contains(target) || target.closest('dialog')) return;
  requestAnimationFrame(() => {
    // Presa no pé: a barra (celular) ou, na tela larga, a coluna da barra e do resultado (.work-side).
    const bar = [els.dock, workSide].find((node) => node && getComputedStyle(node).position === 'sticky');
    if (!bar || bar.contains(target)) return;
    const dock = bar.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    if (dock.height && box.bottom > dock.top && box.top < dock.bottom) {
      window.scrollBy({ top: Math.min(box.bottom - dock.top + 12, box.top - 12), behavior: 'instant' });
    }
  });
});

els.statusDismiss.addEventListener('click', () => {
  announce('');
  if (!els.dockBar.hidden) focusPinned(els.generate);
  else focusAddButton();
});

els.share.addEventListener('click', async () => {
  if (!state.output) return;
  try {
    const files = state.output.map(({ file }) => file);
    await navigator.share({ files, title: files.length === 1 ? files[0].name : 'PDFs' });
  } catch (err) {
    if (err.name !== 'AbortError') announce(t('Não deu para compartilhar. Use o botão Baixar.'), 'error');
  }
});

// ---------- Procurar dados para tarjar ----------
// Lê o texto de cada página (Word: o layout; PDF: o PDF.js; foto: o OCR, que roda na hora se precisar), acha
// CPF, CNPJ, e-mail, telefone, CEP e cartão (find-data.js) e mostra numa janela. Só vira tarja o que a pessoa
// deixar marcado. Os dados achados só existem na memória e na janela, e nada vai para o console.

let findings = null; // enquanto a janela está aberta: [{page, index, type, value, rects}]

// Posição de cada caractere de um trecho (de x0, onde ele começa, a x1), pela largura das letras numa fonte parecida: no
// PDF e na foto, só se sabe onde o trecho começa e termina.
const measureContext = document.createElement('canvas').getContext('2d');
function charPositions(text, x0, x1, family = 'sans-serif') {
  measureContext.font = `100px ${family}`;
  const widths = [...text].flatMap((char) => {
    const width = measureContext.measureText(char).width;
    return char.length === 2 ? [width, 0] : [width]; // caractere fora do BMP ocupa duas posições na string
  });
  const total = widths.reduce((sum, width) => sum + width, 0) || 1;
  const xs = [x0];
  let acc = 0;
  for (const width of widths) {
    acc += width;
    xs.push(x0 + ((x1 - x0) * acc) / total);
  }
  return xs;
}

// Palavras do OCR (foto e PDF escaneado) → dados achados, com a área da tarja. Na página torta, a busca usa as
// medidas da imagem endireitada (straight, ocr.js), onde as linhas são retas, e a área volta para a imagem torta
// como a caixa reta que a envolve: a tarja fica maior que o dado, mas cobre tudo.
function findInWords(words, size) {
  const angle = words.find((word) => word.angle)?.angle ?? 0;
  let line = 0; // a linha que o OCR leu (a última palavra dela tem last)
  const pieces = words.map((word) => {
    const at = word.angle ? word.straight : word;
    const piece = { str: word.text, xs: charPositions(word.text, at.x0, at.x1), y0: at.y0, y1: at.y1, line };
    if (word.last) line++;
    return piece;
  });
  return findInPieces(pieces, size, { ocr: true }).map((found) => ({ ...found, rect: unskewRect(padRect(found.rect, size, 0.3), angle, size) }));
}

// Word: a posição exata de cada letra sai das larguras das fontes padrão (as mesmas do PDF).
function findInDocument(page) {
  const { width, height } = page.layout;
  const items = coverOf(page) ? shownLayout(page).items : page.layout.items;
  const pieces = items.filter((item) => item.type === 'text').map((item) => {
    const xs = [item.x / width];
    let x = item.x;
    for (let k = 0; k < item.text.length; k++) {
      const char = item.text[k];
      x += textWidth(char, item.font, item.size) + (char === ' ' ? item.wordSpacing ?? 0 : 0);
      xs.push(x / width);
    }
    const baseline = item.y - (item.rise ?? 0);
    return { str: item.text, xs, y0: (baseline - item.size * 0.85) / height, y1: (baseline + item.size * 0.25) / height };
  });
  return findInPieces(pieces, { width, height }).map((found) => ({ ...found, rect: toRotatedRects([found.rect], page.rotation)[0] }));
}

// Onde o trecho começa e onde termina (pdf-render.js).
const readingSpan = ({ x0, x1, turned, quad }) => (turned || quad?.[1][0] < quad?.[0][0] - 1e-6 ? [x1, x0] : [x0, x1]);

async function findInPdfPage(page, startEngine, byOcr) {
  const tools = await loadPdfTools();
  const { items, width, height } = await tools.pdfPageTextItems(page.doc, page.index);
  if (!items.length) return findInScannedPage(page, startEngine, byOcr, { width, height });
  const pieces = items.map((item) => ({ str: item.str, xs: charPositions(item.str, ...readingSpan(item), item.family), y0: item.y0, y1: item.y1, ...(item.loose ? { loose: true } : {}) }));
  // A posição de cada letra é estimada: a tarja ganha uma margem maior.
  return findInPieces(pieces, { width, height })
    .map((found) => ({ ...found, rect: toRotatedRects([padRect(found.rect, { width, height }, 0.3)], page.rotation)[0] }))
    .filter(({ rect }) => !(coverOf(page)?.share(rect) > 0.4)); // tapado por uma edição: já sai do arquivo
}

// Página de PDF escaneada (sem texto): lida pelo OCR como aparece no app, como as fotos, e o resultado fica
// guardado para gerar o PDF. As caixas já saem na página como aparece, que é onde as tarjas são marcadas.
async function findInScannedPage(page, startEngine, byOcr, { width, height }) {
  await ensureOcr(page, startEngine);
  byOcr();
  const size = page.rotation % 180 !== 0 ? { width: height, height: width } : { width, height };
  return findInWords(page.ocr.words, size);
}

// Texto do OCR da foto ou da página de PDF com o recorte, o filtro, o giro e as tarjas de agora (ocrKey). Sem ele,
// o reconhecimento roda agora e fica guardado em page.ocr: gerar o PDF depois não lê de novo. Usado pela busca de
// dados e pelo "Copiar texto" da tela cheia. always: lê também a página de PDF que já tem texto.
async function ensureOcr(page, startEngine, always = false) {
  await updateClean(page);
  const key = ocrKey(page);
  if (page.ocr?.key !== key || (always && page.ocr.hasText && !page.ocr.words.length)) {
    page.ocr = { key, ...(page.kind === 'pdf' ? await recognizePdfPage(startEngine, page, always) : await recognizePhoto(page, startEngine)) };
  }
  return page.ocr;
}

// Foto: desenhada na resolução do OCR, já tarjada, e lida; o que o OCR achar sobre uma tarja também sai.
async function recognizePhoto(page, startEngine) {
  const ocr = await startEngine();
  const image = await openPhoto(page, { maxSide: OCR_SIDE, extra: everyHiding(page) });
  let canvas;
  try {
    canvas = await renderPageAsync(image.source, image.width, image.height, {
      rotation: page.rotation, filter: page.filter, quad: page.quad, maxSide: OCR_SIDE, redactions: barsOf(page),
    });
  } finally {
    image.release();
  }
  try {
    const size = { width: canvas.width, height: canvas.height };
    paintForOcr(canvas, page);
    // Sem a página do PDF ainda, a resolução é estimada como a de uma folha A4.
    const words = await ocr.recognize(canvas, { dpi: Math.max(size.width, size.height) / 11.69 });
    return { words: wordsLeft(page, filterWords(words, barsOf(page)), size), size };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// Foto: o texto do OCR (já tarjado). Sem ele, o reconhecimento roda agora e fica guardado para gerar o PDF.
async function findInPhoto(page, startEngine, byOcr) {
  await ensureOcr(page, startEngine);
  byOcr();
  const size = page.ocr.size ?? { width: 1, height: 1.414 };
  return findInWords(page.ocr.words, size);
}

const inside = (outer, inner) => inner.x0 >= outer.x0 && inner.y0 >= outer.y0 && inner.x1 <= outer.x1 && inner.y1 <= outer.y1;

async function findData() {
  if (!state.pages.length || state.busy) return;
  setBusy(true, { button: els.findData, label: t('Procurando dados…') });
  const list = [...state.pages];
  const toRead = list.filter((page) => isPhoto(page) && page.ocr?.key !== ocrKey(page));
  let ocr = null;
  let cancelled = false;
  // Páginas de PDF sem texto (escaneadas) também passam pelo OCR: com elas na lista, dá para cancelar.
  if (toRead.length || list.some((page) => page.kind === 'pdf' && page.ocr?.key !== ocrKey(page))) {
    els.cancel.hidden = false;
    state.cancel = () => {
      cancelled = true;
      els.cancel.disabled = true;
      ocr?.cancel();
    };
  }
  const startEngine = async () => {
    if (ocr) return ocr;
    announce(t('Preparando o reconhecimento de texto (na primeira vez, o app baixa uns 5 MB)…'));
    const { startOcr } = await loadOcr().catch(() => {
      throw Object.assign(new Error(t('Não deu para carregar o reconhecimento de texto. Confira a conexão e tente de novo.')), { name: 'OcrError' });
    });
    if (cancelled) throw new Cancelled();
    ocr = await startOcr();
    return ocr;
  };
  const groups = new Map();
  const unreadable = [];
  let spent = 0; // tempo das fotos já lidas: base da estimativa do tempo que falta
  let done = 0;
  let ocrRead = false; // alguma página foi lida por OCR
  const byOcr = () => { ocrRead = true; };
  let ok = false;
  try {
    for (const [i, page] of list.entries()) {
      if (cancelled) throw new Cancelled();
      const reading = toRead.includes(page);
      announce(reading
        ? t('Reconhecendo o texto da foto {n} de {total} para procurar dados…{note}', { n: toRead.indexOf(page) + 1, total: toRead.length, note: progressNote(spent, done, toRead.length) })
        : t('Procurando dados na página {n} de {total}…', { n: i + 1, total: list.length }));
      await nextFrame();
      const start = performance.now();
      let found;
      try {
        found = isDocument(page) ? findInDocument(page) : page.kind === 'pdf' ? await findInPdfPage(page, startEngine, byOcr) : await findInPhoto(page, startEngine, byOcr);
        if (reading) {
          spent += performance.now() - start;
          done++;
        }
      } catch (err) {
        if (cancelled || err instanceof Cancelled || err?.name === 'OcrCancelled' || (err?.name === 'OcrError' && !err.pdfPage)) throw err;
        unreadable.push(i + 1); // ex.: página de PDF que o PDF.js não consegue ler ou desenhar
        continue;
      }
      for (const { type, value, rect } of found) {
        if ((page.redactions ?? []).some((existing) => inside(existing, rect))) continue; // já tarjado
        const key = `${i}|${type}|${value}`;
        if (!groups.has(key)) groups.set(key, { page, index: i, type, value, rects: [] });
        groups.get(key).rects.push(rect);
      }
    }
    ok = true;
  } catch (err) {
    if (cancelled || err instanceof Cancelled || err?.name === 'OcrCancelled') announce(t('Busca cancelada.'));
    else announce(err?.name === 'OcrError' ? err.message : t('Não deu para procurar os dados. Tente de novo.'), 'error');
  } finally {
    ocr?.terminate();
    state.cancel = null;
    els.cancel.hidden = true;
    els.cancel.disabled = false;
    setBusy(false);
  }
  if (!ok) {
    els.findData.focus();
    return;
  }
  await suggestFileName(); // o OCR pode ter acabado de ler páginas (#43)
  const missed = !unreadable.length ? '' : ` ${plural(unreadable.length, 'Não deu para ler o texto da página {pages}.', 'Não deu para ler o texto das páginas {pages}.', { pages: unreadable.join(', ') })}`;
  const hint = ocrRead ? t('Em foto e página digitalizada, a leitura pode falhar. Confira se sobrou algum dado à vista antes de compartilhar.') : '';
  if (!groups.size) {
    announce(`${t('Não achei CPF, CNPJ, e-mail, telefone, CEP nem cartão no texto das páginas.')}${missed}${hint && ` ${hint}`}`);
    els.findData.focus();
    return;
  }
  showFindings([...groups.values()], missed, hint);
}

function showFindings(list, missed, hint) {
  findings = list;
  els.findHint.textContent = hint;
  els.findHint.hidden = !hint;
  const pages = new Set(list.map(({ index }) => index)).size;
  els.findSummary.textContent = `${t('{data} em {pages}. Desmarque o que não precisa ser tarjado.', { data: plural(list.length, '{n} dado', '{n} dados'), pages: plural(pages, '{n} página', '{n} páginas') })}${missed}`;
  const image = list.find(({ page }) => hasImage(page))?.page;
  if (image) els.findSummary.textContent += ` ${redactNote(image)}`;
  const byPage = new Map();
  list.forEach((found, i) => {
    if (!byPage.has(found.index)) byPage.set(found.index, []);
    byPage.get(found.index).push(el('label', { className: 'check' }, [
      el('input', { type: 'checkbox', checked: true, 'data-key': i }),
      el('span', { textContent: `${TYPE_LABELS[found.type]}: ${found.value}${found.rects.length > 1 ? ` ${t('({n} vezes)', { n: found.rects.length })}` : ''}` }),
    ]));
  });
  els.findList.replaceChildren(...[...byPage].map(([index, rows]) => el('fieldset', { className: 'find-page' }, [
    el('legend', { textContent: t('Página {n}', { n: index + 1 }) }), ...rows,
  ])));
  updateFindApply();
  announce(plural(list.length, '{n} dado encontrado: confira na janela o que vai ser tarjado.', '{n} dados encontrados: confira na janela o que vai ser tarjado.'));
  els.findDialog.showModal();
  els.findApply.focus();
}

function updateFindApply() {
  const checked = [...els.findList.querySelectorAll('input:checked')];
  const count = checked.length;
  // Um dado que aparece várias vezes vira uma tarja em cada lugar: o botão diz as duas contas (#35).
  const marks = checked.reduce((sum, input) => sum + (findings?.[input.dataset.key]?.rects.length ?? 1), 0);
  els.findApply.disabled = !count;
  els.findApply.textContent = count === 0 ? t('Tarjar os marcados')
    : marks > count ? plural(count, 'Tarjar {n} dado ({marks})', 'Tarjar {n} dados ({marks})', { marks: plural(marks, '{n} tarja', '{n} tarjas') })
      : plural(count, 'Tarjar {n} dado', 'Tarjar {n} dados');
}

els.findData.addEventListener('click', findData);
els.findList.addEventListener('change', updateFindApply);
els.findCancel.addEventListener('click', () => {
  els.findDialog.close();
  announce(t('Nenhuma tarja adicionada.'));
});
// A lista (com os dados) sai da página ao fechar a janela.
els.findDialog.addEventListener('close', () => {
  findings = null;
  els.findList.replaceChildren();
  els.findSummary.textContent = '';
});
els.findApply.addEventListener('click', async () => {
  const chosen = (findings ?? []).filter((_, i) => els.findList.querySelector(`input[data-key="${i}"]`)?.checked);
  els.findDialog.close();
  if (!chosen.length) return;
  const touched = new Set();
  for (const { page, rects } of chosen) {
    const valid = isPhoto(page) && page.ocr?.key === ocrKey(page);
    page.redactions = [...(page.redactions ?? []), ...rects.map((rect) => ({ ...rect, order: nextOrder() }))];
    // Foto: o texto do OCR continua valendo, sem o que ficou sob as tarjas novas, e não precisa reconhecer de novo.
    // Página de PDF tarjada vira imagem (já girada): o texto é lido de novo nela.
    if (valid) page.ocr = { ...page.ocr, key: ocrKey(page), words: filterWords(page.ocr.words, barsOf(page)) };
    touched.add(page);
  }
  discardPdf();
  for (const page of touched) await refreshThumb(page);
  renderPages();
  const total = chosen.reduce((sum, { rects }) => sum + rects.length, 0);
  announce(t('{redactions} em {pages}. Confira em tela cheia: dá para ajustar ou remover cada uma.', { redactions: plural(total, '{n} tarja adicionada', '{n} tarjas adicionadas'), pages: plural(touched.size, '{n} página', '{n} páginas') }));
  els.findData.focus();
});

// ---------- Copiar o texto da página (tela cheia) ----------
// O texto sai como a página vai para o PDF: Word, pelo layout (sem o que está sob as tarjas); PDF com texto, pelo
// PDF.js; foto, página escaneada e página de PDF tarjada (que vira imagem), pelo OCR, que roda agora se precisar e
// fica guardado para gerar o PDF. A área de transferência fica com a tela cheia (viewer.js). O texto só passa pela
// memória: nada no console.

const copyError = (message) => Object.assign(new Error(message), { name: 'CopyError' });
let copyDone = Promise.resolve(); // fim da cópia anterior, com o motor dela já fora da memória
const COPY_WAIT_MS = 20000; // quanto, no máximo, uma cópia espera o motor da anterior (cancelada) desligar

// Página de PDF com texto que só sai como imagem porque o app não consegue separar o que ela mostra, sem tarja nem edição da
// pessoa: o texto copiado vem da leitura da imagem, e a pessoa precisa saber. Só conta o texto que está na área visível.
// null: não dá para saber sem ler o que pode estar numa camada oculta, e o aviso não pode depender disso.
async function hasTextInDoubt({ kind, doc, index, redactions, edits }) {
  if (kind !== 'pdf' || !doc.unreadable?.has(index) || redactions?.length || edits?.length || allPages.active()) return false;
  if (doc.layers && (doc.layers.doubt.has(index) || !doc.usage?.drawn[index])) return null;
  const tools = await loadPdfTools();
  const { items } = await tools.pdfPageTextItems(doc, index).catch(() => ({ items: [] }));
  return items.some(({ x0, y0, x1, y1 }) => x1 > 0 && x0 < 1 && y1 > 0 && y0 < 1);
}

/**
 * @param {object} page
 * @param {{signal: AbortSignal, progress: (message: string) => void, note?: (message: string) => void}} options signal: fechar a
 *   tela ou trocar de página cancela o OCR; progress: aviso de andamento na tela cheia; note: o que dizer junto com "copiado"
 * @returns {Promise<string>} o texto, nunca vazio (sem texto, dá erro CopyError com a explicação)
 */
async function pageText(page, { signal, progress, note }) {
  const covers = await copyCovers(page);
  if (isDocument(page)) {
    // Uma letra tapada em qualquer dos arquivos sai.
    const text = shownText(page, covers.length ? { share: (box) => Math.max(...covers.map(({ cover }) => cover.share(box))) } : coverOf(page));
    if (!text) throw copyError(t('Esta página não tem texto.'));
    return text;
  }
  const message = t('Reconhecendo o texto desta página (na primeira vez, o app baixa uns 5 MB). Fechar a tela cancela.');
  return withOcrEngine({ signal, progress, message }, async (startEngine) => {
    const { words: read, hasText, size } = await readPageOcr(page, startEngine, covers.length > 0);
    // Página de PDF com texto (a que sai como imagem é sempre lida pelo OCR): o texto do próprio PDF.
    if (hasText && !pdfAsImage(page) && !covers.length) {
      const tools = await loadPdfTools();
      const { items, width, height } = await tools.pdfPageTextItems(page.doc, page.index).catch(() => {
        throw copyError(t('Não deu para ler o texto desta página. Confira a conexão e tente de novo.'));
      });
      const text = linesText(items, { width, height });
      if (!text) throw copyError(t('Esta página não tem texto.'));
      return text;
    }
    // A leitura é sem o que as edições da página taparam; o que as de "em todas as páginas" tapam sai aqui.
    const left = covers.reduce((list, { cover, edits }) => wordsLeft(page, list, size, { cover, edits, since: readCover(page) }), read);
    const words = isPhoto(page) ? withWritten(page, left, size, covers.map(({ cover }) => cover)) : left;
    const text = plainText(words);
    const doubt = await hasTextInDoubt(page);
    if (!text) {
      throw copyError(doubt ? t('Não consegui ler o texto desta página pela imagem. Se precisar dele, copie do PDF original.')
        : t('Não achei texto impresso nesta página.'));
    }
    if (doubt !== false) note?.(t('O texto foi lido da imagem da página e pode faltar alguma parte: confira.'));
    return text;
  });
}

// Foto com um carimbo ou uma edição grossa: a cópia traz também o que a pessoa escreveu. Decide a forma da edição, e não o que
// está embaixo. A foto que já foi lida com as edições pintadas (paintForOcr) não precisa.
function withWritten(page, words, shape, covers) {
  const own = hiddenOf(page);
  if (!own?.quiet) return words;
  const sheet = photoSheet(shape);
  const edits = page.edits ?? [];
  if (!edits.some((edit) => edit.type === 'text') || !hidesLetters(edits, sheet, newCanvas)) return words;
  return addWritten(words, [own, ...covers], { edits, redactions: sheetRects(barsOf(page), sheet), page: sheet, box: onSheet(sheet) });
}

// O que está tapado na página, medido de novo se for preciso: sem conseguir medir, nada é copiado.
// @returns {Promise<Array<{cover: object, edits: object[]}>>} o que tapam as edições dela com as de "em todas as páginas",
//   para cada jeito como ela sai nos arquivos; vazio quando não há nenhuma dessas, ou quando não tapam nada
async function copyCovers(page) {
  try {
    await updateClean(page);
    await updateCover(page);
    if (coverFailed(page)) throw new Error('A medida falhou de novo.');
    const out = [];
    for (const extra of allPagesByPage().get(page)?.values() ?? []) {
      const edits = [...(page.edits ?? []), ...extra];
      const cover = await measureCover(page, edits);
      if (cover && !(cover.quiet && (isDocument(page) || !cover.thick))) out.push({ cover, edits });
    }
    return out;
  } catch (err) {
    console.error(err);
    throw copyError(t('Não deu para conferir o que as edições taparam na página {n}: o texto não foi copiado. Tente de novo.', { n: state.pages.indexOf(page) + 1 }));
  }
}

// O OCR da página (ensureOcr), com o aviso curto quando o PDF.js não leu a página.
function readPageOcr(page, startEngine, always = false) {
  return ensureOcr(page, startEngine, always).catch((err) => {
    // PDF que o PDF.js não leu: o título da tela cheia já diz qual é a página, e o aviso curto cabe na dica.
    if (err?.pdfPage) {
      throw copyError(t('Não deu para ler esta página para reconhecer o texto. Confira a conexão e tente de novo.'));
    }
    throw err;
  });
}

// Um motor do OCR para a tela cheia ("Copiar texto" e "Trocar texto"): liga só se run pedir (startEngine), um por vez
// na memória, cancelado pelo signal (fechar a tela ou trocar de página) e desligado no fim, dê certo ou não.
async function withOcrEngine({ signal, progress, message }, run) {
  const previous = copyDone;
  let finish;
  copyDone = new Promise((resolve) => { finish = resolve; });
  let ocr = null;
  const cancel = () => ocr?.cancel();
  signal.addEventListener('abort', cancel);
  const aborted = new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
  const startEngine = async () => {
    if (ocr) return ocr;
    progress(message);
    // Um motor por vez na memória: espera o da tarefa anterior (cancelada) desligar, mas não para sempre.
    await Promise.race([previous, aborted, new Promise((resolve) => setTimeout(resolve, COPY_WAIT_MS))]);
    if (signal.aborted) throw new Cancelled();
    const { startOcr } = await loadOcr().catch(() => {
      throw ocrError(t('Não deu para carregar o reconhecimento de texto. Confira a conexão e tente de novo.'));
    });
    if (signal.aborted) throw new Cancelled();
    ocr = await startOcr();
    if (signal.aborted) throw new Cancelled();
    return ocr;
  };
  try {
    return await run(startEngine);
  } finally {
    signal.removeEventListener('abort', cancel);
    ocr?.terminate(); // o motor ocupa centenas de MB: sai da memória no fim, dê certo ou não
    finish();
  }
}

// ---------- Trocar texto (tela cheia, #38) ----------
// Os textos que já estão na página, como alvos de toque do Tarjar (replace-text.js), na página como aparece: PDF com
// texto, pelo PDF.js; Word, pelo layout; foto e página escaneada, pelo OCR, que roda agora se precisar e fica guardado
// para gerar o PDF. Com a letra do original (tamanho e família), menos na página de lado, em que o texto novo sai do
// maior tamanho que cabe na tarja.

/**
 * @param {object} page
 * @param {{signal: AbortSignal, progress: (message: string) => void}} options como em pageText
 * @returns {Promise<Array<{text: string, x0: number, y0: number, x1: number, y1: number, size?: number, family?: string}>>}
 */
// Altura da caixa do OCR de um número ou de uma maiúscula, em tamanhos de letra: 0,72 na Helvetica, mas a caixa do OCR
// é mais justa (medido com o app: com 0,72, o texto novo saía uns 10% menor que o vizinho).
const CAP_HEIGHT = 0.66;

async function pageTextTargets(page, { signal, progress }) {
  const upright = (page.rotation ?? 0) % 180 === 0;
  const finish = (pieces) => textTargets(upright ? pieces : pieces.map(({ size, ...piece }) => piece));
  if (isDocument(page)) {
    const { width, height, items } = page.layout;
    const pieces = items.filter((item) => item.type === 'text').map((item) => {
      const spaces = item.wordSpacing ? [...item.text].filter((char) => char === ' ').length * item.wordSpacing : 0;
      const baseline = item.y - (item.rise ?? 0);
      return {
        str: item.text, x0: item.x / width, x1: (item.x + textWidth(item.text, item.font, item.size) + spaces) / width,
        y0: (baseline - item.size * 0.85) / height, y1: (baseline + item.size * 0.25) / height,
        size: item.size / height, family: familyOf(item.font),
      };
    });
    return finish(toRotatedRects(pieces, page.rotation ?? 0));
  }
  if (page.kind === 'pdf') {
    const tools = await loadPdfTools();
    const { items } = await tools.pdfPageTextItems(page.doc, page.index, { fonts: true }).catch(() => {
      throw copyError(t('Não deu para ler o texto desta página. Confira a conexão e tente de novo.'));
    });
    if (items.length) {
      // Trecho inclinado (quad): a caixa reta passa da altura da letra, e o texto novo sai do maior tamanho que cabe.
      const pieces = items.map((item) => ({
        str: item.str, x0: item.x0, y0: item.y0, x1: item.x1, y1: item.y1, family: familyOf(item.font, item.family),
        ...(item.quad ? {} : { size: item.y1 - item.y0 }),
      }));
      return finish(toRotatedRects(pieces, page.rotation ?? 0));
    }
  }
  // Foto e página escaneada: as palavras do OCR, já na página como aparece. O tamanho da letra sai da altura das
  // caixas das palavras da linha (a do meio, para uma palavra com perna, como "g", não puxar para cima): a caixa é
  // justa, e número e maiúscula têm uns 0,66 da letra (CAP_HEIGHT). A altura da linha e a linha de base que o OCR dá
  // erravam o tamanho em uns 30%, para menos e para mais. Na página torta, o maior tamanho que cabe na tarja.
  const message = t('Reconhecendo o texto desta página para trocar (na primeira vez, o app baixa uns 5 MB). Fechar a tela cancela.');
  return withOcrEngine({ signal, progress, message }, async (startEngine) => {
    const { words } = await readPageOcr(page, startEngine);
    const lines = [[]];
    for (const word of words) {
      lines.at(-1).push(word);
      if (word.last) lines.push([]);
    }
    const pieces = lines.flatMap((list, line) => {
      const heights = list.map((word) => word.y1 - word.y0).sort((a, b) => a - b);
      const middle = heights[Math.floor(heights.length / 2)];
      const size = list.some((word) => word.angle) || !(middle > 0) ? 0 : middle / CAP_HEIGHT;
      return list.map((word) => ({
        str: word.text, x0: word.x0, y0: word.y0, x1: word.x1, y1: word.y1, line, words: true, ...(size ? { size } : {}),
      }));
    });
    return finish(pieces);
  });
}

// ---------- Assinar com certificado digital (A1) ----------
// Dois passos na mesma janela: escolher o .pfx e digitar a senha; depois, conferir titular e validade e confirmar.
// A senha sai do campo assim que é usada, o arquivo é zerado depois de lido, e a chave (já no Web Crypto,
// sem como ser lida de volta) é descartada ao fechar a janela ou ao terminar a assinatura.

// append: o PDF da lista, quando ele é assinado sem reescrever; locked: o motivo, quando o PDF foi certificado sem
// permitir alterações (aí não dá para assinar).
const signing = { file: null, signer: null, append: null, locked: '' };

function signStatus(message, kind = 'info') {
  els.signStatus.textContent = message;
  els.signStatus.dataset.kind = kind;
}

function resetSigning() {
  signing.signer?.discard();
  signing.signer = null;
  signing.file = null;
  signing.append = null;
  signing.locked = '';
  els.signFile.value = '';
  els.signPassword.value = '';
  els.signFileName.textContent = t('Nenhum arquivo escolhido');
  els.signStepOpen.hidden = false;
  els.signStepConfirm.hidden = true;
  els.signNext.textContent = t('Abrir o certificado');
  els.signNext.disabled = false;
  els.signNext.hidden = false;
  els.stamp.checked = false;
  els.stampOptions.hidden = true;
  for (const control of [els.signPick, els.signPassword]) clearFieldError(control);
  signStatus('');
}

// Assinar sem reescrever: a lista é um PDF só, inteiro e na ordem, e nada do que foi escolhido muda o arquivo (giro,
// tarja, edição, valor no formulário, compressão, OCR, senha, dividir, "em todas as páginas"): unchangedSource, em
// pdf-append.js. Aí a assinatura entra no fim do arquivo, e as que ele já tinha continuam valendo. O PDF/A não vale
// para páginas de PDF.
async function unchangedPdf() {
  if (state.pages[0]?.kind !== 'pdf') return null;
  const { unchangedSource } = await loadAppend();
  let groups = null;
  try {
    groups = outputGroups(state.pages.length);
  } catch {
    // intervalos inválidos: o PDF não sai como veio
  }
  const changes = els.pdfCompress.value !== 'none' || els.protect.checked || els.ocr.checked || allPages.active();
  return unchangedSource(state.pages, { changes, groups });
}

// Passo 2 da janela: como a assinatura entra (PDF novo ou o PDF como veio) e se o carimbo pode ser usado.
async function prepareSignOptions() {
  const doc = await unchangedPdf();
  let blocker = null;
  let certified = false;
  if (doc) {
    const { appendBlocker, changePermission } = await loadAppend();
    blocker = appendBlocker(doc);
    certified = !blocker && changePermission(doc) !== null;
  }
  signing.append = doc && !blocker ? doc : null;
  signing.locked = blocker?.kind === 'locked' ? blocker.message : '';
  // PDF certificado sem permitir alterações: só o motivo (em sign-status, como erro) e o botão de cancelar.
  els.stampField.hidden = !!signing.locked;
  els.signNext.hidden = !!signing.locked;
  const signedSources = new Set(state.pages.filter((page) => page.kind === 'pdf' && page.doc.isSigned()).map((page) => page.doc));
  let mode = '';
  if (signing.locked) mode = '';
  else if (blocker) mode = blocker.message;
  else if (signing.append) {
    mode = doc.isSigned()
      ? t('Este PDF já tem assinatura. A sua entra no fim do arquivo, e as que ele tem continuam valendo. O PDF segue exatamente como veio, com o que ele tiver dentro (metadados, links, campos).')
      : t('O PDF segue exatamente como veio, com o que ele tiver dentro (metadados, links, campos): a sua assinatura entra no fim do arquivo, sem mudar nada nele.');
  } else if (signedSources.size) {
    // Edição ou valor do formulário fixo na página (ou em todas as páginas) muda o conteúdo: o aviso diz isso primeiro.
    // Certificado pelo autor: a certificação também deixa de valer.
    const { changePermission } = await loadAppend();
    const what = [...signedSources].some((source) => changePermission(source) !== null)
      ? t('a certificação e as assinaturas que ele já tinha')
      : t('as assinaturas que ele já tinha');
    const edited = state.pages.some((page) => page.edits?.length) || allPages.active();
    const filled = [...signedSources].some((source) => source.form?.hasValues());
    const fixed = edited && filled ? t('As edições e os valores do formulário ficam fixos nas páginas')
      : edited ? t('As edições ficam fixas nas páginas') : t('Os valores do formulário ficam fixos nas páginas');
    const without = edited && filled ? t('editar, preencher') : edited ? t('editar') : t('preencher');
    mode = edited || filled
      ? t('{fixed}: o PDF vai ser montado de novo, e {what} deixam de valer. Para manter, assine o PDF sozinho, sem {without} nem mudar nada nele.', { fixed, what, without })
      : t('O PDF vai ser montado de novo, e {what} deixam de valer. Para manter, assine o PDF sozinho, sem mudar nada nele (sem juntar, girar, tarjar, editar, preencher, comprimir nem ligar o OCR).', { what });
  }
  els.signMode.hidden = !mode;
  els.signMode.firstElementChild.textContent = mode;

  // Com o PDF/A, o carimbo vai com as fontes embutidas (pdfa-fonts.js), como as páginas de Word.
  const reason = signing.locked ? ''
    : certified ? t('Indisponível neste PDF: ele foi certificado pelo autor, e um carimbo novo pode invalidar a certificação em alguns validadores. A assinatura entra sem carimbo.')
    : '';
  els.stamp.checked = false;
  els.stamp.disabled = !!signing.locked || !!reason;
  els.stampBlocked.hidden = !reason;
  els.stampBlocked.textContent = reason;
  els.stampOptions.hidden = true;
  fillStampPages();
}

// Páginas do arquivo que recebe o carimbo (o primeiro, quando são vários) e se são vários arquivos.
function stampTarget() {
  if (signing.append) return { pages: state.pages, many: false };
  const groups = outputGroups(state.pages.length);
  return { pages: groups[0].map((i) => state.pages[i]), many: groups.length > 1 };
}

function fillStampPages() {
  const { pages, many } = stampTarget();
  const count = pages.length;
  const options = count === 1
    ? [['last', t('Página {n}', { n: 1 })]]
    : [['last', many ? t('Última página de cada arquivo') : t('Última página')], ['first', many ? t('Primeira página de cada arquivo') : t('Primeira página')]];
  if (!many) for (let n = 2; n < count && n <= 500; n++) options.push([String(n), t('Página {n}', { n })]);
  els.stampPage.replaceChildren(...options.map(([value, text]) => el('option', { value, textContent: text })));
}

// O que vai para sign.js: a página ('first', 'last' ou o número) e o lugar.
function stampChoice() {
  const page = els.stampPage.value;
  const position = els.stampGrid.querySelector('input:checked')?.value ?? 'bottom-right';
  return { page: /^\d+$/.test(page) ? Number(page) : page, position };
}

// Os seis lugares: três em cima e três embaixo, numa folha em miniatura. Embaixo, à direita, é o padrão.
spotGrid(els.stampGrid, 'stamp-position');

const loadImage = (url) => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = reject;
  image.src = url;
});

// Tamanho da página como ela vai sair (em pontos) e onde a miniatura entra nela. A foto ganha a margem e o formato de
// folha escolhidos (layoutPage), e a miniatura dela é só a imagem (com edição, já é a folha inteira); página de PDF e
// de Word já é a folha inteira.
function pageGeometry(page) {
  const { width, height } = visibleSize(page);
  const image = isPhoto(page) && !page.edits?.length ? photoSheet(page.shape).image : { x: 0, y: 0, w: width, h: height };
  return { width, height, image };
}

// Miniatura e geometria de uma página, para as prévias (carimbo, "em todas as páginas"). Sem a miniatura, uma folha
// A4 em branco.
async function previewSource(page) {
  try {
    return { image: await loadImage(page.thumbUrl), geometry: pageGeometry(page) };
  } catch {
    return { image: null, geometry: { width: 595.28, height: 841.89, image: null } };
  }
}

// Desenha a página da prévia no canvas, com até 130 px de largura (cabe ao lado da folha dos lugares no celular, mesmo
// com barra de rolagem). Devolve o contexto em pontos da página, com a origem em cima, para o que vai por cima.
function paintPreview(canvas, { image, geometry }) {
  const cssWidth = Math.min(130, (130 * geometry.width) / Math.max(geometry.width, geometry.height * 0.75));
  const scale = cssWidth / geometry.width;
  const ratio = window.devicePixelRatio || 1;
  canvas.style.width = `${Math.round(cssWidth)}px`;
  canvas.style.height = `${Math.round(geometry.height * scale)}px`;
  canvas.width = Math.round(cssWidth * ratio);
  canvas.height = Math.round(geometry.height * scale * ratio);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale * ratio, 0, 0, scale * ratio, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, geometry.width, geometry.height);
  if (image && geometry.image) ctx.drawImage(image, geometry.image.x, geometry.image.y, geometry.image.w, geometry.image.h);
  return ctx;
}

// Prévia de "em todas as páginas": a primeira página do primeiro arquivo, com o que as opções ligadas acrescentam.
let allPagesToken = 0;
async function drawAllPagesPreview() {
  const token = ++allPagesToken;
  if (els.allPages.hidden || !state.pages.length) return;
  let groups;
  try {
    groups = outputGroups(state.pages.length);
  } catch {
    return; // intervalos inválidos: o aviso já está na prévia do resultado
  }
  const index = groups[0][0];
  const page = state.pages[index];
  const source = await previewSource(page);
  if (token !== allPagesToken) return;
  const ctx = paintPreview(els.allPagesPreview, source);
  const size = { width: source.geometry.width, height: source.geometry.height };
  const extras = allPages.produce({ position: 1, total: groups[0].length, file: 1, files: groups.length, index, page, size });
  paintEdits(ctx, extras, size);
  els.allPagesPreview.setAttribute('aria-label', extras.length ? t('Prévia da página {n}, com o que entra em todas as páginas', { n: index + 1 }) : t('Prévia da página {n}', { n: index + 1 }));
}

// Prévia: a página escolhida com o carimbo no lugar e no tamanho em que ele vai sair (stamp.js).
let previewToken = 0;
async function drawStampPreview() {
  const token = ++previewToken;
  if (els.stampOptions.hidden || !signing.signer) return;
  const { pages } = stampTarget();
  const choice = stampChoice();
  const page = pages[stampPageIndex(choice.page, pages.length)];
  const source = await previewSource(page);
  if (token !== previewToken) return;
  const { geometry } = source;
  const layout = stampLayout(signing.signer.name, new Date(), geometry.width);
  const { visible } = placeStamp({ box: [0, 0, geometry.width, geometry.height], rotate: 0 }, choice.position, layout);

  const canvas = els.stampPreview;
  const ctx = paintPreview(canvas, source);
  ctx.strokeStyle = '#294a8c';
  ctx.lineWidth = 0.75;
  ctx.strokeRect(visible.x + 0.5, visible.y + 0.5, visible.w - 1, visible.h - 1);
  ctx.fillStyle = '#000';
  let top = visible.y + 6;
  for (const line of layout.lines) {
    ctx.font = `${line.font.endsWith('Bold') ? 'bold ' : ''}${line.size}px Helvetica, Arial, sans-serif`;
    ctx.fillText(line.text, visible.x + 6, top + line.size * 0.95);
    top += line.size * 1.25;
  }
  canvas.setAttribute('aria-label', t('Prévia: carimbo {position}, na {page}', { position: STAMP_POSITIONS[choice.position].toLowerCase(), page: els.stampPage.selectedOptions[0]?.textContent.toLowerCase() ?? t('página') }));
}

els.stamp.addEventListener('change', () => {
  els.stampOptions.hidden = !els.stamp.checked;
  drawStampPreview();
});
els.stampPage.addEventListener('change', drawStampPreview);
els.stampGrid.addEventListener('change', drawStampPreview);

els.sign.addEventListener('click', () => {
  if (!state.pages.length || state.busy) return;
  try {
    outputGroups(state.pages.length); // intervalos inválidos: avisa antes de pedir o certificado
  } catch (err) {
    rangesError(err);
    return;
  }
  if (protectionPassword() === undefined) return; // senha de proteção faltando ou diferente: idem
  resetSigning();
  els.signDialog.showModal();
  els.signPick.focus();
});

els.signPick.addEventListener('click', () => els.signFile.click());
els.signFile.addEventListener('change', () => {
  signing.file = els.signFile.files[0] ?? null;
  els.signFileName.textContent = signing.file ? signing.file.name : t('Nenhum arquivo escolhido');
  for (const control of [els.signPick, els.signPassword]) clearFieldError(control);
  signStatus('');
  if (signing.file) els.signPassword.focus();
});
els.signPassword.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    els.signNext.click();
  }
});
els.signCancel.addEventListener('click', () => els.signDialog.close());
// Fechar de qualquer jeito (Cancelar, Esc) solta o certificado e limpa a senha.
els.signDialog.addEventListener('close', () => {
  if (signing.signer || signing.file || els.signPassword.value) resetSigning();
});

els.signNext.addEventListener('click', async () => {
  if (signing.signer) {
    // Passo 2: confirmou. A chave vai para a geração, que a descarta no fim.
    if (signing.locked) return;
    const { signer, append } = signing;
    const stamp = els.stamp.checked && !els.stamp.disabled ? stampChoice() : null;
    signing.signer = null;
    els.signDialog.close();
    generate({ signer, stamp, append });
    return;
  }
  if (!signing.file) {
    fieldError(els.signPick, els.signStatus, t('Escolha o arquivo do certificado (.pfx ou .p12).'));
    els.signPick.focus();
    return;
  }
  const password = els.signPassword.value;
  els.signPassword.value = ''; // a senha não fica no campo depois de usada
  els.signNext.disabled = true;
  for (const control of [els.signPick, els.signPassword]) clearFieldError(control);
  signStatus(t('Abrindo o certificado…'));
  let module;
  let bytes;
  try {
    module = await loadSigning();
    if (signing.file.size > 1024 * 1024) throw new module.SignError(t('Este arquivo é grande demais para ser um certificado A1.'));
    bytes = new Uint8Array(await signing.file.arrayBuffer());
    const signer = await module.openCertificate(bytes, password);
    if (!els.signDialog.open) {
      signer.discard(); // a janela foi fechada enquanto o certificado abria
      return;
    }
    signing.signer = signer;
    els.signHolder.textContent = signer.name;
    els.signIssuer.textContent = signer.issuer;
    els.signValid.textContent = signer.notAfter.toLocaleDateString(LOCALE);
    els.signChain.hidden = signer.chainComplete;
    await prepareSignOptions();
    els.signStepOpen.hidden = true;
    els.signStepConfirm.hidden = false;
    const many = outputGroups(state.pages.length).length > 1;
    els.signNext.textContent = signing.append ? t('Assinar o PDF') : many ? t('Assinar e gerar os PDFs') : t('Assinar e gerar o PDF');
    signStatus(signing.locked, signing.locked ? 'error' : 'info');
    (signing.locked ? els.signCancel : els.signNext).focus();
  } catch (err) {
    // Sem console: a mensagem não leva nada do certificado, e o erro técnico também não precisa ir para lá.
    // Senha errada: o erro fica ligado ao campo da senha. Os outros são do arquivo: ligados ao botão de escolher.
    const message = module && err instanceof module.SignError ? err.message : t('Não deu para abrir o certificado.');
    const control = err?.wrongPassword ? els.signPassword : els.signPick;
    fieldError(control, els.signStatus, message);
    control.focus();
  } finally {
    bytes?.fill(0);
    els.signNext.disabled = !!signing.locked; // PDF certificado sem permitir alterações: não dá para assinar
  }
});

// ---------- Entrada: botões, arrastar e colar ----------

// No Mac, colar é ⌘V.
if (IS_MAC) els.pasteKey.textContent = '⌘V';

els.pickFiles.addEventListener('click', () => els.fileInput.click());
// "Tirar foto" abre a câmera da página (com botão de luz); sem suporte, cai na câmera do sistema.
const camera = setupCamera({
  onPhoto: (file) => addFiles([file]),
  useNative: () => els.cameraInput.click(),
});
els.takePhoto.addEventListener('click', () => (camera ? camera.open() : els.cameraInput.click()));
for (const input of [els.fileInput, els.cameraInput]) {
  input.addEventListener('change', () => {
    addFiles(input.files);
    input.value = '';
  });
}

let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  dragDepth++;
  els.dropzone.classList.add('dragging');
});
window.addEventListener('dragleave', () => {
  if (--dragDepth <= 0) { dragDepth = 0; els.dropzone.classList.remove('dragging'); }
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.dropzone.classList.remove('dragging');
  if (e.dataTransfer?.files.length) addFiles(e.dataTransfer.files);
});

window.addEventListener('paste', (e) => {
  if (e.target.matches?.('input, textarea')) return;
  const files = e.clipboardData?.files;
  if (files?.length) addFiles(files);
});

// ---------- Feedback ----------

const feedbackEmail = $('#feedback-email');
if (CONFIG.feedbackEmail) {
  feedbackEmail.href = `mailto:${CONFIG.feedbackEmail}?subject=${encodeURIComponent('Feedback - Scanner Doc')}`;
  feedbackEmail.hidden = false;
}
$('#feedback-issue').href = `${CONFIG.repoUrl}/issues/new`;

// ---------- Doação ----------

const donate = $('#donate-link');
if (CONFIG.donationUrl) {
  donate.href = CONFIG.donationUrl;
  donate.hidden = false;
}
if (CONFIG.pixKey) setupPix();

async function setupPix() {
  const code = pixPayload(CONFIG.pixKey, { name: CONFIG.pixName, city: CONFIG.pixCity });
  const copy = $('#pix-copy');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code);
      copy.textContent = t('Código copiado! ✓');
      setTimeout(() => { copy.textContent = t('Copiar código Pix'); }, 3000);
    } catch {
      copy.replaceWith(el('code', { className: 'pix-code', textContent: code }));
    }
  });
  $('#pix').hidden = false;

  try {
    const { default: qrcode } = await import('../vendor/qrcode/qrcode.js');
    const qr = qrcode(0, 'M');
    qr.addData(code);
    qr.make();
    drawQr($('#pix-qr'), qr);
  } catch (err) {
    console.error(err);
    $('#pix-qr').hidden = true; // sem QR, o botão de copiar continua funcionando
  }
}

// Sempre preto no branco, com margem: é o que os leitores dos bancos esperam.
function drawQr(canvas, qr) {
  const count = qr.getModuleCount();
  const scale = 6;
  const quiet = 4;
  canvas.width = canvas.height = (count + quiet * 2) * scale;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) ctx.fillRect((col + quiet) * scale, (row + quiet) * scale, scale, scale);
    }
  }
}

for (const link of document.querySelectorAll('[data-repo-link]')) link.href = CONFIG.repoUrl;
for (const link of document.querySelectorAll('[data-release-link]')) link.href = `${CONFIG.repoUrl}/releases/tag/v${link.textContent}`;

// ---------- Idioma ----------
// O idioma vem do endereço (/ e /en/), sem redirecionar. Na página em português, o link "English" fica em destaque
// quando a primeira língua do navegador não é o português (#22).
if (LANG === 'pt' && !/^pt\b/i.test(navigator.languages?.[0] ?? navigator.language ?? 'pt')) {
  document.querySelector('.lang-switch')?.classList.add('lang-suggested');
}

// ---------- Offline ----------
// O service worker só guarda os arquivos do próprio app (HTML/CSS/JS) para funcionar sem internet.
// Ele nunca vê suas imagens: elas não passam pela rede.
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // Pelo endereço do app.js: a página em inglês fica em /en/, e o service worker é um só, na raiz (#22).
  navigator.serviceWorker.register(new URL('../sw.js', import.meta.url)).catch(() => {});
}
