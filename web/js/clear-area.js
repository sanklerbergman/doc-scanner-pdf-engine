// Tira dos pixels de uma imagem, no tamanho original dela, as áreas que as tarjas e as edições escondem, com uma margem em
// volta. Serve para a foto, a página de PDF que vira imagem, a imagem do Word e a posta no Editar: não olha o tipo do arquivo.
// Quem chama reduz, recorta e filtra depois, e pinta a tarja ou a edição por último.
import { ROTATE, homography } from './geometry.js';

const TILE = 64; // lado do quadro de onde sai a cor do papel, em pixels
const ENOUGH = (TILE * TILE) / 8; // quadro com menos pontos à vista que isto usa a cor dos vizinhos
const INK = 0.12; // diferença do papel, em parte da claridade dele, que conta como algo escrito
const LEAST_INK = 20; // e a menor, de 0 a 255: no papel escuro
const LEAST_POINTS = 8; // com menos pontos que isto, é ruído da foto
const FAR = 65535;
const DRAWN = 65534; // fora da área escondida, mas embaixo do que se pinta
const THIN = 65533; // sai sem margem
const OUT = 65532; // fora das imagens: não muda nem dá cor
const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
const clamp = (v, max) => Math.min(max, Math.max(0, v));

/**
 * Da página como aparece (de 0 a 1) aos pixels da imagem original.
 * @param {{width: number, height: number}} source
 * @param {{rotation?: number, quad?: number[][] | null}} [view] o recorte, de 0 a 1 na imagem, e o giro feito depois dele
 * @returns {(point: number[]) => number[]}
 */
export function sourceMap({ width, height }, { rotation = 0, quad = null } = {}) {
  const back = ROTATE[(360 - (rotation % 360)) % 360];
  if (!quad) return (point) => { const [u, v] = back(point); return [u * width, v * height]; };
  const [a, b, c, d, e, f, g, h] = homography(quad.map(([x, y]) => [x * width, y * height]), 1, 1);
  return (point) => {
    const [u, v] = back(point);
    const w = g * u + h * v + 1;
    return [(a * u + b * v + c) / w, (d * u + e * v + f) / w];
  };
}

/** A tarja como é pintada: arredondada para fora nos pixels da imagem que sai, de 0 a 1. */
export function paintedRect(rect, out) {
  return {
    ...rect,
    x0: Math.floor(rect.x0 * out.width) / out.width, y0: Math.floor(rect.y0 * out.height) / out.height,
    x1: Math.ceil(rect.x1 * out.width) / out.width, y1: Math.ceil(rect.y1 * out.height) / out.height,
  };
}

/** Os quatro cantos de um retângulo da página, em pixels da imagem original. */
export const rectQuad = ({ x0, y0, x1, y1 }, map) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(map);

/**
 * A tarja que cobre a margem também, sem passar dela, de 0 a 1 na página.
 * @param {(point: number[]) => number[]} map da página aos pixels da imagem original
 * @param {number} margin em pixels da imagem original
 */
export function grownRect(rect, map, margin) {
  const { x0, y0, x1, y1 } = rect;
  const TINY = 1e-4;
  let [across, down] = [0, 0]; // pixels da original por página inteira, no pior canto
  for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
    const at = map([x, y]);
    const [h, v] = [map([x + TINY, y]), map([x, y + TINY])];
    across = Math.max(across, Math.hypot(h[0] - at[0], h[1] - at[1]) / TINY);
    down = Math.max(down, Math.hypot(v[0] - at[0], v[1] - at[1]) / TINY);
  }
  const [u, v] = [margin / across, margin / down];
  return { ...rect, x0: Math.max(0, x0 - u), y0: Math.max(0, y0 - v), x1: Math.min(1, x1 + u), y1: Math.min(1, y1 + v) };
}

/**
 * Apaga as áreas e a margem delas. O que sai leva a cor do papel, tirada só do que fica à vista além da margem.
 * @param {{canvas: {width: number, height: number}, getImageData: Function, putImageData: Function}} ctx a imagem no
 *   tamanho original
 * @param {Array<{quads?: number[][][], shown?: number[][][], lines?: number[][][]}>} parts os cantos, em pixels da imagem.
 *   quads: as áreas com margem; shown: o que será pintado e pode passar dela; lines: o que sai sem margem
 * @param {number} margin em pixels
 * @param {number[][] | null} [within] só dentro destas caixas ([x0, y0, x1, y1], em pixels)
 * @returns {{written: boolean}} written: fora das áreas, saiu algo escrito
 */
export function clearAreas(ctx, parts, margin, within = null) {
  const { width, height } = ctx.canvas;
  const reach = Math.ceil(margin);
  if (!(reach >= 0 && reach < OUT)) throw new Error('Margem inválida');
  let written = false;
  for (const { box, list } of groups(parts, reach + TILE, width, height)) {
    if (clearGroup(ctx, box, list, reach, within)) written = true;
  }
  return { written };
}

// As áreas cujas voltas se encontram vão juntas: uma não dá cor à outra.
function groups(parts, around, width, height) {
  let out = [];
  for (const part of parts) {
    const [xs, ys] = [[], []];
    for (const quad of [...(part.quads ?? []), ...(part.shown ?? []), ...(part.lines ?? [])]) for (const [x, y] of quad) { xs.push(x); ys.push(y); }
    if (!xs.length) continue;
    if (![...xs, ...ys].every(Number.isFinite)) throw new Error('Área inválida');
    const [least, most] = [(list) => list.reduce((a, b) => Math.min(a, b)), (list) => list.reduce((a, b) => Math.max(a, b))];
    let box = {
      x0: clamp(Math.floor(least(xs)) - around, width), y0: clamp(Math.floor(least(ys)) - around, height),
      x1: clamp(Math.ceil(most(xs)) + around, width), y1: clamp(Math.ceil(most(ys)) + around, height),
    };
    if (box.x1 <= box.x0 || box.y1 <= box.y0) continue;
    let list = [part];
    for (let found = true; found;) { // a caixa que cresceu pode alcançar outra
      found = false;
      out = out.filter((other) => {
        const o = other.box;
        if (o.x0 >= box.x1 || box.x0 >= o.x1 || o.y0 >= box.y1 || box.y0 >= o.y1) return true;
        box = { x0: Math.min(o.x0, box.x0), y0: Math.min(o.y0, box.y0), x1: Math.max(o.x1, box.x1), y1: Math.max(o.y1, box.y1) };
        list = [...other.list, ...list];
        found = true;
        return false;
      });
    }
    out.push({ box, list });
  }
  return out;
}

function clearGroup(ctx, box, parts, reach, within) {
  const [width, height] = [box.x1 - box.x0, box.y1 - box.y0];
  const far = new Uint16Array(width * height).fill(FAR); // a distância de cada ponto à área mais perto
  const mark = (quads, value) => { for (const quad of quads ?? []) markQuad(far, width, height, box, quad, value); };
  for (const { quads } of parts) mark(quads, () => 0);
  spread(far, width, height);
  for (const { lines } of parts) mark(lines, (old) => (old > reach ? THIN : old));
  for (const { shown } of parts) mark(shown, (old) => (old > reach ? DRAWN : old));
  if (within) keepWithin(far, box, width, height, within);

  const paper = paperOf(ctx, far, box, width, height, reach);
  const tone = [0, 0, 0, 0];
  let written = 0;
  for (let top = 0; top < height; top += TILE) { // em faixas: a imagem não vem inteira para a memória
    const high = Math.min(TILE, height - top);
    const start = top * width;
    if (!far.subarray(start, start + high * width).some((d) => goes(d, reach))) continue;
    const image = ctx.getImageData(box.x0, box.y0 + top, width, high);
    const { data } = image;
    for (let y = 0, i = start, p = 0; y < high; y++) {
      for (let x = 0; x < width; x++, i++, p += 4) {
        const d = far[i];
        if (!goes(d, reach)) continue;
        paper(x, top + y, tone);
        if (d && d !== THIN && data[p + 3] > 127 && (tone[3] < 128 || inked(data, p, tone))) written++;
        for (let k = 0; k < 4; k++) data[p + k] = tone[k];
      }
    }
    ctx.putImageData(image, box.x0, box.y0 + top);
  }
  return written >= LEAST_POINTS;
}

const goes = (d, reach) => d <= reach || d === DRAWN || d === THIN;

// O ponto difere do papel o bastante para ser parte de algo escrito, também em outra cor de mesma claridade.
function inked(data, p, tone) {
  const least = Math.max(LEAST_INK, INK * luma(tone[0], tone[1], tone[2]));
  return Math.abs(data[p] - tone[0]) > least || Math.abs(data[p + 1] - tone[1]) > least || Math.abs(data[p + 2] - tone[2]) > least;
}

// Fora destas caixas, nada muda.
function keepWithin(far, box, width, height, within) {
  const seen = new Uint8Array(width * height);
  for (const [x0, y0, x1, y1] of within) {
    const [from, to] = [clamp(x0 - box.x0, width), clamp(x1 - box.x0, width)];
    for (let y = clamp(y0 - box.y0, height); y < clamp(y1 - box.y0, height); y++) seen.fill(1, y * width + from, y * width + to);
  }
  for (let i = 0; i < far.length; i++) if (!seen[i]) far[i] = OUT;
}

// Todo ponto em que a área encosta, mesmo em parte. quad: convexo.
function markQuad(far, width, height, box, quad, value) {
  const points = quad.map(([x, y]) => [x - box.x0, y - box.y0]);
  const ys = points.map(([, y]) => y);
  const last = Math.min(height, Math.ceil(Math.max(...ys) - 1e-6));
  for (let y = Math.max(0, Math.floor(Math.min(...ys) + 1e-6)); y < last; y++) {
    let [from, to] = [Infinity, -Infinity];
    const add = (x) => { from = Math.min(from, x); to = Math.max(to, x); };
    points.forEach(([ax, ay], i) => {
      const [bx, by] = points[(i + 1) % points.length];
      if (ay >= y && ay <= y + 1) add(ax);
      for (const line of [y, y + 1]) if ((ay < line) !== (by < line)) add(ax + ((line - ay) / (by - ay)) * (bx - ax));
    });
    const end = Math.min(width, Math.ceil(to - 1e-6));
    for (let x = Math.max(0, Math.floor(from + 1e-6)); x < end; x++) far[y * width + x] = value(far[y * width + x]);
  }
}

// De 0 nas áreas à distância de cada ponto, contando a diagonal como um passo. O que não chega a ter distância fica como veio.
export function spread(far, width, height) {
  const last = width - 1;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (far[i] < 2) continue;
      let least = x ? far[i - 1] : FAR;
      if (y) {
        if (far[i - width] < least) least = far[i - width];
        if (x && far[i - width - 1] < least) least = far[i - width - 1];
        if (x < last && far[i - width + 1] < least) least = far[i - width + 1];
      }
      if (least + 1 < far[i]) far[i] = least + 1;
    }
  }
  for (let y = height - 1, i = far.length - 1; y >= 0; y--) {
    for (let x = last; x >= 0; x--, i--) {
      if (far[i] < 2) continue;
      let least = x < last ? far[i + 1] : FAR;
      if (y < height - 1) {
        if (far[i + width] < least) least = far[i + width];
        if (x && far[i + width - 1] < least) least = far[i + width - 1];
        if (x < last && far[i + width + 1] < least) least = far[i + width + 1];
      }
      if (least + 1 < far[i]) far[i] = least + 1;
    }
  }
}

// A cor do papel em cada ponto: a do meio (mediana) entre os pontos à vista de cada quadro, sem degrau de um quadro ao outro.
function paperOf(ctx, far, box, width, height, reach) {
  const [columns, rows] = [Math.ceil(width / TILE), Math.ceil(height / TILE)];
  const colors = new Float32Array(columns * rows * 4);
  const count = new Uint32Array(columns * rows);
  const levels = new Uint32Array(columns * 4 * 256);
  const inked = new Uint32Array(columns); // os que não são transparentes
  for (let row = 0; row < rows; row++) {
    const top = row * TILE;
    const high = Math.min(TILE, height - top);
    const { data } = ctx.getImageData(box.x0, box.y0 + top, width, high);
    levels.fill(0);
    inked.fill(0);
    for (let y = 0, i = top * width, p = 0; y < high; y++) {
      for (let x = 0; x < width; x++, i++, p += 4) {
        if (far[i] === OUT || goes(far[i], reach)) continue;
        const column = Math.floor(x / TILE);
        const at = column * 1024;
        count[row * columns + column]++;
        levels[at + 768 + data[p + 3]]++;
        if (!data[p + 3]) continue;
        inked[column]++;
        for (let k = 0; k < 3; k++) levels[at + k * 256 + data[p + k]]++;
      }
    }
    for (let column = 0; column < columns; column++) {
      for (let k = 0; k < 4; k++) {
        const half = (k < 3 ? inked[column] : count[row * columns + column]) / 2;
        let [level, sum] = [0, levels[column * 1024 + k * 256]];
        while (sum < half && level < 255) sum += levels[column * 1024 + k * 256 + ++level];
        colors[(row * columns + column) * 4 + k] = level;
      }
    }
  }
  const least = count.some((n) => n >= ENOUGH) ? ENOUGH : 1;
  let known = Uint8Array.from(count, (n) => (n >= least ? 1 : 0));
  if (!known.includes(1)) { // nada à vista: branco
    colors.fill(255);
    known.fill(1);
  }
  while (known.includes(0)) {
    const next = known.slice();
    for (let tile = 0; tile < known.length; tile++) {
      if (known[tile]) continue;
      const sum = [0, 0, 0, 0];
      let n = 0;
      for (let j = Math.max(0, Math.floor(tile / columns) - 1); j <= Math.min(rows - 1, Math.floor(tile / columns) + 1); j++) {
        for (let i = Math.max(0, (tile % columns) - 1); i <= Math.min(columns - 1, (tile % columns) + 1); i++) {
          if (!known[j * columns + i]) continue;
          n++;
          for (let k = 0; k < 4; k++) sum[k] += colors[(j * columns + i) * 4 + k];
        }
      }
      if (!n) continue;
      next[tile] = 1;
      for (let k = 0; k < 4; k++) colors[tile * 4 + k] = sum[k] / n;
    }
    known = next;
  }
  return (x, y, out) => {
    const [u, v] = [clamp((x + 0.5) / TILE - 0.5, columns - 1), clamp((y + 0.5) / TILE - 0.5, rows - 1)];
    const [a, b] = [Math.floor(u), Math.floor(v)];
    const [c, d] = [Math.min(columns - 1, a + 1), Math.min(rows - 1, b + 1)];
    const [s, t] = [u - a, v - b];
    for (let k = 0; k < 4; k++) {
      const top = colors[(b * columns + a) * 4 + k] * (1 - s) + colors[(b * columns + c) * 4 + k] * s;
      const low = colors[(d * columns + a) * 4 + k] * (1 - s) + colors[(d * columns + c) * 4 + k] * s;
      out[k] = top * (1 - t) + low * t;
    }
  };
}
