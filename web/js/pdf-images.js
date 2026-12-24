// Imagens de um PDF que vai para outro (#59): saem os metadados, os comentários, a miniatura e o que vem depois do fim
// da imagem, em qualquer formato, sem recomprimir; a que atravessa a borda da página (shapes, de pdf-trim.js) fica com
// os pontos de fora apagados. Ela não é cortada: continua do mesmo tamanho, e os pontos de fora repetem a cor do ponto à
// vista mais perto, para a posição e a borda não mudarem.
//
// Por formato: sem perda (Flate, LZW, RunLength, em letras ou solta) é regravada em Flate; JPEG, limpo por
// jpeg-clean.js e apagado nos coeficientes (jpeg-trim.js); JPEG 2000 fica só com as caixas que mudam a imagem; fax
// (CCITT) e JBIG2 são cortados no fim da imagem, e o fax nunca passa da última linha à vista (fax-rows.js). O que não dá
// para limpar com certeza não vai: a página dela sai como imagem.
import { Parser, PdfDict, PdfName, PdfStream, unpredict, formatName, formatNumber, formatString } from './pdf-reader.js';
import { annotationForms, decodeContent, pageMarks, breather } from './pdf-usage.js';
import { cleanJpeg } from './jpeg-clean.js';
import { faxEnd } from './fax-rows.js';

const MAX_BYTES = 512 * 1024 * 1024; // de uma imagem descompactada
const TINY = 1e-6; // arredondamento das contas, em pontos da imagem

class NotClean extends Error {}

export async function deflate(data) {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function joined(parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

// ---------- Flate ----------

// Quantos bytes saem, sem guardar nada; -1 se os dados não terminam exatamente onde deviam.
async function flateSize(data) {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return size;
      size += value.length;
      if (size > MAX_BYTES) { reader.cancel().catch(() => {}); return Infinity; }
    }
  } catch { return -1; }
}

const LENGTHS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCES = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/**
 * Descompacta até o fim dos dados, até o limite ou até onde der. O do navegador não serve quando sobra algo depois do fim:
 * ele entrega só uma parte.
 */
export function inflateUpTo(data, limit) {
  let out = new Uint8Array(Math.min(limit, Math.max(1024, data.length * 4)));
  let size = 0;
  let at = data.length > 2 && (data[0] & 15) === 8 && ((data[0] << 8) | data[1]) % 31 === 0 ? 2 : 0;
  let bits = 0;
  let count = 0;
  const END = {};
  const take = (n) => {
    while (count < n) {
      if (at >= data.length) throw END;
      bits |= data[at++] << count;
      count += 8;
    }
    const value = bits & ((1 << n) - 1);
    bits >>>= n;
    count -= n;
    return value;
  };
  const put = (b) => {
    if (size === limit) throw END;
    if (size === out.length) { const more = new Uint8Array(Math.min(limit, size * 2)); more.set(out); out = more; }
    out[size++] = b;
  };
  const table = (lengths) => {
    const counts = new Uint16Array(16);
    for (const n of lengths) counts[n]++;
    counts[0] = 0;
    const offsets = new Uint16Array(17);
    for (let n = 1; n < 16; n++) offsets[n + 1] = offsets[n] + counts[n];
    const symbols = new Uint16Array(lengths.length);
    lengths.forEach((n, symbol) => { if (n) symbols[offsets[n]++] = symbol; });
    return { counts, symbols };
  };
  const symbol = ({ counts, symbols }) => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let n = 1; n < 16; n++) {
      code |= take(1);
      if (code - counts[n] < first) return symbols[index + code - first];
      index += counts[n];
      first = (first + counts[n]) << 1;
      code <<= 1;
    }
    throw END;
  };
  try {
    for (let last = 0; !last;) {
      last = take(1);
      const type = take(2);
      if (type === 3) break;
      if (type === 0) {
        bits = count = 0;
        if (at + 4 > data.length) break;
        const length = data[at] | (data[at + 1] << 8);
        if ((length ^ 0xffff) !== (data[at + 2] | (data[at + 3] << 8))) break;
        at += 4;
        for (let i = 0; i < length; i++) put(take(8));
        continue;
      }
      let codes;
      let far;
      if (type === 1) {
        codes = table(Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)));
        far = table(new Array(30).fill(5));
      } else {
        const [a, b, c] = [take(5) + 257, take(5) + 1, take(4) + 4];
        const small = new Array(19).fill(0);
        for (let i = 0; i < c; i++) small[ORDER[i]] = take(3);
        const lead = table(small);
        const lengths = [];
        while (lengths.length < a + b) {
          const code = symbol(lead);
          if (code < 16) lengths.push(code);
          else {
            const value = code === 16 ? lengths.at(-1) ?? 0 : 0;
            for (let n = code === 16 ? 3 + take(2) : code === 17 ? 3 + take(3) : 11 + take(7); n; n--) lengths.push(value);
          }
        }
        codes = table(lengths.slice(0, a));
        far = table(lengths.slice(a, a + b));
      }
      for (;;) {
        const code = symbol(codes);
        if (code < 256) { put(code); continue; }
        if (code === 256) break;
        if (code > 285) throw END;
        const length = LENGTHS[code - 257] + take(LENGTH_BITS[code - 257]);
        const slot = symbol(far);
        if (slot > 29) throw END;
        const distance = DISTANCES[slot] + take(slot < 4 ? 0 : (slot >> 1) - 1);
        if (distance > size) throw END;
        for (let i = 0; i < length; i++) put(out[size - distance]);
      }
    }
  } catch (err) { if (err !== END) throw err; }
  return out.subarray(0, size);
}

// ---------- A parte à vista ----------

/**
 * De uma parte da imagem (polígono convexo num quadrado de lado 1), os pontos à vista por faixa de linhas.
 * @returns {(y0: number, y1: number) => [number, number] | null} o primeiro e o último (sem ele); conta o que a borda corta no meio
 */
export function spanOf(shape, width, height) {
  let points = shape.map(([x, y]) => [x * width, (1 - y) * height]); // a primeira linha é a do alto
  // Só encosta na borda, mais fina que o arredondamento: vale o ponto inteiro em que ela está, e não nenhum.
  const box = [width, height].map((size, k) => {
    const [low, high] = [Math.min(...points.map((p) => p[k])), Math.max(...points.map((p) => p[k]))];
    if (high - low > 3 * TINY) return [low, high, false];
    const at = Math.min(size - 1, Math.max(0, Math.floor((low + high) / 2)));
    return [at, at + 1, true];
  });
  if (points.length && box.some(([, , thin]) => thin)) points = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([i, j]) => [box[0][i], box[1][j]]);
  return (from, to) => {
    const y0 = Math.min(from, height - 1) + TINY;
    const y1 = Math.min(to, height) - TINY;
    let low = Infinity;
    let high = -Infinity;
    const see = (x) => { low = Math.min(low, x); high = Math.max(high, x); };
    points.forEach(([ax, ay], i) => {
      const [bx, by] = points[(i + 1) % points.length];
      if (ay >= y0 && ay <= y1) see(ax);
      for (const y of [y0, y1]) if ((ay < y) !== (by < y)) see(ax + ((bx - ax) * (y - ay)) / (by - ay));
    });
    if (low > high) return null;
    low = Math.floor(low + TINY);
    high = Math.ceil(high - TINY);
    if (high <= 0 || low >= width) return null;
    // Inteira daquele lado: vale também para o que o formato guarda além do último ponto.
    return [low <= 0 ? 0 : low, high >= width ? 1e9 : high];
  };
}

// Apaga, nas amostras, os pontos fora da parte à vista. bits: por ponto.
function blank(samples, width, height, bits, shape) {
  const span = spanOf(shape, width, height);
  const row = Math.ceil((width * bits) / 8);
  const out = samples.slice();
  const wide = bits % 8 === 0;
  const size = bits / 8;
  const copy = (line, from, to) => {
    if (wide) { for (let k = 0; k < size; k++) out[line + to * size + k] = out[line + from * size + k]; return; }
    for (let k = 0; k < bits; k++) {
      const [a, b] = [from * bits + k, to * bits + k];
      const bit = (out[line + (a >> 3)] >> (7 - (a & 7))) & 1;
      out[line + (b >> 3)] = (out[line + (b >> 3)] & ~(128 >> (b & 7))) | (bit ? 128 >> (b & 7) : 0);
    }
  };
  let last = -1;
  const empty = [];
  const rows = Math.min(height, Math.floor(out.length / row));
  for (let y = 0; y < rows; y++) {
    const seen = span(y, y + 1);
    if (!seen) { empty.push(y); continue; }
    const [a, b] = [seen[0], Math.min(width, seen[1])];
    for (let x = 0; x < a; x++) copy(y * row, a, x);
    for (let x = b; x < width; x++) copy(y * row, b - 1, x);
    // Os bits que sobram no fim da linha não aparecem.
    if (width * bits % 8) out[y * row + row - 1] &= 0xff << (8 - (width * bits % 8));
    last = y;
    while (empty.length) out.copyWithin(empty.pop() * row, y * row, (y + 1) * row);
  }
  if (last < 0) return new Uint8Array(row * height);
  for (const y of empty) out.copyWithin(y * row, last * row, (last + 1) * row);
  return out.subarray(0, rows * row);
}

// ---------- JPEG 2000 ----------

const u16 = (data, at) => (data[at] << 8) | data[at + 1];
const u32 = (data, at) => ((data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3]) >>> 0;
const be32 = (n) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];

// Os dados da imagem, sem comentário e sem o que vem depois do fim.
function cleanCodestream(data) {
  if (u16(data, 0) !== 0xff4f || u16(data, 2) !== 0xff51) throw new NotClean('JPEG 2000 sem começo');
  const out = [data.subarray(0, 2)];
  let i = 2;
  // Um cabeçalho, até o marcador que o encerra; devolve quantos bytes saíram.
  const header = (stop) => {
    let gone = 0;
    for (;;) {
      if (i + 4 > data.length) throw new NotClean('JPEG 2000 cortado');
      const marker = u16(data, i);
      if (marker === stop) return gone;
      const size = 2 + u16(data, i + 2);
      if (marker < 0xff51 || marker > 0xff64 || size < 4 || i + size > data.length) throw new NotClean('JPEG 2000 com marcador desconhecido');
      // COM: comentário. TLM: só o tamanho dos pedaços, que muda quando um comentário sai.
      if (marker === 0xff64 || marker === 0xff55) gone += size;
      else out.push(data.subarray(i, i + size));
      i += size;
    }
  };
  header(0xff90);
  let parts = 0;
  while (i + 12 <= data.length && u16(data, i) === 0xff90) {
    const start = i;
    const length = u32(data, i + 6);
    const head = data.slice(i, i + 12);
    out.push(head);
    i += 12;
    const gone = header(0xff93);
    let end = length ? start + length : data.length;
    if (!length) { // até o fim da imagem: o último FF D9 que não está dentro dos dados
      end = i + 2;
      while (end + 1 < data.length && !(data[end] === 0xff && data[end + 1] > 0x8f)) end++;
      if (end + 1 >= data.length) end = data.length;
    }
    if (end < i) throw new NotClean('JPEG 2000 com tamanho errado');
    end = Math.min(end, data.length);
    if (length) head.set(be32(length - gone), 6);
    out.push(data.subarray(i, end));
    i = end;
    parts++;
  }
  if (!parts) throw new NotClean('JPEG 2000 sem imagem');
  out.push(Uint8Array.of(0xff, 0xd9));
  return joined(out);
}

const JP2_BOXES = new Set(['jP  ', 'ftyp', 'jp2h', 'jp2c']);
const HEADER_BOXES = new Set(['ihdr', 'bpcc', 'colr', 'pclr', 'cmap', 'cdef']);

export function cleanJpx(data) {
  if (u16(data, 0) === 0xff4f) return cleanCodestream(data);
  const boxes = (from, to, allowed) => {
    const out = [];
    for (let i = from; i + 8 <= to;) {
      let size = u32(data, i);
      const type = String.fromCharCode(...data.subarray(i + 4, i + 8));
      let head = 8;
      if (size === 1) { size = u32(data, i + 8) * 2 ** 32 + u32(data, i + 12); head = 16; }
      if (size === 0) size = to - i;
      if (size < head || (i + size > to && type !== 'jp2c')) break; // resto que não é caixa: fica de fora
      const end = Math.min(to, i + size);
      if (allowed.has(type)) {
        const body = type === 'jp2h' ? joined(boxes(i + head, end, HEADER_BOXES)) : type === 'jp2c' ? cleanCodestream(data.subarray(i + head, end)) : data.subarray(i + head, end);
        out.push(Uint8Array.of(...be32(body.length + 8), ...data.subarray(i + 4, i + 8)), body);
        if (type === 'jp2c') break; // uma imagem só
      }
      i = end;
    }
    return out;
  };
  const out = boxes(0, data.length, JP2_BOXES);
  const last = out.at(-2);
  if (!last || String.fromCharCode(...last.subarray(4)) !== 'jp2c') throw new NotClean('JPEG 2000 sem imagem');
  return joined(out);
}

// ---------- Fax e JBIG2 ----------

let decoder = null;
async function decodeBits(args, data, globals) {
  decoder ??= import('./pdfjs-decoders/jbig2_nowasm_fallback.js').then((file) => file.default());
  const run = await decoder.catch((err) => { decoder = null; throw err; });
  // Daqui até o _free, nada de await: depois de uma imagem grande o guarda troca de decodificador (guard.js).
  const at = run._malloc(data.length);
  let extra = 0;
  try {
    run.writeArrayToMemory(data, at);
    if (globals?.length) {
      extra = run._malloc(globals.length);
      run.writeArrayToMemory(globals, extra);
      run.writeArrayToMemory(data, at); // o guarda confere os bytes escritos por último
    }
    const [width, height] = args;
    if (args.length > 2) run._ccitt_decode(at, data.length, ...args);
    else run._jbig2_decode(at, data.length, width, height, extra, globals?.length ?? 0);
    const image = run.imageData;
    run.imageData = null;
    if (!image || image.length !== Math.ceil(width / 8) * height) throw new NotClean('imagem de 1 bit sem leitura');
    return new Uint8Array(image.buffer, image.byteOffset, image.length).slice();
  } finally {
    run._free(at);
    if (extra) run._free(extra);
  }
}

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

const EOFB = '000000000001000000000001'; // o fim de um fax do grupo 4

// Só as linhas que a imagem mostra, com a marca do fim quando os dados tinham uma; null: não dá para cortar com certeza.
async function cutFax(data, args, more) {
  const [, height, k, , align, , columns] = args;
  const found = faxEnd(data, { k, columns, height, align: !!align });
  if (!found) return null;
  const size = Math.ceil(found.bits / 8);
  const rest = data.subarray(size);
  if (rest.length <= 2 && rest.every((b) => [0, 10, 13].includes(b))) return data;
  let cut = data.slice(0, size);
  if (found.bits & 7) cut[size - 1] &= 0xff << (8 - (found.bits & 7));
  if (found.marked) return cut;
  if (k < 0 && more) {
    cut = joined([cut, new Uint8Array(4)]);
    [...EOFB].forEach((bit, i) => { if (bit === '1') cut[(found.bits + i) >> 3] |= 128 >> ((found.bits + i) & 7); });
    cut = cut.subarray(0, Math.ceil((found.bits + 24) / 8));
  }
  return same(await decodeBits(args, cut).catch(() => []), await decodeBits(args, data)) ? cut : null;
}

const JBIG2_PARTS = new Set([0, 4, 6, 7, 16, 20, 22, 23, 36, 38, 39, 40, 42, 43, 48, 49, 50, 53]);

export function cleanJbig2(data) {
  const out = [];
  let i = 0;
  let kept = 0;
  while (i + 11 <= data.length) {
    const start = i;
    const number = u32(data, i);
    const flags = data[i + 4];
    i += 5;
    let count = data[i] >> 5;
    if (count === 7) {
      count = u32(data, i) & 0x1fffffff;
      i += 4 + Math.ceil((count + 1) / 8);
    } else i++;
    i += count * (number <= 256 ? 1 : number <= 65536 ? 2 : 4) + (flags & 0x40 ? 4 : 1);
    if (i + 4 > data.length) break;
    const size = u32(data, i);
    i += 4;
    const type = flags & 63;
    if (size === 0xffffffff) throw new NotClean('JBIG2 sem tamanho');
    if (type > 62 || i + size > data.length) {
      if (!JBIG2_PARTS.has(type) || !size) break;
      if (kept) break; // sobra que não é um pedaço da imagem
      throw new NotClean('JBIG2 cortado');
    }
    i += size;
    if (JBIG2_PARTS.has(type)) { out.push(data.subarray(start, i)); kept++; }
    if (type === 49 || type === 51) break; // fim da página, ou do arquivo
  }
  if (!kept && data.length) throw new NotClean('JBIG2 sem imagem');
  return joined(out);
}

// ---------- Uma imagem ----------

const GENERIC = new Set(['FlateDecode', 'LZWDecode', 'ASCII85Decode', 'ASCIIHexDecode', 'RunLengthDecode']);
const SHORT = {
  Fl: 'FlateDecode', LZW: 'LZWDecode', A85: 'ASCII85Decode', AHx: 'ASCIIHexDecode', RL: 'RunLengthDecode', DCT: 'DCTDecode', CCF: 'CCITTFaxDecode',
  BPC: 'BitsPerComponent', CS: 'ColorSpace', D: 'Decode', DP: 'DecodeParms', F: 'Filter', H: 'Height', IM: 'ImageMask', I: 'Interpolate', W: 'Width',
  G: 'DeviceGray', RGB: 'DeviceRGB', CMYK: 'DeviceCMYK',
};
const listOf = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);

// Quantos valores por ponto; 0 quando não dá para saber.
function channelsOf(doc, value, named, depth = 0) {
  const space = doc.resolve(value);
  if (depth > 4) return 0;
  const list = Array.isArray(space) ? space.map((item) => doc.resolve(item)) : [space];
  const kind = list[0]?.value;
  switch (kind === 'I' ? 'Indexed' : SHORT[kind] ?? kind) { // I sozinho também é a chave Interpolate
    case 'DeviceGray': case 'CalGray': case 'Separation': case 'Indexed': return 1;
    case 'DeviceRGB': case 'CalRGB': case 'Lab': return 3;
    case 'DeviceCMYK': return 4;
    case 'ICCBased': return Number(doc.resolve(list[1]?.dict?.get('N'))) || 0;
    case 'DeviceN': return Array.isArray(list[1]) ? list[1].length : 0;
    default: return list.length === 1 && kind && named ? channelsOf(doc, named(kind), null, depth + 1) : 0;
  }
}

/**
 * @param {object} doc
 * @param {PdfDict} dict com as chaves por extenso
 * @param {Uint8Array} data
 * @param {number[][] | null} shape a parte à vista, quando não é a imagem inteira
 * @param {(name: string) => unknown} [named] cor pelo nome, na imagem embutida
 * @returns {Promise<{data: Uint8Array, filter: string | null, params: PdfDict | null} | null>} null: nada a tirar
 */
async function cleanData(doc, dict, data, shape, named) {
  const get = (key) => doc.resolve(dict.get(key));
  if (dict.has('F') && !(get('F') instanceof PdfName)) throw new NotClean('imagem em outro arquivo');
  const [width, height] = [get('Width'), get('Height')];
  if (![width, height].every((v) => Number.isInteger(v) && v > 0)) throw new NotClean('imagem sem tamanho');
  const filters = listOf(get('Filter')).map((item) => doc.resolve(item)?.value).map((name) => SHORT[name] ?? name);
  const params = listOf(get('DecodeParms')).map((item) => doc.resolve(item)).map((item) => (item instanceof PdfDict ? new PdfDict([...item].map(([key, v]) => [key, doc.resolve(v)])) : null));
  const codec = filters.findIndex((name) => !GENERIC.has(name));
  if (codec >= 0 && codec !== filters.length - 1) throw new NotClean('filtros fora de ordem');

  if (codec < 0) {
    const bits = get('ImageMask') === true ? 1 : get('BitsPerComponent') * channelsOf(doc, dict.get('ColorSpace'), named);
    if (!(bits > 0)) throw new NotClean('imagem de cor desconhecida');
    const size = Math.ceil((width * bits) / 8) * height;
    if (size > MAX_BYTES) throw new NotClean('imagem grande demais');
    if (!filters.length) {
      if (!shape) return data.length > size ? { data: data.subarray(0, size), filter: null, params: null } : null;
      return { data: await deflate(blank(data.subarray(0, size), width, height, bits, shape)), filter: 'FlateDecode', params: null };
    }
    const [param] = params;
    const predictor = Number(param?.get('Predictor') ?? 1);
    const columns = Number(param?.get('Columns') ?? 1);
    const line = Math.ceil((columns * Number(param?.get('Colors') ?? 1) * Number(param?.get('BitsPerComponent') ?? 8)) / 8);
    const packed = predictor >= 10 ? Math.ceil(size / line) * (line + 1) : size; // cada linha leva um byte a mais
    let raw;
    if (filters.length === 1 && filters[0] === 'FlateDecode') {
      if (!shape) {
        let end = data.length;
        for (let extra = 0; extra < 3 && end > 2; extra++, end--) {
          const known = await flateSize(data.subarray(0, end));
          if (known >= 0 && known <= packed) return null;
          if (known >= 0 || ![10, 13, 32].includes(data[end - 1])) break;
        }
      }
      raw = inflateUpTo(data, packed);
      if (!shape) return { data: await deflate(raw), filter: 'FlateDecode', params: param ?? null };
      if (predictor === 2) raw = untiff(raw, param, line);
      else raw = unpredict(raw, param);
    } else raw = (await peel(doc, filters, params, data, packed)).subarray(0, predictor >= 10 && filters.at(-1) !== 'FlateDecode' ? size : packed);
    const samples = raw.subarray(0, size);
    return { data: await deflate(shape ? blank(samples, width, height, bits, shape) : samples), filter: 'FlateDecode', params: null };
  }

  const kind = filters[codec];
  const param = params[codec] ?? null;
  let plain = codec ? await peel(doc, filters.slice(0, codec), params, data, MAX_BYTES) : data;
  const result = (next, set = param) => (next === data || (!codec && set === param && same(next, data)) ? null : { data: next, filter: kind, params: set });
  if (kind === 'DCTDecode') {
    // Alguns programas põem bytes antes do começo do JPEG: os leitores pulam, e eles não vão.
    let start = 0;
    while (start < plain.length - 2 && !(plain[start] === 0xff && plain[start + 1] === 0xd8 && plain[start + 2] === 0xff)) start++;
    if (start < plain.length - 2) plain = plain.subarray(start);
    let clean;
    try {
      clean = cleanJpeg(plain);
    } catch (err) {
      // Sem a marca do fim, e com tudo o que é da imagem.
      try { clean = cleanJpeg(joined([plain, Uint8Array.of(0xff, 0xd9)])); } catch { throw new NotClean(err.message); }
    }
    if (!shape) return result(clean);
    const { trimJpeg } = await import('./jpeg-trim.js');
    return result(trimJpeg(clean, spanOfJpeg(clean, shape)));
  }
  if (kind === 'JPXDecode') {
    if (shape) throw new NotClean('JPEG 2000 na borda');
    return result(cleanJpx(plain));
  }
  if (kind === 'CCITTFaxDecode') {
    const flag = (key) => (param?.get(key) === true ? 1 : 0);
    const args = [width, height, Number(param?.get('K') ?? 0), flag('EndOfLine'), flag('EncodedByteAlign'), flag('BlackIs1'), Number(param?.get('Columns') ?? 1728), Number(param?.get('Rows') ?? 0)];
    const cut = shape ? null : await cutFax(plain, args, param?.get('EndOfBlock') !== false);
    if (cut) return result(cut);
    const bits = await decodeBits(args, plain);
    return { data: await deflate(shape ? blank(bits, width, height, 1, shape) : bits), filter: 'FlateDecode', params: null };
  }
  if (kind === 'JBIG2Decode') {
    const globals = param?.get('JBIG2Globals');
    let common = null;
    if (globals instanceof PdfStream) {
      common = cleanJbig2(await decodeContent(doc, globals, { left: MAX_BYTES }));
      if (!doc.clean.streams.has(globals)) {
        const own = new PdfStream(new PdfDict([['Filter', new PdfName('FlateDecode')]]), await deflate(common));
        doc.clean.streams.set(globals, own);
        doc.clean.made.set(own.data, globals.data);
      }
    }
    const clean = cleanJbig2(plain);
    if (!shape) {
      const kept = listOf(get('DecodeParms')).map((item) => doc.resolve(item))[codec] ?? null; // com a referência para os dados comuns
      const next = result(clean);
      return next && { ...next, params: kept };
    }
    return { data: await deflate(blank(await decodeBits([width, height], clean, common), width, height, 1, shape)), filter: 'FlateDecode', params: null };
  }
  throw new NotClean(`formato ${kind}`);
}

function spanOfJpeg(data, shape) {
  for (let i = 2; ;i += 2 + u16(data, i + 2)) {
    if (data[i + 1] >= 0xc0 && data[i + 1] <= 0xc2) return spanOf(shape, u16(data, i + 7), u16(data, i + 5));
  }
}

// Tira os filtros sem perda, na ordem. Dados a mais dentro de cada um ficam para trás.
async function peel(doc, filters, params, data, limit) {
  let out = data;
  for (const [i, filter] of filters.entries()) {
    if (filter === 'FlateDecode') {
      out = inflateUpTo(out, limit);
      const predictor = Number(params[i]?.get('Predictor') ?? 1);
      if (predictor === 2) out = untiff(out, params[i], Math.ceil((Number(params[i].get('Columns') ?? 1) * Number(params[i].get('Colors') ?? 1) * Number(params[i].get('BitsPerComponent') ?? 8)) / 8));
      else if (predictor >= 10) out = unpredict(out, params[i]);
    } else out = await decodeContent(doc, new PdfStream(new PdfDict([['Filter', new PdfName(filter)], ...(params[i] ? [['DecodeParms', params[i]]] : [])]), out), { left: MAX_BYTES });
  }
  return out;
}

// Preditor TIFF: cada valor é a diferença para o do ponto anterior.
function untiff(data, param, line) {
  if (Number(param.get('BitsPerComponent') ?? 8) !== 8) throw new NotClean('preditor TIFF');
  const colors = Number(param.get('Colors') ?? 1);
  const out = data.slice();
  for (let at = 0; at < out.length; at += line) for (let i = colors; i < line && at + i < out.length; i++) out[at + i] += out[at + i - colors];
  return out;
}

// ---------- Imagem embutida no conteúdo ----------

const INLINE_KEYS = ['Width', 'Height', 'ColorSpace', 'BitsPerComponent', 'Decode', 'ImageMask', 'Interpolate', 'Intent'];

/**
 * @param {Uint8Array} bytes de BI a EI
 * @param {number[][] | null} shape
 * @param {unknown[]} lists as listas de recursos, para a cor pelo nome
 * @returns {Promise<Uint8Array | null>} null: fica como está
 */
export async function cleanInline(doc, bytes, shape, lists) {
  const parser = new Parser(bytes, 2);
  const dict = new PdfDict();
  let extra = false;
  for (;;) {
    parser.skip();
    if (parser.pos + 2 > bytes.length) throw new NotClean('imagem embutida sem dados');
    if (bytes[parser.pos] === 0x49 && bytes[parser.pos + 1] === 0x44) break;
    const key = parser.value();
    if (!(key instanceof PdfName)) throw new NotClean('imagem embutida quebrada');
    const name = SHORT[key.value] ?? key.value;
    if (dict.has(name)) extra = true;
    else dict.set(name, parser.value());
    extra ||= ![...INLINE_KEYS, 'Filter', 'DecodeParms'].includes(name);
  }
  const filtered = listOf(dict.get('Filter')).length > 0;
  let end = bytes.length - 2;
  if (filtered && [10, 13, 32].includes(bytes[end - 1])) end--;
  const data = bytes.subarray(parser.pos + 3, Math.max(parser.pos + 3, end));
  const named = (name) => {
    for (const list of lists) {
      const map = doc.resolve(doc.resolve(list)?.get?.('ColorSpace'));
      if (map instanceof PdfDict && map.has(name)) return map.get(name);
    }
    return null;
  };
  let next = await cleanData(doc, dict, data, shape, named);
  // O espaço antes do EI conta como sobra na imagem sem filtro.
  if (next && !shape && !extra && !filtered && data.length - next.data.length <= 2 && data.subarray(next.data.length).every((b) => [10, 13, 32].includes(b))) next = null;
  if (!next && !extra) return null;
  next ??= { data, filter: null, params: null, keep: true };
  const out = new PdfDict(INLINE_KEYS.filter((key) => dict.has(key)).map((key) => [key, dict.get(key)]));
  if (next.keep) for (const key of ['Filter', 'DecodeParms']) { if (dict.has(key)) out.set(key, dict.get(key)); }
  else if (next.filter) {
    out.set('Filter', new PdfName(next.filter));
    if (next.params) out.set('DecodeParms', next.params);
  }
  const text = (value) => {
    if (value instanceof PdfName) return formatName(value.value);
    if (Array.isArray(value)) return `[${value.map(text).join(' ')}]`;
    if (value instanceof PdfDict) return `<<${[...value].map(([key, item]) => `${formatName(key)} ${text(item)}`).join(' ')}>>`;
    if (typeof value === 'number') return formatNumber(value);
    if (value?.bytes) return formatString(value.bytes);
    return String(value);
  };
  const encoder = new TextEncoder();
  // Quem lê acha o fim pelo "EI": se os dados tiverem um solto, vão em letras.
  const loose = next.data.some((b, i) => b === 0x45 && next.data[i + 1] === 0x49);
  let body = next.data;
  if (loose && !next.keep) {
    out.set('Filter', [new PdfName('ASCIIHexDecode'), ...listOf(out.get('Filter'))]);
    if (out.has('DecodeParms')) out.set('DecodeParms', [null, out.get('DecodeParms')]);
    body = encoder.encode(`${formatString(body).slice(1)}`);
  }
  const head = [...out].map(([key, value]) => `${formatName(key)} ${text(value)}`).join(' ');
  return joined([encoder.encode(`\nBI ${head} ID `), body, encoder.encode('\nEI\n')]);
}

// ---------- As imagens de um arquivo ----------

/**
 * Limpa as imagens que estas páginas desenham, antes de comprimir e de copiar. Página com imagem que não dá para limpar
 * passa a sair como imagem (doc.unreadable).
 * @param {(done: number, total: number) => void} [onProgress]
 */
export async function cleanImages(doc, indices, onProgress) {
  const { clean } = doc;
  if (!clean) return;
  const breathe = breather();
  const users = new Map(); // imagem → páginas
  for (const index of indices) {
    if (doc.unreadable.has(index)) continue;
    await breathe();
    // Com os desenhos todos das anotações: a caixa pode ser marcada no app, e aí vai outro.
    const forms = annotationForms(doc, doc.pages[index]).map((stream) => ({ stream }));
    const marks = pageMarks(doc, [index], { appearances: new Map([[index, forms]]) }) ?? pageMarks(doc, [index]);
    if (!marks) continue;
    for (const [value, role] of marks.roles) {
      if (role !== 'image' || !(value instanceof PdfStream)) continue;
      if (!users.has(value)) users.set(value, []);
      users.get(value).push(index);
    }
  }
  let done = 0;
  for (const [stream, pages] of users) {
    onProgress?.(done++, users.size);
    if (!clean.images.has(stream)) {
      await breathe();
      clean.images.set(stream, await cleanImage(doc, stream));
    }
    if (!clean.images.get(stream)) for (const index of pages) doc.unreadable.add(index);
  }
}

/** No PDF pronto: as páginas com imagem que ainda teria algo a tirar. Vazio: tudo certo. */
export async function dirtyImages(result, pages) {
  await cleanImages(result, pages);
  const left = [...result.clean.images].filter(([stream, clean]) => !clean || result.clean.streams.has(stream));
  return left.length ? [`${left.length} imagens com sobra`] : [];
}

async function cleanImage(doc, stream) {
  const { clean } = doc;
  try {
    const next = await cleanData(doc, stream.dict, stream.data, clean.shapes.get(stream) ?? null);
    if (!next) return true;
    const dict = new PdfDict(stream.dict);
    for (const key of ['Filter', 'DecodeParms', 'DL', 'Length']) dict.delete(key);
    if (next.filter) dict.set('Filter', new PdfName(next.filter));
    if (next.params) dict.set('DecodeParms', next.params);
    const made = new PdfStream(dict, next.data);
    clean.streams.set(stream, made);
    clean.made.set(made.data, clean.made.get(stream.data) ?? stream.data);
    return true;
  } catch (err) {
    (clean.failed ??= new Map()).set(stream, err.message || err.constructor.name);
    return false;
  }
}
