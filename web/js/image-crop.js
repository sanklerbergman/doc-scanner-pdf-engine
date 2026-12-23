// O que o Word faz com a imagem sem mexer no arquivo dela: o recorte (#60) e, no fim, o giro e o espelhamento (#63).
// Aqui se lê o que o .docx diz e se acha o pedaço que aparece. Só contas, sem navegador: quem corta e vira os pixels é
// o document.js. Na dúvida, a resposta é "não sei" e a imagem fica de fora: a parte
// cortada costuma ser justamente o que a pessoa não queria mostrar.
// Um recorte é {l, t, r, b}: quanto sai de cada lado, em fração da imagem como ela aparece no Word. Negativo é sobra.
import { elements } from './xml.js';
import { orientationInBox, orientationOffset, turnOrientation } from './jpeg-clean.js';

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
 * @param {{l: number, t: number, r: number, b: number, unsure?: boolean}} crop unsure: a caixa não serve de sinal
 * @param {{w: number, h: number}} box a caixa sem o giro do Word, que entra depois
 */
export function croppedOrientation(orientation, photo, crop, box) {
  if (orientation === 1) return 1;
  if (orientation >= 5 && !crop.unsure) {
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

// ---------- Giro e espelhamento ----------
// O resultado é uma das 8 orientações do EXIF (1: nada a fazer), aplicada depois da posição da foto e do recorte.

const NEAR = 0.5; // graus até o múltiplo de 90; o Word grava o giro feito com o mouse com pequenas sobras

// Graus no sentido horário → múltiplo de 90 (0 a 270). Outro ângulo não é seguido: a imagem sai sem ele.
function quarterTurn(degrees) {
  const rest = degrees % 360; // número grande demais vira NaN: sem giro
  const nearest = Math.round(rest / 90) * 90;
  return Math.abs(rest - nearest) <= NEAR + 1e-9 ? (nearest + 360) % 360 : 0;
}

/**
 * Formato atual, no a:xfrm: rot em 60000 avos de grau. O Word espelha e depois gira.
 * @param {{attrs: Record<string, string>} | undefined} xfrm
 * @returns {number} orientação, de 1 a 8
 */
export function pictureTurn(xfrm) {
  const { rot = '0', flipH, flipV } = xfrm?.attrs ?? {};
  const on = (value) => /^\s*(1|true)\s*$/.test(value ?? '');
  return turnOrientation(quarterTurn(/^\s*[+-]?\d+\s*$/.test(rot) ? Number(rot) / 60000 : 0), on(flipH), on(flipV));
}

/**
 * Formato antigo (VML), no style da forma: rotation em graus ("90") ou em partes de 65536 ("5898240fd"), e flip com
 * x, y ou os dois. Aqui a ordem é a outra: gira e depois espelha ("flip the rotated shape", W3C NOTE-VML). Os
 * arquivos salvos pelo Word confirmam: rot="5400000" flipH="1" sai na cópia em VML como "rotation:-90;flip:x".
 * Imagem solta (position:absolute) entra na linha do texto, e girada 90 ou 270 graus ocuparia outra altura: sai sem
 * esse giro. O de 180 e o espelho não mudam a caixa e valem.
 * @param {string} [style]
 * @returns {number} orientação, de 1 a 8
 */
export function vmlTurn(style = '') {
  const read = (name) => new RegExp(`(?:^|;)\\s*${name}\\s*:([^;]*)`, 'i').exec(style)?.[1].trim().toLowerCase() ?? '';
  const [, value, unit] = /^([+-]?(?:\d+\.?\d*|\.\d+))(fd|deg)?$/.exec(read('rotation')) ?? [null, 0];
  const turn = quarterTurn(unit === 'fd' ? value / 65536 : Number(value));
  const degrees = read('position') === 'absolute' && turn % 180 ? 0 : turn;
  const flip = /^(x|y|x\s*y|y\s*x)$/.exec(read('flip'))?.[0] ?? '';
  const [flipH, flipV] = [flip.includes('x'), flip.includes('y')];
  // Girar e depois espelhar num eixo é o mesmo que espelhar e girar para o outro lado.
  return turnOrientation(flipH === flipV ? degrees : -degrees, flipH, flipV);
}

/**
 * A imagem na página: a caixa já na posição final e, se ela vira, o que falta para virar os pixels.
 * O a:ext do a:xfrm é o tamanho sem giro. O Word grava o mesmo no wp:extent; se ele já vier trocado para o giro de 90
 * ou 270 graus, não troca de novo. Diferente por outro motivo, vale o wp:extent.
 * @param {number} orientation a do giro, de 1 a 8
 * @param {{width: number, height: number}} extent
 * @param {{width: number, height: number}} [own] a:ext
 * @returns {{width: number, height: number, turn?: {orientation: number, w: number, h: number}}} w e h: sem giro
 */
export function turnedBox(orientation, extent, own) {
  const { width, height } = extent;
  if (orientation === 1) return { width, height };
  if (orientation < 5) return { width, height, turn: { orientation, w: width, h: height } };
  const same = (a, b) => Math.abs(a - b) <= 0.01 * b;
  const swapped = own && same(own.width, height) && same(own.height, width) && !(same(own.width, width) && same(own.height, height));
  return swapped
    ? { width, height, turn: { orientation, w: height, h: width } }
    : { width: height, height: width, turn: { orientation, w: width, h: height } };
}

/**
 * A caixa de uma imagem recortada deixa dúvida sobre a posição da foto? Sim, se não tiver a proporção do a:ext, o
 * tamanho sem giro: há programas que gravam no wp:extent a caixa já girada, e tomá-la pela caixa sem giro escolheria a
 * posição errada e mostraria a parte cortada. Sem a:ext, só há dúvida quando a imagem está girada (em qualquer ângulo).
 * @param {{attrs: Record<string, string>} | undefined} xfrm
 * @param {{width: number, height: number}} own a:ext
 * @param {{width: number, height: number, turn?: {w: number, h: number}}} box a de turnedBox
 */
export function boxIsUnsure(xfrm, own, box) {
  if (!(own.width > 0 && own.height > 0)) return Number(xfrm?.attrs.rot ?? 0) !== 0;
  const { w, h } = box.turn ?? { w: box.width, h: box.height };
  return Math.abs(Math.log(own.width / own.height) - Math.log(w / h)) > SAME_SHAPE;
}
