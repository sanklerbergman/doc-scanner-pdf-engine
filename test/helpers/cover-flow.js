// O que uma edição do Editar tapou não vai para o arquivo (#54): o app, as páginas, as edições e a leitura do PDF pronto
// que os testes cover-flow-*.test.js dividem. Cada exemplo da issue é testado em página de PDF com texto, PDF escaneado,
// foto e Word, do arquivo aberto ao PDF pronto, pelo próprio app.js. O texto a tapar é vermelho: além de procurar as
// letras em todas as partes do arquivo, o teste conta os pontos vermelhos de cada imagem dele. Um arquivo de teste por
// tipo de página: o node --test roda os arquivos ao mesmo tempo.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openPdf, PdfStream } from '../../web/js/pdf-reader.js';
import { inflateWhole } from '../../web/js/pdf-usage.js';
import { inkFromStrokes } from '../../web/js/edit-shapes.js';
import { storeImage, rubricFromStrokes } from '../../web/js/edit-media.js';
import { textEdit } from '../../web/js/edit-text.js';
import { lineFromDrag, watermarkEdit } from '../../web/js/edit-marks.js';
import { startApp, openJpeg } from './app.js';
import { stopRenderer } from './pdfjs.js';
import { makeRawPdf } from './pdf.js';
import { makeDocx, p, drawing } from './docx.js';
import { makeCanvas, blankPage, jpegOf, pixelsOf } from './canvas.js';
import { encodeJpeg } from './jpeg.js';

export const PAGE = { width: 300, height: 400 };
export const SECRET = 'SEGREDO77';
export const OPEN = 'VISIVEL55';
const RED = [220, 0, 0];

export let app;
export let deps; // o que o app entrega à tela cheia: as mesmas funções que o Editar chama
// extra: as edições de "em todas as páginas"; broken: o app erra de propósito, e o que foi tapado segue para o arquivo;
// late: o mesmo no Word, só na hora de escrever o PDF; failing: quantas das próximas medidas falham; undrawn: quantos dos próximos
// desenhos de página de PDF falham; unlisted: em quantos deles falta a lista das imagens; listed: quantas imagens houve na lista de cada um.
export const state = { extra: null, broken: false, late: false, failing: 0, undrawn: 0, unlisted: 0, listed: [] };
let original = null; // o layout do Word antes de sair o que foi tapado
let allPagesChanged = () => {};
before(async () => {
  app = await startApp({ swap: {
    'viewer.js': (real) => ({ setupViewer: (given) => { deps = given; return real.setupViewer(given); } }),
    'all-pages.js': (real) => ({ setupAllPages: (elements) => {
      allPagesChanged = elements.changed;
      return { ...real.setupAllPages(elements), active: () => !!state.extra, produce: (context) => state.extra?.(context) ?? [] };
    } }),
    'page-cover.js': (real) => ({
      coveredLayout: (layout, ...rest) => {
        original = layout;
        return state.broken ? { items: layout.items, images: [] } : real.coveredLayout(layout, ...rest);
      },
      findCovered: async (options) => {
        if (state.failing > 0) { state.failing--; throw new Error('medida que falhou de propósito'); }
        return real.findCovered(options);
      },
    }),
    'pdf-open.js': (real) => ({ drawPdfPage: async (doc, info, options) => {
      if (state.undrawn > 0) { state.undrawn--; return { canvas: makeCanvas(30, 40), real: false }; }
      const drawn = await real.drawPdfPage(doc, info, options);
      if (options.images) state.listed.push(drawn.images?.length);
      return options.images && state.unlisted > 0 ? (state.unlisted--, { ...drawn, images: undefined }) : drawn;
    } }),
    'pdf.js': (real) => ({ buildPdf: (pages, ...rest) => real.buildPdf(pages.map((page) => (page.fused && state.broken ? { ...page, ocr: LEFTOVER }
      : page.covered && !page.fused && state.late ? { ...page, items: original.items } : page)), ...rest) }),
    'ocr.js': () => ({ startOcr: async () => ({ workers: 1, recognize: async (canvas) => readCanvas(canvas), cancel() {}, terminate() {} }), preloadOcr() {}, lowConfidence: () => false }),
  } });
});
after(stopRenderer);
// As esperas longas do app (a cópia anterior, o desenho que ficou pela metade) não seguram o fim do arquivo de teste.
for (const name of ['setTimeout', 'setInterval']) {
  const start = globalThis[name];
  globalThis[name] = (run, ms, ...rest) => {
    const timer = start(run, ms, ...rest);
    if (ms >= 5000) timer.unref();
    return timer;
  };
}

// O OCR dos testes: acha as palavras onde ainda há letra da cor delas.
function readCanvas({ width, height, data }) {
  const box = (test) => {
    let [x0, y0, x1, y1, n] = [width, height, 0, 0, 0];
    for (let y = 0, q = 0; y < height; y++) for (let x = 0; x < width; x++, q += 4) {
      if (!test(data[q], data[q + 1], data[q + 2], y / height)) continue;
      n++; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
    }
    return n > 8 ? { x0: x0 / width, y0: y0 / height, x1: x1 / width, y1: y1 / height, baseline: y1 / height, size: (y1 - y0) / height / 0.72, last: true } : null;
  };
  const words = [[SECRET, isRed], ['RASCUNHO', isGreen], [OPEN, (r, g, b, y) => y > 0.7 && r < 90 && g < 90 && b < 90]];
  return words.flatMap(([text, test]) => { const at = box(test); return at ? [{ text, ...at }] : []; });
}
const LEFTOVER = [{ text: SECRET, x0: 0.14, y0: 0.2, x1: 0.5, y1: 0.26, baseline: 0.25, size: 0.05, last: true }];
export const isRed = (r, g, b) => r > 150 && g < 90 && b < 90;
export const isYellow = (r, g, b) => r > 170 && g > 170 && b < 100; // a parte que o recorte do Word tirou
const isGreen = (r, g, b) => r < 90 && g > 130 && b < 90; // o texto do Editar que a pessoa escreveu

export const said = () => app.find('#status').textContent;
export async function until(done, what) {
  for (let i = 0; i < 800 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 25); });
  assert.ok(done(), `${what}: ${said()}`);
}

// ---------- As páginas ----------
// "SEGREDO77" em vermelho a 100 pontos do alto e "VISIVEL55" em preto a 330, na mesma posição em todas.
const TEXTS = [[SECRET, 40, 100, RED], [OPEN, 40, 330, [0, 0, 0]]];
// Com form, também a linha de preencher, a 200, e um quadradinho de 12 pontos, de 239 a 251.
export const SMALL = 'Total 1.234,56 a pagar em 12 parcelas iguais'; // letra 11, com letras estreitas ao lado de largas
const FIELD = 'Nome: ____________________';
// Com smooth, um trecho de foto sem borda nenhuma, de 200 a 260: a cor só muda aos poucos, 60 níveis em 60 pontos. Com
// smooth 'wide', um maior: de 40 a 240 e de 180 a 280, 70 níveis em 200 pontos.
export function scan(form = false, smooth = false) {
  const { canvas, ctx } = blankPage(PAGE, 3);
  ctx.font = '20px Helvetica';
  for (const [text, x, y, color] of TEXTS) { ctx.fillStyle = `rgb(${color.join(' ')})`; ctx.fillText(text, x, y); }
  for (let i = 0; smooth === 'wide' && i < 200; i++) { ctx.fillStyle = `rgb(${Array(3).fill(170 + Math.round(i * 0.35)).join(' ')})`; ctx.fillRect(40 + i, 180, 1, 100); }
  for (let i = 0; smooth === true && i < 60; i++) { ctx.fillStyle = `rgb(${190 + i} ${190 + i} ${190 + i})`; ctx.fillRect(100 + i, 200, 1, 60); }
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
function pdfOf(kind, { rotate = 0, form = false, smooth = false } = {}) {
  const canvas = kind === 'scan' || smooth ? scan(form, smooth) : null;
  const rgb = canvas && rgbOf(canvas);
  const text = drawnText() + (form ? `\nBT 0 g /F 12 Tf 40 ${PAGE.height - 200} Td (${FIELD}) Tj ET 0 G 1 w 40.5 149.5 11 11 re S` : '');
  return makeRawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Rotate ${rotate} /Contents 5 0 R /Resources << ${`${canvas ? '/XObject << /Im 8 0 R >> ' : ''}/Font << /F 9 0 R >>`} >> >>`,
    5: { data: `${canvas ? 'q 300 0 0 400 0 0 cm /Im Do Q\n' : ''}${kind === 'scan' ? '' : text}` },
    ...(canvas ? { 8: { dict: `/Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8`, data: rgb } } : {}),
    9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  }).bytes;
}
const SHEET = '<w:sectPr><w:pgSz w:w="6000" w:h="8000"/><w:pgMar w:top="1640" w:bottom="400" w:left="800" w:right="400" w:header="0" w:footer="0"/></w:sectPr>';
export const FILES = {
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
  'pdf suave': () => new File([pdfOf('text', { smooth: true })], 'm.pdf', { type: 'application/pdf' }),
  'scan suave': () => new File([pdfOf('scan', { smooth: true })], 'n.pdf', { type: 'application/pdf' }),
  'photo suave': () => new File([jpegOf(scan(false, true))], 'o.jpg', { type: 'image/jpeg' }),
  'scan suave grande': () => new File([pdfOf('scan', { smooth: 'wide' })], 's.pdf', { type: 'application/pdf' }),
  'photo suave grande': () => new File([jpegOf(scan(false, 'wide'))], 't.jpg', { type: 'image/jpeg' }),
  'word com imagem suave': () => {
    const picture = makeCanvas(160, 120);
    const ctx = picture.getContext('2d');
    for (let x = 0; x < 160; x++) { ctx.fillStyle = `rgb(${Array(3).fill(100 + Math.round(x * 0.6)).join(' ')})`; ctx.fillRect(x, 0, 1, 120); }
    return new File([makeDocx({ body: `<w:p>${drawing('rIdFoto', 160, 120)}</w:p>${p(OPEN)}${SHEET}`, rels: [['rIdFoto', 'image', 'media/foto.jpg']], extra: { 'word/media/foto.jpg': jpegOf(picture) } })], 'u.docx');
  },
  // Um quadradinho de 12 pontos: uma tabela de uma célula, com moldura.
  'word com quadradinho': () => new File([makeDocx({ body: `<w:tbl><w:tblPr><w:tblW w:w="240" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right'].map((side) => `<w:${side} w:val="single" w:sz="8" w:color="000000"/>`).join('')}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="240"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="240" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="240" w:type="dxa"/></w:tcPr><w:p/></w:tc></w:tr></w:tbl>${p(OPEN)}${SHEET}` })], 'p.docx'),
  // Cabeçalho e rodapé do próprio Word: outros na primeira página e nas pares.
  'word com cabeçalho': () => new File([makeDocx({
    settings: '<w:evenAndOddHeaders/>',
    headers: Object.fromEntries(['hdr', 'ftr'].flatMap((id) => ['first', 'even', 'default'].map((type) => [`${id}-${type}`, p(`${id === 'hdr' ? 'CABECA' : 'RODAPE'}-${type.toUpperCase()}`)]))),
    body: `${p('Folha')}<w:p><w:r><w:br w:type="page"/></w:r></w:p>${p('Folha')}<w:p><w:r><w:br w:type="page"/></w:r></w:p>${p('Folha')}<w:sectPr>${['header', 'footer'].flatMap((name) => ['first', 'even', 'default'].map((type) => `<w:${name}Reference w:type="${type}" r:id="${name === 'header' ? 'hdr' : 'ftr'}-${type}"/>`)).join('')}<w:pgSz w:w="6000" w:h="8000"/><w:pgMar w:top="1640" w:bottom="1000" w:left="800" w:right="400" w:header="500" w:footer="500"/><w:titlePg/></w:sectPr>`,
  })], 'q.docx'),
  ...Object.fromEntries(['Arial', 'Times New Roman'].map((font) => [`word em ${font}`, () => new File([makeDocx({ body: `${p(SMALL, { rPr: `<w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="22"/>` })}${p(OPEN)}${SHEET}` })], 'r.docx')])),
  photo: () => new File([jpegOf(scan())], 'c.jpg', { type: 'image/jpeg' }),
  word: () => new File([makeDocx({ body: `${p(SECRET, { rPr: '<w:color w:val="DC0000"/><w:sz w:val="40"/>' })}${p('', { pPr: '<w:spacing w:before="4000"/>' })}${p(OPEN, { rPr: '<w:sz w:val="40"/>' })}${SHEET}` })], 'd.docx'),
};
export async function open(kind, count = 1, file = FILES[kind]()) {
  Object.assign(state, { extra: null, broken: false, late: false, failing: 0, undrawn: 0, unlisted: 0, listed: [] });
  for (let i = 0; i < 2 && deps.step(null, 1); i++) await app.find('#clear').fire('click'); // o segundo toque confirma
  for (const [id, value] of Object.entries({ '#filter-all': 'original', '#page-size': 'fit', '#margin': 'none', '#quality': 'light', '#pdf-compress': 'none', '#output-mode': 'single', '#ranges': '' })) app.find(id).value = value;
  for (const id of ['#ocr', '#pdfa', '#protect']) app.find(id).checked = false;
  assert.equal(deps.step(null, 1), null, 'lista vazia');
  app.find('#status').textContent = '';
  const input = app.find('#file-input');
  input.files = [file];
  await input.fire('change');
  await until(() => /adicionada|\d (?:image|page)s? added/.test(said()), kind);
  const { page } = deps.step(null, 1);
  assert.equal(deps.step(null, count + 1), null, 'nenhuma página a mais');
  return page;
}
/** Mais um arquivo na lista. */
export async function add(kind) {
  app.find('#status').textContent = '';
  const input = app.find('#file-input');
  input.files = [FILES[kind]()];
  await input.fire('change');
  await until(() => /adicionada|\d (?:image|page)s? added/.test(said()), kind);
}
export async function generate(choice = {}) {
  for (const [id, value] of Object.entries(choice)) app.find(id)[typeof value === 'boolean' ? 'checked' : 'value'] = value;
  app.files.length = 0;
  app.find('#status').textContent = '';
  await app.find('#generate').fire('click');
  await until(() => /PDFs? prontos?|PDFs? ready|não foi gerado|deu errado|Não deu/.test(said()), 'gerar');
  assert.ok(app.files.length, said());
  const files = await Promise.all(app.files.map(async (file) => new Uint8Array(await file.arrayBuffer())));
  return files.length > 1 ? files : files[0];
}

/** Tudo o que há no arquivo: as partes descomprimidas, juntas, e os pontos vermelhos das imagens. */
export async function contents(bytes, password = null) {
  const doc = await openPdf(bytes, { password });
  let text = Buffer.from(bytes).toString('latin1');
  let red = 0;
  let green = 0;
  let yellow = 0;
  let images = 0;
  const pictures = [];
  for (const num of doc.entries.keys()) {
    const value = doc.object(num);
    if (!(value instanceof PdfStream)) { text += ` ${JSON.stringify(value, (_, v) => (v instanceof Map ? [...v] : v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v)) ?? ''}`; continue; }
    const filter = value.dict.get('Filter')?.value;
    const data = filter === 'FlateDecode' ? await inflateWhole(value.data, 1e8) : value.data;
    text += Buffer.from(data).toString('latin1');
    if (value.dict.get('Subtype')?.value !== 'Image') continue;
    images++;
    const picture = filter === 'DCTDecode' ? await openJpeg(data) : null;
    if (picture) pictures.push(picture);
    const rgba = picture?.data;
    if (rgba) for (let q = 0; q < rgba.length; q += 4) green += rgba[q] < 90 && rgba[q + 1] > 130 && rgba[q + 2] < 90;
    if (rgba) for (let q = 0; q < rgba.length; q += 4) yellow += isYellow(rgba[q], rgba[q + 1], rgba[q + 2]);
    if (rgba) for (let q = 0; q < rgba.length; q += 4) red += isRed(rgba[q], rgba[q + 1], rgba[q + 2]);
    else for (let q = 0; q + 2 < data.length; q += 3) red += isRed(data[q], data[q + 1], data[q + 2]);
  }
  const has = (word) => [word, Buffer.from(word).toString('hex'), Buffer.from(word, 'utf16le').swap16().toString('latin1'), Buffer.from(word, 'utf16le').swap16().toString('hex')]
    .some((form) => text.toLowerCase().includes(form.toLowerCase()));
  return { has, red, green, yellow, images, pictures, jpeg: text.includes('/DCTDecode') };
}

// ---------- As edições ----------
export const box = (x0, y0, x1, y1) => ({ x0: x0 / 300, y0: y0 / 400, x1: x1 / 300, y1: y1 / 400 });
let order = 1000;
export const nextOrder = () => order++;
export const opaque = (...at) => {
  const picture = makeCanvas(40, 40); // uma por teste: o app devolve a memória da que não usa mais
  Object.assign(picture.getContext('2d'), { fillStyle: '#2255aa' });
  picture.getContext('2d').fillRect(0, 0, 40, 40);
  storeImage('azul', { kind: 'jpeg', width: 40, height: 40, data: encodeJpeg(picture), picture });
  return { type: 'image', ...box(...at), image: 'azul', order: order++ };
};
export const ink = (strokes, width) => ({ ...inkFromStrokes(strokes.map((s) => s.map(([x, y]) => [x / 300, y / 400])), { color: '#1d4ed8', width }, PAGE), order: order++ });
/** Um texto do Editar numa folha de outro tamanho; x e y continuam na página de 300 x 400. */
export const wordsOn = (sheet, text, size, x, y) => {
  const edit = textEdit({ text, size }, [0.5, 0.5], sheet);
  return { ...edit, x0: x / 300, y0: y / 400, x1: x / 300 + edit.x1 - edit.x0, y1: y / 400 + edit.y1 - edit.y0, order: order++ };
};
export const words = (text, size, x, y) => wordsOn(PAGE, text, size, x, y);
// thick: na foto a folha tem 595 pontos de largura, o dobro das outras páginas.
export const COVER = {
  'imagem opaca': () => [opaque(34, 78, 170, 108)],
  'desenho grosso em várias passadas': (thick = 1) => [ink(Array.from({ length: 15 }, (_, i) => [[34, 80 + i * 2], [172, 80 + i * 2]]), 4 * thick)],
  'retângulos repetidos': (thick = 1) => Array.from({ length: 9 }, (_, i) => ({ type: 'rect', ...box(34 + i * 1.8, 78 + i * 1.8, 175 - i * 1.8, 110 - i * 1.8), color: '#000000', width: 2 * thick, order: order++ })),
};
export const KEEP = {
  'numeração e rubrica em margem vazia': () => [words('1 de 7', 10, 250, 376), { type: 'rubric', ...box(20, 350, 76, 375), rubric: rubricFromStrokes([[[0.1, 0.5], [0.3, 0.1], [0.5, 0.9], [0.9, 0.4]]], { color: '#1d4ed8', width: 2 }, { width: 200, height: 90 }, 1), order: order++ }],
  'rubrica de traço fino que cruza o nome': () => [ink([[[34, 104], [60, 76], [80, 108], [110, 74], [140, 106]]], 1.5)],
  'riscado, sublinhado, marca-texto e marca d\'água': () => [
    { ...lineFromDrag('strike', [36 / 300, 93 / 400], [165 / 300, 93 / 400], { color: '#1d4ed8', width: 2 }, PAGE), order: order++ },
    { ...lineFromDrag('underline', [36 / 300, 104 / 400], [165 / 300, 104 / 400], { color: '#1d4ed8', width: 2 }, PAGE), order: order++ },
    { type: 'highlight', ...box(36, 80, 165, 106), tint: '#33cc66', order: order++ }, { ...watermarkEdit('CÓPIA'), order: order++ },
  ],
};
export const ROOM = /^Para proteger o que você escondeu, /; // a margem passa por cima de algo escrito na imagem
export const NOTE = { pdf: /sair como imagem/, scan: /sair como imagem/, photo: /^$/, word: /^$/ }; // em foto e Word, só o aviso à vista (#81)
/** Se o app reconheceu que uma edição tapou conteúdo da página. */
export const recognized = (page) => !!page.cover?.value?.noticed;

export const turned = ({ x0, y0, x1, y1, ...rest }) => ({ ...rest, x0: 1 - y1, y0: x0, x1: 1 - y0, y1: x1 }); // 90° no sentido horário
/** O "Copiar texto" da tela cheia. */
export const copied = async (page) => (await deps.copyText(page, { signal: new AbortController().signal, progress() {} })).trim();
/** A página como a tela cheia mostra. */
export const shown = async (page) => pixelsOf(new Uint8Array(await (await deps.renderProcessed(page)).arrayBuffer()));
/** A primeira página de um PDF que o app entregou, aberto de novo e desenhado. */
export const drawn = async (bytes) => shown(await open('PDF entregue', 1, new File([bytes], 'z.pdf', { type: 'application/pdf' })));
/** Liga as edições de "em todas as páginas", como quem mexe no painel. */
export function allPages(produce) {
  state.extra = produce;
  allPagesChanged();
}
