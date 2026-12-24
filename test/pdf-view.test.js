// O que uma página mostra de um objeto que divide com outra: a cópia, a página que vira imagem e a conferência do arquivo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { openPdf, copyPages, PdfStream } from '../web/js/pdf-reader.js';
import { unusedObjects, OWN_LIMITS } from '../web/js/pdf-usage.js';
import { pagesToDraw, hiddenLeft } from '../web/js/pdf-view.js';
import { compressObjects } from '../web/js/pdf-compress.js';
import { layoutPage } from '../web/js/pdf.js';
import { makeRawPdf } from './helpers/pdf.js';
import { buildPdf, qpdfCheck } from './helpers/qpdf.js';

const fixture = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const JPEG = fixture('gray-16x24.jpg');
const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');
const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
const picture = (marker, extra = '') => {
  // Ruído: pesada o bastante para a compressão trocar por um JPEG.
  let seed = 7;
  const data = Uint8Array.from({ length: 40 * 30 * 3 }, () => (seed = (seed * 48271) % 2147483647) & 255);
  data.set(Buffer.from(marker, 'latin1'), 90);
  return { dict: `/Type /XObject /Subtype /Image /Width 40 /Height 30 /ColorSpace /DeviceRGB /BitsPerComponent 8 ${extra}`, data, deflate: true };
};
const block = (data, extra = '/BBox [0 0 100 100] /Resources << >>') => ({ dict: `/Type /XObject /Subtype /Form ${extra}`, data });

/** Páginas de 600 x 800, cada uma com o próprio conteúdo: [conteúdo, lista de recursos, mais chaves]. */
const book = (pages, objects = {}) => openPdf(makeRawPdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: `<< /Type /Pages /Kids [${pages.map((_, i) => `${i + 10} 0 R`).join(' ')}] /Count ${pages.length} /MediaBox [0 0 600 800] >>`,
  ...Object.fromEntries(pages.flatMap(([content, resources, more = ''], i) => [
    [i + 10, `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 9 0 R >> ${resources} >> /Contents ${typeof content === 'number' ? content : i + 30} 0 R ${more} >>`],
    ...(typeof content === 'number' ? [] : [[i + 30, { data: content }]])])),
  9: FONT, ...objects,
}).bytes);

/** O arquivo com estas páginas (a partir de 0), como o app monta; covered: as que têm tarja. */
async function output(doc, indices, { covered = [], compress = false, force = false } = {}) {
  const hidden = [...doc.pages.keys()].filter((i) => !indices.includes(i) || covered.includes(i));
  const wanted = indices.filter((i) => !covered.includes(i));
  const drawn = force ? new Set() : await pagesToDraw(doc, wanted, hidden);
  const copied = wanted.filter((i) => !drawn.has(i));
  const replace = compress ? await compressObjects(doc, copied, { encode: async () => ({ data: JPEG, width: 16, height: 24 }) }) : undefined;
  const copy = copyPages(doc, copied, { replace });
  const bytes = buildPdf(indices.map((i) => (copied.includes(i) ? { copy: { source: copy, page: copy.pages.get(i) } } : { jpeg: JPEG, ...layoutPage(16, 24, 'a4', 0) })));
  qpdfCheck(bytes);
  const result = await openPdf(bytes, OWN_LIMITS);
  assert.deepEqual(unusedObjects(result), []);
  const left = await hiddenLeft(result, [{ doc, hidden,
    pages: indices.flatMap((i, p) => (copied.includes(i) ? [p] : [])),
    versions: [...replace ?? []].map(([num, { data }]) => [data, doc.object(num).data]) }]);
  const text = [...result.entries.keys()].map((num) => result.object(num)).filter((value) => value instanceof PdfStream)
    .map(({ dict, data }) => latin1(dict.get('Filter')?.value === 'FlateDecode' ? inflateSync(data) : data)).join('\n');
  return { drawn: [...drawn], left, text, replaced: replace?.size ?? 0 };
}

// ---------- Uma imagem que atravessa a quebra de página ----------

// Como o Chrome imprime: as medidas de ponta-cabeça, um recorte com a área da folha e a imagem inteira em cada página
// por onde ela passa, deslocada para o pedaço certo aparecer.
const printed = () => {
  const sheet = (inside) => `.23999999 0 0 -.23999999 0 792 cm\nq\n115.625 115.625 2316.6992 3066.6992 re\nW* n\n${inside}Q\n`;
  const slice = (y) => sheet(`q\n1562.5 0 0 -8125 140.625 ${y} cm\n/G3 gs\n/Figure <</MCID 0 >>BDC\n/X8 Do\nEMC\nQ\n`);
  const text = (word) => sheet(`q\n3.125 0 0 3.125 115.625 115.625 cm\nBT\n/F1 16 Tf\n1 0 0 -1 8 30 Tm\n(${word}) Tj\nET\nQ\n`);
  const lists = '/ExtGState << /G3 << /ca 1 /BM /Normal >> >> /XObject << /X8 8 0 R >>';
  return book([text('INICIO'), slice('8240.625'), slice('5171.875'), slice('2103.125'), text('FIM')]
    .map((content) => [content, content.includes('/X8') ? lists : '', '/MediaBox [0 0 612 792]']), { 8: picture('NA-QUEBRA') });
};

test('PDF impresso pelo navegador, com uma imagem que atravessa a quebra: tarjar, remover, separar e intervalos', async () => {
  const doc = await printed(); // cinco páginas; a imagem começa na 2 e termina na 4
  const all = [0, 1, 2, 3, 4];
  const cases = {
    'tarja na página 2': [all, [1], [2, 3]], 'página 2 removida': [[0, 2, 3, 4], [], [2, 3]],
    'uma por arquivo, a 3': [[2], [], [2]], 'intervalo 3-5': [[2, 3, 4], [], [2, 3]],
    'página 1 removida': [[1, 2, 3, 4], [], []], 'tudo': [all, [], []],
  };
  for (const [name, [indices, covered, drawn]] of Object.entries(cases)) {
    const file = await output(doc, indices, { covered });
    assert.deepEqual(file.drawn, drawn, name);
    assert.deepEqual(file.left, [], name);
    assert.equal(file.text.includes('NA-QUEBRA'), !drawn.length, name);
    assert.equal(file.text.includes('FIM'), indices.includes(4), name);
    // Sem a regra, a conferência do arquivo pronto acusa as mesmas páginas.
    if (drawn.length) assert.ok((await output(doc, indices, { covered, force: true })).left.length, `${name}: conferência`);
  }
});

const ROUND = 'q 100 100 m 100 400 500 400 500 100 c h W n';
const SPLIT = {
  '/Im no pé da página 1 e no alto da 2': [
    ['q 400 0 0 600 100 -300 cm /Im Do Q', '/XObject << /Im 5 0 R >>'], ['q 400 0 0 600 100 500 cm /Im Do Q', '/XObject << /Im 5 0 R >>']],
  'gravada duas vezes': [
    ['q 400 0 0 600 100 -300 cm /Im Do Q', '/XObject << /Im 5 0 R >>'], ['q 400 0 0 600 100 500 cm /Im Do Q', '/XObject << /Im 6 0 R >>']],
  'com recorte (W n)': [
    ['q 100 100 400 200 re W n 400 0 0 600 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>'], ['q 100 300 400 400 re W* n 400 0 0 600 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>']],
  'com recorte redondo': [
    ['q 400 0 0 300 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>'], ['q 100 100 m 100 400 500 400 500 100 c h W n 400 0 0 300 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>']],
  'dentro de um bloco com BBox menor': [
    ['q 400 0 0 300 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>'], ['/B Do', '/XObject << /B 7 0 R >>']],
  'girada': [
    ['q 400 0 0 300 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>'], ['q 0.8 0.6 -0.6 0.8 500 600 cm 400 0 0 300 0 0 cm /Im Do Q', '/XObject << /Im 5 0 R >>']],
  'com transparência total': [
    ['q 400 0 0 300 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>'], ['q /G0 gs 400 0 0 300 100 100 cm /Im Do Q', '/ExtGState << /G0 << /ca 0 >> >> /XObject << /Im 5 0 R >>']],
  'num pixel': [
    ['q 400 0 0 300 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>'], ['q 0.1 0 0 0.1 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>']],
  'com uma máscara que a outra não tem': [
    ['q 400 0 0 300 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>'], ['q 400 0 0 300 100 100 cm /Im Do Q', '/XObject << /Im 8 0 R >>']],
  'num padrão': [
    ['q 400 0 0 300 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>'], ['/Pattern cs /P scn 0 0 50 50 re f', '/Pattern << /P 20 0 R >>']],
  'numa máscara': [
    ['q 400 0 0 300 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>'], ['/G1 gs 0 0 50 50 re f', '/ExtGState << /G1 << /SMask << /S /Luminosity /G 7 0 R >> >> >>']],
  'no mesmo lugar, com outra máscara': [
    ['q /G2 gs 400 0 0 300 100 100 cm /Im Do Q', '/ExtGState << /G2 << /SMask << /S /Luminosity /G 50 0 R >> >> >> /XObject << /Im 5 0 R >>'],
    ['q /G2 gs 400 0 0 300 100 100 cm /Im Do Q', '/ExtGState << /G2 << /SMask << /S /Luminosity /G 51 0 R >> >> >> /XObject << /Im 5 0 R >>']],
  'com o mesmo recorte redondo, transparente só nela': [
    [`${ROUND} 400 0 0 300 100 100 cm /Im Do Q`, '/XObject << /Im 5 0 R >>'],
    [`${ROUND} /G0 gs 400 0 0 300 100 100 cm /Im Do Q`, '/ExtGState << /G0 << /ca 0 >> >> /XObject << /Im 5 0 R >>']],
  'com o mesmo recorte redondo, mascarada só nela': [
    [`${ROUND} 400 0 0 300 100 100 cm /Im Do Q`, '/XObject << /Im 5 0 R >>'],
    [`${ROUND} /G2 gs 400 0 0 300 100 100 cm /Im Do Q`, '/ExtGState << /G2 << /SMask << /S /Luminosity /G 50 0 R >> >> >> /XObject << /Im 5 0 R >>']],
  'no mesmo padrão, numa área menor': [
    ['/Pattern cs /P scn 0 0 500 500 re f', '/Pattern << /P 20 0 R >>'], ['/Pattern cs /P scn 0 0 5 5 re f', '/Pattern << /P 20 0 R >>']],
  'com textos de recorte diferentes': [
    ['BT /F1 90 Tf 7 Tr 100 300 Td (MMMM) Tj ET 400 0 0 300 100 100 cm /Im Do', '/XObject << /Im 5 0 R >>'],
    ['BT /F1 90 Tf 7 Tr 100 300 Td (iiii) Tj ET 400 0 0 300 100 100 cm /Im Do', '/XObject << /Im 5 0 R >>']],
  'com o texto de recorte ligado antes do q': [
    ['7 Tr q BT ET Q q BT /F1 90 Tf 100 300 Td (MMMM) Tj ET 400 0 0 300 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>'],
    ['7 Tr q BT ET Q q BT /F1 90 Tf 100 300 Td (iiii) Tj ET 400 0 0 300 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>']],
  'com um recorte de quatro pontos soltos': [
    ['q 400 0 0 300 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>'],
    ['q 100 100 m 500 100 m 500 400 m 100 400 m W n 400 0 0 300 100 100 cm /Im Do Q', '/XObject << /Im 5 0 R >>']],
  'num bloco igual, com outro limite': [['/B Do', '/XObject << /B 54 0 R >>'], ['/B Do', '/XObject << /B 55 0 R >>']],
  'num bloco igual, girado, com outro limite': [
    ['q 0.8 0.6 -0.6 0.8 300 0 cm /B Do Q', '/XObject << /B 52 0 R >>'], ['q 0.8 0.6 -0.6 0.8 300 0 cm /B Do Q', '/XObject << /B 53 0 R >>']],
};
const SHARED = {
  5: picture('DIVIDIDA'), 6: picture('DIVIDIDA'),
  7: block('q 400 0 0 300 0 0 cm /Im Do Q', '/BBox [0 0 200 300] /Resources << /XObject << /Im 5 0 R >> >>'),
  8: picture('DIVIDIDA', '/SMask 21 0 R'),
  20: { dict: '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 40 30] /XStep 40 /YStep 30 /Resources << /XObject << /Im 5 0 R >> >>', data: 'q 40 0 0 30 0 0 cm /Im Do Q' },
  50: block('1 g 100 100 400 300 re f', '/BBox [0 0 600 800] /Group << /S /Transparency /CS /DeviceGray >>'),
  51: block('1 g 100 100 400 9 re f', '/BBox [0 0 600 800] /Group << /S /Transparency /CS /DeviceGray >>'),
  52: block('q 2000 0 0 2000 -900 -900 cm /Im Do Q', '/BBox [-900 -900 1100 1100] /Resources << /XObject << /Im 5 0 R >> >>'),
  53: block('q 2000 0 0 2000 -900 -900 cm /Im Do Q', '/BBox [-900 -900 1100 100] /Resources << /XObject << /Im 5 0 R >> >>'),
  54: block('q 400 0 0 300 100 100 cm /Im Do Q', '/BBox [0 0 600 800] /Resources << /XObject << /Im 5 0 R >> >>'),
  55: block('q 400 0 0 300 100 100 cm /Im Do Q', '/BBox [0 0 600 150] /Resources << /XObject << /Im 5 0 R >> >>'),
  21: { dict: '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8', data: '\x00\xff' },
};
for (const [name, pages] of Object.entries(SPLIT)) {
  test(`imagem que a página só mostra em parte: ${name}`, async () => {
    const doc = await book([...pages, ['BT /F1 12 Tf 50 300 Td (OUTRA) Tj ET', '']], SHARED);
    assert.equal(doc.unreadable.size, 0);
    for (const [indices, covered] of [[[0, 1, 2], [0]], [[1, 2], []], [[1], []]]) {
      const file = await output(doc, indices, { covered });
      assert.deepEqual(file.drawn, [1]);
      assert.deepEqual(file.left, []);
      assert.doesNotMatch(file.text, /DIVIDIDA/);
      assert.equal(file.text.includes('OUTRA'), indices.includes(2));
      assert.deepEqual((await output(doc, indices, { covered, force: true })).left, [indices.indexOf(1)], 'a conferência acusa');
    }
    // Com as duas páginas no arquivo e nada escondido, ou com a outra removida, nada muda.
    assert.deepEqual((await output(doc, [0, 1, 2])).drawn, []);
    assert.deepEqual((await output(doc, [0, 1])).drawn, []);
  });
}

// ---------- Uma folha dividida em duas ----------

test('folha dividida em duas páginas com o mesmo conteúdo: cada metade sozinha sai como imagem', async () => {
  const sheet = { 5: { data: 'BT /F1 14 Tf 50 100 Td (ESQUERDA) Tj 300 0 Td (DIREITA) Tj ET' } };
  sheet[6] = sheet[5];
  for (const second of [5, 6]) { // o mesmo objeto, ou gravado duas vezes
    for (const box of ['MediaBox', 'CropBox']) {
      const doc = await book([[5, '', `/${box} [0 0 300 800]`], [second, '', `/${box} [300 0 600 800]`]], sheet);
      for (const [indices, covered] of [[[0, 1], [0]], [[1], []]]) {
        const file = await output(doc, indices, { covered });
        assert.deepEqual(file.drawn, [1], box);
        assert.doesNotMatch(file.text, /ESQUERDA/);
        assert.equal((await output(doc, indices, { covered, force: true })).left.length, 1);
      }
      assert.deepEqual((await output(doc, [0, 1])).drawn, []);
    }
  }
  // O mesmo, com a folha num bloco.
  const doc = await book([['/B Do', '/XObject << /B 5 0 R >>'], ['q 1 0 0 1 -300 0 cm /B Do Q', '/XObject << /B 5 0 R >>', '/CropBox [0 0 300 800]']],
    { 5: block('BT /F1 14 Tf 50 100 Td (ESQUERDA) Tj ET', '/BBox [0 0 600 800] /Resources << /Font << /F1 9 0 R >> >>') });
  // Nesta página o bloco está inteiro fora da área visível: sai dela, e o resto vai copiado (#59).
  const file = await output(doc, [1]);
  assert.deepEqual(file.drawn, []);
  assert.doesNotMatch(file.text, /ESQUERDA/);
});

test('o mesmo conteúdo com um ExtGState que o esconde numa das páginas: ela sai como imagem', async () => {
  const sheet = { 5: { data: '/G gs BT /F1 14 Tf 50 100 Td (ESCONDIDO) Tj ET' } };
  const shared = { ...sheet, 7: block('/G gs BT /F1 14 Tf 50 100 Td (ESCONDIDO) Tj ET', '/BBox [0 0 600 800]') };
  const clear = '/ExtGState << /G << /ca 0 >> >>';
  const plain = '/ExtGState << /G << /ca 1 >> >>';
  for (const pages of [
    [[5, plain], [5, clear]],
    [['/B Do', `/XObject << /B 7 0 R >> ${plain}`], ['/B Do', `/XObject << /B 7 0 R >> ${clear}`]],
  ]) {
    const doc = await book(pages, shared);
    assert.deepEqual((await output(doc, [1])).drawn, [1]);
    assert.equal((await output(doc, [1], { force: true })).left.length, 1);
    assert.deepEqual((await output(doc, [0, 1])).drawn, []);
  }
  const same = await book([[5, plain], [5, plain]], shared);
  assert.deepEqual((await output(same, [1])).drawn, []);
});

test('conteúdo com Q sobrando que divide algo com a página de fora: sai como imagem', async () => {
  const logo = '/XObject << /Logo 5 0 R >>';
  const page = 'Q q 120 0 0 60 440 720 cm /Logo Do Q';
  const doc = await book([[page, logo], [`1 0 0 1 9 9 cm ${page}`, logo], ['q 120 0 0 60 440 720 cm /Logo Do Q', logo]], { 5: picture('LOGO') });
  assert.deepEqual([...await pagesToDraw(doc, [1, 2], [0])], [1]);
  assert.deepEqual([...await pagesToDraw(doc, [0, 1, 2], [])], []);
});

test('a mesma fonte de desenhos em lugares diferentes: a página continua copiada', async () => {
  const font = { 5: picture('EMOJI'), 40: '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 100 100] /FontMatrix [0.01 0 0 0.01 0 0] /FirstChar 65 /LastChar 65 /Widths [100] /Encoding << /Differences [65 /a] >> /CharProcs << /a 41 0 R >> /Resources << /XObject << /Im 5 0 R >> >> >>',
    41: { data: '100 0 d0 100 0 0 100 0 0 cm /Im Do' } };
  const doc = await book([['q 1 0 0 1 50 700 cm BT /F3 20 Tf (A) Tj ET Q', '/Font << /F3 40 0 R >>'], ['q 1 0 0 1 300 -400 cm BT /F3 20 Tf 0 500 Td (A) Tj ET Q', '/Font << /F3 40 0 R >>']], font);
  assert.equal(doc.unreadable.size, 0);
  const file = await output(doc, [1]);
  assert.deepEqual([file.drawn, file.left], [[], []]);
});

// ---------- O que continua copiado ----------

const LOGO = 'q 120 0 0 60 440 720 cm /Logo Do Q';
const KEPT = {
  'logotipo inteiro nas duas': [
    [`${LOGO} BT /F1 12 Tf 50 300 Td (UM) Tj ET`, '/XObject << /Logo 5 0 R >>'], [`q 120 0 0 60 20 20 cm /Logo Do Q BT /F1 12 Tf 50 300 Td (DOIS) Tj ET`, '/XObject << /Logo 5 0 R >>']],
  'logotipo deitado, em outra escala': [
    [LOGO, '/XObject << /Logo 5 0 R >>'], ['q 0 200 -100 0 300 300 cm /Logo Do Q', '/XObject << /Logo 5 0 R >>']],
  'fundo que passa da folha, igual nas duas': [
    ['q 700 0 0 900 -50 -50 cm /Logo Do Q', '/XObject << /Logo 5 0 R >>'], ['q 700 0 0 900 -50 -50 cm /Logo Do Q BT /F1 12 Tf 50 300 Td (DOIS) Tj ET', '/XObject << /Logo 5 0 R >>']],
  'logotipo com o mesmo recorte redondo nas duas': [
    [`q 440 720 m 440 780 560 780 560 720 c h W n ${LOGO} Q`, '/XObject << /Logo 5 0 R >>'], [`q 440 720 m 440 780 560 780 560 720 c h W n ${LOGO} Q 0 0 9 9 re f`, '/XObject << /Logo 5 0 R >>']],
  'bloco com um recorte por dentro, em lugares diferentes': [
    ['/B Do', '/XObject << /B 7 0 R >>'], ['q 1 0 0 1 90 90 cm /B Do Q', '/XObject << /B 7 0 R >>']],
  'páginas escaneadas: o mesmo conteúdo, imagens diferentes': [
    ['q 600 0 0 800 0 0 cm /Im Do Q', '/XObject << /Im 5 0 R >>'], ['q 600 0 0 800 0 0 cm /Im Do Q', '/XObject << /Im 22 0 R >>']],
  'página igual à outra': [
    ['BT /F1 12 Tf 50 300 Td (IGUAL) Tj ET', ''], ['BT /F1 12 Tf 50 300 Td (IGUAL) Tj ET', '']],
  'a outra tem o objeto na lista, mas não mostra': [
    ['0 0 9 9 re f', '/XObject << /Logo 5 0 R >>'], ['q 700 0 0 900 -50 -50 cm /Logo Do Q', '/XObject << /Logo 5 0 R >>']],
};
for (const [name, pages] of Object.entries(KEPT)) {
  test(`continua copiada, com o texto: ${name}`, async () => {
    const doc = await book(pages, { ...SHARED, 5: picture('LOGOTIPO'), 22: picture('OUTRA-IMAGEM'),
      7: block('q 0 0 m 0 90 90 90 90 0 c h W n 400 0 0 300 0 0 cm /Im Do Q', '/BBox [0 0 100 100] /Resources << /XObject << /Im 5 0 R >> >>') });
    for (const compress of [false, true]) {
      for (const [indices, covered] of [[[0, 1], [0]], [[1], []]]) {
        const file = await output(doc, indices, { covered, compress });
        assert.deepEqual(file.drawn, [], name);
        assert.deepEqual(file.left, [], name);
      }
    }
  });
}

test('imagem recomprimida: a conferência reconhece que é a mesma da origem', async () => {
  const doc = await book(SPLIT['/Im no pé da página 1 e no alto da 2'], SHARED);
  const file = await output(doc, [1], { compress: true, force: true });
  assert.equal(file.replaced, 1);
  assert.deepEqual(file.left, [0]);
});

test('a página escondida que não dá para ler conta como se mostrasse tudo', async () => {
  const doc = await book([['/Im Do inventado', '/XObject << /Im 5 0 R >>'], ['q 400 0 0 600 100 500 cm /Im Do Q', '/XObject << /Im 5 0 R >>'],
    ['q 400 0 0 100 100 500 cm /Im Do Q', '/XObject << /Im 5 0 R >>']], SHARED);
  assert.deepEqual([...doc.unreadable], [0]);
  assert.deepEqual([...await pagesToDraw(doc, [1, 2], [0])], [1]);
});

test('app: cada arquivo decide sozinho o que vira imagem, antes do OCR, e a conferência recebe as páginas de fora', () => {
  const app = readFileSync(new URL('../web/js/app.js', import.meta.url), 'utf8');
  const order = ['drawnIn = await pagesDrawnIn(groups, list, covers)', 'const toRead = useOcr', 'const builtAt = (g, p)', 'await checkContents(bytes, password, ', 'hidden: hiddenPages(doc, group, list, covers[g])'].map((part) => app.indexOf(part));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), order.join(' '));
  // Página com tarja, ou com algo que o Editar tapou, conta como escondida, mesmo estando no arquivo.
  const body = app.slice(app.indexOf('function hiddenPages('), app.indexOf('async function pagesDrawnIn('));
  const hiddenPages = new Function(`${body}; return hiddenPages;`)();
  const doc = { pages: [0, 1, 2, 3] };
  const list = [{ doc, index: 0, redactions: [{}] }, { doc, index: 2, redactions: [] }, { doc: {}, index: 3 }, { doc, index: 1 }];
  assert.deepEqual(hiddenPages(doc, [0, 1, 2], list, [null, null, null]), [0, 1, 3]);
  assert.deepEqual(hiddenPages(doc, [0, 1, 3], list, [null, {}, null]), [0, 2, 3]);
  assert.deepEqual(hiddenPages(doc, [1, 3], list, [{}, {}]), [0, 1, 2, 3]);
});
