// Página com camadas que não dá para separar, num PDF com senha ou só com restrição do autor (#59): o app abre, desenha e gera
// como no mesmo arquivo sem senha. Cada motivo de dúvida do pdf-layers.js passa pelas três formas.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { createHash } from 'node:crypto';
import { startApp } from './helpers/app.js';
import { stopRenderer } from './helpers/pdfjs.js';
import { makeCanvas, pixelsOf } from './helpers/canvas.js';
import { makeRawPdf } from './helpers/pdf.js';
import { qpdfRun } from './helpers/qpdf.js';
import { everything } from './helpers/everything.js';
import { copyPages, PdfError, PdfStream, openPdf } from '../web/js/pdf-reader.js';

const PASSWORD = 'senha-de-teste';
const KEEP = ['--stream-data=preserve', '--object-streams=generate'];
const FORMS = { 'sem senha': [], 'com senha': ['--encrypt', PASSWORD, 'dono', '256', '--'], 'só com restrição': ['--encrypt', '', 'dono', '256', '--print=none', '--modify=none', '--'] };
const locked = (bytes, form) => qpdfRun([...KEEP, ...FORMS[form]], bytes)?.output;
const ready = !!locked(makeRawPdf({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] >>' }).bytes, 'sem senha');
const skip = ready ? false : 'sem o qpdf (fora do CI)';

let app;
let deps; // o que o app entrega à tela cheia
let tools; // pdf-open.js
let breaks = false; // o desenho falha
const drawn = []; // {key, bytes}: cada desenho pedido ao PDF.js
const closed = []; // as chaves já fechadas
before(async () => {
  app = await startApp({ swap: {
    'viewer.js': (real) => ({ setupViewer: (given) => { deps = given; return real.setupViewer(given); } }),
    'ocr.js': () => ({ startOcr: async () => ({ workers: 1, recognize: async (canvas) => shownIn(canvas).map((text, i) => ({ text, x0: 0.1, y0: 0.2 + i / 10, x1: 0.3, y1: 0.25 + i / 10, baseline: 0.24 + i / 10, size: 0.04, last: true })), cancel() {}, terminate() {} }), preloadOcr() {}, lowConfidence: () => false }),
    'pdf-render.js': (real) => ({
      renderPdfPage: async (key, bytes, ...rest) => {
        drawn.push({ key, bytes });
        if (breaks) throw new Error('falha de teste');
        return real.renderPdfPage(key, bytes, ...rest);
      },
      discard: (key) => { closed.push(key); return real.discard(key); },
    }),
  } });
  Object.getPrototypeOf(makeCanvas(1, 1).getContext('2d')).roundRect ??= () => {}; // o cartão da página sem desenho
  tools = await import('../web/js/pdf-open.js');
});
after(stopRenderer);

const digest = (data) => createHash('sha256').update(data).digest('hex'); // comparar os pontos um a um na mensagem de erro estoura a memória
const line = (text, y) => `BT /F1 24 Tf 60 ${y} Td (${text}) Tj ET`;
// O canvas dos testes desenha as imagens, e não as letras: cada texto vem com uma ao lado.
const dark = (y) => `q 200 0 0 60 300 ${y} cm /I Do Q`;
const SEEN = `${line('VISIVEL', 700)} ${dark(700)}`;
const HIDDEN = `/OC /c BDC ${line('CAMADADECIMA', 500)} ${dark(500)} EMC`;
const block = (data, resources = '') => ({ dict: `/Type /XObject /Subtype /Form /BBox [0 0 600 800] ${resources}`, data });
// O que se vê num desenho da página 1, pela imagem que acompanha cada texto: é o que o OCR dos testes lê.
const PLACES = { VISIVEL: 730, CAMADADECIMA: 530 };
const shownIn = ({ width, height, data }) => Object.keys(PLACES).filter((text) => (
  data[(Math.round(height * (1 - PLACES[text] / 800)) * width + Math.round(width * (400 / 600))) * 4] < 128));
/** Página 1: o conteúdo com as camadas /c (oculta) e /v (à vista); página 2: só texto. */
const pdf = (content, { objects = {}, xobjects = '', page = '', catalog = '', layers = true } = {}) => makeRawPdf({
  1: `<< /Type /Catalog /Pages 2 0 R ${layers ? '/OCProperties << /OCGs [6 0 R 7 0 R] /D << /OFF [6 0 R] >> >>' : ''} ${catalog} >>`,
  2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 600 800] >>',
  3: `<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Resources << /Font << /F1 9 0 R >> /Properties << /c 6 0 R /v 7 0 R /g 13 0 R >> /ExtGState << /M 11 0 R >> /XObject << /B 10 0 R /I 19 0 R ${xobjects} >> >> ${page} >>`,
  4: '<< /Type /Page /Parent 2 0 R /Contents 8 0 R /Resources << /Font << /F1 9 0 R >> >> >>',
  5: typeof content === 'string' ? { data: content } : content,
  6: '<< /Type /OCG /Name (Oculta) >>', 7: '<< /Type /OCG /Name (Vista) >>',
  8: { data: line('SEGUNDA', 400) }, 9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  10: block(`${line('NO-BLOCO', 300)} ${HIDDEN}`, '/Resources << /Font << /F1 9 0 R >> /XObject << /I 19 0 R >> >>'), // a camada só está na lista da página
  11: '<< /Type /ExtGState /SMask << /Type /Mask /S /Luminosity /G 12 0 R >> >>',
  12: block(`1 g ${line('MASCARA', 300)}`, '/Group << /S /Transparency /CS /DeviceGray >> /Resources << /Font << /F1 9 0 R >> >>'),
  19: { dict: '/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8', data: new Uint8Array(4) },
  13: '<< /Type /OCMD /VE 20 0 R >>', 20: '[/And 7 0 R]',
  ...objects,
}).bytes;
const TWO_STATES = `${SEEN} /B Do`;
const ascii85 = (text) => {
  const bytes = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4));
  let out = '';
  for (let i = 0; i < bytes.length; i += 4) {
    let n = bytes.readUInt32BE(i);
    let five = '';
    for (let k = 0; k < 5; k++) { five = String.fromCharCode(33 + (n % 85)) + five; n = Math.floor(n / 85); }
    out += five === '!!!!!' ? 'z' : five;
  }
  return `${out}~>`;
};
const MANY = 20001;

// [motivo, o PDF]
const DOUBTS = {
  'camada só na lista da página, usada num bloco': ['uma camada com dois estados', () => pdf(TWO_STATES)],
  'marca sem nome': ['conteúdo da página mal formado', () => pdf(`${SEEN} ${HIDDEN} 5 BMC EMC`)],
  'lista sem fim no conteúdo': ['conteúdo da página mal formado', () => pdf(`${SEEN} ${HIDDEN} [ 1 2`)],
  'imagem embutida sem o ID': ['imagem embutida sem fim', () => pdf(`${SEEN} ${HIDDEN} BI /W 1 /H 1`)],
  'imagem embutida sem o EI': ['imagem embutida sem fim', () => pdf(`${SEEN} ${HIDDEN} BI /W 1 /H 1 /CS /G /BPC 8 ID abc`)],
  'máscara que vale depois da camada': ['máscara escolhida numa camada oculta', () => pdf(`${SEEN} /OC /c BDC /M gs EMC 0 0 9 9 re f`)],
  'texto visível na linha do oculto': ['um texto visível continua na mesma linha de um texto oculto', () => pdf(`${SEEN} BT /F1 24 Tf 60 500 Td /OC /c BDC (CAMADADECIMA) Tj EMC (DEPOIS) Tj ET`)],
  'texto oculto que recorta': ['texto oculto usado como recorte', () => pdf(`${SEEN} 7 Tr ${HIDDEN}`)],
  'filtro que o app não lê': ['conteúdo compactado num formato que o app não lê', () => pdf({ dict: '/Filter /ASCII85Decode', data: ascii85(`${SEEN} ${HIDDEN}`) })],
  'bloco sem lista, chamado de dois lugares': ['formulário com recursos diferentes', () => pdf(`${SEEN} /D Do /E Do`, { xobjects: '/D 14 0 R /E 15 0 R',
    objects: { 14: block(HIDDEN), 15: block('/D Do', '/Resources << /Font << /F1 9 0 R >> /Properties << /c 7 0 R >> /XObject << /D 14 0 R /I 19 0 R >> >>') } })],
  'regra que se multiplica': ['conteúdos demais', () => pdf(`${SEEN} /OC /g BDC ${line('REGRA', 500)} EMC`,
    { objects: Object.fromEntries(Array.from({ length: 3 }, (_, i) => [20 + i, `[/And ${(i < 2 ? `${21 + i} 0 R ` : '7 0 R ').repeat(22)}]`])) })],
  'blocos demais numa página': ['conteúdos demais', () => pdf(`${SEEN} ${HIDDEN}`, { xobjects: Array.from({ length: MANY }, (_, i) => `/X${i} ${100 + i} 0 R`).join(' '),
    objects: Object.fromEntries(Array.from({ length: MANY }, (_, i) => [100 + i, block('n', '/Resources << >>')])) })],
};

const open = (bytes, form) => tools.openPdfFile(new File([bytes], 'folhas.pdf'), form === 'com senha' ? PASSWORD : null);
const draw = async (doc, index) => {
  const { canvas, real, missing } = await tools.drawPdfPage(doc, { index, width: 600, height: 800 }, { maxSide: 300, number: index + 1 });
  return { real, missing, pixels: digest(canvas.data) };
};

for (const [name, [reason, make]] of Object.entries(DOUBTS)) {
  test(`${name}: abre com senha e só com restrição, com o mesmo desenho do arquivo sem senha`, { skip }, async () => {
    const plain = make();
    let expected = null;
    for (const form of Object.keys(FORMS)) {
      const { doc } = await open(locked(plain, form), form);
      assert.equal(!!doc.security, form !== 'sem senha');
      assert.equal(doc.layers.doubt.get(0), reason, form);
      assert.ok(doc.unreadable.has(0) && !doc.layers.doubt.has(1), form);
      assert.throws(() => copyPages(doc, [0], { whole: true }), PdfError);
      assert.deepEqual((await tools.pdfPageTextItems(doc, 0)).items, [], 'o texto dela não é lido do arquivo');
      assert.match((await tools.pdfPageTextItems(doc, 1)).items.map(({ str }) => str).join(' '), /SEGUNDA/);
      const seen = [await draw(doc, 0), await draw(doc, 1)];
      assert.ok(seen.every(({ real }) => real), form);
      expected ??= seen;
      assert.deepEqual(seen, expected, form);
    }
    assert.notEqual(expected[0].pixels, expected[1].pixels);
  });
}

test('PDF com blocos demais somando as páginas: abre com senha, e só a segunda página fica em dúvida', { skip }, async () => {
  const half = Math.ceil(MANY / 2);
  const list = (from) => Array.from({ length: half }, (_, i) => `/X${i} ${from + i} 0 R`).join(' ');
  const objects = Object.fromEntries(Array.from({ length: half * 2 }, (_, i) => [100 + i, block('n', '/Resources << >>')]));
  objects[4] = `<< /Type /Page /Parent 2 0 R /Contents 8 0 R /Resources << /Font << /F1 9 0 R >> /XObject << ${list(100 + half)} >> >> >>`;
  const { doc } = await open(locked(pdf(SEEN, { xobjects: list(100).replace(/$/, ' /B 30 0 R'), objects: { ...objects, 10: block('n', '/Resources << >>'), 30: block('n', '/Resources << >>') } }), 'com senha'), 'com senha');
  assert.deepEqual([...doc.layers.doubt], [[1, 'conteúdos demais']]);
  assert.ok((await draw(doc, 0)).real && (await draw(doc, 1)).real);
});

test('a camada oculta não aparece no desenho do arquivo com senha', { skip }, async () => {
  const [hidden, shown] = await Promise.all([true, false].map(async (layers) => draw((await open(locked(pdf(`${SEEN} ${HIDDEN} 5 BMC EMC`, { layers }), 'com senha'), 'com senha')).doc, 0)));
  assert.notEqual(hidden.pixels, shown.pixels);
});

test('desenho citado que não existe, na página em dúvida: ignorado também com senha; imagem estragada continua faltando', { skip }, async () => {
  const image = { dict: '/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /JBIG2Decode', data: new Uint8Array(12) };
  for (const [content, missing] of [['/Nada Do', false], ['/Ruim Do', true], ['/Nada Do /Ruim Do', true]]) {
    let expected = null;
    for (const form of Object.keys(FORMS)) {
      const { doc } = await open(locked(pdf(`${TWO_STATES} ${content}`, { xobjects: '/Ruim 16 0 R', objects: { 16: image } }), form), form);
      const seen = await draw(doc, 0);
      assert.equal(seen.missing, missing, `${content} ${form}`);
      expected ??= seen;
      assert.deepEqual(seen, expected, `${content} ${form}`);
    }
  }
});

test('formulário na página em dúvida: com valor preenchido, recusada como no arquivo sem senha; sem valor, desenhada', { skip }, async () => {
  const objects = {
    17: `<< /Type /Annot /Subtype /Widget /FT /Tx /T (nome) /F 4 /Rect [60 100 300 130] /DA (/F1 12 Tf 0 g) /P 3 0 R /AP << /N 18 0 R >> >>`,
    18: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 240 30] /Resources << /Font << /F1 9 0 R >> >>', data: '/Tx BMC EMC' },
  };
  const bytes = pdf(TWO_STATES, { objects, page: '/Annots [17 0 R]', catalog: '/AcroForm << /Fields [17 0 R] /DA (/F1 12 Tf 0 g) /DR << /Font << /F1 9 0 R >> >> >>' });
  for (const form of Object.keys(FORMS)) {
    const { doc } = await open(locked(bytes, form), form);
    assert.equal((await draw(doc, 0)).real, true, form);
    doc.form.setValue(doc.form.fields[0].id, 'Maria');
    assert.ok(doc.form.hasValues(0), form);
    assert.equal((await draw(doc, 0)).real, false, `${form}: com valor`);
  }
});

test('a cópia decifrada só existe durante o desenho, também quando ele falha', { skip }, async () => {
  const { doc } = await open(locked(pdf(TWO_STATES), 'com senha'), 'com senha');
  const has = (bytes) => Buffer.from(bytes).includes('CAMADADECIMA');
  for (const fails of [false, true]) {
    drawn.length = closed.length = 0;
    breaks = fails;
    try {
      assert.equal((await draw(doc, 0)).real, !fails);
    } finally { breaks = false; }
    assert.equal(drawn.length, 1);
    assert.ok(has(drawn[0].bytes), 'o arquivo inteiro, com as camadas');
    assert.deepEqual(closed, [drawn[0].key], 'fechado');
    assert.deepEqual(Object.keys(drawn[0].key), [], 'a chave não segura a cópia');
  }
  assert.ok(!Object.values(doc).some((value) => value instanceof Uint8Array && has(value)), 'nem o documento');
  assert.ok(!has(doc.preview.bytes), 'a prévia das outras páginas não a leva');
  assert.equal(doc.crypt, null, 'sem a chave');
  assert.ok(!JSON.stringify(Object.entries(doc).filter(([, value]) => typeof value !== 'object')).includes(PASSWORD));
});

// ---------- O app ----------

const said = () => app.find('#status').textContent;
async function until(done) {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 25); });
  assert.ok(done(), said());
}
async function add(bytes, form, pages = 2) {
  if (deps.step(null, 1)) for (let i = 0; i < 2; i++) await app.find('#clear').fire('click'); // o segundo toque confirma
  app.find('#status').textContent = '';
  const input = app.find('#file-input');
  input.files = [new File([bytes], 'folhas.pdf', { type: 'application/pdf' })];
  const opening = input.fire('change');
  if (form === 'com senha') {
    await until(() => /protegido por senha/.test(said()));
    app.find('#pdf-password-input').value = PASSWORD;
    await app.find('#pdf-password-open').fire('click');
  }
  await opening;
  await until(() => /páginas adicionadas|Não consegui/.test(said()));
  assert.ok(said().includes(`${pages} páginas adicionadas`), said());
  return deps.step(null, 1).page;
}
async function generate() {
  for (const [selector, value] of Object.entries({ '#output-mode': 'single', '#quality': 'light', '#pdf-compress': 'none', '#page-size': 'fit', '#margin': 'none' })) app.find(selector).value = value;
  app.files.length = 0;
  app.find('#status').textContent = '';
  await app.find('#generate').fire('click');
  await until(() => /PDF pronto|não foi gerado|deu errado|Não deu/.test(said()));
  const bytes = new Uint8Array(await app.files[0].arrayBuffer());
  const doc = await openPdf(bytes);
  const pictures = [...doc.entries.keys()].map((num) => doc.object(num)).filter((value) => value instanceof PdfStream && value.dict.get('Filter')?.value === 'DCTDecode');
  return { text: await everything(bytes), pictures: pictures.map(({ data }) => digest(data)), shown: pictures.map(({ data }) => shownIn(pixelsOf(data)).join(' ')) };
}

// O que a prévia mostra sai na imagem e no texto copiado; o que ela esconde, em lugar nenhum. Nos objetos do arquivo, nenhum dos dois.
for (const [name, content, seen] of [
  ['camada que a prévia mostra (o nome só está na lista da página)', `${SEEN} /B Do`, ['VISIVEL', 'CAMADADECIMA']],
  ['camada que a prévia esconde (texto visível na mesma linha)', `${SEEN} ${HIDDEN} BT /F1 24 Tf 60 400 Td /OC /c BDC (CAMADADECIMA) Tj EMC (DEPOIS) Tj ET`, ['VISIVEL']],
]) {
  test(`no app, ${name}: a página sai como imagem, igual à do arquivo sem senha, com o aviso`, { skip }, async () => {
    let expected = null;
    for (const form of Object.keys(FORMS)) {
      const page = await add(locked(pdf(content), form), form);
      assert.ok(page.doc.layers.doubt.has(0), form);
      const copied = await deps.copyText(page, { signal: new AbortController().signal, progress() {} });
      assert.deepEqual(copied.split(/\s+/), seen, form);
      const whole = await generate();
      assert.match(said(), /A página 1, de PDF, saiu como imagem/, form);
      assert.deepEqual(whole.shown, [seen.join(' ')], form);
      await deps.saveRedactions(page, [{ x0: 0, y0: 0, x1: 1, y1: 0.3, color: 'black' }]);
      const redacted = await generate();
      for (const { text, pictures } of [whole, redacted]) {
        assert.equal(pictures.length, 1, form);
        assert.ok(text.includes('SEGUNDA') && !/CAMADADECIMA|VISIVEL|NO-BLOCO|DEPOIS|Oculta/.test(text), form);
      }
      assert.notEqual(whole.pictures[0], redacted.pictures[0], 'com a tarja');
      expected ??= [whole.pictures, redacted.pictures];
      assert.deepEqual([whole.pictures, redacted.pictures], expected, form);
    }
  });
}

// ---------- A página certa ----------

// Cada desenho é o da página pedida, qualquer que seja a árvore do arquivo.
const LETTERS = ['A', 'B', 'C', 'D', 'E'];
const TREES = {
  'árvore 1': ['10 0 R 11 0 R 10 0 R 12 0 R 13 0 R 14 0 R', 6],
  'árvore 2': ['10 0 R 11 0 R 12 0 R 13 0 R 14 0 R', 2],
  'árvore 3': ['10 0 R 11 0 R 12 0 R 13 0 R 14 0 R', 9],
  'árvore 4': ['10 0 R 99 0 R 11 0 R 12 0 R 13 0 R 14 0 R', 6],
  'árvore 5': ['10 0 R 7 11 0 R 12 0 R 13 0 R 14 0 R', 6],
};
const heightOf = (i) => 100 + 140 * i; // cada página tem uma imagem só, numa altura só dela
const letterIn = ({ width, height, data }) => LETTERS.filter((_, i) => (
  data[(Math.round(height * (1 - (heightOf(i) + 30) / 800)) * width + Math.round(width * (400 / 600))) * 4] < 128)).join('+');
const book = ([kids, count], more) => makeRawPdf({
  1: '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [6 0 R] /D << /OFF [6 0 R] >> >> >>',
  2: `<< /Type /Pages /Kids [${kids}] /Count ${count} /MediaBox [0 0 600 800] >>`, 6: '<< /Type /OCG /Name (Oculta) >>',
  9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', 19: { dict: '/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8', data: new Uint8Array(4) },
  ...Object.fromEntries(LETTERS.flatMap((letter, i) => [
    [10 + i, `<< /Type /Page /Parent 2 0 R /Contents ${30 + i} 0 R /Resources << /Font << /F1 9 0 R >> /Properties << /c 6 0 R >> /XObject << /I 19 0 R >> >> >>`],
    [30 + i, { data: `${line(`LETRA-${letter}`, 40)} ${dark(heightOf(i))} ${i % 2 ? '' : `BT /F1 24 Tf 60 20 Td /OC /c BDC (OCULTO) Tj EMC (DEPOIS) Tj ET ${more}`}` }]])),
}).bytes;

for (const [name, tree] of Object.entries(TREES)) for (const more of ['', '/Nada Do']) {
  test(`${name}${more && ', com um desenho que não existe'}: cada página em dúvida do PDF com senha sai no lugar dela`, { skip }, async () => {
    for (const form of ['com senha', 'só com restrição']) {
      const first = await add(locked(book(tree, more), form), form, 5);
      const { doc } = first;
      assert.deepEqual([...doc.layers.doubt.keys()], [0, 2, 4], form);
      const [thumbs, views] = [[], []];
      for (const [i, letter] of LETTERS.entries()) {
        const { page } = deps.step(null, i + 1);
        assert.equal(page.drawn, true, `${form}: ${letter}`);
        thumbs.push(letterIn(pixelsOf(new Uint8Array(await resolveObjectURL(page.thumbUrl).arrayBuffer()))));
        const { canvas, real, missing } = await tools.drawPdfPage(doc, { index: i, width: 600, height: 800 }, { maxSide: 300, number: i + 1 });
        assert.deepEqual([real, missing], [true, false], `${form}: ${letter}`);
        views.push(letterIn(canvas));
      }
      assert.deepEqual([thumbs, views], [LETTERS, LETTERS], form);
      await generate();
      const made = await openPdf(new Uint8Array(await app.files[0].arrayBuffer()));
      const pages = await Promise.all(made.pages.map(async (page) => {
        const pictures = [...made.resolve(made.resolve(page.attrs.Resources).get('XObject'))?.values() ?? []].map((item) => made.resolve(item)).filter((item) => item.dict.get('Filter')?.value === 'DCTDecode');
        if (pictures.length) return letterIn(pixelsOf(pictures[0].data));
        const contents = made.resolve(page.node.get('Contents'));
        const texts = await Promise.all([contents].flat().map(async (item) => Buffer.from(await made.decode(made.resolve(item))).toString('latin1')));
        return /LETRA-(.)/.exec(texts.join(' '))?.[1];
      }));
      assert.deepEqual(pages, LETTERS, `${form}: no PDF novo`);
    }
  });
}
