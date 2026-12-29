// Desenho das páginas de PDFs abertos (miniatura e tela cheia), com o PDF.js da Mozilla (web/vendor/pdfjs).
// Só desenha: o PDF novo é montado pelo pdf-reader.js, copiando as páginas como estão.
//
// Segurança: o worker do PDF.js nasce de um blob que importa o arquivo de verdade, então herda a política
// da página, incluindo connect-src 'none' (mesmo truque do Worker dos filtros, em imaging.js). WebAssembly e
// XFA ficam desligados e os scripts do PDF nunca rodam.
import * as pdfjs from '../vendor/pdfjs/pdf.min.js';
import { MISSED, UNLOADED, PING } from './pdf-warnings.js';

// Sem WebAssembly, o PDF.js abre JBIG2, CCITT e JPEG 2000 com os decodificadores em JavaScript desta pasta.
const DECODERS = new URL('./pdfjs-decoders/', import.meta.url).href;
const DECODER_FILES = ['jbig2', 'openjpeg'].map((name) => new URL(`../vendor/pdfjs/${name}_nowasm_fallback.js`, import.meta.url).href);

let started = false;
let port; // o worker, para o PDF.js
let ping; // pergunta se o worker responde
let answered = true;
let loaded = false; // já mandou a primeira mensagem
let dropWorker; // encerra o worker preso: o que esperava por ele falha, e o próximo desenho usa um novo
let failed; // rejeita se o módulo do worker não carregar
let undecoded = false; // o arquivo de um decodificador não carregou neste worker, que guarda a falha para sempre
let retireWorker; // deixa o worker para trás: quem lê texto nele termina, e o próximo desenho usa um novo
const reading = new Set(); // leituras de texto em andamento
function startWorker() {
  if (started) return;
  started = true;
  const url = new URL('../vendor/pdfjs/pdf.worker.min.js', import.meta.url).href;
  const warnings = new URL('./pdf-warnings.js', import.meta.url).href;
  const entry = new Blob([`import { reportMissedImages, answerPings } from ${JSON.stringify(warnings)}; import ${JSON.stringify(url)}; reportMissedImages(); answerPings();`], { type: 'text/javascript' });
  const worker = new Worker(URL.createObjectURL(entry), { type: 'module' });
  // Se o módulo não carregar (sem rede e sem cache, por exemplo), o PDF.js esperaria o worker para sempre e a
  // leitura do PDF não terminaria. Assim, as leituras pendentes falham (a página aparece como cartão) e a
  // próxima tenta um worker novo. Depois da primeira mensagem, o worker carregou e o PDF.js cuida dos erros.
  failed = new Promise((_, reject) => {
    const drop = (message) => {
      worker.terminate();
      started = false;
      documents.clear();
      reject(new Error(message));
    };
    const onError = (event) => {
      event.preventDefault();
      drop('O worker do PDF.js não carregou.');
    };
    dropWorker = () => drop('O worker do PDF.js parou de responder.');
    retireWorker = () => {
      started = false;
      documents.clear();
      Promise.allSettled([...reading]).then(() => worker.terminate());
    };
    worker.addEventListener('error', onError, { once: true });
    worker.addEventListener('message', () => worker.removeEventListener('error', onError), { once: true });
  });
  failed.catch(() => {});
  worker.addEventListener('message', ({ data }) => {
    loaded = true;
    if (data?.type === MISSED) missed++;
    if (data?.type === UNLOADED) {
      undecoded = true;
      if (attempt?.done) attempt = null; // o que veio antes da falha não vale
    }
    if (data?.type === PING) answered = true;
  });
  loaded = false;
  answered = true;
  undecoded = false;
  ping = () => { answered = false; worker.postMessage({ type: PING }); };
  // O worker avisa tudo (pdf-warnings.js escolhe o que interessa); na tela, só os erros.
  port = new pdfjs.PDFWorker({ port: worker, verbosity: pdfjs.VerbosityLevel.WARNINGS });
}

// ---------- Os arquivos dos decodificadores ----------
// O worker só os pede na primeira imagem que precisa deles, e aí pode não haver rede. Pedidos aqui, logo depois do primeiro
// desenho, o service worker os guarda. A página não pode usar fetch (connect-src 'none'): o <link> respeita script-src.
let asks = 0; // o Chrome repete a falha de um <link> com o mesmo endereço, sem ir à rede: cada tentativa usa um novo
const fetchFile = (href) => new Promise((resolve) => {
  const link = document.createElement('link');
  Object.assign(link, { rel: 'preload', as: 'script', fetchPriority: 'low', href: asks ? `${href}?${asks}` : href, onload: () => resolve(true), onerror: () => resolve(false) });
  document.head.append(link);
}).catch(() => false);
let attempt = null; // a última tentativa: {answer, done, ok, waited}
function fetchDecoders() {
  const made = { answer: Promise.all(DECODER_FILES.map(fetchFile)), done: false, ok: false, waited: false };
  asks++;
  made.answer.then((all) => { made.done = true; made.ok = all.every(Boolean); });
  attempt = made;
}
// Os arquivos vieram depois da falha? Com a rede pendurada, só o primeiro desenho espera: os outros seguem no worker que
// está no ar, até a tentativa responder.
async function decodersBack(ms) {
  if (!attempt || (attempt.done && !attempt.ok)) fetchDecoders();
  if (!attempt.waited) {
    attempt.waited = true;
    await soon(attempt.answer, ms);
  }
  return attempt.ok;
}
const soon = (promise, ms) => Promise.race([promise, new Promise((resolve) => { setTimeout(resolve, ms); })]);
let kept = false; // já pediu os arquivos nesta visita

const documents = new Map(); // chave (documento do pdf-reader) → promessa do documento do PDF.js

function load(key, bytes) {
  if (!documents.has(key)) {
    startWorker();
    const task = pdfjs.getDocument({
      data: bytes.slice(), // o PDF.js transfere o buffer para o worker: manda uma cópia
      worker: port,
      useWasm: false,
      wasmUrl: DECODERS,
      enableXfa: false,
      useSystemFonts: true,
      stopAtErrors: false,
      verbosity: pdfjs.VerbosityLevel.ERRORS,
    });
    const promise = Promise.race([task.promise, failed]);
    documents.set(key, promise);
    promise.catch(() => {
      documents.delete(key);
      task.destroy().catch(() => {});
    });
  }
  return documents.get(key);
}

// ---------- Imagem que não saiu no desenho ----------
// O PDF.js desenha o resto da página e só registra no console a imagem que não conseguiu abrir. Dá para saber por dois
// caminhos: o aviso do worker (pdf-warnings.js), e a imagem guardada como null na página ou no documento (a segunda página
// que usa a mesma imagem não avisa de novo). O aviso não diz a página, então o que abre imagem roda um de cada vez.
let missed = 0; // avisos do worker até agora
let line = Promise.resolve();
function oneAtATime(run) {
  const job = line.then(run);
  line = job.catch(() => {});
  return job;
}

// Abrir uma imagem ocupa o worker inteiro. Se ele passar SILENCE verificações seguidas sem responder, está preso, e a página
// fica sem desenho (cartão na lista, e nada de PDF se ela tiver de sair como imagem). Conta verificações, e não o relógio,
// porque a aba em segundo plano para no meio.
const CHECK = 5000;
const SILENCE = 12;
async function whileAnswering(run, every = CHECK) {
  let silent = 0;
  const timer = setInterval(() => {
    if (!loaded) return; // baixando o arquivo dele, a rede pode ser lenta
    silent = answered ? 0 : silent + 1;
    if (answered) ping();
    else if (silent >= SILENCE) dropWorker();
  }, every);
  try {
    return await Promise.race([run(), failed]);
  } finally {
    clearInterval(timer);
  }
}

// Um nome dentro dos argumentos dos operadores (o desenho de um padrão leva os dele dentro).
const mentions = (value, names, depth = 0) => (typeof value === 'string' ? names.has(value)
  : !!value && typeof value === 'object' && !ArrayBuffer.isView(value) && depth < 12
    && Object.values(value).some((each) => mentions(each, names, depth + 1)));

async function missesImage(page) {
  for (const [, data] of page.objs) if (data === null) return true;
  // Imagem usada em várias páginas fica no documento: só conta na página que a usa.
  const names = new Set([...page.commonObjs].filter(([, data]) => data === null).map(([name]) => name));
  return names.size > 0 && mentions((await page.getOperatorList()).argsArray, names);
}

/**
 * Desenha uma página num canvas novo, com o lado maior em maxSide pixels.
 * @param {object} key identifica o PDF (o documento do pdf-reader)
 * @param {Uint8Array} bytes o arquivo inteiro
 * @param {number} index página, a partir de 0
 * @param {{maxSide: number, rotation?: number, check?: number, wait?: number}} options rotation: giro extra pedido no app; check: de
 *   quanto em quanto tempo (ms) ver se o worker responde; wait: quanto esperar (ms) pelos decodificadores pedidos de novo
 * @returns {Promise<HTMLCanvasElement & {missing: boolean, images?: object[]}>} missing: alguma imagem da página ficou fora do
 *   desenho; images: com a opção images, onde está cada imagem (imagesOf)
 */
export const renderPdfPage = (key, bytes, index, options) => oneAtATime(async () => {
  // Sem o arquivo ainda ao alcance, fica o worker que está no ar: ele abre todo o resto.
  if (started && undecoded && await decodersBack(options.wait ?? 8000)) retireWorker();
  startWorker();
  try {
    return await whileAnswering(() => draw(key, bytes, index, options), options.check);
  } finally {
    if (!kept) fetchDecoders(); // sem esperar por eles
    kept = true;
  }
});

const by = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];

// Onde está cada imagem da página como aparece, de 0 a 1, com quantos pixels ela tem na largura (across) e na altura (down) dali.
async function imagesOf(page, viewport) {
  const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: pdfjs.AnnotationMode.ENABLE });
  const { OPS } = pdfjs;
  const out = [];
  let matrix = viewport.transform;
  const stack = [];
  const add = (width, height, m = matrix) => {
    if (!(width > 0 && height > 0)) return;
    const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]].map((v) => v / viewport.width);
    const ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]].map((v) => v / viewport.height);
    const upright = Math.abs(m[0]) >= Math.abs(m[1]);
    const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    if (x1 > x0 && y1 > y0) out.push({ x0, y0, x1, y1, across: upright ? width : height, down: upright ? height : width });
  };
  fnArray.forEach((fn, i) => {
    const args = argsArray[i];
    if (fn === OPS.save) stack.push(matrix);
    else if (fn === OPS.restore) matrix = stack.pop() ?? matrix;
    else if (fn === OPS.transform) matrix = by(matrix, args);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(matrix); if (args[0]) matrix = by(matrix, args[0]); }
    else if (fn === OPS.paintFormXObjectEnd || fn === OPS.endAnnotation) matrix = stack.pop() ?? matrix;
    else if (fn === OPS.beginAnnotation) { stack.push(matrix); for (const m of [args[2], args[3]]) if (m) matrix = by(matrix, m); }
    else if (fn === OPS.paintImageXObject) add(args[1], args[2]);
    else if (fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) add(args[0].width, args[0].height);
    else if (fn === OPS.paintImageXObjectRepeat) {
      const { width, height } = page.objs.has(args[0]) ? page.objs.get(args[0]) : {};
      for (let p = 0; p < args[3].length; p += 2) add(width, height, by(matrix, [args[1], 0, 0, args[2], args[3][p], args[3][p + 1]]));
    } else if (fn === OPS.paintInlineImageXObjectGroup) for (const { transform, w, h } of args[1]) add(w, h, by(matrix, transform)); // muitas pequenas, juntas pelo PDF.js
    else if (fn === OPS.paintImageMaskXObjectGroup) for (const { width, height, transform } of args[0]) add(width, height, by(matrix, transform));
    else if (fn === OPS.paintImageMaskXObjectRepeat) {
      const [{ width, height } = {}, a, b, c, d, places] = args;
      for (let p = 0; p < places.length; p += 2) add(width, height, by(matrix, [a, b, c, d, places[p], places[p + 1]]));
    }
  });
  return out;
}

async function draw(key, bytes, index, { maxSide, rotation = 0, images = false }) {
  const doc = await load(key, bytes);
  const page = await doc.getPage(index + 1);
  try {
    const angle = (page.rotate + rotation) % 360;
    const natural = page.getViewport({ scale: 1, rotation: angle });
    const viewport = page.getViewport({ scale: maxSide / Math.max(natural.width, natural.height), rotation: angle });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const before = missed;
    // Anotações com aparência (campo preenchido, carimbo) entram no desenho, como no PDF novo.
    await page.render({ canvasContext: ctx, canvas, viewport, annotationMode: pdfjs.AnnotationMode.ENABLE }).promise;
    canvas.missing = missed > before || await missesImage(page);
    if (images) canvas.images = await imagesOf(page, viewport);
    return canvas;
  } finally {
    page.cleanup();
  }
}

// Caixa de um trecho de texto do PDF.js na página (de 0 a 1, origem no canto superior esquerdo), pelo viewport:
// da linha de base um pouco para baixo até perto do tamanho da letra para cima.
function itemBox(item, viewport) {
  const [, b, c, d, e, f] = item.transform;
  const height = item.height || Math.hypot(c, d);
  if (b || c || item.transform[0] < 0) return tiltedBox(item, viewport, height);
  const corners = [[e, f - height * 0.2], [e + item.width, f + height * 0.8]].map(([x, y]) => viewport.convertToViewportPoint(x, y));
  const xs = corners.map(([x]) => x / viewport.width);
  const ys = corners.map(([, y]) => y / viewport.height);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), ...lineOf(item, viewport) };
}

// Com a página virada, para onde a linha anda nela: stands, de pé; turned, de cabeça para baixo.
function lineOf({ width, transform: [, , , , e, f] }, viewport) {
  const [[ax, ay], [bx, by]] = [viewport.convertToViewportPoint(e, f), viewport.convertToViewportPoint(e + width, f)];
  if (Math.abs(by - ay) > Math.abs(bx - ax)) return { stands: true };
  return bx < ax ? { turned: true } : {};
}

// Trecho inclinado ou de cabeça para baixo (a camada do OCR numa página torta, texto girado de outro PDF): os quatro
// cantos, ao longo da linha de base e na direção do alto das letras, em quad; a caixa é a reta que envolve os quatro. A
// conferência das tarjas usa os cantos (redact.js): a caixa reta de uma linha inclinada inteira passa por cima das
// linhas vizinhas.
function tiltedBox(item, viewport, height) {
  const [a, b, c, d, e, f] = item.transform;
  const along = Math.hypot(a, b) || 1;
  const up = Math.hypot(c, d) || 1;
  const quad = [[0, -0.2], [1, -0.2], [1, 0.8], [0, 0.8]].map(([s, t]) => {
    const [x, y] = viewport.convertToViewportPoint(e + (a / along) * item.width * s + (c / up) * height * t,
      f + (b / along) * item.width * s + (d / up) * height * t);
    return [x / viewport.width, y / viewport.height];
  });
  const xs = quad.map(([x]) => x);
  const ys = quad.map(([, y]) => y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), quad };
}

/**
 * Texto de uma página de um PDF aberto no app, para a busca de dados a tarjar: cada trecho com a caixa (de 0 a 1,
 * com o /Rotate do próprio PDF, sem o giro feito no app) e a família da fonte, para estimar onde fica cada letra.
 * @param {object} key identifica o PDF (o documento do pdf-reader)
 * @returns {Promise<{items: Array<{str: string, x0: number, y0: number, x1: number, y1: number, family: string}>,
 *   width: number, height: number}>}
 */
export function pageTextItems(key, bytes, index, options = {}) {
  startWorker();
  const job = Promise.race([readTextItems(key, bytes, index, options), failed]);
  reading.add(job);
  const done = () => reading.delete(job);
  job.then(done, done);
  return job;
}

async function readTextItems(key, bytes, index, { fonts = false }) {
  const doc = await load(key, bytes);
  const page = await doc.getPage(index + 1);
  try {
    const viewport = page.getViewport({ scale: 1 });
    const { items, styles } = await page.getTextContent();
    if (fonts && items.some((item) => item.str?.trim() && item.fontName && !page.commonObjs.has(item.fontName))) {
      await oneAtATime(() => page.getOperatorList());
    }
    const fontNameOf = (id) => (id && page.commonObjs.has(id) ? page.commonObjs.get(id)?.name ?? '' : '');
    return {
      width: viewport.width,
      height: viewport.height,
      items: items.filter((item) => item.str?.trim()).map((item) => ({
        str: item.str, ...itemBox(item, viewport),
        family: styles[item.fontName]?.fontFamily ?? 'sans-serif',
        ...(fonts ? { font: fontNameOf(item.fontName) } : {}),
      })),
    };
  } finally {
    page.cleanup();
  }
}

/**
 * Texto de páginas de um PDF, lido pelo PDF.js, com a posição como a página aparece na tela (de 0 a 1, origem no
 * canto superior esquerdo, já com o /Rotate): a conferência das tarjas (redact.js). Inclui texto invisível
 * (camada do OCR).
 * Usa um worker só para isso, encerrado no fim: ao fechar um documento, o PDF.js destrói o worker dele, e o das
 * miniaturas não pode ir junto. Esse worker também nasce de um blob, com a política da página.
 * @param {Uint8Array} bytes o PDF gerado pelo app
 * @param {number[]} indices páginas, a partir de 0
 * @returns {Promise<Map<number, Array<{str: string, x0: number, y0: number, x1: number, y1: number}>>>}
 */
export async function pageTexts(bytes, indices) {
  const url = new URL('../vendor/pdfjs/pdf.worker.min.js', import.meta.url).href;
  const entry = URL.createObjectURL(new Blob([`import ${JSON.stringify(url)};`], { type: 'text/javascript' }));
  const port = new Worker(entry, { type: 'module' });
  const broken = new Promise((_, reject) => {
    port.addEventListener('error', (event) => {
      event.preventDefault();
      reject(new Error('O worker do PDF.js não carregou.'));
    }, { once: true });
  });
  broken.catch(() => {});
  const worker = new pdfjs.PDFWorker({ port });
  const task = pdfjs.getDocument({
    data: bytes.slice(), worker, useWasm: false, enableXfa: false, useSystemFonts: true, stopAtErrors: true,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  try {
    const doc = await Promise.race([task.promise, broken]);
    const out = new Map();
    for (const index of indices) {
      const page = await doc.getPage(index + 1);
      try {
        const viewport = page.getViewport({ scale: 1 });
        const { items } = await page.getTextContent();
        out.set(index, items.filter((item) => item.str?.trim()).map((item) => ({ str: item.str, ...itemBox(item, viewport) })));
      } finally {
        page.cleanup();
      }
    }
    return out;
  } finally {
    await task.destroy().catch(() => {});
    worker.destroy();
    port.terminate();
    URL.revokeObjectURL(entry);
  }
}

// Libera a memória de um PDF (a cópia de uma página com valores no formulário, refeita com valores novos).
export function release(key) {
  const promise = documents.get(key);
  if (!promise) return;
  documents.delete(key);
  promise.then((doc) => doc.destroy()).catch(() => {});
}

// Fecha um PDF que não vai ser desenhado de novo, com o que o worker guarda dele (o segundo desenho de pdf-open.js). Só
// depois que o desenho termina.
export async function discard(key) {
  const promise = documents.get(key);
  documents.delete(key);
  await (await promise)?.loadingTask.destroy();
}

// Libera a memória dos PDFs (ao limpar a lista).
export function releaseAll() {
  for (const promise of documents.values()) promise.then((doc) => doc.destroy()).catch(() => {});
  documents.clear();
}
