// O que as edições taparam, aplicado a cada tipo de página (#54): a medida é do covered.js, e daqui saem a chave dela, a
// imagem única da foto e da página de PDF, a página do Word sem o que ficou embaixo, as palavras do OCR que valem e a
// conferência do texto no PDF pronto. Sem DOM além do canvas.
import { findCovered, hideCovered, layersOf, lettersOf, measureSide, paintCovered, paintLayer } from './covered.js';
import { layoutChars, redactLayout, redactionColor, toRotatedRects, toUnrotated } from './redact.js';
import { flateImage, flatePixels, imageCuts, imageRecord, pixelCuts, storeImage } from './edit-media.js';
import { canvasToBlob } from './imaging.js';
import { redrawImage } from './image-source.js';
import { MARGIN, above, coverage, hiddenParts, hides, mapOf, meets } from './page-clean.js';
import { clearAreas, rectQuad } from './clear-area.js';
import { layoutBoxes } from './page-text.js';
import { ocrText } from './ocr-layer.js';
import { paintEdits, redactEdits } from './edits.js';
import { replacementEdits, roomFor, textRuns, textWords } from './edit-text.js';
import { textWidth } from './fonts.js';
import { md5 } from './md5.js';

export { findCovered, hideCovered, lettersOf, measureSide, paintCovered };

const LETTER = 0.12; // parte tapada de uma letra do Word que já a tira da página
const WORD = 0.3; // o mesmo, de uma palavra lida pelo OCR na página já sem o que foi tapado
const ANY = 0.02; // e na lida antes de uma edição de "em todas as páginas"
const LEFT = 0.5; // na conferência: a posição de cada letra lida do arquivo é estimada
const SAME = 0.25; // e, para ser a mesma letra que ficou, a folga de lugar, em alturas da linha

/** Edições que podem tapar: a marca d'água deixa ver o que está embaixo. */
export const canCover = (edits) => !!edits?.some((edit) => edit.type !== 'watermark');

const flat = (text) => String(text ?? '').normalize('NFKC').replace(/\s+/g, '');
const written = (edits, redactions) => [...(edits ?? []), ...(redactions ?? [])].map((each) => flat(each.text)).filter(Boolean);

/** As caixas de letra (de 0 a 1 na página antes do giro) na página como aparece, sem as que já estão sob uma tarja. */
export function shownLetters(items, rotation, redactions = []) {
  return toRotatedRects(lettersOf(items), rotation).filter((letter) => {
    const [x, y] = [(letter.x0 + letter.x1) / 2, (letter.y0 + letter.y1) / 2];
    return !redactions.some((rect) => x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1);
  });
}

/** As letras de uma página do Word, para achar a da cor do papel. */
export const layoutLetters = (layout, rotation, redactions) => shownLetters(layoutBoxes(layout), rotation, redactions);

/**
 * Os trechos de texto à vista por cima das imagens da página: os do Word e os que o app escreve. O que está sob o que a
 * pessoa cobriu não conta.
 * @param {{layout?: object, rotation?: number, edits: object[], extras: object[][], rects: object[]}} content extras: as
 *   edições de "em todas as páginas", uma lista para cada arquivo; rects: as tarjas do tamanho em que foram feitas
 * @param {object[]} near só os que encostam nestas caixas
 * @param {{page: {width: number, height: number}, make: Function}} view a página como aparece, em pontos
 * @returns {Array<{x0: number, y0: number, x1: number, y1: number, edit?: object}>} de 0 a 1 na página como aparece
 */
export function textOver({ layout = null, rotation = 0, edits, extras, rects }, near, { page, make }) {
  const out = [];
  const add = (runs, edit) => { for (const run of runs) if (near.some((box) => meets(box, run))) out.push(edit ? { ...run, edit } : run); };
  if (layout) {
    const { items } = redactLayout(layout, toUnrotated(rects, rotation));
    const boxes = toRotatedRects(layoutBoxes({ ...layout, items }), rotation);
    const close = items.filter((item) => item.type === 'text').filter((_, i) => near.some((box) => meets(box, roomFor(boxes[i], page, rotation % 180 !== 0))));
    for (const extra of extras.length ? extras : [[]]) {
      const gone = goneUnder([...edits, ...extra].filter(hides), rects, page, make);
      const left = gone ? redactLayout({ ...layout, items: close }, [], (letter) => gone(toRotatedRects([letter], rotation)[0])).items : close;
      add(toRotatedRects(layoutBoxes({ ...layout, items: left.map(trimmed) }), rotation).map(({ str, ...box }) => roomFor(box, page, rotation % 180 !== 0)));
    }
  }
  for (const extra of extras.length ? extras : [[]]) {
    const all = [...edits, ...extra];
    all.forEach((edit, place) => {
      if (edit.type !== 'text') return;
      const upper = above(all, place, []).edits.filter((each) => meets(each, edit));
      for (const left of redactEdits([edit], rects, page)) add(textRuns(left, page, goneUnder(upper, rects, page, make) ?? undefined), edit);
    });
  }
  return out;
}

// O trecho sem os espaços do começo e do fim.
function trimmed(item) {
  const from = item.text.length - item.text.trimStart().length;
  const x = [...item.text.slice(0, from)].reduce((sum, char) => sum + textWidth(char, item.font, item.size) + (char === ' ' ? item.wordSpacing ?? 0 : 0), item.x);
  return { ...item, x, text: item.text.trim() };
}

const DRAWN = 4; // pixels por ponto em que um desenho é procurado sob a tarja
const DRAWN_PIXELS = 2e6;
const SPECK = 4; // com menos pixels de tinta que isto, é só a beira do traço
/**
 * Há algo escrito nestas caixas numa das edições: a tinta de um desenho ou, numa imagem posta, o que não é papel liso.
 * @param {object[]} edits
 * @param {object[]} boxes de 0 a 1 na página como aparece
 * @param {{page: {width: number, height: number}, make: Function}} view a página como aparece, em pontos
 */
export function inkIn(edits, boxes, { page, make }) {
  return edits.some((edit) => {
    const [padX, padY] = [2 / page.width, 2 / page.height]; // o traço passa um pouco da caixa do desenho
    const around = { x0: edit.x0 - padX, y0: edit.y0 - padY, x1: edit.x1 + padX, y1: edit.y1 + padY };
    const near = boxes.filter((box) => meets(box, edit.type === 'image' ? edit : around));
    if (!near.length) return false;
    if (edit.type !== 'image') return near.some((box) => drawnIn(edit, { x0: Math.max(box.x0, around.x0), y0: Math.max(box.y0, around.y0), x1: Math.min(box.x1, around.x1), y1: Math.min(box.y1, around.y1) }, page, make));
    const record = imageRecord(edit.image);
    if (!record?.picture) return false;
    const { width, height } = record.picture;
    const map = mapOf(imageUnit(edit, { width, height }));
    const inside = near.map((box) => ({ x0: Math.max(box.x0, edit.x0), y0: Math.max(box.y0, edit.y0), x1: Math.min(box.x1, edit.x1), y1: Math.min(box.y1, edit.y1) }));
    return (record.mask ? ['#ffffff', '#000000'] : ['#ffffff']).some((color) => { // transparente: a tinta é a que difere de um dos fundos
      const canvas = make(width, height);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(record.picture, 0, 0, width, height);
      const { written } = clearAreas(ctx, [{ shown: inside.map((box) => rectQuad(box, map)) }], 0);
      canvas.width = canvas.height = 0;
      return written;
    });
  });
}

function drawnIn(edit, { x0, y0, x1, y1 }, page, make) {
  const [w, h] = [(x1 - x0) * page.width, (y1 - y0) * page.height];
  const s = Math.min(DRAWN, Math.sqrt(DRAWN_PIXELS / (w * h)));
  const canvas = make(Math.max(1, Math.ceil(w * s)), Math.max(1, Math.ceil(h * s)));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  paintEdits(ctx, [edit], page, { x: -x0 * page.width * s, y: -y0 * page.height * s, width: page.width * s, height: page.height * s });
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let ink = 0;
  for (let p = 3; p < data.length; p += 4) if (data[p] > 60) ink++;
  canvas.width = canvas.height = 0;
  return ink >= SPECK;
}

// A letra (a caixa dela, de 0 a 1) que estas edições tiram: a coberta em LETTER por uma área cheia, ou na metade por traços.
function goneUnder(over, rects, page, make) {
  if (!over.length) return null;
  const { wide, thin } = coverage(over, rects, page, { scale: 8, make });
  const share = (boxes, letter) => boxes.reduce((sum, box) => sum + (meets(box, letter)
    ? (Math.min(box.x1, letter.x1) - Math.max(box.x0, letter.x0)) * (Math.min(box.y1, letter.y1) - Math.max(box.y0, letter.y0)) : 0), 0) / ((letter.x1 - letter.x0) * (letter.y1 - letter.y0));
  return (letter) => { const full = share(wide, letter); return full > LETTER || full + share(thin, letter) > LEFT; };
}

// ---------- Texto do OCR ----------

/**
 * As palavras do OCR que ficam: sai a que está sobre o que foi tapado, a não ser a que a própria pessoa escreveu ali. A
 * palavra antes de um trecho tapado passa a fechar a linha, para o espaço até a próxima não passar por cima dele.
 * @param {object[]} words medidas de 0 a 1 em box
 * @param {import('./covered.js').Cover} cover
 * @param {{edits: object[], redactions?: object[], box?: object, since?: import('./covered.js').Cover | null}} options
 *   box: onde a imagem lida fica na página, de 0 a 1; since: o OCR leu a página sem todas estas edições, e isto é o que
 *   as que ele viu taparam (null: nada). Sai o que foi tapado desde então, também o que a própria pessoa tinha escrito
 */
export function keepWords(words, cover, { edits, redactions, box = { x0: 0, y0: 0, x1: 1, y1: 1 }, since }) {
  const before = since !== undefined;
  const texts = before ? [] : written(edits, redactions);
  const [w, h] = [box.x1 - box.x0, box.y1 - box.y0];
  const share = ({ x0, y0, x1, y1 }) => {
    const at = { x0: box.x0 + x0 * w, y0: box.y0 + y0 * h, x1: box.x0 + x1 * w, y1: box.y0 + y1 * h };
    if (!before) return cover.share(at);
    // Uma por uma: o que uma edição deixou de tapar não desconta do que outra tapou.
    return [...cover.patches.keys()].reduce((sum, key) => sum + Math.max(0, cover.shareOf(key, at) - (since?.shareOf(key, at) ?? 0)), 0);
  };
  const out = [];
  const close = () => { if (out.length && !out.at(-1).last) out[out.length - 1] = { ...out.at(-1), last: true }; };
  for (const word of words) {
    if (share(word) > (before ? ANY : WORD) && !texts.some((text) => text.includes(flat(word.text)))) {
      close();
      continue;
    }
    const previous = out.at(-1);
    if (previous && !previous.last && word.x0 > previous.x1
      && share({ x0: previous.x1, x1: word.x0, y0: Math.min(previous.y0, word.y0), y1: Math.max(previous.y1, word.y1) }) > ANY) close();
    out.push(word);
  }
  return out;
}

/**
 * As palavras lidas de uma foto com as que a pessoa escreveu por cima dela, na altura de cada linha. As que outra edição ou
 * uma tarja tapou ficam de fora.
 * @param {object[]} words medidas de 0 a 1 em box
 * @param {import('./covered.js').Cover[]} covers o que estas edições, sozinhas e com outras depois delas, tapam
 * @param {{edits: object[], redactions?: object[], page: {width: number, height: number}, box: object}} options
 */
export function addWritten(words, covers, { edits, redactions = [], page, box }) {
  const typed = layersOf(edits, redactions, page).flatMap((layer) => layer.edits).filter((edit) => edit.type === 'text' && !edit.written)
    .flatMap((edit) => linesOf(textWords(edit, page).filter((word) => !covers.some((cover) => cover.shareOf(edit.place, word) > ANY))));
  const out = linesOf(words);
  const top = (line) => Math.min(...line.map((word) => word.y0));
  for (const line of typed) {
    const y = (top(line) - box.y0) / (box.y1 - box.y0);
    const next = out.findIndex((other) => top(other) > y);
    out.splice(next < 0 ? out.length : next, 0, line);
  }
  return out.flat();
}
// Palavras em linhas: cada uma acaba na que tem last.
function linesOf(words) {
  const lines = [];
  let line = [];
  words.forEach((word, i) => {
    line.push(word);
    if (!word.last && i < words.length - 1) return;
    lines.push([...line.slice(0, -1), { ...word, last: true }]);
    line = [];
  });
  return lines;
}

// ---------- Word ----------

/**
 * Uma página do Word sem as letras tapadas, com as tarjas (redactLayout).
 * @returns {{items: object[], images: Array<{item: object, areas: object[]}>}}
 */
export const coveredLayout = (layout, rects, rotation, cover) => redactLayout(layout, rects,
  (letter) => cover.share(toRotatedRects([letter], rotation)[0]) > LETTER);

const COARSE = 1.5; // pontos: um pixel maior que isto é maior que o traço que passa por cima dele
const HIDE_PIXELS = 16e6; // o que o canvas do iPhone aguenta
/**
 * O tamanho em que uma foto ou imagem perde o que foi tapado, em pixels. A de pixels grandes na página
 * (COARSE) cresce um número inteiro de vezes, sem suavizar, até a escala da medida.
 * @param {{width: number, height: number}} pixels
 * @param {{w: number, h: number}} points o tamanho dela na página
 */
export function hideSize({ width, height }, { w, h }, cover) {
  let [across, down] = [[width, w], [height, h]].map(([pixels, points]) => (pixels * COARSE >= points ? 1 : Math.ceil((points * cover.scale) / pixels)));
  while ((across > 1 || down > 1) && width * across * height * down > HIDE_PIXELS) {
    if (across >= down) across--;
    else down--;
  }
  return { width: width * across, height: height * down };
}

/** O que identifica o que uma imagem do Word perde: com a mesma chave, a imagem regravada serve para outra página. */
export function hiddenKey(item, area, { layout, rotation }, cover, areas) {
  const place = [item.x, item.y, item.w, item.h, layout.width, layout.height].map((v) => v.toFixed(3));
  const hidden = md5(cover.blindIn(area)).reduce((text, byte) => text + byte.toString(16).padStart(2, '0'), '');
  return JSON.stringify([place, rotation, cover.width, cover.height, hidden, areas]);
}

const LUMA = 3688; // a soma da tabela de luminância do padrão JPEG, na qualidade 50
/**
 * A qualidade em que um JPEG foi gravado, de 0,3 a 0,95, pela tabela de luminância dele: a imagem do Word regravada na mesma
 * não cresce nem perde o que se veja. Sem tabela que dê para ler, 0,92.
 * @param {Uint8Array} bytes
 */
export function jpegQuality(bytes) {
  for (let i = 2; i + 4 < bytes.length && bytes[i] === 0xff && bytes[i + 1] !== 0xda;) {
    const end = i + 2 + (bytes[i + 2] << 8 | bytes[i + 3]);
    if (bytes[i + 1] === 0xdb) {
      for (let p = i + 4; p < end;) {
        const [wide, id] = [bytes[p] >> 4, bytes[p] & 15];
        const table = bytes.subarray(p + 1, p + 1 + (wide ? 128 : 64));
        if (id === 0 && table.length === (wide ? 128 : 64)) {
          const sum = table.reduce((total, v, k) => total + (wide && k % 2 === 0 ? v << 8 : v), 0);
          const scale = (100 * sum) / LUMA;
          return Math.min(0.95, Math.max(0.3, Math.round(scale <= 100 ? (200 - scale) / 2 : 5000 / scale) / 100));
        }
        p += 1 + (wide ? 128 : 64);
      }
    }
    i = end;
  }
  return 0.92;
}

/** Tira de uma imagem do Word (o canvas inteiro é o item) o que as edições não deixam ver. grow: de hideCovered. */
export function paintItem(ctx, item, { layout, rotation }, cover, grow = 1) {
  const { width, height } = ctx.canvas;
  const [pw, ph] = [layout.width, layout.height];
  // A página como aparece → a página antes do giro, em pontos → os pixels da imagem.
  const back = { 0: [pw, 0, 0, ph, 0, 0], 90: [0, -ph, pw, 0, 0, ph], 180: [-pw, 0, 0, -ph, pw, ph], 270: [0, ph, -pw, 0, pw, 0] }[rotation % 360];
  const [sx, sy] = [width / item.w, height / item.h];
  const [a, b, c, d, e, f] = back;
  hideCovered(ctx, cover, [a * sx, b * sy, c * sx, d * sy, (e - item.x) * sx, (f - item.y) * sy], { grow });
}

// Da página, de 0 a 1, à imagem de pé, em pixels: a caixa da edição e o giro dela.
export function imageUnit({ x0, y0, x1, y1, turn = 0 }, { width, height }) {
  const [w, h] = [x1 - x0, y1 - y0];
  return {
    0: [width / w, 0, 0, height / h, (-x0 * width) / w, (-y0 * height) / h],
    90: [0, -height / w, width / h, 0, (-y0 * width) / h, (x1 * height) / w],
    180: [-width / w, 0, 0, -height / h, (x1 * width) / w, (y1 * height) / h],
    270: [0, height / w, -width / h, 0, (y1 * width) / h, (-x0 * height) / w],
  }[((turn % 360) + 360) % 360];
}

// Desenha a imagem guardada (stored, de redrawImage).
const storedPixels = (record) => async (ctx) => {
  const { width, height } = record;
  if (record.kind === 'flate') {
    const image = ctx.getImageData(0, 0, width, height);
    image.data.set(await flatePixels(record));
    ctx.putImageData(image, 0, 0);
    return;
  }
  const bitmap = await createImageBitmap(new Blob([record.data], { type: 'image/jpeg' }));
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
};

/**
 * O tamanho em que uma imagem do Editar perde o que foi escondido, em pixels: o do arquivo de onde ela veio ou, no aparelho que
 * não o desenha inteiro (stored), o da imagem guardada.
 */
export const ownSize = (record) => (record.own && !record.stored ? record.own : { width: record.width, height: record.height });

const PREVIEW_SIDE = 1200;
/**
 * As edições com cada imagem posta no Editar já sem o que as edições e as tarjas feitas depois dela escondem, com a margem
 * (page-clean.js): é com elas que a página é medida e mostrada. A imagem que vai para o arquivo sai de hideImages.
 * @param {object[]} edits
 * @param {{page: {width: number, height: number}, rects: object[], shown: object[][], make: Function}} view as tarjas na página
 *   como aparece e, na mesma ordem, as caixas em que cada uma é pintada
 * @returns {Promise<{edits: object[], written: boolean, again: boolean}>} again: o aparelho não desenhou o arquivo de uma delas,
 *   e a margem agora é a da imagem guardada: as tarjas mudam de tamanho, e é preciso repetir
 */
export async function cleanImages(edits, { page, rects, shown, make }) {
  let written = false;
  let again = false;
  const out = [...edits];
  for (const [place, edit] of edits.entries()) {
    const record = edit.type === 'image' && imageRecord(edit.image);
    if (!record) continue;
    const upper = above(edits, place, rects);
    if (!upper.edits.length && !upper.rects.length) continue;
    const bars = { rects: upper.rects, shown: shown.filter((_, i) => upper.rects.includes(rects[i])) };
    const partsAt = (size) => hiddenParts(upper, { page, map: mapOf(imageUnit(edit, size)), area: edit, bars, make });
    if (!partsAt(ownSize(record)).length) continue;
    // A margem é inteira nos pixels em que a imagem é limpa, os do arquivo ou os da guardada.
    const clean = (ctx) => clearAreas(ctx, partsAt({ width: ctx.canvas.width, height: ctx.canvas.height }), MARGIN);
    const canvas = await redrawImage(record, { make, stored: storedPixels(record), paint: (ctx, small) => {
      if (small) return;
      const stored = !!record.own && (ctx.canvas.width !== record.own.width || ctx.canvas.height !== record.own.height);
      if (stored !== !!record.stored) { record.stored = stored; again = true; }
      if (clean(ctx).written) written = true;
    } });
    const scale = Math.min(1, PREVIEW_SIDE / Math.max(canvas.width, canvas.height));
    const picture = make(Math.max(1, Math.round(canvas.width * scale)), Math.max(1, Math.round(canvas.height * scale)));
    const ctx = picture.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, picture.width, picture.height);
    canvas.width = canvas.height = 0;
    const id = `clean-${Math.random().toString(36).slice(2)}`;
    storeImage(id, { ...record, get lossy() { return record.lossy; }, picture, clean });
    out[place] = { ...edit, image: id };
  }
  return { edits: out, written, again };
}

/**
 * As edições da página, com cada imagem que outra edição ou uma tarja esconde em parte trocada pela versão sem esses
 * pontos. As outras continuam como estão.
 * @param {object[]} edits
 * @param {Map<number, object>} under de findCovered (covered.js), pela posição da edição na lista
 * @param {(width: number, height: number) => HTMLCanvasElement} make
 */
export async function hideImages(edits, under, make) {
  const out = [...edits];
  const cleaned = edits.flatMap((edit, place) => (!under?.has(place) && imageRecord(edit.image)?.clean ? [[place, null]] : []));
  for (const [place, cover] of [...under ?? [], ...cleaned]) {
    const edit = edits[place];
    const record = imageRecord(edit.image);
    if (!record) throw new Error('A imagem da edição não está mais na memória');
    const { width, height, kind } = record;
    const canvas = await redrawImage(record, {
      make,
      stored: storedPixels(record),
      paint: (ctx, again) => {
        if (!again) record.clean?.(ctx);
        if (!cover) return;
        if (!again) hideCovered(ctx, cover, imageUnit(edit, ctx.canvas));
        for (const bar of cover.bars) { // as partes sob as tarjas saem já aqui, na cor delas
          ctx.fillStyle = redactionColor(bar);
          for (const [x0, y0, x1, y1] of pixelCuts(imageCuts(edit, [bar]), ctx.canvas.width, ctx.canvas.height)) ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        }
      },
    });
    const encoded = kind === 'flate' ? await flateImage(canvas.getContext('2d').getImageData(0, 0, width, height).data, width, height)
      : { kind, width, height, data: new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', jpegQuality(record.data))).arrayBuffer()) };
    const id = `hidden-${Math.random().toString(36).slice(2)}`;
    storeImage(id, { ...encoded, picture: canvas }); // prévia própria: a da original continua com ela quando esta sai da memória
    out[place] = { ...edit, image: id };
  }
  return out;
}

/**
 * Edição do Word tapada por outra: da primeira tapada até a última que a cobre, tudo vira uma imagem só, sem o que ficou
 * embaixo. As de fora desse trecho continuam como estavam, e o marca-texto dele vai por baixo da imagem.
 * @param {object} content
 * @param {{width: number, height: number}} content.page a página como aparece, em pontos
 * @param {(width: number, height: number) => HTMLCanvasElement} content.make
 * @returns {Promise<{edits: object[], texts: Set<object>} | null>} texts: as tarjas (de redactions) cujo texto foi para
 *   a imagem; null: nenhuma edição foi tapada
 */
export async function flattenEdits(cover, { page, edits, redactions = [], make }) {
  const steps = [];
  for (const layer of layersOf(edits, redactions, page)) {
    if (layer.rects.length) steps.push({ rects: layer.rects });
    for (const edit of layer.edits) steps.push({ edit });
  }
  const first = steps.findIndex(({ edit }) => edit && cover.patches.has(edit.place));
  if (first < 0) return null;
  const last = steps.findLastIndex(({ edit }) => edit && edit.type !== 'highlight' && edit.type !== 'watermark');
  const scale = Math.min(200 / 72, Math.sqrt(4e6 / (page.width * page.height)));
  const canvas = make(Math.max(1, Math.round(page.width * scale)), Math.max(1, Math.round(page.height * scale)));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const under = [];
  const texts = new Set();
  let order = 0;
  for (const { rects, edit } of steps.slice(first, last + 1)) {
    if (rects) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'destination-out';
      for (const r of rects) { // arredonda para fora, como paintRedactions
        const [left, top] = [Math.floor(r.x0 * canvas.width), Math.floor(r.y0 * canvas.height)];
        ctx.fillRect(left, top, Math.ceil(r.x1 * canvas.width) - left, Math.ceil(r.y1 * canvas.height) - top);
      }
      ctx.restore();
      continue;
    }
    order = Math.max(order, edit.order ?? 0);
    if (edit.written) texts.add(edit.written);
    if (edit.type === 'highlight') {
      under.push(edit);
      continue;
    }
    paintEdits(ctx, [edit], page);
    paintLayer(ctx, cover, edit.place, [canvas.width, 0, 0, canvas.height, 0, 0], { erase: true });
  }
  const record = await flateImage(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
  const image = `flat-${order}-${Math.random().toString(36).slice(2)}`;
  storeImage(image, { ...record, picture: canvas });
  // Os de fora do trecho, um a um: cabeçalho, rodapé e numeração têm a mesma ordem, e só o que foi tapado sai.
  const rest = [...steps.slice(0, first), ...steps.slice(last + 1)].flatMap(({ edit }) => (edit && !edit.written ? [edit] : []));
  return { edits: [...under, ...rest, { type: 'image', x0: 0, y0: 0, x1: 1, y1: 1, image, order: order + 0.5 }], texts };
}

// ---------- Conferência ----------

/**
 * Texto do PDF pronto que não devia estar numa página com algo tapado. Lista vazia: tudo certo.
 * @param {Array<{str: string, x0: number, y0: number, x1: number, y1: number}>} boxes o texto da página, lido do arquivo
 * @param {object} built a página que foi para o buildPdf: a que virou imagem só pode ter o texto do OCR
 */
export function textLeft(boxes, cover, built, { edits, redactions }) {
  if (built.fused) {
    const read = flat((built.ocr ?? []).map((word) => ocrText(word.text)).join(''));
    if (built.covered) return boxes.filter(({ str }) => !read.includes(flat(str)));
    const texts = written(edits, redactions); // a foto em que as edições continuam texto
    const own = writtenWords(edits, redactions, built);
    return boxes.filter((box) => cover.share(box) > 0 && !read.includes(flat(box.str)) && !texts.some((text) => text.includes(flat(box.str))) && !joined(box, own));
  }
  // Word: as letras que ficaram têm lugar exato. Nenhuma pode estar no que foi tapado, e o trecho lido do arquivo que
  // parece estar (a posição de cada letra dele é estimada) tem de ser feito só delas, no mesmo lugar.
  const rotation = built.rotation ?? 0;
  const chars = layoutChars(built);
  const left = chars.filter((letter) => cover.share(toRotatedRects([letter], rotation)[0]) > LEFT).map(({ char, ...at }) => ({ str: char, ...at }));
  if (left.length) return left;
  const texts = written(edits, redactions);
  const own = [...writtenWords(edits, redactions, built), ...chars.map(({ char, ...at }) => ({ ...toRotatedRects([at], rotation)[0], text: char }))];
  return boxes.filter((box) => {
    const [upright] = toUnrotated([box], rotation).map(({ quad, ...at }) => at); // as letras andam ao longo da linha antes do giro
    const words = box.str.split(/(\s+)/).flatMap((word) => [...word].map(() => flat(word))); // de cada letra, a palavra dela
    return lettersOf([upright]).some((letter) => cover.share(toRotatedRects([letter], rotation)[0]) > LEFT && !texts.some((text) => text.includes(words[letter.at])))
      && !madeOf(chars, upright, built) && !joined(box, own);
  });
}

// As palavras que a pessoa escreveu e as lidas pelo OCR, com o lugar delas na página como aparece, de 0 a 1.
function writtenWords(edits, redactions, built) {
  const sideways = !built.jpeg && (built.rotation ?? 0) % 180 !== 0;
  const page = sideways ? { width: built.height, height: built.width } : { width: built.width, height: built.height };
  const { x, y, w, h } = built.ocrBox ?? built.box ?? { x: 0, y: 0, w: built.width, h: built.height };
  const top = built.height - y - h;
  const read = (built.ocr ?? []).map((word) => ({
    text: ocrText(word.text), x0: (x + word.x0 * w) / built.width, x1: (x + word.x1 * w) / built.width, y0: (top + word.y0 * h) / built.height, y1: (top + word.y1 * h) / built.height,
  }));
  const typed = [...(edits ?? []).filter((edit) => edit.type === 'text'), ...replacementEdits(redactions ?? [], page)];
  return [...typed.flatMap((edit) => textWords(edit, page)), ...read].map((word) => ({ ...word, text: flat(word.text) })).filter(({ text }) => text);
}

// O PDF.js junta num trecho só dois textos vizinhos: ele vale quando é feito destas palavras, na ordem em que estão na linha dele.
function joined(box, words) {
  const str = flat(box.str);
  const tall = box.y1 - box.y0;
  const wide = box.x1 - box.x0;
  const [across, down] = box.quad ? [box.quad[1][0] - box.quad[0][0], box.quad[1][1] - box.quad[0][1]] : [];
  const stands = box.quad ? Math.abs(down) > Math.abs(across) : box.stands ?? (tall > wide && str.length > 1); // texto de pé
  const turned = box.quad ? across < 0 : box.turned; // de cabeça para baixo: a linha anda para a esquerda
  const [from, to, low, high] = stands ? ['y0', 'y1', 'x0', 'x1'] : ['x0', 'x1', 'y0', 'y1'];
  const slack = SAME * (box[high] - box[low]);
  const line = words.filter((word) => {
    const middle = (word[low] + word[high]) / 2;
    const along = (word[from] + word[to]) / 2;
    return middle > box[low] - slack && middle < box[high] + slack && along > box[from] - slack && along < box[to] + slack && str.includes(word.text);
  }).sort((a, b) => a[from] - b[from]);
  const reach = (list) => {
    const ends = new Set([0]); // até onde o trecho já foi feito
    for (const { text } of list) for (const end of [...ends]) if (str.startsWith(text, end)) ends.add(end + text.length);
    return ends.has(str.length);
  };
  return reach(line) || ((stands || turned) && reach([...line].reverse())); // stands: de baixo para cima
}

// O trecho lido do arquivo é feito só destas letras, no lugar em que elas estão. box: antes do giro, de 0 a 1.
function madeOf(chars, box, { width, height }) {
  const slack = (SAME * (box.y1 - box.y0) * height) / width;
  const middle = (box.y0 + box.y1) / 2;
  const line = chars.filter(({ y0, y1 }) => y0 < middle && middle < y1).sort((a, b) => a.x0 - b.x0)
    .flatMap((at) => [...flat(at.char)].map((char) => ({ ...at, char })));
  const read = [...flat(box.str)];
  // O espaço da ponta entra na largura do trecho lido.
  const space = (end) => slack * (1 + 4 * (box.str.match(end)?.[0].length ?? 0));
  const [before, after] = [space(/^\s+/), space(/\s+$/)];
  return line.some((from, i) => Math.abs(from.x0 - box.x0) <= before && i + read.length <= line.length
    && Math.abs(line[i + read.length - 1].x1 - box.x1) <= after && read.every((char, k) => line[i + k].char === char));
}
