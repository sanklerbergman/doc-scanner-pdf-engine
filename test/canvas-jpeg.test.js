// JPEG gravado pelo navegador passa pela limpeza de metadados (#101): compressão, edição de imagem, cobertura da página,
// página escaneada e imagem de documento. Também confere tipo fora de JPEG, retorno null, erro de limpeza (JpegError),
// PDF idêntico sem EXIF e recusa de EXIF que o app não gravou.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openPdf, copyPages } from '../web/js/pdf-reader.js';
import { compressObjects } from '../web/js/pdf-compress.js';
import { compressPdf } from '../web/js/pdf-open.js';
import { cleanImages, dirtyImages } from '../web/js/pdf-images.js';
import { OWN_LIMITS } from '../web/js/pdf-usage.js';
import { canvasToBlob, decodeFile, renderPageAsync } from '../web/js/imaging.js';
import { prepareImage, cutImages } from '../web/js/edit-image.js';
import { imageRecord, storeImage, forgetMedia } from '../web/js/edit-media.js';
import { findCovered, hideImages } from '../web/js/page-cover.js';
import { openDocument } from '../web/js/document.js';
import { layoutPage } from '../web/js/pdf.js';
import { JpegError } from '../web/js/jpeg-clean.js';
import { buildPdf } from './helpers/qpdf.js';
import { makeRawPdf } from './helpers/pdf.js';
import { makeDocx, p, drawing } from './helpers/docx.js';
import { Canvas, makeCanvas } from './helpers/canvas.js';
import { decodePng, makePng } from './helpers/browser.js';
import { decodeJpeg, encodeJpeg, exif, expandPdf, join, withSegments } from './helpers/jpeg.js';

const EXIF = exif({ make: 'MARCA-CANVAS', gps: 'GPS-CANVAS', date: '2026:12:29', thumbnail: 'MINI-CANVAS' });
const SMALL_JPEG = new Uint8Array(readFileSync(new URL('./fixtures/gray-16x24.jpg', import.meta.url)));
// JPEG com cabeçalho SOF válido (readJpegInfo aceita), mas com sobra nos dados comprimidos (cleanJpeg recusa com JpegError).
const CORRUPT = join(SMALL_JPEG.subarray(0, -2), 'M', Uint8Array.of(0xff, 0xd9));
const WEBP = Uint8Array.from(Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 \x04\x00\x00\x00ABCD', 'latin1'));

// ---------- Navegador simulado com codificador JPEG controlável ----------

let restore = null;
afterEach(() => {
  restore?.();
  restore = null;
  forgetMedia();
});

function installCanvas(mode = 'clean') {
  restore?.();
  const state = { mode };
  const prevDoc = globalThis.document;
  const prevBitmap = globalThis.createImageBitmap;
  const prevImageData = globalThis.ImageData;
  const prevToBlob = Canvas.prototype.toBlob;

  Canvas.prototype.toBlob = function toBlob(done, type) {
    if (type === 'image/png') return done(new Blob([makePng(this)], { type }));
    if (type === 'image/webp') return done(new Blob([WEBP], { type }));
    if (type !== 'image/jpeg') return done(new Blob([Uint8Array.of(1, 2, 3, 4)], { type }));
    if (state.mode === 'null') return done(null);
    if (state.mode === 'corrupt') return done(new Blob([CORRUPT], { type }));
    const jpeg = encodeJpeg(this, { step: 8 });
    done(new Blob([state.mode === 'exif' ? withSegments(jpeg, EXIF) : jpeg], { type }));
  };

  globalThis.document = {
    createElement: (tag) => (tag === 'canvas' ? makeCanvas(300, 150) : {}),
  };
  globalThis.ImageData = class ImageData {
    constructor(data, width, height) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  };
  globalThis.createImageBitmap = async (source, ...args) => {
    const [x = 0, y = 0, width, height] = args.length >= 4 ? args : [];
    let whole;
    if (source instanceof Canvas) {
      whole = { width: source.width, height: source.height, data: source.data.slice() };
    } else if (source?.data && source?.width && source?.height) {
      whole = source;
    } else {
      const bytes = new Uint8Array(await source.arrayBuffer());
      whole = bytes[0] === 0x89 ? decodePng(bytes) : await decodeJpeg(bytes);
    }
    const canvas = makeCanvas(width ?? whole.width, height ?? whole.height);
    for (let row = 0; row < canvas.height; row++) {
      const from = ((y + row) * whole.width + x) * 4;
      canvas.data.set(whole.data.subarray(from, from + canvas.width * 4), row * canvas.width * 4);
    }
    return Object.assign(canvas, { close() {} });
  };

  restore = () => {
    Canvas.prototype.toBlob = prevToBlob;
    globalThis.document = prevDoc;
    globalThis.createImageBitmap = prevBitmap;
    globalThis.ImageData = prevImageData;
  };
  return state;
}

// Imagem colorida pequena para os testes (4 faixas de cor).
function sampleCanvas(width = 32, height = 24) {
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const colors = ['#c03020', '#208040', '#2040c0', '#c0a020'];
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = colors[i];
    ctx.fillRect((i * width) / 4, 0, width / 4, height);
  }
  return canvas;
}

async function assertAcceptedPdf(pdf, label) {
  const reopened = await openPdf(pdf, OWN_LIMITS);
  assert.deepEqual(await dirtyImages(reopened, [...reopened.pages.keys()]), [], `${label}: conferência deve aceitar o PDF`);
  const text = expandPdf(pdf);
  assert.doesNotMatch(text, /Exif|MARCA-CANVAS|GPS-CANVAS|MINI-CANVAS/, `${label}: sem metadados EXIF no PDF`);
}

function pdfWithRawImage() {
  const rgb = Uint8Array.from({ length: 64 * 48 * 3 }, (_, i) => (i * 7919 + (i >> 3) * 104729) % 251);
  return makeRawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /XObject << /A 5 0 R >> >> >>',
    4: { data: 'q 100 0 0 100 0 0 cm /A Do Q' },
    5: { dict: '/Type /XObject /Subtype /Image /Width 64 /Height 48 /ColorSpace /DeviceRGB /BitsPerComponent 8', data: rgb, deflate: true },
  }).bytes;
}

// ---------- 1. Compressão (pdf-open.js / pdf-compress.js) ----------

test('compressão: JPEG do canvas com EXIF entra limpo no PDF e passa na conferência; sem EXIF o PDF é igual', async () => {
  const run = async (mode) => {
    installCanvas(mode);
    const doc = await openPdf(pdfWithRawImage());
    await cleanImages(doc, [0]);
    const replace = await compressPdf(doc, [0], { maxSide: 16, jpeg: 0.8 });
    assert.ok(replace.has(5), `${mode}: imagem recomprimida`);
    const copy = copyPages(doc, [0], { replace });
    return buildPdf([{ copy: { source: copy, page: copy.pages.get(0) } }]);
  };
  const fromClean = await run('clean');
  const fromExif = await run('exif');
  await assertAcceptedPdf(fromExif, 'compressão (compressPdf)');
  assert.equal(Buffer.compare(fromExif, fromClean), 0, 'com EXIF no canvas sai byte a byte igual ao sem EXIF');
});

test('compressão (compressObjects direto): codificador simulado com EXIF entra limpo e passa na conferência', async () => {
  const run = async (data) => {
    const doc = await openPdf(pdfWithRawImage());
    await cleanImages(doc, [0]);
    const replace = await compressObjects(doc, [0], { encode: async () => ({ data, width: 16, height: 24 }) });
    assert.ok(replace.has(5));
    const copy = copyPages(doc, [0], { replace });
    return buildPdf([{ copy: { source: copy, page: copy.pages.get(0) } }]);
  };
  const fromClean = await run(SMALL_JPEG);
  const fromExif = await run(withSegments(SMALL_JPEG, EXIF));
  await assertAcceptedPdf(fromExif, 'compressão (compressObjects)');
  assert.equal(Buffer.compare(fromExif, fromClean), 0, 'mesmos bytes com e sem EXIF');
});

test('compressão: falha de limpeza (JpegError) e retorno null não gravam JPEG sujo e mantêm a imagem original', async () => {
  for (const mode of ['corrupt', 'null']) {
    installCanvas(mode);
    const doc = await openPdf(pdfWithRawImage());
    await cleanImages(doc, [0]);
    const replace = await compressPdf(doc, [0], { maxSide: 16, jpeg: 0.8 });
    assert.equal(replace.has(5), false, `${mode}: mantém imagem original`);
  }
});

// ---------- 2. Edição de imagem (edit-image.js via imaging.js) ----------

test('edição de imagem (prepareImage): JPEG do canvas com EXIF entra limpo e passa na conferência', async () => {
  const pngFile = new File([makePng(sampleCanvas(32, 24))], 'foto.png', { type: 'image/png' });
  const run = async (mode) => {
    forgetMedia();
    installCanvas(mode);
    const { id } = await prepareImage(pngFile);
    assert.equal(imageRecord(id).kind, 'jpeg');
    return buildPdf([{
      width: 300, height: 400, items: [],
      edits: [{ type: 'image', x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.3, image: id, order: 1 }],
    }]);
  };
  const fromClean = await run('clean');
  const fromExif = await run('exif');
  await assertAcceptedPdf(fromExif, 'edição de imagem (prepareImage)');
  assert.equal(Buffer.compare(fromExif, fromClean), 0, 'prepareImage: mesmos bytes');
});

test('edição de imagem (cutImages): JPEG cortado sob tarja com EXIF no canvas entra limpo e passa na conferência', async () => {
  const pngFile = new File([makePng(sampleCanvas(32, 24))], 'foto.png', { type: 'image/png' });
  const run = async (mode) => {
    forgetMedia();
    const state = installCanvas('clean');
    const { id } = await prepareImage(pngFile);
    const plain = buildPdf([{
      width: 300, height: 400, items: [],
      edits: [{ type: 'image', x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.3, image: id, order: 1 }],
    }]);
    state.mode = mode;
    const page = {
      width: 300, height: 400,
      items: [{ type: 'redaction', x: 15, y: 20, w: 165, h: 60, color: 'black', order: 2 }],
      edits: [{ type: 'image', x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.3, image: id, order: 1 }],
    };
    await cutImages([page]);
    const cut = buildPdf([page]);
    assert.notEqual(Buffer.compare(cut, plain), 0, 'cutImages regravou a imagem sob a tarja');
    return cut;
  };
  const fromClean = await run('clean');
  const fromExif = await run('exif');
  await assertAcceptedPdf(fromExif, 'edição de imagem (cutImages)');
  assert.equal(Buffer.compare(fromExif, fromClean), 0, 'cutImages: mesmos bytes');
});

test('edição de imagem: JpegError e retorno null seguem o caminho de falha sem guardar JPEG sujo', async () => {
  const pngFile = new File([makePng(sampleCanvas(32, 24))], 'foto.png', { type: 'image/png' });
  installCanvas('corrupt');
  await assert.rejects(prepareImage(pngFile), JpegError);

  installCanvas('null');
  await assert.rejects(prepareImage(pngFile), /Falha ao codificar a imagem/);

  // cutImages também recusa JpegError e null.
  const state = installCanvas('clean');
  const { id } = await prepareImage(pngFile);
  const makePage = () => ({
    width: 300, height: 400,
    items: [{ type: 'redaction', x: 15, y: 20, w: 165, h: 60, color: 'black', order: 2 }],
    edits: [{ type: 'image', x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.3, image: id, order: 1 }],
  });
  state.mode = 'corrupt';
  await assert.rejects(cutImages([makePage()]), JpegError);
  state.mode = 'null';
  await assert.rejects(cutImages([makePage()]), /Falha ao codificar a imagem/);
});

// ---------- 3. Cobertura da página (page-cover.js via imaging.js) ----------

test('cobertura da página (hideImages): JPEG do canvas com EXIF entra limpo e passa na conferência', async () => {
  const run = async (mode) => {
    forgetMedia();
    const state = installCanvas('clean');
    const pic = sampleCanvas(40, 30);
    const over = sampleCanvas(20, 20);
    const base = makeCanvas(120, 160);
    const ctx = base.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, base.width, base.height);
    storeImage('baixo', { kind: 'jpeg', width: 40, height: 30, data: encodeJpeg(pic, { step: 8 }), picture: pic });
    storeImage('cima', { kind: 'jpeg', width: 20, height: 20, data: encodeJpeg(over, { step: 8 }), picture: over });
    const edits = [
      { type: 'image', x0: 0.1, y0: 0.1, x1: 0.6, y1: 0.4, image: 'baixo', order: 1 },
      { type: 'image', x0: 0.25, y0: 0.15, x1: 0.45, y1: 0.35, image: 'cima', order: 2 },
    ];
    const cover = await findCovered({ base, page: { width: 300, height: 400 }, edits, make: makeCanvas });
    assert.ok(cover?.under.has(0), 'imagem de baixo foi medida como parcialmente tapada');

    state.mode = mode;
    const hidden = await hideImages(edits, cover.under, makeCanvas);
    return buildPdf([{ width: 300, height: 400, items: [], edits: hidden }]);
  };
  const fromClean = await run('clean');
  const fromExif = await run('exif');
  await assertAcceptedPdf(fromExif, 'cobertura da página (hideImages)');
  assert.equal(Buffer.compare(fromExif, fromClean), 0, 'hideImages: mesmos bytes com e sem EXIF');
});

test('cobertura da página (hideImages): JpegError e retorno null rejeitam sem guardar JPEG sujo', async () => {
  const state = installCanvas('clean');
  const pic = sampleCanvas(40, 30);
  const over = sampleCanvas(20, 20);
  const base = makeCanvas(120, 160);
  const ctx = base.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, base.width, base.height);
  storeImage('baixo', { kind: 'jpeg', width: 40, height: 30, data: encodeJpeg(pic, { step: 8 }), picture: pic });
  storeImage('cima', { kind: 'jpeg', width: 20, height: 20, data: encodeJpeg(over, { step: 8 }), picture: over });
  const edits = [
    { type: 'image', x0: 0.1, y0: 0.1, x1: 0.6, y1: 0.4, image: 'baixo', order: 1 },
    { type: 'image', x0: 0.25, y0: 0.15, x1: 0.45, y1: 0.35, image: 'cima', order: 2 },
  ];
  const cover = await findCovered({ base, page: { width: 300, height: 400 }, edits, make: makeCanvas });
  assert.ok(cover?.under.has(0));

  state.mode = 'corrupt';
  await assert.rejects(hideImages(edits, cover.under, makeCanvas), JpegError);
  state.mode = 'null';
  await assert.rejects(hideImages(edits, cover.under, makeCanvas), /Falha ao codificar a imagem/);
});

// ---------- 4. Página escaneada / foto (imaging.js) e imagem de documento (document.js) ----------

test('página escaneada (imaging.js): JPEG do canvas com EXIF entra limpo e gera PDF idêntico ao sem EXIF', async () => {
  const photo = new Blob([encodeJpeg(sampleCanvas(32, 24), { step: 8 })], { type: 'image/jpeg' });
  const run = async (mode) => {
    installCanvas(mode);
    const decoded = await decodeFile(photo);
    try {
      const canvas = await renderPageAsync(decoded.source, decoded.width, decoded.height, { maxSide: 200 });
      const blob = await canvasToBlob(canvas, 'image/jpeg', 0.9);
      const jpeg = new Uint8Array(await blob.arrayBuffer());
      return buildPdf([{ jpeg, ...layoutPage(canvas.width, canvas.height, 'a4', 18) }]);
    } finally {
      decoded.release();
    }
  };
  const fromClean = await run('clean');
  const fromExif = await run('exif');
  await assertAcceptedPdf(fromExif, 'página escaneada');
  assert.equal(Buffer.compare(fromExif, fromClean), 0, 'página escaneada: mesmos bytes com e sem EXIF');
});

test('imagem de documento (document.js): PNG convertido pelo canvas com EXIF entra limpo no PDF', async () => {
  const docx = makeDocx({
    body: `<w:p>${drawing('rId1', 120, 90)}</w:p>${p('Texto')}`,
    rels: [['rId1', 'image', 'media/a.png']],
    extra: { 'word/media/a.png': makePng(sampleCanvas(32, 24)) },
  });
  const run = async (mode) => {
    installCanvas(mode);
    const { pages, notes } = await openDocument(new Blob([docx]));
    assert.deepEqual(notes, []);
    assert.equal(pages[0].items.filter((item) => item.type === 'image').length, 1);
    return buildPdf(pages);
  };
  const fromClean = await run('clean');
  const fromExif = await run('exif');
  await assertAcceptedPdf(fromExif, 'imagem de documento (document.js)');
  assert.equal(Buffer.compare(fromExif, fromClean), 0, 'documento: mesmos bytes com e sem EXIF');
});

test('imagem de documento (document.js): JpegError e retorno null deixam a imagem de fora sem guardar JPEG sujo', async () => {
  const docx = makeDocx({
    body: `<w:p>${drawing('rId1', 120, 90)}</w:p>${p('Texto')}`,
    rels: [['rId1', 'image', 'media/a.png']],
    extra: { 'word/media/a.png': makePng(sampleCanvas(32, 24)) },
  });
  for (const mode of ['corrupt', 'null']) {
    installCanvas(mode);
    const { pages, notes } = await openDocument(new Blob([docx]));
    assert.equal(pages[0].items.filter((item) => item.type === 'image').length, 0, `${mode}: imagem fica de fora`);
    assert.ok(notes.some((note) => /imagem/.test(note)), `${mode}: avisa que a imagem ficou de fora`);
  }
});

// ---------- 5. Tipos fora de JPEG e recusa de EXIF que o app não gravou ----------

test('canvasToBlob: PNG e WebP não passam pela limpeza de JPEG', async () => {
  installCanvas('exif');
  const canvas = sampleCanvas(16, 16);
  const png = new Uint8Array(await (await canvasToBlob(canvas, 'image/png')).arrayBuffer());
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'PNG intacto');
  const webp = new Uint8Array(await (await canvasToBlob(canvas, 'image/webp', 0.9)).arrayBuffer());
  assert.deepEqual(webp, WEBP, 'WebP intacto');
});

test('conferência (dirtyImages) continua recusando imagem com EXIF que o app não gravou', async () => {
  const dirty = withSegments(SMALL_JPEG, exif({ make: 'EXTERNO', gps: 'GPS-EXTERNO' }));
  const pdf = buildPdf([{ jpeg: dirty, ...layoutPage(16, 24, 'a4', 18) }]);
  const reopened = await openPdf(pdf, OWN_LIMITS);
  const left = await dirtyImages(reopened, [0]);
  assert.ok(left.length > 0, 'imagem com EXIF externo continua recusada por dirtyImages');
});
