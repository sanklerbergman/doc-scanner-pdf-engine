// Imagens PNG do Word editadas ou tarjadas (#86): os documentos, as edições e a leitura das imagens do PDF pronto, para os
// testes word-pictures-*.test.js; e a imagem PNG posta pelo Editar. O canvas grava e abre JPEG de verdade (jpeg.js).
import { before } from 'node:test';
import assert from 'node:assert/strict';
import { openPdf, PdfStream } from '../../web/js/pdf-reader.js';
import { flateImage, storeImage } from '../../web/js/edit-media.js';
import { deps, open, generate, opaque, nextOrder, turned } from './cover-flow.js';
import { Canvas, jpegOf, makeCanvas } from './canvas.js';
import { decodePng, makePng } from './browser.js';
import { decodeJpeg, encodeJpeg } from './jpeg.js';
import { makeDocx, p, drawing } from './docx.js';

const STEP = 6;
const SCENE = { width: 1200, height: 900 }; // a imagem de scene
const recorded = new Map();
/** Os pontos do canvas de onde saiu uma imagem do PDF, no tamanho de base. */
export const pointsOf = (bytes) => recorded.get(Buffer.from(bytes).toString('latin1'));
before(async () => {
  while (!deps) await new Promise((resolve) => { setImmediate(resolve); }); // o app do cover-flow.js já montado
  // As miniaturas e as telas cheias, maiores, seguem com o formato rápido de canvas.js.
  Canvas.prototype.toBlob = function toBlob(done, type) {
    const bytes = this.width * this.height < 300000 || (this.width === SCENE.width && this.height === SCENE.height) ? encodeJpeg(this, { step: STEP }) : jpegOf(this);
    if (this.width === BASE.width && this.height === BASE.height) recorded.set(Buffer.from(bytes).toString('latin1'), { width: this.width, height: this.height, data: this.data.slice() });
    done(new Blob([bytes], { type }));
  };
  const create = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async (source, ...rest) => {
    if (!(source instanceof Blob)) return create(source, ...rest);
    const bytes = new Uint8Array(await source.arrayBuffer());
    return bytes[0] === 0x89 ? create(decodePng(bytes)) : create(source, ...rest);
  };
});

export const DIGITS = [...'0123456789'];

// ---------- A imagem ----------
// Cinco algarismos em linha; o do meio é o que muda. zoom: em quantas vezes o tamanho de base.
const BASE = { width: 240, height: 60 };
const PLACES = [['4', 52], ['8', 76], [null, 100], ['5', 124], ['1', 148]];
/** @param {{zoom?: number, width?: number, shift?: number, ink?: string}} [options] shift: a linha inteira para o lado, em pixels */
const drawn = new Map(); // o mesmo pedido, a mesma imagem
export function picture(digit, options = {}) {
  const key = JSON.stringify([digit, options]);
  if (!drawn.has(key)) drawn.set(key, draw(digit, options));
  return drawn.get(key);
}
function draw(digit, { zoom = 1, width = BASE.width * zoom, shift = 0, ink = '#000000' }) {
  const canvas = makeCanvas(width, BASE.height * zoom);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = ink;
  ctx.font = `${20 * zoom}px Helvetica`;
  for (const [char, x] of PLACES) ctx.fillText(char ?? digit, x * zoom + shift, 38 * zoom);
  return canvas;
}

/** A caixa, em pixels da imagem, em que cabe qualquer um dos dez no lugar do meio, com a folga pedida. */
export function middle(slack, options = {}) {
  const { zoom = 1, shift = 0 } = options;
  let [x0, y0, x1, y1] = [Infinity, Infinity, 0, 0];
  for (const digit of DIGITS) {
    const { width, height, data } = picture(digit, options);
    for (let y = 0; y < height; y++) for (let x = 95 * zoom + shift; x < 118 * zoom + shift; x++) {
      if (data[(y * width + x) * 4] === 255) continue;
      [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x + 1), Math.max(y1, y + 1)];
    }
  }
  return { x0: x0 - slack, y0: y0 - slack, x1: x1 + slack, y1: y1 + slack };
}

// ---------- O documento ----------
const SHEET = '<w:sectPr><w:pgSz w:w="6000" w:h="8000"/><w:pgMar w:top="1640" w:bottom="400" w:left="800" w:right="400" w:header="0" w:footer="0"/></w:sectPr>';
/** @param {{size: number[], times?: number, attrs?: string, fill?: string}} how o tamanho em pontos antes do giro; attrs: do a:xfrm */
export function wordWith(canvas, { size: [w, h], times = 1, attrs = '', fill = '' }) {
  const spPr = `<a:xfrm${attrs}><a:off x="0" y="0"/><a:ext cx="${Math.round(w * 12700)}" cy="${Math.round(h * 12700)}"/></a:xfrm>`;
  const body = `<w:p>${drawing('rIdFoto', w, h, { fill, spPr })}</w:p>`.repeat(times);
  return new File([makeDocx({ body: `${body}${p('Texto')}${SHEET}`, rels: [['rIdFoto', 'image', 'media/imagem.png']], extra: { 'word/media/imagem.png': makePng(canvas) } })], 'imagem.docx');
}

// ---------- O que tapa ----------
export const RAMP = 3; // pixels da imagem: a beira suave, por fora do miolo opaco
async function soft(x0, y0, x1, y1, ramp) {
  const k = 60 / (x1 - x0);
  const canvas = makeCanvas(60, Math.max(1, Math.round((y1 - y0) * k)));
  for (let y = 0, q = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++, q += 4) {
    const edge = Math.min(x + 0.5, y + 0.5, canvas.width - x - 0.5, canvas.height - y - 0.5) / k;
    canvas.data.set([34, 85, 170, Math.round(255 * Math.min(1, edge / ramp))], q);
  }
  storeImage('suave', { ...await flateImage(canvas.data, canvas.width, canvas.height), picture: canvas });
  return { type: 'image', x0: x0 / 300, y0: y0 / 400, x1: x1 / 300, y1: y1 / 400, image: 'suave', order: nextOrder() };
}
export const KINDS = ['carimbo de beira dura', 'carimbo de beira suave', 'tarja'];
/** Tapa um pedaço da página, em pontos. dot: um pixel da imagem, em pontos. */
async function hide(page, kind, [x0, y0, x1, y1], dot) {
  const turn = (each) => (page.rotation ? turned(each) : each);
  if (kind === 'tarja') return deps.saveRedactions(page, [...(page.redactions ?? []), turn({ x0: x0 / 300, y0: y0 / 400, x1: x1 / 300, y1: y1 / 400, color: 'black', order: nextOrder() })]);
  const ramp = RAMP * dot;
  return deps.saveEdits(page, [...(page.edits ?? []), turn(kind === 'carimbo de beira suave' ? await soft(x0 - ramp, y0 - ramp, x1 + ramp, y1 + ramp, ramp) : opaque(x0, y0, x1, y1))]);
}

/** As imagens do Word no PDF, na ordem dele: os bytes de cada uma, sem as do Editar. */
export async function picturesIn(pdf) {
  const doc = await openPdf(pdf, {});
  return [...doc.entries.keys()].map((num) => doc.object(num))
    .filter((each) => each instanceof PdfStream && each.dict.get('Filter')?.value === 'DCTDecode' && each.dict.get('Width') !== 40).map((each) => each.data);
}

/**
 * Do documento ao PDF pronto, com o algarismo do meio tapado.
 * @param {{kind: string | null, slack?: number, picture?: object, word: object, at?: (point: number[]) => number[], rotation?: number}} how
 *   kind null: sem tapar nada; at: do ponto na imagem ao ponto na caixa da página, os dois de 0 a 1
 */
export async function make(digit, { kind, slack = 1, picture: options, word, at = (point) => point, rotation = 0 }) {
  const canvas = picture(digit, options);
  const page = await open('word', 1, wordWith(canvas, word));
  page.rotation = rotation;
  if (kind) {
    const item = page.layout.items.find((each) => each.type === 'image');
    const box = middle(slack, options);
    const [a, b] = [[box.x0, box.y0], [box.x1, box.y1]].map(([x, y]) => at([x / canvas.width, y / canvas.height])).map(([u, v]) => [item.x + u * item.w, item.y + v * item.h]);
    await hide(page, kind, [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])], word.size[0] / BASE.width);
  }
  const pdf = await generate();
  return { pdf, pictures: await picturesIn(pdf) };
}

/**
 * Uma página com a imagem posta pelo Editar, com o algarismo do meio tapado: o PDF pronto.
 * @param {{on?: string, kind: string | null, slack?: number, picture?: object, clear?: boolean, size?: number[]}} how on: a página
 *   (FILES, em cover-flow.js); clear: a imagem com o fundo transparente; size: o tamanho dela na página, em pontos
 */
export async function post(digit, { on = 'word', kind, slack = 1, picture: options, clear = false, size: [w, h] = [192, 48] }) {
  const { width, height, data } = picture(digit, options);
  const canvas = { width, height, data: data.slice() };
  if (clear) for (let q = 0; q < canvas.data.length; q += 4) canvas.data[q + 3] = 255 - canvas.data[q];
  const page = await open(on);
  const { prepareImage } = await import('../../web/js/edit-image.js');
  const { id } = await prepareImage(new File([makePng(canvas)], 'imagem.png', { type: 'image/png' }));
  const [x, y] = [40, 180];
  await deps.saveEdits(page, [{ type: 'image', x0: x / 300, y0: y / 400, x1: (x + w) / 300, y1: (y + h) / 400, image: id, order: nextOrder() }]);
  if (kind) {
    const box = middle(slack, options);
    const dot = w / canvas.width;
    await hide(page, kind, [x + box.x0 * dot, y + box.y0 * dot, x + box.x1 * dot, y + box.y1 * dot], dot);
  }
  return generate();
}

// ---------- Imagem grande, com textura e cores fortes ----------
const SPOT = { x0: 380, y0: 288, x1: 873, y1: 542 }; // o que muda, a 1 ou 2 pixels da borda da tarja
const LOOKS = { vermelho: [[200, 0, 0], [0, 0, 0]], azul: [[0, 120, 255], [255, 255, 0]], misto: [[200, 0, 0], [0, 120, 255]] };
export const LOOK_NAMES = Object.keys(LOOKS);
function textured(look) {
  const canvas = makeCanvas(SCENE.width, SCENE.height);
  const ctx = canvas.getContext('2d');
  let seed = 1;
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const fill = (color, ...area) => { ctx.fillStyle = `#${color.map((v) => v.toString(16).padStart(2, '0')).join('')}`; ctx.fillRect(...area); };
  for (let y = 0; y < SCENE.height; y += 12) for (let x = 0; x < SCENE.width; x += 12) {
    const gray = 150 + Math.floor(next() * 86);
    fill([gray, ...[0, 0].map(() => Math.min(255, gray - 12 + Math.floor(next() * 25)))], x, y, 12, 12);
  }
  const [base, mark] = LOOKS[look];
  seed = 7 + LOOK_NAMES.indexOf(look) * 92;
  fill(base, SPOT.x0, SPOT.y0, SPOT.x1 - SPOT.x0, SPOT.y1 - SPOT.y0);
  for (let x = SPOT.x0; x < SPOT.x1; x += 14) for (let y = SPOT.y0; y < SPOT.y1; y += 14) {
    if (next() < 0.5) fill(mark, x, y, Math.min(10, SPOT.x1 - x), Math.min(10, SPOT.y1 - y));
  }
  return canvas;
}
/**
 * Um Word com essa imagem, e a tarja ou o carimbo entre duas edições opacas que passam por cima da borda dele.
 * @param {string} look um dos LOOK_NAMES: as cores do pedaço que muda
 * @param {string | null} kind um dos KINDS; null: só as duas edições, com o pedaço à vista
 */
export async function scene(look, kind) {
  const sheet = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';
  const body = `${p('Texto')}<w:p>${drawing('rIdFoto', 432, 324)}</w:p>${sheet}`;
  const page = await open('word', 1, new File([makeDocx({ body, rels: [['rIdFoto', 'image', 'media/imagem.png']], extra: { 'word/media/imagem.png': makePng(textured(look)) } })], 'imagem.docx'));
  const { layout } = page;
  const item = layout.items.find((each) => each.type === 'image');
  const dot = item.w / SCENE.width;
  const at = ([x0, y0, x1, y1]) => ({ x0: (item.x + x0 * dot) / layout.width, y0: (item.y + y0 * dot) / layout.height, x1: (item.x + x1 * dot) / layout.width, y1: (item.y + y1 * dot) / layout.height, order: nextOrder() });
  const stamp = (area) => deps.saveEdits(page, [...(page.edits ?? []), { ...opaque(0, 0, 1, 1), ...at(area) }]);
  const area = [379.6, 282.5, 874, 541.1];
  await stamp([50.5, 343.2, 675.5, 759.9]);
  if (kind === 'tarja') await deps.saveRedactions(page, [{ ...at(area), color: 'black' }]);
  else if (kind === 'carimbo de beira dura') await stamp(area);
  else if (kind) {
    const ramp = RAMP * dot;
    const [x0, y0, x1, y1] = area.map((v, i) => (i % 2 ? item.y : item.x) + v * dot);
    const edit = await soft(x0 - ramp, y0 - ramp, x1 + ramp, y1 + ramp, ramp);
    await deps.saveEdits(page, [...page.edits, { ...edit, ...at([area[0] - RAMP, area[1] - RAMP, area[2] + RAMP, area[3] + RAMP]) }]);
  }
  await stamp([613.5, 28.2, 1238.6, 444.8]);
  const pdf = await generate();
  return { pdf, pictures: await picturesIn(pdf) };
}

/** Quantos pontos escuros há numa caixa, em pixels da imagem. */
export function dark({ width, data }, { x0, y0, x1, y1 }) {
  let count = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (data[(y * width + x) * 4] < 90) count++;
  return count;
}

/** São os mesmos, byte a byte; se não forem, a mensagem diz só quais (a posição na lista). */
export function assertSame(list, label) {
  const other = list.flatMap((bytes, i) => (Buffer.compare(bytes, list[0]) ? [i] : []));
  assert.deepEqual(other, [], `${label}: diferentes do primeiro`);
}

export { decodeJpeg };
