// A mesma cena nos lugares em que uma tarja ou uma edição pega uma imagem: foto, página de PDF com uma imagem ou em faixas, imagem
// do Word e imagem posta no Editar. Uma linha de cinco algarismos, com o do meio tapado.
import { before } from 'node:test';
import assert from 'node:assert/strict';
import { inkFromStrokes } from '../../web/js/edit-shapes.js';
import { Canvas, makeCanvas, jpegOf } from './canvas.js';
import { decodePng, makePng } from './browser.js';
import { decodeJpeg, encodeJpeg } from './jpeg.js';
import { makeDocx, p, drawing } from './docx.js';
import { makeRawPdf } from './pdf.js';
import { allPages, box, contents, deps, generate, nextOrder, opaque, open, said, state, PAGE } from './cover-flow.js';

const K = 4; // pixels por ponto
const SIZE = { width: 300 * K, height: 100 * K };
export const TOP = 100; // onde a imagem começa na página, em pontos
const LINE = { x: 400, y: 213, pitch: 28, size: 40 };
const THIN = 200; // a linha de pontos debaixo do traço fino
let broken = 0; // quantas das próximas imagens o navegador não abre
before(async () => {
  while (!deps) await new Promise((resolve) => { setImmediate(resolve); }); // o app do cover-flow.js já montado
  const create = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async (source, ...rest) => {
    if (!(source instanceof Blob)) return create(source, ...rest);
    if (broken > 0) { broken--; throw new Error('imagem que não abriu, de propósito'); }
    const bytes = new Uint8Array(await source.arrayBuffer());
    return bytes[0] === 0x89 ? create(decodePng(bytes), ...rest) : create(source, ...rest);
  };
});

function blank() {
  const canvas = makeCanvas(SIZE.width, SIZE.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000000';
  return { canvas, ctx };
}
/** A cena com um algarismo no meio; fine: em vez dele, uma fileira de pontos, que o traço fino cobre, em color. */
export async function scene(digit, fine = false, color = '#000000') {
  const { canvas, ctx } = blank();
  if (fine) {
    ctx.fillStyle = color;
    for (let i = 0; i < 10; i++) if ((Number(digit) * 7 + 3) >> i & 1) ctx.fillRect(300 + i * 40, THIN, 40, 1);
    return canvas;
  }
  ctx.font = `${LINE.size}px Helvetica`;
  [...`48${digit}51`].forEach((char, i) => ctx.fillText(char, LINE.x + i * LINE.pitch, LINE.y));
  return Object.assign(makeCanvas(canvas.width, canvas.height), { data: Uint8ClampedArray.from((await decodeJpeg(encodeJpeg(canvas, { step: 12 }))).data) });
}

/** A cena do rabisco estreito: uma fileira de pontos vermelhos, que ele cobre inteira, e uma marca verde a menos de 18 pixels dele. */
export function narrowScene(digit) {
  const { canvas, ctx } = blank();
  ctx.fillStyle = '#dc0000';
  for (let i = 0; i < 10; i++) if ((Number(digit) * 7 + 3) >> i & 1) ctx.fillRect(300 + i * 40, THIN, 40, 2);
  ctx.fillStyle = '#00aa00';
  ctx.fillRect(480, THIN + 14, 20, 4);
  return canvas;
}

/** Uma marca vermelha encostada no que cobre o meio, dentro da margem, e uma verde depois dela. */
export function markedScene() {
  const { canvas, ctx } = blank();
  const right = Math.round(middle()[2] * K);
  ctx.fillStyle = '#dc0000';
  ctx.fillRect(right + 8, LINE.y - 20, 8, 10);
  ctx.fillStyle = '#00aa00';
  ctx.fillRect(right + 30, LINE.y - 20, 10, 10);
  return canvas;
}

let place = null;
/** A caixa em que cabe qualquer algarismo do meio, em pontos da página. */
export function middle() {
  if (place) return place;
  let [x0, y0, x1, y1] = [Infinity, Infinity, 0, 0];
  for (const digit of '0123456789') {
    const { canvas, ctx } = blank();
    ctx.font = `${LINE.size}px Helvetica`;
    ctx.fillText(digit, LINE.x + 2 * LINE.pitch, LINE.y);
    for (let y = 0, q = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++, q += 4) if (canvas.data[q] < 250) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x + 1), Math.max(y1, y + 1)];
  }
  place = [(x0 - 1) / K, TOP + (y0 - 1) / K, (x1 + 1) / K, TOP + (y1 + 1) / K];
  return place;
}

const rgbOf = ({ data }) => { const out = Buffer.alloc((data.length / 4) * 3); for (let i = 0, q = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) out[q++] = data[i + c]; return out; };
/** Um PDF com a imagem cortada em faixas de tall linhas; unit: o lado de cada pixel, em pontos; gap: o vão entre elas, em pixels. */
export function stripes(canvas, tall, unit = 1 / K, gap = 0) {
  const objects = {};
  let content = '';
  const names = [];
  for (let y = 0, n = 0; y < canvas.height; y += tall, n++) {
    const high = Math.min(tall, canvas.height - y);
    const data = rgbOf({ data: canvas.data.subarray(y * canvas.width * 4, (y + high) * canvas.width * 4) });
    objects[10 + n] = { dict: `/Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${high} /ColorSpace /DeviceRGB /BitsPerComponent 8`, data };
    names.push(`/I${n} ${10 + n} 0 R`);
    content += `q 300 0 0 ${high * unit} 0 ${400 - TOP - (y + n * gap + high) * unit} cm /I${n} Do Q\n`;
  }
  return new File([makeRawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 5 0 R /Resources << /XObject << ${names.join(' ')} >> >> >>`, 5: { data: content }, ...objects,
  }).bytes], 'x.pdf', { type: 'application/pdf' });
}
const SHEET = '<w:sectPr><w:pgSz w:w="6000" w:h="8000"/><w:pgMar w:top="1640" w:bottom="400" w:left="800" w:right="400" w:header="0" w:footer="0"/></w:sectPr>';
/** Um Word com a imagem atrás do texto, na folha inteira ou na altura TOP. */
export function word(canvas, { width = 300, height = 100, top = TOP, body = p('') } = {}) {
  const anchor = `<wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${top * 12700}</wp:posOffset></wp:positionV>`;
  return new File([makeDocx({ body: `<w:p>${drawing('rIdF', width, height, { anchor })}</w:p>${body}${SHEET}`, rels: [['rIdF', 'image', 'media/f.png']], extra: { 'word/media/f.png': makePng(canvas) } })], 'x.docx');
}

/** Cada lugar: abre a cena nele. at: um ponto da página de 300 x 400 no lugar equivalente; size: a folha, em pontos; times: quantas vezes ela é maior. */
export const SURFACES = {
  foto: async (canvas) => {
    const page = await open('photo', 1, new File([jpegOf(canvas)], 'x.jpg', { type: 'image/jpeg' }));
    const { width, height } = await deps.editBase(page);
    return { page, at: ([x0, y0, x1, y1]) => [x0, (y0 - TOP) * 4, x1, (y1 - TOP) * 4], times: width / 300, size: { width, height } };
  },
  'página de PDF': async (canvas) => ({ page: await open('pdf', 1, stripes(canvas, canvas.height)) }),
  'página de PDF em faixas': async (canvas) => ({ page: await open('pdf', 1, stripes(canvas, 100)) }),
  'página de PDF em faixas finas': async (canvas) => ({ page: await open('pdf', 1, stripes(canvas, 8)) }),
  'imagem do Word': async (canvas) => ({ page: await open('word', 1, word(canvas)) }),
  'imagem posta': async (canvas) => {
    const page = await open('word');
    const { prepareImage } = await import('../../web/js/edit-image.js');
    const { id } = await prepareImage(new File([makePng(canvas)], 'i.png', { type: 'image/png' }));
    await deps.saveEdits(page, [{ type: 'image', ...box(0, TOP, 300, TOP + 100), image: id, order: nextOrder() }]);
    return { page };
  },
};

const ink = (strokes, width, size) => ({ ...inkFromStrokes(strokes.map((each) => each.map(([x, y]) => [x / 300, y / 400])), { color: '#1d4ed8', width }, size), order: nextOrder() });
/** O que tapa o meio: caixas e traços na página de 300 x 400, já no lugar (at) de cada cena. */
export const KINDS = {
  tarja: null,
  carimbo: (at) => opaque(...at(middle())),
  'rabisco fechado': (at, times, size) => {
    const [x0, y0, x1, y1] = at(middle());
    const step = (at([0, TOP, 0, TOP + 1])[3] - at([0, TOP, 0, TOP + 1])[1]);
    const lines = Array.from({ length: Math.ceil((y1 - y0) / step) + 1 }, (_, i) => [[x0, y0 + i * step], [x1, y0 + i * step]]);
    return ink(lines, 2 * times, size); // um traço por linha, sem beira aberta
  },
  // Três traços de 1,5 a cada ponto da folha: 3,5 pontos no lado menor, sem vão.
  'rabisco estreito': (at, times, size) => {
    const [x0, y, x1] = at([72, TOP + (THIN + 1) / K, 178, TOP]);
    return ink([-1, 0, 1].map((n) => [[x0, y + (n * 400) / size.height], [x1, y + (n * 400) / size.height]]), 1.5, size);
  },
  'traço de 0,5': (at, times, size) => {
    const [x0, y, x1] = at([74, TOP + (THIN + 0.5) / K, 176, TOP]);
    return ink([[[x0, y], [x1, y]]], 0.5, size);
  },
};

/**
 * Da cena ao PDF pronto.
 * @param {string} where uma das SURFACES
 * @param {string} kind um dos KINDS
 * @param {{every?: boolean, fail?: boolean, canvas?: Canvas}} [how] every: feito em "em todas as páginas"; fail: o primeiro desenho
 *   depois de tapar falha; canvas: outra cena
 * @returns {Promise<{pdf: Uint8Array | null, pictures: object[], said: string}>} pdf: null, ele não saiu
 */
export async function run(where, kind, digit, { every = false, fail = false, canvas = null } = {}) {
  const { page, at = (v) => v, times = 1, size = PAGE } = await SURFACES[where](canvas ?? (kind === 'rabisco estreito' ? narrowScene(digit) : await scene(digit, kind === 'traço de 0,5')));
  const edit = KINDS[kind]?.(at, times, size);
  const isPdf = where.startsWith('página');
  // A página de PDF só é limpa quando sai como imagem: uma tarja longe dali.
  if (isPdf && edit) await deps.saveRedactions(page, [{ ...box(20, 20, 60, 40), color: 'black', order: nextOrder() }]);
  if (fail) { if (isPdf) state.undrawn = 1; else broken = 1; }
  if (!edit) await deps.saveRedactions(page, [{ ...box(...at(middle())), color: 'black', order: nextOrder() }]);
  else if (every) allPages(() => [{ ...edit }]);
  else await deps.saveEdits(page, [...page.edits ?? [], edit]);
  let pdf = null;
  try {
    pdf = await generate();
    if (!/PDF pronto/.test(said())) pdf = null;
  } catch {
    // a mensagem fica em said
  }
  if (!pdf) assert.match(said(), /não foi gerado|deu errado/);
  state.undrawn = broken = 0;
  return { pdf, page, pictures: pdf ? (await contents(pdf)).pictures : [], said: said() };
}

export const sameBytes = (list) => list.every((bytes) => Buffer.compare(Buffer.from(bytes), Buffer.from(list[0])) === 0);
