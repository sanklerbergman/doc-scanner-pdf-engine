// O que as edições taparam, aplicado a cada tipo de página (#54): a medida é do covered.js, e daqui saem a chave dela, a
// imagem única da foto e da página de PDF, a página do Word sem o que ficou embaixo, as palavras do OCR que valem e a
// conferência do texto no PDF pronto. Sem DOM além do canvas.
import { findCovered, layersOf, lettersOf, measureSide, paintCovered, paintLayer } from './covered.js';
import { layoutChars, redactLayout, toRotatedRects, toUnrotated } from './redact.js';
import { flateImage, storeImage } from './edit-media.js';
import { layoutBoxes } from './page-text.js';
import { ocrText } from './ocr-layer.js';
import { paintEdits } from './edits.js';

export { findCovered, lettersOf, measureSide, paintCovered };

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

// ---------- Word ----------

/**
 * Uma página do Word sem as letras tapadas, com as tarjas (redactLayout).
 * @returns {{items: object[], images: Array<{item: object, areas: object[]}>}}
 */
export const coveredLayout = (layout, rects, rotation, cover) => redactLayout(layout, rects,
  (letter) => cover.share(toRotatedRects([letter], rotation)[0]) > LETTER);

/** Pinta de branco, numa imagem do Word (o canvas inteiro é o item), o que foi tapado. */
export function paintItem(ctx, item, { layout, rotation }, cover) {
  const { width, height } = ctx.canvas;
  const [pw, ph] = [layout.width, layout.height];
  // A página como aparece → a página antes do giro, em pontos → os pixels da imagem.
  const back = { 0: [pw, 0, 0, ph, 0, 0], 90: [0, -ph, pw, 0, 0, ph], 180: [-pw, 0, 0, -ph, pw, ph], 270: [0, ph, -pw, 0, pw, 0] }[rotation % 360];
  const [sx, sy] = [width / item.w, height / item.h];
  const [a, b, c, d, e, f] = back;
  paintLayer(ctx, cover, null, [a * sx, b * sy, c * sx, d * sy, (e - item.x) * sx, (f - item.y) * sy], { plain: true });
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
      for (const r of rects) ctx.fillRect(r.x0 * canvas.width, r.y0 * canvas.height, (r.x1 - r.x0) * canvas.width, (r.y1 - r.y0) * canvas.height);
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
    return boxes.filter(({ str }) => !read.includes(flat(str)));
  }
  // Word: as letras que ficaram têm lugar exato. Nenhuma pode estar no que foi tapado, e o trecho lido do arquivo que
  // parece estar (a posição de cada letra dele é estimada) tem de ser feito só delas, no mesmo lugar.
  const rotation = built.rotation ?? 0;
  const chars = layoutChars(built);
  const left = chars.filter((letter) => cover.share(toRotatedRects([letter], rotation)[0]) > LEFT).map(({ char, ...at }) => ({ str: char, ...at }));
  if (left.length) return left;
  const texts = written(edits, redactions);
  return boxes.filter((box) => {
    const [upright] = toUnrotated([box], rotation).map(({ quad, ...at }) => at); // as letras andam ao longo da linha antes do giro
    const words = box.str.split(/(\s+)/).flatMap((word) => [...word].map(() => flat(word))); // de cada letra, a palavra dela
    return lettersOf([upright]).some((letter) => cover.share(toRotatedRects([letter], rotation)[0]) > LEFT && !texts.some((text) => text.includes(words[letter.at])))
      && !madeOf(chars, upright, built);
  });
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
