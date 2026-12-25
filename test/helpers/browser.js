// O pedaço do navegador que as imagens do Word usam (createImageBitmap e canvas), com pixels de verdade: o JPEG é
// aberto pelo PDF.js e gravado pelo codificador de jpeg.js. Para os testes de document.js no Node.
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { decodeJpeg, encodeJpeg } from './jpeg.js';

// De onde sai o pixel (x, y) da foto na posição do EXIF: a definição de cada orientação, com W × H como gravada.
const SOURCE = {
  1: (x, y) => [x, y],
  2: (x, y, W) => [W - 1 - x, y],
  3: (x, y, W, H) => [W - 1 - x, H - 1 - y],
  4: (x, y, W, H) => [x, H - 1 - y],
  5: (x, y) => [y, x],
  6: (x, y, W, H) => [y, H - 1 - x],
  7: (x, y, W, H) => [W - 1 - y, H - 1 - x],
  8: (x, y, W) => [W - 1 - y, x],
};

export function orient({ width: W, height: H, data }, orientation) {
  const [width, height] = orientation < 5 ? [W, H] : [H, W];
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [sx, sy] = SOURCE[orientation](x, y, W, H);
      out.set(data.subarray((sy * W + sx) * 4, (sy * W + sx) * 4 + 4), (y * width + x) * 4);
    }
  }
  return { width, height, data: out };
}

// Orientação pelo campo 0x0112 (tipo 3, quantidade 1), sem usar o leitor do app.
export function orientationOf(bytes) {
  const raw = Buffer.from(bytes).toString('latin1');
  const found = /Exif\0\0(?:MM[^]*?\x01\x12\0\x03\0\0\0\x01\0([^])|II[^]*?\x12\x01\x03\0\x01\0\0\0([^])\0)/.exec(raw);
  const value = found ? (found[1] ?? found[2]).charCodeAt(0) : 1;
  return value >= 1 && value <= 8 ? value : 1;
}

// PNG de 8 bits em RGBA, sem filtro: só o que makePng escreve.
export function decodePng(bytes) {
  const view = Buffer.from(bytes);
  let width;
  let height;
  const idat = [];
  for (let i = 8; i < view.length;) {
    const size = view.readUInt32BE(i);
    const type = view.toString('latin1', i + 4, i + 8);
    const data = view.subarray(i + 8, i + 8 + size);
    if (type === 'IHDR') [width, height] = [data.readUInt32BE(0), data.readUInt32BE(4)];
    if (type === 'IDAT') idat.push(data);
    i += 12 + size;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) data.set(raw.subarray(y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)), y * width * 4);
  return { width, height, data };
}

class Context {
  constructor(canvas) { Object.assign(this, { canvas, matrix: [1, 0, 0, 1, 0, 0], saved: [], fillStyle: '#000' }); }
  save() { this.saved.push([this.matrix, this.fillStyle]); }
  restore() { [this.matrix, this.fillStyle] = this.saved.pop(); }
  setTransform(...matrix) { this.matrix = matrix; }
  transform([a, b, c, d, e, f]) {
    const [A, B, C, D, E, F] = this.matrix;
    this.matrix = [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * e + C * f + E, B * e + D * f + F];
  }
  translate(x, y) { this.transform([1, 0, 0, 1, x, y]); }
  scale(x, y) { this.transform([x, 0, 0, y, 0, 0]); }
  rotate(angle) { this.transform([Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0].map((v) => Math.round(v))); }
  getImageData(x, y, w, h) {
    const { width, height, data } = this.canvas.pixels();
    if (w !== 1 || h !== 1) return { width, height, data };
    return { width: 1, height: 1, data: data.slice((y * width + x) * 4, (y * width + x) * 4 + 4) };
  }
  fillRect(x, y, w, h) {
    const color = { '#fff': 255, '#ffffff': 255, '#000': 0, '#000000': 0 }[this.fillStyle];
    if (color === undefined || this.matrix.join() !== '1,0,0,1,0,0') throw new Error('fillRect fora do que o teste imita');
    const { width, height, data } = this.canvas.pixels();
    for (let py = Math.max(0, y); py < Math.min(height, y + h); py++) {
      for (let px = Math.max(0, x); px < Math.min(width, x + w); px++) data.set([color, color, color, 255], (py * width + px) * 4);
    }
  }
  drawImage(image, dx, dy, dw = image.width, dh = image.height) {
    const source = image.pixels();
    const { width, height, data } = this.canvas.pixels();
    const [a, b, c, d, e, f] = this.matrix;
    const det = a * d - b * c;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const [u, v] = [x + 0.5 - e, y + 0.5 - f];
        const sx = Math.floor((((d * u - c * v) / det - dx) * source.width) / dw);
        const sy = Math.floor((((a * v - b * u) / det - dy) * source.height) / dh);
        if (sx < 0 || sy < 0 || sx >= source.width || sy >= source.height) continue;
        const from = (sy * source.width + sx) * 4;
        const alpha = source.data[from + 3] / 255;
        const at = (y * width + x) * 4;
        for (let n = 0; n < 3; n++) data[at + n] = source.data[from + n] * alpha + data[at + n] * (1 - alpha);
        data[at + 3] = Math.max(data[at + 3], source.data[from + 3]);
      }
    }
  }
}

class Canvas {
  constructor() { Object.assign(this, { width: 300, height: 150, image: null }); }
  pixels() {
    if (this.image?.width !== this.width || this.image?.height !== this.height) {
      this.image = { width: this.width, height: this.height, data: new Uint8ClampedArray(this.width * this.height * 4) };
    }
    return this.image;
  }
  getContext() { return (this.context ??= new Context(this)); }
  toBlob(done, type, quality) {
    this.log?.push({ width: this.width, height: this.height, type, quality });
    done(type === 'image/jpeg' && !(this.width * this.height > this.limit) ? new Blob([encodeJpeg(this.pixels())], { type }) : null);
  }
}

/** PNG em RGBA, com blocos extras (tipo e conteúdo) antes dos pixels. */
export function makePng({ width, height, data }, extra = []) {
  const chunk = (type, content) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), Buffer.from(content)]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(body.length - 4, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 0]);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  const rows = Array.from({ length: height }, (_, y) => Buffer.concat([Buffer.alloc(1), Buffer.from(data.subarray(y * width * 4, (y + 1) * width * 4))]));
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head),
    ...extra.map(([type, content]) => chunk(type, Buffer.from(content, 'latin1'))), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', '')]));
}

/**
 * Instala o navegador de mentira.
 * @param {{noneRotates?: boolean, limit?: number}} [options] noneRotates: createImageBitmap gira pelo EXIF mesmo com
 *   imageOrientation 'none' (como o Chrome 156); limit: maior área de canvas que o "aparelho" grava
 * @returns {{encoded: object[], remove: () => void}} encoded: cada gravação de canvas (tamanho e qualidade)
 */
export function fakeBrowser({ noneRotates = true, limit = Infinity } = {}) {
  const encoded = [];
  const before = { document: globalThis.document, createImageBitmap: globalThis.createImageBitmap };
  globalThis.document = { createElement: () => Object.assign(new Canvas(), { log: encoded, limit }) };
  globalThis.createImageBitmap = async (source, ...args) => {
    const [x, y, width, height] = args.length >= 4 ? args : [];
    const { imageOrientation = 'from-image' } = args[args.length === 1 ? 0 : 4] ?? {};
    let image;
    if (source.pixels && width) {
      // Só o pedaço pedido, 1:1, em pixels inteiros e dentro da imagem.
      const whole = source.pixels();
      if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || x + width > whole.width || y + height > whole.height) throw new Error('pedaço fora da imagem');
      image = { width, height, data: new Uint8ClampedArray(width * height * 4) };
      for (let row = 0; row < height; row++) {
        image.data.set(whole.data.subarray(((y + row) * whole.width + x) * 4, ((y + row) * whole.width + x + width) * 4), row * width * 4);
      }
    } else if (source instanceof Canvas) image = { ...source.pixels(), data: source.pixels().data.slice() };
    else {
      const bytes = new Uint8Array(await source.arrayBuffer());
      if (bytes[0] === 0x89) image = decodePng(bytes);
      else image = orient(await decodeJpeg(bytes), imageOrientation === 'none' && !noneRotates ? 1 : orientationOf(bytes));
    }
    return { width: image.width, height: image.height, pixels: () => image, close() { image = null; } };
  };
  return { encoded, remove: () => Object.assign(globalThis, before) };
}
