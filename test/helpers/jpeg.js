// JPEG para os testes, sem depender do código do app: codificador pequeno (sequencial, 4:4:4), segmentos avulsos e
// metadados com marcador, e a leitura dos pixels pelo PDF.js, que é outro decodificador.
import { inflateSync } from 'node:zlib';

const latin1 = (text) => Uint8Array.from(Buffer.from(text, 'latin1'));
export const join = (...parts) => new Uint8Array(Buffer.concat(parts.map((part) => (typeof part === 'string' ? latin1(part) : part))));

/** Um segmento: FF, marcador, tamanho e conteúdo. */
export function segment(marker, ...content) {
  const data = join(...content);
  return join(Uint8Array.of(0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff), data);
}

/** Lista [marcador, começo, fim] dos segmentos até o primeiro SOS (inclusive). */
export function segments(jpeg) {
  const out = [];
  for (let i = 2; i < jpeg.length;) {
    const end = i + 2 + ((jpeg[i + 2] << 8) | jpeg[i + 3]);
    out.push([jpeg[i + 1], i, end]);
    if (jpeg[i + 1] === 0xda) break;
    i = end;
  }
  return out;
}

/** Põe trechos logo depois do SOI. */
export const withSegments = (jpeg, ...parts) => join(jpeg.subarray(0, 2), ...parts, jpeg.subarray(2));

/** EXIF com aparelho, local, data, miniatura (cada um com o marcador dado) e a orientação. */
export function exif({ orientation = 1, make = 'x', gps = 'x', date = 'x', thumbnail = 'x', little = false } = {}) {
  const buffer = Buffer.alloc(8 + 2 + 5 * 12 + 4);
  const u16 = (value, at) => (little ? buffer.writeUInt16LE(value, at) : buffer.writeUInt16BE(value, at));
  const u32 = (value, at) => (little ? buffer.writeUInt32LE(value, at) : buffer.writeUInt32BE(value, at));
  buffer.write(little ? 'II' : 'MM', 0, 'latin1');
  u16(42, 2);
  u32(8, 4);
  u16(5, 8);
  const texts = [];
  let end = buffer.length;
  const field = (n, tag, type, count, value) => {
    const at = 10 + n * 12;
    u16(tag, at);
    u16(type, at + 2);
    u32(count, at + 4);
    if (type === 3) return u16(value, at + 8);
    if (type === 4) return u32(value, at + 8);
    texts.push(latin1(`${value}\0`.padEnd(count, '\0')));
    u32(end, at + 8);
    end += count;
  };
  const size = (text) => Math.max(5, text.length + 1);
  field(0, 0x010f, 2, size(make), make);
  field(1, 0x0112, 3, 1, orientation);
  field(2, 0x0132, 2, size(date), date);
  field(3, 0x8825, 4, 1, 0);
  field(4, 0x927c, 7, size(gps), gps);
  return segment(0xe1, 'Exif\0\0', buffer, ...texts, 'ÿØ', thumbnail, 'ÿÙ');
}

/** Perfil de cor sintético, dividido em partes de `size` bytes. */
export function iccSegments(length, size = 65519) {
  const profile = Buffer.alloc(length, 0x41);
  profile.writeUInt32BE(length, 0);
  profile.write('mntrRGB XYZ ', 12, 'latin1');
  profile.write('acsp', 36, 'latin1');
  const count = Math.ceil(length / size);
  return Array.from({ length: count }, (_, n) =>
    segment(0xe2, 'ICC_PROFILE\0', Uint8Array.of(n + 1, count), profile.subarray(n * size, (n + 1) * size)));
}

// ---------- Codificador ----------

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];
// Códigos de tamanho fixo: DC com 4 bits (tamanhos 0 a 11) e AC com 8 (os 162 símbolos possíveis e nada mais).
const DC = Array.from({ length: 12 }, (_, n) => n);
const AC = [0x00, 0xf0];
for (let run = 0; run < 16; run++) for (let size = 1; size <= 10; size++) AC.push((run << 4) | size);
const COS = Array.from({ length: 8 }, (_, x) => Array.from({ length: 8 }, (_, u) => Math.cos(((2 * x + 1) * u * Math.PI) / 16) * (u ? 0.5 : Math.SQRT1_2 / 2)));

/**
 * @param {{width: number, height: number, data: ArrayLike<number>}} image pixels em RGBA
 * @param {{gray?: boolean, restart?: number, step?: number}} [options] restart: MCUs entre RST; step: quantização
 */
export function encodeJpeg({ width, height, data }, { gray = false, restart = 0, step = 2 } = {}) {
  const channels = gray ? 1 : 3;
  const out = [];
  let acc = 0;
  let count = 0;
  const put = (value, size) => {
    for (let n = size - 1; n >= 0; n--) {
      acc = (acc << 1) | ((value >> n) & 1);
      if (++count === 8) {
        out.push(acc);
        if (acc === 0xff) out.push(0);
        acc = count = 0;
      }
    }
  };
  const flush = () => { while (count) put(1, 1); };
  const putValue = (value, size) => put(value < 0 ? value + (1 << size) - 1 : value, size);
  const sizeOf = (value) => 32 - Math.clz32(Math.abs(value));
  const previous = [0, 0, 0];
  const sample = (x, y, channel) => {
    const at = (Math.min(y, height - 1) * width + Math.min(x, width - 1)) * 4;
    const [r, g, b] = [data[at], data[at + 1], data[at + 2]];
    if (channel === 0) return 0.299 * r + 0.587 * g + 0.114 * b - 128;
    return channel === 1 ? -0.168736 * r - 0.331264 * g + 0.5 * b : 0.5 * r - 0.418688 * g - 0.081312 * b;
  };
  let mcu = 0;
  for (let top = 0; top < height; top += 8) {
    for (let left = 0; left < width; left += 8, mcu++) {
      if (restart && mcu && mcu % restart === 0) {
        flush();
        out.push(0xff, 0xd0 + ((mcu / restart - 1) % 8));
        previous.fill(0);
      }
      for (let channel = 0; channel < channels; channel++) {
        const rows = Array.from({ length: 8 }, (_, y) => {
          const line = Array.from({ length: 8 }, (_, x) => sample(left + x, top + y, channel));
          return COS.map((_, u) => line.reduce((sum, value, x) => sum + value * COS[x][u], 0));
        });
        const coefficients = ZIGZAG.map((at) => Math.round(rows.reduce((sum, row, y) => sum + row[at % 8] * COS[y][at >> 3], 0) / step));
        const diff = coefficients[0] - previous[channel];
        previous[channel] = coefficients[0];
        put(sizeOf(diff), 4);
        putValue(diff, sizeOf(diff));
        let zeros = 0;
        for (let k = 1; k < 64; k++) {
          const value = coefficients[k];
          if (!value) { zeros++; continue; }
          for (; zeros > 15; zeros -= 16) put(AC.indexOf(0xf0), 8);
          put(AC.indexOf((zeros << 4) | sizeOf(value)), 8);
          putValue(value, sizeOf(value));
          zeros = 0;
        }
        if (zeros) put(AC.indexOf(0), 8);
      }
    }
  }
  flush();
  const lengths = (size, total) => Uint8Array.from({ length: 16 }, (_, n) => (n === size - 1 ? total : 0));
  const parts = [
    Uint8Array.of(0xff, 0xd8),
    segment(0xe0, 'JFIF\0', Uint8Array.of(1, 1, 0, 0, 1, 0, 1, 0, 0)),
    segment(0xdb, Uint8Array.of(0), new Uint8Array(64).fill(step)),
    segment(0xc0, Uint8Array.of(8, height >> 8, height & 255, width >> 8, width & 255, channels),
      ...Array.from({ length: channels }, (_, n) => Uint8Array.of(n + 1, 0x11, 0))),
    segment(0xc4, Uint8Array.of(0), lengths(4, DC.length), Uint8Array.from(DC), Uint8Array.of(0x10), lengths(8, AC.length), Uint8Array.from(AC)),
    ...(restart ? [segment(0xdd, Uint8Array.of(restart >> 8, restart & 255))] : []),
    segment(0xda, Uint8Array.of(channels), ...Array.from({ length: channels }, (_, n) => Uint8Array.of(n + 1, 0)), Uint8Array.of(0, 63, 0)),
    Uint8Array.from(out),
    Uint8Array.of(0xff, 0xd9),
  ];
  return join(...parts);
}

// ---------- Leitura pelo PDF.js ----------

let pdfjs;
async function loadPdfjs() {
  // Funções dos navegadores novos que o PDF.js usa e o Node 22 (o do CI) não tem.
  Math.sumPrecise ??= (values) => [...values].reduce((sum, value) => sum + value, 0);
  Promise.try ??= async (fn, ...args) => fn(...args);
  Uint8Array.prototype.toHex ??= function toHex() { return Buffer.from(this).toString('hex'); };
  for (const type of [Map, WeakMap]) {
    type.prototype.getOrInsertComputed ??= function getOrInsertComputed(key, make) {
      if (!this.has(key)) this.set(key, make(key));
      return this.get(key);
    };
  }
  if (!pdfjs) {
    const { warn, log } = console;
    console.warn = console.log = () => {}; // "use a versão legacy no Node": aqui só se leem imagens e texto
    globalThis.pdfjsWorker = await import('../../web/vendor/pdfjs/pdf.worker.min.js');
    pdfjs = await import('../../web/vendor/pdfjs/pdf.min.js');
    Object.assign(console, { warn, log });
  }
  return pdfjs;
}

/** As imagens de cada página do PDF, já decodificadas em RGBA, com a matriz em que aparecem. */
export async function pdfImages(bytes, password) {
  const lib = await loadPdfjs();
  const task = lib.getDocument({ data: bytes.slice(), password, isOffscreenCanvasSupported: false, isImageDecoderSupported: false, verbosity: 0 });
  const doc = await task.promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const { fnArray, argsArray } = await page.getOperatorList();
    const images = [];
    let matrix = null;
    for (const [i, fn] of fnArray.entries()) {
      if (fn === lib.OPS.transform) matrix = [...argsArray[i]];
      if (fn !== lib.OPS.paintImageXObject) continue;
      const name = argsArray[i][0];
      const image = await new Promise((resolve) => { (name.startsWith('g_') ? page.commonObjs : page.objs).get(name, resolve); });
      const step = image.data.length / (image.width * image.height);
      const data = new Uint8ClampedArray(image.width * image.height * 4).fill(255);
      for (let p = 0; p < image.width * image.height; p++) for (let c = 0; c < 3; c++) data[p * 4 + c] = image.data[p * step + c];
      images.push({ width: image.width, height: image.height, data, matrix });
    }
    pages.push(images);
  }
  await task.destroy();
  return pages;
}

/** Pixels (RGBA) de um JPEG, como gravado: a orientação do EXIF não conta. */
export async function decodeJpeg(jpeg) {
  const { buildPdf } = await import('../../web/js/pdf.js');
  const [[image]] = await pdfImages(buildPdf([{ jpeg, width: 100, height: 100, box: { x: 0, y: 0, w: 100, h: 100 } }]));
  if (!image) throw new Error('JPEG que não abre');
  return image;
}

/** Os bytes do PDF e, logo depois, cada parte comprimida já descomprimida: onde procurar um marcador. */
export function expandPdf(bytes) {
  const raw = Buffer.from(bytes).toString('latin1');
  const parts = [raw];
  for (const { index } of raw.matchAll(/stream\r?\n/g)) {
    if (raw.slice(index - 3, index) === 'end') continue;
    try {
      parts.push(inflateSync(Buffer.from(bytes).subarray(index + raw.slice(index).indexOf('\n') + 1), { finishFlush: 2 }).toString('latin1'));
    } catch { /* não é Flate */ }
  }
  return parts.join('\n');
}
