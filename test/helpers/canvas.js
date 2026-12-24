// Canvas 2D em software para os testes do Node: o bastante para desenhar uma página, as edições e as tarjas e ler os
// pixels. Letra de verdade (os contornos das Liberation e das fontes do app), traço, preenchimento, imagem,
// transparência e multiply. Não é um navegador: serve para medir o que foi tapado, não para comparar aparência.
import { readFileSync } from 'node:fs';

const FILES = {
  sans: 'liberation/LiberationSans', serif: 'liberation/LiberationSerif', mono: 'liberation/LiberationMono',
  Carlito: 'fonts/Carlito', Caladea: 'fonts/Caladea', Caveat: 'fonts/Caveat',
};
const fonts = new Map();

function loadFont(name) {
  if (fonts.has(name)) return fonts.get(name);
  const source = readFileSync(new URL(`../../web/vendor/${name}.ttf.js`, import.meta.url), 'utf8');
  const bytes = Buffer.from(source.match(/[A-Za-z0-9+/=]{1000,}/)[0], 'base64');
  const tables = new Map();
  for (let i = 0; i < bytes.readUInt16BE(4); i++) {
    const at = 12 + i * 16;
    tables.set(bytes.toString('latin1', at, at + 4), bytes.readUInt32BE(at + 8));
  }
  const [head, loca, glyf, cmap, hhea, hmtx] = ['head', 'loca', 'glyf', 'cmap', 'hhea', 'hmtx'].map((tag) => tables.get(tag));
  const unit = bytes.readUInt16BE(head + 18);
  const long = bytes.readInt16BE(head + 50) === 1;
  const range = (g) => (long ? [bytes.readUInt32BE(loca + g * 4), bytes.readUInt32BE(loca + g * 4 + 4)]
    : [bytes.readUInt16BE(loca + g * 2) * 2, bytes.readUInt16BE(loca + g * 2 + 2) * 2]);
  let format4 = 0;
  for (let i = 0; i < bytes.readUInt16BE(cmap + 2); i++) {
    const at = cmap + bytes.readUInt32BE(cmap + 4 + i * 8 + 4);
    if (bytes.readUInt16BE(at) === 4) format4 = at;
  }
  const glyphOf = (code) => {
    const n = bytes.readUInt16BE(format4 + 6) / 2;
    for (let i = 0; i < n; i++) {
      if (code > bytes.readUInt16BE(format4 + 14 + i * 2)) continue;
      const start = bytes.readUInt16BE(format4 + 16 + n * 2 + i * 2);
      if (code < start) return 0;
      const delta = bytes.readUInt16BE(format4 + 16 + n * 4 + i * 2);
      const at = format4 + 16 + n * 6 + i * 2;
      const offset = bytes.readUInt16BE(at);
      if (!offset) return (code + delta) & 0xffff;
      const g = bytes.readUInt16BE(at + offset + (code - start) * 2);
      return g ? (g + delta) & 0xffff : 0;
    }
    return 0;
  };
  const metrics = bytes.readUInt16BE(hhea + 34);
  const contours = (g) => {
    const [from, to] = range(g);
    if (to <= from) return [];
    let at = glyf + from;
    const count = bytes.readInt16BE(at);
    at += 10;
    if (count < 0) {
      const out = [];
      for (let flags = 0x20; flags & 0x20;) {
        flags = bytes.readUInt16BE(at);
        const child = bytes.readUInt16BE(at + 2);
        at += 4;
        const [dx, dy] = flags & 1 ? [bytes.readInt16BE(at), bytes.readInt16BE(at + 2)] : [bytes.readInt8(at), bytes.readInt8(at + 1)];
        at += flags & 1 ? 4 : 2;
        at += flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0;
        out.push(...contours(child).map((c) => c.map(([x, y, on]) => [x + dx, y + dy, on])));
      }
      return out;
    }
    const ends = Array.from({ length: count }, (_, i) => bytes.readUInt16BE(at + i * 2));
    at += count * 2;
    at += 2 + bytes.readUInt16BE(at);
    const total = (ends.at(-1) ?? -1) + 1;
    const flags = [];
    while (flags.length < total) {
      const flag = bytes[at++];
      flags.push(flag);
      if (flag & 8) for (let r = bytes[at++]; r > 0; r--) flags.push(flag);
    }
    const axis = (short, same) => {
      let v = 0;
      return flags.map((flag) => {
        if (flag & short) v += (flag & same ? 1 : -1) * bytes[at++];
        else if (!(flag & same)) { v += bytes.readInt16BE(at); at += 2; }
        return v;
      });
    };
    const xs = axis(2, 16);
    const ys = axis(4, 32);
    return ends.map((end, i) => {
      const out = [];
      for (let k = i ? ends[i - 1] + 1 : 0; k <= end; k++) out.push([xs[k], ys[k], flags[k] & 1]);
      return out;
    });
  };
  const font = {
    advance: (char) => bytes.readUInt16BE(hmtx + 4 * Math.min(glyphOf(char.codePointAt(0)), metrics - 1)) / unit,
    // Contornos em polígonos, em tamanhos de letra, y para cima.
    outline(char) {
      return contours(glyphOf(char.codePointAt(0))).map((points) => {
        const full = points.flatMap((p, i) => {
          const q = points[(i + 1) % points.length];
          return p[2] || q[2] ? [p] : [p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, 1]];
        });
        while (full.length && !full[0][2]) full.push(full.shift());
        const out = [];
        for (let i = 0; i < full.length; i++) {
          const p = full[i];
          if (p[2]) { out.push([p[0], p[1]]); continue; }
          const a = full[i - 1];
          const b = full[(i + 1) % full.length];
          for (let t = 0.25; t < 1; t += 0.25) out.push([0, 1].map((k) => (1 - t) ** 2 * a[k] + 2 * t * (1 - t) * p[k] + t * t * b[k]));
        }
        return out.map(([x, y]) => [x / unit, y / unit]);
      });
    },
  };
  fonts.set(name, font);
  return font;
}

function fontOf(css) {
  const size = Number(css.match(/([\d.]+(?:e-?\d+)?)px/)[1]);
  const family = css.slice(css.indexOf('px') + 2);
  const extra = ['Carlito', 'Caladea', 'Caveat'].find((name) => family.includes(name));
  if (extra) return { size, font: loadFont(`${FILES[extra]}-Regular`) };
  const kind = /mono|courier/i.test(family) ? 'mono' : /(^|[^-])serif|times/i.test(family.replace(/sans-serif/g, '')) ? 'serif' : 'sans';
  return { size, font: loadFont(`${FILES[kind]}-${/bold/.test(css) ? 'Bold' : 'Regular'}`) };
}

/** neighbors: a imagem é reduzida pelos quatro pontos vizinhos de cada lugar, e não pela média da área. */
export const reduction = { neighbors: false };

const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const times = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const area = (points) => points.reduce((sum, [x, y], i) => sum + x * points[(i + 1) % points.length][1] - points[(i + 1) % points.length][0] * y, 0);

function colorOf(css) {
  if (css.startsWith('#')) {
    const hex = css.length === 4 ? [...css.slice(1)].map((c) => c + c).join('') : css.slice(1);
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  }
  return css.match(/[\d.]+/g).slice(0, 3).map(Number);
}

const SUB = 4;
class Context {
  constructor(canvas) {
    this.canvas = canvas;
    this.stack = [];
    this.reset();
  }

  reset() {
    this.m = [1, 0, 0, 1, 0, 0];
    Object.assign(this, { fillStyle: '#000000', strokeStyle: '#000000', globalAlpha: 1, globalCompositeOperation: 'source-over', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter', font: '10px sans-serif', imageSmoothingEnabled: true });
    this.path = [];
  }

  save() { this.stack.push({ ...this, stack: null, path: null }); }
  restore() {
    const old = this.stack.pop();
    if (old) Object.assign(this, old, { stack: this.stack, path: this.path });
  }
  setTransform(...m) { this.m = m; }
  transform(...m) { this.m = times(this.m, m); }
  translate(x, y) { this.transform(1, 0, 0, 1, x, y); }
  scale(x, y) { this.transform(x, 0, 0, y, 0, 0); }
  rotate(a) { this.transform(Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0); }

  beginPath() { this.path = []; }
  moveTo(x, y) { this.path.push({ points: [[x, y]], closed: false }); }
  lineTo(x, y) { this.path.at(-1).points.push([x, y]); }
  closePath() { if (this.path.length) this.path.at(-1).closed = true; }
  curve(controls) {
    const { points } = this.path.at(-1);
    const all = [points.at(-1), ...controls];
    for (let i = 1; i <= 12; i++) {
      let level = all;
      while (level.length > 1) level = level.slice(1).map((q, k) => [0, 1].map((a) => level[k][a] + (q[a] - level[k][a]) * (i / 12)));
      points.push(level[0]);
    }
  }
  quadraticCurveTo(a, b, x, y) { this.curve([[a, b], [x, y]]); }
  bezierCurveTo(a, b, c, d, x, y) { this.curve([[a, b], [c, d], [x, y]]); }

  fill() { this.polygons(this.path.map(({ points }) => points.map((p) => apply(this.m, p))), this.fillStyle); }
  stroke() {
    const half = this.lineWidth / 2;
    const parts = [];
    const add = (points) => {
      const mapped = points.map((p) => apply(this.m, p));
      parts.push(area(mapped) < 0 ? mapped.reverse() : mapped);
    };
    const dot = ([x, y]) => add(Array.from({ length: 16 }, (_, i) => [x + half * Math.cos((i * Math.PI) / 8), y + half * Math.sin((i * Math.PI) / 8)]));
    for (const { points, closed } of this.path) {
      const line = closed ? [...points, points[0]] : points;
      line.slice(1).forEach((q, i) => {
        const p = line[i];
        const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (!length) return;
        const [nx, ny] = [(-(q[1] - p[1]) / length) * half, ((q[0] - p[0]) / length) * half];
        add([[p[0] + nx, p[1] + ny], [q[0] + nx, q[1] + ny], [q[0] - nx, q[1] - ny], [p[0] - nx, p[1] - ny]]);
        if (i || closed || this.lineCap === 'round') dot(p);
      });
      if (this.lineCap === 'round' && line.length) dot(line.at(-1));
    }
    this.polygons(parts, this.strokeStyle);
  }

  fillRect(x, y, w, h) {
    if (this.solidRect(x, y, w, h)) return;
    this.polygons([[[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map((p) => apply(this.m, p))], this.fillStyle);
  }
  // Retângulo opaco em pontos inteiros (o fundo de toda página): linha por linha, sem passar pelos polígonos.
  solidRect(x, y, w, h) {
    const [a, b] = [apply(this.m, [x, y]), apply(this.m, [x + w, y + h])];
    if (this.m[1] || this.m[2] || this.globalAlpha !== 1 || this.globalCompositeOperation !== 'source-over' || ![...a, ...b].every(Number.isInteger)) return false;
    const { width, height, data } = this.canvas;
    const [left, right] = [Math.max(0, Math.min(a[0], b[0])), Math.min(width, Math.max(a[0], b[0]))];
    const [top, bottom] = [Math.max(0, Math.min(a[1], b[1])), Math.min(height, Math.max(a[1], b[1]))];
    if (right <= left || bottom <= top) return true;
    const color = [...colorOf(this.fillStyle), 255];
    const start = (top * width + left) * 4;
    for (let p = start; p < start + (right - left) * 4; p += 4) data.set(color, p);
    for (let row = top + 1; row < bottom; row++) data.copyWithin((row * width + left) * 4, start, start + (right - left) * 4);
    return true;
  }
  clearRect() { this.canvas.data.fill(0); }

  measureText(text) {
    const { size, font } = fontOf(this.font);
    return { width: [...text].reduce((sum, char) => sum + font.advance(char), 0) * size };
  }
  fillText(text, x, y, maxWidth = Infinity) {
    const { size, font } = fontOf(this.font);
    const width = this.measureText(text).width;
    const squeeze = width > maxWidth ? maxWidth / width : 1;
    let at = x;
    const polygons = [];
    for (const char of text) {
      for (const points of font.outline(char)) polygons.push(points.map(([u, v]) => apply(this.m, [at + u * size * squeeze, y - v * size])));
      at += font.advance(char) * size * squeeze;
    }
    this.polygons(polygons, this.fillStyle);
  }

  // Polígonos (regra do número de voltas), com a borda suavizada.
  polygons(list, style) {
    const { width, height } = this.canvas;
    const color = colorOf(style);
    const edges = [];
    let [top, bottom] = [Infinity, -Infinity];
    for (const points of list) {
      points.forEach((p, i) => {
        const q = points[(i + 1) % points.length];
        if (p[1] === q[1]) return;
        edges.push(p[1] < q[1] ? [...p, ...q, 1] : [...q, ...p, -1]);
        top = Math.min(top, p[1], q[1]);
        bottom = Math.max(bottom, p[1], q[1]);
      });
    }
    edges.sort((a, b) => a[1] - b[1]);
    let next = 0;
    let live = [];
    const cover = new Float64Array(width);
    for (let y = Math.max(0, Math.floor(top)); y < Math.min(height, Math.ceil(bottom)); y++) {
      let [first, last] = [width, 0]; // os pontos desta linha em que há algo
      while (next < edges.length && edges[next][1] < y + 1) live.push(edges[next++]);
      live = live.filter((e) => e[3] > y);
      for (let k = 0; k < SUB; k++) {
        const at = y + (k + 0.5) / SUB;
        const cross = live.filter((e) => e[1] <= at && e[3] > at).map((e) => [e[0] + ((e[2] - e[0]) * (at - e[1])) / (e[3] - e[1]), e[4]]).sort((a, b) => a[0] - b[0]);
        let turn = 0;
        for (let i = 0; i < cross.length - 1; i++) {
          turn += cross[i][1];
          if (!turn) continue;
          const a = Math.max(0, cross[i][0]);
          const b = Math.min(width, cross[i + 1][0]);
          first = Math.min(first, Math.floor(a));
          last = Math.max(last, Math.ceil(b));
          for (let x = Math.floor(a); x < b; x++) cover[x] += Math.max(0, Math.min(b, x + 1) - Math.max(a, x)) / SUB;
        }
      }
      for (let x = first; x < last; x++) {
        if (cover[x] > 0.002) this.blend((y * width + x) * 4, color[0], color[1], color[2], Math.min(1, cover[x]) * this.globalAlpha);
        cover[x] = 0;
      }
    }
  }

  // Chamada para cada ponto de cada desenho: sem listas nem funções de dentro, que deixavam a suíte lenta.
  blend(p, r, g, b, alpha) {
    const { data } = this.canvas;
    const mode = this.globalCompositeOperation;
    if (alpha === 1 && mode === 'source-over') {
      data[p] = Math.round(r); data[p + 1] = Math.round(g); data[p + 2] = Math.round(b); data[p + 3] = 255;
      return;
    }
    const under = data[p + 3] / 255;
    if (mode === 'destination-out') {
      data[p + 3] = Math.round(255 * under * (1 - alpha));
      return;
    }
    if (mode === 'source-in') { // só onde já tem desenho: a cor da máscara do PDF.js
      data[p] = r; data[p + 1] = g; data[p + 2] = b;
      data[p + 3] = Math.round(255 * under * alpha);
      return;
    }
    const out = alpha + under * (1 - alpha);
    if (!out) return;
    const rest = under * (1 - alpha);
    if (mode === 'multiply') {
      r = (1 - under) * r + under * ((r * data[p]) / 255);
      g = (1 - under) * g + under * ((g * data[p + 1]) / 255);
      b = (1 - under) * b + under * ((b * data[p + 2]) / 255);
    }
    data[p] = Math.round((alpha * r + rest * data[p]) / out);
    data[p + 1] = Math.round((alpha * g + rest * data[p + 1]) / out);
    data[p + 2] = Math.round((alpha * b + rest * data[p + 2]) / out);
    data[p + 3] = Math.round(255 * out);
  }

  drawImage(source, ...args) {
    const [sx, sy, sw, sh, x, y, w, h] = args.length === 8 ? args : [0, 0, source.width, source.height, args[0], args[1], args[2] ?? source.width, args[3] ?? source.height];
    const m = times(this.m, [w / sw, 0, 0, h / sh, x, y]);
    const corners = [[0, 0], [sw, 0], [sw, sh], [0, sh]].map((p) => apply(m, p));
    const det = m[0] * m[3] - m[1] * m[2];
    const { width, height } = this.canvas;
    const [left, right] = [Math.min(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[0]))];
    const [top, bottom] = [Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[1]))];
    if (reduction.neighbors && this.imageSmoothingEnabled) {
      this.drawNeighbors(source, [sx, sy, sw, sh], m, [left, top, right, bottom]);
      return;
    }
    // Reduzindo, a média de vários pontos da origem.
    const n = this.imageSmoothingEnabled ? Math.min(8, Math.max(1, Math.round(1 / Math.sqrt(Math.abs(det))))) : 1;
    const from = source.data;
    const across = source.width;
    const [m0, m1, m2, m3, m4, m5] = m;
    const [endX, endY] = [sx + sw, sy + sh];
    const parts = n * n;
    for (let py = Math.max(0, Math.floor(top)); py < Math.min(height, Math.ceil(bottom)); py++) {
      for (let px = Math.max(0, Math.floor(left)); px < Math.min(width, Math.ceil(right)); px++) {
        let r = 0; let g = 0; let b = 0; let sum = 0;
        for (let j = 0; j < n; j++) {
          const dy = py + (j + 0.5) / n - m5;
          for (let i = 0; i < n; i++) {
            const dx = px + (i + 0.5) / n - m4;
            const u = Math.floor(sx + (m3 * dx - m2 * dy) / det);
            const v = Math.floor(sy + (m0 * dy - m1 * dx) / det);
            if (u < sx || v < sy || u >= endX || v >= endY) continue;
            const q = (v * across + u) * 4;
            const a = from[q + 3];
            r += from[q] * a; g += from[q + 1] * a; b += from[q + 2] * a;
            sum += a;
          }
        }
        if (sum) this.blend((py * width + px) * 4, r / sum, g / sum, b / sum, (sum / (parts * 255)) * this.globalAlpha);
      }
    }
  }

  // Bilinear: a cor de cada ponto vem só dos quatro da origem em volta do centro dele.
  drawNeighbors({ data, width: across }, [sx, sy, sw, sh], m, [left, top, right, bottom]) {
    const { width, height } = this.canvas;
    const det = m[0] * m[3] - m[1] * m[2];
    const [lastX, lastY] = [Math.ceil(sx + sw) - 1, Math.ceil(sy + sh) - 1];
    for (let py = Math.max(0, Math.floor(top)); py < Math.min(height, Math.ceil(bottom)); py++) {
      for (let px = Math.max(0, Math.floor(left)); px < Math.min(width, Math.ceil(right)); px++) {
        const [dx, dy] = [px + 0.5 - m[4], py + 0.5 - m[5]];
        const [u, v] = [(m[3] * dx - m[2] * dy) / det, (m[0] * dy - m[1] * dx) / det];
        if (u < 0 || v < 0 || u >= sw || v >= sh) continue;
        const [x, y] = [sx + u - 0.5, sy + v - 0.5];
        const [x0, y0] = [Math.floor(x), Math.floor(y)];
        const color = [0, 0, 0, 0];
        for (const [i, j, part] of [[0, 0, (x0 + 1 - x) * (y0 + 1 - y)], [1, 0, (x - x0) * (y0 + 1 - y)], [0, 1, (x0 + 1 - x) * (y - y0)], [1, 1, (x - x0) * (y - y0)]]) {
          const q = (Math.min(lastY, Math.max(sy, y0 + j)) * across + Math.min(lastX, Math.max(sx, x0 + i))) * 4;
          const a = data[q + 3] * part;
          for (let k = 0; k < 3; k++) color[k] += data[q + k] * a;
          color[3] += a;
        }
        const alpha = color[3];
        if (alpha) this.blend((py * width + px) * 4, color[0] / alpha, color[1] / alpha, color[2] / alpha, (alpha / 255) * this.globalAlpha);
      }
    }
  }

  getImageData(x, y, w, h) {
    const data = new Uint8ClampedArray(w * h * 4);
    const { width, height } = this.canvas;
    for (let r = Math.max(0, -y); r < h && y + r < height; r++) {
      const from = Math.max(0, x);
      const to = Math.min(width, x + w);
      if (to > from) data.set(this.canvas.data.subarray(((y + r) * width + from) * 4, ((y + r) * width + to) * 4), (r * w + from - x) * 4);
    }
    return { data, width: w, height: h };
  }
  putImageData({ data, width: w, height: h }, x, y) {
    const { width, height } = this.canvas;
    const wide = Math.min(w, width - x);
    for (let r = 0; r < Math.min(h, height - y); r++) this.canvas.data.set(data.subarray(r * w * 4, (r * w + wide) * 4), ((y + r) * width + x) * 4);
  }
}

export class Canvas {
  #width;
  #height;
  constructor(width, height) {
    this.#width = width;
    this.#height = height;
    this.clear();
  }
  clear() {
    this.data = new Uint8ClampedArray(this.#width * this.#height * 4);
    this.context = new Context(this);
  }
  get width() { return this.#width; }
  set width(v) { this.#width = v; this.clear(); }
  get height() { return this.#height; }
  set height(v) { this.#height = v; this.clear(); }
  getContext() { return this.context; }
}
export const makeCanvas = (width, height) => new Canvas(width, height);

/** Página em branco, com s pixels por ponto e o contexto já em pontos. */
export function blankPage({ width, height }, s) {
  const canvas = makeCanvas(Math.round(width * s), Math.round(height * s));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(s, 0, 0, s, 0, 0);
  ctx.fillStyle = '#000000';
  return { canvas, ctx };
}

// "JPEG" dos testes: o cabeçalho que o app lê (o tamanho, em SOF) e os pixels RGB crus. Nenhum leitor abre, mas o PDF
// leva os bytes como estão, e o teste lê os pixels de volta (pixelsOf).
export function jpegOf({ width, height, data }) {
  const out = new Uint8Array(21 + width * height * 3);
  out.set([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
  for (let p = 0, q = 21; p < data.length; p += 4) for (let c = 0; c < 3; c++) out[q++] = data[p + c];
  return out;
}
export function pixelsOf(jpeg) {
  const height = (jpeg[7] << 8) | jpeg[8];
  const width = (jpeg[9] << 8) | jpeg[10];
  const canvas = makeCanvas(width, height);
  for (let p = 0, q = 21; p < canvas.data.length; p += 4) {
    for (let c = 0; c < 3; c++) canvas.data[p + c] = jpeg[q++];
    canvas.data[p + 3] = 255;
  }
  return canvas;
}
