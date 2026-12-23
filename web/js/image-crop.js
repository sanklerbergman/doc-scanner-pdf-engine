// Recorte de imagem do Word (#60): ler o que o arquivo diz e achar o pedaço da imagem que aparece. Só contas, sem
// navegador: quem corta os pixels é o document.js. Na dúvida, a resposta é "não sei" e a imagem fica de fora: a parte
// cortada costuma ser justamente o que a pessoa não queria mostrar.
// Um recorte é {l, t, r, b}: quanto sai de cada lado, em fração da imagem como ela aparece no Word. Negativo é sobra.
import { elements } from './xml.js';
import { orientationInBox, orientationOffset } from './jpeg-clean.js';

/** O arquivo tem um recorte que não dá para seguir. */
export const UNREADABLE = Symbol('recorte ilegível');

const SIDES = ['l', 't', 'r', 'b'];

// Os quatro lados já lidos (NaN: ilegível) → recorte, null (não há) ou UNREADABLE.
function cropOf([l, t, r, b]) {
  if (![l, t, r, b].every(Number.isFinite)) return UNREADABLE;
  if (!l && !t && !r && !b) return null;
  return 1 - l - r > 1e-9 && 1 - t - b > 1e-9 ? { l, t, r, b } : UNREADABLE;
}

const number = (pattern, value) => (pattern.test(value) ? parseFloat(value) : NaN);

// Porcentagem do Office: milésimos de 1% ("50000") ou, no formato Strict, "50%". Sem o atributo, zero.
function percentage(value = '0') {
  const text = value.trim();
  return text.endsWith('%') ? number(/^[+-]?\d+(\.\d+)?%$/, text) / 100 : number(/^[+-]?\d+$/, text) / 100000;
}

// Todos os elementos com o nome, em qualquer nível: o Word às vezes embrulha a imagem em mc:AlternateContent.
const all = (node, name) => elements(node).flatMap((child) => [...(child.name === name ? [child] : []), ...all(child, name)]);

/**
 * Recorte do formato atual, no pic:blipFill.
 * @returns {{l: number, t: number, r: number, b: number} | null | symbol} null: sem recorte
 */
export function pictureCrop(fill) {
  const sides = (node) => SIDES.map((side) => percentage(node?.attrs[side]));
  // Lado a lado, ou esticada para fora da caixa (ou só em parte dela): mostra outro pedaço, por outro caminho.
  if (all(fill, 'a:tile').length || all(fill, 'a:fillRect').some((rect) => sides(rect).some((side) => side !== 0))) return UNREADABLE;
  const [rect, second] = all(fill, 'a:srcRect');
  return second ? UNREADABLE : cropOf(sides(rect));
}

/** Recorte do formato antigo, no v:imagedata: "32768f" (partes de 65536) ou ".5". */
export function vmlCrop(data) {
  return cropOf(['cropleft', 'croptop', 'cropright', 'cropbottom'].map((name) => {
    const text = (data.attrs[name] ?? '0').trim();
    return text.endsWith('f') ? number(/^[+-]?\d+(\.\d+)?f$/, text) / 65536 : number(/^[+-]?(\d+\.?\d*|\.\d+)$/, text);
  }));
}

// Lado da foto como gravada que aparece à esquerda, em cima, à direita e embaixo em cada orientação do EXIF.
const STORED_SIDES = { 1: 'ltrb', 2: 'rtlb', 3: 'rblt', 4: 'lbrt', 5: 'tlbr', 6: 'bltr', 7: 'brtl', 8: 'trbl' };

// O recorte visto numa orientação, nos lados da foto como gravada.
function storedCrop(crop, orientation) {
  return Object.fromEntries(SIDES.map((side, i) => [STORED_SIDES[orientation][i], crop[side]]));
}

const SAME_SHAPE = Math.log(1.03);

/**
 * Orientação em que a foto recortada aparece: a do EXIF, 1 (como gravada) ou null, quando o arquivo não diz.
 * As frações valem na posição em que o Word mostrou a foto, e errar a posição mostraria a parte cortada: a caixa só
 * decide se combina com uma posição e não com a outra.
 * @param {number} orientation a do EXIF, de 1 a 8
 * @param {{width: number, height: number}} photo tamanho da foto como está gravada
 * @param {{l: number, t: number, r: number, b: number, turned?: boolean}} crop turned: girada também no Word
 * @param {{w: number, h: number}} box
 */
export function croppedOrientation(orientation, photo, crop, box) {
  if (orientation === 1) return 1;
  if (orientation >= 5 && !crop.turned) {
    const cut = Math.log((1 - crop.l - crop.r) / (1 - crop.t - crop.b));
    const stored = Math.log(photo.width / photo.height);
    const shape = Math.log(box.w / box.h);
    const asStored = Math.abs(shape - cut - stored) <= SAME_SHAPE;
    const asExif = Math.abs(shape - cut + stored) <= SAME_SHAPE;
    if (asStored !== asExif) return asStored ? 1 : orientation;
  }
  const turned = storedCrop(crop, orientation);
  return SIDES.every((side) => turned[side] === crop[side]) ? orientationInBox(orientation, photo, box) : null;
}

/**
 * O pedaço da imagem que aparece, em pixels da imagem como gravada, e a moldura em volta dele (a sobra do recorte
 * negativo). Pixel que o corte divide sai: arredonda para dentro.
 * @returns {{x: number, y: number, w: number, h: number, frame: {left: number, top: number, width: number, height: number}} | null}
 *   null: não sobra pixel nenhum
 */
export function cropRegion({ width, height }, crop, orientation = 1) {
  const { l, t, r, b } = storedCrop(crop, orientation);
  const EXACT = 1e-6; // erro de conta; a menor fração que o Word grava dá muito mais que isso
  const axis = (size, start, end) => {
    const from = Math.max(0, Math.ceil(start * size - EXACT));
    const to = Math.min(size, Math.floor((1 - end) * size + EXACT));
    const before = Math.max(0, -start) * size;
    return { from, length: to - from, before, total: before + (to - from) + Math.max(0, -end) * size };
  };
  const across = axis(width, l, r);
  const down = axis(height, t, b);
  if (across.length < 1 || down.length < 1) return null;
  return {
    x: across.from, y: down.from, w: across.length, h: down.length,
    frame: { left: across.before, top: down.before, width: across.total, height: down.total },
  };
}

/**
 * PNG ou WebP com orientação no EXIF: uns navegadores giram, outros não, e não há como saber o que o Word mostrou.
 * @param {Uint8Array} bytes
 */
export function hasOrientation(bytes, type) {
  const png = type === 'image/png';
  if (!png && type !== 'image/webp') return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (at, size) => String.fromCharCode(...bytes.subarray(at, at + size));
  for (let i = png ? 8 : 12; i + 8 <= bytes.length;) {
    const size = view.getUint32(png ? i : i + 4, !png);
    const end = Math.min(bytes.length, i + 8 + size);
    if (text(png ? i + 4 : i, 4) === (png ? 'eXIf' : 'EXIF')) {
      const tiff = i + 8 + (text(i + 8, 6) === 'Exif\0\0' ? 6 : 0);
      const found = orientationOffset(view, tiff, end);
      const value = found ? view.getUint16(found.offset, found.little) : 1;
      if (value >= 2 && value <= 8) return true;
    }
    i += png ? size + 12 : size + 8 + (size & 1);
  }
  return false;
}
