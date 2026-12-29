// O texto pesquisável (OCR) numa página com tarja: o PDF sai, sem o que foi tapado e com as outras palavras, e a conferência
// continua recusando o que ficar sob a tarja. Também a altura da dica da tela cheia. Pelo próprio app.js, do arquivo aberto ao PDF.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';
import { stopRenderer } from './helpers/pdfjs.js';
import { blankPage, jpegOf, makeCanvas } from './helpers/canvas.js';
import { encodeJpeg } from './helpers/jpeg.js';
import { makeRawPdf } from './helpers/pdf.js';
import * as redact from '../web/js/redact.js';
import * as layer from '../web/js/ocr-layer.js';
import { storeImage } from '../web/js/edit-media.js';
import { buildPdf } from '../web/js/pdf.js';

const [W, H] = [1240, 1754];
const HIDDEN = '482913';
let app;
let deps;
let viewer;
let extra = []; // palavras a mais na camada de texto do PDF
before(async () => {
  app = await startApp({ swap: {
    'viewer.js': (real) => ({ setupViewer: (given) => { deps = given; return (viewer = real.setupViewer(given)); } }),
    'ocr.js': () => ({ startOcr: async () => ({ workers: 1, recognize: async () => read(), cancel() {}, terminate() {} }), preloadOcr() {}, lowConfidence: () => false }),
    'imaging.js': (real) => ({ renderPageAsync: async (...args) => real.renderPage(...args) }), // o filtro sem o Web Worker dele
    'pdf.js': (real) => ({ buildPdf: (pages, ...rest) => real.buildPdf(pages.map((page) => (extra.length ? { ...page, ocr: [...page.ocr ?? [], ...extra] } : page)), ...rest) }),
  } });
});
after(stopRenderer);

// O que o OCR lê na folha: [palavra, x0, x1, y0, y1], a linha de base e o tamanho da letra de cada linha, em pixels.
const LINES = [
  [592, 25, ['Linha', 103, 176, 567, 592], ['de', 186, 222, 567, 592], ['cima', 231, 296, 569, 592], ['com', 306, 366, 574, 592], ['te', 376, 401, 570, 592], ['vizinha', 466, 527, 569, 573], ['1234', 576, 629, 569, 592]],
  [632, 31, ['Codigo', 101, 206, 607, 638], ['do', 215, 252, 607, 632], ['cliente:', 261, 361, 607, 632], [HIDDEN, 430, 545, 607, 632]],
  [672, 25, ['Linha', 103, 176, 647, 672], ['de', 186, 222, 647, 672], ['baixo', 232, 306, 647, 672], ['com', 315, 375, 654, 672], ['te', 385, 411, 650, 672], ['5678', 566, 638, 649, 672]],
  [1532, 31, ['Outra', 101, 177, 1509, 1532], ['parte', 188, 260, 1510, 1538]],
];
const read = () => LINES.flatMap(([baseline, size, ...line]) => line.map(([text, x0, x1, y0, y1], i) => ({
  text, x0: x0 / W, x1: x1 / W, y0: y0 / H, y1: y1 / H, baseline: baseline / H, size: size / H, last: i === line.length - 1, confidence: 90, angle: 0,
})));
const KEPT = 'Linha de cima com te 1234 Codigo do cliente: Linha de baixo com 5678 Outra parte';
const BAR = { x0: 427.5 / W, x1: 547.5 / W, y0: 603.5 / H, y1: 636.5 / H, color: 'black' };

// A folha: as três linhas próximas e uma longe.
let sheet = null;
function drawnSheet() {
  if (sheet) return sheet;
  const { canvas, ctx } = blankPage({ width: W, height: H }, 1);
  ctx.fillStyle = '#141418';
  ctx.font = '32px Helvetica';
  for (const [text, x, y] of [['Linha de cima com texto 1234', 100, 592], ['Codigo do cliente:', 100, 632], [HIDDEN, 430, 632], ['Linha de baixo com texto 5678', 100, 672], ['Outra parte', 100, 1532]]) ctx.fillText(text, x, y);
  return (sheet = canvas);
}
const FILES = {
  foto: () => new File([jpegOf(drawnSheet())], 'folha.jpg', { type: 'image/jpeg' }),
  'página de PDF digitalizado': () => {
    const { data } = drawnSheet();
    const gray = Buffer.alloc(W * H);
    for (let i = 0; i < gray.length; i++) gray[i] = data[i * 4];
    return new File([makeRawPdf({
      1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /XObject << /I 5 0 R >> >> >>',
      4: { data: 'q 595 0 0 842 0 0 cm /I Do Q' }, 5: { dict: `/Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceGray /BitsPerComponent 8`, data: gray },
    }).bytes], 'folha.pdf', { type: 'application/pdf' });
  },
};

const said = () => app.find('#status').textContent;
async function until(done) {
  for (let i = 0; i < 1600 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 25); });
  assert.ok(done(), said());
}
async function open(kind, filter = 'original') {
  extra = [];
  if (deps.step(null, 1)) for (let i = 0; i < 2; i++) await app.find('#clear').fire('click');
  for (const [id, value] of Object.entries({ '#filter-all': filter, '#page-size': 'a4', '#margin': 'small', '#quality': 'balanced', '#pdf-compress': 'none', '#output-mode': 'single' })) app.find(id).value = value;
  app.find('#ocr').checked = true;
  app.find('#status').textContent = '';
  const input = app.find('#file-input');
  input.files = [FILES[kind]()];
  await input.fire('change');
  await until(() => /adicionada/.test(said()));
  return deps.step(null, 1).page;
}
async function generate() {
  app.files.length = 0;
  app.find('#status').textContent = '';
  await app.find('#generate').fire('click');
  await until(() => /PDF pronto|não foi gerado|deu errado|Não deu/.test(said()));
  return app.files.length ? new Uint8Array(await app.files[0].arrayBuffer()) : null;
}
const texts = async (bytes) => {
  const { pageTexts } = await import('../web/js/pdf-render.js');
  return (await pageTexts(bytes, [0])).get(0).map(({ str }) => str).join(' ').replace(/\s+/g, ' ').trim();
};
const stamp = () => {
  const picture = makeCanvas(40, 40);
  Object.assign(picture.getContext('2d'), { fillStyle: '#2255aa' });
  picture.getContext('2d').fillRect(0, 0, 40, 40);
  storeImage('azul', { kind: 'jpeg', width: 40, height: 40, data: encodeJpeg(picture), picture });
  return { type: 'image', x0: 0.07, y0: 0.83, x1: 0.26, y1: 0.89, image: 'azul', order: 5000 };
};

for (const kind of Object.keys(FILES)) {
  for (const filter of ['document', 'original']) {
    test(`${kind}, filtro ${filter}, OCR e tarja entre linhas próximas: o PDF sai com o resto do texto`, async () => {
      const page = await open(kind, filter);
      await deps.saveRedactions(page, [{ ...BAR }]);
      const bytes = await generate();
      assert.ok(bytes, said());
      assert.equal(await texts(bytes), KEPT);
      // O texto copiado não passa pelo PDF: tem tudo o que se lê fora da tarja.
      assert.match(await deps.copyText(page, { signal: new AbortController().signal, progress() {} }), /com te\s+vizinha\s+1234\n/);
    });
  }
  test(`${kind}, OCR, tarja entre linhas próximas e uma imagem opaca em outro lugar: o PDF sai com o resto do texto`, async () => {
    const page = await open(kind);
    await deps.saveRedactions(page, [{ ...BAR }]);
    await deps.saveEdits(page, [stamp()]);
    const bytes = await generate();
    assert.ok(bytes, said());
    assert.equal(await texts(bytes), KEPT.replace(' Outra parte', ''));
  });
  test(`${kind}, OCR: com texto sob a tarja no PDF montado, ele não sai`, async () => {
    const page = await open(kind);
    await deps.saveRedactions(page, [{ ...BAR }]);
    extra = read().filter(({ text }) => text === HIDDEN);
    assert.equal(await generate(), null);
    assert.match(said(), /A conferência achou texto sob uma tarja na página 1: o PDF não foi gerado/);
  });
}

test('camada do OCR: o lugar das palavras e as que ficam, em folhas variadas', async () => {
  const { pageTexts } = await import('../web/js/pdf-render.js');
  let seed = 7;
  const random = (a, b) => a + (b - a) * ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const jpeg = jpegOf(makeCanvas(30, 40));
  const box = { x: 24, y: 40, w: 540, h: 763.8 };
  const size = { width: 595.28, height: 841.89 };
  const onPage = ({ x0, y0, x1, y1 }) => ({ x0: (box.x + x0 * box.w) / size.width, x1: (box.x + x1 * box.w) / size.width, y0: (size.height - box.y - box.h + y0 * box.h) / size.height, y1: (size.height - box.y - box.h + y1 * box.h) / size.height });
  const placed = (words) => layer.layerBoxes(words, box, size);
  const sheets = Array.from({ length: 80 }, (_, n) => {
    const letter = random(18, 60);
    const angle = n % 8 === 7 ? random(0.03, 0.2) : 0;
    const step = letter * random(1.05, 1.7);
    const tall = letter * random(0.85, 1.45);
    const words = [];
    for (let line = 0; line < 5; line++) {
      const base = 400 + line * step;
      for (let x = random(80, 140), i = 0; x < 1000; i++) {
        const text = 'abcdefghi'.slice(0, Math.ceil(random(0, 9)));
        const wide = text.length * letter * random(0.42, 0.58);
        const at = { x0: x / W, x1: (x + wide) / W, y0: (base - letter * random(0.1, 0.75)) / H, y1: base / H, baseline: (base + random(-1, 1)) / H };
        x += wide + letter * random(0.2, 0.4);
        words.push({ text, ...at, size: tall / H, last: x >= 1000, angle, ...(angle ? { straight: at } : {}) });
      }
    }
    const from = random(200, 800);
    const bar = { x0: from / W, x1: (from + random(60, 200)) / W, y0: (400 + 1.05 * step) / H, y1: (400 + 2.55 * step) / H };
    const before = redact.filterWords(words, [bar]);
    return { before, after: redact.writableWords(before, placed, [onPage(bar)]), bar: onPage(bar) };
  });
  const accused = async (lists) => {
    const found = await pageTexts(buildPdf(lists.map(([, ocr]) => ({ ...size, jpeg, box, ocr }))), lists.map((_, i) => i));
    return lists.map(([{ bar }], i) => redact.textUnderRedactions(found.get(i) ?? [], [bar]).length > 0);
  };
  const first = await accused(sheets.map((each) => [each, each.before]));
  assert.ok(first.filter(Boolean).length > 10);
  assert.ok((await accused(sheets.map((each) => [each, each.after]))).every((is) => !is), 'nada sob a tarja');
  sheets.forEach(({ before, after }, i) => assert.equal(after === before, !first[i], `folha ${i}`));
  // Cada uma que saiu, de volta sozinha, faria a conferência recusar.
  const back = sheets.flatMap((each) => {
    const same = (a, b) => a.x0 === b.x0 && a.y0 === b.y0;
    const gone = each.before.filter((word) => !each.after.some((other) => same(word, other)));
    return gone.map((word) => {
      const list = each.before.filter((other) => other === word || !gone.includes(other));
      return [each, list.map((other) => { const next = each.before[each.before.indexOf(other) + 1]; return next && !list.includes(next) ? { ...other, last: true } : other; })];
    });
  });
  assert.ok((await accused(back)).every(Boolean));
});

test('tela cheia: a dica abre com a altura do aviso inteiro e não muda enquanto a página está à vista', async () => {
  const page = await open('foto');
  const note = await deps.saveRedactions(page, [{ ...BAR }]);
  assert.match(note, /^Para proteger o que você escondeu/);
  const hint = app.find('#viewer-hint');
  const heights = [];
  let text = '';
  // 45 letras por linha, como em 360 pixels de largura; a altura fixa é de duas linhas.
  const needed = () => 8 + Math.ceil(text.length / 45) * 22;
  const height = () => Math.max(52, Number.parseFloat(hint.style.minHeight) - 1 || 0);
  const before = Object.getOwnPropertyDescriptor(hint, 'textContent');
  Object.defineProperties(hint, {
    textContent: { configurable: true, get: () => text, set: (value) => { text = value; heights.push(height()); } },
    scrollHeight: { configurable: true, get: () => Math.max(needed(), height()) }, clientHeight: { configurable: true, get: height }, offsetHeight: { configurable: true, get: () => height() + 1 },
  });
  try {
    viewer.open(page, 'Página 1 de 1');
    const opened = height();
    const from = heights.length;
    await until(() => /^Para proteger/.test(text));
    assert.ok(hint.scrollHeight <= hint.clientHeight, `${hint.scrollHeight} em ${hint.clientHeight}`);
    assert.ok([...heights.slice(from), height()].every((each) => each === opened), 'a mesma altura do começo ao fim');
    await deps.saveRedactions(page, []);
    viewer.open(page, 'Página 1 de 1');
    assert.equal(height(), 52, 'sem nada escondido, a de sempre');
  } finally {
    Object.defineProperty(hint, 'textContent', before);
    for (const name of ['scrollHeight', 'clientHeight', 'offsetHeight']) delete hint[name];
  }
});
