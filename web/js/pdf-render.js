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

// ---------- A largura de cada trecho ----------
// Quando o documento pede (exact), a largura sai das letras, pelos comandos do desenho.

// Como o PDF.js trata cada caractere.
const CATEGORY = /^(\s)|(\p{Mn})|(\p{Cf})$/u;

/**
 * Cada letra do conteúdo da página, na ordem em que foi escrita: text, onde começa (from) e onde termina (to), na medida da
 * página, axis, para onde a linha anda, com o tamanho da letra, e exact, se a largura do trecho dela sai das letras.
 */
function drawnLetters({ fnArray, argsArray }, page) {
  const { OPS } = pdfjs;
  const [left, bottom, right, top] = page.view;
  const out = [];
  let now = { ctm: [1, 0, 0, 1, 0, 0], text: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lineX: 0, lineY: 0, font: null, size: 0, letter: 0, word: 0, scale: 1, leading: 0, rise: 0 };
  const stack = [];
  const groups = [];
  const line = (x, y) => { now.x = now.lineX += x; now.y = now.lineY += y; };
  const setFont = ([name, size]) => { now.font = page.commonObjs.has(name) ? page.commonObjs.get(name) : null; now.size = size; };
  const show = (glyphs) => {
    if (!now.font || groups.includes(true)) return;
    const vertical = !!now.font.vertical;
    const unit = (now.font.fontMatrix?.[0] ?? 0.001) * now.size;
    const move = (step) => { if (vertical) now.y += step; else now.x += step * now.scale; };
    const matrix = by(now.ctm, now.text);
    const place = () => [matrix[0] * now.x + matrix[2] * (now.y + now.rise) + matrix[4], matrix[1] * now.x + matrix[3] * (now.y + now.rise) + matrix[5]];
    const axis = [matrix[0] * now.size * now.scale, matrix[1] * now.size * now.scale];
    let before = null; // o que veio antes de um ajuste: uma letra lida, uma pulada ou nada
    for (const glyph of glyphs) {
      if (typeof glyph === 'number') {
        if (glyph && before !== 'skipped') move((before ? 0 : now.letter) - (glyph / 1000) * now.size);
        if (glyph) before = null;
        continue;
      }
      const text = glyph.unicode ?? '';
      const [, space, accent, mark] = CATEGORY.exec(text) ?? [];
      before = 'skipped';
      if (mark) continue;
      const advance = accent ? 0 : (vertical ? glyph.vmetric?.[0] ?? -glyph.width : glyph.width) * unit;
      const from = place();
      move(advance);
      if (!space) {
        // O PDF.js pula a letra que está fora da página.
        const [x, y] = from;
        if (!accent && (vertical ? x < left || x > right || y + advance < bottom || y > top : x + advance < left || x > right || y < bottom || y > top)) continue;
        out.push({ text, from, to: place(), axis, scale: Math.abs(now.scale), exact: !vertical && unit * now.scale < 0 });
      }
      before = 'read';
      move(now.letter + (glyph.originalCharCode === 32 ? (vertical ? -now.word : now.word) : 0));
    }
  };
  for (const [i, fn] of fnArray.entries()) {
    const args = argsArray[i];
    if (fn === OPS.beginAnnotation) break; // o texto da página acabou
    if (fn === OPS.save) stack.push({ ...now });
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) now = stack.pop() ?? now;
    else if (fn === OPS.transform) now.ctm = by(now.ctm, args);
    else if (fn === OPS.beginGroup) groups.push(!!args[0]?.smask); // o de uma máscara não é texto da página
    else if (fn === OPS.endGroup) groups.pop();
    else if (fn === OPS.paintFormXObjectBegin) { stack.push({ ...now }); if (args[0]) now.ctm = by(now.ctm, args[0]); }
    else if (fn === OPS.beginText) Object.assign(now, { text: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lineX: 0, lineY: 0 });
    else if (fn === OPS.setTextMatrix) Object.assign(now, { text: args[0], x: 0, y: 0, lineX: 0, lineY: 0 });
    else if (fn === OPS.moveText) line(args[0], args[1]);
    else if (fn === OPS.setLeadingMoveText) { now.leading = args[1]; line(args[0], args[1]); }
    else if (fn === OPS.setLeading) now.leading = -args[0];
    else if (fn === OPS.nextLine) line(0, now.leading);
    else if (fn === OPS.setCharSpacing) now.letter = args[0];
    else if (fn === OPS.setWordSpacing) now.word = args[0];
    else if (fn === OPS.setHScale) now.scale = args[0] / 100;
    else if (fn === OPS.setTextRise) now.rise = args[0];
    else if (fn === OPS.setFont) setFont(args);
    else if (fn === OPS.setGState) for (const [key, value] of args[0]) { if (key === 'Font') setFont(value); }
    else if (fn === OPS.showText) show(args[0]);
  }
  return out;
}

// Os comandos do desenho da página, com as fontes deles já entregues: no navegador, elas chegam depois dos comandos.
async function drawingOf(page) {
  const { OPS } = pdfjs;
  const list = await page.getOperatorList();
  const names = new Set();
  for (const [i, fn] of list.fnArray.entries()) {
    const args = list.argsArray[i];
    if (fn === OPS.setFont) names.add(args[0]);
    else if (fn === OPS.setGState) for (const [key, value] of args[0]) if (key === 'Font') names.add(value[0]);
  }
  const missing = [...names].filter((name) => name && !page.commonObjs.has(name));
  if (missing.length) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, CHECK); });
    await Promise.race([late, Promise.all(missing.map((name) => new Promise((resolve) => { page.commonObjs.get(name, resolve); })))]);
    clearTimeout(timer);
  }
  return list;
}

const AHEAD = 5000; // até onde procurar, nas letras, o começo de um trecho
const NEAR = 0.01; // os comandos do desenho vêm com menos casas
const WORD_CAP = 0.6; // folgas máximas dentro de um trecho, em tamanhos da letra
const CHAR_CAP = 0.102;
const bare = (text) => text.normalize('NFKD').replace(/\s+/g, '');
const sorted = (text) => [...text].sort().join('');
const near = (a, b, far) => Math.abs(a[0] - b[0]) <= far && Math.abs(a[1] - b[1]) <= far;

const toward = ([x, y]) => { const size = Math.hypot(x, y) || 1; return [x / size, y / size]; };

// A largura do trecho nas letras de i até end, ao longo da linha, ou null se ela não é certa.
function widthOf(item, letters, i, end) {
  const { from, axis } = letters[i];
  const size = Math.hypot(...axis);
  if (!size || letters.slice(i, end).some((each) => !near(toward(each.axis), toward(axis), 1e-3))) return null;
  const along = ([x, y]) => Math.abs(((x - from[0]) * axis[0] + (y - from[1]) * axis[1]) / size);
  let width = 0;
  for (let k = i; k < end; k++) width = Math.max(width, along(letters[k].to));
  if (!/^\s|\s$/.test(item.str)) return width;
  // Com espaço na ponta, o trecho vai até a letra seguinte.
  const more = letters[end] ? along(letters[end].from) - width : -1;
  return more >= 0 && more <= (WORD_CAP * size) / letters[end].scale + NEAR ? width + more : null;
}

/**
 * Os trechos do PDF.js com a largura que eles têm na página. O trecho que não bate com as letras, ou que bate com mais de um
 * lugar, fica com a maior largura que poderia ter, e loose: a área dele vale inteira.
 */
function measured(items, letters) {
  const total = (list, of) => list.reduce((sum, each) => sum + bare(of(each)).length, 0);
  if (!letters.some(({ exact }) => exact) && total(letters, (each) => each.text) >= total(items, (each) => each.str ?? '')) return items;
  const narrow = letters.reduce((least, { scale }) => (scale ? Math.min(least, scale) : least), 1);
  let next = 0;
  return items.map((item) => {
    const text = bare(item.str ?? '');
    if (!text) return item;
    const order = sorted(text);
    const axis = item.transform.slice(0, 2);
    const size = Math.hypot(...axis);
    const found = [];
    for (let i = next; i < letters.length && i < next + AHEAD; i++) {
      if (!near(letters[i].from, item.transform.slice(4), NEAR) || !near(letters[i].axis, axis, size * 1e-3)) continue;
      let read = '';
      let end = i;
      while (end < letters.length && read.length < text.length) read += bare(letters[end++].text);
      if (sorted(read) === order) found.push({ i, end });
    }
    if (found.length) {
      next = found[0].end;
      if (!found.some(({ i, end }) => letters.slice(i, end).some(({ exact }) => exact))) return item;
      const widths = found.map(({ i, end }) => widthOf(item, letters, i, end));
      if (!widths.includes(null) && Math.max(...widths) - Math.min(...widths) <= NEAR) return { ...item, width: widths[0] };
    }
    const height = item.height || Math.hypot(item.transform[2], item.transform[3]);
    const most = Math.max(height, size / narrow);
    const spaces = item.str.split(/\s/).length - 1;
    return { ...item, width: item.width + 2 * most * (spaces * WORD_CAP + item.str.length * CHAR_CAP), loose: true };
  });
}

/**
 * Texto de uma página de um PDF aberto no app, para a busca de dados a tarjar: cada trecho com a caixa (de 0 a 1,
 * com o /Rotate do próprio PDF, sem o giro feito no app) e a família da fonte, para estimar onde fica cada letra.
 * @param {object} key identifica o PDF (o documento do pdf-reader)
 * @param {{fonts?: boolean, exact?: boolean}} [options] fonts: com o nome da fonte; exact: confere a largura de cada trecho com
 *   as letras desenhadas, o que pede os comandos do desenho da página
 * @returns {Promise<{items: Array<{str: string, x0: number, y0: number, x1: number, y1: number, family: string, loose?: boolean}>,
 *   width: number, height: number}>} loose: a área do trecho vale inteira
 */
export function pageTextItems(key, bytes, index, options = {}) {
  startWorker();
  const job = Promise.race([readTextItems(key, bytes, index, options), failed]);
  reading.add(job);
  const done = () => reading.delete(job);
  job.then(done, done);
  return job;
}

async function readTextItems(key, bytes, index, { fonts = false, exact = false }) {
  const doc = await load(key, bytes);
  const page = await doc.getPage(index + 1);
  try {
    const viewport = page.getViewport({ scale: 1 });
    const { items: read, styles } = await page.getTextContent();
    const some = read.some((item) => item.str?.trim());
    let items = read;
    if (exact && some) items = measured(read, drawnLetters(await oneAtATime(() => whileAnswering(() => drawingOf(page))), page));
    else if (fonts && read.some((item) => item.str?.trim() && item.fontName && !page.commonObjs.has(item.fontName))) {
      await oneAtATime(() => page.getOperatorList());
    }
    const fontNameOf = (id) => (id && page.commonObjs.has(id) ? page.commonObjs.get(id)?.name ?? '' : '');
    return {
      width: viewport.width,
      height: viewport.height,
      items: items.filter((item) => item.str?.trim()).map((item) => ({
        str: item.str, ...itemBox(item, viewport),
        family: styles[item.fontName]?.fontFamily ?? 'sans-serif',
        ...(item.loose ? { loose: true } : {}),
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
