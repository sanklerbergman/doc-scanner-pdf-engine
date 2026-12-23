// Cada PDF gerado leva só o que as páginas dele mostram (#58): imagens, blocos de texto, fontes, padrões e máscaras de uma
// lista de recursos dividida entre as páginas. A busca é nos objetos todos do arquivo, usados ou não, descompactados:
// "Copiar texto" e a lista de imagens de um leitor não mostram o que ficou sem uso.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';
import { openPdf, copyPages, PdfDict, PdfStream } from '../web/js/pdf-reader.js';
import { contentNames, unusedObjects } from '../web/js/pdf-usage.js';
import { readForm } from '../web/js/pdf-form.js';
import { compressObjects } from '../web/js/pdf-compress.js';
import { protectPdf } from '../web/js/pdf-crypt.js';
import { openCertificate } from '../web/js/sign.js';
import { layoutPage } from '../web/js/pdf.js';
import { rotateEdits } from '../web/js/edits.js';
import '../web/js/edit-types.js';
import { makeRawPdf } from './helpers/pdf.js';
import { buildPdf, qpdfCheck } from './helpers/qpdf.js';

const fixture = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const JPEG = fixture('gray-16x24.jpg');
const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');
const PASSWORD = 'senha-de-teste';
const FORMATS = ['normal', 'comprimido', 'com senha', 'assinado', 'assinado com senha'];

// Imagem RGB sem perda com um marcador nos pixels. A largura é só dela: recodificada, ela é reconhecida pelo tamanho.
function picture(marker, width) {
  const data = Uint8Array.from({ length: width * 30 * 3 }, (_, i) => (i * 7919 + (i >> 3) * 104729 + width) % 251);
  data.set(Buffer.from(marker, 'latin1'), 90);
  return { dict: `/Type /XObject /Subtype /Image /Width ${width} /Height 30 /ColorSpace /DeviceRGB /BitsPerComponent 8`, data, deflate: true };
}
const block = (marker, extra = '/Resources << /Font << /F1 30 0 R >> >>') => (
  { dict: `/Type /XObject /Subtype /Form /BBox [0 0 400 100] ${extra}`, data: `BT /F1 14 Tf 5 5 Td (${marker}) Tj ET`, deflate: true });

const WIDTHS = { 1: 41, 2: 42, 3: 43, logo: 44 };
const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

// Três páginas com uma lista só: cada uma com a própria imagem e o próprio bloco de texto, e um logotipo nas três.
const sharedObjects = (tag = '') => ({
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 /MediaBox [0 0 600 800] >>',
  ...Object.fromEntries([1, 2, 3].map((n) => [n + 2, `<< /Type /Page /Parent 2 0 R /Resources 9 0 R /Contents ${n + 5} 0 R >>`])),
  ...Object.fromEntries([1, 2, 3].map((n) => [n + 5, {
    data: `q 200 0 0 150 50 500 cm /Im${n} Do Q q 1 0 0 1 50 400 cm /Fm${n} Do Q q 50 0 0 40 500 740 cm /Logo Do Q BT /F1 12 Tf 50 300 Td (PAGINA-${n}${tag}) Tj ET`, deflate: true }])),
  9: `<< /Font << /F1 30 0 R >> /XObject << ${[1, 2, 3].map((n) => `/Im${n} ${n + 9} 0 R /Fm${n} ${n + 19} 0 R`).join(' ')} /Logo 13 0 R >> >>`,
  ...Object.fromEntries([1, 2, 3].map((n) => [n + 9, picture(`IMAGEM-${n}${tag}`, WIDTHS[n])])),
  13: picture(`LOGOTIPO${tag}`, WIDTHS.logo),
  ...Object.fromEntries([1, 2, 3].map((n) => [n + 19, block(`BLOCO-${n}${tag}`)])),
  30: FONT,
});

// Tudo o que está nos objetos do arquivo, usados ou não: o texto dos dicionários e os streams descompactados.
async function contentsOf(bytes, password) {
  const doc = await openPdf(bytes, { password: password ?? null });
  const text = [];
  const widths = [];
  const show = (value) => {
    if (value instanceof PdfDict) for (const [key, item] of value) { text.push(key); show(item); }
    else if (Array.isArray(value)) value.forEach(show);
    else if (value?.bytes) text.push(latin1(value.bytes));
    else text.push(String(value?.value ?? ''));
  };
  for (const [num, entry] of doc.entries) {
    if (!entry.type) continue;
    const value = doc.object(num);
    if (!(value instanceof PdfStream)) { show(value); continue; }
    show(value.dict);
    const flate = value.dict.get('Filter')?.value === 'FlateDecode';
    text.push(latin1(flate ? inflateSync(value.data) : value.data));
    if (value.dict.get('Subtype')?.value === 'Image') widths.push(value.dict.get('Width'));
  }
  if (!password) assert.equal(latin1(bytes).match(/^\d+ \d+ obj\b/gm).length, [...doc.entries.values()].filter(({ type }) => type).length);
  return { doc, text: text.join('\n'), widths: widths.sort() };
}

let signer = null;
/**
 * Os PDFs como o app monta: as páginas tarjadas (covered) entram como imagem, e as outras são copiadas do PDF de origem.
 * @param {Array<Array<[object, number]>>} groups cada arquivo, com [documento, página a partir de 1]
 */
async function generate(groups, { covered = [], format = 'normal', edits, ocr } = {}) {
  const files = [];
  for (const group of groups) {
    const copies = new Map();
    for (const doc of new Set(group.map(([each]) => each))) {
      const indices = group.filter(([each, n]) => each === doc && !covered.includes(n)).map(([, n]) => n - 1);
      const replace = format === 'comprimido'
        ? await compressObjects(doc, indices, { encode: async ({ pixels }) => ({ data: JPEG, width: pixels.width, height: pixels.height }) }) : undefined;
      copies.set(doc, copyPages(doc, indices, { replace, edits, ocr }));
    }
    const pages = group.map(([doc, n]) => (covered.includes(n)
      ? { jpeg: JPEG, ...layoutPage(16, 24, 'a4', 0) }
      : { copy: { source: copies.get(doc), page: copies.get(doc).pages.get(n - 1) } }));
    let bytes;
    const password = format.endsWith('com senha') ? PASSWORD : undefined;
    if (format.startsWith('assinado')) {
      signer ??= await openCertificate(fixture('certificados/titular-aes.pfx'), 'senha-de-teste');
      bytes = await signer.sign(pages, new Date(), { password, stamp: { page: 'last', position: 'bottom-right' } });
    } else {
      bytes = buildPdf(pages);
      if (password) bytes = (await protectPdf(bytes, password)).bytes;
    }
    qpdfCheck(bytes, password);
    const file = await contentsOf(bytes, password);
    assert.deepEqual(unusedObjects(file.doc), [], 'a conferência final passa');
    files.push(file);
  }
  return files;
}

// O arquivo tem o que é destas páginas (e o logotipo) e nada das outras.
function assertOnly(file, pages, { tag = '', logo = true, compressed = false } = {}) {
  for (const n of [1, 2, 3]) {
    const has = pages.includes(n);
    for (const marker of [`BLOCO-${n}${tag}`, `PAGINA-${n}${tag}`]) assert.equal(file.text.includes(marker), has, `${marker}: ${has}`);
    if (!compressed) assert.equal(file.text.includes(`IMAGEM-${n}${tag}`), has, `IMAGEM-${n}${tag}: ${has}`);
    assert.equal(file.widths.includes(WIDTHS[n]), has, `imagem de largura ${WIDTHS[n]}: ${has}`);
  }
  assert.equal(file.widths.includes(WIDTHS.logo), logo, `logotipo: ${logo}`);
}

const shared = (tag) => openPdf(makeRawPdf(sharedObjects(tag)).bytes);

test('a busca acha tudo na origem, usado ou não', async () => {
  const origin = await contentsOf(makeRawPdf(sharedObjects()).bytes);
  assertOnly(origin, [1, 2, 3]);
  assert.ok(origin.text.includes('LOGOTIPO'));
  // Só uma página na árvore: as imagens e os blocos das outras continuam no arquivo, sem uso, e a busca acha.
  const lone = await contentsOf(makeRawPdf({ ...sharedObjects(), 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 600 800] >>' }).bytes);
  assertOnly(lone, [1, 2, 3]);
});

// [exemplo, arquivos, páginas que viram imagem, o que cada arquivo pode ter]
const EXAMPLES = [
  ['Tarja na página 1, com as três no arquivo', [[1, 2, 3]], [1], [[2, 3]]],
  ['Substituir na página 1, com as três no arquivo', [[1, 2, 3]], [1], [[2, 3]]],
  ['Trocar texto na página 1, com as três no arquivo', [[1, 2, 3]], [1], [[2, 3]]],
  ['página 2 removida', [[1, 3]], [], [[1, 3]]],
  ['um PDF por página: o logotipo nos três', [[1], [2], [3]], [], [[1], [2], [3]]],
  ['intervalos "1, 3"', [[1], [3]], [], [[1], [3]]],
  ['Tarja na página 1 e um PDF por página', [[1], [2], [3]], [1], [[], [2], [3]]],
  ['Tarja nas páginas 1 e 2, em lugares diferentes', [[1, 2, 3]], [1, 2], [[3]]],
];
for (const [name, groups, covered, expected] of EXAMPLES) {
  test(`recursos divididos: ${name}`, async () => {
    for (const format of FORMATS) {
      const doc = await shared();
      const files = await generate(groups.map((group) => group.map((n) => [doc, n])), { covered, format });
      files.forEach((file, i) => assertOnly(file, expected[i], { logo: expected[i].length > 0, compressed: format === 'comprimido' }));
    }
  });
}

test('recursos divididos: juntar dois PDFs sem mexer leva tudo dos dois', async () => {
  for (const format of FORMATS) {
    const [a, b] = [await shared('-A'), await shared('-B')];
    const [file] = await generate([[[a, 1], [a, 2], [a, 3], [b, 1], [b, 2], [b, 3]]], { format });
    for (const tag of ['-A', '-B']) assertOnly(file, [1, 2, 3], { tag, compressed: format === 'comprimido' });
    assert.equal(file.widths.length, 8);
  }
});

test('página com edição ou OCR: a lista dela leva só o que é dela, e as outras não mudam', async () => {
  const doc = await shared();
  const edits = new Map([[0, { edits: rotateEdits([{ type: 'rect', x0: 0.1, y0: 0.2, x1: 0.4, y1: 0.3, color: '#dc2626', width: 2 }], 0), rotation: 0 }]]);
  const ocr = new Map([[1, { words: [{ text: 'LIDO', x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.14, baseline: 0.135, size: 0.04, last: true }], rotation: 0 }]]);
  const [file] = await generate([[[doc, 1], [doc, 2]]], { edits, ocr });
  assertOnly(file, [1, 2]);
  const [first] = await generate([[[doc, 1]]], { edits, ocr });
  assertOnly(first, [1]);
});

// ---------- Listas dentro de listas ----------

// Uma página que desenha só /Usado de cada tipo de lista, com a mesma lista cheia de outros que ninguém chama. Cada
// objeto tem um marcador; os que ficam de fora se chamam SOBRA-….
const page = (resources, content, objects) => openPdf(makeRawPdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 600 800] >>',
  3: `<< /Type /Page /Parent 2 0 R /Resources ${resources} /Contents 4 0 R >>`,
  4: { data: content, deflate: true },
  30: FONT,
  ...objects,
}).bytes);

const NESTED = {
  'bloco dentro de bloco': {
    resources: '<< /XObject << /A 5 0 R /X 8 0 R >> >>', content: '/A Do',
    objects: {
      5: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 9 9] /Resources << /XObject << /B 6 0 R /C 7 0 R >> /Font << /F1 30 0 R >> >>', data: '/B Do', deflate: true },
      6: block('USADO-dentro'), 7: block('SOBRA-dentro'), 8: block('SOBRA-fora'),
    },
  },
  'bloco sem lista própria usa a da página': {
    resources: '<< /Font << /F1 30 0 R /F2 31 0 R >> /XObject << /A 5 0 R /B 6 0 R /C 7 0 R >> >>', content: '/A Do',
    objects: {
      5: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 9 9]', data: '/B Do', deflate: true },
      6: block('USADO-herdado', ''), 7: block('SOBRA-herdado'),
      31: '<< /Type /Font /Subtype /Type1 /BaseFont /SOBRA-fonte >>',
    },
  },
  'lista herdada do nó de cima': {
    resources: 'null', content: '/A Do',
    objects: {
      2: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 600 800] /Resources << /XObject << /A 5 0 R /B 6 0 R >> >> >>',
      3: '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
      5: block('USADO-de-cima'), 6: block('SOBRA-de-cima'),
    },
  },
  'padrão, com a lista dele': {
    resources: '<< /Pattern << /P1 5 0 R /P2 6 0 R >> >>', content: '/Pattern cs /P1 scn 0 0 99 99 re f',
    objects: {
      5: { dict: '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9 9] /XStep 9 /YStep 9 /Resources << /XObject << /A 7 0 R /B 8 0 R >> >>', data: '/A Do %USADO-padrao', deflate: true },
      6: { dict: '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9 9] /XStep 9 /YStep 9 /Resources << >>', data: '%SOBRA-padrao', deflate: true },
      7: block('USADO-no-padrao'), 8: block('SOBRA-no-padrao'),
    },
  },
  'máscara do estado gráfico': {
    resources: '<< /ExtGState << /G1 << /SMask << /Type /Mask /S /Luminosity /G 5 0 R >> >> /G2 << /SMask << /Type /Mask /S /Luminosity /G 6 0 R >> >> >> >>',
    content: '/G1 gs 0 0 99 99 re f',
    objects: {
      5: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 9 9] /Group << /S /Transparency /CS /DeviceGray >> /Resources << /XObject << /A 7 0 R /B 8 0 R >> >>', data: '/A Do', deflate: true },
      6: block('SOBRA-mascara'), 7: block('USADO-na-mascara'), 8: block('SOBRA-na-mascara'),
    },
  },
  'máscara da imagem': {
    resources: '<< /XObject << /A 5 0 R /B 7 0 R >> >>', content: '/A Do',
    objects: {
      5: { ...picture('USADO-imagem', 20), dict: `${picture('', 20).dict} /SMask 6 0 R /Alternates [<< /Image 9 0 R >>]` },
      6: { dict: '/Type /XObject /Subtype /Image /Width 12 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8', data: 'USADO-SMASK.' },
      7: { ...picture('SOBRA-imagem', 21), dict: `${picture('', 21).dict} /SMask 8 0 R` },
      8: { dict: '/Type /XObject /Subtype /Image /Width 12 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8', data: 'SOBRA-SMASK.' },
      9: picture('SOBRA-alternativa', 22),
    },
  },
  'fonte Type3, com a lista dela': {
    resources: '<< /Font << /T1 5 0 R /T2 6 0 R >> >>', content: 'BT /T1 12 Tf (a) Tj ET',
    objects: {
      5: '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 9 9] /FontMatrix [0.1 0 0 0.1 0 0] /FirstChar 97 /LastChar 97 /Widths [9] /Encoding << /Differences [97 /a] >> /CharProcs << /a 7 0 R >> /Resources << /XObject << /A 8 0 R /B 9 0 R >> >> >>',
      6: '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 9 9] /FontMatrix [0.1 0 0 0.1 0 0] /FirstChar 97 /LastChar 97 /Widths [9] /Encoding << /Differences [97 /a] >> /CharProcs << /a 10 0 R >> /Resources << >> >>',
      7: { data: '9 0 d0 /A Do %USADO-letra', deflate: true }, 8: block('USADO-na-letra'), 9: block('SOBRA-na-letra'),
      10: { data: '9 0 d0 %SOBRA-letra', deflate: true },
    },
  },
  'cor, degradê e marcação': {
    resources: '<< /ColorSpace << /C1 [/Indexed /C2 1 5 0 R] /C2 [/ICCBased 6 0 R] /C3 [/Indexed /DeviceGray 1 7 0 R] >> /Shading << /S1 << /ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 1 1] /Function 8 0 R >> /S2 << /ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 1 1] /Function 9 0 R >> >> /Properties << /M1 << /Rotulo (USADO-marca) >> /M2 << /Rotulo (SOBRA-marca) >> >> >>',
    content: '/Span /M1 BDC /C1 cs 0 sc 0 0 9 9 re f /S1 sh EMC',
    objects: {
      5: { data: 'USADO-' }, 6: { dict: '/N 3 /Alternate /DeviceRGB', data: 'USADO-perfil', deflate: true }, 7: { data: 'SOBRA-paleta' },
      8: { dict: '/FunctionType 4 /Domain [0 1] /Range [0 1]', data: '{ 1 mul } %USADO-funcao' },
      9: { dict: '/FunctionType 4 /Domain [0 1] /Range [0 1]', data: '{ 1 mul } %SOBRA-funcao' },
    },
  },
  'referências ao lado, que nada desenha': {
    resources: '<< /XObject << /A 5 0 R >> /SOBRA-lista 6 0 R >>', content: '/A Do',
    objects: {
      5: block('USADO-bloco', '/Resources << /Font << /F1 31 0 R >> >> /PieceInfo << /App << /Private 6 0 R >> >> /Metadata 7 0 R /AF [7 0 R] /OPI 6 0 R /StructParent 1 /Parent 3 0 R'),
      6: block('SOBRA-guardado'), 7: { data: 'SOBRA-metadados' },
      31: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Origem 6 0 R >>',
    },
  },
};
for (const [name, { resources, content, objects }] of Object.entries(NESTED)) {
  test(`só o que é usado: ${name}`, async () => {
    const doc = await page(resources, content, objects);
    const origin = await contentsOf(doc.bytes);
    const used = [...new Set(origin.text.match(/USADO-[\w-]*/g))];
    assert.ok(used.length && origin.text.includes('SOBRA-'));
    for (const format of FORMATS) {
      const [file] = await generate([[[doc, 1]]], { format });
      assert.doesNotMatch(file.text, /SOBRA/, format);
      for (const marker of used) if (format !== 'comprimido' || !marker.endsWith('imagem')) assert.ok(file.text.includes(marker), `${format}: ${marker}`);
    }
  });
}

// ---------- Página que não dá para ler ----------

test('conteúdo que o app não lê: a página fica marcada e não é copiada, sozinha nem com as outras', async () => {
  const cases = {
    'filtro desconhecido': { 6: { dict: '/Filter /BrotliDecode', data: 'xxxx' } },
    'operador que não existe': { 6: { data: '/Im1 Do 1 2 inventado' } },
    'texto sem fim': { 6: { data: '/Im1 Do (sem fim' } },
    'bloco que não dá para ler': { 20: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 9 9] /Filter /BrotliDecode', data: 'xxxx' } },
    'o mesmo objeto com dois papéis': { 20: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 9 9] /Resources << /Pattern << /P 20 0 R >> >>', data: '/P scn' } },
  };
  for (const [name, change] of Object.entries(cases)) {
    const doc = await openPdf(makeRawPdf({ ...sharedObjects(), ...change }).bytes);
    assert.deepEqual([...doc.unreadable], [0], name);
    assert.throws(() => copyPages(doc, [0, 1]), /separar o que cada página/, name);
    // Como imagem (o que o app faz com ela), nada dela vai, nem pela lista das outras.
    const [file] = await generate([[[doc, 1], [doc, 2]]], { covered: [1] });
    assertOnly(file, [2]);
  }
});

test('nomes que um conteúdo chama: comentários, textos, listas e imagem embutida não confundem', () => {
  const names = (text) => Object.fromEntries(Object.entries(contentNames(Buffer.from(text, 'latin1'))).filter(([, set]) => set.size).map(([key, set]) => [key, [...set]]));
  assert.deepEqual(names('/A#20B Do % /Nao Do\n(/Nao Do \\) /Nao Do) Tj [(/Nao) 3 <2f4e>] TJ'), { XObject: ['A B'] });
  assert.deepEqual(names('/F1 12 Tf/G1 gs/Cs1 CS/Cs2 cs/P1 scn 0.5 /P2 SCN/S1 sh'),
    { Font: ['F1'], ExtGState: ['G1'], ColorSpace: ['Cs1', 'Cs2'], Pattern: ['P1', 'P2'], Shading: ['S1'] });
  assert.deepEqual(names('/Span << /ActualText (x) /MCID 1 >> BDC EMC /OC /M1 BDC EMC /P /M2 DP'), { Properties: ['M1', 'M2'] });
  assert.deepEqual(names('BI /W 4 /H 1 /CS /Cs9 /BPC 8 ID \x01 EI\x02\xff EI Q /Im1 Do'), { ColorSpace: ['Cs9'], XObject: ['Im1'] });
  assert.deepEqual(names('BX /X1 novidade EX /Im1 Do'), { XObject: ['Im1'] });
});

// ---------- Conferência final ----------

test('conferência final: acha o objeto que nenhuma página usa, solto, na lista, numa chave a mais ou noutro bloco', async () => {
  const doc = await shared();
  const copy = copyPages(doc, [0]);
  const good = buildPdf([{ copy: { source: copy, page: copy.pages.get(0) } }]);
  assert.deepEqual(unusedObjects(await openPdf(good)), []);

  const lone = (change) => makeRawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /XObject << /A 5 0 R >> >> /Contents 4 0 R >>',
    4: { data: '/A Do' }, 5: block('BLOCO'), 30: FONT, ...change,
  }).bytes;
  assert.deepEqual(unusedObjects(await openPdf(lone({}))), []);
  const bad = {
    'solto no arquivo': { 6: block('SOBRA') },
    'na lista da página': { 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /XObject << /A 5 0 R /B 6 0 R >> >> /Contents 4 0 R >>', 6: block('SOBRA') },
    'escrito na própria lista': { 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /XObject << /A 5 0 R >> /Font << /F9 << /Type /Font /Subtype /Type1 /BaseFont /SOBRA >> >> >> /Contents 4 0 R >>' },
    'numa chave a mais da página': { 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /XObject << /A 5 0 R >> >> /Contents 4 0 R /PieceInfo 6 0 R >>', 6: block('SOBRA') },
    'numa chave a mais, sem objeto próprio': { 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /XObject << /A 5 0 R >> >> /Contents 4 0 R /PieceInfo << /App (SOBRA) >> >>' },
    'na lista de um bloco': { 5: block('BLOCO', '/Resources << /Font << /F1 30 0 R >> /XObject << /B 6 0 R >> >>'), 6: block('SOBRA') },
    'no catálogo': { 1: '<< /Type /Catalog /Pages 2 0 R /Names 6 0 R >>', 6: '<< /SOBRA (x) >>' },
    'página que não dá para ler': { 4: { dict: '/Filter /BrotliDecode', data: 'x' } },
  };
  for (const [name, change] of Object.entries(bad)) assert.ok(unusedObjects(await openPdf(lone(change))).length, name);
  // Tabela de objetos quebrada: não é um arquivo que o app gera.
  assert.ok(unusedObjects(await openPdf(Uint8Array.from(Buffer.from(latin1(lone({})).replace(/startxref\n\d+/, 'startxref\n7'), 'latin1')))).length);
});

test('o arquivo nunca fica maior, e o conteúdo da página vai igual, byte a byte', async () => {
  const doc = await shared();
  const copy = copyPages(doc, [0, 1, 2]);
  const again = await openPdf(buildPdf([0, 1, 2].map((i) => ({ copy: { source: copy, page: copy.pages.get(i) } }))));
  for (const i of [0, 1, 2]) {
    const content = (from) => from.resolve(from.pages[i].node.get('Contents')).data;
    assert.deepEqual(content(again), content(doc));
  }
  // Página com a lista dividida continua dividindo a mesma lista.
  assert.equal(again.pages[0].attrs.Resources.num, again.pages[2].attrs.Resources.num);
  assert.ok(deflateSync(again.bytes).length <= deflateSync(doc.bytes).length);
});

test('app: a conferência olha o arquivo pronto (assinado ou com senha) antes de ele ir para o resultado', () => {
  const app = readFileSync(new URL('../web/js/app.js', import.meta.url), 'utf8');
  const order = ['signer.sign(chosen', 'crypt.protectPdf(bytes', 'await checkContents(bytes, password)', 'files.push({ file'].map((part) => app.indexOf(part));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), order.join(' '));
  // A cópia com as listas inteiras (whole) é só da prévia na tela.
  assert.doesNotMatch(app, /whole/);
});

test('prévia (whole): lista de recursos quebrada numa página com anotação não derruba a abertura', async () => {
  const doc = await page('<< /Font 99 0 R /XObject [1] >>', 'q Q', {
    3: '<< /Type /Page /Parent 2 0 R /Resources << /Font 99 0 R /XObject [1] >> /Contents 4 0 R /Annots [5 0 R] >>',
    5: '<< /Type /Annot /Subtype /Stamp /Rect [0 0 99 99] /AP << /N 6 0 R >> >>', 6: block('CARIMBO'),
  });
  for (const whole of [true, false]) {
    const copy = copyPages(doc, [0], { whole });
    assert.match((await contentsOf(buildPdf([{ copy: { source: copy, page: copy.pages.get(0) } }]))).text, /CARIMBO/);
  }
});

// ---------- Valor de campo de formulário ----------

// Um campo na página 1, um com um lugar em cada página e um só na 2, já preenchidos, com o valor em /V, /DV, /RV e na
// aparência, que está também na lista de recursos da página 1.
const appearance = (marker) => ({ dict: '/Type /XObject /Subtype /Form /BBox [0 0 300 20] /Resources << /Font << /F1 30 0 R >> >>', data: `/Tx BMC BT /F1 12 Tf 2 5 Td (${marker}) Tj ET EMC`, deflate: true });
const widget = (n, page, more) => `<< /Type /Annot /Subtype /Widget /F 4 /P ${page} 0 R /Rect [50 ${n * 20} 350 ${n * 20 + 20}] /AP << /N ${n + 10} 0 R >> ${more} >>`;
const formPdf = () => makeRawPdf({
  1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [10 0 R 11 0 R 14 0 R] /DA (/F1 12 Tf 0 g) /DR << /Font << /F1 30 0 R >> >> >> >>',
  2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 600 800] >>',
  3: '<< /Type /Page /Parent 2 0 R /Resources << /XObject << /X1 20 0 R /X2 22 0 R /X3 24 0 R >> >> /Annots [10 0 R 12 0 R] >>',
  4: '<< /Type /Page /Parent 2 0 R /Resources << >> /Annots [13 0 R 14 0 R] >>',
  10: widget(10, 3, '/FT /Tx /T (um) /V (ANTIGO-um) /DV (ANTIGO-um) /RV (ANTIGO-um)'),
  11: '<< /FT /Tx /T (dois) /V (ANTIGO-dois) /DV (ANTIGO-dois) /Kids [12 0 R 13 0 R] >>',
  12: widget(12, 3, '/Parent 11 0 R'), 13: widget(13, 4, '/Parent 11 0 R'),
  14: widget(14, 4, '/FT /Tx /T (tres) /V (ANTIGO-tres)'),
  20: appearance('ANTIGO-um'), 22: appearance('ANTIGO-dois'), 23: appearance('ANTIGO-dois'), 24: appearance('ANTIGO-tres'),
  30: FONT,
}).bytes;

test('campo já preenchido: trocado ou apagado, o valor de antes não vai; com a página removida, o campo dela não vai', async () => {
  // O app escreve o valor novo em hexadecimal: a busca olha os dois jeitos.
  const found = ({ text }) => [...new Set(`${text}\n${[...text.matchAll(/<([0-9a-f]+)>/gi)].map(([, hex]) => latin1(Buffer.from(hex, 'hex'))).join('\n')}`.match(/(ANTIGO|NOVO)-\w+/g) ?? [])].sort();
  assert.deepEqual(found(await contentsOf(formPdf())), ['ANTIGO-dois', 'ANTIGO-tres', 'ANTIGO-um']);
  const output = async (value, indices, compress) => {
    const doc = await openPdf(formPdf());
    const form = await readForm(doc);
    if (value !== null) for (const field of form.fields) form.setValue(field.id, value);
    const replace = compress ? await compressObjects(doc, indices, { encode: async () => null }) : undefined;
    const copy = copyPages(doc, indices, { fill: form.fill(), replace });
    return found(await contentsOf(buildPdf(indices.map((i) => ({ copy: { source: copy, page: copy.pages.get(i) } })))));
  };
  for (const compress of [false, true]) {
    assert.deepEqual(await output('NOVO-valor', [0, 1], compress), ['NOVO-valor'], 'trocado');
    assert.deepEqual(await output('', [0, 1], compress), [], 'apagado');
    assert.deepEqual(await output(null, [0], compress), ['ANTIGO-dois', 'ANTIGO-um'], 'sem a página 2');
    assert.deepEqual(await output(null, [1], compress), ['ANTIGO-dois', 'ANTIGO-tres'], 'sem a página 1');
    assert.deepEqual(await output('NOVO-valor', [0], compress), ['NOVO-valor'], 'trocado, sem a página 2');
  }
});
