// Apaga uma parte de um JPEG sem recomprimir o resto (#59). Os coeficientes são lidos do arquivo e gravados de novo como
// estão: os blocos de 8 x 8 à vista saem iguais, e os de fora ficam lisos. No bloco que a borda atravessa, só os pontos de
// fora são trocados (pela cor do ponto à vista mais perto), e ele é refeito com a mesma tabela de quantização. Tamanho,
// cores, perfil e tipo (inclusive CMYK) continuam os mesmos. O progressivo sai em ordem comum.
import * as jpeg from './jpeg-clean.js';

const { cleanJpeg, JpegError } = jpeg;
// Numa aba que abriu na versão anterior e já leu um Word, o jpeg-clean.js é o antigo e não tem estas: a página sai como imagem.
const missing = () => { throw new JpegError('leitura do JPEG indisponível nesta aba'); };
const { readFrame = missing, readHuffman = missing, readScan = missing, splitScan = missing } = jpeg;

const MAX_SAMPLES = 120e6; // coeficientes na memória, de todas as cores
const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const COS = Array.from({ length: 8 }, (_, x) => Float64Array.from({ length: 8 }, (_, u) => Math.cos(((2 * x + 1) * u * Math.PI) / 16) * (u ? 0.5 : Math.SQRT1_2 / 2)));

/** Os pedaços de um JPEG já limpo: tabelas, cabeçalho e coeficientes. */
function readCoefficients(bytes) {
  const quant = [];
  const tables = [];
  const apps = [];
  let frame = null;
  let size = null;
  let interval = 0;
  let i = 2;
  for (;;) {
    const marker = bytes[i + 1];
    if (marker === 0xd9) break;
    const length = (bytes[i + 2] << 8) | bytes[i + 3];
    const data = bytes.subarray(i + 4, i + 2 + length);
    const whole = bytes.subarray(i, i + 2 + length);
    i += 2 + length;
    if (marker >= 0xe0 && marker <= 0xef) apps.push(whole);
    else if (marker === 0xdb) {
      for (let k = 0; k < data.length;) {
        const wide = data[k] >> 4;
        const table = new Uint16Array(64);
        for (let n = 0; n < 64; n++) table[n] = wide ? (data[k + 1 + n * 2] << 8) | data[k + 2 + n * 2] : data[k + 1 + n];
        // Trocada entre um scan e outro, a tabela valeria só para uma parte.
        const known = quant[data[k] & 15];
        if (known && size?.started && known.some((v, n) => v !== table[n])) throw new JpegError('tabela trocada no meio');
        quant[data[k] & 15] = table;
        k += 1 + 64 * (wide + 1);
      }
    } else if (marker === 0xc4) readHuffman(data, tables);
    else if (marker === 0xdd) interval = (data[0] << 8) | data[1];
    else if (marker >= 0xc0 && marker <= 0xc2) {
      frame = readFrame(data, marker === 0xc2);
      size = { height: (data[1] << 8) | data[2], width: (data[3] << 8) | data[4], started: false };
      frame.components.forEach((c, n) => { c.table = data[8 + 3 * n]; });
      if (frame.components.reduce((sum, c) => sum + c.stride * c.rows * 64, 0) > MAX_SAMPLES) throw new JpegError('imagem grande demais');
      for (const c of frame.components) c.values = new Int16Array(c.stride * c.rows * 64);
    } else if (marker === 0xda) {
      size.started = true;
      const scan = readScan(data, frame, tables);
      const { parts, end } = splitScan(bytes, i, interval);
      readBlocks(bytes, parts, { ...scan, low: data.at(-1) & 15 }, frame, interval);
      i = end;
    } else if (marker === 0xdc) throw new JpegError('número de linhas no fim');
  }
  return { quant, apps, frame, ...size };
}

function readBlocks(bytes, ranges, { parts, first, last, refine, low }, frame, interval) {
  const single = parts.length === 1;
  const only = parts[0].component;
  const unitsX = single ? only.blocksX : frame.mcusX;
  const units = unitsX * (single ? only.blocksY : frame.mcusY);
  const step = interval || units;
  let bits = 0;
  let ready = 0;
  let pos = 0;
  let end = 0;
  const fill = () => {
    while (ready <= 24) {
      let byte = 0;
      if (pos < end) { byte = bytes[pos]; pos += byte === 0xff ? 2 : 1; }
      bits |= byte << (24 - ready);
      ready += 8;
    }
  };
  const take = (n) => {
    if (!n) return 0;
    if (ready < n) fill();
    const value = bits >>> (32 - n);
    bits = n > 31 ? 0 : bits << n;
    ready -= n;
    return value;
  };
  const signed = (n) => {
    const value = take(n);
    return n && value < 1 << (n - 1) ? value - (1 << n) + 1 : value;
  };
  const symbol = (table) => {
    if (ready < 16) fill();
    const entry = table[bits >>> 16];
    bits <<= entry >> 8;
    ready -= entry >> 8;
    return entry & 0xff;
  };
  let run = 0;
  const block = (part, x, y) => {
    const { component: c, dc, ac } = part;
    const base = (y * c.stride + x) * 64;
    const { values } = c;
    if (first === 0) {
      if (refine) values[base] |= take(1) << low;
      else { part.previous += signed(symbol(dc)); values[base] = part.previous << low; }
    }
    if (!last) return;
    if (!frame.progressive) {
      for (let k = 1; k < 64; k++) {
        const code = symbol(ac);
        const n = code & 15;
        if (!n) { if (code !== 0xf0) return; k += 15; continue; }
        k += code >> 4;
        values[base + k] = signed(n);
      }
      return;
    }
    const bump = (at) => { if (take(1) && !(values[at] & (1 << low))) values[at] += values[at] > 0 ? 1 << low : -(1 << low); };
    let k = first;
    if (!run) {
      for (; k <= last; k++) {
        const code = symbol(ac);
        const n = code & 15;
        let zeros = code >> 4;
        if (!n && zeros < 15) { run = (1 << zeros) + take(zeros); break; }
        const value = !n ? 0 : refine ? (take(1) ? 1 : -1) : signed(n);
        if (!refine) k += zeros;
        else {
          for (; k <= last; k++) {
            if (values[base + k]) bump(base + k);
            else if (zeros-- === 0) break;
          }
        }
        if (n && k <= last) values[base + k] = value * (1 << low);
      }
    }
    if (run) {
      if (refine) for (; k <= last; k++) if (values[base + k]) bump(base + k);
      run--;
    }
  };
  let unit = 0;
  for (const [from, to] of ranges) {
    bits = ready = run = 0;
    pos = from;
    end = to;
    for (const part of parts) part.previous = 0;
    for (let n = 0; n < step && unit < units; n++, unit++) {
      const ux = unit % unitsX;
      const uy = Math.floor(unit / unitsX);
      if (single) block(parts[0], ux, uy);
      else for (const part of parts) for (let v = 0; v < part.component.v; v++) for (let h = 0; h < part.component.h; h++) block(part, ux * part.component.h + h, uy * part.component.v + v);
    }
  }
}

// ---------- Escrita ----------

const sizeOf = (value) => 32 - Math.clz32(Math.abs(value));

// Percorre os símbolos de um bloco, na ordem em que são gravados.
function eachSymbol(values, base, previous, dc, ac) {
  const diff = values[base] - previous;
  dc(sizeOf(diff), diff);
  let zeros = 0;
  for (let k = 1; k < 64; k++) {
    const value = values[base + k];
    if (!value) { zeros++; continue; }
    for (; zeros > 15; zeros -= 16) ac(0xf0, 0);
    ac((zeros << 4) | sizeOf(value), value);
    zeros = 0;
  }
  if (zeros) ac(0, 0);
}

// Tabela de Huffman para estas contagens, com códigos de até 16 bits (ITU T.81, anexo K.2).
function huffman(counts) {
  const freq = [...counts, 1]; // o 257º reserva o código só de bits 1
  const size = new Array(257).fill(0);
  const next = new Array(257).fill(-1);
  for (;;) {
    let a = -1;
    let b = -1;
    for (let i = 0; i < 257; i++) {
      if (!freq[i]) continue;
      if (a < 0 || freq[i] <= freq[a]) { b = a; a = i; } else if (b < 0 || freq[i] <= freq[b]) b = i;
    }
    if (b < 0) break;
    freq[a] += freq[b];
    freq[b] = 0;
    for (size[a]++; next[a] >= 0; size[a]++) a = next[a];
    next[a] = b;
    for (size[b]++; next[b] >= 0; size[b]++) b = next[b];
  }
  const bits = new Array(258).fill(0);
  for (const n of size) if (n) bits[n]++;
  for (let i = 257; i > 16; i--) {
    while (bits[i] > 0) {
      let j = i - 2;
      while (!bits[j]) j--;
      bits[i] -= 2;
      bits[i - 1]++;
      bits[j + 1] += 2;
      bits[j]--;
    }
  }
  let longest = 16;
  while (!bits[longest]) longest--;
  bits[longest]--;
  const symbols = Array.from({ length: 256 }, (_, i) => i).filter((i) => size[i]).sort((a, b) => size[a] - size[b] || a - b);
  const codes = new Uint32Array(256);
  const lengths = new Uint8Array(256);
  let code = 0;
  let at = 0;
  for (let n = 1; n <= 16; n++) {
    for (let k = 0; k < bits[n]; k++) { codes[symbols[at]] = code++; lengths[symbols[at++]] = n; }
    code <<= 1;
  }
  return { codes, lengths, data: Uint8Array.from([...bits.slice(1, 17), ...symbols]) };
}

function write({ quant, apps, frame, width, height }) {
  const { components, mcusX, mcusY } = frame;
  const single = components.length === 1;
  // Na ordem do arquivo: uma cor só vai bloco a bloco; várias, intercaladas.
  const walk = (visit) => {
    const previous = components.map(() => 0);
    const each = (n, x, y) => {
      const c = components[n];
      const base = (y * c.stride + x) * 64;
      visit(c, n, base, previous[n]);
      previous[n] = c.values[base];
    };
    if (single) {
      const [c] = components;
      for (let y = 0; y < c.blocksY; y++) for (let x = 0; x < c.blocksX; x++) each(0, x, y);
      return;
    }
    for (let my = 0; my < mcusY; my++) {
      for (let mx = 0; mx < mcusX; mx++) {
        components.forEach((c, n) => { for (let v = 0; v < c.v; v++) for (let h = 0; h < c.h; h++) each(n, mx * c.h + h, my * c.v + v); });
      }
    }
  };
  const counts = [0, 1, 2, 3].map(() => new Array(256).fill(0)); // DC e AC da primeira cor, e das outras
  const pair = (n) => (n ? 2 : 0);
  walk((c, n, base, previous) => eachSymbol(c.values, base, previous, (s) => { counts[pair(n)][s]++; }, (s) => { counts[pair(n) + 1][s]++; }));
  const tables = counts.map((list, n) => (n < 2 || !single ? huffman(list) : null));

  let out = new Uint8Array(1 << 16);
  let at = 0;
  const byte = (b) => {
    if (at === out.length) { const more = new Uint8Array(out.length * 2); more.set(out); out = more; }
    out[at++] = b;
  };
  const segment = (marker, ...parts) => {
    const length = parts.reduce((sum, part) => sum + part.length, 2);
    for (const b of [0xff, marker, length >> 8, length & 255]) byte(b);
    for (const part of parts) for (const b of part) byte(b);
  };
  byte(0xff); byte(0xd8);
  for (const app of apps) for (const b of app) byte(b);
  let wide = false;
  quant.forEach((table, n) => {
    if (!table) return;
    const big = table.some((v) => v > 255);
    wide ||= big;
    segment(0xdb, [(big ? 16 : 0) | n], big ? [...table].flatMap((v) => [v >> 8, v & 255]) : table);
  });
  segment(wide ? 0xc1 : 0xc0, [8, height >> 8, height & 255, width >> 8, width & 255, components.length], ...components.map((c) => [c.id, (c.h << 4) | c.v, c.table]));
  tables.forEach((table, n) => { if (table) segment(0xc4, [((n & 1) << 4) | (n >> 1)], table.data); });
  segment(0xda, [components.length], ...components.map((c, n) => [c.id, n ? 0x11 : 0]), [0, 63, 0]);
  let bits = 0;
  let ready = 0;
  const put = (value, n) => {
    for (let k = n - 1; k >= 0; k--) {
      bits = (bits << 1) | ((value >> k) & 1);
      if (++ready === 8) {
        byte(bits);
        if (bits === 0xff) byte(0);
        bits = ready = 0;
      }
    }
  };
  const coded = (table) => (symbol, value) => {
    put(table.codes[symbol], table.lengths[symbol]);
    const n = symbol & 15;
    if (n) put(value < 0 ? value + (1 << n) - 1 : value, n);
  };
  const writers = tables.map((table) => table && coded(table));
  walk((c, n, base, previous) => eachSymbol(c.values, base, previous, writers[pair(n)], writers[pair(n) + 1]));
  while (ready) put(1, 1);
  byte(0xff); byte(0xd9);
  return out.slice(0, at);
}

// ---------- A parte de fora ----------

/**
 * @param {Uint8Array} bytes
 * @param {(y0: number, y1: number) => [number, number] | null} span os pontos à vista de uma faixa de linhas: do primeiro
 *   ao último (sem ele), ou null quando não há nenhum
 * @returns {Uint8Array} o JPEG, do mesmo tamanho, só com o que está à vista
 * @throws {JpegError}
 */
export function trimJpeg(bytes, span) {
  const image = readCoefficients(cleanJpeg(bytes));
  const { quant, frame } = image;
  const maxH = Math.max(...frame.components.map((c) => c.h));
  const maxV = Math.max(...frame.components.map((c) => c.v));
  for (const c of frame.components) {
    const table = quant[c.table];
    if (!table) throw new JpegError('sem tabela de quantização');
    const [sx, sy] = [maxH / c.h, maxV / c.v];
    const seenRows = new Set(); // linhas de blocos com alguma coisa à vista
    for (let by = 0; by < c.rows; by++) {
      const rows = Array.from({ length: 8 }, (_, y) => {
        const seen = span((by * 8 + y) * sy, (by * 8 + y + 1) * sy);
        return seen && [Math.floor(seen[0] / sx), Math.ceil(seen[1] / sx)];
      });
      let [first, last] = [-1, -1];
      const away = [];
      for (let bx = 0; bx < c.stride; bx++) {
        const base = (by * c.stride + bx) * 64;
        const inside = rows.map((seen) => (seen ? [Math.max(0, seen[0] - bx * 8), Math.min(8, seen[1] - bx * 8)] : [0, 0]));
        if (inside.every(([a, b]) => a >= b)) { away.push(bx); continue; }
        if (!inside.every(([a, b]) => a === 0 && b === 8)) patch(c.values, base, table, inside);
        if (first < 0) first = bx;
        last = bx;
      }
      if (first < 0) continue;
      seenRows.add(by);
      // O bloco de fora fica liso, com a cor média do bloco à vista mais perto dele.
      for (const bx of away) flatten(c.values, (by * c.stride + bx) * 64, c.values[(by * c.stride + (bx < first ? first : last)) * 64]);
    }
    const [top] = seenRows;
    const bottom = [...seenRows].at(-1);
    for (let by = 0; by < c.rows; by++) {
      if (seenRows.has(by)) continue;
      const near = seenRows.size ? (by < top ? top : bottom) : -1;
      for (let bx = 0; bx < c.stride; bx++) flatten(c.values, (by * c.stride + bx) * 64, near < 0 ? 0 : c.values[(near * c.stride + bx) * 64]);
    }
  }
  return write(image);
}

function flatten(values, base, dc) {
  values.fill(0, base, base + 64);
  values[base] = dc;
}

const block = new Float64Array(64);
const half = new Float64Array(64);
function patch(values, base, table, inside) {
  // Coeficientes → pontos.
  block.fill(0);
  for (let k = 0; k < 64; k++) block[ZIGZAG[k]] = values[base + k] * table[k];
  for (let v = 0; v < 8; v++) for (let x = 0; x < 8; x++) { let s = 0; for (let u = 0; u < 8; u++) s += block[v * 8 + u] * COS[x][u]; half[v * 8 + x] = s; }
  for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) { let s = 0; for (let v = 0; v < 8; v++) s += half[v * 8 + x] * COS[y][v]; block[y * 8 + x] = s; }
  const full = inside.map(([a, b]) => a < b);
  for (let y = 0; y < 8; y++) {
    if (!full[y]) continue;
    const [a, b] = inside[y];
    for (let x = 0; x < a; x++) block[y * 8 + x] = block[y * 8 + a];
    for (let x = b; x < 8; x++) block[y * 8 + x] = block[y * 8 + b - 1];
  }
  for (let y = 0; y < 8; y++) {
    if (full[y]) continue;
    let near = -1;
    for (let k = 0; k < 8; k++) if (full[k] && (near < 0 || Math.abs(k - y) < Math.abs(near - y))) near = k;
    for (let x = 0; x < 8; x++) block[y * 8 + x] = block[near * 8 + x];
  }
  // Pontos → coeficientes, com a mesma tabela.
  for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) { let s = 0; for (let x = 0; x < 8; x++) s += block[y * 8 + x] * COS[x][u]; half[y * 8 + u] = s; }
  for (let k = 0; k < 64; k++) {
    const u = ZIGZAG[k] & 7;
    const v = ZIGZAG[k] >> 3;
    let s = 0;
    for (let y = 0; y < 8; y++) s += half[y * 8 + u] * COS[y][v];
    const limit = k ? 1023 : 2047;
    values[base + k] = Math.max(-limit, Math.min(limit, Math.round(s / table[k])));
  }
}
