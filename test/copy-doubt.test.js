// "Copiar texto" e "Procurar dados" na página de PDF que tem texto e sai como imagem porque o app não consegue separar o que
// ela mostra (#59), pelo próprio app.js: o texto copiado vem da leitura da imagem, e a tela cheia avisa.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openPdf } from '../web/js/pdf-reader.js';
import { startApp } from './helpers/app.js';
import { stopRenderer } from './helpers/pdfjs.js';
import { makeRawPdf } from './helpers/pdf.js';
import { pixelsOf } from './helpers/canvas.js';
import { encodeJpeg } from './helpers/jpeg.js';
import { everything } from './helpers/everything.js';
import EN from '../web/js/i18n-en.js';

const READ = 'O texto foi lido da imagem da página e pode faltar alguma parte: confira.';
const UNREAD = 'Não consegui ler o texto desta página pela imagem. Se precisar dele, copie do PDF original.';
const NOTHING = 'Não achei texto impresso nesta página.';
const COPIED = 'Texto copiado (2 palavras). Ele não sai do aparelho.';

let app;
let deps; // o que o app entrega à tela cheia
let viewer;
let words = []; // o que o OCR lê
let clipboard = null;
before(async () => {
  app = await startApp({ swap: {
    'viewer.js': (real) => ({ setupViewer: (given) => { deps = given; return (viewer = real.setupViewer(given)); } }),
    'ocr.js': () => ({ startOcr: async () => ({ workers: 1, recognize: async () => words.map((word) => ({ ...word })), cancel() {}, terminate() {} }), preloadOcr() {}, lowConfidence: () => false }),
  } });
  Object.defineProperty(globalThis.navigator, 'clipboard', { value: { writeText: async (text) => { clipboard = text; } }, configurable: true });
});
after(stopRenderer);

const said = () => app.find('#status').textContent;
async function until(done, what = said) {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 25); });
  assert.ok(done(), what());
}
const word = (text, x0) => ({ text, x0, y0: 0.2, x1: x0 + 0.2, y1: 0.25, baseline: 0.24, size: 0.04, last: x0 > 0.3 });
const SEEN = [word('Texto', 0.1), word('LIDO', 0.4)];

async function open(bytes, type = 'application/pdf') {
  if (deps.step(null, 1)) for (let i = 0; i < 2; i++) await app.find('#clear').fire('click'); // o segundo toque confirma
  app.find('#status').textContent = '';
  app.find('#filter-all').value = 'original';
  app.find('#quality').value = 'light';
  const input = app.find('#file-input');
  input.files = [new File([bytes], type === 'application/pdf' ? 'folha.pdf' : 'foto.jpg', { type })];
  await input.fire('change');
  await until(() => /adicionada|Não consegui/.test(said()));
  assert.match(said(), /adicionada/);
  return deps.step(null, 1).page;
}

const line = (text, y, x = 100) => `BT /F1 12 Tf ${x} ${y} Td (${text}) Tj ET `;
const pdf = (content, { catalog = '', page = '', objects = {} } = {}) => makeRawPdf({
  1: `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`, 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F1 9 0 R >> /Pattern << /P 5 0 R >> /XObject << /I 6 0 R >> /Properties << /C 7 0 R >> >> ${page} >>`,
  4: { data: content },
  5: { dict: '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 640 900] /XStep 640 /YStep 902 /Matrix [0.5 -0.026 -0.026 -0.5 2 800] /Resources << /XObject << /I 6 0 R >> >>', data: 'q 640 0 0 -900 0 900 cm /I Do Q' },
  6: { dict: '/Type /XObject /Subtype /Image /Width 4 /Height 4 /ColorSpace /DeviceGray /BitsPerComponent 8', data: new Uint8Array(16).fill(230) },
  7: '<< /Type /OCG /Name (C) >>', 9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', ...objects,
}).bytes;
const TILED = '/Pattern cs /P scn 0 0 600 800 re f 0 g '; // um fundo de imagem repetido, girado e cortado na borda
const LAYERS = { catalog: '/OCProperties << /OCGs [7 0 R] /D << /OFF [7 0 R] >> >>' };
const sheet = () => pdf(`${TILED}${line('Texto VISIVELUM', 400)}`);
// Um texto visível na mesma linha do oculto: não dá para separar.
const layered = (visible) => pdf(`BT /F1 12 Tf 100 400 Td /OC /C BDC (OCULTO) Tj EMC ${visible} ET`, LAYERS);

/** O que a tela cheia diz depois do botão "Copiar texto". */
async function copy(page) {
  clipboard = null;
  viewer.open(page, 'Página 1 de 1');
  const hint = app.find('#viewer-hint');
  hint.textContent = '';
  await app.find('#viewer-copy').fire('click');
  await until(() => /copiado|Não /.test(hint.textContent), () => hint.textContent);
  return hint.textContent;
}
async function both(page) {
  words = SEEN;
  page.ocr = null;
  const read = await copy(page);
  assert.equal(clipboard, 'Texto LIDO');
  words = [];
  page.ocr = null;
  const unread = await copy(page);
  assert.equal(clipboard, null);
  return [read, unread];
}

test('página com texto sobre um fundo repetido e cortado na borda: o aviso diz que o texto foi lido da imagem', async () => {
  const page = await open(sheet());
  assert.ok(page.doc.clean.doubt.has(0) && page.doc.unreadable.has(0));
  assert.deepEqual(await both(page), [`${COPIED} ${READ}`, UNREAD]);
  assert.equal(EN[READ], 'The text was read from the page image and some of it may be missing: check it.');
  assert.equal(EN[UNREAD], "Couldn't read this page's text from its image. If you need it, copy it from the original PDF.");
});

test('foto, página escaneada e página com tarja ou edição: os avisos não mudam', async () => {
  const picture = { width: 40, height: 60, data: new Uint8ClampedArray(9600).fill(200) };
  assert.deepEqual(await both(await open(encodeJpeg(picture), 'image/jpeg')), [COPIED, NOTHING], 'foto');
  assert.deepEqual(await both(await open(pdf('q 600 0 0 800 0 0 cm /I Do Q'))), [COPIED, NOTHING], 'escaneada');
  const scan = await open(pdf(TILED));
  assert.ok(scan.doc.unreadable.has(0));
  assert.deepEqual(await both(scan), [COPIED, NOTHING], 'escaneada, em dúvida');
  const outside = await open(pdf(`${TILED}${line('FORA', 50)}`, { page: '/CropBox [0 100 600 800]' }));
  assert.ok(outside.doc.unreadable.has(0));
  assert.deepEqual(await both(outside), [COPIED, NOTHING], 'em dúvida, com texto só fora da área visível');
  const covered = await open(sheet());
  await deps.saveRedactions(covered, [{ x0: 0.1, y0: 0.8, x1: 0.3, y1: 0.9 }]);
  assert.deepEqual(await both(covered), ['Texto copiado (2 palavras), sem o que está sob as tarjas. Ele não sai do aparelho.', NOTHING], 'com tarja');
  const edited = await open(sheet());
  edited.edits = [{ type: 'line', x0: 0.1, y0: 0.9, x1: 0.2, y1: 0.9, color: '#000000', width: 0.002 }];
  assert.deepEqual(await both(edited), [COPIED, NOTHING], 'com edição');
});

test('camada que não dá para separar: o aviso é o mesmo com e sem texto fora da camada oculta', async () => {
  for (const visible of ['( VISIVEL) Tj', '( ) Tj']) {
    const page = await open(layered(visible));
    assert.ok(page.doc.layers.doubt.has(0));
    assert.deepEqual(await both(page), [`${COPIED} ${READ}`, NOTHING], visible);
  }
});

test('procurar dados: o CPF sobre um fundo repetido e cortado na borda é achado, e a tarja o cobre', async () => {
  words = [];
  const page = await open(pdf(`${TILED}${line('CPF 529.982.247-25', 400)}`));
  assert.ok(page.doc.unreadable.has(0));
  app.find('#status').textContent = '';
  await app.find('#find-data').fire('click');
  await until(() => /encontrado|Não achei|Não deu/.test(said()));
  assert.match(said(), /^1 dado encontrado/);
  app.find('#find-list').querySelector = () => ({ checked: true });
  await app.find('#find-apply').fire('click');
  assert.equal(page.redactions?.length, 1);
  const [mark] = page.redactions;
  // Os números, em Helvetica 12: de 127 a 212 pontos da esquerda, com a linha de base a 400 do pé da folha.
  assert.ok(mark.x0 * 600 < 127.3 && mark.x1 * 600 > 211.4 && mark.y0 * 800 < 391 && mark.y1 * 800 > 402, JSON.stringify(mark));
  for (const [selector, value] of Object.entries({ '#output-mode': 'single', '#quality': 'light', '#pdf-compress': 'none', '#page-size': 'fit', '#margin': 'none' })) app.find(selector).value = value;
  app.files.length = 0;
  app.find('#status').textContent = '';
  await app.find('#generate').fire('click');
  await until(() => /PDF pronto|não foi gerado|deu errado|Não deu/.test(said()));
  const bytes = new Uint8Array(await app.files[0].arrayBuffer());
  assert.doesNotMatch(await everything(bytes), /529\.982/);
  const doc = await openPdf(bytes);
  const picture = [...doc.entries.keys()].map((num) => doc.object(num)).find((value) => value?.dict?.get('Filter')?.value === 'DCTDecode');
  const { width, height, data: dots } = pixelsOf(picture.data);
  for (let y = Math.ceil(height * mark.y0) + 1; y < height * mark.y1 - 1; y++) for (let x = Math.ceil(width * mark.x0) + 1; x < width * mark.x1 - 1; x++) assert.equal(dots[(y * width + x) * 4], 0, `${x},${y}`);
});

test('aviso do "Copiar texto" no celular: a altura maior da dica entra no toque, fica com o aviso e sai ao trocar de tela', async () => {
  // No celular em pé a dica já reserva as linhas antes do arrasto (#93). A letra tem 14px e a linha, 1.55.
  const css = readFileSync(new URL('../web/css/style.css', import.meta.url), 'utf8');
  const [, mobile] = /@media \(max-width: 599px\) and \(min-height: 481px\) \{([\s\S]*?)\n\}/.exec(css) ?? [];
  const [, normal] = /\.viewer-hint \{ height: ([\d.]+)em; flex: none;/.exec(mobile) ?? [];
  const [, tall] = /\.viewer-hint\.tall \{ height: ([\d.]+)em;/.exec(mobile) ?? [];
  assert.ok(normal * 14 >= 9 + 4 * 14 * 1.55, `Editar e Tarjar: ${normal}`);
  assert.ok(tall * 14 >= 9 + 6 * 14 * 1.55, `Copiar texto: ${tall}`);
  // Deitado, quem rola é a tela cheia. A dica não pode encolher para dar espaço aos botões.
  assert.match(css, /@media \(max-height: 480px\) \{[\s\S]*?\.viewer-hint \{ flex: none; height: auto;/);
  assert.match(css, /^\.viewer-hint \{[^}]* height: 3\.8em; overflow: hidden;/m);
  assert.equal(css.match(/\.viewer-hint\.tall/g).length, 1);
  const hint = app.find('#viewer-hint');
  const names = new Set();
  const { classList } = hint;
  hint.classList = { ...classList, add: (name) => names.add(name), remove: (name) => names.delete(name) };
  try {
    words = SEEN;
    const page = await open(sheet());
    viewer.open(page, 'Página 1 de 1');
    assert.ok(!names.has('tall'), 'ao abrir');
    const seen = [];
    let text = '';
    Object.defineProperty(hint, 'textContent', { configurable: true, get: () => text, set: (value) => { text = value; seen.push([value, names.has('tall')]); } });
    await app.find('#viewer-copy').fire('click');
    await until(() => /copiado/.test(text), () => text);
    const from = seen.findIndex(([value]) => value === 'Copiando o texto…');
    assert.ok(from >= 0 && seen.slice(from).every(([, is]) => is), 'do toque ao aviso, sem mudar no meio');
    viewer.open(page, 'Página 1 de 1');
    assert.ok(!names.has('tall'), 'outra tela');
  } finally {
    Object.defineProperty(hint, 'textContent', { configurable: true, writable: true, value: '' });
    hint.classList = classList;
  }
});
