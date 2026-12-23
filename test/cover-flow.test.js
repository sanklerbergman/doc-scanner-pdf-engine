// O que uma edição do Editar tapou não vai para o arquivo (#54): cada exemplo da issue, em página de PDF com texto, PDF
// escaneado, foto e Word, do arquivo aberto ao PDF pronto, pelo próprio app.js. O texto a tapar é vermelho: além de
// procurar as letras em todas as partes do arquivo, o teste conta os pontos vermelhos de cada imagem dele.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openPdf, PdfStream } from '../web/js/pdf-reader.js';
import { inflateWhole } from '../web/js/pdf-usage.js';
import { inkFromStrokes } from '../web/js/edit-shapes.js';
import { storeImage, rubricFromStrokes } from '../web/js/edit-media.js';
import { textEdit } from '../web/js/edit-text.js';
import { lineFromDrag, watermarkEdit } from '../web/js/edit-marks.js';
import { startApp } from './helpers/app.js';
import { stopRenderer } from './helpers/pdfjs.js';
import { makeRawPdf } from './helpers/pdf.js';
import { makeDocx, p, drawing } from './helpers/docx.js';
import { makeCanvas, blankPage, jpegOf, pixelsOf } from './helpers/canvas.js';

const PAGE = { width: 300, height: 400 };
const SECRET = 'SEGREDO77';
const OPEN = 'VISIVEL55';
const RED = [220, 0, 0];

let app;
let deps; // o que o app entrega à tela cheia: as mesmas funções que o Editar chama
let extra = null; // as edições de "em todas as páginas"
let broken = false; // o app erra de propósito: o que foi tapado segue para o arquivo
before(async () => {
  app = await startApp({ swap: {
    'viewer.js': (real) => ({ setupViewer: (given) => { deps = given; return real.setupViewer(given); } }),
    'all-pages.js': (real) => ({ setupAllPages: (...args) => ({ ...real.setupAllPages(...args), produce: (context) => extra?.(context) ?? [] }) }),
    'page-cover.js': (real) => ({ coveredLayout: (layout, ...rest) => (broken ? { items: layout.items, images: [] } : real.coveredLayout(layout, ...rest)) }),
    'pdf.js': (real) => ({ buildPdf: (pages, ...rest) => real.buildPdf(broken ? pages.map((page) => (page.fused ? { ...page, ocr: LEFTOVER } : page)) : pages, ...rest) }),
    'ocr.js': () => ({ startOcr: async () => ({ workers: 1, recognize: async (canvas) => readCanvas(canvas), cancel() {}, terminate() {} }), preloadOcr() {}, lowConfidence: () => false }),
  } });
});
after(stopRenderer);

// O OCR dos testes: acha as duas palavras onde ainda há letra da cor delas.
function readCanvas({ width, height, data }) {
  const box = (test) => {
    let [x0, y0, x1, y1, n] = [width, height, 0, 0, 0];
    for (let y = 0, q = 0; y < height; y++) for (let x = 0; x < width; x++, q += 4) {
      if (!test(data[q], data[q + 1], data[q + 2], y / height)) continue;
      n++; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
    }
    return n > 8 ? { x0: x0 / width, y0: y0 / height, x1: x1 / width, y1: y1 / height, baseline: y1 / height, size: (y1 - y0) / height / 0.72, last: true } : null;
  };
  const words = [[SECRET, isRed], [OPEN, (r, g, b, y) => y > 0.7 && r < 90 && g < 90 && b < 90]];
  return words.flatMap(([text, test]) => { const at = box(test); return at ? [{ text, ...at }] : []; });
}
const LEFTOVER = [{ text: SECRET, x0: 0.14, y0: 0.2, x1: 0.5, y1: 0.26, baseline: 0.25, size: 0.05, last: true }];
const isRed = (r, g, b) => r > 150 && g < 90 && b < 90;

const said = () => app.find('#status').textContent;
async function until(done, what) {
  for (let i = 0; i < 800 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 25); });
  assert.ok(done(), `${what}: ${said()}`);
}

// ---------- As páginas ----------
// "SEGREDO77" em vermelho a 100 pontos do alto e "VISIVEL55" em preto a 330, na mesma posição em todas.
const TEXTS = [[SECRET, 40, 100, RED], [OPEN, 40, 330, [0, 0, 0]]];
// Com form, também a linha de preencher, a 200, e um quadradinho de 12 pontos, de 239 a 251.
const FIELD = 'Nome: ____________________';
function scan(form = false) {
  const { canvas, ctx } = blankPage(PAGE, 3);
  ctx.font = '20px Helvetica';
  for (const [text, x, y, color] of TEXTS) { ctx.fillStyle = `rgb(${color.join(' ')})`; ctx.fillText(text, x, y); }
  if (form) {
    ctx.fillStyle = '#000000';
    ctx.font = '12px Helvetica';
    ctx.fillText(FIELD, 40, 200);
    for (const side of [[40, 239, 12, 1], [40, 250, 12, 1], [40, 239, 1, 12], [51, 239, 1, 12]]) ctx.fillRect(...side);
  }
  return canvas;
}
// Folhas de um PDF que dividem uma imagem ou um bloco: o texto vermelho está só na parte que a primeira mostra.
function sharedPdf(form) {
  const pageOf = (content) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents ${content} 0 R /Resources << /XObject << /X 8 0 R >> >> >>`;
  const at = (y) => ({ data: form ? `q 1 0 0 1 0 ${y} cm /X Do Q` : `q 300 0 0 400 0 ${y} cm /X Do Q` });
  const canvas = scan();
  return makeRawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>', 3: pageOf(5), 4: pageOf(6), 5: at(0), 6: at(250),
    8: form ? { dict: '/Type /XObject /Subtype /Form /BBox [0 0 300 400] /Resources << /Font << /F 9 0 R >> >>', data: drawnText() }
      : { dict: `/Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8`, data: rgbOf(canvas) },
    9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  }).bytes;
}
const rgbOf = ({ width, height, data }) => { const out = Buffer.alloc(width * height * 3); for (let i = 0; i < width * height; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = data[i * 4 + c]; return out; };
const drawnText = () => TEXTS.map(([str, x, y, c]) => `BT ${c.map((v) => v / 255).join(' ')} rg /F 20 Tf ${x} ${PAGE.height - y} Td (${str}) Tj ET`).join('\n');
function pdfOf(kind, { rotate = 0, form = false } = {}) {
  const canvas = kind === 'scan' ? scan(form) : null;
  const rgb = canvas && rgbOf(canvas);
  const text = drawnText() + (form ? `\nBT 0 g /F 12 Tf 40 ${PAGE.height - 200} Td (${FIELD}) Tj ET 0 G 1 w 40.5 149.5 11 11 re S` : '');
  return makeRawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Rotate ${rotate} /Contents 5 0 R /Resources << ${canvas ? '/XObject << /Im 8 0 R >>' : '/Font << /F 9 0 R >>'} >> >>`,
    5: { data: canvas ? 'q 300 0 0 400 0 0 cm /Im Do Q' : text },
    ...(canvas ? { 8: { dict: `/Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8`, data: rgb } }
      : { 9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>' }),
  }).bytes;
}
const SHEET = '<w:sectPr><w:pgSz w:w="6000" w:h="8000"/><w:pgMar w:top="1640" w:bottom="400" w:left="800" w:right="400" w:header="0" w:footer="0"/></w:sectPr>';
const FILES = {
  pdf: () => new File([pdfOf('text')], 'a.pdf', { type: 'application/pdf' }),
  scan: () => new File([pdfOf('scan')], 'b.pdf', { type: 'application/pdf' }),
  'pdf girado': () => new File([pdfOf('text', { rotate: 90 })], 'e.pdf', { type: 'application/pdf' }),
  'imagem dividida': () => new File([sharedPdf(false)], 'f.pdf', { type: 'application/pdf' }),
  'bloco dividido': () => new File([sharedPdf(true)], 'g.pdf', { type: 'application/pdf' }),
  'pdf com campo': () => new File([pdfOf('text', { form: true })], 'h.pdf', { type: 'application/pdf' }),
  'scan com campo': () => new File([pdfOf('scan', { form: true })], 'i.pdf', { type: 'application/pdf' }),
  'photo com campo': () => new File([jpegOf(scan(true))], 'j.jpg', { type: 'image/jpeg' }),
  'word com campo': () => new File([makeDocx({ body: `${p(FIELD, { rPr: '<w:sz w:val="24"/>' })}${p(OPEN)}${SHEET}` })], 'k.docx'),
  'word com imagem': () => {
    const picture = makeCanvas(160, 80);
    const ctx = picture.getContext('2d');
    ctx.fillStyle = `rgb(${RED.join(' ')})`; ctx.fillRect(0, 0, 80, 80);
    ctx.fillStyle = '#00aa00'; ctx.fillRect(80, 0, 80, 80);
    return new File([makeDocx({ body: `<w:p>${drawing('rIdFoto', 160, 80)}</w:p>${p(OPEN)}${SHEET}`, rels: [['rIdFoto', 'image', 'media/foto.jpg']], extra: { 'word/media/foto.jpg': jpegOf(picture) } })], 'l.docx');
  },
  photo: () => new File([jpegOf(scan())], 'c.jpg', { type: 'image/jpeg' }),
  word: () => new File([makeDocx({ body: `${p(SECRET, { rPr: '<w:color w:val="DC0000"/><w:sz w:val="40"/>' })}${p('', { pPr: '<w:spacing w:before="4000"/>' })}${p(OPEN, { rPr: '<w:sz w:val="40"/>' })}${SHEET}` })], 'd.docx'),
};
async function open(kind, count = 1) {
  extra = null;
  broken = false;
  for (let i = 0; i < 2 && deps.step(null, 1); i++) await app.find('#clear').fire('click'); // o segundo toque confirma
  for (const [id, value] of Object.entries({ '#filter-all': 'original', '#page-size': 'fit', '#margin': 'none', '#quality': 'light', '#pdf-compress': 'none', '#output-mode': 'single', '#ranges': '' })) app.find(id).value = value;
  for (const id of ['#ocr', '#pdfa', '#protect']) app.find(id).checked = false;
  assert.equal(deps.step(null, 1), null, 'lista vazia');
  app.find('#status').textContent = '';
  const input = app.find('#file-input');
  input.files = [FILES[kind]()];
  await input.fire('change');
  await until(() => /adicionada/.test(said()), kind);
  const { page } = deps.step(null, 1);
  assert.equal(deps.step(null, count + 1), null, 'nenhuma página a mais');
  return page;
}
/** Mais um arquivo na lista. */
async function add(kind) {
  app.find('#status').textContent = '';
  const input = app.find('#file-input');
  input.files = [FILES[kind]()];
  await input.fire('change');
  await until(() => /adicionada/.test(said()), kind);
}
async function generate(choice = {}) {
  for (const [id, value] of Object.entries(choice)) app.find(id)[typeof value === 'boolean' ? 'checked' : 'value'] = value;
  app.files.length = 0;
  app.find('#status').textContent = '';
  await app.find('#generate').fire('click');
  await until(() => /PDFs? prontos?|não foi gerado|deu errado|Não deu/.test(said()), 'gerar');
  assert.ok(app.files.length, said());
  const files = await Promise.all(app.files.map(async (file) => new Uint8Array(await file.arrayBuffer())));
  return files.length > 1 ? files : files[0];
}

/** Tudo o que há no arquivo: as partes descomprimidas, juntas, e os pontos vermelhos das imagens. */
async function contents(bytes, password = null) {
  const doc = await openPdf(bytes, { password });
  let text = Buffer.from(bytes).toString('latin1');
  let red = 0;
  let green = 0;
  let images = 0;
  for (const num of doc.entries.keys()) {
    const value = doc.object(num);
    if (!(value instanceof PdfStream)) { text += ` ${JSON.stringify(value, (_, v) => (v instanceof Map ? [...v] : v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v)) ?? ''}`; continue; }
    const filter = value.dict.get('Filter')?.value;
    const data = filter === 'FlateDecode' ? await inflateWhole(value.data, 1e8) : value.data;
    text += Buffer.from(data).toString('latin1');
    if (value.dict.get('Subtype')?.value !== 'Image') continue;
    images++;
    const rgba = filter === 'DCTDecode' ? pixelsOf(data).data : null;
    if (rgba) for (let q = 0; q < rgba.length; q += 4) green += rgba[q] < 90 && rgba[q + 1] > 130 && rgba[q + 2] < 90;
    if (rgba) for (let q = 0; q < rgba.length; q += 4) red += isRed(rgba[q], rgba[q + 1], rgba[q + 2]);
    else for (let q = 0; q + 2 < data.length; q += 3) red += isRed(data[q], data[q + 1], data[q + 2]);
  }
  const has = (word) => [word, Buffer.from(word).toString('hex'), Buffer.from(word, 'utf16le').swap16().toString('latin1'), Buffer.from(word, 'utf16le').swap16().toString('hex')]
    .some((form) => text.toLowerCase().includes(form.toLowerCase()));
  return { has, red, green, images, jpeg: text.includes('/DCTDecode') };
}

// ---------- As edições ----------
const box = (x0, y0, x1, y1) => ({ x0: x0 / 300, y0: y0 / 400, x1: x1 / 300, y1: y1 / 400 });
let order = 1000;
const opaque = (...at) => {
  const picture = makeCanvas(40, 40); // uma por teste: o app devolve a memória da que não usa mais
  Object.assign(picture.getContext('2d'), { fillStyle: '#2255aa' });
  picture.getContext('2d').fillRect(0, 0, 40, 40);
  storeImage('azul', { kind: 'jpeg', width: 40, height: 40, data: jpegOf(picture), picture });
  return { type: 'image', ...box(...at), image: 'azul', order: order++ };
};
const ink = (strokes, width) => ({ ...inkFromStrokes(strokes.map((s) => s.map(([x, y]) => [x / 300, y / 400])), { color: '#1d4ed8', width }, PAGE), order: order++ });
const words = (text, size, x, y) => {
  const edit = textEdit({ text, size }, [0.5, 0.5], PAGE);
  return { ...edit, x0: x / 300, y0: y / 400, x1: x / 300 + edit.x1 - edit.x0, y1: y / 400 + edit.y1 - edit.y0, order: order++ };
};
// thick: na foto a folha tem 595 pontos de largura, o dobro das outras páginas.
const COVER = {
  'imagem opaca': () => [opaque(34, 78, 170, 108)],
  'desenho grosso em várias passadas': (thick = 1) => [ink(Array.from({ length: 15 }, (_, i) => [[34, 80 + i * 2], [172, 80 + i * 2]]), 4 * thick)],
  'retângulos repetidos': (thick = 1) => Array.from({ length: 9 }, (_, i) => ({ type: 'rect', ...box(34 + i * 1.8, 78 + i * 1.8, 175 - i * 1.8, 110 - i * 1.8), color: '#000000', width: 2 * thick, order: order++ })),
};
const KEEP = {
  'numeração e rubrica em margem vazia': () => [words('1 de 7', 10, 250, 376), { type: 'rubric', ...box(20, 350, 76, 375), rubric: rubricFromStrokes([[[0.1, 0.5], [0.3, 0.1], [0.5, 0.9], [0.9, 0.4]]], { color: '#1d4ed8', width: 2 }, { width: 200, height: 90 }, 1), order: order++ }],
  'rubrica de traço fino que cruza o nome': () => [ink([[[34, 104], [60, 76], [80, 108], [110, 74], [140, 106]]], 1.5)],
  'riscado, sublinhado, marca-texto e marca d\'água': () => [
    { ...lineFromDrag('strike', [36 / 300, 93 / 400], [165 / 300, 93 / 400], { color: '#1d4ed8', width: 2 }, PAGE), order: order++ },
    { ...lineFromDrag('underline', [36 / 300, 104 / 400], [165 / 300, 104 / 400], { color: '#1d4ed8', width: 2 }, PAGE), order: order++ },
    { type: 'highlight', ...box(36, 80, 165, 106), tint: '#33cc66', order: order++ }, { ...watermarkEdit('CÓPIA'), order: order++ },
  ],
};
const NOTE = { pdf: /sair como imagem/, scan: /sair como imagem/, photo: /^O que você tapou sai do PDF\.$/, word: /^O que você tapou sai do PDF\.$/ };

for (const kind of ['pdf', 'scan', 'photo', 'word']) {
  test(`${kind}: a busca acha o texto no arquivo sem edição`, async () => {
    await open(kind);
    const file = await contents(await generate());
    assert.ok(kind === 'pdf' || kind === 'word' ? file.has(SECRET) : file.red > 100, `vermelho: ${file.red}`);
  });
  for (const [name, edits] of Object.entries(COVER)) {
    test(`${kind}: ${name}: o que ficou embaixo não está no arquivo`, async () => {
      const page = await open(kind);
      assert.match(await deps.saveEdits(page, edits(kind === 'photo' ? 2 : 1)), NOTE[kind]);
      const file = await contents(await generate());
      assert.ok(!file.has(SECRET), 'texto');
      assert.equal(file.red, 0, 'pontos vermelhos');
      if (kind === 'word') assert.ok(file.has(OPEN), 'o resto continua como texto');
      else assert.ok(file.jpeg && !file.has(OPEN), 'a página é uma imagem');
      assert.match(said(), kind === 'pdf' || kind === 'scan' ? /Ainda não garantimos/ : /Conferido: nada sob as tarjas nem sob o que você tapou/);
    });
  }
  test(`${kind}: texto do Editar em cima do outro: o antigo não sai ao copiar nem extrair`, async () => {
    const page = await open(kind);
    assert.match(await deps.saveEdits(page, [words('NOVO 1234', 20, 38, 80)]), NOTE[kind]);
    const file = await contents(await generate());
    assert.ok(!file.has(SECRET));
    if (kind === 'word') assert.ok(file.has(OPEN));
  });
  for (const [name, edits] of Object.entries(KEEP)) {
    test(`${kind}: ${name}: nada muda na página`, async () => {
      const page = await open(kind);
      assert.equal(await deps.saveEdits(page, edits()), '');
      const file = await contents(await generate());
      if (kind === 'pdf' || kind === 'word') assert.ok(file.has(SECRET) && file.has(OPEN) && !file.jpeg, 'texto selecionável');
      else assert.ok(file.red > 100);
      assert.doesNotMatch(said(), /Ainda não garantimos|Conferido/);
    });
  }
  test(`${kind}: "Rascunho" e uma imagem opaca por cima: ele não está no arquivo`, async () => {
    const page = await open(kind);
    assert.match(await deps.saveEdits(page, [words('RASCUNHO', 16, 60, 200), opaque(50, 190, 170, 230)]), NOTE[kind]);
    const file = await contents(await generate());
    assert.ok(!file.has('RASCUNHO'));
    if (kind === 'word') assert.ok(file.has(SECRET) && file.has(OPEN), 'o texto do Word continua');
  });
  test(`${kind}: tarja num trecho e imagem opaca em outro`, async () => {
    const page = await open(kind);
    await deps.saveRedactions(page, [{ ...box(34, 308, 170, 340), color: 'black' }]);
    await deps.saveEdits(page, COVER['imagem opaca']());
    const file = await contents(await generate());
    assert.ok(!file.has(SECRET) && !file.has(OPEN));
    assert.equal(file.red, 0);
  });
}

// ---------- Preencher: a linha e o quadradinho ----------
const FILL = {
  'texto na linha de preencher': () => [words('Maria da Silva', 12, 78, 186)],
  '✓ dentro do quadradinho': () => [{ type: 'check', ...box(41, 240, 51, 250), color: '#1d4ed8', order: order++ }],
};
for (const kind of ['pdf', 'scan', 'photo', 'word']) {
  for (const [name, edits] of Object.entries(FILL).slice(0, kind === 'word' ? 1 : 2)) {
    test(`${kind}: ${name}: nada muda na página`, async () => {
      const page = await open(`${kind} com campo`);
      const line = kind === 'word' ? edits().map((edit) => ({ ...edit, y0: edit.y0 - 107 / 400, y1: edit.y1 - 107 / 400 })) : edits();
      assert.equal(await deps.saveEdits(page, line), '');
      const file = await contents(await generate());
      if (kind === 'pdf') assert.ok(file.has(SECRET) && file.has('Nome: ____') && !file.jpeg, 'texto selecionável');
      if (kind === 'word') assert.ok(file.has('Nome:') && file.has('____') && !file.jpeg, 'texto selecionável');
      assert.doesNotMatch(said(), /Ainda não garantimos|Conferido/);
    });
  }
}

// ---------- Imagem dentro do Word ----------
for (const turn of [0, 90]) {
  test(`Word com imagem, giro ${turn}: só a parte tapada sai dela`, async () => {
    const page = await open('word com imagem');
    const original = await contents(await generate());
    assert.ok(original.red > 100 && original.green > 100, 'as duas metades');
    page.rotation = turn;
    const at = page.layout.items.find((item) => item.type === 'image');
    const edit = opaque(at.x - 2, at.y - 2, at.x + 81, at.y + at.h + 2);
    await deps.saveEdits(page, [turn ? turned(edit) : edit]);
    const file = await contents(await generate());
    assert.equal(file.red, 0);
    assert.ok(file.green > 100 && file.has(OPEN), 'o resto fica');
  });
}
test('Word: o texto do Editar tapado por uma imagem, com uma tarja ao lado: some ele, ficam os outros', async () => {
  const page = await open('word');
  await deps.saveRedactions(page, [{ ...box(34, 78, 170, 108), color: 'black' }]);
  await deps.saveEdits(page, [words('MANTIDO', 16, 60, 250), words('RASCUNHO', 16, 60, 200), opaque(50, 190, 170, 230)]);
  const file = await contents(await generate());
  assert.ok(!file.has('RASCUNHO') && !file.has(SECRET));
  assert.ok(file.has('MANTIDO') && file.has(OPEN));
});

// ---------- A conferência e o resultado ----------
for (const kind of ['pdf', 'scan', 'photo', 'word']) {
  test(`${kind}: sobrou no arquivo o que foi tapado: o PDF não sai`, async () => {
    const page = await open(kind);
    await deps.saveEdits(page, COVER['imagem opaca']());
    broken = true;
    await app.find('#generate').fire('click');
    await until(() => /não foi gerado|PDF pronto/.test(said()), 'gerar');
    assert.match(said(), /A conferência achou texto sob o que você tapou na página 1: o PDF não foi gerado/);
  });
}
test('foto com algo tapado e página de PDF no mesmo arquivo: vale a nota da página de PDF, sem selo', async () => {
  const page = await open('photo');
  await add('pdf');
  await deps.saveEdits(page, COVER['imagem opaca']());
  assert.equal((await contents(await generate())).red, 0);
  assert.match(said(), /Ainda não garantimos/);
  assert.doesNotMatch(said(), /Conferido/);
});

// ---------- Os modos de saída ----------
const OUTPUTS = {
  comprimido: [{ '#pdf-compress': 'light' }, null],
  'com senha': [{ '#protect': true, '#protect-password': 'Senha!2026', '#protect-confirm': 'Senha!2026' }, 'Senha!2026'],
  'PDF/A': [{ '#pdfa': true }, null, ['photo', 'word']],
};
for (const [name, [choice, password, kinds = ['pdf', 'scan', 'photo', 'word']]] of Object.entries(OUTPUTS)) {
  for (const kind of kinds) {
    test(`${kind}, ${name}: imagem opaca: o que ficou embaixo não está no arquivo`, async () => {
      const page = await open(kind);
      await deps.saveEdits(page, COVER['imagem opaca']());
      const file = await contents(await generate(choice), password);
      assert.ok(!file.has(SECRET));
      assert.equal(file.red, 0);
    });
  }
}

// ---------- OCR ----------
for (const kind of ['scan', 'photo']) {
  for (const [name, edits] of [...Object.entries(COVER), ['texto do Editar', () => [words('NOVO 1234', 20, 38, 80)]]]) {
    test(`${kind}, OCR feito antes e depois da edição (${name}): nem a busca nem a cópia trazem o que foi tapado`, async () => {
      const page = await open(kind);
      const copied = () => deps.copyText(page, { signal: new AbortController().signal, progress() {} });
      assert.match(await copied(), new RegExp(`${SECRET}[^]*${OPEN}`), 'antes da edição');
      const list = edits(kind === 'photo' ? 2 : 1);
      await deps.saveEdits(page, list);
      // O PDF antes da cópia: a leitura guardada é a de antes da edição.
      const file = await contents(await generate({ '#ocr': true }));
      assert.ok(!file.has(SECRET) && file.has(OPEN), 'no PDF');
      const text = await copied();
      assert.ok(!text.includes(SECRET) && text.includes(OPEN), text);
      await deps.saveEdits(page, []);
      assert.match(await copied(), new RegExp(SECRET), 'sem a edição, o texto volta');
      await deps.saveEdits(page, list);
      assert.ok(!(await copied()).includes(SECRET), 'com ela de novo');
    });
  }
}
test('PDF com texto: a cópia é a do OCR, sem o que foi tapado, e a página diz isso no resultado', async () => {
  const page = await open('pdf');
  const copied = () => deps.copyText(page, { signal: new AbortController().signal, progress() {} });
  assert.match(await copied(), new RegExp(SECRET));
  app.find('#ocr').checked = true;
  assert.equal(await deps.saveEdits(page, COVER['imagem opaca']()), 'Esta página vai sair como imagem, e o texto dela deixa de ser selecionável.');
  assert.equal((await copied()).trim(), OPEN);
  await generate({ '#ocr': true });
  assert.match(said(), /A página 1, de PDF, saiu como imagem: o texto vem do OCR\./);
});
test('Word: a cópia vem sem o que foi tapado', async () => {
  const page = await open('word');
  await deps.saveEdits(page, COVER['imagem opaca']());
  assert.equal((await deps.copyText(page, {})).trim(), OPEN);
});

// ---------- Giro ----------
const turned = ({ x0, y0, x1, y1, ...rest }) => ({ ...rest, x0: 1 - y1, y0: x0, x1: 1 - y0, y1: x1 }); // 90° no sentido horário
for (const kind of ['pdf', 'scan', 'photo', 'word']) {
  test(`${kind}, girada no app: imagem opaca: o que ficou embaixo não está no arquivo`, async () => {
    const page = await open(kind);
    page.rotation = 90;
    assert.match(await deps.saveEdits(page, COVER['imagem opaca']().map(turned)), NOTE[kind]);
    const file = await contents(await generate());
    assert.ok(!file.has(SECRET));
    assert.equal(file.red, 0);
    if (kind === 'word') assert.ok(file.has(OPEN));
  });
}
test('PDF que já vem girado: imagem opaca tapa no lugar certo, e no errado não', async () => {
  const page = await open('pdf girado');
  assert.equal(await deps.saveEdits(page, [opaque(34, 190, 170, 220)].map(turned)), '');
  assert.ok((await contents(await generate())).has(SECRET));
  assert.match(await deps.saveEdits(page, COVER['imagem opaca']().map(turned)), NOTE.pdf);
  const file = await contents(await generate());
  assert.ok(!file.has(SECRET));
  assert.equal(file.red, 0);
});

// ---------- Objeto dividido por duas páginas, e "em todas as páginas" ----------
for (const kind of ['imagem dividida', 'bloco dividido']) {
  test(`${kind}: tapado numa página, não segue pela vizinha`, async () => {
    const page = await open(kind, 2);
    const original = await contents(await generate());
    assert.ok(original.has(SECRET) || original.red > 100, 'a busca acha no arquivo sem edição');
    await deps.saveEdits(page, COVER['imagem opaca']());
    const file = await contents(await generate());
    assert.ok(!file.has(SECRET));
    assert.equal(file.red, 0);
    const each = await generate({ '#output-mode': 'each' });
    assert.equal(each.length, 2);
    for (const bytes of each) {
      const one = await contents(bytes);
      assert.ok(!one.has(SECRET), 'um PDF por página');
      assert.equal(one.red, 0, 'um PDF por página');
    }
  });
}
for (const kind of ['pdf', 'photo', 'word', 'bloco dividido']) {
  test(`${kind}: edição de "em todas as páginas" que cai sobre o texto`, async () => {
    await open(kind, kind === 'bloco dividido' ? 2 : 1);
    extra = ({ position }) => [words(`Página ${position}`, 20, 38, 80)];
    const file = await contents(await generate());
    assert.ok(!file.has(SECRET));
    extra = ({ position }) => [words(`${position} de 1`, 10, 250, 376)];
    if (kind !== 'photo') assert.ok((await contents(await generate())).has(SECRET), 'na margem vazia, nada muda');
  });
}
test('foto com "em todas as páginas" e OCR: a palavra embaixo não vai no texto', async () => {
  await open('photo');
  extra = () => [words('Página 1', 20, 38, 80)];
  const file = await contents(await generate({ '#ocr': true }));
  assert.ok(!file.has(SECRET) && file.has(OPEN));
});
