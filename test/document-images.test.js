// Imagens de dentro do Word (#55): do .docx ao PDF, nada além do que se vê; a prévia e o PDF na mesma posição; e a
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
import { drawing, makeDocx, p } from './helpers/docx.js';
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

/** .docx com imagens: files é {nome: bytes}, boxes a lista [nome, largura, altura]. */
function docxWith(files, boxes) {
  const names = Object.keys(files);
  return makeDocx({
    body: p('Relatório') + boxes.map(([name, w, h]) => `<w:p>${drawing(`img${names.indexOf(name)}`, w, h)}</w:p>`).join(''),
    rels: names.map((name, i) => [`img${i}`, 'image', `media/${name}`]),
    extra: Object.fromEntries(names.map((name) => [`word/media/${name}`, files[name]])),
  });
}
const open = (docx) => openDocument(new Blob([docx]));
const imagesOf = (pages) => pages.flatMap((page) => page.items.filter((item) => item.type === 'image'));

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
    const plain = buildPdf(pages);
    const pdfa = buildPdf(pages, { pdfa: true, fonts: await embedFonts(pages) });
    const { bytes: secret } = await protectPdf(plain, 'senha');
    qpdfCheck(secret, 'senha');
    const signed = await signer.sign(pages, new Date(), { pdfa: true, fonts: await embedFonts(pages) });
    qpdfCheck(signed);
    const files = { normal: plain, 'PDF/A': pdfa, 'com senha': qpdfRun(['--password=senha', '--decrypt'], secret)?.output, assinado: signed };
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
