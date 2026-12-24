// O que as edições taparam numa página (#54): o PDF gerado não guarda nada que a pessoa tapou, com qualquer ferramenta.
// Este módulo é o único que decide isso, e quem usa a resposta (avisos, prévia, geração, OCR, "Copiar texto" e a
// conferência) recebe a mesma.
//
// Vale o resultado na página. Cada edição é desenhada sozinha sobre branco e sobre preto: a diferença entre os dois é o
// quanto ela deixa passar em cada ponto, e o que passa por várias é o produto delas. Ponto em que passa BLIND ou menos é
// ponto cego. O conteúdo é o que se vê no desenho da página (tinta: letra, desenho, foto), menos linha de preencher,
// linha de moldura e fundo liso; e as letras do texto que não se vê (o de um OCR anterior), pela caixa delas. Tapou
// quando, numa janela do tamanho de uma letra, a maior parte é ponto cego e a maior parte da tinta ficou nela: um traço
// fino que cruza o nome não chega lá, e a imagem que pega um dígito só chega. O texto do Editar quase não tem ponto
// cego (a letra é fina), então ele tem regra própria: letra em cima de tinta já é tapar.
// O que vem embaixo é a página e, também, cada edição e cada texto de tarja feitos antes (na ordem da #52).
//
// Sem DOM além do canvas, que chega por make (os testes usam um de mentira).
import { stackLayers, redactEdits, paintEdits, coversOf } from './edits.js';
import { redactionColor } from './redact.js';
import { replacementEdits } from './edit-text.js';
import { underCover } from './edit-media.js';
import { textWidth } from './fonts.js';

// ---------- Limites ----------
// Medidas em pontos (1/72 pol.). Calibrados com os exemplos do contrato dos dois lados (test/covered.test.js).
const SCALE = 2; // pixels por ponto do desenho que é medido
const MAX_PIXELS = 8e6; // página enorme (cartaz): menos pixels por ponto
const MIN_SCALE = 1.4; // com menos que isto a letra pequena some na medida: não dá para dizer que nada foi tapado
const TILE = 800; // lado, em pixels, do pedaço medido de cada vez: a memória não cresce com a página
const ROOM = 32; // folga do pedaço, em pontos: a letra, a linha e o código de barras que só entram em parte
const BLIND = 0.35; // passa isto ou menos: não dá para ver o que está embaixo. O marca-texto e a marca d'água passam 0,7
const EDGE = 20; // diferença de cor (0 a 255) que já é tinta: mais que o ruído do JPEG, menos que um cinza claro
const SOFT = 24; // o mesmo, em 4 pontos: degradê e foto desfocada
const SPAN = 30; // só em foto e página escaneada: a cor que muda isto aos poucos sob a edição, de uma ponta à outra
const WINDOW = 0.7; // janela, em alturas da letra: numa letra 10, 5 pontos
const [WINDOW_MIN, WINDOW_MAX] = [4, 12];
const PHOTO_WINDOW = 5; // foto e desenho grande não têm letra para medir
const PHOTO_SIDE = 60; // pedaço de tinta maior que isto é foto ou desenho
// O traço médio (2 pontos) cobre 0,4 da janela de uma letra 10; dois terços já não deixam ler.
const COVER = 0.6;
const LOST = 0.6;
const MIN_INK = 0.6; // pontos quadrados de tinta perdida: menos que isto é um pingo
const LINE = 20; // traço reto e fino daqui para cima é linha, e não letra
const LINE_THICK = 3;
const BARS = [5, 30]; // tantas linhas em pé em tantos pontos: é código de barras, não moldura
const TEXT_INK = 1; // pontos quadrados de tinta sob as letras do Editar, numa janela de TEXT_WINDOW
const TEXT_WINDOW = 8;
const LETTER_BLIND = 0.3; // parte da caixa de uma letra que não se vê
const LETTER_TEXT = 0.15;
const OPAQUE = 5; // passa isto ou menos, de 0 a 255: não se vê nada do que está embaixo
const THICK = 4; // janela, em pontos, quase toda cega: ali a edição tapa mesmo, e não é traço fino
const FINE = 4; // quantas vezes maior é o desenho em que as bordas são medidas de novo (borders)
const RIM = 2; // pontos: a beira do que foi tapado, que leva a cor de fora (hideCovered)
const MARGIN = 20; // pixels da imagem como foi gravada: em volta da tarja, o que não dá cor a nada (hideCovered)
// O que cada ponto do desenho medido é para quem tira o que foi tapado (blindOf). SEEN: dá para ver. SHUT: não dá, e nada
// passa. DIM: não dá, mas a edição deixa passar um pouco da cor. SEAM: não dá, na borda suavizada do que é opaco. BESIDE: dá
// para ver, mas está colado ao que não se vê, e em parte embaixo. APART: dá para ver, mas não dá cor a nada, por
// estar sob uma tarja ou nessa margem (hideCovered).
const [SEEN, SHUT, DIM, SEAM, BESIDE, APART] = [0, 1, 2, 3, 4, 5];

// Marcas de leitura não são conteúdo a guardar quando algo as tapa.
const MARKS = new Set(['highlight', 'underline', 'strike', 'rect']);
const PENS = new Set(['image', 'ink', 'arrow', 'check', 'cross', 'underline', 'strike', 'rubric']); // as que entram em rough

const newCanvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
const contextOf = (canvas) => canvas.getContext('2d', { willReadFrequently: true });

/** Lado maior, em pixels, do desenho da página para medir. */
export const measureSide = ({ width, height }) => Math.max(1, Math.round(Math.max(width, height) * Math.min(SCALE, Math.sqrt(MAX_PIXELS / (width * height)))));

// ---------- Camadas ----------

// As edições e o texto das tarjas, de baixo para cima, como paintStack: [{rects, edits}]. No texto de uma tarja, written é
// ela. place: qual é cada uma (a posição na lista de edições; no texto de uma tarja, negativo), e é por ele que se acha
// a que foi tapada. A ordem de criação não serve: as de uma opção de "em todas as páginas" têm a mesma. Nem comparar uma
// com a outra: duas podem ser iguais em tudo.
export function layersOf(edits, rects, page) {
  const cut = (list, hit) => list.flatMap((edit) => (edit.type === 'image' ? [edit] : redactEdits([edit], hit, page)));
  return stackLayers((edits ?? []).map((edit, place) => ({ ...edit, place })), rects, page, {
    over: (list) => list.flatMap((rect) => replacementEdits([rect], page)
      .map((edit) => ({ ...edit, ...(rect.order === undefined ? {} : { order: rect.order }), written: rect, place: -1 - rects.indexOf(rect) }))),
    cut,
  });
}

// ---------- Contas sobre pontos ----------

// Soma acumulada: quantos pontos marcados há num retângulo, em tempo fixo.
function sums(w, h, value) {
  const table = new Int32Array((w + 1) * (h + 1));
  for (let y = 0, p = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++, p++) {
      row += value(p);
      table[(y + 1) * (w + 1) + x + 1] = table[y * (w + 1) + x + 1] + row;
    }
  }
  return (x0, y0, x1, y1) => {
    const [a, b, c, d] = [Math.max(0, x0), Math.max(0, y0), Math.min(w, x1), Math.min(h, y1)];
    if (c <= a || d <= b) return 0;
    return table[d * (w + 1) + c] - table[b * (w + 1) + c] - table[d * (w + 1) + a] + table[b * (w + 1) + a];
  };
}

// Os pontos marcados e os que estão a até r deles (num quadrado).
function dilate(mask, w, h, r) {
  const count = sums(w, h, (p) => (mask[p] ? 1 : 0));
  const out = new Uint8Array(w * h);
  for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) out[p] = count(x - r, y - r, x + r + 1, y + r + 1) ? 1 : 0;
  return out;
}

const apart = (d, p, q) => Math.max(Math.abs(d[p] - d[q]), Math.abs(d[p + 1] - d[q + 1]), Math.abs(d[p + 2] - d[q + 2]));

const WHITE = [255, 255, 255];
const tileSide = (s) => Math.max(4, Math.round(16 * s));

// A cor do fundo de cada quadro de 16 pontos: a mais comum nele, sem contar os pontos de skip.
function backgrounds(d, w, h, s, skip = null) {
  const side = tileSide(s);
  const columns = Math.ceil(w / side);
  const colors = new Uint8Array(columns * Math.ceil(h / side) * 3);
  const count = new Uint32Array(4096);
  for (let ty = 0, tile = 0; ty < h; ty += side) {
    for (let tx = 0; tx < w; tx += side, tile++) {
      count.fill(0);
      let best = 0;
      const each = (visit) => {
        for (let y = ty; y < Math.min(h, ty + side); y++) {
          for (let x = tx; x < Math.min(w, tx + side); x++) {
            if (skip?.[y * w + x]) continue;
            const p = (y * w + x) * 4;
            visit(((d[p] >> 4) << 8) | ((d[p + 1] >> 4) << 4) | (d[p + 2] >> 4), p);
          }
        }
      };
      each((bin) => { if (++count[bin] > count[best]) best = bin; });
      const sum = [0, 0, 0];
      each((bin, p) => { if (bin === best) for (let c = 0; c < 3; c++) sum[c] += d[p + c]; });
      for (let c = 0; c < 3; c++) colors[tile * 3 + c] = count[best] ? Math.round(sum[c] / count[best]) : 255;
    }
  }
  return { colors, at: (x, y) => (Math.floor(y / side) * columns + Math.floor(x / side)) * 3 };
}

// Fora da imagem, a cor do ponto dela mais perto: a borda da imagem contra o fundo de mentira não é desenho nenhum.
function spread(d, w, h, frame) {
  for (let y = 0; y < h; y++) {
    const from = Math.min(frame.y1 - 1, Math.max(frame.y0, y)) * w;
    for (let x = 0; x < w; x++) {
      const p = from + Math.min(frame.x1 - 1, Math.max(frame.x0, x));
      const q = y * w + x;
      if (p !== q) for (let c = 0; c < 4; c++) d[q * 4 + c] = d[p * 4 + c];
    }
  }
}

// Tinta: o que tem outra cor que a do fundo, perto de uma borda (o miolo de um fundo liso não conta), e o degradê.
function inkOf(d, w, h, s, back) {
  const near = Math.max(1, Math.round(s));
  const far = Math.max(2, Math.round(4 * s));
  const edge = new Uint8Array(w * h);
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      if (x + near < w && apart(d, p * 4, (p + near) * 4) >= EDGE) edge[p] = edge[p + near] = 1;
      if (y + near < h && apart(d, p * 4, (p + near * w) * 4) >= EDGE) edge[p] = edge[p + near * w] = 1;
    }
  }
  const close = dilate(edge, w, h, Math.max(1, Math.round(s / 2)));
  const ink = new Uint8Array(w * h);
  const across = new Int32Array(w + 1); // bordas até cada ponto da linha
  const down = new Int32Array(w * (h + 1)); // bordas até cada ponto da coluna
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++) across[x + 1] = across[x] + edge[p + x];
    for (let x = 0; x < w; x++, p++) {
      down[(y + 1) * w + x] = down[y * w + x] + edge[p];
      if (close[p]) {
        const b = back.at(x, y);
        const q = p * 4;
        if (Math.max(Math.abs(d[q] - back.colors[b]), Math.abs(d[q + 1] - back.colors[b + 1]), Math.abs(d[q + 2] - back.colors[b + 2])) >= EDGE) ink[p] = 1;
      }
      if (x >= far && across[x + 1] === across[x - far] && apart(d, p * 4, (p - far) * 4) >= SOFT) ink[p] = 1;
      if (y >= far && down[(y + 1) * w + x] === down[(y - far) * w + x] && apart(d, p * 4, (p - far * w) * 4) >= SOFT) ink[p] = 1;
    }
  }
  return ink;
}

// Tira da tinta as linhas retas, finas e compridas (preencher, moldura, tabela), menos as do código de barras.
function dropLines(ink, w, h, s) {
  const thin = LINE_THICK * s;
  const long = LINE * s;
  // Grossura da tinta em cada ponto, na direção do passo.
  const thickness = (step, count, lines, stride) => {
    const out = new Uint16Array(w * h);
    for (let line = 0; line < lines; line++) {
      for (let i = 0; i < count;) {
        if (!ink[line * stride + i * step]) { i++; continue; }
        let end = i;
        while (end < count && ink[line * stride + end * step]) end++;
        for (let k = i; k < end; k++) out[line * stride + k * step] = Math.min(65535, end - i);
        i = end;
      }
    }
    return out;
  };
  const tall = thickness(w, h, w, 1);
  const wide = thickness(1, w, h, w);
  // Corridas ao longo da linha (com falha de um ponto), em que quase tudo é fino na outra direção.
  const runs = (step, count, lines, stride, thick) => {
    const out = new Uint8Array(w * h);
    for (let line = 0; line < lines; line++) {
      for (let i = 0; i < count;) {
        if (!ink[line * stride + i * step]) { i++; continue; }
        let end = i;
        let slim = 0;
        for (let k = i; k < count && k - end <= 1; k++) {
          const p = line * stride + k * step;
          if (!ink[p]) continue;
          end = k + 1;
          if (thick[p] <= thin) slim++;
        }
        if (end - i >= long && slim >= 0.8 * (end - i)) {
          for (let k = i; k < end; k++) if (thick[line * stride + k * step] <= thin) out[line * stride + k * step] = 1;
        }
        i = end + 1;
      }
    }
    return out;
  };
  const flat = runs(1, w, h, w, tall);
  const upright = runs(w, h, w, 1, wide);
  const [bars, room] = [BARS[0], BARS[1] * s];
  for (let y = 0; y < h; y++) {
    const marks = [];
    for (let x = 0; x < w; x++) if (upright[y * w + x] && !(x && upright[y * w + x - 1])) marks.push(x);
    const code = new Set();
    for (let i = 0; i + bars <= marks.length; i++) if (marks[i + bars - 1] - marks[i] <= room) for (let k = i; k < i + bars; k++) code.add(marks[k]);
    for (const start of code) for (let x = start; x < w && upright[y * w + x]; x++) upright[y * w + x] = 0;
  }
  const out = new Uint8Array(w * h);
  for (let p = 0; p < out.length; p++) out[p] = ink[p] && !flat[p] && !upright[p] ? 1 : 0;
  return out;
}

// Pedaços de tinta ligados: a caixa e a área de cada um. Os da linha pontilhada ou tracejada saem da tinta.
function pieces(ink, w, h, s) {
  const seen = new Int32Array(w * h);
  const stack = [];
  const list = [];
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start] || seen[start]) continue;
    const id = list.length + 1;
    const piece = { id, x0: w, y0: h, x1: 0, y1: 0, area: 0 };
    seen[start] = id;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop();
      const x = p % w;
      const y = (p - x) / w;
      piece.area++;
      if (x < piece.x0) piece.x0 = x;
      if (x >= piece.x1) piece.x1 = x + 1;
      if (y < piece.y0) piece.y0 = y;
      if (y >= piece.y1) piece.y1 = y + 1;
      for (let dy = y ? -1 : 0; dy <= (y < h - 1 ? 1 : 0); dy++) {
        for (let dx = x ? -1 : 0; dx <= (x < w - 1 ? 1 : 0); dx++) {
          const q = p + dy * w + dx;
          if (ink[q] && !seen[q]) {
            seen[q] = id;
            stack.push(q);
          }
        }
      }
    }
    list.push(piece);
  }
  const gone = new Set();
  for (const [a0, a1, b0, b1] of [['x0', 'x1', 'y0', 'y1'], ['y0', 'y1', 'x0', 'x1']]) {
    const small = list.filter((c) => c[b1] - c[b0] <= 2.5 * s && c[a1] - c[a0] <= 10 * s).sort((p, q) => p[b0] + p[b1] - q[b0] - q[b1]);
    for (let i = 0; i < small.length;) {
      let end = i + 1;
      while (end < small.length && small[end][b0] + small[end][b1] - small[end - 1][b0] - small[end - 1][b1] <= s) end++;
      const row = small.slice(i, end).sort((p, q) => p[a0] - q[a0]);
      let chain = [];
      for (const c of [...row, null]) {
        const last = chain.at(-1);
        if (c && (!last || (c[a0] - last[a1] <= 7 * s && Math.abs(c[b0] + c[b1] - last[b0] - last[b1]) <= 2 * s))) {
          chain.push(c);
          continue;
        }
        if (chain.length >= 4) for (const each of chain) gone.add(each.id);
        chain = c ? [c] : [];
      }
      i = end;
    }
  }
  if (gone.size) for (let p = 0; p < ink.length; p++) if (gone.has(seen[p])) ink[p] = 0;
  return list.filter(({ id }) => !gone.has(id));
}

// Lado da janela para um pedaço de tinta, em pontos.
function windowFor({ x0, y0, x1, y1 }, s) {
  const long = Math.max(x1 - x0, y1 - y0) / s;
  const short = Math.min(x1 - x0, y1 - y0) / s;
  if (long > PHOTO_SIDE) return PHOTO_WINDOW;
  const letter = short >= 4 ? Math.min(long, short * 1.4) : long; // letra ligada (manuscrito): vale a altura
  return Math.min(WINDOW_MAX, Math.max(WINDOW_MIN, WINDOW * letter));
}

/**
 * Os pontos de um desenho que foram tapados.
 * @param {Uint8ClampedArray} d RGBA da região
 * @param {{w: number, h: number, s: number, blind: Uint8Array, text: Uint8Array | null, letters?: object[]}} region
 *   blind: pontos cegos; text: a tinta do texto do Editar; letters: caixas das letras, em pixels da região; frame: só
 *   o que está dentro dela é conteúdo
 * @returns {Uint8Array | null} null: nada tapado
 */
function hits(d, { w, h, s, blind, text, letters = [], frame = null, bars = [] }) {
  if (frame) spread(d, w, h, frame);
  // As tarjas da página (bars) ficam fora da conta (#86).
  const barred = bars.length ? new Uint8Array(w * h) : null;
  for (const bar of bars) for (let y = bar.y0; y < bar.y1; y++) barred.fill(1, y * w + bar.x0, y * w + Math.max(bar.x0, bar.x1));
  const back = backgrounds(d, w, h, s, barred);
  const all = inkOf(d, w, h, s, back);
  if (frame) for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) if (x < frame.x0 || x >= frame.x1 || y < frame.y0 || y >= frame.y1) all[p] = 0;
  if (barred) for (let p = 0; p < all.length; p++) if (barred[p]) all[p] = 0;
  const barIn = barred ? sums(w, h, (p) => barred[p]) : () => 0;
  const ink = dropLines(all, w, h, s);
  const list = pieces(ink, w, h, s);
  const blindIn = sums(w, h, (p) => blind[p]);
  const inkIn = sums(w, h, (p) => ink[p]);
  const lostIn = sums(w, h, (p) => (ink[p] && blind[p] ? 1 : 0));
  const inside = new Int32Array((w + 1) * (h + 1)); // janelas em que tapou, como diferenças
  let found = false;
  const mark = (x0, y0, x1, y1) => {
    const [a, b, c, e] = [Math.max(0, x0), Math.max(0, y0), Math.min(w, x1), Math.min(h, y1)];
    if (c <= a || e <= b) return;
    found = true;
    inside[b * (w + 1) + a]++;
    inside[b * (w + 1) + c]--;
    inside[e * (w + 1) + a]--;
    inside[e * (w + 1) + c]++;
  };
  for (const piece of list) {
    if (!lostIn(piece.x0, piece.y0, piece.x1, piece.y1)) continue;
    const side = Math.max(2, Math.round(windowFor(piece, s) * s));
    const step = Math.max(1, Math.floor(side / 6));
    const half = side >> 1;
    for (let y = piece.y0 - half; y + half <= piece.y1; y += step) {
      for (let x = piece.x0 - half; x + half <= piece.x1; x += step) {
        const lost = lostIn(x, y, x + side, y + side);
        if (lost < MIN_INK * s * s || lost < LOST * inkIn(x, y, x + side, y + side)) continue;
        if (blindIn(x, y, x + side, y + side) >= COVER * (side * side - barIn(x, y, x + side, y + side))) mark(x, y, x + side, y + side);
      }
    }
  }
  const out = new Uint8Array(w * h);
  const settle = (allow) => {
    if (!found) return;
    const row = new Int32Array(w + 1);
    for (let y = 0; y < h; y++) {
      let run = 0;
      for (let x = 0; x < w; x++) {
        row[x] += inside[y * (w + 1) + x];
        run += row[x];
        if (run > 0 && allow[y * w + x]) out[y * w + x] = 1;
      }
    }
    inside.fill(0);
  };
  settle(blind);
  let any = found;
  found = false;

  let wide = null;
  if (text) {
    const touch = dilate(text, w, h, Math.max(1, Math.round(s / 2)));
    const under = sums(w, h, (p) => (touch[p] && ink[p] ? 1 : 0));
    wide = dilate(text, w, h, Math.max(1, Math.round(1.5 * s)));
    const side = Math.round(TEXT_WINDOW * s);
    for (let y = -side / 2; y < h; y += side / 4) {
      for (let x = -side / 2; x < w; x += side / 4) {
        const [a, b] = [Math.round(x), Math.round(y)];
        if (under(a, b, a + side, b + side) >= TEXT_INK * s * s) mark(a, b, a + side, b + side);
      }
    }
    settle(wide);
    any ||= found;
  }

  // Letra sem tinta à vista: texto invisível (OCR de outro programa) ou da cor do papel.
  if (letters.length) {
    const seen = sums(w, h, (p) => all[p]);
    const wideIn = wide && sums(w, h, (p) => wide[p]);
    for (const { x0, y0, x1, y1 } of letters) {
      const [a, b, c, e] = [Math.floor(x0), Math.floor(y0), Math.ceil(x1), Math.ceil(y1)];
      const area = (c - a) * (e - b);
      if (seen(a, b, c, e) >= 0.3 * s * s) continue;
      if (blindIn(a, b, c, e) < LETTER_BLIND * area && !(wideIn?.(a, b, c, e) >= LETTER_TEXT * area)) continue;
      any = true;
      for (let y = Math.max(0, b); y < Math.min(h, e); y++) out.fill(1, y * w + Math.max(0, a), y * w + Math.min(w, c));
    }
  }
  return any ? out : null;
}

// ---------- A página ----------

/**
 * O que as edições de uma página taparam.
 * @param {object} options
 * @param {HTMLCanvasElement} options.base a página como aparece, sem as edições nem o texto das tarjas, com as tarjas
 *   pintadas; o lado maior com measureSide pixels
 * @param {{width: number, height: number}} options.page o tamanho dela, em pontos
 * @param {object[]} options.edits as edições (edits.js)
 * @param {object[]} [options.redactions] as tarjas, de 0 a 1 na página como aparece
 * @param {Array<{x0: number, y0: number, x1: number, y1: number}>} [options.letters] a caixa de cada letra do texto da
 *   página, de 0 a 1 (lettersOf)
 * @param {boolean} [options.uncertain] o desenho pode não mostrar tudo (imagem que o leitor não abre): o que uma edição
 *   opaca ou um texto pega vale como tapado
 * @param {boolean} [options.smooth] foto, página escaneada ou Word: a cor que muda aos poucos (SPAN) também é conteúdo. Na
 *   página de PDF com texto, por causa de uma sombra, ela perderia o texto selecionável
 * @param {Array<{x0: number, y0: number, x1: number, y1: number}> | null} [options.always] em foto e Word, onde há foto ou
 *   imagem, de 0 a 1 (#81): ali o que não se vê sai sempre, e a medida do conteúdo só decide o aviso (noticed)
 * @param {boolean} [options.photo] a página é uma foto: o que está sob uma edição grossa conta também para o OCR. Fora dela, a
 *   imagem fica como está sob o texto fino de "em todas as páginas" que não esconde nada dela (spare)
 * @param {(width: number, height: number) => HTMLCanvasElement} [options.make]
 * @param {() => Promise<void>} [options.pause] entre um pedaço e outro da conta: a tela continua respondendo
 * @returns {Promise<Cover | null>} null: nada foi tapado
 *
 * @typedef {object} Cover
 * @property {number} width do desenho medido, em pixels
 * @property {number} height
 * @property {Map<number | null, Patch>} patches o que sai de baixo: null, a página; um número, a edição com esse place
 *   (layersOf)
 * @property {(box: {x0: number, y0: number, x1: number, y1: number}) => number} share a parte da página tapada numa
 *   caixa (de 0 a 1 nela), de 0 a 1
 * @property {(key: number | null, box: {x0: number, y0: number, x1: number, y1: number}) => number} shareOf o mesmo, só
 *   do que está na chave de patches
 * @property {(box: {x0: number, y0: number, x1: number, y1: number}) => boolean} hides há na caixa algum ponto que não se vê
 * @property {(x: number, y: number) => number} blindAt num ponto do desenho medido: SEEN, SHUT, DIM, SEAM ou BESIDE
 * @property {(box: {x0: number, y0: number, x1: number, y1: number}) => Uint8Array} blindIn o mesmo na caixa inteira: iguais, a
 *   imagem que está nela perde os mesmos pontos
 * @property {(x: number, y: number) => number} thickAt num ponto dele: 1, está sob uma edição grossa ou tinha conteúdo
 * @property {number} scale pixels do desenho medido por ponto da página
 * @property {boolean} noticed o que foi tapado tinha conteúdo: é o que a pessoa ouve no aviso
 * @property {boolean} quiet nada a refazer na página, só pontos de foto ou de imagem que não se veem:
 *   eles saem dos pixels (hideCovered), e as edições seguem como estão
 * @property {Set<number>} rough as imagens e os traços do Editar com conteúdo de foto ou de imagem do Word na beira do que tapam, pela posição
 * @property {Map<number, object>} under imagem do Editar em parte sob outra edição ou uma tarja: o que hideCovered pede para
 *   tirar dela esses pontos (hideImages, em page-cover.js), por place
 * @property {object[]} bars as tarjas que apagam a página (em under, a imagem), de 0 a 1 na página: o que está sob elas não dá
 *   cor a nada
 * @property {boolean} thick alguma parte da página está sob uma edição grossa ou tinha conteúdo
 *
 * @typedef {{x: number, y: number, picture: (wipe: boolean) => HTMLCanvasElement}} Patch em pixels do desenho medido.
 *   picture: a cor do fundo nos pontos cegos e, com wipe, também no que o texto do Editar tapou (para o OCR)
 */
export async function findCovered({ base, page, edits, redactions = [], letters = [], uncertain = false, smooth = false, always = null, photo = false, make = newCanvas, pause = async () => {} }) {
  if (!edits?.length) return null;
  const [w, h] = [base.width, base.height];
  const s = w / page.width;
  const steps = layersOf(edits, redactions, page).flatMap((layer) => layer.edits).filter((edit) => edit.type !== 'watermark');
  if (!steps.length) return null;
  const small = s < Math.min(SCALE, MIN_SCALE);
  const clear = new Uint8Array(w * h).fill(255); // o quanto passa pelas edições de cima
  const text = new Uint8Array(w * h);
  const found = new Map();
  const under = new Map();
  const cut = new Uint8Array(w * h); // pontos em que só uma parte não se vê (borders)
  const plates = []; // a caixa de cada imagem do Editar de cima, em pontos do desenho (blindOf)
  let noticed = false;
  let loud = false;
  const light = (edit) => edit.everyPage && edit.type === 'text';
  const firm = always && !photo && steps.some(light) ? new Uint8Array(w * h).fill(255) : null; // o clear sem o texto delas
  // Página de PDF com tarja: o clear da medida da própria página (#86).
  const bare = !always && redactions.length ? new Uint8Array(w * h).fill(255) : null;
  const spot = (box) => ({ x0: Math.max(0, Math.floor(box.x0 * w)), y0: Math.max(0, Math.floor(box.y0 * h)), x1: Math.min(w, Math.ceil(box.x1 * w)), y1: Math.min(h, Math.ceil(box.y1 * h)) });
  const dim = (p) => clear[p] <= BLIND * 255;
  const covers = (p) => dim(p) || text[p] > 0;
  const partly = (p) => covers(p) || cut[p] > 0;

  // Um desenho embaixo do que já está em clear e text, um pedaço por vez: read(area) devolve os pixels do pedaço.
  const check = async (key, read, limit, { boxes = [], frame = null, bars = [] } = {}) => {
    const region = around(boundsOf(limit, w, frame ? partly : covers), always || frame ? 1 : 0, w, h);
    if (!region) return;
    const [gw, gh] = [region.x1 - region.x0, region.y1 - region.y0];
    const room = Math.round(ROOM * s);
    const own = frame && !always; // imagem do Editar em página de PDF: aqui, só o texto por cima dela (#86)
    let hit = null;
    for (let ty = region.y0; ty < region.y1; ty += TILE) {
      for (let tx = region.x0; tx < region.x1; tx += TILE) {
        const core = boundsOf({ x0: tx, y0: ty, x1: Math.min(region.x1, tx + TILE), y1: Math.min(region.y1, ty + TILE) }, w, covers);
        if (!core) continue;
        const area = { x0: Math.max(0, core.x0 - room), y0: Math.max(0, core.y0 - room), x1: Math.min(w, core.x1 + room), y1: Math.min(h, core.y1 + room) };
        const [rw, rh] = [area.x1 - area.x0, area.y1 - area.y0];
        const inner = frame && { x0: Math.max(0, frame.x0 - area.x0), y0: Math.max(0, frame.y0 - area.y0), x1: Math.min(rw, frame.x1 - area.x0), y1: Math.min(rh, frame.y1 - area.y0) };
        if (inner && (inner.x1 <= inner.x0 || inner.y1 <= inner.y0)) continue;
        const blind = new Uint8Array(rw * rh);
        const ink = new Uint8Array(rw * rh);
        let written = false;
        for (let y = 0, q = 0; y < rh; y++) {
          for (let p = (y + area.y0) * w + area.x0, x = 0; x < rw; x++, p++, q++) {
            if (clear[p] <= BLIND * 255) blind[q] = 1;
            if (text[p]) ink[q] = written = 1;
          }
        }
        if (own && !written) continue;
        const letters = boxes.map((b) => ({ x0: b.x0 * w - area.x0, y0: b.y0 * h - area.y0, x1: b.x1 * w - area.x0, y1: b.y1 * h - area.y0 }))
          .filter((b) => b.x1 > 0 && b.y1 > 0 && b.x0 < rw && b.y0 < rh);
        const painted = bars.map((b) => ({ x0: Math.max(0, b.x0 - area.x0), y0: Math.max(0, b.y0 - area.y0), x1: Math.min(rw, b.x1 - area.x0), y1: Math.min(rh, b.y1 - area.y0) }));
        for (const pixels of read(area, rw, rh)) {
          const part = hits(pixels, { w: rw, h: rh, s, blind: own ? new Uint8Array(rw * rh) : blind, text: written ? ink : null, letters, frame: inner, bars: painted });
          if (!part) continue;
          for (let y = core.y0; y < core.y1; y++) {
            for (let x = core.x0; x < core.x1; x++) {
              if (!part[(y - area.y0) * rw + x - area.x0]) continue;
              hit ??= new Uint8Array(gw * gh);
              hit[(y - region.y0) * gw + x - region.x0] = 1;
            }
          }
        }
        await pause();
      }
    }
    // Mesmo com outra coisa tapada ali: a medida de uma edição não pode mudar com as que entram ao lado (keepWords).
    if (smooth && (key === null || (frame && always))) {
      const more = gradual(read, { region, frame, w, h, s, clear });
      if (hit && more) more.forEach((v, q) => { if (v) hit[q] = 1; });
      else hit ??= more;
    }
    if (!hit && key === null && (uncertain || small)) {
      // A medida pode não ter visto tudo: vale o que está embaixo do que tapa.
      let dark = 0;
      let written = false;
      hit = new Uint8Array(gw * gh);
      for (let y = region.y0, q = 0; y < region.y1; y++) {
        for (let p = y * w + region.x0, x = 0; x < gw; x++, p++, q++) {
          if (!covers(p)) continue;
          hit[q] = 1;
          if (text[p]) written = true;
          else dark++;
        }
      }
      if (!written && dark < 4 * s * s) hit = null;
    }
    if (own) {
      const more = thickOf(region, w, clear, s, frame);
      if (hit && more) more.forEach((v, q) => { if (v) hit[q] = 1; });
      else hit ??= more;
    }
    if (hit) noticed = true;
    // Imagem do Editar: o que não se vê sai dos pixels dela, com ou sem conteúdo reconhecido (#86). Tapada em página de PDF, que
    // vira imagem, ou com texto do Editar em cima, vale a regra das outras edições.
    if (frame && !(hit && (!always || boundsOf(frame, w, (p) => text[p] > 0)))) {
      const outer = around(frame, 1, w, h); // a imagem toca em parte os pontos da borda
      // Na página de PDF, o texto do Editar tem a regra dele (hits).
      if (boundsOf(outer, w, (p) => (always || !text[p]) && (dim(p) || cut[p] > 0))) under.set(key, { ...region, w: gw, h: gh, blind: blindOf(region, w, clear, plates, outer, cut) });
      return;
    }
    if (hit) loud = true;
    // Foto e imagem: sai também o que está sob uma edição grossa sem conteúdo reconhecido (#81).
    if (always && (key === null ? photo : frame)) {
      const more = thickOf(region, w, clear, s, frame ?? spot(always[0]));
      if (hit && more) more.forEach((v, q) => { if (v) hit[q] = 1; });
      else hit ??= more;
    }
    if (hit) found.set(key, { ...region, w: gw, h: gh, hit, blind: blindOf(region, w, clear, plates, null, frame && cut) });
  };

  // Sobre uma imagem do Editar (below), os pontos que uma edição toca só em parte são medidos de novo, num desenho maior.
  const borders = async (edit, box, below) => {
    const side = Math.floor(TILE / FINE);
    for (const area of below) {
      const [x0, y0, x1, y1] = [Math.max(box.x0, area.x0), Math.max(box.y0, area.y0), Math.min(box.x1, area.x1), Math.min(box.y1, area.y1)];
      for (let ty = y0; ty < y1; ty += side) {
        for (let tx = x0; tx < x1; tx += side) {
          const [aw, ah] = [Math.min(side, x1 - tx), Math.min(side, y1 - ty)];
          const doubt = [];
          for (let y = ty; y < ty + ah; y++) {
            for (let x = tx; x < tx + aw; x++) {
              // Ao lado de um ponto cego, ele já sai (blindOf).
              if (clear[y * w + x] < 255 && !cut[y * w + x] && !boundsOf(around({ x0: x, y0: y, x1: x + 1, y1: y + 1 }, 1, w, h), w, dim)) doubt.push([x, y]);
            }
          }
          if (!doubt.length) continue;
          const [white, black] = draw(edit, { x0: tx * FINE, y0: ty * FINE }, aw * FINE, ah * FINE, FINE);
          for (const [x, y] of doubt) {
            for (let k = 0; k < FINE * FINE && !cut[y * w + x]; k++) {
              const q = (((y - ty) * FINE + Math.floor(k / FINE)) * aw * FINE + (x - tx) * FINE + (k % FINE)) * 4;
              if (Math.max(white[q] - black[q], white[q + 1] - black[q + 1], white[q + 2] - black[q + 2]) <= BLIND * 255) cut[y * w + x] = 1;
            }
          }
          await pause();
        }
      }
    }
  };

  // A edição sozinha num pedaço, sobre branco e sobre preto: a letra branca só aparece no segundo. times: quantas vezes maior.
  const draw = (edit, area, aw, ah, times = 1) => {
    const canvas = make(aw, ah);
    const ctx = contextOf(canvas);
    const both = ['#ffffff', '#000000'].map((color) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, aw, ah);
      paintEdits(ctx, [edit], page, { x: -area.x0, y: -area.y0, width: w * times, height: h * times, soft: true });
      return ctx.getImageData(0, 0, aw, ah).data;
    });
    canvas.width = canvas.height = 0;
    return both;
  };

  for (const edit of [...steps].reverse()) {
    const pad = 2 * s;
    const box = {
      x0: Math.max(0, Math.floor(edit.x0 * w - pad)), y0: Math.max(0, Math.floor(edit.y0 * h - pad)),
      x1: Math.min(w, Math.ceil(edit.x1 * w + pad)), y1: Math.min(h, Math.ceil(edit.y1 * h + pad)),
    };
    if (box.x1 <= box.x0 || box.y1 <= box.y0) continue;
    if (!MARKS.has(edit.type)) {
      const frame = edit.type === 'image'
        ? { x0: Math.ceil(edit.x0 * w), y0: Math.ceil(edit.y0 * h), x1: Math.floor(edit.x1 * w), y1: Math.floor(edit.y1 * h) } : null;
      await check(edit.place, (...area) => draw(edit, ...area), box, { frame });
    }
    const later = bare && edit.type === 'image' ? coversOf(edit, redactions).map(spot) : [];
    if (edit.type === 'image') plates.push({ x0: Math.floor(edit.x0 * w), y0: Math.floor(edit.y0 * h), x1: Math.ceil(edit.x1 * w), y1: Math.ceil(edit.y1 * h) });
    for (let ty = box.y0; ty < box.y1; ty += TILE) {
      for (let tx = box.x0; tx < box.x1; tx += TILE) {
        const area = { x0: tx, y0: ty, x1: Math.min(box.x1, tx + TILE), y1: Math.min(box.y1, ty + TILE) };
        const aw = area.x1 - area.x0;
        const [white, black] = draw(edit, area, aw, area.y1 - area.y0);
        for (let y = area.y0, q = 0; y < area.y1; y++) {
          for (let p = y * w + area.x0, x = 0; x < aw; x++, p++, q += 4) {
            const pass = Math.max(white[q] - black[q], white[q + 1] - black[q + 1], white[q + 2] - black[q + 2], 0);
            if (pass >= 254) continue;
            clear[p] = (clear[p] * pass) / 255;
            if (bare && !later.some((bar) => x + area.x0 >= bar.x0 && x + area.x0 < bar.x1 && y >= bar.y0 && y < bar.y1)) bare[p] = (bare[p] * pass) / 255;
            if (firm && !light(edit)) firm[p] = (firm[p] * pass) / 255;
            if (edit.type === 'text' && pass < 230) text[p] = 1;
          }
        }
        await pause();
      }
    }
    if (edit.type !== 'text' && edit.type !== 'highlight') await borders(edit, box, steps.slice(0, steps.indexOf(edit)).filter((each) => each.type === 'image').map(spot));
  }
  const ctx = contextOf(base);
  const whole = { x0: 0, y0: 0, x1: w, y1: h };
  if (bare) clear.set(bare);
  await check(null, (area, rw, rh) => [ctx.getImageData(area.x0, area.y0, rw, rh).data], whole, { boxes: letters, bars: bare ? redactions.map(spot) : [] });
  if (firm) {
    spare({ steps: steps.filter(light), areas: always.map(spot), page: found.get(null), clear, firm, text, w, h, s });
    if (found.has(null)) found.get(null).blind = blindOf(found.get(null), w, clear, plates);
  }
  if (!found.size && !under.size && !always?.some((box) => boundsOf(spot(box), w, (p) => clear[p] <= BLIND * 255))) return null;
  // Tapada só uma edição, ou só pontos de foto ou de imagem, a página embaixo sai com os pontos cegos lisos do mesmo jeito.
  if (!found.has(null)) {
    const region = around(boundsOf(whole, w, partly) ?? { x0: 0, y0: 0, x1: 1, y1: 1 }, always ? 1 : 0, w, h);
    const [gw, gh] = [region.x1 - region.x0, region.y1 - region.y0];
    found.set(null, { ...region, w: gw, h: gh, hit: new Uint8Array(gw * gh), blind: blindOf(region, w, clear, plates) });
  }
  found.get(null).back = backdrop(ctx, found.get(null), s);
  const rough = new Set(!always ? [] : steps.filter((edit) => PENS.has(edit.type) && roughRim(ctx, found.get(null), spot(edit), always.map(spot), s)).map((edit) => edit.place));
  // As imagens do Editar, menos a que uma tarja esconde inteira: essa sai do arquivo.
  const pictures = steps.filter((edit) => edit.type === 'image' && !underCover(edit, coversOf(edit, redactions))).map((edit) => edit.place);
  const meets = (edit) => (bar) => bar.x0 < edit.x1 && bar.x1 > edit.x0 && bar.y0 < edit.y1 && bar.y1 > edit.y0;
  return coverOf(found, { w, h, s, make, noticed, loud, under, pictures, rough, barsOf: (key) => (key === null ? redactions : coversOf(edits[key], redactions).filter(meets(edits[key]))) });
}

// Se há conteúdo de foto ou de imagem do Word (areas) na beira do que uma edição tapa, dentro da caixa dela.
function roughRim(ctx, { x0, y0, w: gw, h: gh, blind }, box, areas, s) {
  let count = 0;
  for (const area of areas) {
    const [a, b, c, d] = [Math.max(x0, box.x0, area.x0 + 1), Math.max(y0, box.y0, area.y0 + 1), Math.min(x0 + gw, box.x1, area.x1 - 1), Math.min(y0 + gh, box.y1, area.y1 - 1)];
    if (c <= a || d <= b) continue;
    const back = backdrop(ctx, { x0: a, y0: b, w: c - a, h: d - b }, s); // só com os pontos da foto ou da imagem: a folha em volta tem outra cor
    for (let top = b; top < d; top += TILE) {
      const { data } = ctx.getImageData(a, top, c - a, Math.min(TILE, d - top));
      for (let y = top, q = 0; y < Math.min(d, top + TILE); y++) for (let x = a; x < c; x++, q += 4) {
        if (blind[(y - y0) * gw + x - x0] !== BESIDE) continue;
        const [colors, k] = back(x - a, y - b);
        if (Math.max(Math.abs(data[q] - colors[k]), Math.abs(data[q + 1] - colors[k + 1]), Math.abs(data[q + 2] - colors[k + 2])) >= EDGE) count++;
      }
    }
  }
  return count >= MIN_INK * s * s;
}

// Numeração, cabeçalho e rodapé em letra fina não escondem a imagem do Word: ela fica como está embaixo deles, e as páginas
// seguem com a mesma. Menos onde a letra cai sobre conteúdo da imagem (page.hit) ou é grossa: ali vale a regra das outras.
function spare({ steps, areas, page, clear, firm, text, w, h, s }) {
  const boxes = steps.map((edit) => ({ x0: Math.max(0, Math.floor(edit.x0 * w - 2 * s)), y0: Math.max(0, Math.floor(edit.y0 * h - 2 * s)), x1: Math.min(w, Math.ceil(edit.x1 * w + 2 * s)), y1: Math.min(h, Math.ceil(edit.y1 * h + 2 * s)) }))
    .filter((box) => box.x1 > box.x0 && box.y1 > box.y0);
  const own = (p) => (clear[p] <= BLIND * 255 || text[p] > 0) && firm[p] > BLIND * 255;
  const onImage = (x, y) => areas.some((area) => x >= area.x0 && x < area.x1 && y >= area.y0 && y < area.y1);
  const hides = (box) => {
    const thick = thickOf(box, w, clear, s);
    for (let y = box.y0, q = 0; y < box.y1; y++) {
      for (let x = box.x0; x < box.x1; x++, q++) {
        if (!own(y * w + x) || !onImage(x, y)) continue;
        if (thick?.[q]) return true;
        if (page && x >= page.x0 && x < page.x1 && y >= page.y0 && y < page.y1 && page.hit[(y - page.y0) * page.w + x - page.x0]) return true;
      }
    }
    return false;
  };
  const kept = boxes.filter(hides);
  for (const box of boxes) {
    if (kept.includes(box)) continue;
    for (let y = box.y0; y < box.y1; y++) {
      for (let x = box.x0; x < box.x1; x++) if (!kept.some((k) => x >= k.x0 && x < k.x1 && y >= k.y0 && y < k.y1)) clear[y * w + x] = firm[y * w + x];
    }
  }
}

// Os pontos cegos sob uma edição grossa: numa janela de THICK pontos, a maior parte é cega. frame: só o que está dentro.
function thickOf({ x0, y0, x1, y1 }, w, clear, s, frame) {
  const side = Math.max(2, Math.round(THICK * s));
  const step = Math.max(1, side >> 1);
  const [gw, gh] = [x1 - x0, y1 - y0];
  const [left, top, right, bottom] = frame ? [frame.x0 - x0, frame.y0 - y0, frame.x1 - x0, frame.y1 - y0] : [0, 0, gw, gh];
  const blind = (x, y) => x >= left && x < right && y >= top && y < bottom && clear[(y0 + y) * w + x0 + x] <= BLIND * 255;
  let out = null;
  for (let ty = 0; ty < gh; ty += TILE) {
    for (let tx = 0; tx < gw; tx += TILE) {
      const [aw, ah] = [Math.min(gw - tx, TILE + side), Math.min(gh - ty, TILE + side)];
      const count = sums(aw, ah, (p) => (blind(tx + (p % aw), ty + Math.floor(p / aw)) ? 1 : 0));
      for (let y = 0; y < ah; y += step) {
        for (let x = 0; x < aw; x += step) {
          if (count(x, y, x + side, y + side) < COVER * side * side) continue;
          out ??= new Uint8Array(gw * gh);
          for (let v = y; v < Math.min(ah, y + side); v++) for (let u = x; u < Math.min(aw, x + side); u++) if (blind(tx + u, ty + v)) out[(ty + v) * gw + tx + u] = 1;
        }
      }
    }
  }
  return out;
}

// A cor que muda aos poucos (foto desfocada, pele, radiografia): cada ponto quase não difere do vizinho, então vale a
// diferença entre as pontas. Quadros de 5 pontos quase todos cegos, cada um com a cor média (o ruído some nela), e, nos
// que se encostam, o mais claro contra o mais escuro. O quadro com borda nítida fica de fora: ele já é tinta quando é
// conteúdo, e assim um fundo liso ao lado de outro não conta. Traço de rubrica e de letra não enche um quadro.
function gradual(read, { region, frame, w, h, s, clear }) {
  const side = Math.max(3, Math.round(PHOTO_WINDOW * s));
  const near = Math.max(1, Math.round(s));
  const [gw, gh] = [region.x1 - region.x0, region.y1 - region.y0];
  const [columns, rows] = [Math.ceil(gw / side), Math.ceil(gh / side)];
  const inside = (x, y) => !frame || (x >= frame.x0 && x < frame.x1 && y >= frame.y0 && y < frame.y1);
  const layers = []; // de cada desenho, a cor média dos quadros que valem
  const band = Math.max(1, Math.floor(TILE / side));
  for (let top = 0; top < rows; top += band) {
    const area = { x0: Math.max(0, region.x0 - near), y0: Math.max(0, region.y0 + top * side - near), x1: Math.min(w, region.x1 + near), y1: Math.min(h, region.y0 + Math.min(gh, (top + band) * side) + near) };
    const [rw, rh] = [area.x1 - area.x0, area.y1 - area.y0];
    read(area, rw, rh).forEach((d, n) => {
      const colors = (layers[n] ??= new Array(columns * rows));
      const edge = new Uint8Array(rw * rh);
      for (let y = 0, p = 0; y < rh; y++) {
        for (let x = 0; x < rw; x++, p++) {
          if (x + near < rw && apart(d, p * 4, (p + near) * 4) >= EDGE) edge[p] = edge[p + near] = 1;
          if (y + near < rh && apart(d, p * 4, (p + near * rw) * 4) >= EDGE) edge[p] = edge[p + near * rw] = 1;
        }
      }
      for (let row = top; row < Math.min(rows, top + band); row++) {
        for (let column = 0; column < columns; column++) {
          const [left, high] = [region.x0 + column * side, region.y0 + row * side];
          let [count, edges, r, g, b] = [0, 0, 0, 0, 0];
          for (let y = high; y < Math.min(region.y1, high + side); y++) {
            for (let x = left; x < Math.min(region.x1, left + side); x++) {
              if (clear[y * w + x] > BLIND * 255 || !inside(x, y)) continue;
              const p = (y - area.y0) * rw + x - area.x0;
              count++;
              edges += edge[p];
              r += d[p * 4]; g += d[p * 4 + 1]; b += d[p * 4 + 2];
            }
          }
          if (count >= COVER * side * side && edges <= 0.1 * count) colors[row * columns + column] = [r / count, g / count, b / count];
        }
      }
    });
  }
  let hit = null;
  for (const colors of layers) {
    const seen = new Set();
    for (let start = 0; start < colors.length; start++) {
      if (!colors[start] || seen.has(start)) continue;
      seen.add(start);
      const cells = [start]; // cresce enquanto acha vizinhos
      const [low, high] = [[...colors[start]], [...colors[start]]];
      for (const cell of cells) {
        colors[cell].forEach((v, c) => { low[c] = Math.min(low[c], v); high[c] = Math.max(high[c], v); });
        const column = cell % columns;
        for (const [next, ok] of [[cell - 1, column > 0], [cell + 1, column < columns - 1], [cell - columns, true], [cell + columns, true]]) {
          if (!ok || !colors[next] || seen.has(next)) continue;
          seen.add(next);
          cells.push(next);
        }
      }
      if (!low.some((v, c) => high[c] - v >= SPAN)) continue;
      hit ??= new Uint8Array(gw * gh);
      for (const cell of cells) {
        const [left, high] = [(cell % columns) * side, Math.floor(cell / columns) * side];
        for (let y = high; y < Math.min(gh, high + side); y++) {
          for (let x = left; x < Math.min(gw, left + side); x++) if (clear[(region.y0 + y) * w + region.x0 + x] <= BLIND * 255) hit[y * gw + x] = 1;
        }
      }
    }
  }
  return hit;
}

// A menor caixa, dentro de limit, com todos os pontos que passam no teste.
function boundsOf(limit, w, test) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, 0, 0];
  for (let y = limit.y0; y < limit.y1; y++) {
    for (let p = y * w + limit.x0, x = limit.x0; x < limit.x1; x++, p++) {
      if (!test(p)) continue;
      if (x < x0) x0 = x;
      if (x >= x1) x1 = x + 1;
      if (y < y0) y0 = y;
      y1 = y + 1;
    }
  }
  return x1 ? { x0, y0, x1, y1 } : null;
}

// A caixa com mais n pontos de cada lado, sem sair do desenho.
const around = (box, n, w, h) => box && { x0: Math.max(0, box.x0 - n), y0: Math.max(0, box.y0 - n), x1: Math.min(w, box.x1 + n), y1: Math.min(h, box.y1 + n) };

// De cada ponto da região, SEEN, SHUT, DIM, SEAM ou BESIDE. frame: fora dele, tudo é SEEN. plates: na borda de uma
// imagem (onEdge) vale a caixa, e não o quanto passa. cut: pontos em que só uma parte não se vê, BESIDE.
function blindOf({ x0, y0, x1, y1 }, w, clear, plates, frame = null, cut = null) {
  const [gw, gh] = [x1 - x0, y1 - y0];
  const out = new Uint8Array(gw * gh);
  for (let y = y0, q = 0; y < y1; y++) {
    for (let x = x0; x < x1; x++, q++) {
      const pass = clear[y * w + x];
      if (pass <= BLIND * 255 && (!frame || (x >= frame.x0 && x < frame.x1 && y >= frame.y0 && y < frame.y1))) out[q] = pass <= OPAQUE ? SHUT : DIM;
    }
  }
  const part = (x, y) => cut?.[y * w + x] && (!frame || (x >= frame.x0 && x < frame.x1 && y >= frame.y0 && y < frame.y1));
  // Os oito vizinhos de cada ponto que não se vê.
  for (let y = 0, q = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++, q++) {
      const own = out[q];
      const half = !isBlind(own) && part(x0 + x, y0 + y);
      if (half) out[q] = BESIDE;
      if (!half && !isBlind(own)) continue;
      for (let v = Math.max(0, y - 1); v <= Math.min(gh - 1, y + 1); v++) {
        for (let u = Math.max(0, x - 1), n = v * gw + u; u <= Math.min(gw - 1, x + 1); u++, n++) {
          if (out[n] === SEEN) {
            if (clear[(y0 + v) * w + x0 + u] < 255 || plates.some((box) => onEdge(box, x0 + u, y0 + v))) out[n] = BESIDE;
          } else if (own === SHUT && out[n] === DIM) out[n] = SEAM;
        }
      }
    }
  }
  return out;
}
// A borda da caixa: os 2 pontos de dentro, de cada lado. No meio dela, vale o quanto passa.
const onEdge = (box, x, y) => x >= box.x0 && x < box.x1 && y >= box.y0 && y < box.y1 && (x < box.x0 + 2 || x >= box.x1 - 2 || y < box.y0 + 2 || y >= box.y1 - 2);
const isBlind = (value) => value === SHUT || value === DIM || value === SEAM;

// As cores do fundo de uma região, lidas uma fileira de quadros por vez.
function backdrop(ctx, { x0, y0, w, h }, s) {
  const side = tileSide(s);
  const rows = [];
  for (let y = 0; y < h; y += side) {
    const high = Math.min(side, h - y);
    rows.push(backgrounds(ctx.getImageData(x0, y0 + y, w, high).data, w, high, s).colors);
  }
  return (x, y) => [rows[Math.floor(y / side)], Math.floor(x / side) * 3];
}

function coverOf(found, { w, h, s, make, noticed, loud, under, pictures, rough, barsOf }) {
  const patches = new Map();
  for (const [key, { x0, y0, w: rw, h: rh, hit, blind, back }] of found) {
    // Pintado só quando pedido, em faixas: na página inteira, cada desenho destes tem o tamanho dela.
    const picture = (wipe) => {
      const canvas = make(rw, rh);
      const ctx = contextOf(canvas);
      for (let top = 0; top < rh; top += TILE) {
        const high = Math.min(TILE, rh - top);
        const image = ctx.getImageData(0, top, rw, high);
        for (let y = top, p = top * rw, q = 0; y < top + high; y++) {
          for (let x = 0; x < rw; x++, p++, q += 4) {
            if (!isBlind(blind[p]) && !(wipe && hit[p])) continue;
            const [colors, b] = back ? back(x, y) : [WHITE, 0];
            for (let c = 0; c < 3; c++) image.data[q + c] = colors[b + c];
            image.data[q + 3] = 255;
          }
        }
        ctx.putImageData(image, 0, top);
      }
      return canvas;
    };
    patches.set(key, { x: x0, y: y0, picture });
  }
  // Contado na hora, sem tabela: as caixas são de letra e de palavra, e uma tabela por página pesaria na memória.
  const part = (patch, { x0, y0, x1, y1 }) => {
    const [a, b, c, d] = [Math.floor(x0 * w), Math.floor(y0 * h), Math.ceil(x1 * w), Math.ceil(y1 * h)];
    let count = 0;
    for (let y = Math.max(b, patch.y0); y < Math.min(d, patch.y0 + patch.h); y++) {
      const from = (y - patch.y0) * patch.w - patch.x0;
      for (let x = Math.max(a, patch.x0); x < Math.min(c, patch.x0 + patch.w); x++) count += patch.hit[from + x];
    }
    return count / Math.max(1, (c - a) * (d - b));
  };
  const share = (box) => part(found.get(null), box);
  const shareOf = (key, box) => (found.has(key) ? part(found.get(key), box) : 0);
  const page = found.get(null);
  const at = (each, list) => (x, y) => (x >= each.x0 && x < each.x1 && y >= each.y0 && y < each.y1 ? each[list][(y - each.y0) * each.w + x - each.x0] : 0);
  const [blindAt, thickAt] = [at(page, 'blind'), at(page, 'hit')];
  const blindIn = ({ x0, y0, x1, y1 }) => {
    const [a, b, c, d] = [Math.floor(x0 * w), Math.floor(y0 * h), Math.ceil(x1 * w), Math.ceil(y1 * h)];
    const out = new Uint8Array(Math.max(0, c - a) * Math.max(0, d - b));
    for (let y = b, q = 0; y < d; y++) for (let x = a; x < c; x++) out[q++] = blindAt(x, y);
    return out;
  };
  const hides = ({ x0, y0, x1, y1 }) => {
    for (let y = Math.max(page.y0, Math.floor(y0 * h)); y < Math.min(page.y0 + page.h, Math.ceil(y1 * h)); y++) {
      for (let x = Math.max(page.x0, Math.floor(x0 * w)); x < Math.min(page.x0 + page.w, Math.ceil(x1 * w)); x++) if (isBlind(blindAt(x, y))) return true;
    }
    return false;
  };
  const images = new Map(pictures.flatMap((key) => {
    const each = under.get(key) ?? found.get(key);
    const bars = barsOf(key);
    return each || bars.length ? [[key, { width: w, height: h, scale: s, blindAt: each ? at(each, 'blind') : () => SEEN, bars }]] : [];
  }));
  return { width: w, height: h, patches, share, shareOf, hides, blindAt, blindIn, thickAt, scale: s, noticed, quiet: !loud, thick: page.hit.includes(1), bars: barsOf(null), under: images, rough };
}

/**
 * Pinta por cima do canvas a cor do fundo nos pontos cegos da página ou de uma edição.
 * @param {number[]} unit a matriz que leva a página, de 0 a 1, aos pixels do canvas
 * @param {{wipe?: boolean, erase?: boolean}} [options] wipe: também o que o texto do Editar tapou; erase: em vez de
 *   pintar, deixa transparente
 */
export function paintLayer(ctx, cover, key, unit, { wipe = false, erase = false } = {}) {
  const patch = cover.patches.get(key);
  if (!patch) return;
  const picture = patch.picture(wipe);
  ctx.save();
  ctx.setTransform(...unit);
  ctx.scale(1 / cover.width, 1 / cover.height);
  ctx.imageSmoothingEnabled = false;
  if (erase) ctx.globalCompositeOperation = 'destination-out';
  ctx.drawImage(picture, patch.x, patch.y);
  ctx.restore();
  picture.width = picture.height = 0;
}

/**
 * Tira dos pixels de uma foto ou imagem o que as edições não deixam ver, quando ela vai para o arquivo com as edições por
 * cima. Fica branco. A beira leva a cor do ponto à vista mais perto, para não sair um contorno claro em volta da edição; e
 * a edição que deixa passar um pouco da cor leva essa cor no miolo também, para continuar parecida. Só dá cor o ponto que
 * está inteiro à vista: o que está colado ao que não se vê e em parte embaixo recebe a de fora, como a beira, e o que
 * está sob uma tarja, ou nessa margem (MARGIN), não dá cor a nada. Quando nenhum ponto da imagem dá cor, fica
 * tudo branco.
 * @param {CanvasRenderingContext2D} ctx
 * @param {{width: number, height: number, scale: number, blindAt: Function, thickAt?: Function, bars?: object[]}} cover
 * @param {number[]} unit a matriz que leva a página, de 0 a 1, aos pixels do canvas
 * @param {{thick?: boolean, grow?: number}} [options] thick: só sob edição grossa (a imagem que o OCR lê); grow: quantas
 *   vezes o canvas é maior que a imagem gravada (hideSize)
 */
export function hideCovered(ctx, cover, unit, { thick = false, grow = 1 } = {}) {
  const [a, b, c, d, e, f] = unit;
  const { width, height } = ctx.canvas;
  const det = a * d - b * c;
  // As tarjas em pixels do canvas, com essa margem de cada lado.
  const more = MARGIN * grow;
  const bars = (cover.bars ?? []).map((bar) => {
    const [xs, ys] = [[a * bar.x0 + c * bar.y0 + e, a * bar.x1 + c * bar.y1 + e], [b * bar.x0 + d * bar.y0 + f, b * bar.x1 + d * bar.y1 + f]];
    return { x0: Math.floor(Math.min(...xs)) - more, y0: Math.floor(Math.min(...ys)) - more, x1: Math.ceil(Math.max(...xs)) + more, y1: Math.ceil(Math.max(...ys)) + more };
  });
  // Do pixel do canvas ao desenho medido.
  const at = (x, y) => {
    const [px, py] = [x + 0.5 - e, y + 0.5 - f];
    const [u, v] = [Math.floor(((d * px - c * py) / det) * cover.width), Math.floor(((a * py - b * px) / det) * cover.height)];
    const own = cover.blindAt(u, v);
    const value = thick && isBlind(own) && !cover.thickAt(u, v) ? SEEN : own;
    if ((value !== SEEN && value !== DIM) || !bars.some((bar) => x >= bar.x0 && x < bar.x1 && y >= bar.y0 && y < bar.y1)) return value;
    return value === SEEN ? APART : SEAM;
  };
  const dot = Math.sqrt(Math.abs(det) / (cover.width * cover.height)); // um ponto do desenho medido, em pixels
  const rim = Math.max(2, Math.ceil(RIM * dot * cover.scale)) + Math.ceil(dot);
  // Faixas de linhas com algo tapado: o cabeçalho e o rodapé não trazem a página inteira para a memória.
  for (let top = 0; top < height; top++) {
    const rows = [];
    for (let y = top; y < height; y++) {
      const row = new Uint8Array(width);
      let any = false;
      for (let x = 0; x < width; x++) if ((row[x] = at(x, y))) any = true;
      if (!any) break;
      rows.push(row);
    }
    if (!rows.length) continue;
    const from = Math.max(0, top - 1);
    const high = Math.min(height, top + rows.length + 1) - from;
    const image = ctx.getImageData(0, from, width, high);
    const left = new Uint8Array(width * high); // o que ainda não tem cor
    rows.forEach((row, y) => left.set(row, (top - from + y) * width));
    fillHidden(image.data, left, width, rim);
    ctx.putImageData(image, 0, from);
    top += rows.length;
  }
}

function fillHidden(data, left, width, rim) {
  const beside = (p, k) => (k === 0 ? (p % width ? p - 1 : -1) : k === 1 ? (p % width < width - 1 ? p + 1 : -1) : k === 2 ? p - width : p + width);
  const kept = []; // os que ficam como estão: a cor deles volta no fim
  let edge = [];
  let open = 0; // fora do que é opaco, os que ainda esperam uma cor
  for (let p = 0; p < left.length; p++) {
    if (!left[p]) continue;
    if (left[p] !== SHUT) open++;
    if (left[p] === APART) kept.push(p);
    for (let k = 0; k < 4; k++) if (left[beside(p, k)] === SEEN) { edge.push(p); break; } // fora da faixa é undefined
  }
  const colors = new Uint8Array(kept.length * 4);
  kept.forEach((p, i) => { for (let k = 0; k < 4; k++) colors[i * 4 + k] = data[p * 4 + k]; });
  const white = []; // o miolo opaco por onde a cor só passou, a caminho de outro ponto
  const queued = new Uint8Array(left.length);
  for (const p of edge) queued[p] = 1;
  // A beira do que é opaco ao lado do que não dá cor também leva a de fora, mesmo a mais de rim passos.
  const near = new Uint8Array(left.length);
  for (let step = 0, line = kept; step < rim && line.length; step++) {
    const next = [];
    for (const p of line) for (let k = 0; k < 4; k++) { const q = beside(p, k); if (left[q] && left[q] !== APART && !near[q]) { near[q] = 1; next.push(q); } }
    line = next;
  }
  for (let step = 0, later = []; edge.length || (open && later.length); step++) {
    if (!edge.length) [edge, later] = [later, []];
    const deep = step >= rim;
    // Primeiro a cor de todos, a partir do que já tem cor; só depois eles passam a contar para os vizinhos.
    for (const p of edge) {
      let [r, g, b, o, n] = [0, 0, 0, 0, 0];
      for (let k = 0; k < 4; k++) {
        const q = beside(p, k);
        if (left[q] !== SEEN) continue;
        r += data[q * 4];
        g += data[q * 4 + 1];
        b += data[q * 4 + 2];
        o += data[q * 4 + 3];
        n++;
      }
      data[p * 4] = r / n;
      data[p * 4 + 1] = g / n;
      data[p * 4 + 2] = b / n;
      data[p * 4 + 3] = o / n;
    }
    for (const p of edge) {
      if (left[p] !== SHUT) open--;
      else if (deep && !near[p]) white.push(p);
      left[p] = SEEN;
    }
    const next = [];
    for (const p of edge) {
      for (let k = 0; k < 4; k++) {
        const q = beside(p, k);
        if (!left[q] || queued[q]) continue;
        queued[q] = 1;
        (step + 1 >= rim && left[q] === SHUT && !near[q] ? later : next).push(q);
      }
    }
    edge = next;
  }
  for (const p of white) data.fill(255, p * 4, p * 4 + 4);
  for (let p = 0; p < left.length; p++) if (left[p]) data.fill(255, p * 4, p * 4 + 4); // nenhum ponto dá cor
  kept.forEach((p, i) => { for (let k = 0; k < 4; k++) data[p * 4 + k] = colors[i * 4 + k]; });
}

/**
 * Edições e tarjas por cima da página, com o que elas taparam já fora dos pixels: a página que sai como imagem.
 * @param {CanvasRenderingContext2D} ctx a página como aparece
 * @param {Cover} cover
 * @param {{page: {width: number, height: number}, edits: object[], redactions?: object[], wipe?: boolean,
 *   area?: {x: number, y: number, width: number, height: number}, ready?: boolean}} content wipe: também tira o que o texto do
 *   Editar tapou (a imagem que o OCR lê); ready: a página já está sem o que foi tapado (hideCovered); area: onde a página fica no canvas, em pixels (o canvas inteiro, se faltar)
 */
export function paintCovered(ctx, cover, { page, edits, redactions = [], wipe = false, ready = false, area = { x: 0, y: 0, width: ctx.canvas.width, height: ctx.canvas.height } }) {
  const unit = [area.width, 0, 0, area.height, area.x, area.y];
  if (!ready) paintLayer(ctx, cover, null, unit, { wipe });
  for (const layer of layersOf(edits, redactions, page)) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (const rect of layer.rects) {
      ctx.fillStyle = redactionColor(rect);
      const [left, top] = [Math.floor(area.x + rect.x0 * area.width), Math.floor(area.y + rect.y0 * area.height)];
      ctx.fillRect(left, top, Math.ceil(area.x + rect.x1 * area.width) - left, Math.ceil(area.y + rect.y1 * area.height) - top);
    }
    ctx.restore();
    for (const edit of layer.edits) {
      paintEdits(ctx, [edit], page, area);
      paintLayer(ctx, cover, edit.place, unit, { wipe });
    }
  }
}

/**
 * As letras de um texto, cada uma com a caixa dela e a posição na frase (at), sem os espaços nem os traços e pontos das linhas de preencher.
 * @param {Array<{str: string, x0: number, y0: number, x1: number, y1: number, quad?: number[][]}>} items trechos lidos
 *   do PDF (pdf-render.js): a posição de cada letra é estimada pela largura dela
 */
export function lettersOf(items) {
  return items.flatMap(({ str, x0, y0, x1, y1, quad }) => {
    const chars = [...str];
    const widths = chars.map((char) => textWidth(char, 'Helvetica', 1) || 0.5);
    const total = widths.reduce((sum, width) => sum + width, 0) || 1;
    const [o, end, , top] = quad ?? [[x0, y1], [x1, y1], [x1, y0], [x0, y0]];
    let at = 0;
    return chars.flatMap((char, i) => {
      const from = at / total;
      at += widths[i];
      if (/[\s_.…·-]/.test(char)) return [];
      const xs = [];
      const ys = [];
      for (const [t, v] of [[from, 0], [at / total, 0], [from, 1], [at / total, 1]]) {
        xs.push(o[0] + (end[0] - o[0]) * t + (top[0] - o[0]) * v);
        ys.push(o[1] + (end[1] - o[1]) * t + (top[1] - o[1]) * v);
      }
      return [{ at: i, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }];
    });
  });
}
