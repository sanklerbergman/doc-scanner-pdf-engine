// O que uma página de PDF não mostra não vai para o PDF novo (#59): o que está fora da área visível, os metadados das
// imagens e as descrições escondidas. Cada marcador é achado primeiro na origem, e depois procurado em todos os objetos do
// arquivo gerado, descompactados, e nas imagens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { openPdf, copyPages } from '../web/js/pdf-reader.js';
import { unusedObjects, OWN_LIMITS } from '../web/js/pdf-usage.js';
import { pagesToDraw, hiddenLeft } from '../web/js/pdf-view.js';
import { cleanImages, dirtyImages } from '../web/js/pdf-images.js';
import { compressObjects } from '../web/js/pdf-compress.js';
import { protectPdf } from '../web/js/pdf-crypt.js';
import { openCertificate } from '../web/js/sign.js';
import { layoutPage } from '../web/js/pdf.js';
import { makeRawPdf } from './helpers/pdf.js';
import { everything } from './helpers/everything.js';
import { buildPdf, qpdfCheck } from './helpers/qpdf.js';
import { encodeJpeg, exif, join, pdfImages, segment, withSegments } from './helpers/jpeg.js';
import { startRenderer, stopRenderer } from './helpers/pdfjs.js';

const fixture = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const SMALL = fixture('gray-16x24.jpg');
const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');
const PASSWORD = 'senha-de-teste';
const FORMATS = ['normal', 'comprimido', 'comprimido sem ganho', 'com senha', 'assinado'];
const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

/** Páginas de 600 x 800, cada uma com o próprio conteúdo: [conteúdo, lista de recursos, mais chaves]. */
const raw = (pages, objects = {}, catalog = '') => makeRawPdf({
  1: `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`,
  2: `<< /Type /Pages /Kids [${pages.map((_, i) => `${i + 10} 0 R`).join(' ')}] /Count ${pages.length} /MediaBox [0 0 600 800] >>`,
  ...Object.fromEntries(pages.flatMap(([content, resources = '', more = ''], i) => [
    [i + 10, `<< /Type /Page /Parent 2 0 R /Resources ${/^\d+ 0 R$/.test(resources) ? resources : `<< ${resources.includes('/Font <<') ? '' : '/Font << /F1 9 0 R >>'} ${resources} >>`} /Contents ${typeof content === 'number' ? `${content} 0 R` : Array.isArray(content) ? `[${content.map((n) => `${n} 0 R`).join(' ')}]` : `${i + 30} 0 R`} ${more} >>`],
    ...(typeof content === 'string' ? [[i + 30, { data: content, deflate: true }]] : [])])),
  9: FONT, ...objects,
}).bytes;
const image = (data, width, height, extra = '/ColorSpace /DeviceRGB /BitsPerComponent 8') => (
  { dict: `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} ${extra}`, data });
const form = (data, extra = '/BBox [0 0 600 800]') => ({ dict: `/Type /XObject /Subtype /Form ${extra}`, data, deflate: true });

let signer = null;
/** O arquivo com estas páginas (a partir de 0), como o app monta. */
async function output(origin, indices, { format = 'normal', rotation = 0, covered = [] } = {}) {
  const doc = origin instanceof Uint8Array ? await openPdf(origin) : origin;
  await cleanImages(doc, indices);
  const hidden = [...doc.pages.keys()].filter((i) => !indices.includes(i) || covered.includes(i));
  const readable = indices.filter((i) => !doc.unreadable.has(i) && !covered.includes(i));
  const drawn = await pagesToDraw(doc, readable, hidden);
  const copied = readable.filter((i) => !drawn.has(i));
  const gain = format === 'comprimido';
  const replace = format.startsWith('comprimido')
    ? await compressObjects(doc, copied, { encode: async () => (gain ? { data: SMALL, width: 16, height: 24 } : { data: new Uint8Array(1e6), width: 16, height: 24 }) }) : undefined;
  const copy = copyPages(doc, copied, { replace });
  const pages = indices.map((i) => (copied.includes(i) ? { copy: { source: copy, page: copy.pages.get(i) }, rotation } : { jpeg: SMALL, ...layoutPage(16, 24, 'a4', 0) }));
  const password = format === 'com senha' ? PASSWORD : null;
  let bytes;
  if (format === 'assinado') {
    signer ??= await openCertificate(fixture('certificados/titular-aes.pfx'), PASSWORD);
    bytes = await signer.sign(pages, new Date(), {});
  } else bytes = buildPdf(pages);
  if (password) bytes = (await protectPdf(bytes, password)).bytes;
  qpdfCheck(bytes, password ?? undefined);
  const result = await openPdf(bytes, { ...OWN_LIMITS, password });
  assert.deepEqual(unusedObjects(result), []);
  assert.deepEqual(await hiddenLeft(result, [{ doc, hidden, pages: indices.flatMap((i, p) => (copied.includes(i) ? [p] : [])),
    versions: [...replace ?? []].map(([num, { data }]) => [data, doc.object(num).data]) }]), []);
  return { doc, bytes, password, result, asImage: indices.filter((i) => !copied.includes(i)), text: await everything(bytes, password) };
}

/** gone: marcadores que a origem tem e o arquivo não; kept: os que os dois têm. */
async function check(origin, { gone = [], kept = [], indices = [0], formats = FORMATS, rotation = 0, asImage = [], name = '' }) {
  const before = await everything(origin);
  for (const marker of [...gone, ...kept]) assert.ok(before.includes(marker), `${name} a origem tem ${marker}`);
  let last;
  for (const format of formats) {
    const file = last = await output(origin, indices, { format, rotation });
    assert.deepEqual(file.asImage, asImage, `${name} ${format}: páginas como imagem ${JSON.stringify([...file.doc.clean.reasons ?? [], ...(file.doc.clean.failed?.values() ?? [])])}`);
    for (const marker of gone) assert.ok(!file.text.includes(marker), `${name} ${format}: saiu ${marker}`);
    for (const marker of kept) assert.ok(file.text.includes(marker), `${name} ${format}: ficou ${marker}`);
  }
  return last;
}

const CROP = '/CropBox [100 100 500 700]';
const line = (text, x, y, more = '') => `BT /F1 12 Tf ${more} ${x} ${y} Td (${text}) Tj ET\n`;

// ---------- Fora da área visível ----------

test('página recortada em outro programa: o parágrafo da parte cortada sai, e o resto continua selecionável', async () => {
  const content = `${line('FORA-EMBAIXO', 110, 50)}${line('DENTRO-DA-FOLHA', 110, 400)}${line('FORA-EM-CIMA', 110, 750)}`;
  for (const turn of ['', '/Rotate 90', '/Rotate 180', '/Rotate 270']) {
    for (const rotation of turn ? [0] : [0, 90, 180, 270]) {
      await check(raw([[content, '', `${CROP} ${turn}`]]), { gone: ['FORA-EMBAIXO', 'FORA-EM-CIMA'], kept: ['DENTRO-DA-FOLHA'], rotation, formats: turn || rotation ? ['normal'] : FORMATS, name: `${turn} ${rotation}` });
    }
  }
});

test('texto que atravessa a borda: só as letras à vista ficam, no lugar delas', async () => {
  // 12 pt: "ABCDEFGH" começa em 60 e entra na área em 100.
  const origin = raw([[`${line('SEGREDOxVISIVEL', 60, 400)}BT /F1 12 Tf 110 300 Td [(ANTES) -200 (MEIO) -40000 (LONGE)] TJ (DEPOIS) Tj ET`, '', CROP]]);
  const { result, text } = await check(origin, { gone: ['SEGREDO', 'LONGE', 'DEPOIS'], kept: ['ANTES', 'MEIO', 'VISIVEL'] });
  assert.match(text, /-?\d+(\.\d+)? <[0-9a-f]+>\] TJ/); // o avanço do que saiu
  assert.equal(result.pages.length, 1);
});

test('linha com os operadores \' e " e com o texto seguinte: o avanço do que saiu continua', async () => {
  const origin = raw([[`BT /F1 12 Tf 14 TL 20 500 Td (LONGE-A) Tj 2 1 (FORA-B) " (FORA-C) ' ET\nBT /F1 12 Tf 60 400 Td (SEGREDO-) Tj (CONTINUA) Tj ET`, '', CROP]]);
  await check(origin, { gone: ['LONGE-A', 'FORA-B', 'FORA-C', 'SEGRED'], kept: ['TINUA'] });
});

test('caminho, imagem e bloco inteiros fora da área saem; o que está dentro fica', async () => {
  const origin = raw([[`0.1234 g 10 10 50 50 re 200 200 77 77 re f 11.5 12.5 m 13.5 14.5 l S q 50 0 0 50 20 720 cm /Fora Do Q q 50 0 0 50 200 300 cm /Dentro Do Q /BlocoFora Do /BlocoDentro Do`,
    '/XObject << /Fora 5 0 R /Dentro 6 0 R /BlocoFora 7 0 R /BlocoDentro 8 0 R >>', CROP]], {
    5: image(join('IMAGEM-FORA', new Uint8Array(289)), 10, 10), 6: image(join('IMAGEM-DENTRO', new Uint8Array(287)), 10, 10),
    7: form(line('BLOCO-FORA', 20, 20), '/BBox [0 0 600 800] /Resources << /Font << /F1 9 0 R >> >>'), 8: form(line('BLOCO-DENTRO', 200, 600), '/BBox [0 0 600 800] /Resources << /Font << /F1 9 0 R >> >>'),
  });
  await check(origin, { gone: ['IMAGEM-FORA', 'BLOCO-FORA', '10 10 50 50 re', '11.5 12.5 m'], kept: ['IMAGEM-DENTRO', 'BLOCO-DENTRO', '200 200 77 77 re'], formats: ['normal', 'com senha', 'assinado', 'comprimido sem ganho'] });
});

test('bloco usado em duas posições: cada página leva só o que mostra dele', async () => {
  const block = form(`${line('ALTO-DO-BLOCO', 110, 700)}${line('PE-DO-BLOCO', 110, 100)}`, '/BBox [0 0 600 800] /Resources << /Font << /F1 9 0 R >> >>');
  const origin = raw([['q 1 0 0 1 0 0 cm /B Do Q', '/XObject << /B 5 0 R >>', '/CropBox [0 400 600 800]'], ['/B Do', '/XObject << /B 5 0 R >>', '/CropBox [0 0 600 400]']], { 5: block });
  await check(origin, { indices: [0, 1], kept: ['ALTO-DO-BLOCO', 'PE-DO-BLOCO'], formats: ['normal'] });
  // As duas metades têm nomes diferentes no texto: cada uma aparece uma vez só.
  const { text } = await output(origin, [0, 1]);
  assert.equal(text.match(/\(ALTO-DO-BLOCO\)|\(PE-DO-BLOCO\)/g).length, 2);
});

test('área visível igual ao tamanho da página: o conteúdo vai byte a byte', async () => {
  const origin = raw([[line('IGUAL', 100, 400), '', '/CropBox [0 0 600 800]'], [line('SEM-RECORTE', 100, 400)]]);
  const { doc, text } = await output(origin, [0, 1]);
  assert.equal(doc.clean.contents.size, 0);
  assert.ok(text.includes(line('IGUAL', 100, 400)) && text.includes(line('SEM-RECORTE', 100, 400)));
});

test('texto de recorte fora da área, e fonte sem medida na borda: a página sai como imagem', async () => {
  const cid = '/Font << /F2 << /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /UniGB-UCS2-H /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /X /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 0 >> >>] >> >>';
  const page = (content, more = '') => makeRawPdf({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] ${CROP} /Resources << ${more || '/Font << /F1 9 0 R >>'} >> /Contents 4 0 R >>`, 4: { data: content }, 9: FONT }).bytes;
  await check(page('q BT 7 Tr /F1 12 Tf 20 50 Td (RECORTE-FORA) Tj ET Q'), { gone: ['RECORTE-FORA'], asImage: [0], formats: ['normal'] });
  await check(page('BT /F2 12 Tf 90 400 Td (NA-BORDA-SEM-MEDIDA) Tj ET', cid), { gone: ['NA-BORDA-SEM-MEDIDA'], asImage: [0], formats: ['normal'] });
});

test('fonte de dois bytes com o mapa de códigos no arquivo, letras trocadas e escrita vertical: o que cabe na folha é copiado', async () => {
  const cmap = (more = '') => ({ data: `/CIDInit /ProcSet findresource begin begincmap ${more} 1 begincodespacerange <00> <FF> endcodespacerange 1 begincidrange <41> <5A> 1 endcidrange endcmap end` });
  const child = (more = '/DW 500') => `[<< /Type /Font /Subtype /CIDFontType2 /BaseFont /X ${more} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> >>]`;
  const page = (content, font, more = {}) => makeRawPdf({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] ${CROP} /Resources << /Font << /F2 ${font} >> >> /Contents 4 0 R >>`, 4: { data: content }, ...more }).bytes;
  // Cada letra mede 6 pontos: SEGREDO vai de 58 a 100.
  const type0 = (encoding) => `<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding ${encoding} /DescendantFonts ${child()} >>`;
  await check(page('BT /F2 12 Tf 57 400 Td (SEGREDOVISIVEL) Tj ET', type0('5 0 R'), { 5: cmap() }), { gone: ['SEGRED'], kept: ['VISIVEL'], formats: ['normal'] });
  await check(page('BT /F2 12 Tf 300 600 Td (DEZLETRASX) Tj ET', type0('5 0 R'), { 5: cmap('/WMode 1 def') }), { kept: ['DEZLETRASX'], formats: ['normal'] });
  await check(page('BT /F2 12 Tf 300 160 Td (DEZLETRASX) Tj ET', type0('5 0 R'), { 5: cmap('/WMode 1 def') }), { gone: ['DEZLETRASX'], asImage: [0], formats: ['normal'] });
  await check(page('BT /F2 12 Tf 300 600 Td (DEZ-LETRAS) Tj ET', type0('/90ms-RKSJ-V')), { kept: ['DEZ-LETRAS'], formats: ['normal'] });
  // Mapa com tabela de outro tipo, ou sem o código usado: a medida é um palpite, e nenhuma letra à vista pode sumir por ela.
  const strange = [{ data: '/CIDInit /ProcSet findresource begin begincmap 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <41> <0003> endbfchar endcmap end' },
    { data: '/CIDInit /ProcSet findresource begin begincmap 1 begincodespacerange <00> <FF> endcodespacerange 1 begincidrange <01> <02> 1 endcidrange endcmap end' }];
  for (const each of strange) {
    await check(page('BT /F2 12 Tf 110 400 Td (INTEIRO) Tj ET', type0('5 0 R'), { 5: each }), { kept: ['INTEIRO'], formats: ['normal'] });
    await check(page('BT /F2 12 Tf 470 400 Td (NA-BORDA) Tj ET', type0('5 0 R'), { 5: each }), { gone: ['NA-BORDA'], asImage: [0], formats: ['normal'] });
  }
  const short = '<< /Type /Font /Subtype /TrueType /BaseFont /X /FirstChar 65 /LastChar 66 /Widths [500 500] >>';
  await check(page('BT /F2 12 Tf 470 400 Td (NA-BORDA) Tj ET', short), { gone: ['NA-BORDA'], asImage: [0], formats: ['normal'] });
  // Nomes conhecidos têm medida; nome inventado, não.
  const swapped = (name) => `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Differences [65 /${name}] >> >>`;
  await check(page('BT /F2 12 Tf 80 400 Td (AAAAVISIVEL) Tj ET', swapped('W')), { gone: ['AAAAVISIVEL'], kept: ['VISIVEL'], formats: ['normal'] });
  await check(page('BT /F2 12 Tf 80 400 Td (AAAAVISIVEL) Tj ET', swapped('g123')), { gone: ['AAAAVISIVEL'], asImage: [0], formats: ['normal'] });
});

test('larguras de fonte com números enormes ou faixas demais: o PDF abre logo', async () => {
  const child = (w) => `[<< /Type /Font /Subtype /CIDFontType2 /BaseFont /X /DW 500 /W [${w}] >>]`;
  for (const w of ['9007199254740992 9007199254740992 500', '-9007199254740992 9007199254740992 500', '0 65535 500 '.repeat(3000)]) {
    const start = performance.now();
    const doc = await openPdf(raw([['BT /F2 12 Tf 72 200 Td <0001> Tj ET', `/Font << /F2 << /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /DescendantFonts ${child(w)} >> >>`]]));
    assert.equal(doc.unreadable.size, 0);
    assert.ok(performance.now() - start < 3000);
  }
});

test('campo e carimbo fora da área visível não são desenhados; o carimbo na borda perde a parte de fora', async () => {
  const stamp = (text) => form(line(text, 0, 5), '/BBox [0 0 200 20] /Resources << /Font << /F1 9 0 R >> >>');
  const annot = (rect, n, subtype = 'Stamp') => `<< /Type /Annot /Subtype /${subtype} /Rect [${rect}] /F 4 /AP << /N ${n} 0 R >> >>`;
  const origin = raw([[line('PAGINA', 200, 400), '', `${CROP} /Annots [${annot('10 10 90 30', 5)} ${annot('200 200 400 220', 6)} ${annot('50 300 250 320', 7)}]`]],
    { 5: stamp('CARIMBO-FORA'), 6: stamp('CARIMBO-DENTRO'), 7: stamp('SIGILO-E-RESTO') });
  await check(origin, { gone: ['CARIMBO-FORA', 'SIGILO'], kept: ['CARIMBO-DENTRO', 'PAGINA', 'RESTO'], formats: ['normal', 'com senha'] });
});

test('padrão repetido que só aparece em parte: a página sai como imagem; inteiro à vista, fica', async () => {
  const pattern = { dict: '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 300 300] /XStep 300 /YStep 300 /Resources << /Font << /F1 9 0 R >> >>', data: line('PADRAO-CORTADO', 10, 10) };
  const origin = (crop) => raw([['/Pattern cs /P scn 0 0 600 800 re f', '/Pattern << /P 5 0 R >>', crop]], { 5: pattern });
  await check(origin('/CropBox [0 0 600 800]'), { kept: ['PADRAO-CORTADO'], formats: ['normal'] });
  await check(origin('/CropBox [50 50 250 250]'), { gone: ['PADRAO-CORTADO'], formats: ['normal'] });
});

// ---------- Situações que a #58 deixou ----------

const HALVES = ['/CropBox [0 0 300 800]', '/CropBox [300 0 600 800]'];

test('folha dividida em duas páginas, com cada metade na sua linha do conteúdo: a de fora não vai com a outra', async () => {
  const content = { data: `${line('METADE-ESQUERDA', 50, 400)}${line('METADE-DIREITA', 350, 400)}`, deflate: true };
  const origin = raw([[5, '', HALVES[0]], [5, '', HALVES[1]]], { 5: content });
  for (const [index, gone] of [[0, 'METADE-DIREITA'], [1, 'METADE-ESQUERDA']]) {
    for (const format of FORMATS) {
      const file = await output(origin, [index], { format });
      assert.ok(!file.text.includes(gone), `${format} ${gone}`);
    }
  }
  const both = await output(origin, [0, 1]);
  assert.deepEqual(both.asImage, []);
  assert.ok(both.text.includes('METADE-DIREITA') && both.text.includes('METADE-ESQUERDA'));
});

test('PDF com camadas, com a mesma folha dividida: a metade de fora e a camada oculta não vão', async () => {
  const layered = `/OC /C1 BDC ${line('CAMADA-OCULTA', 50, 300)}EMC /OC /C2 BDC ${line('CAMADA-VISTA', 50, 200)}EMC ${line('METADE-ESQUERDA', 50, 400)}${line('METADE-DIREITA', 350, 400)}`;
  const props = '/Properties << /C1 6 0 R /C2 7 0 R >>';
  const objects = { 5: { data: layered }, 6: '<< /Type /OCG /Name (Oculta) >>', 7: '<< /Type /OCG /Name (Vista) >>' };
  const layers = '/OCProperties << /OCGs [6 0 R 7 0 R] /D << /OFF [6 0 R] >> >>';
  // Cada metade sozinha no arquivo: não há outra página para fazer dela uma imagem.
  await check(raw([[5, props, HALVES[0]]], objects, layers), { gone: ['METADE-DIREITA', 'CAMADA-OCULTA'], kept: ['METADE-ESQUERDA', 'CAMADA-VISTA'] });
  await check(raw([[5, props, HALVES[1]]], objects, layers), { gone: ['METADE-ESQUERDA', 'CAMADA-OCULTA', 'CAMADA-VISTA'], kept: ['METADE-DIREITA'] });
  const both = raw([[5, props, HALVES[0]], [5, props, HALVES[1]]], objects, layers);
  for (const [index, gone] of [[0, 'METADE-DIREITA'], [1, 'METADE-ESQUERDA']]) {
    const file = await output(both, [index]);
    for (const marker of [gone, 'CAMADA-OCULTA']) assert.ok(!file.text.includes(marker), marker);
  }
});

test('PDF que outro programa já tinha separado: a página sozinha perde a metade de fora mesmo sem a outra no arquivo', async () => {
  for (const [i, gone, kept] of [[0, 'METADE-DIREITA', 'METADE-ESQUERDA'], [1, 'METADE-ESQUERDA', 'METADE-DIREITA']]) {
    const origin = raw([[`${line('METADE-ESQUERDA', 50, 400)}${line('METADE-DIREITA', 350, 400)}`, '', HALVES[i]]]);
    await check(origin, { gone: [gone], kept: [kept] });
  }
});

test('a mesma máscara com outro gradiente, /BC ou /TR na página de fora: a que fica sai como imagem', async () => {
  const gradient = (a, b) => `<< /ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 600 0] /Function << /FunctionType 2 /Domain [0 1] /C0 [${a}] /C1 [${b}] /N 1 >> >>`;
  const mask = (n, extra = '') => `/ExtGState << /G1 << /SMask << /Type /Mask /S /Luminosity /G ${n} 0 R ${extra} >> >> >>`;
  const group = (shading) => form('/S1 sh', `/BBox [0 0 600 800] /Group << /S /Transparency /CS /DeviceGray >> /Resources << /Shading << /S1 ${shading} >> >>`);
  const cases = {
    gradiente: [mask(5), mask(6)], fundo: [mask(5, '/BC [0]'), mask(5, '/BC [1]')],
    função: [mask(5), mask(5, '/TR << /FunctionType 2 /Domain [0 1] /C0 [1] /C1 [0] /N 1 >>')],
  };
  for (const [name, [one, two]] of Object.entries(cases)) {
    const origin = raw([[7, one], [7, two]], { 5: group(gradient(0, 1)), 6: group(gradient(1, 0)), 7: { data: `/G1 gs ${line('SOB-A-MASCARA', 100, 400)}` } });
    assert.deepEqual((await output(origin, [0])).asImage, [0], name);
    const equal = raw([[7, one], [7, one]], { 5: group(gradient(0, 1)), 7: { data: `/G1 gs ${line('SOB-A-MASCARA', 100, 400)}` } });
    assert.deepEqual((await output(equal, [0])).asImage, [], `${name}: a mesma máscara nas duas`);
  }
});

test('texto só com contorno transparente (CA 0) numa página e à vista na outra: a página que o esconde não o leva', async () => {
  const block = form('BT 1 Tr /F1 12 Tf 100 400 Td (CONTORNO-SECRETO) Tj ET', '/BBox [0 0 600 800] /Resources << /Font << /F1 9 0 R >> >>');
  const lists = (state) => `/XObject << /B 5 0 R >> /ExtGState << /G1 << /CA ${state} >> >>`;
  const origin = raw([['/G1 gs /B Do', lists(0)], ['/G1 gs /B Do', lists(1)]], { 5: block });
  const file = await output(origin, [0]);
  assert.deepEqual(file.asImage, [0]);
  assert.ok(!file.text.includes('CONTORNO-SECRETO'));
});

test('letra de fonte desenhada (Type3) com uma imagem que só a página de fora usa: não vai', async () => {
  const font = `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1 1] /FontMatrix [1 0 0 1 0 0] /FirstChar 65 /LastChar 66 /Widths [1 1]
    /Encoding << /Type /Encoding /Differences [65 /a /b] >> /CharProcs << /a 5 0 R /b 6 0 R >> /Resources << /XObject << /Ia 7 0 R /Ib 8 0 R >> >> >>`;
  const objects = { 4: font, 5: { data: '1 0 0 0 1 1 d1 /Ia Do' }, 6: { data: '1 0 0 0 1 1 d1 /Ib Do' },
    7: image(join('LETRA-A-IMAGEM', new Uint8Array(286)), 10, 10), 8: image(join('LETRA-B-IMAGEM', new Uint8Array(286)), 10, 10) };
  const page = (text) => [`BT /F3 40 Tf 100 400 Td (${text}) Tj ET`, '/Font << /F3 4 0 R >>'];
  const origin = raw([page('A'), page('B')].map(([content, list]) => [content, list]), objects).slice();
  // A lista tem /Font duas vezes: vale a última, como nos leitores.
  const file = await output(origin, [0]);
  assert.deepEqual(file.asImage, []);
  assert.ok(file.text.includes('LETRA-A-IMAGEM') && !file.text.includes('LETRA-B-IMAGEM'));
});

// ---------- Descrições escondidas ----------

test('texto alternativo, texto de substituição e arquivo associado saem de todo lugar; o texto marcado fica', async () => {
  const hidden = (n) => `/Alt (ALT-${n}) /ActualText (ATUAL-${n}) /E (EXPANDE-${n}) /AF [8 0 R]`;
  const inline = (n) => `/Alt (ALT-${n}) /ActualText (ATUAL-${n}) /E (EXPANDE-${n}) /AF (ARQUIVO-${n})`; // no conteúdo não há referência
  const content = `/Figure << /MCID 0 ${inline('LISTA')} >> BDC ${line('MARCADO', 100, 400)}EMC /Span /P1 BDC ${line('POR-NOME', 100, 300)}EMC /X << ${inline('PONTO')} >> DP /B Do q 90 0 0 90 100 100 cm /I Do Q`;
  const origin = raw([[content, '/Properties << /P1 7 0 R >> /XObject << /B 5 0 R /I 6 0 R >>', hidden('PAGINA')]], {
    5: form(`/Span << ${inline('BLOCO')} >> BDC ${line('NO-BLOCO', 100, 500)}EMC`, `/BBox [0 0 600 800] ${hidden('CHAVE')} /Resources << /Font << /F1 9 0 R >> >>`),
    6: image(join('IMAGEM', new Uint8Array(294)), 10, 10, `/ColorSpace /DeviceRGB /BitsPerComponent 8 ${hidden('IMAGEM')}`),
    7: `<< /MCID 1 ${hidden('RECURSO')} >>`, 8: { dict: '/Type /EmbeddedFile', data: 'ARQUIVO-ASSOCIADO' },
  });
  const places = ['LISTA', 'PONTO', 'PAGINA', 'BLOCO', 'CHAVE', 'IMAGEM', 'RECURSO'];
  await check(origin, { gone: ['ARQUIVO-ASSOCIADO', ...places.flatMap((n) => [`ALT-${n}`, `ATUAL-${n}`, `EXPANDE-${n}`])], kept: ['MARCADO', 'POR-NOME', 'NO-BLOCO'] });
});

// ---------- Metadados das imagens ----------

const pixels = (width, height, paint = (x, y) => [(x * 7) % 256, (y * 5) % 256, (x + y) % 256]) => {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(paint(x, y), (y * width + x) * 4);
  return { width, height, data };
};
const photo = (n) => join(withSegments(encodeJpeg(pixels(64, 48)), exif({ make: `APARELHO-${n}`, gps: `GPS-${n}`, date: `DATA-${n}`, thumbnail: `MINIATURA-${n}` }),
  segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0', `XMP-${n}`), segment(0xed, 'Photoshop 3.0\0', `IPTC-${n}`), segment(0xeb, `C2PA-${n}`), segment(0xfe, `COMENTARIO-${n}`)), `DEPOIS-DO-FIM-${n}`);
const secrets = (n) => ['APARELHO', 'GPS', 'DATA', 'MINIATURA', 'XMP', 'IPTC', 'C2PA', 'COMENTARIO', 'DEPOIS-DO-FIM'].map((key) => `${key}-${n}`);
const JPEG_KEYS = '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode';

test('foto com EXIF, GPS, miniatura e o resto: nada disso vai, e os pontos são os mesmos', async () => {
  const twice = (n) => ({ dict: `/Type /XObject /Subtype /Image /Width 64 /Height 48 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/FlateDecode /DCTDecode]`, data: deflateSync(photo(n)) });
  const content = `q 200 0 0 150 100 100 cm /A Do Q q 200 0 0 150 100 300 cm /B Do Q /F Do /Pattern cs /P scn 300 500 100 100 re f BT /F3 40 Tf 100 600 Td (A) Tj ET /G1 gs 0 0 1 1 re f`;
  const lists = '/XObject << /A 5 0 R /B 6 0 R /F 7 0 R >> /Pattern << /P 8 0 R >> /Font << /F3 4 0 R >> /ExtGState << /G1 << /SMask << /Type /Mask /S /Luminosity /G 21 0 R >> >> >>';
  const inside = (n, more = '') => form(`q 50 0 0 50 100 700 cm /I Do Q`, `/BBox [0 0 600 800] ${more} /Resources << /XObject << /I ${n} 0 R >> >>`);
  const origin = raw([[content, lists]], {
    4: '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1 1] /FontMatrix [1 0 0 1 0 0] /FirstChar 65 /LastChar 65 /Widths [1] /Encoding << /Differences [65 /a] >> /CharProcs << /a 22 0 R >> /Resources << /XObject << /I 23 0 R >> >> >>',
    5: image(photo('SOLTA'), 64, 48, `${JPEG_KEYS} /SMask 24 0 R`), 6: twice('EMBRULHADA'), 7: inside(20),
    8: { dict: '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 100 100] /XStep 100 /YStep 100 /Resources << /XObject << /I 25 0 R >> >>', data: 'q 90 0 0 90 0 0 cm /I Do Q' },
    20: image(photo('BLOCO'), 64, 48, JPEG_KEYS), 21: inside(26, '/Group << /S /Transparency /CS /DeviceRGB >>'), 22: { data: '1 0 0 0 1 1 d1 /I Do' },
    23: image(photo('LETRA'), 64, 48, JPEG_KEYS), 24: image(join(encodeJpeg(pixels(64, 48), { gray: true }), 'DEPOIS-DA-MASCARA'), 64, 48, '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode'),
    25: image(photo('PADRAO'), 64, 48, JPEG_KEYS), 26: image(photo('GRUPO'), 64, 48, JPEG_KEYS),
  });
  await check(origin, { gone: ['SOLTA', 'BLOCO', 'LETRA', 'PADRAO', 'GRUPO'].flatMap(secrets).concat('DEPOIS-DA-MASCARA'), formats: FORMATS });
  const file = await output(origin, [0]);
  for (const n of secrets('EMBRULHADA')) assert.ok(!file.text.includes(n), n);
  const [before, after] = [await pdfImages(origin), await pdfImages(file.bytes)];
  assert.equal(after[0].length, before[0].length);
  before[0].forEach((each, i) => assert.deepEqual(after[0][i].data, each.data, `imagem ${i}`));
});

test('imagem sem perda com dados depois do fim: solta, compactada, em letras e embutida no conteúdo', async () => {
  const samples = Uint8Array.from({ length: 300 }, (_, i) => (i * 37) & 255);
  const keys = '/ColorSpace /DeviceRGB /BitsPerComponent 8';
  const hex = `${Buffer.from(samples).toString('hex')}>`;
  const cases = {
    solta: [join(samples, 'SOBRA-SOLTA'), keys], 'dentro do Flate': [deflateSync(join(samples, 'SOBRA-DENTRO')), `${keys} /Filter /FlateDecode`],
    'depois do Flate': [join(deflateSync(samples), 'SOBRA-DEPOIS'), `${keys} /Filter /FlateDecode`],
    'em letras': [join(hex, 'SOBRA-EM-LETRAS'), `${keys} /Filter /ASCIIHexDecode`],
  };
  for (const [name, [data, extra]] of Object.entries(cases)) {
    const origin = raw([['q 200 0 0 150 100 100 cm /A Do Q', '/XObject << /A 5 0 R >>']], { 5: image(data, 10, 10, extra) });
    const file = await output(origin, [0]);
    assert.ok(!file.text.includes('SOBRA'), name);
    assert.deepEqual((await pdfImages(file.bytes))[0][0].data, (await pdfImages(origin))[0][0].data, name);
  }
  const origin = makeRawPdf({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 600 800] >>', 3: '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
    4: { data: join('q 200 0 0 150 100 100 cm BI /W 10 /H 10 /CS /RGB /BPC 8 /F /Fl /Segredo (CHAVE-A-MAIS) ID ', deflateSync(samples), 'SOBRA-EMBUTIDA', ' EI Q ') } }).bytes;
  await check(origin, { gone: ['SOBRA-EMBUTIDA', 'CHAVE-A-MAIS'], formats: ['normal', 'com senha'] });
});

// ---------- Imagem na borda ----------

test('imagem metade dentro e metade fora: só a metade à vista, com os mesmos pontos', async () => {
  // Fora (à esquerda), um xadrez vermelho; dentro, tons de azul.
  const secret = (x, y) => ((x >> 2) + (y >> 2)) % 2 ? [255, 0, 0] : [255, 200, 0];
  const picture = pixels(128, 96, (x, y) => (x < 64 ? secret(x, y) : [0, (x * 2) & 255, 128 + ((y * 3) & 127)]));
  const samples = Uint8Array.from({ length: 128 * 96 * 3 }, (_, i) => picture.data[Math.floor(i / 3) * 4 + (i % 3)]);
  const cases = { jpeg: [encodeJpeg(picture), JPEG_KEYS], 'sem perda': [deflateSync(samples), '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode'] };
  for (const [name, [data, keys]] of Object.entries(cases)) {
    // A imagem vai de 0 a 200; a área começa em 100.
    const origin = raw([['q 200 0 0 150 0 300 cm /A Do Q', '/XObject << /A 5 0 R >>', CROP]], { 5: image(data, 128, 96, keys) });
    const [[before]] = await pdfImages(origin);
    for (const format of ['normal', 'com senha', 'comprimido sem ganho']) {
      const file = await output(origin, [0], { format });
      assert.deepEqual(file.asImage, [], name);
      const [[after]] = await pdfImages(file.bytes, file.password ?? undefined);
      let worst = 0;
      for (let y = 0; y < 96; y++) {
        for (let x = 0; x < 128; x++) {
          const at = (y * 128 + x) * 4;
          if (x < 60) assert.ok(after.data[at] < 40 || name === 'jpeg' && after.data[at] < 90, `${name} ${format}: ponto ${x},${y} de fora: ${after.data.slice(at, at + 3)}`);
          if (x >= 64) for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(after.data[at + c] - before.data[at + c]));
        }
      }
      assert.ok(worst <= (name === 'jpeg' ? 6 : 0), `${name} ${format}: diferença de ${worst} à vista`);
    }
  }
});

// ---------- Casos do review da #58 ligados à área visível ----------

test('imagem na quebra de página, como o Chrome imprime: cada página leva só a parte que mostra, junta ou sozinha', async () => {
  // A imagem tem três faixas; a página 1 mostra a de cima, e a 2, as outras.
  const bands = pixels(48, 96, (x, y) => (y < 32 ? [255, 0, 0] : y < 64 ? [0, 255, 0] : [0, 0, 255]));
  const samples = Uint8Array.from({ length: 48 * 96 * 3 }, (_, i) => bands.data[Math.floor(i / 3) * 4 + (i % 3)]);
  const cases = { jpeg: [encodeJpeg(bands), JPEG_KEYS], 'sem perda': [deflateSync(samples), '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode'] };
  const count = ({ data }, channel) => { let n = 0; for (let i = 0; i < data.length; i += 4) n += data[i + channel] > 200 && data[i + (channel + 1) % 3] < 60 && data[i + (channel + 2) % 3] < 60; return n; };
  for (const [name, [data, keys]] of Object.entries(cases)) {
    for (const turn of ['', '/Rotate 90', '/Rotate 270']) {
      // 300 pontos por faixa: na página 1 só a de cima está na folha; na 2, as duas de baixo.
      const origin = raw([['q 450 0 0 900 50 -600 cm /A Do Q', '/XObject << /A 5 0 R >>', turn], ['q 450 0 0 900 50 200 cm /A Do Q', '/XObject << /A 5 0 R >>', turn]], { 5: image(data, 48, 96, keys) });
      for (const format of turn ? ['normal'] : ['normal', 'com senha', 'assinado', 'comprimido sem ganho']) {
        const file = await output(origin, [0, 1], { format });
        assert.deepEqual(file.asImage, [], `${name} ${turn} ${format}`);
        const [[one], [two]] = await pdfImages(file.bytes, file.password ?? undefined);
        assert.ok(count(one, 0) > 1000 && count(two, 1) > 1000 && count(two, 2) > 1000, 'a parte à vista continua');
        assert.deepEqual([count(one, 1), count(one, 2), count(two, 0)], [0, 0, 0], `${name} ${turn} ${format}: a parte de fora`);
      }
      // Uma só, ou com a outra tapada: o que é da outra não vai.
      for (const [pages, covered] of [[[1], []], [[0, 1], [0]]]) {
        const file = await output(origin, pages, { covered });
        for (const each of (await pdfImages(file.bytes)).flat()) assert.equal(count(each, 0), 0, `${name} ${turn} ${pages}`);
      }
    }
  }
});

test('modo do texto antes do q, recorte sem lado nenhum e texto como recorte: o que está fora não vai', async () => {
  const cases = {
    'modo do texto antes do q': `7 Tr q BT /F1 12 Tf 20 50 Td (FORA-DA-FOLHA) Tj ET Q ${line('DENTRO', 200, 400)}`,
    'recorte com quatro m': `q 0 0 m 600 0 m 600 800 m 0 800 m W n ${line('FORA-DA-FOLHA', 20, 50)}Q ${line('DENTRO', 200, 400)}`,
    'recorte redondo': `q 300 300 m 300 400 200 400 200 300 c h W n ${line('FORA-DA-FOLHA', 20, 50)}Q ${line('DENTRO', 200, 400)}`,
    'q sem Q': `q ${line('FORA-DA-FOLHA', 20, 50)}${line('DENTRO', 200, 400)}`,
    'Q sobrando': `Q ${line('FORA-DA-FOLHA', 20, 50)}${line('DENTRO', 200, 400)}Q`,
    'operador colado no número': `BT /F1 12Tf 20 50Td (FORA-DA-FOLHA)Tj ET ${line('DENTRO', 200, 400)}`,
  };
  for (const [name, content] of Object.entries(cases)) {
    const origin = raw([[content, '', CROP]]);
    assert.ok((await everything(origin)).includes('FORA-DA-FOLHA'));
    const file = await output(origin, [0]);
    assert.ok(!file.text.includes('FORA-DA-FOLHA'), name);
    assert.ok(file.asImage.length || file.text.includes('DENTRO'), `${name}: o que aparece continua`);
  }
});

test('bloco com lista própria incompleta, que usa a fonte e a imagem da página: o de fora sai e o de dentro fica', async () => {
  const block = form(`${line('FORA-DO-BLOCO', 20, 50)}${line('DENTRO-DO-BLOCO', 200, 400)}q 50 0 0 50 200 300 cm /I Do Q`, '/BBox [0 0 600 800] /Resources << /ProcSet [/PDF] >>');
  const origin = raw([['/B Do', '/XObject << /B 5 0 R /I 6 0 R >>', CROP]], { 5: block, 6: image(join('IMAGEM-DA-PAGINA', new Uint8Array(284)), 10, 10) });
  await check(origin, { gone: ['FORA-DO-BLOCO'], kept: ['DENTRO-DO-BLOCO', 'IMAGEM-DA-PAGINA'], formats: ['normal'] });
});

// ---------- Texto que não aparece ----------

test('texto invisível, transparente ou da cor do fundo continua e é avisado; texto à vista, não', async () => {
  const cases = {
    'modo 3': ['BT 3 Tr /F1 12 Tf 100 400 Td (OCR-DE-OUTRO) Tj ET', true], transparente: [`/G1 gs ${line('OCR-DE-OUTRO', 100, 400)}`, true],
    'branco no papel': [`1 g ${line('OCR-DE-OUTRO', 100, 400)}`, true], 'da cor do retângulo': [`0.2 0.4 0.6 rg 50 350 300 100 re f ${line('OCR-DE-OUTRO', 100, 400)}`, true],
    'branco no azul': [`0.2 0.4 0.6 rg 50 350 300 100 re f 1 g ${line('OCR-DE-OUTRO', 100, 400)}`, false], preto: [line('OCR-DE-OUTRO', 100, 400), false],
    'branco sobre imagem': [`q 300 0 0 300 50 300 cm /I Do Q 1 g ${line('OCR-DE-OUTRO', 100, 400)}`, false],
  };
  for (const [name, [content, warned]] of Object.entries(cases)) {
    const origin = raw([[content, '/ExtGState << /G1 << /ca 0 >> >> /XObject << /I 5 0 R >>']], { 5: image(new Uint8Array(300), 10, 10) });
    const file = await check(origin, { kept: ['OCR-DE-OUTRO'], formats: ['normal'], name });
    assert.equal(file.doc.clean.hiddenText.has(0), warned, name);
  }
});

// ---------- Uma página não herda nada da outra ----------

const DOUBT = 'q BT 7 Tr /F1 12 Tf 20 50 Td (RECORTE) Tj ET Q'; // texto de recorte fora da área: a página sai como imagem

test('página em dúvida, em qualquer posição: as outras com o mesmo bloco continuam só com o que mostram', async () => {
  const text = (x) => form(`${line('TIMBRE-FORA', 110, 750)}${line('TIMBRE-DENTRO', 110, 650)}${x}`, '/BBox [0 0 600 800] /Resources << /Font << /F1 9 0 R >> /XObject << /D 8 0 R >> >>');
  const cases = {
    bloco: { 5: text('') },
    'bloco dentro de bloco': { 5: text('/D Do'), 8: form(`${line('MIOLO-FORA', 200, 740)}${line('MIOLO-DENTRO', 200, 640)}`, '/BBox [0 0 600 800] /Resources << /Font << /F1 9 0 R >> >>') },
  };
  for (const [name, objects] of Object.entries(cases)) {
    for (const doubtful of [0, 1, 2]) {
      // A mesma lista de recursos nas três: a medida e as cópias do bloco são guardadas por lista.
      const pages = [0, 1, 2].map((i) => [`/B Do ${line(`PAGINA-${i}-FIM`, 200, 400)}${i === doubtful ? DOUBT : ''}`, '7 0 R', CROP]);
      const origin = raw(pages, { ...objects, 7: '<< /Font << /F1 9 0 R >> /XObject << /B 5 0 R >> >>' });
      const inner = name !== 'bloco';
      const kept = [0, 1, 2].filter((i) => i !== doubtful).map((i) => `PAGINA-${i}-FIM`);
      await check(origin, { indices: [0, 1, 2], asImage: [doubtful], formats: ['normal'], name: `${name} ${doubtful}`,
        gone: ['TIMBRE-FORA', ...inner ? ['MIOLO-FORA'] : []], kept: ['TIMBRE-DENTRO', ...inner ? ['MIOLO-DENTRO'] : [], ...kept] });
      const other = doubtful ? 0 : 2; // e também sozinha
      const alone = await output(origin, [other]);
      assert.ok(alone.asImage.length || !alone.text.includes('TIMBRE-FORA'), `${name} ${doubtful}, sozinha`);
    }
  }
});

test('letra desenhada que não dá para ler: toda página com a fonte sai como imagem, e nenhuma fica sem letras', async () => {
  const letters = `/CharProcs << /a 21 0 R /b 22 0 R >>`;
  const font = `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /FirstChar 65 /LastChar 66 /Widths [1000 1000] /Encoding << /Differences [65 /a /b] >> ${letters} /Resources << >> >>`;
  const pages = [0, 1].map(() => ['BT /T3 30 Tf 30 400 Td (AAAAAA) Tj ET', '/Font << /T3 20 0 R >>', CROP]);
  const origin = raw(pages, { 20: font, 21: { data: '1000 0 d0 0 0 900 900 re f' }, 22: { dict: '/Filter /FlateDecode', data: 'quebrado' } });
  assert.deepEqual((await output(origin, [0, 1])).asImage, [0, 1]);
});

test('a mesma anotação em duas páginas com recortes diferentes: cada uma leva só o que mostra', async () => {
  const stamp = '20 0 R';
  const origin = raw(HALVES.map((half, i) => [line(`FOLHA-${i}-FIM`, 100 + 300 * i, 700), '', `${half} /Annots [${stamp}]`]), {
    20: '<< /Type /Annot /Subtype /Stamp /Rect [0 300 600 400] /AP << /N 21 0 R >> >>',
    21: form(`${line('CARIMBO-ESQUERDA', 50, 50)}${line('CARIMBO-DIREITA', 400, 50)}`, '/BBox [0 0 600 100] /Resources << /Font << /F1 9 0 R >> >>') });
  for (const [index, gone] of [[0, 'CARIMBO-DIREITA'], [1, 'CARIMBO-ESQUERDA']]) assert.ok(!(await output(origin, [index])).text.includes(gone), gone);
  await check(origin, { indices: [0, 1], kept: ['CARIMBO-ESQUERDA', 'CARIMBO-DIREITA'], formats: ['normal'] });
});

// ---------- O que se pinta com um padrão, um gradiente ou um caminho que recorta ----------

const ROWS = join(...Array.from({ length: 10 }, (_, i) => join(`ESQUERDA-FORA-${i}`, `DIREITA-SIM-${i}--`))); // 10 x 10 em cores: 5 pontos de cada lado
const fill = (matrix, side = 100, step = side) => ({ dict: `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 ${side} ${side}] /XStep ${step} /YStep ${step} /Matrix [${matrix}] /Resources << /XObject << /I 6 0 R >> /Font << /F1 9 0 R >> >>`,
  data: `q ${side} 0 0 ${side} 0 0 cm /I Do Q` });
const MESH = { dict: '/ShadingType 4 /ColorSpace /DeviceRGB /BitsPerCoordinate 8 /BitsPerComponent 8 /BitsPerFlag 8 /Decode [0 50 0 50 0 1 0 1 0 1]',
  data: join(Uint8Array.of(0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 255), 'MALHA', Uint8Array.of(0)) };

test('foto, texto e malha usados como preenchimento: pintados fora da área, não vão', async () => {
  const fills = {
    preenchimento: '/Pattern cs /P scn 5 5 90 90 re f', traço: '/Pattern CS /P SCN 9 w 20 20 m 60 60 l S', 'texto com padrão': '/Pattern cs /P scn BT /F1 30 Tf 5 40 Td (AB) Tj ET',
    'escolhido e não usado': '/Pattern cs /P scn', 'caminho com W': '/Pattern cs /P scn 5 5 90 90 re W f', 'usado por um bloco de fora': '/Pattern cs /P scn /B2 Do',
  };
  for (const [name, content] of Object.entries(fills)) {
    for (const inside of [false, true]) {
      const objects = { 5: fill('1 0 0 1 5 5', 90), 6: image(join('MARCA-FOTO', new Uint8Array(290)), 10, 10), 7: form('10 10 20 20 re f'),
        8: form(`q ${content} Q 200 200 10 10 re f`, '/BBox [0 0 600 800] /Resources << /Font << /F1 9 0 R >> /Pattern << /P 5 0 R >> /XObject << /B2 7 0 R >> >>') };
      const origin = raw([[`${line('VISIVEL', 200, 400)} ${inside ? '/B Do' : `q ${content} Q`}`, '/Pattern << /P 5 0 R >> /XObject << /B 8 0 R /B2 7 0 R >>', CROP]], objects);
      await check(origin, { gone: ['MARCA-FOTO'], kept: ['VISIVEL'], formats: ['normal'], name: `${name}${inside ? ', num bloco' : ''}` });
    }
  }
  const mesh = raw([[`${line('VISIVEL', 200, 400)} q /Pattern cs /P scn 5 5 90 90 re f Q`, '/Pattern << /P << /Type /Pattern /PatternType 2 /Shading 5 0 R >> >>', CROP]], { 5: MESH });
  await check(mesh, { gone: ['MALHA'], kept: ['VISIVEL'], formats: ['normal'] });
});

test('foto usada como preenchimento na borda: só a parte à vista vai, sem a página virar imagem', async () => {
  const objects = { 5: fill('1 0 0 1 50 200'), 6: image(ROWS, 10, 10) };
  const resources = '/Pattern << /P 5 0 R >>';
  const gone = ['ESQUERDA-FORA-3', 'ESQUERDA-FORA-9'];
  for (const [name, content] of Object.entries({
    solta: '/Pattern cs /P scn 50 200 100 100 re f', 'área maior que uma repetição só de um lado': '/Pattern cs /P scn 60 200 90 100 re f',
  })) await check(raw([[content, resources, CROP]], objects), { gone, kept: ['DIREITA-SIM-3'], formats: ['normal'], name });
  // Pintada só dentro da área, a foto continua como está.
  await check(raw([['/Pattern cs /P scn 200 200 200 200 re f', resources, CROP]], objects), { kept: ['ESQUERDA-FORA-3', 'DIREITA-SIM-3'], formats: ['normal'] });
});

test('padrão pintado só dentro da área, com a repetição usada passando dela: a parte de fora não vai, na página e num bloco', async () => {
  const tile = (matrix, more = '', box = '0 0 600 800') => ({ 5: { dict: `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [${box}] /XStep 2000 /YStep 2000 /Matrix [${matrix}] /Resources << /Font << /F1 9 0 R >> /XObject << /I 6 0 R >> >>`,
    data: `${line('PADRAO-FORA', 20, 30)} ${line('PADRAO-DENTRO', 250, 300)} q 90 0 0 90 5 5 cm /I Do Q ${more}`, deflate: true }, 6: image(join('MARCA-FOTO', new Uint8Array(290)), 10, 10) });
  const photo = { 5: fill('1 0 0 1 50 200'), 6: image(ROWS, 10, 10) };
  const text = [['PADRAO-FORA', 'MARCA-FOTO'], ['PADRAO-DENTRO']];
  const cases = {
    'foto, com o recorte da página': ['100 100 400 600 re W n /Pattern cs /P scn 50 200 100 100 re f', photo, ['ESQUERDA-FORA-3'], ['DIREITA-SIM-3']],
    'texto, com o recorte da página': ['100 100 400 600 re W n /Pattern cs /P scn 0 0 600 800 re f', tile('1 0 0 1 0 0'), ...text],
    'desenho menor que a página': ['/Pattern cs /P scn 150 150 300 400 re f', tile('1 0 0 1 0 0'), ...text],
    'traço': ['/Pattern CS /P SCN 200 w 300 250 m 300 450 l S', tile('1 0 0 1 0 0'), ...text],
    'padrão girado': ['/Pattern cs /P scn 150 150 300 400 re f', tile('0 1 -1 0 700 0', line('GIRADO-DENTRO', 300, 420)), ['PADRAO-FORA', 'MARCA-FOTO'], ['GIRADO-DENTRO']],
    'texto fora da caixa do padrão': ['/Pattern cs /P scn 250 250 100 100 re f', tile('1 0 0 1 0 0', '', '240 240 360 360'), ...text],
  };
  for (const [name, [content, objects, gone, kept]] of Object.entries(cases)) {
    const resources = '/Pattern << /P 5 0 R >> /Font << /F1 9 0 R >>';
    const inside = (extra) => raw([[`${line('VISIVEL', 200, 600)} /B Do`, '/XObject << /B 8 0 R >>', CROP]], { ...objects, 8: form(`q ${content} Q`, `${extra} /Resources << ${resources} >>`) });
    const origins = { 'na página': raw([[`${line('VISIVEL', 200, 600)} q ${content} Q`, resources, CROP]], objects), 'num bloco': inside('/BBox [0 0 600 800]'), 'num bloco do tamanho da área': inside('/BBox [100 100 500 700]') };
    for (const [where, origin] of Object.entries(origins)) await check(origin, { gone, kept: [...kept, 'VISIVEL'], formats: ['normal'], name: `${name}, ${where}` });
  }
  // As repetições cabem na área: o padrão continua como está.
  const { doc } = await check(raw([['/Pattern cs /P scn 200 300 100 100 re f', '/Pattern << /P 5 0 R >>', CROP]], { ...photo, 5: fill('1 0 0 1 200 300') }), { kept: ['ESQUERDA-FORA-3'], formats: ['normal'] });
  assert.equal(doc.clean.shapes.size, 0);
});

test('gradiente posto direto na página e caminho que recorta e pinta: fora da área, saem', async () => {
  const origin = raw([[`${line('VISIVEL', 200, 400)} q 1 0 0 1 10 10 cm /S sh Q`, '/Shading << /S 5 0 R >>', CROP]], { 5: MESH });
  await check(origin, { gone: ['MALHA'], kept: ['VISIVEL'], formats: ['normal'] });
  const visible = raw([[`${line('VISIVEL', 200, 400)} q 1 0 0 1 200 200 cm /S sh Q`, '/Shading << /S 5 0 R >>', CROP]], { 5: MESH });
  await check(visible, { kept: ['MALHA'], formats: ['normal'] });
  const both = raw([[`${line('VISIVEL', 200, 400)} q 11.234 12 40 40 re W f 1 0 0 rg 300 300 50 50 re f Q 200 200 20 20 re 13.456 14 15 15 re W f`, '', CROP]]);
  const { text } = await check(both, { gone: ['11.234', '13.456'], kept: ['200 200 20 20'], formats: ['normal'] });
  assert.match(text, /W\s+n/); // o recorte sem nada à vista continua escondendo
});

test('cor ou espessura entre o caminho e a pintura: o caminho de fora sai, e elas ficam', async () => {
  const origin = raw([['1 w 10 12 50 50 re 1 0 0 rg f 200 300 100 100 re f 10 14 m 9 w 50 50 l S 200 200 m 300 300 l S', '', CROP]]);
  const { text } = await check(origin, { gone: ['10 12 50 50', '10 14 m', '50 50 l'], kept: ['1 0 0 rg', '9 w', '200 300 100 100 re', '300 300 l'], formats: ['normal'] });
  assert.match(text, /1 0 0 rg\s+200 300 100 100 re f\s+9 w\s+200 200 m 300 300 l S/);
});

// ---------- Blocos ----------

test('bloco com outro dentro, usado na borda e no meio da página: o PDF sai, e cada cópia só com o que usa', async () => {
  const block = form('40 10 50 50 re f 0 0 5 5 re f /Dentro Do', '/BBox [0 0 600 800] /Resources << /XObject << /Dentro 6 0 R >> >>');
  const origin = raw([['q 1 0 0 1 85 200 cm /A Do Q q 1 0 0 1 200 400 cm /A Do Q', '/XObject << /A 5 0 R >>', CROP]], { 5: block, 6: form('0 0 5 5 re f %BLOCO-DE-DENTRO') });
  await check(origin, { kept: ['BLOCO-DE-DENTRO'], formats: FORMATS });
});

test('estado de texto que o bloco herda de quem o chama: o que ele leva para fora da área sai', async () => {
  const block = (data) => ({ 5: form(data, '/BBox [-9999 -9999 9999 9999] /Resources << /Font << /F1 9 0 R >> >>') });
  const own = 'BT /F1 12 Tf 200 300 Td (HERDADO) Tj ET';
  const cases = {
    'Ts leva todo o texto': ['1000 Ts', own, ['HERDADO'], []], 'Tc espalha': ['200 Tc', own, ['HERDADO', 'DADO'], []], 'Tw espalha': ['400 Tw', 'BT /F1 12 Tf 200 300 Td (AQUI FORA-LONGE) Tj ET', ['FORA-LONGE'], ['AQUI']],
    'Tz estica': ['4000 Tz', 'BT /F1 12 Tf 110 300 Td (XHERDADO) Tj ET', ['HERDADO'], []], 'TL afasta': ['500 TL', "BT /F1 12 Tf 200 300 Td (AQUI) Tj (HERDADO) ' ET", ['HERDADO'], ['AQUI']],
    'fonte e tamanho': ['/F1 12 Tf', `BT 200 300 Td (AQUI) Tj 0 -290 Td (HERDADO) Tj ET`, ['HERDADO'], ['AQUI']],
    'sem herdar nada': ['', own, [], ['HERDADO']],
  };
  for (const [name, [set, data, gone, kept]] of Object.entries(cases)) {
    // O mesmo bloco antes, sem o estado: a medida de um não serve ao outro.
    await check(raw([[`q ${set} /B Do Q`, '/XObject << /B 5 0 R >>', CROP]], block(data)), { gone, kept, formats: ['normal'], name });
    if (gone.length && !data.startsWith('BT 200')) {
      const twice = raw([[`/B Do q ${set} /B Do Q`, '/XObject << /B 5 0 R >>', CROP]], block(data));
      const { doc } = await output(twice, [0]);
      assert.ok(doc.clean.contents.has(0), `${name}: a segunda chamada mudou`);
    }
  }
});

test('texto de tamanho zero: fora da área sai; dentro, continua e é avisado', async () => {
  const at = (x, y) => raw([[`${line('VISIVEL', 200, 400)} BT /F1 0 Tf ${x} ${y} Td (TAMANHO-ZERO) Tj ET`, '', CROP]]);
  await check(at(20, 20), { gone: ['TAMANHO-ZERO'], kept: ['VISIVEL'], formats: ['normal'] });
  const { doc } = await check(at(200, 200), { kept: ['TAMANHO-ZERO'], formats: ['normal'] });
  assert.ok(doc.clean.hiddenText.has(0));
});

// ---------- Letras medidas ----------

const pack = (...values) => Buffer.concat(values.map(([size, v]) => { const b = Buffer.alloc(size); if (size === 4) b.writeUInt32BE(v >>> 0); else b.writeInt16BE(v); return b; }));
/**
 * Uma fonte TrueType de 1000 unidades, em que cada letra é um retângulo (null: letra sem desenho; com parts, uma composta
 * dessas outras, que segue o recuo delas). bearings: o recuo de cada uma na hmtx.
 */
function squares(boxes, bearings = boxes.map((box) => box?.[0] ?? 0)) {
  const glyphs = boxes.map((box) => (box?.parts ? pack([2, -1], ...box.map((v) => [2, v]), ...box.parts.flatMap((gid, i) => [[2, i < box.parts.length - 1 ? 0x222 : 0x202], [2, gid], [2, 0]])) : box ? Buffer.concat([pack([2, 1], ...box.map((v) => [2, v]), [2, 3], [2, 0]), Buffer.from([1, 1, 1, 1]),
    pack([2, box[0]], [2, 0], [2, box[2] - box[0]], [2, 0], [2, box[1]], [2, box[3] - box[1]], [2, 0], [2, box[1] - box[3]])]) : Buffer.alloc(0)));
  const offsets = [0];
  for (const glyph of glyphs) offsets.push(offsets.at(-1) + glyph.length);
  const head = Buffer.alloc(54);
  head.writeUInt32BE(0x10000, 0); head.writeUInt32BE(0x5f0f3cf5, 12); head.writeUInt16BE(1000, 18); head.writeInt16BE(1, 50);
  const real = boxes.filter(Boolean);
  [0, 1, 2, 3].forEach((k) => head.writeInt16BE(k < 2 ? Math.min(...real.map((b) => b[k])) : Math.max(...real.map((b) => b[k])), 36 + 2 * k));
  const hhea = Buffer.alloc(36);
  hhea.writeUInt32BE(0x10000, 0); hhea.writeInt16BE(1000, 4); hhea.writeInt16BE(-200, 6); hhea.writeUInt16BE(600, 10); hhea.writeUInt16BE(boxes.length, 34);
  const tables = { glyf: Buffer.concat(glyphs), head, hhea, hmtx: pack(...bearings.flatMap((v) => [[2, 600], [2, v]])), loca: pack(...offsets.map((v) => [4, v])), maxp: pack([4, 0x10000], [2, boxes.length]) };
  let at = 12 + 16 * Object.keys(tables).length;
  const [index, body] = [[], []];
  for (const [name, data] of Object.entries(tables)) {
    index.push(Buffer.from(name), pack([4, 0], [4, at], [4, data.length]));
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
    body.push(padded);
    at += padded.length;
  }
  return Buffer.concat([pack([4, 0x10000], [2, Object.keys(tables).length], [2, 0], [2, 0], [2, 0]), ...index, ...body]);
}
const wideFont = (boxes, width = 600, bearings = undefined) => ({
  50: `<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+Caixas /Encoding /Identity-H /DescendantFonts [51 0 R] >>`,
  51: `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AAAAAA+Caixas /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW ${width} /CIDToGIDMap /Identity /FontDescriptor 52 0 R >>`,
  52: '<< /Type /FontDescriptor /FontName /AAAAAA+Caixas /Flags 4 /FontBBox [-500 -3000 1500 1500] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 53 0 R >>',
  53: { data: squares(boxes, bearings), deflate: true },
});
const codes = (text) => text.match(/<[0-9a-f]+>/g) ?? [];

test('letra maior que a caixa comum, na borda: a que aparece fica, a que não aparece sai', async () => {
  // 0: sem uso; 1: pendurada 2,5 vezes o corpo abaixo da linha (a integral do LaTeX); 2: comum; 3: sem desenho.
  const fonts = wideFont([[0, 0, 10, 10], [0, -2500, 500, 0], [0, 0, 500, 700], null]);
  const at = (hex, y) => raw([[`BT /F2 20 Tf 200 ${y} Td <${hex}> Tj ET ${line('VISIVEL', 200, 400)}`, '/Font << /F1 9 0 R /F2 50 0 R >>', CROP]], fonts);
  const shown = await output(at('0001', 712), [0]); // a linha está fora, e o desenho entra 38 pontos
  assert.deepEqual([shown.asImage, codes(shown.text).includes('<0001>')], [[], true]);
  const hidden = await output(at('0002', 702), [0]); // o desenho começa na linha, 2 pontos acima da borda
  assert.deepEqual([hidden.asImage, codes(hidden.text).includes('<0002>')], [[], false]);
  const both = await output(at('00010002', 712), [0]);
  assert.deepEqual([both.asImage, codes(both.text).includes('<0001>'), both.text.includes('0002>')], [[], true, false]);
});

test('letra com recuo próprio na fonte (hmtx): conta onde os leitores a põem, e não onde os pontos dizem', async () => {
  // As duas têm os pontos de 0 a 500. A 1 é posta 1500 à direita, e a 2, 1500 à esquerda.
  const box = [0, 0, 500, 700];
  const at = (hex, x, fonts) => raw([[`BT /F2 40 Tf ${x} 400 Td <${hex}> Tj ET ${line('VISIVEL', 200, 300)}`, '/Font << /F1 9 0 R /F2 50 0 R >>', CROP]], fonts);
  const own = wideFont([box, box, box], 600, [0, 1500, -1500]);
  const kept = async (...args) => { const { asImage, text } = await output(at(...args), [0]); assert.deepEqual(asImage, []); return codes(text).includes(`<${args[0]}>`); };
  assert.equal(await kept('0001', 60, own), true, 'pelos pontos, terminaria em 80; aparece de 120 a 140');
  assert.equal(await kept('0002', 115, own), false, 'pelos pontos, começaria em 115; está de 55 a 75');
  assert.equal(await kept('0001', 60, wideFont([box, box, box])), false, 'sem recuo próprio, está fora');
  assert.equal(await kept('0002', 115, wideFont([box, box, box])), true);
  // A composta segue o recuo da parte dela (o próprio é zero). Com 500 partes em cada um de 9 níveis, não pode travar.
  const made = (...parts) => Object.assign([...box], { parts });
  const chain = Array.from({ length: 9 }, (_, i) => made(...Array(500).fill(i + 3)));
  const composed = wideFont([box, made(2), box, ...chain, box], 600, [0, 0, 1500, ...Array(10).fill(0)]);
  assert.equal(await kept('0001', 60, composed), true, 'composta');
  assert.equal(await kept('0003', 60, composed), false, 'composta de muitas partes, sem recuo');
});

test('letra composta com partes demais: a fonte é lida sem percorrer todas', async (context) => {
  const box = [0, 0, 500, 700];
  const fonts = wideFont([box, Object.assign([...box], { parts: Array(20000).fill(0) })]);
  const origin = raw([[`BT /F2 40 Tf 80 400 Td <0001> Tj ET ${line('VISIVEL', 200, 300)}`, '/Font << /F1 9 0 R /F2 50 0 R >>', CROP]], fonts);
  const read = context.mock.method(DataView.prototype, 'getUint16');
  const doc = await openPdf(origin);
  const count = read.mock.callCount();
  read.mock.restore();
  assert.deepEqual([...doc.clean.doubt], []);
  assert.ok(count > 256 && count < 5000, `${count} leituras`);
});

test('sem o desenho da letra no arquivo, a faixa incerta perto da borda vira imagem; longe dela, a letra sai', async () => {
  const font = (more) => ({ 6: `<< /Type /Font /Subtype /Type1 /BaseFont /Solta /FirstChar 65 /LastChar 70 /Widths [600 600 600 600 600 600] /Encoding /WinAnsiEncoding /FontDescriptor << /Type /FontDescriptor /FontName /Solta /Flags 32 /ItalicAngle 0 /StemV 80 ${more} >> >>` });
  const at = (y, more) => raw([[`BT /F2 20 Tf 200 ${y} Td (ABC) Tj ET ${line('VISIVEL', 200, 400)}`, '/Font << /F1 9 0 R /F2 6 0 R >>', CROP]], font(more));
  const tall = '/FontBBox [-100 -2900 1400 900] /Ascent 900 /Descent -2900 /CapHeight 700';
  assert.deepEqual((await output(at(712, tall), [0])).asImage, [0]);
  await check(at(790, tall), { gone: ['ABC'], kept: ['VISIVEL'], formats: ['normal'] });
  await check(at(712, '/FontBBox [-100 -250 1100 950] /Ascent 900 /Descent -250 /CapHeight 700'), { gone: ['ABC'], kept: ['VISIVEL'], formats: ['normal'] });
});

test('letra desenhada (Type3) mais larga que o avanço, e a do código 32: contam pelo desenho', async () => {
  const font = `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /FirstChar 32 /LastChar 66 /Widths [1000 ${'0 '.repeat(32)}1000 0] /Encoding << /Differences [32 /esp 65 /a /b] >> /CharProcs << /esp 21 0 R /a 21 0 R /b 22 0 R >> /Resources << >> >>`;
  const objects = { 20: font, 21: { data: '1000 0 d0 0 0 900 900 re f' }, 22: { data: '0 0 d0 0 0 900 900 re f' } };
  const origin = (text, x) => raw([[`BT /T3 30 Tf ${x} 400 Td (${text}) Tj ET ${line('VISIVEL', 200, 300)}`, '/Font << /F1 9 0 R /T3 20 0 R >>', CROP]], objects);
  const zero = await output(origin('B', 90), [0]); // avanço zero, desenho de 27 pontos
  assert.deepEqual([zero.asImage, codes(zero.text).includes('<42>') || zero.text.includes('(B) Tj')], [[], true]);
  const space = await output(origin('AB ', 60), [0]); // o A termina em 87; o B e o 32 começam em 90 e aparecem até 117
  assert.deepEqual([space.asImage, codes(space.text).includes('<4220>')], [[], true]);
  const away = await output(origin(' ', 20), [0]);
  assert.ok(!/\( \) Tj/.test(away.text), 'sozinho e fora, sai');
});

test('código 3 em fonte de dois bytes é uma letra como as outras', async () => {
  const fonts = { 50: '<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+X /Encoding /Identity-H /DescendantFonts [51 0 R] >>',
    51: '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AAAAAA+X /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 600 /CIDToGIDMap /Identity >>' };
  const origin = (text) => raw([[`${text} ${line('VISIVEL', 200, 300)}`, '/Font << /F1 9 0 R /F2 50 0 R >>', CROP]], fonts);
  const border = await output(origin('BT /F2 40 Tf 70 400 Td <00050003> Tj ET'), [0]);
  assert.deepEqual([border.asImage, codes(border.text).includes('<0003>')], [[], true]);
  const away = await output(origin('BT /F2 12 Tf 20 400 Td <0003> Tj ET'), [0]);
  assert.ok(!away.text.includes('<0003>'));
});

test('fonte padrão sem as larguras: a medida segue a codificação dela, e a dúvida não desloca o texto', async () => {
  const font = (more, subtype = 'Type1') => ({ 6: `<< /Type /Font /Subtype /${subtype} /BaseFont /Helvetica ${more} >>` });
  const origin = (text, more, subtype) => raw([[`BT /F2 20 Tf 60 400 Td (${text}) Tj ET`, '/Font << /F1 9 0 R /F2 6 0 R >>', CROP]], font(more, subtype));
  const shift = async (file) => Number(/\[(-?[\d.]+) </.exec((await file).text)?.[1]);
  // 0x8d em MacRoman é ç (500), 0x8a é ä (556); em WinAnsi, os códigos são outros.
  assert.ok(Math.abs(await shift(output(origin('\\215\\212\\215\\212\\215 Visivel', '/Encoding /MacRomanEncoding'), [0])) + 500 + 556 + 500) < 1 , 'MacRoman');
  // Sem codificação, 0x27 é a aspa inclinada (222), e não o apóstrofo (191).
  assert.ok(Math.abs(await shift(output(origin("''''''''''' Visivel", ''), [0])) + 222 * 8) < 230, 'padrão da fonte');
  assert.deepEqual((await output(origin('\\341\\341\\341 Visivel', '', 'TrueType'), [0])).asImage, [0], 'TrueType sem codificação: cada leitor usa uma');
  assert.deepEqual((await output(origin('SEGREDO Visivel', '/Encoding << /Differences [32 /.notdef] >>'), [0])).asImage, [0], 'letra .notdef');
});

test('larguras de uma fonte de dois bytes em faixas que se cruzam: a página na borda sai como imagem', async () => {
  const fonts = (w) => ({ 50: '<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+X /Encoding /Identity-H /DescendantFonts [51 0 R] >>',
    51: `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AAAAAA+X /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 /W [${w}] /CIDToGIDMap /Identity >>` });
  const origin = (w) => raw([['BT /F2 20 Tf 60 400 Td <000500060007000800090005> Tj ET', '/Font << /F1 9 0 R /F2 50 0 R >>', CROP]], fonts(w));
  assert.deepEqual((await output(origin('5 9 600 5 7 300'), [0])).asImage, [0]);
  assert.deepEqual((await output(origin('6 [600] 0 9 600'), [0])).asImage, [0], 'iguais, mas os leitores se perdem');
  assert.deepEqual((await output(origin('5 9 600 10 12 300'), [0])).asImage, []);
});

// ---------- Nomes livres que parecem chaves ----------

test('letra, fonte ou bloco com nome de chave retirada (/E, /JS, /Alt): continua na cópia inteira e na normal', async () => {
  const names = ['E', 'Alt', 'JS', 'AA', 'OC', 'Parent', 'Metadata'];
  const letters = Object.fromEntries(names.map((name, i) => [60 + i, { data: `1000 0 d0 0 0 ${900 + i} 900 re f %LETRA-${name}-FIM` }]));
  const procs = `<< ${names.map((name, i) => `/${name} ${60 + i} 0 R`).join(' ')} >>`;
  const font = (value) => `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /FirstChar 65 /LastChar ${64 + names.length} /Widths [${'1000 '.repeat(names.length)}] /Encoding << /Differences [65 ${names.map((name) => `/${name}`).join(' ')}] >> /CharProcs ${value} /Resources << >> >>`;
  const blocks = Object.fromEntries(names.map((name, i) => [80 + i, form(`%BLOCO-${name}-FIM\n1 1 5 5 re f`)]));
  const map = `<< ${names.map((name, i) => `/${name} ${80 + i} 0 R`).join(' ')} >>`;
  for (const apart of [false, true]) {
    const origin = raw([[`BT /T3 30 Tf 110 400 Td (ABCDEFG) Tj ET ${names.map((name) => `/${name} Do`).join(' ')}`, `/Font << /T3 20 0 R >> /XObject ${apart ? '22 0 R' : map}`]],
      { 20: font(apart ? '21 0 R' : procs), 21: procs, 22: map, ...letters, ...blocks });
    const doc = await openPdf(origin);
    for (const whole of [true, false]) {
      const copy = copyPages(doc, [0], { whole });
      const text = await everything(buildPdf([{ copy: { source: copy, page: copy.pages.get(0) }, rotation: 0 }]));
      for (const name of names) for (const kind of ['LETRA', 'BLOCO']) assert.ok(text.includes(`${kind}-${name}-FIM`), `${kind} ${name}, ${whole ? 'inteira' : 'normal'}, ${apart ? 'por referência' : 'direto'}`);
    }
  }
});

test('arquivo associado chamado pelo conteúdo não vai, em nenhuma forma da lista', async () => {
  await check(raw([[`/Span << /K [ << /ActualText (LISTA-SEGREDO) >> ] >> BDC ${line('MARCADO', 200, 400)}EMC`]]), { gone: ['LISTA-SEGREDO'], kept: ['MARCADO'], formats: ['normal'] });
  for (const value of ['<< /MCAF [7 0 R] >>', '[7 0 R]', '<< /AF [7 0 R] >>', '7 0 R']) {
    const block = form(`/AF /Nome BDC ${line('NO-BLOCO', 200, 300)}EMC`, `/BBox [0 0 600 800] /Resources << /Font << /F1 9 0 R >> /Properties << /Nome ${value} >> >>`);
    const origin = raw([[`/AF /Nome BDC ${line('MARCADO', 200, 400)}EMC /Span /Nome DP /B Do`, `/Properties << /Nome ${value} >> /XObject << /B 5 0 R >>`]], { 5: block,
      7: '<< /Type /Filespec /F (nome-SEGREDO.csv) /Desc (DESCRICAO-SEGREDO) /EF << /F 8 0 R >> >>', 8: { dict: '/Type /EmbeddedFile', data: 'CONTEUDO-DO-ANEXO' } });
    const { text } = await check(origin, { gone: ['nome-SEGREDO', 'DESCRICAO-SEGREDO', 'CONTEUDO-DO-ANEXO'], kept: ['MARCADO', 'NO-BLOCO'], formats: ['normal'], name: value });
    assert.ok(!text.includes('/AF'), 'nem a marca');
  }
});

// ---------- Fotos, desenhos e anotações ----------

test('desenho citado que não existe é ignorado; o que existe e não dá para ler põe a página em dúvida', async () => {
  const block = form(`/Falta Do /Solto Do ${line('NO-BLOCO', 200, 300)}`, '/BBox [0 0 600 800] /Resources << /Font << /F1 9 0 R >> /XObject << /Solto 98 0 R >> >>');
  for (const crop of ['', CROP]) {
    const origin = (name) => raw([[`/${name} Do ${line('VISIVEL', 200, 400)}/B Do ${crop ? line('FORA', 20, 20) : ''}`, '/XObject << /Solto 99 0 R /Nada 6 0 R /Quebrado 8 0 R /B 5 0 R >>', crop]], { 5: block, 6: 'null', 8: '<< /Um /Dois' });
    for (const name of ['Falta', 'Solto', 'Nada']) await check(origin(name), { kept: ['VISIVEL', 'NO-BLOCO'], gone: crop ? ['FORA'] : [], formats: ['normal'], name: `${name} ${crop}` });
    // O objeto 8 está na tabela, mas a posição dele cai em outro lugar.
    const text = latin1(origin('Quebrado'));
    const broken = Uint8Array.from(Buffer.from(text.replace('8 0 obj', '8 0 obx'), 'latin1'));
    const file = await output(broken, [0]);
    assert.deepEqual([file.asImage, [...file.doc.clean.reasons.values()]], [[0], ['desenho sem leitura']], crop);
  }
});

test('caixa marcada no app: o desenho novo também tem a foto limpa', async () => {
  const dirty = withSegments(SMALL, segment(0xfe, 'COMENTARIO-FOTO'));
  const drawing = (content, own = true) => form(content, `/BBox [0 0 20 20] ${own ? '/Resources << /XObject << /I 6 0 R >> >>' : ''}`);
  for (const own of [true, false]) { // com a lista dele, e com a da página
    const origin = raw([[line('VISIVEL', 200, 400), '/XObject << /I 6 0 R >>', '/Annots [20 0 R]']], {
      6: image(dirty, 16, 24, '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode'), 7: drawing('q 20 0 0 20 0 0 cm /I Do Q', own), 8: form('0 0 1 1 re f', '/BBox [0 0 20 20]'),
      20: '<< /Type /Annot /Subtype /Widget /FT /Btn /T (c) /Rect [100 100 120 120] /AS /Off /AP << /N << /On 7 0 R /Off 8 0 R >> >> >>' });
    const doc = await openPdf(origin);
    await cleanImages(doc, [0]);
    const copy = copyPages(doc, [0], { fill: new Map([[20, { state: 'On' }]]) });
    const bytes = buildPdf([{ copy: { source: copy, page: copy.pages.get(0) }, rotation: 0 }]);
    const text = await everything(bytes);
    assert.ok(text.includes('DCTDecode') && !text.includes('COMENTARIO-FOTO'));
    assert.deepEqual(await dirtyImages(await openPdf(bytes, OWN_LIMITS), [0]), []);
  }
});

// ---------- Aviso de texto que não aparece, dentro e fora de blocos ----------

test('aviso de texto invisível: vale o que o bloco herda, e o traço grosso conta como fundo', async () => {
  const text = line('TEXTO', 100, 400);
  const block = (data, more = '') => form(data, `/BBox [0 0 600 800] /Resources << /Font << /F1 9 0 R >> >> ${more}`);
  const cases = {
    'bloco com ca 0': ['/G1 gs /B Do', block(text), true], 'grupo com ca 0': ['/G1 gs /B Do', block(text, '/Group << /S /Transparency >>'), true],
    'bloco com CA 0, texto preenchido': ['/G2 gs /B Do', block(text), false], 'bloco só com contorno, CA 0': ['/G2 gs /B Do', block(`1 Tr ${text}`), true],
    'bloco em modo 3 de fora': ['3 Tr /B Do', block(text), true], 'bloco à vista': ['/B Do', block(text), false],
    'bloco branco no papel': ['1 g /B Do', block(text), true], 'bloco branco sobre faixa azul': ['0 0 1 rg 50 350 300 100 re f 1 g /B Do', block(text), false],
    'bloco da cor da faixa': ['0 0 1 rg 50 350 300 100 re f /B Do', block(text), true],
    'branco sobre traço grosso': [`0 0 1 RG 30 w 50 404 m 400 404 l S 1 g ${text}`, block(''), false], 'da cor do traço grosso': [`0 0 1 RG 30 w 50 404 m 400 404 l S 0 0 1 rg ${text}`, block(''), true],
    'branco com sublinhado': [`0 0 1 RG 1 w 50 399 m 400 399 l S 1 g ${text}`, block(''), true],
  };
  for (const [name, [content, object, warned]] of Object.entries(cases)) {
    const origin = raw([[content, '/ExtGState << /G1 << /ca 0 >> /G2 << /CA 0 >> >> /XObject << /B 5 0 R >>']], { 5: object });
    const { doc } = await check(origin, { kept: ['TEXTO'], formats: ['normal'], name });
    assert.equal(doc.clean.hiddenText.has(0), warned, name);
  }
});

// ---------- Tempo de abrir ----------

test('arquivo pequeno com muitas partes: o trabalho cresce com o tamanho, e não com o quadrado dele', async () => {
  // Cada caso com o tamanho n e 4n: quadrático levaria 16 vezes mais; a folga cobre a oscilação da máquina.
  const cases = {
    'caminho com partes fora': (n) => raw([[`${'9 9 m 200 200 m '.repeat(n * 40)}f`, '', CROP]]),
    'mapa de códigos sem fim': (n) => raw([['BT /F2 12 Tf 200 400 Td <0001> Tj ET', '/Font << /F2 50 0 R >>', CROP]], {
      50: '<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding 52 0 R /DescendantFonts [51 0 R] >>', 51: '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /X /DW 600 >>',
      52: { dict: '/Type /CMap /CMapName /X', data: '1 begincodespacerange '.repeat(n * 12), deflate: true } }),
    'texto branco sobre muitos fundos': (n) => raw([[`${'0 0 1 rg 1 1 2 2 re f '.repeat(Math.min(n, 4000))}1 g 0 0 1 rg ${line('A', 200, 400).repeat(n * 4)}`, '', '']]),
    'padrão escolhido muitas vezes': (n) => raw([[`/Pattern cs ${'/P scn 90 200 30 30 re f '.repeat(n * 4)}`, '/Pattern << /P 5 0 R >>', CROP]], { 5: fill('1 0 0 1 50 200'), 6: image(ROWS, 10, 10) }),
    'imagem na borda em muitos lugares': (n) => raw([[Array.from({ length: n }, (_, i) => `q 100 0 0 100 50 ${100 + i / 100} cm /I Do Q`).join(' '), '/XObject << /I 6 0 R >>', CROP]], { 6: image(ROWS, 10, 10) }),
  };
  for (const [name, make] of Object.entries(cases)) {
    const time = async (n) => {
      const bytes = make(n);
      let best = Infinity;
      for (let k = 0; k < 3; k++) { const start = performance.now(); await openPdf(bytes); best = Math.min(best, performance.now() - start); }
      return best;
    };
    await time(200); // aquece
    const [small, big] = [await time(1000), await time(4000)];
    assert.ok(big < 40 + small * 9, `${name}: ${small.toFixed(0)} ms e, com 4 vezes o tamanho, ${big.toFixed(0)} ms`);
  }
});

// ---------- Camadas ocultas: onde o nome está ----------

const LAYER_OFF = '/OCProperties << /OCGs [50 0 R 51 0 R] /D << /OFF [50 0 R] >> >>';
const LAYER_ON = '/OCProperties << /OCGs [50 0 R 51 0 R] /D << >> >>';
const LAYERS = { 50: '<< /Type /OCG /Name (Desligada) >>', 51: '<< /Type /OCG /Name (Ligada) >>', 52: { ...image('MARCA-IMAGEM', 12, 1, '/ColorSpace /DeviceGray /BitsPerComponent 8') } };
const SHAPE = '217.25 333.5 41.75 17.5 re';
const IN_LAYER = `/OC /MC0 BDC ${line('MARCA-TEXTO', 150, 300)}q 50 0 0 50 150 200 cm /IM Do Q ${SHAPE} f EMC `;
const KINDS = ['MARCA-TEXTO', 'MARCA-IMAGEM', SHAPE];
const VISIBLE = line('TEXTO-VISIVEL', 150, 500);
const USUAL = '/Font << /F1 9 0 R >> /XObject << /IM 52 0 R >>';
const PROPS = '/Properties << /MC0 50 0 R >>';
/** Uma página (10) dentro de dois nós (2 e 3). node: chaves de cada um; page, a lista da página; content, o conteúdo (30). */
const tree = ({ top = '', middle = '', page = `/Resources << ${USUAL} >>`, more = '', content = `${VISIBLE}${IN_LAYER}`, contentDict = '', objects = {}, contents = '30 0 R' }) => (catalog) => raw([], {
  2: `<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 600 800] ${top} >>`,
  3: `<< /Type /Pages /Parent 2 0 R /Kids [10 0 R] /Count 1 ${middle} >>`,
  10: `<< /Type /Page /Parent 3 0 R ${page} /Contents ${contents} ${more} >>`,
  30: contentDict ? { dict: contentDict, data: content, deflate: true } : { data: content, deflate: true }, ...LAYERS, ...objects,
}, catalog);
const STAMP = (list) => ({ 60: '<< /Type /Annot /Subtype /Stamp /Rect [100 100 550 750] /AP << /N 61 0 R >> >>', 61: form(IN_LAYER, `/BBox [100 100 550 750] ${list}`) });

test('camada oculta: sai de onde quer que o nome dela esteja, em texto, imagem, desenho e anotação; ligada, continua', async () => {
  const block = (list) => ({ page: `/Resources << /Font << /F1 9 0 R >> /XObject << /B 53 0 R /IM 52 0 R >> >>`, content: `${VISIBLE}/B Do`, objects: { 53: form(IN_LAYER, `/BBox [0 0 600 800] ${list}`) } });
  const places = {
    'na lista da página': tree({ page: `/Resources << ${USUAL} ${PROPS} >>` }),
    'só no nó de cima': tree({ middle: `/Resources << ${PROPS} >>` }),
    'só dois nós acima, com lista no meio': tree({ top: `/Resources << ${PROPS} >>`, middle: '/Resources << /ProcSet [/PDF] >>' }),
    'na lista do conteúdo': tree({ contentDict: `/Resources << ${PROPS} >>` }),
    'na lista do conteúdo, com outros nomes na da página': tree({ contentDict: `/Resources << ${PROPS} >>`, page: `/Resources << ${USUAL} /Properties << /MC9 51 0 R >> >>` }),
    'na lista do bloco': tree(block(`/Resources << ${USUAL} ${PROPS} >>`)),
    'bloco sem lista, e o nome no nó de cima': tree({ ...block(''), middle: `/Resources << ${PROPS} >>` }),
    'padrão com lista sem camadas': tree({
      page: `/Resources << /Font << /F1 9 0 R >> ${PROPS} /Pattern << /P 53 0 R >> >>`, content: `${VISIBLE}/Pattern cs /P scn 100 100 400 300 re f`,
      objects: { 53: { dict: `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 600 800] /XStep 600 /YStep 800 /Resources << ${USUAL} >>`, data: IN_LAYER } } }),
    'letra desenhada, com o nome na lista da fonte': tree({
      page: '/Resources << /Font << /F1 9 0 R /T3 53 0 R >> >>', content: `${VISIBLE}BT /T3 1 Tf 0 0 Td (A) Tj ET`,
      objects: { 53: `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 600 800] /FontMatrix [1 0 0 1 0 0] /FirstChar 65 /LastChar 65 /Widths [600] /Encoding << /Differences [65 /a] >> /CharProcs << /a 54 0 R >> /Resources << ${USUAL} ${PROPS} >> >>`, 54: { data: `600 0 d0 ${IN_LAYER}` } } }),
    'na lista do desenho da anotação': tree({ content: VISIBLE, more: '/Annots [60 0 R]', objects: STAMP(`/Resources << ${USUAL} ${PROPS} >>`) }),
  };
  for (const [name, make] of Object.entries(places)) {
    await check(make(LAYER_OFF), { gone: [...KINDS, 'Desligada'], kept: ['TEXTO-VISIVEL'], name });
    await check(make(LAYER_ON), { gone: ['Desligada'], kept: [...KINDS, 'TEXTO-VISIVEL'], formats: ['normal'], name: `${name}, ligada` });
  }
});

test('camada com o nome só numa lista que a prévia não olha, ou com dois estados: a página sai como imagem', async () => {
  const other = '/Properties << /MC9 51 0 R >>';
  const block = `/Resources << /Font << /F1 9 0 R >> /XObject << /B 53 0 R >> ${PROPS} >>`;
  const places = {
    'a página tem a lista de camadas, sem o nome': tree({ page: `/Resources << ${USUAL} ${other} >>`, middle: `/Resources << ${PROPS} >>` }),
    'o bloco tem lista, sem o nome': tree({ page: block, content: `${VISIBLE}/B Do`, objects: { 53: form(IN_LAYER, `/BBox [0 0 600 800] /Resources << ${USUAL} >>`) } }),
    'conteúdo em dois pedaços, com o nome na lista de um': tree({ contents: '[31 0 R 30 0 R]', contentDict: `/Resources << ${PROPS} >>`, objects: { 31: { data: ' ' } } }),
    'o desenho da anotação sem o nome': tree({ page: `/Resources << ${USUAL} ${PROPS} >>`, content: VISIBLE, more: '/Annots [60 0 R]', objects: STAMP(`/Resources << ${USUAL} >>`) }),
  };
  for (const [name, make] of Object.entries(places)) {
    await check(make(LAYER_OFF), { gone: [...KINDS, 'TEXTO-VISIVEL', 'Desligada'], asImage: [0], name });
    await check(make(LAYER_ON), { gone: ['Desligada'], kept: [...KINDS, 'TEXTO-VISIVEL'], formats: ['normal'], name: `${name}, ligada` });
  }
  // O mesmo nome, ligado na lista da página e desligado na de cima, e ao contrário.
  for (const [near, far] of [[50, 51], [51, 50]]) {
    await check(tree({ page: `/Resources << ${USUAL} /Properties << /MC0 ${near} 0 R >> >>`, middle: `/Resources << /Properties << /MC0 ${far} 0 R >> >>` })(LAYER_OFF),
      { gone: [...KINDS, 'TEXTO-VISIVEL'], asImage: [0], formats: ['normal'], name: `${near} e ${far}` });
  }
  // Numa página de duas, só ela.
  const pair = raw([[VISIBLE], [`${line('OUTRA-PAGINA', 150, 500)}BT 7 Tr /F1 12 Tf 150 400 Td /OC /MC0 BDC (MARCA-TEXTO) Tj EMC ET`, PROPS]], LAYERS, LAYER_OFF);
  await check(pair, { gone: ['MARCA-TEXTO', 'OUTRA-PAGINA'], kept: ['TEXTO-VISIVEL'], indices: [0, 1], asImage: [1], formats: ['normal'] });
});

test('nome de camada repetido no bloco e na página, para camadas diferentes: cada um segue a sua', async () => {
  const make = (inner, outer) => tree({
    page: `/Resources << /Font << /F1 9 0 R >> /XObject << /B 53 0 R >> /Properties << /MC0 ${outer} 0 R >> >>`, content: `${VISIBLE}/OC /MC0 BDC ${line('DA-PAGINA', 150, 600)}EMC /B Do`,
    objects: { 53: form(IN_LAYER, `/BBox [0 0 600 800] /Resources << ${USUAL} /Properties << /MC0 ${inner} 0 R >> >>`) } })(LAYER_OFF);
  await check(make(50, 51), { gone: KINDS, kept: ['TEXTO-VISIVEL', 'DA-PAGINA'], formats: ['normal'] });
  await check(make(51, 50), { gone: ['DA-PAGINA'], kept: ['TEXTO-VISIVEL', ...KINDS], formats: ['normal'] });
});

test('imagem e bloco com camada própria (/OC), com o nome numa lista de cima: ocultos saem, e ligados continuam', async () => {
  const objects = { 52: { ...LAYERS[52], dict: `${LAYERS[52].dict} /OC 50 0 R` }, 53: form(line('MARCA-TEXTO', 150, 300), '/BBox [0 0 600 800] /OC 50 0 R /Resources << /Font << /F1 9 0 R >> >>') };
  const content = `${VISIBLE}q 50 0 0 50 150 200 cm /IM Do Q /B Do`;
  const both = '/XObject << /IM 52 0 R /B 53 0 R >>';
  const above = tree({ page: '/Resources << /Font << /F1 9 0 R >> >>', middle: `/Resources << ${both} >>`, content, objects });
  await check(above(LAYER_OFF), { gone: ['MARCA-TEXTO', 'MARCA-IMAGEM'], kept: ['TEXTO-VISIVEL'] });
  await check(above(LAYER_ON), { kept: ['MARCA-TEXTO', 'MARCA-IMAGEM', 'TEXTO-VISIVEL'], formats: ['normal'] });
  // O nome falta na lista mais perto: a prévia não desenha, e o arquivo não leva.
  for (const [name, make] of Object.entries({
    página: tree({ page: '/Resources << /Font << /F1 9 0 R >> /XObject << /X 54 0 R >> >>', middle: `/Resources << ${both} >>`, content, objects: { ...objects, 54: form('') } }),
    bloco: tree({ page: `/Resources << /Font << /F1 9 0 R >> /XObject << /C 54 0 R /IM 52 0 R /B 53 0 R >> >>`, content: '/C Do', objects: { ...objects, 54: form(content, '/BBox [0 0 600 800] /Resources << /Font << /F1 9 0 R >> >>') } }),
  })) await check(make(LAYER_OFF), { gone: ['MARCA-TEXTO', 'MARCA-IMAGEM'], kept: ['TEXTO-VISIVEL'], formats: ['normal'], name });
});

test('nome de camada que não está em lista nenhuma: o conteúdo continua, como na prévia', async () => {
  await check(tree({})(LAYER_OFF), { gone: ['Desligada'], kept: [...KINDS, 'TEXTO-VISIVEL'], formats: ['normal'] });
});

test('fonte, imagem, bloco e padrão só na lista de um nó de cima: o que está à vista fica, e o de fora sai', async () => {
  const objects = { 52: { dict: LAYERS[52].dict, data: 'IMAGEM-FICA!' }, 54: { dict: LAYERS[52].dict, data: 'IMAGEM-FORA!' }, 53: form(`${line('BLOCO-FICA', 150, 300)}${line('BLOCO-FORA', 150, 50)}`, '/BBox [0 0 600 800] /Resources << /Font << /F1 9 0 R >> >>'),
    55: { dict: '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 20 20] /XStep 20 /YStep 20 /Resources << >>', data: '1 0 0 rg 3.25 4.5 5.75 6.25 re f' } };
  const list = '/Resources << /Font << /F1 9 0 R >> /XObject << /IM 52 0 R /OUT 54 0 R /B 53 0 R >> /Pattern << /P 55 0 R >> >>';
  const content = `${line('TEXTO-FICA', 150, 500)}${line('TEXTO-FORA', 150, 20)}q 50 0 0 50 150 200 cm /IM Do Q q 50 0 0 50 150 10 cm /OUT Do Q /B Do /Pattern cs /P scn 200 400 100 100 re f`;
  const expected = { gone: ['TEXTO-FORA', 'IMAGEM-FORA!', 'BLOCO-FORA'], kept: ['TEXTO-FICA', 'IMAGEM-FICA!', 'BLOCO-FICA', '3.25 4.5 5.75 6.25 re'], formats: ['normal', 'com senha'] };
  await check(tree({ page: '/Resources << /ProcSet [/PDF] >>', more: CROP, middle: list, content, objects })(''), { ...expected, name: 'nó de cima' });
  await check(tree({ page: '/Resources << >>', more: CROP, top: list, middle: '/Resources << /ExtGState << >> >>', content, objects })(''), { ...expected, name: 'dois nós acima' });
  await check(tree({ page: '', more: CROP, contentDict: list, content, objects })(''), { ...expected, name: 'conteúdo' });
});

// ---------- Descrição na própria marca ----------

// As formas da marca com a lista escrita nela: bem formadas, e com um operando a mais. text: o que ela marca.
const marksOf = (key, value, text) => {
  const list = `<< /${key} ${value} >>`;
  const escaped = key.replace(/.$/, (c) => `#${c.charCodeAt(0).toString(16)}`);
  return {
    normal: `/Span ${list} BDC ${text} EMC`,
    'com MCID e Lang': `/Figure << /MCID 0 /Lang (pt) /${key} ${value} /BBox [0 0 1 1] >> BDC ${text} EMC`,
    'texto em hexadecimal': `/Span << /${key} <${Buffer.from(value).toString('hex')}> >> BDC ${text} EMC`,
    'sem espaços': `/Span<</${key}${value}>>BDC ${text} EMC`,
    'em Artifact': `/Artifact << /Type /Pagination /${key} ${value} >> BDC ${text} EMC`,
    'em DP': `/Span ${list} DP ${text}`,
    aninhada: `/Span << /K [ ${list} ] >> BDC ${text} EMC`,
    'dentro de BT': text.replace(/\(.*\) Tj/, (shown) => `/Span ${list} BDC ${shown} EMC`),
    'por nome': `/Span /${key} BDC ${text} EMC`,
    'nome escapado': `/Span << /${escaped} ${value} >> BDC ${text} EMC`,
    'com comentário': `/Span % nota\n ${list} BDC ${text} EMC`,
    'null entre': `/Span null ${list} BDC ${text} EMC`,
    'número entre': `/Span 5 ${list} BDC ${text} EMC`,
    'nome a mais': `/X /Span ${list} BDC ${text} EMC`,
    'duas listas': `/Span << /T 1 >> ${list} BDC ${text} EMC`,
    'número antes': `5 /Span ${list} BDC ${text} EMC`,
    'número entre, em DP': `/Span 5 ${list} DP ${text}`,
    'duas listas, em DP': `/Span << /T 1 >> ${list} DP ${text}`,
  };
};

test('texto alternativo na própria marca: sai, na página e num bloco, e o desenho não muda', async (context) => {
  context.after(stopRenderer);
  const { renderPdfPage, pageTextItems } = await startRenderer();
  const left = (file, cases) => cases.filter(({ forms }) => forms.some((secret) => file.includes(secret))).map(({ name }) => name);
  const look = async (key, file, n) => ({
    pixels: latin1((await renderPdfPage(key, file, n, { maxSide: 200 })).data),
    items: (await pageTextItems(key, file, n)).items,
  });
  const stayed = [];
  for (const key of ['Alt', 'ActualText', 'E']) {
    for (const place of ['página', 'bloco']) {
      const objects = {};
      const cases = Object.keys(marksOf(key, '', '')).map((shape, n) => {
        const secret = `SEGREDO-${n}-FIM`;
        const content = `0 0 1 rg 100 200 ${100 + n * 20} 90 re f ${marksOf(key, `(${secret})`, `BT /F1 40 Tf 100 400 Td (MARCADO-${n}-FIM) Tj ET`)[shape]} 1 0 0 rg 100 600 90 90 re f`;
        const lists = `/Font << /F1 9 0 R >> /Properties << /${key} << /MCID 1 /${key} (${secret}) >> >>`;
        if (place === 'bloco') objects[100 + n] = form(content, `/BBox [0 0 600 800] /Resources << ${lists} >>`);
        return { name: `${key}, ${shape}, ${place}`, forms: [secret, Buffer.from(secret).toString('hex')], page: place === 'bloco' ? ['/B Do', `/XObject << /B ${100 + n} 0 R >>`] : [content, lists] };
      });
      const origin = raw(cases.map(({ page }) => page), objects);
      assert.equal(left(await everything(origin), cases).length, cases.length, 'a origem tem todos');
      const { bytes, text, asImage } = await output(origin, [...cases.keys()]);
      assert.deepEqual(asImage, []);
      stayed.push(...left(text, cases));
      const seen = new Set();
      for (const [n, { name }] of cases.entries()) {
        const [was, is] = [await look(origin, origin, n), await look(bytes, bytes, n)];
        assert.deepEqual(is.items.map(({ str }) => str), [`MARCADO-${n}-FIM`], name);
        assert.deepEqual(is, was, name);
        seen.add(was.pixels);
      }
      assert.equal(seen.size, cases.length, 'o desenho aparece: cada página tem um quadro de outro tamanho');
    }
  }
  assert.deepEqual(stayed, [], 'nenhum fica');
});
