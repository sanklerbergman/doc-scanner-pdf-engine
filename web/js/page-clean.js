// O que as tarjas e as edições escondem numa imagem da página, e a margem em volta: as áreas que clear-area.js apaga na foto,
// na página de PDF que vira imagem, na imagem do Word e na posta no Editar. A regra é a mesma nas quatro.
//
// Quem decide a margem é a forma do que cobre, somando tudo o que cobre aquele ponto: onde dá para esconder um caractere,
// há margem; no traço fino isolado (assinatura, moldura, sublinhado), sai só o que está debaixo dele. Nada aqui olha o
// que está escondido. Sem DOM além do canvas, que chega por make.
import { paintEdits, coversOf } from './edits.js';
import { imageRecord } from './edit-media.js';
import { clearAreas, spread, rectQuad, paintedRect } from './clear-area.js';

/** A margem em volta do que foi escondido, em pontos da imagem original (clearAreas). */
export const MARGIN = 18;
/** Medidas em pontos da página. WIDE: a cobertura mais estreita que ganha margem. */
export const WIDE = 5;
export const BLOCK = 3; // o lado menor do carimbo opaco e do retângulo cheio que ganham margem

const HIDING = new Set(['image', 'rect', 'ink', 'arrow', 'check', 'cross', 'underline', 'strike', 'rubric']);
const PASS = 0.65; // imagem com transparência: daqui para cima, não dá para ver o que está embaixo
const TILE = 800;
const SCALE = 8; // pixels por ponto em que a forma é medida
const SHAPE_PIXELS = 8e6; // o maior desenho dela: 4 por ponto numa folha A4 inteira
const MAX_PIXELS = 16e6;

/** A edição pode esconder o que está embaixo (o texto do app tem regra própria, em covered.js). */
export const hides = (edit) => HIDING.has(edit.type);

/** As edições e as tarjas que ficam por cima de uma edição. */
export function above(edits, place, rects) {
  const key = (each) => each.order ?? -Infinity;
  const own = edits[place];
  return { edits: edits.filter((each, i) => i !== place && hides(each) && (key(each) > key(own) || (key(each) === key(own) && i > place))), rects: coversOf(own, rects) };
}

/** Uma matriz [a b c d e f] como função de ponto. */
export const mapOf = ([a, b, c, d, e, f]) => ([x, y]) => [a * x + c * y + e, b * x + d * y + f];

/**
 * O que as edições cobrem, em retângulos de 0 a 1 na página como aparece: wide, com margem; thin, sem.
 * @param {object[]} edits
 * @param {object[]} rects as tarjas, que contam na largura
 * @param {{width: number, height: number}} page em pontos
 * @param {{scale: number, make: (width: number, height: number) => HTMLCanvasElement, area?: object}} options
 *   scale: pixels por ponto; area: só o que alcança esta parte da página, de 0 a 1
 */
export function coverage(edits, rects, page, { scale, make, area = null }) {
  const groups = near(edits.filter(hides), page)
    .filter(({ area: [x0, y0, x1, y1] }) => !area || (x0 < area.x1 * page.width && x1 > area.x0 * page.width && y0 < area.y1 * page.height && y1 > area.y0 * page.height));
  const hiding = groups.flatMap((group) => group.edits);
  if (!hiding.length) return { wide: [], thin: [] };
  const key = JSON.stringify([hiding, (rects ?? []).map(({ x0, y0, x1, y1 }) => [x0, y0, x1, y1]), page.width, page.height, scale]);
  const known = measured.find((each) => each.key === key);
  if (known) return known.found;
  const [wide, thin] = [[], []];
  for (const group of groups) {
    const found = coverGroup(group, rects, page, { scale, make });
    for (const box of found.wide) wide.push(box);
    for (const box of found.thin) thin.push(box);
  }
  measured.unshift({ key, found: { wide, thin } });
  measured.length = Math.min(measured.length, 4);
  return measured[0].found;
}
/** Alguma das edições cobre uma área em que cabe um caractere, em vez de só traço fino. */
export const hidesLetters = (edits, page, make) => coverage(edits, [], page, { scale: SCALE, make }).wide.length > 0;
const measured = []; // as últimas: a mesma página é medida para cada imagem dela, na prévia e ao gerar

// As edições que podem somar na largura, juntas; as outras são medidas à parte, para não varrer a página inteira.
function near(list, page) {
  const pad = 2 * WIDE;
  let groups = [];
  for (const edit of list) {
    const group = { edits: [edit], area: [edit.x0 * page.width - pad, edit.y0 * page.height - pad, edit.x1 * page.width + pad, edit.y1 * page.height + pad] };
    for (let found = true; found;) {
      found = false;
      groups = groups.filter((other) => {
        const [a, b] = [group.area, other.area];
        if (a[0] >= b[2] || b[0] >= a[2] || a[1] >= b[3] || b[1] >= a[3]) return true;
        group.area = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
        group.edits.push(...other.edits);
        found = true;
        return false;
      });
    }
    groups.push(group);
  }
  return groups;
}

function coverGroup({ edits, area }, rects, page, { scale, make }) {
  const [left, top, right, bottom] = [Math.max(0, area[0]), Math.max(0, area[1]), Math.min(page.width, area[2]), Math.min(page.height, area[3])];
  const s = Math.min(scale, Math.sqrt(SHAPE_PIXELS / Math.max(1, (right - left) * (bottom - top))));
  const [x0, y0] = [Math.floor(left * s), Math.floor(top * s)];
  const [w, h] = [Math.ceil(right * s) - x0, Math.ceil(bottom * s) - y0];
  if (w <= 0 || h <= 0) return { wide: [], thin: [] };
  const mask = new Uint8Array(w * h); // 1: edição; 2: só tarja
  const blocks = [];
  for (const edit of edits) {
    draw(mask, w, h, edit, { x0, y0, s, page, make });
    if (isBlock(edit, page)) blocks.push(edit);
  }
  const inside = (rect, each) => {
    const [from, to] = [Math.max(0, Math.floor(rect.x0 * page.width * s) - x0), Math.min(w, Math.ceil(rect.x1 * page.width * s) - x0)];
    for (let y = Math.max(0, Math.floor(rect.y0 * page.height * s) - y0); y < Math.min(h, Math.ceil(rect.y1 * page.height * s) - y0); y++) {
      for (let x = from; x < to; x++) each(y * w + x);
    }
  };
  for (const rect of rects ?? []) inside(rect, (p) => { mask[p] ||= 2; });
  const wide = wideOf(mask, w, h, s);
  for (const block of blocks) inside(block, (p) => { wide[p] = 1; });
  const boxes = (want) => runs(w, h, (p) => mask[p] === 1 && !!wide[p] === want)
    .map(([a, b, c, d]) => ({ x0: (a + x0) / s / page.width, y0: (b + y0) / s / page.height, x1: (c + x0) / s / page.width, y1: (d + y0) / s / page.height }));
  return { wide: boxes(true), thin: boxes(false) };
}

function draw(mask, w, h, edit, { x0, y0, s, page, make }) {
  const pad = 2 * s + 1;
  const [left, top] = [Math.max(0, Math.floor(edit.x0 * page.width * s - pad) - x0), Math.max(0, Math.floor(edit.y0 * page.height * s - pad) - y0)];
  const [right, bottom] = [Math.min(w, Math.ceil(edit.x1 * page.width * s + pad) - x0), Math.min(h, Math.ceil(edit.y1 * page.height * s + pad) - y0)];
  let least = 1; // qualquer tinta conta
  if (edit.type === 'image' && imageRecord(edit.image)?.kind === 'flate') {
    const side = Math.min((edit.x1 - edit.x0) * page.width, (edit.y1 - edit.y0) * page.height) * s;
    least = Math.max(1, 255 * PASS * (side < 2 ? side / 2 : 1));
  }
  for (let ty = top; ty < bottom; ty += TILE) {
    for (let tx = left; tx < right; tx += TILE) {
      const [tw, th] = [Math.min(TILE, right - tx), Math.min(TILE, bottom - ty)];
      const canvas = make(tw, th);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      paintEdits(ctx, [edit], page, { x: -(tx + x0), y: -(ty + y0), width: page.width * s, height: page.height * s });
      const { data } = ctx.getImageData(0, 0, tw, th);
      for (let y = 0, p = 3; y < th; y++) for (let q = (ty + y) * w + tx, x = 0; x < tw; x++, q++, p += 4) if (data[p] >= least) mask[q] = 1;
      canvas.width = canvas.height = 0;
    }
  }
}

// Carimbo opaco ou retângulo cheio: não é traço, e já esconde um caractere pequeno a partir de BLOCK nos dois lados.
function isBlock(edit, page) {
  const side = Math.min((edit.x1 - edit.x0) * page.width, (edit.y1 - edit.y0) * page.height);
  if (side < BLOCK - 1e-6) return false;
  return edit.type === 'image' ? !!imageRecord(edit.image) && imageRecord(edit.image).kind !== 'flate' : edit.type === 'rect' && edit.width * 2 >= side - 1e-6;
}

// Os pontos em que a cobertura tem WIDE ou mais nas duas direções, e a ponta deles.
function wideOf(mask, w, h, s) {
  const half = Math.max(2, Math.round((WIDE * s + 1) / 2)); // a beira suavizada conta um ponto a mais
  const far = new Uint8Array(w * h);
  const from = (inside) => { for (let p = 0; p < far.length; p++) far[p] = inside(p) ? 0 : 255; spread(far, w, h); };
  from((p) => !mask[p]);
  const core = far.map((d) => (d >= half ? 1 : 0));
  from((p) => core[p] === 1);
  // Até a ponta redonda do traço: o que sobra em volta entra se acaba logo; se segue adiante, é traço fino.
  const wide = far.map((d) => (d <= half ? 1 : 0));
  const seen = new Uint8Array(w * h);
  for (let first = 0; first < seen.length; first++) {
    if (seen[first] || !mask[first] || wide[first] || far[first] >= 2 * half) continue;
    const piece = [first];
    let ends = true;
    seen[first] = 1;
    for (let i = 0; i < piece.length; i++) {
      const p = piece[i];
      const x = p % w;
      for (const next of [x ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (next < 0 || next >= seen.length || seen[next] || !mask[next] || wide[next]) continue;
        if (far[next] >= 2 * half) { ends = false; continue; }
        seen[next] = 1;
        piece.push(next);
      }
    }
    if (ends) for (const p of piece) seen[p] = 2;
  }
  return wide.map((v, p) => (v || seen[p] === 2 ? 1 : 0));
}

// Os pontos marcados em retângulos: as linhas seguidas com o mesmo trecho viram um só.
function runs(w, h, marked) {
  const out = [];
  let open = new Map();
  for (let y = 0, p = 0; y < h; y++) {
    const next = new Map();
    for (let x = 0, start = -1; x <= w; x++) {
      const on = x < w && marked(p + x);
      if (on && start < 0) start = x;
      if (on || start < 0) continue;
      const key = start * (w + 1) + x;
      const box = open.get(key) ?? [start, y, x, y];
      if (!open.has(key)) out.push(box);
      box[3] = y + 1;
      next.set(key, box);
      start = -1;
    }
    open = next;
    p += w;
  }
  return out;
}

// ---------- Imagens da página e a tarja que cresce ----------

const SPECK = 5; // imagem com um lado menor que isto é linha ou cor de fundo: sozinha, nela não cabe letra, e ela não tem margem
const ALIKE = 2; // pequena, só conta como pedaço de outra se os pixels das duas têm quase o mesmo tamanho
const SEAM = 2.5; // pixels: até onde vai o vão entre dois pedaços da mesma folha, um ou dois pixels e o arredondamento
const pixel = ({ x0, y0, x1, y1, across, down }) => [(x1 - x0) / across, (y1 - y0) / down];

/**
 * As imagens de uma página em grupos: as que se encostam ou se sobrepõem são uma só para quem vê (folha gravada em faixas).
 * @param {Array<{x0: number, y0: number, x1: number, y1: number, across: number, down: number}>} list de 0 a 1 na página, com
 *   quantos pixels cada uma tem na largura e na altura
 * @returns {Array<{x0: number, y0: number, x1: number, y1: number, boxes: object[]}>} sem as pequenas (SPECK) que estão sozinhas
 */
export function joinImages(list) {
  const tiny = (box) => Math.min(box.across, box.down) < SPECK;
  const sorted = [...list].sort((a, b) => a.y0 - b.y0);
  const parent = sorted.map((_, i) => i);
  const root = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const tallest = SEAM * Math.max(0, ...sorted.map((box) => pixel(box)[1]));
  let open = [];
  sorted.forEach((b, i) => {
    open = open.filter((k) => sorted[k].y1 + tallest >= b.y0);
    const [bw, bh] = pixel(b);
    for (const k of open) {
      const a = sorted[k];
      const [aw, ah] = pixel(a);
      if ((tiny(a) || tiny(b)) && Math.max(aw / bw, bw / aw, ah / bh, bh / ah) > ALIKE) continue;
      const [gapX, gapY] = [Math.max(aw, bw, SEAM * Math.min(aw, bw)), Math.max(ah, bh, SEAM * Math.min(ah, bh))]; // os pedaços têm pixels do mesmo tamanho
      if (a.x0 <= b.x1 + gapX && b.x0 <= a.x1 + gapX && a.y0 <= b.y1 + gapY && b.y0 <= a.y1 + gapY) parent[root(k)] = root(i);
    }
    open.push(i);
  });
  const groups = new Map();
  sorted.forEach((box, i) => groups.set(root(i), [...groups.get(root(i)) ?? [], box]));
  return [...groups.values()].filter((boxes) => boxes.length > 1 || !tiny(boxes[0])).map((boxes) => ({
    x0: boxes.reduce((v, b) => Math.min(v, b.x0), Infinity), y0: boxes.reduce((v, b) => Math.min(v, b.y0), Infinity),
    x1: boxes.reduce((v, b) => Math.max(v, b.x1), -Infinity), y1: boxes.reduce((v, b) => Math.max(v, b.y1), -Infinity), boxes,
  }));
}

export const meets = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

const SLIVER = 1e-5;
/**
 * O que sobra de umas caixas sem outras, em caixas que não se sobrepõem.
 * @param {object[]} boxes
 * @param {object[]} without
 */
export function subtract(boxes, without) {
  const near = without.filter((each) => boxes.some((box) => meets(box, each)));
  const lines = [...new Set([...boxes, ...near].flatMap(({ y0, y1 }) => [y0, y1]))].sort((a, b) => a - b);
  const out = [];
  let open = new Map();
  for (let k = 0; k + 1 < lines.length; k++) {
    const [y0, y1] = [lines[k], lines[k + 1]];
    const middle = (y0 + y1) / 2;
    const rows = (list) => list.filter((box) => box.y0 < middle && box.y1 > middle).map((box) => [box.x0, box.x1]).sort((a, b) => a[0] - b[0]);
    let spans = [];
    for (const [x0, x1] of rows(boxes)) {
      if (spans.length && x0 <= spans.at(-1)[1]) spans.at(-1)[1] = Math.max(spans.at(-1)[1], x1);
      else spans.push([x0, x1]);
    }
    for (const [a, b] of rows(near)) spans = spans.flatMap(([x0, x1]) => (b <= x0 || a >= x1 ? [[x0, x1]] : [[x0, a], [b, x1]].filter(([p, q]) => q > p)));
    const next = new Map();
    for (const [x0, x1] of spans) {
      if (x1 - x0 < SLIVER || y1 - y0 < SLIVER) continue;
      const key = `${x0} ${x1}`;
      const box = open.get(key) ?? { x0, y0, x1, y1 };
      if (!open.has(key)) out.push(box);
      box.y1 = y1;
      next.set(key, box);
    }
    open = next;
  }
  return out;
}

/**
 * As áreas de uma imagem a apagar (parts, de clearAreas).
 * @param {{edits?: object[], rects?: object[]}} hidden o que está por cima da imagem, na página como aparece
 * @param {object} view
 * @param {{width: number, height: number}} view.page a página como aparece, em pontos
 * @param {(point: number[]) => number[]} view.map dela (de 0 a 1) aos pixels da imagem
 * @param {{rects: object[], shown: object[][], map?: Function}} view.bars as tarjas e, na mesma ordem, as caixas em que cada
 *   uma é pintada; map: na foto, elas são marcadas na imagem, e não na folha
 * @param {{x0: number, y0: number, x1: number, y1: number}} [view.area] onde a imagem está na página
 * @param {{width: number, height: number}} [view.out] o tamanho em que as tarjas são pintadas
 * @param {number[]} [view.step] ou, na imagem sem giro, quantos pixels dela dá um da que sai, na largura e na altura
 */
export function hiddenParts({ edits = [], rects = [] }, { page, map, make, bars, area = { x0: 0, y0: 0, x1: 1, y1: 1 }, out = null, step = null }) {
  const found = coverage(edits, rects, page, { scale: SCALE, make, area });
  const inside = (boxes, to) => boxes.map((box) => ({ x0: Math.max(area.x0, box.x0), y0: Math.max(area.y0, box.y0), x1: Math.min(area.x1, box.x1), y1: Math.min(area.y1, box.y1) }))
    .filter((box) => box.x1 > box.x0 && box.y1 > box.y0).map((box) => rectQuad(box, to));
  const onBars = bars.map ? (boxes) => boxes.map((box) => rectQuad(box, bars.map)) : (boxes) => inside(boxes, map);
  const stepped = (quad) => {
    const [xs, ys] = [quad.map(([x]) => x), quad.map(([, y]) => y)];
    const [x0, x1] = [Math.floor(Math.min(...xs) / step[0]) * step[0], Math.ceil(Math.max(...xs) / step[0]) * step[0]];
    const [y0, y1] = [Math.floor(Math.min(...ys) / step[1]) * step[1], Math.ceil(Math.max(...ys) / step[1]) * step[1]];
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  };
  const painted = (list) => { const quads = onBars(out ? list.map((rect) => paintedRect(rect, out)) : list); return step ? quads.map(stepped) : quads; };
  const parts = [];
  bars.rects.forEach((rect, i) => {
    const quads = painted([rect]);
    if (quads.length) parts.push({ quads, shown: painted([bars.shown[i]].flat()) });
  });
  const [wide, lines] = [inside(found.wide, map), inside(found.thin, map)];
  if (wide.length) parts.push({ quads: wide });
  if (lines.length) parts.push({ lines });
  return parts;
}

/**
 * A imagem original vista por um canvas pequeno: clearAreas lê e grava as faixas que precisa, e o resto da foto não vai para
 * a memória outra vez. stripes: as faixas gravadas, para desenhar por cima.
 * @param {CanvasImageSource} source
 */
export function patchedSource(source, width, height, make) {
  const stripes = [];
  const read = (x, y, w, h) => {
    const canvas = make(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; // PNG transparente viraria preto no JPEG
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(source, x, y, w, h, 0, 0, w, h);
    if (ctx.getImageData(0, 0, 1, 1).data[3] !== 255) throw new Error('O canvas não desenhou a imagem');
    for (const s of stripes) if (s.x < x + w && x < s.x + s.image.width && s.y < y + h && y < s.y + s.image.height) ctx.putImageData(s.image, s.x - x, s.y - y);
    return { canvas, ctx };
  };
  return {
    canvas: { width, height }, stripes, read,
    getImageData(x, y, w, h) {
      const { canvas, ctx } = read(x, y, w, h);
      const image = ctx.getImageData(0, 0, w, h);
      canvas.width = canvas.height = 0;
      return image;
    },
    putImageData(image, x, y) { stripes.push({ image, x, y }); },
  };
}

// A imagem com uma volta vazia, para a área de fora dela dar a distância até a borda.
function clearAround(ctx, parts, margin) {
  const { width, height } = ctx.canvas;
  const pad = Math.ceil(margin) + 1;
  const cut = (x, y, w, h) => [Math.max(0, x - pad), Math.max(0, y - pad), Math.min(width, x + w - pad), Math.min(height, y + h - pad)];
  const wide = {
    canvas: { width: width + 2 * pad, height: height + 2 * pad },
    getImageData(x, y, w, h) {
      const image = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
      const [x0, y0, x1, y1] = cut(x, y, w, h);
      if (x1 <= x0 || y1 <= y0) return image;
      const { data } = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
      for (let row = y0; row < y1; row++) image.data.set(data.subarray((row - y0) * (x1 - x0) * 4, (row - y0 + 1) * (x1 - x0) * 4), ((row + pad - y) * w + x0 + pad - x) * 4);
      return image;
    },
    putImageData({ width: w, height: h, data }, x, y) {
      const [x0, y0, x1, y1] = cut(x, y, w, h);
      if (x1 <= x0 || y1 <= y0) return;
      const image = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
      for (let row = y0; row < y1; row++) { const from = ((row + pad - y) * w + x0 + pad - x) * 4; image.data.set(data.subarray(from, from + (x1 - x0) * 4), (row - y0) * (x1 - x0) * 4); }
      ctx.putImageData(image, x0, y0);
    },
  };
  const move = (quads) => quads?.map((quad) => quad.map(([x, y]) => [x + pad, y + pad]));
  return clearAreas(wide, parts.map(({ quads, shown, lines }) => ({ quads: move(quads), shown: move(shown), lines: move(lines) })), margin, [[pad, pad, width + pad, height + pad]]);
}

/**
 * A imagem sem as áreas escondidas, num canvas do tamanho dela ou, se for maior do que o canvas do iPhone aguenta, no maior que
 * cabe: aí ela é lida em faixas.
 * @param {{source: CanvasImageSource, width: number, height: number}} image
 * @param {object[]} parts de hiddenParts, em pixels da imagem
 * @param {number} margin em pixels
 * @param {{around?: boolean}} [options] around: o que está fora da imagem, até a margem, também conta (ela é pedaço de outra)
 * @returns {{canvas: HTMLCanvasElement, written: boolean}}
 */
export function cleanPicture({ source, width, height }, parts, margin, make, { around = false } = {}) {
  const clear = (ctx) => (around ? clearAround(ctx, parts, margin) : clearAreas(ctx, parts, margin));
  const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height)));
  const canvas = make(Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale)));
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; // PNG transparente viraria preto no JPEG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (ctx.getImageData(canvas.width - 1, canvas.height - 1, 1, 1).data[3] !== 255) throw new Error('O canvas não desenhou a imagem');
    if (scale === 1) {
      ctx.imageSmoothingEnabled = false; // a que cresce, em número inteiro de vezes
      ctx.drawImage(source, 0, 0, width, height);
      return { canvas, ...clear(ctx) };
    }
    const patched = patchedSource(source, width, height, make);
    const { written } = clear(patched);
    ctx.imageSmoothingQuality = 'high';
    const [across, down] = [canvas.width / width, canvas.height / height];
    for (let top = 0; top < canvas.height; top += 256) {
      const high = Math.min(256, canvas.height - top);
      const from = Math.max(0, Math.floor(top / down) - 4);
      const to = Math.min(height, Math.ceil((top + high) / down) + 4);
      const strip = patched.read(0, from, width, to - from).canvas;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, top, canvas.width, high);
      ctx.clip();
      ctx.drawImage(strip, 0, from * down, width * across, (to - from) * down);
      ctx.restore();
      strip.width = strip.height = 0;
    }
    return { canvas, written };
  } catch (err) {
    canvas.width = canvas.height = 0;
    throw err;
  }
}
