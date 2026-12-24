// Página que cita um desenho que não existe no arquivo (#75), do PDF aberto ao PDF pronto, pelo próprio app.js: a citação é
// ignorada, como na prévia, com e sem tarja e ao dividir. O desenho que existe e não pôde ser lido continua recusado (#68).
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { openPdf, PdfStream } from '../web/js/pdf-reader.js';
import { inflateWhole, unusedObjects } from '../web/js/pdf-usage.js';
import { protectPdf } from '../web/js/pdf-crypt.js';
import { buildAppendToSign } from '../web/js/pdf-append.js';
import { startApp } from './helpers/app.js';
import { stopRenderer } from './helpers/pdfjs.js';
import { keepWarnings } from './helpers/pdfjs-warnings.js';
import { makeRawPdf } from './helpers/pdf.js';
import { pixelsOf } from './helpers/canvas.js';

const PASSWORD = 'senha-de-teste';
const STAMP = new Uint8Array(readFileSync(new URL('fixtures/imagens/folha.jbig2', import.meta.url)));
let app;
let deps; // o que o app entrega à tela cheia
let openTab = null; // o pdf-open.js de uma aba aberta na versão anterior
before(async () => {
  app = await startApp({ swap: {
    'viewer.js': (real) => ({ setupViewer: (given) => { deps = given; return real.setupViewer(given); } }),
    'pdf-open.js': (real) => ({
      openPdfFile: (file) => real.openPdfFile(file, /senha/.test(file.name) ? PASSWORD : null),
      drawPdfPage: (...args) => (openTab ?? real).drawPdfPage(...args),
    }),
  } });
  keepWarnings();
});
after(stopRenderer);
// Cada PDF gerado tem uns 10 MB em Blob, que o Node não conta como memória para limpar: sem isto, o teste passa de 2 GB.
setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc');
afterEach(() => collect());

const COVER = { x0: 0, y0: 0.1, x1: 1, y1: 0.4, color: 'black' };
const said = () => app.find('#status').textContent;
async function until(done) {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 25); });
  assert.ok(done(), said());
}

// ---------- Os PDFs de teste ----------

const image = (data) => ({ dict: '/Type /XObject /Subtype /Image /Width 140 /Height 200 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode', data });
const BROKEN = STAMP.slice(0, 12).fill(0);

/**
 * Folha 1: um texto sob a tarja, outro fora dela, o carimbo e um bloco (/Fm) com texto; folha 2: só texto.
 * @param {{page?: string, list?: string, block?: string, inner?: string, stamp?: Uint8Array, more?: object}} [change] page e block: o que
 *   a página e o bloco chamam a mais; list e inner: o que a lista de cada um tem a mais; more: outros objetos
 */
function sheets({ page = '', list = '', block = '', inner = '', stamp = STAMP, more = {} } = {}) {
  return {
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 200 300] >>',
    3: `<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Resources << /Font << /F 9 0 R >> /XObject << /Im 7 0 R /Fm 8 0 R ${list} >> >> >>`,
    4: '<< /Type /Page /Parent 2 0 R /Contents 6 0 R /Resources << /Font << /F 9 0 R >> >> >>',
    5: { data: `BT /F 12 Tf 20 220 Td (SEGREDO77) Tj ET ${page} q 70 0 0 100 100 20 cm /Im Do Q /Fm Do BT /F 12 Tf 20 40 Td (VISIVEL55) Tj ET`, deflate: true },
    6: { data: 'BT /F 12 Tf 20 220 Td (OUTRA33) Tj ET', deflate: true },
    7: image(stamp),
    8: { dict: `/Type /XObject /Subtype /Form /BBox [0 0 200 300] /Resources << /Font << /F 9 0 R >> /XObject << /Im2 7 0 R ${inner} >> >>`, data: `BT /F 12 Tf 20 80 Td (BLOCO44) Tj ET ${block}`, deflate: true },
    9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ...more,
  };
}

// protectPdf lê a xref que o app grava, numa seção só: junta as do makeRawPdf (os números são seguidos).
function oneSection({ bytes, xrefOffset }) {
  const text = Buffer.from(bytes).toString('latin1');
  const rows = text.slice(xrefOffset).match(/^\d{10} \d{5} [nf] $/gm);
  const tail = text.slice(text.indexOf('trailer', xrefOffset));
  return new Uint8Array(Buffer.from(`${text.slice(0, xrefOffset)}xref\n0 ${rows.length}\n${rows.join('\n')}\n${tail}`, 'latin1'));
}

const FORMATS = {
  normal: (objects) => makeRawPdf(objects).bytes,
  comprimido: (objects) => makeRawPdf(objects, { xref: 'stream', packed: [1, 2, 3, 4, 9] }).bytes,
  'com senha': async (objects) => (await protectPdf(oneSection(makeRawPdf(objects)), PASSWORD)).bytes,
  assinado: async (objects) => buildAppendToSign(await openPdf(makeRawPdf(objects).bytes), {
    reserve: 64, time: new Date(2026, 0, 2, 3, 4, 5), stamp: { name: 'PESSOA DE TESTE', page: 'first', position: 'bottom-right' } }).bytes,
};

// ---------- O app ----------

async function open(bytes, name = 'folhas.pdf') {
  if (deps.step(null, 1)) for (let i = 0; i < 2; i++) await app.find('#clear').fire('click'); // o segundo toque confirma
  app.find('#status').textContent = '';
  const input = app.find('#file-input');
  input.files = [new File([bytes], name, { type: 'application/pdf' })];
  await input.fire('change');
  await until(() => /2 páginas adicionadas/.test(said()));
  return deps.step(null, 1).page;
}

/** Toca em Gerar PDF: os arquivos entregues, cada um com o texto, a imagem que o app fez e o número de páginas. */
async function generate(mode = 'single', compress = 'none') {
  for (const [selector, value] of Object.entries({ '#output-mode': mode, '#quality': 'light', '#pdf-compress': compress, '#page-size': 'fit', '#margin': 'none' })) app.find(selector).value = value;
  app.files.length = 0;
  app.find('#status').textContent = '';
  await app.find('#generate').fire('click');
  await until(() => /PDFs? prontos?|não foi gerado|deu errado|Não deu/.test(said()));
  return Promise.all(app.files.map(async (file) => {
    const doc = await openPdf(new Uint8Array(await file.arrayBuffer()));
    assert.deepEqual(unusedObjects(doc), [], 'a conferência final (#58) passa');
    let text = '';
    let picture = null;
    for (const num of doc.entries.keys()) {
      const value = doc.object(num);
      if (!(value instanceof PdfStream)) continue;
      const filter = value.dict.get('Filter')?.value;
      if (filter === 'DCTDecode') picture = pixelsOf(value.data);
      else text += Buffer.from(filter === 'FlateDecode' ? await inflateWhole(value.data, 1e7) : value.data).toString('latin1');
    }
    return { text, picture, pages: doc.pages.length };
  }));
}

const ink = ({ width, height, data }, from, to) => {
  let count = 0;
  for (let y = Math.ceil(height * from); y < height * to; y++) for (let x = 0; x < width; x++) count += data[(y * width + x) * 4] < 128;
  return count;
};

// ---------- O que não existe é ignorado ----------

const ABSENT = {
  'o nome não está na lista': { page: '/Nada Do' },
  'o nome aponta para um objeto que não está no arquivo': { page: 'q /Nada Do Q', list: '/Nada 90 0 R' },
  'dentro de outro desenho, o nome não está na lista': { block: '/Nada Do' },
  'dentro de outro desenho, o nome aponta para um objeto que não está no arquivo': { block: 'q /Nada Do Q', inner: '/Nada 90 0 R' },
};

for (const [format, make] of Object.entries(FORMATS)) {
  const name = format === 'com senha' ? 'senha.pdf' : 'folhas.pdf';
  let clean = null; // a mesma folha sem a citação, com a tarja
  const reference = async () => {
    if (clean) return clean;
    const page = await open(await make(sheets()), name);
    await deps.saveRedactions(page, [COVER]);
    const [file] = await generate();
    assert.ok(ink(file.picture, 0.6, 1) > 100, 'a folha tem tinta fora da tarja');
    return (clean = file.picture);
  };
  for (const [what, change] of Object.entries(ABSENT)) {
    test(`PDF ${format}, ${what}: com tarja o PDF sai, igual à folha sem a citação`, async () => {
      const expected = await reference();
      const page = await open(await make(sheets(change)), name);
      assert.equal(page.drawn, true, 'a prévia está inteira');
      await deps.saveRedactions(page, [COVER]);
      const [file] = await generate();
      assert.ok(file, said());
      assert.equal(file.pages, 2);
      assert.ok(!file.text.includes('SEGREDO77') && file.text.includes('OUTRA33'));
      assert.deepEqual([file.picture.width, file.picture.height], [expected.width, expected.height]);
      assert.ok(Buffer.from(file.picture.data).equals(Buffer.from(expected.data)), 'os mesmos pontos');
      assert.equal(ink(file.picture, 0.11, 0.39), ink(expected, 0.11, 0.39));
    });
    test(`PDF ${format}, ${what}: sem tarja, comprimindo e ao dividir, o PDF sai com a página copiada`, async () => {
      await open(await make(sheets(change)), name);
      for (const [mode, compress, count] of [['single', 'none', 1], ['single', 'light', 1], ['each', 'none', 2]]) {
        const files = await generate(mode, compress);
        assert.equal(files.length, count, said());
        for (const text of ['SEGREDO77', 'VISIVEL55', 'BLOCO44']) assert.ok(files[0].text.includes(text), `${mode} ${compress}: ${text}`);
        assert.ok(files.at(-1).text.includes('OUTRA33'));
      }
    });
  }
}

// O canvas dos testes não desenha padrão nem máscara: aqui, basta ver que a página desenhada de novo não os cita mais.
test('em padrão, letra Type3, máscara e anotação, e com o nome escrito de outro jeito: nenhuma citação do que não existe sobra', async () => {
  const { withoutAbsent } = await import('../web/js/pdf-absent.js');
  const gone = '/XObject << /Nada 90 0 R >>';
  const objects = sheets({ page: '/Pattern cs /P scn 20 100 30 30 re f /G gs BT /T 12 Tf 20 120 Td (a) Tj ET /N#61da Do /Nada\nDo (/Nada Do) Tj' });
  objects[3] = '<< /Type /Page /Parent 2 0 R /Contents [5 0 R 14 0 R] /Annots [13 0 R] /Resources << /Font << /F 9 0 R /T 11 0 R >> /Pattern << /P 10 0 R >> /ExtGState << /G << /SMask << /Type /Mask /S /Luminosity /G 12 0 R >> >> >> /XObject << /Im 7 0 R /Fm 8 0 R >> >> >>';
  Object.assign(objects, {
    10: { dict: `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9 9] /XStep 9 /YStep 9 /Resources << ${gone} >>`, data: '0 0 5 5 re f /Nada Do' },
    11: `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 9 9] /FontMatrix [0.1 0 0 0.1 0 0] /FirstChar 97 /LastChar 97 /Widths [9] /Encoding << /Differences [97 /a] >> /CharProcs << /a 15 0 R >> /Resources << ${gone} >> >>`,
    12: { dict: `/Type /XObject /Subtype /Form /BBox [0 0 200 300] /Group << /S /Transparency /CS /DeviceGray >> /Resources << ${gone} >>`, data: '1 g 0 0 200 300 re f /Nada Do' },
    13: '<< /Type /Annot /Subtype /Stamp /Rect [10 10 40 40] /AP << /N 16 0 R >> >>',
    14: { data: '/Nada Do' }, 15: { data: '9 0 d0 0 0 5 5 re f /Nada Do' },
    16: { dict: `/Type /XObject /Subtype /Form /BBox [0 0 30 30] /Resources << ${gone} >>`, data: '0 0 30 30 re f /Nada Do' },
  });
  const doc = await openPdf(makeRawPdf(objects).bytes);
  for (const copied of [false, true]) {
    const clean = await openPdf((await withoutAbsent(doc, 0, copied)).bytes);
    assert.equal(clean.repaired, false);
    let calls = '';
    for (const num of clean.entries.keys()) {
      const value = clean.object(num);
      if (value instanceof PdfStream && !value.dict.has('Filter')) calls += Buffer.from(value.data).toString('latin1');
    }
    assert.deepEqual(calls.match(/\S*N(a|#61)da\s*\S*/g), ['(/Nada Do)'], 'só sobra a que está dentro de um texto');
    assert.equal(calls.match(/0 0 5 5 re f/g).length, 2);
    assert.match(calls, /q 70 0 0 100 100 20 cm \/Im Do Q \/Fm Do/);
  }
});

// Um conteúdo de um PDF montado por withoutAbsent, com tudo o que não está compactado.
async function plainText(result) {
  const clean = await openPdf(result.bytes);
  let out = '';
  for (const num of clean.entries.keys()) {
    const value = clean.object(num);
    if (value instanceof PdfStream && !value.dict.has('Filter')) out += Buffer.from(value.data).toString('latin1');
  }
  return out;
}

test('a citação dentro de uma letra é achada também quando a fonte foi escolhida fora do bloco, e ao lado do que está fora da área (#59)', async () => {
  const { withoutAbsent } = await import('../web/js/pdf-absent.js');
  const letter = {
    11: '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 9 9] /FontMatrix [0.1 0 0 0.1 0 0] /FirstChar 97 /LastChar 97 /Widths [9] /Encoding << /Differences [97 /a] >> /CharProcs << /a 15 0 R >> /Resources << >> >>',
    15: { data: '9 0 d0 0 0 5 5 re f /Nada Do' },
  };
  // O bloco /Fm escreve com a fonte que a página escolheu.
  const inherited = sheets({ page: 'BT /T 12 Tf ET', block: 'BT 9 9 Td (a) Tj ET', more: letter });
  inherited[3] = inherited[3].replace('/F 9 0 R', '/F 9 0 R /T 11 0 R');
  // A mesma citação numa página com texto fora da área visível, que o app refaz (pdf-trim.js).
  const outside = sheets({ page: '/Nada Do BT /F 12 Tf 20 900 Td (LONGE) Tj ET' });
  for (const [what, objects] of Object.entries({ inherited, outside })) {
    const doc = await openPdf(makeRawPdf(objects).bytes);
    for (const copied of [false, true]) {
      const result = await withoutAbsent(doc, 0, copied);
      assert.ok(result, `${what}, cópia: ${copied}`);
      assert.doesNotMatch(await plainText(result), /Nada/, `${what}, cópia: ${copied}`);
    }
  }
});

test('página em dúvida nas camadas: a cópia da prévia não sai, nem sem a citação (#59)', async () => {
  const { withoutAbsent } = await import('../web/js/pdf-absent.js');
  const objects = sheets({ page: '/Nada Do 7 Tr /OC /C BDC BT /F 9 Tf (OCULTO) Tj ET EMC 0 Tr', more: { 10: '<< /Type /OCG /Name (a) >>' } });
  objects[1] = '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [10 0 R] /D << /OFF [10 0 R] >> >> >>';
  objects[3] = objects[3].replace('/Font', '/Properties << /C 10 0 R >> /Font');
  const doc = await openPdf(makeRawPdf(objects).bytes);
  assert.ok(doc.layers.doubt.has(0));
  assert.equal(await withoutAbsent(doc, 0, true), null);
  const plain = await withoutAbsent(doc, 0, false);
  assert.ok(plain, 'do arquivo original, o PDF.js esconde a camada');
  assert.doesNotMatch(await plainText(plain), /Nada/);
});

// ---------- O que existe e não pôde ser lido continua recusado ----------

const REFUSED = /^Não deu para desenhar uma imagem da página 1 \(do PDF (folhas|senha)\.pdf\)\. O PDF não foi gerado/;
async function refuses(bytes, name) {
  const page = await open(bytes, name);
  await deps.saveRedactions(page, [COVER]);
  const files = await generate();
  assert.equal(files.length, 0, `nenhum arquivo: ${said()} ${files.map((file) => `${file.pages} páginas, ${file.text.match(/SEGREDO77|VISIVEL55|OUTRA33/g)}, imagem ${!!file.picture}`)}`);
  assert.match(said(), REFUSED);
}

for (const [format, make] of Object.entries(FORMATS)) {
  test(`PDF ${format}, o desenho existe, mas está estragado: recusado com a página e o arquivo, também ao lado de um que não existe`, async () => {
    const name = format === 'com senha' ? 'senha.pdf' : undefined;
    await refuses(await make(sheets({ stamp: BROKEN })), name);
    for (const change of format === 'normal' ? Object.values(ABSENT) : []) await refuses(await make(sheets({ ...change, stamp: BROKEN })), name);
    await refuses(await make(sheets({ block: '/Ruim Do /Nada Do', inner: '/Ruim 10 0 R', more: { 10: image(BROKEN) } })), name);
  });
}

const lost = { page: '/Nada Do', list: '/Nada 90 0 R' };
const DOUBTS = {
  'o objeto está no arquivo, e a tabela não o tem': () => {
    const start = new TextEncoder().encode('%PDF-1.7\n90 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 9 9] /Length 11 >>\nstream\n0 0 5 5 re f\nendstream\nendobj\n');
    return makeRawPdf(sheets(lost), { start }).bytes;
  },
  'o objeto está num pacote que a tabela não usa': () => makeRawPdf(sheets({ ...lost, more: { 10: { dict: '/Type /ObjStm /N 1 /First 5', data: '90 0 << /Type /XObject >>', deflate: true } } })).bytes,
  'há um pacote de objetos que não dá para ler': () => makeRawPdf(sheets({ ...lost, more: { 10: { dict: '/Type /ObjStm /N 1 /First 5 /Filter /LZWDecode', data: 'xxxx' } } })).bytes,
  'o objeto está na tabela, e o que há no lugar não se lê': () => {
    const text = Buffer.from(makeRawPdf(sheets({ page: '/Nada Do', list: '/Nada 10 0 R', more: { 10: '<< /Type /XObject /Subtype /Form >>' } })).bytes).toString('latin1');
    return Buffer.from(text.replace('10 0 obj\n<< /Type', '10 0 obj\n<< (Type'), 'latin1');
  },
  'o objeto existe, e não é um desenho': () => makeRawPdf(sheets({ page: '/Nada Do', list: '/Nada 10 0 R', more: { 10: '<< /Type /XObject /Subtype /Form >>' } })).bytes,
  'o nome falta na lista do bloco, mas está na da página': () => makeRawPdf(sheets({ block: '/Im Do' })).bytes,
};
for (const [what, make] of Object.entries(DOUBTS)) {
  test(`na dúvida, recusado: ${what}`, () => refuses(make()));
}

// ---------- As listas de recursos que o PDF.js soma ----------

/** A mesma folha, com o carimbo e o bloco só na lista do nível de cima ou na do próprio conteúdo. A da página só tem a fonte. */
function elsewhere(where, change = {}) {
  const objects = sheets(change);
  const list = '/XObject << /Im 7 0 R /Fm 8 0 R >>';
  objects[3] = '<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Resources << /Font << /F 9 0 R >> >> >>';
  if (where === 'no nível de cima') objects[2] = objects[2].replace('/Kids', `/Resources << ${list} >> /Kids`);
  else objects[5].dict = `/Resources << ${list} >>`;
  return objects;
}
const preview = async (page) => pixelsOf(new Uint8Array(await (await deps.renderProcessed(page)).arrayBuffer()));

for (const where of ['no nível de cima', 'no próprio conteúdo']) {
  for (const [format, make] of Object.entries(FORMATS)) {
    const name = format === 'com senha' ? 'senha.pdf' : undefined;
    test(`PDF ${format}, imagem estragada numa lista ${where}: recusado, também ao lado de uma citação do que não existe`, async () => {
      for (const page of ['', '/Nada Do']) await refuses(await make(elsewhere(where, { page, stamp: BROKEN })), name);
    });
  }
  test(`imagem boa numa lista ${where}, mais uma citação do que não existe: o PDF e a prévia saem com a imagem`, async () => {
    const expected = await open(FORMATS.normal(sheets()));
    const seen = await preview(expected);
    await deps.saveRedactions(expected, [COVER]);
    const [clean] = await generate();
    assert.ok(ink(clean.picture, 0.6, 1) > 100);
    const sheet = await open(FORMATS.normal(elsewhere(where, { page: '/Nada Do' })));
    assert.equal(sheet.drawn, true, 'a prévia está inteira');
    assert.ok(Buffer.from((await preview(sheet)).data).equals(Buffer.from(seen.data)), 'a mesma prévia');
    await deps.saveRedactions(sheet, [COVER]);
    const [file] = await generate();
    assert.ok(file, said());
    assert.ok(Buffer.from(file.picture.data).equals(Buffer.from(clean.picture.data)), 'os mesmos pontos');
  });
}

test('PDF com senha e imagem boa só no nível de cima, sem citação do que não existe: a cópia leva a imagem, e a prévia está inteira', async () => {
  // A cópia que o app desenha leva a lista da página somada às de cima, como o PDF.js (joinResources, #59).
  const expected = await open(await FORMATS['com senha'](sheets()), 'senha.pdf');
  const seen = await preview(expected);
  const sheet = await open(await FORMATS['com senha'](elsewhere('no nível de cima')), 'senha.pdf');
  assert.equal(sheet.drawn, true);
  assert.ok(Buffer.from((await preview(sheet)).data).equals(Buffer.from(seen.data)), 'a mesma prévia');
});

test('PDF com senha e camadas, imagem na lista do próprio conteúdo: a lista vale também com o conteúdo refeito', async () => {
  const objects = elsewhere('no próprio conteúdo', { page: '/OC /C BDC 0 0 5 5 re f EMC', stamp: BROKEN, more: { 10: '<< /Type /OCG /Name (a) >>' } });
  objects[1] = '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [10 0 R] /D << /OFF [10 0 R] >> >> >>';
  objects[3] = objects[3].replace('/Font', '/Properties << /C 10 0 R >> /Font');
  await refuses(await FORMATS['com senha'](objects), 'senha.pdf');
});

test('conteúdo que também aparece dentro de um bloco do nível de cima, com a imagem na lista desse bloco: recusado', async () => {
  const objects = sheets({ more: {
    10: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 200 300] /Resources << /XObject << /Parte 11 0 R /Selo 7 0 R >> >>', data: '/Parte Do' },
    11: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 200 300]', data: 'q 70 0 0 100 100 20 cm /Selo Do Q' },
  } });
  objects[2] = objects[2].replace('/Kids', '/Resources << /XObject << /Alto 10 0 R /Parte 11 0 R >> >> /Kids');
  objects[3] = '<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Resources << /Font << /F 9 0 R >> >> >>';
  objects[5] = { data: 'BT /F 12 Tf 20 220 Td (SEGREDO77) Tj ET /Parte Do /Alto Do' };
  await refuses(makeRawPdf(objects).bytes);
});

// ---------- A busca nos bytes ----------

/** O que withoutAbsent lê: onde cada leitura de dados começa e quantos bytes viram texto na busca. */
async function measured(bytes) {
  const { withoutAbsent } = await import('../web/js/pdf-absent.js');
  const doc = await openPdf(bytes);
  const starts = [];
  const { readStream } = doc;
  doc.readStream = function (dict, pos) { starts.push(pos); return readStream.call(this, dict, pos); };
  const { decode } = TextDecoder.prototype;
  let searched = 0;
  TextDecoder.prototype.decode = function (data, ...rest) { searched += data?.byteLength ?? 0; return decode.call(this, data, ...rest); };
  try {
    return { result: await withoutAbsent(doc, 0, false), starts, searched };
  } finally {
    TextDecoder.prototype.decode = decode;
  }
}

/** O PDF salvo várias vezes: cada vez, os mesmos objetos com outro tamanho. */
function saved(times, objectsOf) {
  let file = null;
  let last = 0;
  for (let i = 0; i < times; i++) {
    last = file?.bytes.length ?? 0;
    file = makeRawPdf(objectsOf(i), file ? { start: file.bytes, prev: file.xrefOffset } : {});
  }
  return { bytes: file.bytes, last };
}

test('PDF de 5 MB regravado três vezes, com /Length num objeto à parte: os dados das versões antigas não são lidos', async () => {
  const line = '0 0 5 5 re f\n';
  const { bytes, last } = saved(4, (i) => {
    const objects = sheets(lost);
    for (let k = 0; k < 6; k++) {
      const data = line.repeat(16000 + i * 100 + k);
      objects[20 + k * 2] = `<< /Length ${21 + k * 2} 0 R >>\nstream\n${data}\nendstream`;
      objects[21 + k * 2] = String(data.length);
    }
    objects[3] = objects[3].replace('/Contents 5 0 R', '/Contents [5 0 R 20 0 R]');
    return objects;
  });
  assert.ok(bytes.length > 4.5e6, String(bytes.length));
  const { result, starts, searched } = await measured(bytes);
  assert.ok(result, 'a citação sai');
  assert.deepEqual(starts.filter((pos) => pos < last), []);
  assert.ok(searched < bytes.length * 1.5, `${searched} de ${bytes.length}`);
});

const pack = (numbers, length) => `<< /Type /ObjStm /N ${numbers.length} /First ${numbers.map((n) => `${n} 0 `).join('').length} /Length ${length} >>\nstream\n${numbers.map((n) => `${n} 0 `).join('')}<< >>\nendstream`;
test('muitos pacotes de objetos antigos com o tamanho errado: cada um é lido só até o fim dele, e o que há neles conta', async () => {
  const make = (inside) => saved(2, () => {
    const objects = sheets(lost);
    for (let k = 0; k < 400; k++) objects[100 + k] = pack([600 + k], '99 0 R');
    objects[399] = pack([inside], '99 0 R');
    objects[99] = '1';
    objects[700] = { data: ' '.repeat(2e6) };
    return objects;
  }).bytes;
  const bytes = make(5000);
  const { result, starts, searched } = await measured(bytes);
  assert.ok(result);
  assert.ok(starts.length < 20, `${starts.length} leituras sem limite`);
  assert.ok(searched < bytes.length * 3, `${searched} de ${bytes.length}`);
  assert.equal((await measured(make(90))).result, null, 'o objeto citado está num pacote');
});

for (const [what, object] of Object.entries({
  'um dicionário ilegível que pode ser um pacote': '<< /Type /ObjStm /N 1 /First 5 (x) >>\nstream\n90 0 << >>\nendstream',
  'um dicionário ilegível com o nome escrito de outro jeito': '<< /Type /Obj#53tm /N 1 (x) >>\nstream\n90 0 << >>\nendstream',
})) {
  test(`na dúvida, recusado: ${what}`, async () => {
    assert.equal((await measured(makeRawPdf(sheets({ ...lost, more: { 10: object } })).bytes)).result, null);
  });
}
test('dicionário ilegível que não é pacote, dicionário maior que o primeiro pedaço lido e sumário com /First não atrapalham', async () => {
  const more = { 10: '<< /Title (x) (y) 3 >>', 11: `<< /Lista [${'9 0 R '.repeat(20000)}] >>`, 12: '<< /Type /Outlines /First 13 0 R /Last 13 0 R >>', 13: '<< /Title (a) >>' };
  assert.ok((await measured(makeRawPdf(sheets({ ...lost, more })).bytes)).result);
});

// ---------- Aba aberta na versão anterior ----------

// Os módulos que a aba já carregou continuam os antigos. O antigo aqui é o de agora só com os nomes que a versão no ar exporta.
const LIVE = JSON.parse(readFileSync(new URL('fixtures/versao-no-ar.json', import.meta.url), 'utf8'));
for (const [old, gone, works] of [['pdf-usage.js', 'walker', false], ['pdf-append.js', 'write', false], ['pdf-render.js', 'discard', true]]) {
  test(`aba aberta na versão anterior, com o ${old} dela: ${works ? 'o PDF sai' : 'a página com tarja é recusada com a mensagem, como antes'}`, async (context) => {
    const exports = LIVE.modules[old].exports.filter((name) => name !== gone); // depois de publicar, a versão no ar já tem o nome
    const url = new URL(`../web/js/${old}`, import.meta.url).href;
    let used = 0;
    const hooks = registerHooks({ resolve(specifier, parent, next) {
      if (!parent.parentURL?.endsWith(`?aba=${old}`)) return next(specifier, parent);
      if (specifier === './pdf-absent.js') return { ...next(specifier, parent), url: new URL(`../web/js/pdf-absent.js?aba=${old}`, import.meta.url).href };
      if (specifier !== `./${old}`) return next(specifier, parent);
      used++;
      return { url: `data:text/javascript,${encodeURIComponent(`export { ${exports.join(', ')} } from '${url}';`)}`, format: 'module', shortCircuit: true };
    } });
    context.after(() => { hooks.deregister(); openTab = null; });
    openTab = await import(`../web/js/pdf-open.js?aba=${old}`);
    const bytes = makeRawPdf(sheets(ABSENT['o nome não está na lista'])).bytes;
    if (works) {
      await deps.saveRedactions(await open(bytes), [COVER]);
      assert.equal((await generate()).length, 1, said());
    } else {
      await refuses(bytes);
    }
    assert.ok(used, `o ${old} antigo foi usado`);
  });
}
