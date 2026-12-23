// Imagens de dentro do Word (#55, e o recorte, #60): do .docx ao PDF, nada além do que se vê; a prévia e o PDF na mesma posição; e a
// tarja apagando no PDF o pedaço coberto na prévia. O navegador é o de helpers/browser.js, com pixels de verdade.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDocument } from '../web/js/document.js';
import { readDocx } from '../web/js/docx.js';
import { embedFonts } from '../web/js/pdfa-fonts.js';
import { openCertificate } from '../web/js/sign.js';
import { protectPdf } from '../web/js/pdf-crypt.js';
import { layoutPage } from '../web/js/pdf.js';
import { redactLayout, toUnrotated, paintRedactions } from '../web/js/redact.js';
import { canvasToBlob, decodeFile, renderPageAsync } from '../web/js/imaging.js';
import { prepareImage } from '../web/js/edit-image.js';
import { imageRecord } from '../web/js/edit-media.js';
import { buildPdf, qpdfCheck, qpdfRun } from './helpers/qpdf.js';
import { drawing, makeDocx, p, vmlPicture } from './helpers/docx.js';
import { decodeJpeg, encodeJpeg, exif, expandPdf, iccSegments, join, pdfImages, segment, withSegments } from './helpers/jpeg.js';
import { fakeBrowser, makePng, orient } from './helpers/browser.js';

let browser;
const install = (options) => { browser?.remove(); browser = fakeBrowser(options); return browser; };
afterEach(() => { browser?.remove(); browser = null; });

const fixture = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');

// Foto como a pessoa a vê: uma cor por quarto.
const COLORS = { A: [230, 40, 40], B: [40, 200, 40], C: [40, 40, 230], D: [230, 220, 40] };
function quarters(width, height) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(COLORS['ABCD'[(y >= height / 2 ? 2 : 0) + (x >= width / 2 ? 1 : 0)]], (y * width + x) * 4);
  }
  return { width, height, data };
}
const VIEW = quarters(32, 48);
const INVERSE = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 8, 7: 7, 8: 6 };
/** JPEG que, virado pela orientação dada, mostra a imagem view. */
const photoSeenAs = (view, orientation, extra = {}) => withSegments(encodeJpeg(orient(view, INVERSE[orientation])), exif({ orientation, ...extra }));

// Quais quartos (cores) aparecem em cada canto da imagem; '#' para preto e '_' para branco.
function corners({ width, height, data }) {
  return [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].map(([u, v]) => {
    const at = (Math.floor(v * height) * width + Math.floor(u * width)) * 4;
    const color = [...data.subarray(at, at + 3)];
    const near = (other) => color.every((value, i) => Math.abs(value - other[i]) < 30);
    return Object.keys(COLORS).find((key) => near(COLORS[key])) ?? (near([0, 0, 0]) ? '#' : near([255, 255, 255]) ? '_' : '?');
  }).join('');
}
const assertClose = (a, b, label) => {
  assert.deepEqual([a.width, a.height], [b.width, b.height], label);
  let worst = 0;
  for (let i = 0; i < a.data.length; i++) worst = Math.max(worst, Math.abs(a.data[i] - b.data[i]));
  assert.ok(worst <= 6, `${label}: diferença de ${worst}`);
};

/** .docx com imagens: files é {nome: bytes}, boxes a lista [nome, largura, altura, opções do drawing ou {vml: atributos}]. */
function docxWith(files, boxes) {
  const names = Object.keys(files);
  return makeDocx({
    body: p('Relatório') + boxes.map(([name, w, h, options = {}]) => {
      const id = `img${names.indexOf(name)}`;
      return `<w:p>${options.vml === undefined ? drawing(id, w, h, options) : vmlPicture(id, w, h, options.vml)}</w:p>`;
    }).join(''),
    rels: names.map((name, i) => [`img${i}`, 'image', `media/${name}`]),
    extra: Object.fromEntries(names.map((name) => [`word/media/${name}`, files[name]])),
  });
}
const open = (docx) => openDocument(new Blob([docx]));
const imagesOf = (pages) => pages.flatMap((page) => page.items.filter((item) => item.type === 'image'));

/** O documento nas quatro saídas: {tipo: bytes}. O com senha vem decifrado pelo qpdf (null sem ele, fora do CI). */
async function outputs(pages, signer) {
  const plain = buildPdf(pages);
  const pdfa = buildPdf(pages, { pdfa: true, fonts: await embedFonts(pages) });
  const { bytes: secret } = await protectPdf(plain, 'senha');
  qpdfCheck(secret, 'senha');
  const signed = await signer.sign(pages, new Date(), { pdfa: true, fonts: await embedFonts(pages) });
  qpdfCheck(signed);
  return { secret, files: { normal: plain, 'PDF/A': pdfa, 'com senha': qpdfRun(['--password=senha', '--decrypt'], secret)?.output, assinado: signed } };
}

// ---------- Nada além do que se vê ----------

const jpeg = fixture('rgb-40x30.jpg');
const EXAMPLES = {
  'foto com GPS, aparelho e data': [withSegments(jpeg, exif({ gps: 'MARCA-GPS', make: 'MARCA-APARELHO', date: 'MARCA-DATA' })), ['MARCA-GPS', 'MARCA-APARELHO', 'MARCA-DATA']],
  'foto com miniatura': [withSegments(jpeg, exif({ thumbnail: 'MARCA-MINIATURA' })), ['MARCA-MINIATURA']],
  'comentário, XMP, IPTC, C2PA e dados depois do fim': [join(withSegments(jpeg, segment(0xfe, 'MARCA-COMENTARIO'),
    segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0MARCA-XMP'), segment(0xed, 'Photoshop 3.0\0MARCA-IPTC'), segment(0xeb, 'JP MARCA-C2PA')), 'MARCA-FIM'),
  ['MARCA-COMENTARIO', 'MARCA-XMP', 'MARCA-IPTC', 'MARCA-C2PA', 'MARCA-FIM']],
  'foto virada pelo EXIF': [photoSeenAs(VIEW, 6, { gps: 'MARCA-VIRADA' }), ['MARCA-VIRADA']],
  'perfil de cor e EXIF': [withSegments(jpeg, exif({ gps: 'MARCA-ICC' }), ...iccSegments(400)), ['MARCA-ICC']],
  'cinza com comentário': [withSegments(fixture('gray-16x24.jpg'), segment(0xfe, 'MARCA-CINZA')), ['MARCA-CINZA']],
  'JPEG com defeito': [join(jpeg.subarray(0, -2), 'MARCA-DEFEITO', jpeg.subarray(-2)), ['MARCA-DEFEITO']],
  'PNG com texto e EXIF': [makePng(quarters(16, 24), [['tEXt', 'Comment\0MARCA-TEXTO'], ['eXIf', 'MM\0*MARCA-PNG']]), ['MARCA-TEXTO', 'MARCA-PNG']],
};

test('do .docx ao PDF: cada marcador está no Word e não está no PDF normal, PDF/A, com senha e assinado', async (t) => {
  install();
  const signer = await openCertificate(fixture('certificados/titular-aes.pfx'), 'senha-de-teste');
  t.after(() => signer.discard());
  for (const [name, [bytes, marks]] of Object.entries(EXAMPLES)) {
    const docx = docxWith({ 'a.img': bytes }, [['a.img', 160, 240]]);
    const source = latin1([...(await readDocx(docx)).images.values()][0].bytes);
    for (const mark of marks) assert.ok(source.includes(mark), `${mark} no Word`);

    const { pages, notes } = await open(docx);
    assert.deepEqual(notes, [], name);
    const [item] = imagesOf(pages);
    const { secret, files } = await outputs(pages, signer);
    for (const [kind, pdf] of Object.entries(files)) {
      if (!pdf) continue; // sem o qpdf, fora do CI
      const label = `${name}, ${kind}`;
      const text = expandPdf(pdf);
      assert.ok(text.includes('Relat') && text.includes(latin1(item.jpeg)), `${label}: a busca enxerga o conteúdo e a imagem`);
      assert.doesNotMatch(text, /MARCA|Exif|8BIM|ns\.adobe\.com\/xap/, label);
    }
    // Aberto com a senha por outro leitor: a imagem é a da prévia.
    const [[shown]] = await pdfImages(secret, 'senha');
    assertClose(shown, item.bitmap.pixels(), name);
  }
});

test('JPEG sem metadado nenhum vai para o PDF com os mesmos bytes, e a prévia é a de hoje', async () => {
  install();
  for (const name of ['rgb-40x30.jpg', 'gray-16x24.jpg', 'progressive-40x30.jpg']) {
    const bytes = fixture(name);
    const [item] = imagesOf((await open(docxWith({ 'a.jpg': bytes }, [['a.jpg', 100, 80]]))).pages);
    assert.deepEqual(item.jpeg, bytes, name);
    assert.deepEqual(item.bitmap.pixels().data, (await decodeJpeg(bytes)).data, name);
  }
  assert.deepEqual(browser.encoded, [], 'nenhuma foi redesenhada');
});

test('JPEG com metadado e sem orientação: sem recompressão, com os mesmos pixels de antes', async () => {
  install();
  for (const orientation of [1, 0, 9]) {
    const dirty = withSegments(jpeg, exif({ gps: 'MARCA', orientation }));
    const [item] = imagesOf((await open(docxWith({ 'a.jpg': dirty }, [['a.jpg', 100, 80]]))).pages);
    assert.deepEqual(item.jpeg, jpeg);
    assert.deepEqual(item.bitmap.pixels().data, (await decodeJpeg(dirty)).data);
  }
  assert.deepEqual(browser.encoded, []);
});

test('perfil de cor: fica no JPEG, que não é redesenhado', async () => {
  install();
  const [bytes, [mark]] = EXAMPLES['perfil de cor e EXIF'];
  assert.ok(latin1(bytes).includes(mark));
  const [item] = imagesOf((await open(docxWith({ 'a.jpg': bytes }, [['a.jpg', 160, 240]]))).pages);
  assert.deepEqual(browser.encoded, [], 'não foi redesenhada');
  for (const icc of iccSegments(400)) assert.ok(latin1(item.jpeg).includes(latin1(icc)), 'o perfil está no JPEG');
  assert.ok(!latin1(item.jpeg).includes(mark));
});

test('a imagem que não dá para limpar nem redesenhar fica de fora, com o aviso', async () => {
  install();
  const { pages, notes } = await open(docxWith({ 'a.jpg': withSegments(jpeg.subarray(0, 60), exif({ gps: 'MARCA' })), 'b.jpg': jpeg }, [['a.jpg', 100, 80], ['b.jpg', 100, 80]]));
  assert.equal(imagesOf(pages).length, 1);
  assert.deepEqual(notes, ['Ficou de fora do PDF: 1 imagem.']);
  assert.doesNotMatch(expandPdf(buildPdf(pages)), /MARCA/);
});

// ---------- Posição ----------

const UPRIGHT = [160, 240];
const LYING = [240, 160];

/** O marcador está na primeira imagem do Word. */
async function assertMarked(docx, mark, label) {
  const [{ bytes }] = (await readDocx(docx)).images.values();
  assert.ok(latin1(bytes).includes(mark), `${label}: ${mark} no Word`);
}
/** O PDF não tem marcador nem EXIF, e tem só `count` imagens, mesmo contando as que não aparecem. */
function assertCleanPdf(pdf, count, label) {
  const text = expandPdf(pdf);
  assert.doesNotMatch(text, /MARCA|Exif/, label);
  assert.equal(text.match(/\/Subtype ?\/Image\b/g)?.length, count, `${label}: imagens no PDF`);
}

test('as 8 orientações, em caixa em pé e deitada: o PDF mostra a foto como a prévia, sem depender do navegador', async () => {
  for (const noneRotates of [true, false]) {
    for (let orientation = 1; orientation <= 8; orientation++) {
      install({ noneRotates });
      // Vista em pé (32 × 48). Gravada: deitada de 5 a 8.
      const photo = photoSeenAs(VIEW, orientation, { gps: 'MARCA-POSICAO' });
      const docx = docxWith({ 'a.jpg': photo }, [['a.jpg', ...UPRIGHT], ['a.jpg', ...LYING]]);
      const label = `orientação ${orientation}`;
      await assertMarked(docx, 'MARCA-POSICAO', label);
      const { pages } = await open(docx);
      const [first, second] = imagesOf(pages);
      assertClose(first.bitmap.pixels(), VIEW, `${label}, prévia na caixa em pé`);
      const stored = orientation < 5 ? VIEW : orient(VIEW, INVERSE[orientation]);
      assertClose(second.bitmap.pixels(), stored, `${label}, prévia na caixa deitada`);
      assert.equal(first.jpeg === second.jpeg, orientation < 5, `${label}: uma variante por posição`);

      const pdf = buildPdf(pages);
      assertCleanPdf(pdf, orientation < 5 ? 1 : 2, label);
      const shown = (await pdfImages(pdf)).flat();
      assert.equal(shown.length, 2);
      assertClose(shown[0], first.bitmap.pixels(), `${label}, PDF na caixa em pé`);
      assertClose(shown[1], second.bitmap.pixels(), `${label}, PDF na caixa deitada`);
      assert.deepEqual([shown[0].matrix[0], shown[0].matrix[3], shown[1].matrix[0], shown[1].matrix[3]], [...UPRIGHT, ...LYING]);
      // Redesenhada só quando vira; como gravada vai sem recompressão.
      assert.equal(browser.encoded.length, orientation === 1 ? 0 : 1, label);
      for (const { quality } of browser.encoded) assert.ok(quality >= 0.92);
      if (orientation >= 5) assert.deepEqual(second.jpeg, encodeJpeg(stored), `${label}: mesmos dados comprimidos`);
    }
  }
});

test('foto quase quadrada segue o EXIF nas duas caixas', async () => {
  install();
  const view = quarters(40, 41);
  const { pages } = await open(docxWith({ 'a.jpg': photoSeenAs(view, 6) }, [['a.jpg', ...UPRIGHT], ['a.jpg', ...LYING]]));
  const [first, second] = imagesOf(pages);
  assertClose(first.bitmap.pixels(), view, 'em pé');
  assert.equal(first.jpeg, second.jpeg);
});

test('foto com defeito e orientação: redesenhada, e a posição ainda segue a caixa', async () => {
  for (const noneRotates of [true, false]) {
    install({ noneRotates });
    const whole = photoSeenAs(VIEW, 6);
    const photo = join(whole.subarray(0, -2), 'MARCA', whole.subarray(-2));
    const { pages } = await open(docxWith({ 'a.jpg': photo }, [['a.jpg', ...UPRIGHT], ['a.jpg', ...LYING]]));
    const [first, second] = imagesOf(pages);
    assertClose(first.bitmap.pixels(), VIEW, 'em pé');
    assertClose(second.bitmap.pixels(), orient(VIEW, 8), 'como gravada');
    for (const item of [first, second]) assertClose(await decodeJpeg(item.jpeg), item.bitmap.pixels(), 'PDF');
  }
});

test('foto virada sai no tamanho original; se o canvas do aparelho não aguentar, sai reduzida', async () => {
  const photo = photoSeenAs(quarters(16, 2560), 6);
  const docx = docxWith({ 'a.jpg': photo }, [['a.jpg', 4, 640]]);
  install();
  const [item] = imagesOf((await open(docx)).pages);
  const { width, height } = await decodeJpeg(item.jpeg);
  assert.deepEqual([width, height], [16, 2560]);
  install({ limit: 16 * 2500 });
  const [reduced] = imagesOf((await open(docx)).pages);
  const small = await decodeJpeg(reduced.jpeg);
  assert.deepEqual([small.width, small.height], [15, 2400]);
  assert.deepEqual([reduced.bitmap.width, reduced.bitmap.height], [15, 2400]);
});

// ---------- Tarja ----------

// A função de verdade do app.js, que não dá para importar no Node (ele monta a tela inteira ao carregar).
const source = /\nasync function redactDocumentPage\(page\) \{\n[^]*?\n\}\n/.exec(readFileSync(new URL('../web/js/app.js', import.meta.url), 'utf8'))[0];
const redactDocumentPage = new Function('redactLayout', 'toUnrotated', 'paintRedactions', 'canvasToBlob', `${source}; return redactDocumentPage;`)(
  redactLayout, toUnrotated, paintRedactions, canvasToBlob);

test('tarja e troca de texto sobre foto orientada apagam no PDF o quarto coberto na prévia', async () => {
  for (const noneRotates of [true, false]) {
    for (let orientation = 1; orientation <= 8; orientation++) {
      for (const box of [UPRIGHT, LYING]) {
        for (const [extra, mark] of [[{}, '#'], [{ color: 'white', text: 'NOVO' }, '_']]) {
          install({ noneRotates });
          const docx = docxWith({ 'a.jpg': photoSeenAs(VIEW, orientation, { gps: 'MARCA-TARJA' }) }, [['a.jpg', ...box]]);
          const label = `orientação ${orientation}, caixa ${box}, 'none' ${noneRotates ? 'gira' : 'não gira'}`;
          await assertMarked(docx, 'MARCA-TARJA', label);
          const { pages: [layout] } = await open(docx);
          const [item] = imagesOf([layout]);
          const seen = corners(item.bitmap.pixels());
          // Cobre na prévia o quarto superior esquerdo da caixa.
          const cover = {
            ...extra, x0: item.x / layout.width, y0: item.y / layout.height,
            x1: (item.x + item.w / 2) / layout.width, y1: (item.y + item.h / 2) / layout.height,
          };
          const redacted = await redactDocumentPage({ layout, rotation: 0, redactions: [cover] });
          const pdf = buildPdf([{ ...redacted, redactions: undefined }]);
          assertCleanPdf(pdf, 1, label);
          const shownImages = (await pdfImages(pdf)).flat();
          assert.equal(shownImages.length, 1, label);
          const [shown] = shownImages;
          assert.equal(corners(shown), mark + seen.slice(1), label);
          assert.ok(!corners(shown).includes(seen[0]), `${label}: o coberto sumiu`);
        }
      }
    }
  }
});

// ---------- Recorte ----------

// A parte cortada é toda de tons de magenta, que não existem no resto: é o marcador, nos pixels e nos bytes.
const isCut = (r, g, b) => r > 150 && g < 110 && b > 150;
/** view com uma margem de parte cortada: pixels de cada lado. */
function withMargin(view, { l = 0, t = 0, r = 0, b = 0 }) {
  const [width, height] = [view.width + l + r, view.height + t + b];
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let i = 0, seed = 7; i < width * height; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    data.set([200 + (seed >> 8) % 56, (seed >> 14) % 60, 200 + (seed >> 20) % 56], i * 4);
  }
  for (let y = 0; y < view.height; y++) data.set(view.data.subarray(y * view.width * 4, (y + 1) * view.width * 4), ((y + t) * width + l) * 4);
  return { width, height, data };
}
const countCut = ({ data }) => {
  let count = 0;
  for (let i = 0; i < data.length; i += 4) if (isCut(data[i], data[i + 1], data[i + 2])) count++;
  return count;
};
/** Pedaços dos dados comprimidos do JPEG, do começo ao fim, que se reconhecem em qualquer lugar. */
function fingerprints(bytes) {
  const text = latin1(bytes);
  const out = [];
  for (let i = text.indexOf('\xff\xda') + 14; i + 26 < text.length; i += 24) {
    const part = text.slice(i, i + 24);
    if (new Set(part).size >= 14) out.push(part);
  }
  return out;
}
const srcRect = (crop) => ({ fill: `<a:srcRect ${Object.entries(crop).map(([side, value]) => `${side}="${Math.round(value * 100000)}"`).join(' ')}/><a:stretch><a:fillRect/></a:stretch>` });
const SPLIT = { l: 8, t: 6, r: 24, b: 42 }; // em volta da VIEW (32 × 48), dá 64 × 96
const CROP = { l: 0.125, t: 0.0625, r: 0.375, b: 0.4375 };
const BOX = [160, 240];
const only = (view, x, y, width, height) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row++) data.set(view.data.subarray(((y + row) * view.width + x) * 4, ((y + row) * view.width + x + width) * 4), row * width * 4);
  return { width, height, data };
};
const onWhite = (view, x, y, width, height) => {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let row = 0; row < view.height; row++) data.set(view.data.subarray(row * view.width * 4, (row + 1) * view.width * 4), ((y + row) * width + x) * 4);
  return { width, height, data };
};

// Nome: [imagem inteira, arquivo, caixa, o que se vê].
const CROPPED = {
  'JPEG cortado embaixo': [withMargin(VIEW, { b: 48 }), encodeJpeg, [...BOX, srcRect({ b: 0.5 })], VIEW],
  'PNG cortado dos lados': [withMargin(VIEW, { l: 8, r: 24 }), makePng, [...BOX, srcRect({ l: 0.125, r: 0.375 })], VIEW],
  'foto com orientação guardada e recorte': [withMargin(VIEW, SPLIT), (view) => photoSeenAs(view, 6), [...BOX, srcRect(CROP)], VIEW],
  'sobra de um lado e corte do outro': [withMargin(VIEW, { r: 32 }), encodeJpeg, [240, 240, srcRect({ l: -0.25, r: 0.5 })], onWhite(VIEW, 16, 0, 48, 48)],
  'JPEG no formato antigo': [withMargin(VIEW, SPLIT), encodeJpeg, [...BOX, { vml: 'cropleft="8192f" croptop=".0625" cropright="24576f" cropbottom="0.4375"' }], VIEW],
  'PNG no formato antigo': [withMargin(VIEW, { b: 48 }), makePng, [...BOX, { vml: 'cropbottom="32768f"' }], VIEW],
  'foto com orientação, no formato antigo': [withMargin(VIEW, SPLIT), (view) => photoSeenAs(view, 8), [...BOX, { vml: 'cropleft="8192f" croptop="4096f" cropright="24576f" cropbottom="28672f"' }], VIEW],
};

test('recorte, do .docx ao PDF: a parte cortada está no Word e não está em nenhuma das quatro saídas', async (t) => {
  install();
  const signer = await openCertificate(fixture('certificados/titular-aes.pfx'), 'senha-de-teste');
  t.after(() => signer.discard());
  for (const [name, [whole, encode, box, view]] of Object.entries(CROPPED)) {
    const docx = docxWith({ 'a.img': encode(whole) }, [['a.img', ...box]]);
    // Na origem: nos pixels e nos bytes (os do PNG já descomprimidos).
    const source = [...(await readDocx(docx)).images.values()][0].bytes;
    const decoded = (await createImageBitmap(new Blob([source]))).pixels();
    assert.ok(countCut(decoded) >= 32 * 32, `${name}: a parte cortada está no Word`);
    // Marcas da parte cortada. PNG: pixels crus e dados comprimidos. JPEG: até 40 trechos que a parte visível não tem.
    const visible = latin1(encodeJpeg(view));
    const prints = source[0] === 0x89 ? [] : fingerprints(source).filter((mark) => !visible.includes(mark));
    const marks = source[0] === 0x89 ? [latin1(whole.data.subarray(-32)), latin1(source.subarray(60, 100))]
      : prints.filter((_, i) => i % Math.ceil(prints.length / 40) === 0);
    assert.ok(marks.length > 1 && (source[0] === 0x89 || marks.every((mark) => latin1(source).includes(mark))), `${name}: marcas nos bytes`);

    const { pages, notes } = await open(docx);
    assert.deepEqual(notes, [], name);
    const [item] = imagesOf(pages);
    assertClose(item.bitmap.pixels(), view, `${name}, prévia`);
    assert.equal(countCut(item.bitmap.pixels()), 0, `${name}, prévia`);
    const { secret, files } = await outputs(pages, signer);
    for (const [kind, pdf] of Object.entries(files)) {
      if (!pdf) continue; // sem o qpdf, fora do CI
      const label = `${name}, ${kind}`;
      const text = expandPdf(pdf);
      assert.ok(text.includes('Relat') && text.includes(latin1(item.jpeg)), `${label}: a busca enxerga o conteúdo e a imagem`);
      for (const mark of marks) assert.ok(!text.includes(mark), label);
      assert.equal(text.split('/Subtype /Image').length + text.split('/Subtype/Image').length - 2, 1, `${label}: uma imagem só no arquivo`);
      const shown = (await pdfImages(pdf)).flat();
      assert.equal(shown.length, 1, label);
      assertClose(shown[0], view, label);
      assert.equal(countCut(shown[0]), 0, label);
    }
    const [[opened]] = await pdfImages(secret, 'senha');
    assertClose(opened, view, `${name}, aberto com a senha`);
  }
});

test('recorte só com sobra: a imagem inteira, com a sobra em branco', async () => {
  install();
  for (const [bytes, box] of [[encodeJpeg(VIEW), srcRect({ l: -0.25, t: -0.5, r: -0.25 })], [makePng(VIEW), { vml: 'cropleft="-.25" croptop="-32768f" cropright="-.25"' }]]) {
    const [item] = imagesOf((await open(docxWith({ 'a.img': bytes }, [['a.img', 240, 360, box]]))).pages);
    assertClose(await decodeJpeg(item.jpeg), onWhite(VIEW, 8, 24, 48, 72), 'PDF');
    assertClose(item.bitmap.pixels(), onWhite(VIEW, 8, 24, 48, 72), 'prévia');
    for (const { quality } of browser.encoded) assert.ok(quality >= 0.92);
  }
});

test('a mesma imagem com e sem recorte: uma variante por recorte, e a inteira igual a hoje', async (t) => {
  install();
  const signer = await openCertificate(fixture('certificados/titular-aes.pfx'), 'senha-de-teste');
  t.after(() => signer.discard());
  const whole = withMargin(VIEW, SPLIT);
  const bytes = encodeJpeg(whole);
  const anchor = '<wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV>';
  const docx = docxWith({ 'a.jpg': bytes }, [
    ['a.jpg', ...BOX, srcRect(CROP)], ['a.jpg', ...BOX], ['a.jpg', 80, 120, { ...srcRect(CROP), anchor }], ['a.jpg', 80, 40, srcRect({ b: 0.625 })],
  ]);
  const source = [...(await readDocx(docx)).images.values()][0].bytes;
  assert.ok(countCut(await decodeJpeg(source)) > 0, 'a parte cortada está no Word');
  const { pages, notes } = await open(docx);
  assert.deepEqual(notes, []);
  const [cut, full, floating, top] = [[160, true], [160, false], [80, true], [80, true]].map(([w, crop], i) =>
    imagesOf(pages).filter((item) => Math.round(item.w) === w && Boolean(item.crop) === crop)[i === 3 ? 1 : 0]);
  assertClose(cut.bitmap.pixels(), VIEW, 'recortada');
  assert.deepEqual(full.jpeg, bytes);
  assert.deepEqual(full.bitmap.pixels().data, (await decodeJpeg(bytes)).data);
  const pair = [floating, top].sort((a, b) => b.h - a.h);
  assert.equal(pair[0].jpeg, cut.jpeg, 'o mesmo recorte é o mesmo objeto');
  assert.deepEqual([pair[1].bitmap.width, pair[1].bitmap.height], [64, 36]);
  assert.equal(new Set(imagesOf(pages).map((item) => item.jpeg)).size, 3);
  assert.equal(browser.encoded.length, 2);

  // No PDF: cada uso com a sua imagem, e três imagens no arquivo. Os bytes da inteira estão lá com razão, uma vez só.
  const topView = only(whole, 0, 0, 64, 36); // ainda mostra parte da margem
  assert.ok(countCut(topView) > 0);
  const { secret, files } = await outputs(pages, signer);
  const uses = { '160 × 240': [VIEW, whole], '80 × 120': [VIEW], '80 × 40': [topView] };
  const check = (shown, label) => {
    assert.equal(shown.length, 4, label);
    for (const [size, views] of Object.entries(uses)) {
      const found = shown.filter(({ matrix }) => `${Math.round(matrix[0])} × ${Math.round(matrix[3])}` === size).sort((a, b) => a.width - b.width);
      assert.equal(found.length, views.length, `${label}, ${size}`);
      views.forEach((view, i) => {
        assertClose(found[i], view, `${label}, ${size}`);
        if (view === VIEW) assert.equal(countCut(found[i]), 0, `${label}, ${size}: a parte cortada`);
        if (view === whole) assert.ok(countCut(found[i]) > 0, `${label}, ${size}: a inteira`);
      });
    }
  };
  for (const [kind, pdf] of Object.entries(files)) {
    if (!pdf) continue; // sem o qpdf, fora do CI
    const text = expandPdf(pdf);
    assert.equal(text.match(/\/Subtype ?\/Image\b/g).length, 3, `${kind}: imagens no arquivo`);
    assert.equal(text.split(latin1(bytes)).length - 1, 1, `${kind}: a original entra uma vez só`);
    check((await pdfImages(pdf)).flat(), kind);
  }
  check((await pdfImages(secret, 'senha')).flat(), 'aberto com a senha');
});

test('imagem recortada no cabeçalho: em toda página, uma vez só no arquivo', async () => {
  install();
  const rels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdH" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/a.png"/></Relationships>';
  const { pages } = await open(makeDocx({
    extra: { 'word/media/a.png': makePng(withMargin(VIEW, SPLIT)), 'word/_rels/hdr1.xml.rels': rels },
    headers: { hdr1: `<w:p>${drawing('rIdH', 32, 48, srcRect(CROP))}</w:p>` },
    body: `${p('um')}<w:p><w:r><w:br w:type="page"/></w:r></w:p>${p('dois')}<w:sectPr><w:headerReference w:type="default" r:id="hdr1"/></w:sectPr>`,
  }));
  const shown = await pdfImages(buildPdf(pages));
  assert.equal(shown.length, 2);
  for (const [image] of shown) assertClose(image, VIEW, 'cabeçalho');
  assert.equal(browser.encoded.length, 1);
});

test('recorte que não dá para seguir: só aquela imagem fica de fora, com o aviso', async () => {
  install();
  const whole = withMargin(VIEW, SPLIT);
  const bad = [srcRect({ l: 0.5, r: 0.5 }), { fill: '<a:srcRect b="x"/>' }, { fill: '<a:tile/>' }, { fill: '<a:stretch><a:fillRect b="-60000"/></a:stretch>' }, { vml: 'cropleft="?"' },
    srcRect({ l: 0.501, r: 0.49 }), srcRect({ l: -9000 })]; // nenhum pixel inteiro; sobra que faz a imagem sumir
  for (const options of bad) {
    const { pages, notes } = await open(docxWith({ 'a.jpg': encodeJpeg(whole) }, [['a.jpg', ...BOX, options], ['a.jpg', ...BOX, srcRect(CROP)]]));
    assert.deepEqual(notes, ['Ficou de fora do PDF: 1 imagem.'], JSON.stringify(options));
    const shown = (await pdfImages(buildPdf(pages))).flat();
    assert.equal(shown.length, 1);
    assertClose(shown[0], VIEW, 'a outra continua');
  }
  // PNG com orientação no EXIF: cada navegador faz de um jeito.
  const png = makePng(whole, [['eXIf', 'MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0']]);
  const { pages, notes } = await open(docxWith({ 'a.png': png }, [['a.png', ...BOX, srcRect(CROP)]]));
  assert.deepEqual([imagesOf(pages).length, notes], [0, ['Ficou de fora do PDF: 1 imagem.']]);
});

test('as 8 orientações com recorte: o pedaço que a caixa indica, ou a imagem de fora', async () => {
  const whole = withMargin(VIEW, SPLIT);
  for (const noneRotates of [true, false]) {
    for (let orientation = 1; orientation <= 8; orientation++) {
      install({ noneRotates });
      const photo = photoSeenAs(whole, orientation, { gps: 'MARCA-RECORTE' });
      const shown = async (w, h, options = srcRect(CROP)) => {
        const { pages, notes } = await open(docxWith({ 'a.jpg': photo }, [['a.jpg', w, h, options]]));
        const [item] = imagesOf(pages);
        assert.equal(notes.length, item ? 0 : 1);
        assertCleanPdf(buildPdf(pages), item ? 1 : undefined, `orientação ${orientation}`);
        if (item) assertClose(await decodeJpeg(item.jpeg), item.bitmap.pixels(), `orientação ${orientation}: PDF e prévia`);
        return item?.bitmap.pixels();
      };
      const label = `orientação ${orientation}`;
      const upright = await shown(...UPRIGHT);
      if (orientation === 1 || orientation >= 5) assertClose(upright, VIEW, label);
      else assert.equal(upright, undefined, `${label}: a caixa não diz, fica de fora`);
      if (orientation >= 5) {
        const stored = orient(whole, INVERSE[orientation]); // 96 × 64
        assertClose(await shown(...LYING), only(stored, 12, 4, 48, 32), `${label}, como gravada`);
        assert.equal(await shown(200, 200), undefined, `${label}: nenhuma combina`);
        assertClose(await shown(...UPRIGHT, { ...srcRect(CROP), spPr: `<a:xfrm rot="10800000"><a:ext cx="${UPRIGHT[0] * 12700}" cy="${UPRIGHT[1] * 12700}"/></a:xfrm>` }), orient(VIEW, 3), `${label}: girada no Word`);
        assert.equal(await shown(200, 200, { ...srcRect(CROP), spPr: '<a:xfrm rot="10800000"/>' }), undefined, `${label}: girada e nenhuma combina`);
      }
      // O mesmo pedaço nas duas posições: sem dúvida.
      const even = await shown(...UPRIGHT, srcRect({ l: 0.125, t: 0.125, r: 0.125, b: 0.125 }));
      assertClose(even, only(whole, 8, 12, 48, 72), `${label}, recorte igual dos quatro lados`);
    }
  }
});

test('o pixel dividido pelo corte sai, e a imagem grande reduzida não traz a cor vizinha', async () => {
  install();
  const whole = withMargin(quarters(74, 48), { l: 13, r: 13 }); // 100 de largura; o corte cai em 12,3 e 87,7
  const [item] = imagesOf((await open(docxWith({ 'a.png': makePng(whole) }, [['a.png', 160, 100, srcRect({ l: 0.123, r: 0.123 })]]))).pages);
  assertClose(await decodeJpeg(item.jpeg), quarters(74, 48), 'só pixels inteiros');
  const long = withMargin(quarters(3000, 4), { l: 500, r: 500 });
  const [reduced] = imagesOf((await open(docxWith({ 'b.png': makePng(long) }, [['b.png', 300, 4, srcRect({ l: 0.125, r: 0.125 })]]))).pages);
  assert.equal(reduced.bitmap.width, 2400);
  assert.equal(countCut(await decodeJpeg(reduced.jpeg)), 0);
});

test('recorte maior que o canvas do aparelho: sai reduzido; a sobra não aumenta a imagem', async () => {
  const bytes = encodeJpeg(withMargin(quarters(2560, 16), { b: 16 }));
  const docx = docxWith({ 'a.jpg': bytes }, [['a.jpg', 400, 3, srcRect({ b: 0.5 })], ['a.jpg', 400, 3, srcRect({ l: -1, b: 0.5 })]]);
  install();
  const [full, padded] = imagesOf((await open(docx)).pages);
  assert.deepEqual([full.bitmap.width, full.bitmap.height, padded.bitmap.width, padded.bitmap.height], [2560, 16, 2560, 8]);
  install({ limit: 2500 * 16 });
  const [reduced] = imagesOf((await open(docx)).pages);
  assert.deepEqual([reduced.bitmap.width, reduced.bitmap.height], [2400, 15]);
  assert.equal(countCut(await decodeJpeg(reduced.jpeg)), 0);
});

test('tarja e troca de texto sobre imagem recortada apagam o quarto coberto na prévia', async () => {
  const whole = withMargin(VIEW, SPLIT);
  for (const [bytes, options] of [[encodeJpeg(whole), srcRect(CROP)], [makePng(whole), srcRect(CROP)], [photoSeenAs(whole, 6, { gps: 'MARCA-RECORTE' }), srcRect(CROP)],
    [encodeJpeg(whole), { vml: 'cropleft=".125" croptop=".0625" cropright=".375" cropbottom=".4375"' }]]) {
    for (const [extra, mark] of [[{}, '#'], [{ color: 'white', text: 'NOVO' }, '_']]) {
      install({ noneRotates: false });
      const { pages: [layout] } = await open(docxWith({ 'a.img': bytes }, [['a.img', ...BOX, options]]));
      const [item] = imagesOf([layout]);
      assert.equal(corners(item.bitmap.pixels()), 'ABCD');
      const cover = {
        ...extra, x0: item.x / layout.width, y0: item.y / layout.height,
        x1: (item.x + item.w / 2) / layout.width, y1: (item.y + item.h / 2) / layout.height,
      };
      const redacted = await redactDocumentPage({ layout, rotation: 0, redactions: [cover] });
      const pdf = buildPdf([{ ...redacted, redactions: undefined }]);
      assertCleanPdf(pdf, 1, 'recortada e tarjada');
      const [[shown]] = await pdfImages(pdf);
      assert.equal(corners(shown), `${mark}BCD`);
      assert.equal(countCut(shown), 0);
    }
  }
});

// ---------- Fora do Word ----------

test('foto avulsa e imagem posta pelo Editar continuam sem metadados', async () => {
  install();
  const bytes = withSegments(photoSeenAs(VIEW, 6), exif({ gps: 'MARCA-GPS', thumbnail: 'MARCA-MINIATURA' }), segment(0xfe, 'MARCA-COMENTARIO'));
  assert.match(latin1(bytes), /MARCA-GPS[^]*MARCA-MINIATURA[^]*MARCA-COMENTARIO/);
  const file = new Blob([bytes], { type: 'image/jpeg' });

  const image = await decodeFile(file);
  const canvas = await renderPageAsync(image.source, image.width, image.height, { maxSide: 2000 });
  const photo = new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', 0.9)).arrayBuffer());
  const pdf = buildPdf([{ jpeg: photo, ...layoutPage(canvas.width, canvas.height, 'a4', 18) }]);
  assert.equal((await pdfImages(pdf)).flat().length, 1);
  assert.doesNotMatch(expandPdf(pdf), /MARCA|Exif/);

  const { id } = await prepareImage(file);
  assert.equal(imageRecord(id).kind, 'jpeg');
  const edited = buildPdf([{ width: 595.28, height: 841.89, items: [], edits: [{ type: 'image', x0: 0.1, y0: 0.1, x1: 0.4, y1: 0.4, image: id }] }]);
  const text = expandPdf(edited);
  assert.ok(text.includes(latin1(imageRecord(id).data)), 'a imagem está no PDF');
  assert.doesNotMatch(text, /MARCA|Exif/);
});
