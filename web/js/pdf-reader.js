// Leitor de PDF mínimo, sem dependências: o necessário para juntar e dividir PDFs que já existem.
// Lê a estrutura (objetos, tabela xref clássica ou em stream, object streams, atualizações incrementais,
// árvore de páginas) e copia páginas inteiras para um PDF novo. Não desenha nada: o conteúdo das páginas
// (texto, fontes, imagens) vai para o PDF novo byte a byte, sem ser interpretado.
//
// Segurança: nada do PDF é executado. Da página só são copiados o conteúdo e os recursos dele; ficam de fora
// anotações (links, comentários, campos de formulário), ações (/AA, /OpenAction, JavaScript), metadados
// (/Info, XMP) e a árvore de estrutura. Dos recursos, só vai o que as páginas copiadas mostram (pdf-usage.js).
// O conteúdo de camadas ocultas sai das páginas (pdf-layers.js).
// Limites de objetos, páginas e tamanho descompactado evitam que um arquivo malicioso trave o navegador.
// PDF com senha: com a senha certa (ou sem senha, quando ele só tem restrições), todos os objetos são decifrados
// ao abrir (pdf-crypt.js) e a chave é descartada; daí em diante ele é lido como qualquer outro.
import { inflate, InflateError } from './inflate.js';
import { prepareLayers } from './pdf-layers.js';
import { prepareUsage, pageMarks, usedEntries, isStray } from './pdf-usage.js';
import { ocrLayer, OCR_FONT } from './ocr-layer.js';
import { editsContent, resourceCollector, ObjectRef } from './edits.js';
import { STANDARD_FONTS } from './pdf.js';
import { isExtraFont } from './fonts.js';
import './edit-types.js';
import { t } from './i18n.js';

export class PdfError extends Error {}

// Erro da senha ou da proteção, carregando o erro de verdade (cause): passa pela reconstrução sem ser engolido.
class SecurityError extends Error {
  constructor(cause) {
    super(cause.message, { cause });
  }
}

export const PDF_LIMITS = {
  maxObjects: 500000,
  maxPages: 5000,
  maxStreamSize: 64 * 1024 * 1024, // por stream descompactado (xref e object streams)
  maxTotalSize: 256 * 1024 * 1024,
};

// ---------- Valores ----------

export class PdfName {
  constructor(value) { this.value = value; }
}
export class PdfRef {
  constructor(num, gen) { this.num = num; this.gen = gen; }
}
export class PdfString {
  constructor(bytes) { this.bytes = bytes; }
}
export class PdfStream {
  constructor(dict, data) { this.dict = dict; this.data = data; }
}
// Dicionário: Map com os nomes das chaves (sem a barra).
export class PdfDict extends Map {}
// Palavra solta: operador de conteúdo (Tj, BDC…), true/false/null ou um delimitador perdido.
export class Keyword {
  constructor(value) { this.value = value; }
}

export const isName = (value, name) => value instanceof PdfName && (name === undefined || value.value === name);

// Codificação padrão dos textos do PDF (PDFDocEncoding, ISO 32000-1, anexo D): igual à Latin-1, menos estes códigos.
const PDF_DOC = new Map([
  [0x18, 0x02d8], [0x19, 0x02c7], [0x1a, 0x02c6], [0x1b, 0x02d9], [0x1c, 0x02dd], [0x1d, 0x02db], [0x1e, 0x02da],
  [0x1f, 0x02dc], [0x80, 0x2022], [0x81, 0x2020], [0x82, 0x2021], [0x83, 0x2026], [0x84, 0x2014], [0x85, 0x2013],
  [0x86, 0x0192], [0x87, 0x2044], [0x88, 0x2039], [0x89, 0x203a], [0x8a, 0x2212], [0x8b, 0x2030], [0x8c, 0x201e],
  [0x8d, 0x201c], [0x8e, 0x201d], [0x8f, 0x2018], [0x90, 0x2019], [0x91, 0x201a], [0x92, 0x2122], [0x93, 0xfb01],
  [0x94, 0xfb02], [0x95, 0x0141], [0x96, 0x0152], [0x97, 0x0160], [0x98, 0x0178], [0x99, 0x017d], [0x9a, 0x0131],
  [0x9b, 0x0142], [0x9c, 0x0153], [0x9d, 0x0161], [0x9e, 0x017e], [0xa0, 0x20ac],
]);

/**
 * Texto de uma string do PDF (nome de campo, valor, rótulo): UTF-16 com a marca de ordem dos bytes, UTF-8 com a marca
 * (PDF 2.0) ou PDFDocEncoding. Até limit letras.
 * @param {PdfString | unknown} value
 */
export function textString(value, limit = 100000) {
  if (!(value instanceof PdfString)) return '';
  const bytes = value.bytes.subarray(0, limit * 2 + 3);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    return out.slice(0, limit);
  }
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder().decode(bytes.subarray(3)).slice(0, limit);
  let out = '';
  for (const b of bytes.subarray(0, limit)) out += String.fromCharCode(PDF_DOC.get(b) ?? b);
  return out;
}

// ---------- Análise léxica ----------

const WHITESPACE = new Set([0, 9, 10, 12, 13, 32]);
const DELIMITERS = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);
const isRegular = (b) => !WHITESPACE.has(b) && !DELIMITERS.has(b);
const latin1 = (bytes, start, end) => {
  let out = '';
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]);
  return out;
};

export class Parser {
  constructor(bytes, pos = 0) {
    this.bytes = bytes;
    // A posição pode vir do arquivo (offset, /First) e ser negativa ou quebrada: vira o fim, e a leitura recusa.
    this.pos = Number.isInteger(pos) && pos >= 0 ? pos : bytes.length;
  }

  skip() {
    const { bytes } = this;
    while (this.pos < bytes.length) {
      const b = bytes[this.pos];
      if (WHITESPACE.has(b)) this.pos++;
      else if (b === 0x25) { // comentário até o fim da linha
        while (this.pos < bytes.length && bytes[this.pos] !== 10 && bytes[this.pos] !== 13) this.pos++;
      } else break;
    }
  }

  token() {
    const start = this.pos;
    while (this.pos < this.bytes.length && isRegular(this.bytes[this.pos])) this.pos++;
    return latin1(this.bytes, start, this.pos);
  }

  // Lê um valor. Números inteiros seguidos de "gen R" viram referência.
  value(depth = 0) {
    if (depth > 100) throw new PdfError(t('PDF aninhado demais.'));
    this.skip();
    const { bytes } = this;
    if (this.pos >= bytes.length) throw new PdfError(t('Fim inesperado do arquivo.'));
    const b = bytes[this.pos];

    if (b === 0x2f) { // /Nome
      this.pos++;
      const raw = this.token();
      return new PdfName(raw.replace(/#([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))));
    }
    if (b === 0x3c && bytes[this.pos + 1] === 0x3c) { // << dicionário >>
      this.pos += 2;
      const dict = new PdfDict();
      for (;;) {
        this.skip();
        if (bytes[this.pos] === 0x3e && bytes[this.pos + 1] === 0x3e) { this.pos += 2; return dict; }
        if (this.pos >= bytes.length) throw new PdfError(t('Dicionário sem fim.'));
        const key = this.value(depth + 1);
        if (!(key instanceof PdfName)) throw new PdfError(t('Chave de dicionário inválida.'));
        dict.set(key.value, this.value(depth + 1));
      }
    }
    if (b === 0x3c) { // <hex>
      const end = bytes.indexOf(0x3e, this.pos);
      if (end < 0) throw new PdfError(t('Texto hexadecimal sem fim.'));
      const hex = latin1(bytes, this.pos + 1, end).replace(/[^0-9a-f]/gi, '');
      this.pos = end + 1;
      const out = new Uint8Array(Math.ceil(hex.length / 2));
      for (let i = 0; i < out.length; i++) out[i] = parseInt((hex.slice(i * 2, i * 2 + 2) + '0').slice(0, 2), 16);
      return new PdfString(out);
    }
    if (b === 0x28) return this.literal();
    if (b === 0x5b) { // [ lista ]
      this.pos++;
      const list = [];
      for (;;) {
        this.skip();
        if (bytes[this.pos] === 0x5d) { this.pos++; return list; }
        if (this.pos >= bytes.length) throw new PdfError(t('Lista sem fim.'));
        list.push(this.value(depth + 1));
      }
    }
    if (b === 0x29 || b === 0x3e || b === 0x5d || b === 0x7b || b === 0x7d) {
      this.pos++;
      return new Keyword(String.fromCharCode(b));
    }

    const word = this.token();
    if (!word) { this.pos++; return new Keyword(''); }
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      const number = Number(word);
      if (/^\d+$/.test(word)) { // talvez "num gen R"
        const save = this.pos;
        this.skip();
        const gen = this.token();
        if (/^\d+$/.test(gen)) {
          this.skip();
          if (this.token() === 'R') return new PdfRef(number, Number(gen));
        }
        this.pos = save;
      }
      return number;
    }
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'null') return null;
    return new Keyword(word);
  }

  literal() {
    const { bytes } = this;
    this.pos++;
    const out = [];
    let depth = 1;
    while (this.pos < bytes.length) {
      let b = bytes[this.pos++];
      if (b === 0x5c) { // barra invertida
        b = bytes[this.pos++];
        const simple = { 0x6e: 10, 0x72: 13, 0x74: 9, 0x62: 8, 0x66: 12, 0x28: 0x28, 0x29: 0x29, 0x5c: 0x5c }[b];
        if (simple !== undefined) out.push(simple);
        else if (b >= 0x30 && b <= 0x37) {
          let code = b - 0x30;
          for (let k = 0; k < 2 && bytes[this.pos] >= 0x30 && bytes[this.pos] <= 0x37; k++) code = code * 8 + bytes[this.pos++] - 0x30;
          out.push(code & 0xff);
        } else if (b === 13) {
          if (bytes[this.pos] === 10) this.pos++; // continuação de linha
        } else if (b !== 10) out.push(b);
        continue;
      }
      if (b === 0x28) depth++;
      else if (b === 0x29 && --depth === 0) return new PdfString(Uint8Array.from(out));
      out.push(b);
    }
    throw new PdfError(t('Texto sem fim.'));
  }
}

// ---------- Filtros (só o necessário para ler a estrutura) ----------

// Preditores PNG (/Predictor 10 a 15), usados nas tabelas xref em stream.
export function unpredict(data, params) {
  const predictor = params?.get('Predictor') ?? 1;
  if (predictor < 10) return data;
  const colors = params.get('Colors') ?? 1;
  const bpc = params.get('BitsPerComponent') ?? 8;
  const columns = params.get('Columns') ?? 1;
  if (![colors, bpc, columns].every((v) => Number.isInteger(v) && v > 0)) throw new PdfError(t('Preditor PNG inválido.'));
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowLength = Math.ceil((colors * bpc * columns) / 8);
  const rows = Math.floor(data.length / (rowLength + 1));
  const out = new Uint8Array(rows * rowLength);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (rowLength + 1)];
    const src = r * (rowLength + 1) + 1;
    const dst = r * rowLength;
    for (let i = 0; i < rowLength; i++) {
      const raw = data[src + i];
      const left = i >= bpp ? out[dst + i - bpp] : 0;
      const up = r > 0 ? out[dst - rowLength + i] : 0;
      const upLeft = r > 0 && i >= bpp ? out[dst - rowLength + i - bpp] : 0;
      let value;
      switch (type) {
        case 1: value = raw + left; break;
        case 2: value = raw + up; break;
        case 3: value = raw + ((left + up) >> 1); break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          value = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
          break;
        }
        default: value = raw;
      }
      out[dst + i] = value & 0xff;
    }
  }
  return out;
}

// ---------- Documento ----------

const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];
const MAX_FIELD_ENTRIES = 50000; // entradas de /Fields e /Kids lidas no formulário (formFields)
const A4_BOX = [0, 0, 595.28, 841.89];

/**
 * Abre um PDF.
 * @param {Uint8Array} bytes
 * @param {Partial<typeof PDF_LIMITS> & {password?: string}} [options] password: senha do PDF protegido. Sem ela
 *   (ou errada), um PDF que precisa de senha é recusado com PdfPasswordError (pdf-crypt.js)
 */
export async function openPdf(bytes, { password = null, ...limits } = {}) {
  const doc = new PdfDocument(bytes, { ...PDF_LIMITS, ...limits });
  try {
    await doc.load(password);
    await prepareLayers(doc);
    await prepareUsage(doc);
  } catch (err) {
    if (err instanceof InflateError) throw new PdfError(err.reason === 'too-big' ? err.message : t('O PDF está corrompido.'));
    throw err;
  }
  return doc;
}

class PdfDocument {
  constructor(bytes, limits) {
    this.bytes = bytes;
    this.limits = limits;
    this.entries = new Map(); // num → {type: 1, offset} | {type: 2, stream, index}
    this.cache = new Map();
    this.objectStreams = new Map(); // num do object stream → Map(num → valor)
    this.decoded = 0;
    this.trailer = new PdfDict();
    this.security = null; // PDF com senha, depois de aberto: {hadPassword, restricted}
    this.startxref = null; // posição da tabela xref mais nova (para acrescentar uma atualização no fim)
    this.startxrefAt = null; // posição da palavra "startxref" que aponta para ela
    this.repaired = false; // xref quebrada: os objetos foram achados varrendo o arquivo
    this.fieldNodes = null; // campos do formulário, lidos na primeira vez (formFields)
  }

  async load(password) {
    const { bytes } = this;
    const head = latin1(bytes, 0, Math.min(bytes.length, 1024));
    if (!head.includes('%PDF-')) throw new PdfError(t('Não parece um arquivo PDF.'));

    // PDF com senha: os streams (inclusive os object streams) são cifrados. Primeiro a senha e a decifragem de
    // todos os objetos; só depois os object streams, que aí já descompactam.
    let ok = false;
    try {
      ok = await this.readXref();
      if (ok && this.trailer.has('Encrypt')) await this.unlock(password);
      if (ok) await this.preloadObjectStreams(); // daqui em diante, a leitura dos objetos é síncrona
    } catch (err) {
      if (err instanceof InflateError && err.reason === 'too-big') throw err;
      if (err instanceof SecurityError) throw err.cause;
      ok = false;
    }
    if (!ok || !this.catalog()) {
      this.repaired = true;
      this.entries.clear();
      this.cache.clear();
      this.objectStreams.clear();
      try {
        await this.rebuild(password);
      } catch (err) {
        if (err instanceof SecurityError) throw err.cause;
        throw err;
      }
    }
    this.crypt = null; // a chave não fica guardada: o que precisava ser decifrado já foi
    if (!this.catalog()) throw new PdfError(t('O PDF está corrompido.'));
    this.pages = this.readPages();
    if (!this.pages.length) throw new PdfError(t('O PDF não tem nenhuma página.'));
  }

  // Tabelas xref, da mais nova (startxref) para as mais antigas (/Prev). A mais nova vence.
  async readXref() {
    const { bytes } = this;
    const tail = latin1(bytes, Math.max(0, bytes.length - 2048), bytes.length);
    const match = /startxref\s+(\d+)/g;
    let last = null;
    for (let m; (m = match.exec(tail));) last = m;
    if (!last) return false;
    let offset = Number(last[1]);
    this.startxref = offset;
    this.startxrefAt = Math.max(0, bytes.length - 2048) + last.index;
    const seen = new Set();
    let first = true;
    while (offset !== undefined && offset !== null && !seen.has(offset)) {
      if (offset < 0 || offset >= bytes.length) return false;
      seen.add(offset);
      const trailer = await this.readXrefSection(offset);
      if (!trailer) return false;
      if (first) { this.trailer = trailer; first = false; }
      const stm = trailer.get('XRefStm'); // arquivo híbrido: tabela clássica + stream
      if (typeof stm === 'number' && !seen.has(stm)) {
        seen.add(stm);
        await this.readXrefSection(stm);
      }
      offset = trailer.get('Prev');
      if (typeof offset !== 'number') break;
    }
    return this.entries.size > 0;
  }

  async readXrefSection(offset) {
    const parser = new Parser(this.bytes, offset);
    parser.skip();
    if (latin1(this.bytes, parser.pos, parser.pos + 4) === 'xref') {
      parser.pos += 4;
      for (;;) {
        parser.skip();
        const word = parser.token();
        if (word === 'trailer') {
          const trailer = parser.value();
          return trailer instanceof PdfDict ? trailer : null;
        }
        if (!/^\d+$/.test(word)) return null;
        parser.skip();
        const count = Number(parser.token());
        if (!Number.isFinite(count)) return null;
        // A contagem vem do arquivo e pode ser absurda (4294967296): a subseção acaba onde acabam as entradas.
        for (let i = 0; i < count; i++) {
          parser.skip();
          const start = parser.pos;
          const offText = parser.token();
          parser.skip();
          const gen = parser.token();
          parser.skip();
          const kind = parser.token();
          if (!/^\d+$/.test(offText) || !/^\d+$/.test(gen) || (kind !== 'n' && kind !== 'f')) {
            parser.pos = start; // próxima subseção ou o trailer
            break;
          }
          const off = Number(offText);
          const num = Number(word) + i;
          if (kind === 'n' && !this.entries.has(num) && off > 0) this.addEntry(num, { type: 1, offset: off });
          else if (kind === 'f' && !this.entries.has(num)) this.entries.set(num, { type: 0 });
        }
      }
    }
    // Tabela em stream (PDF 1.5+)
    // Objeto 0 não existe: uma posição um pouco errada que cai no meio de "10 0 obj" acha um "0 0 obj". Os outros
    // leitores (o qpdf) recusam e varrem o arquivo; aceitar faria a assinatura acrescentada apontar (/Prev) para lá (#17).
    const object = this.parseObjectAt(offset);
    if (!(object?.num >= 1) || !(object.value instanceof PdfStream) || !isName(object.value.dict.get('Type'), 'XRef')) return null;
    const { dict } = object.value;
    const data = await this.decode(object.value);
    const widths = dict.get('W');
    if (!Array.isArray(widths) || widths.length < 3) return null;
    const [w0, w1, w2] = widths;
    // Linha de tamanho zero faria o laço de /Index rodar sem avançar. Campo de até 8 bytes (o pyHanko grava
    // /W [1 8 2]): um valor acima de 2^53 perde precisão, mas aí a posição já cai fora do arquivo e é recusada.
    if (![w0, w1, w2].every((w) => Number.isInteger(w) && w >= 0 && w <= 8) || w0 + w1 + w2 === 0) return null;
    const size = dict.get('Size') ?? 0;
    const index = dict.get('Index') ?? [0, size];
    const rowLength = w0 + w1 + w2;
    const field = (pos, width) => {
      let value = 0;
      for (let i = 0; i < width; i++) value = value * 256 + data[pos + i];
      return value;
    };
    let pos = 0;
    for (let s = 0; s + 1 < index.length; s += 2) {
      for (let i = 0; i < index[s + 1] && pos + rowLength <= data.length; i++, pos += rowLength) {
        const num = index[s] + i;
        const type = w0 ? field(pos, w0) : 1;
        const a = field(pos + w0, w1);
        const b = field(pos + w0 + w1, w2);
        if (this.entries.has(num)) continue;
        if (type === 1) this.addEntry(num, { type: 1, offset: a });
        else if (type === 2) this.addEntry(num, { type: 2, stream: a, index: b });
        else this.entries.set(num, { type: 0 });
      }
    }
    return dict;
  }

  addEntry(num, entry) {
    if (this.entries.size >= this.limits.maxObjects) throw new PdfError(t('O PDF tem objetos demais.'));
    this.entries.set(num, entry);
  }

  // Xref quebrada: procura "n g obj" no arquivo inteiro. O último de cada número vence (atualizações).
  async rebuild(password) {
    const text = latin1(this.bytes, 0, this.bytes.length);
    const pattern = /(?:^|[\s>\]])(\d+)\s+(\d+)\s+obj\b/g;
    for (let m; (m = pattern.exec(text));) {
      const offset = m.index + m[0].indexOf(m[1]);
      this.addEntry(Number(m[1]), { type: 1, offset });
    }
    // Trailer: o último do arquivo com /Root, seja um "trailer << >>" ou o dicionário de uma xref em stream.
    const trailers = [...text.matchAll(/trailer\s*<</g)]
      .map((m) => ({ offset: m.index, read: () => new Parser(this.bytes, m.index + 7).value() }));
    const objectStreams = [];
    for (const [num, entry] of [...this.entries]) {
      const value = this.parseObjectAt(entry.offset)?.value;
      if (!(value instanceof PdfStream)) continue;
      if (isName(value.dict.get('Type'), 'ObjStm')) objectStreams.push(num);
      else if (isName(value.dict.get('Type'), 'XRef')) trailers.push({ offset: entry.offset, read: () => value.dict });
    }
    for (const { read } of trailers.sort((a, b) => b.offset - a.offset)) {
      try {
        const dict = read();
        if (dict instanceof PdfDict && dict.get('Root') instanceof PdfRef) { this.trailer = dict; break; }
      } catch { /* tenta o anterior */ }
    }
    if (this.trailer.has('Encrypt')) await this.unlock(password); // os object streams estão cifrados
    // Objetos dentro de object streams
    for (const num of objectStreams) {
      const value = this.object(num);
      if (!(value instanceof PdfStream)) continue;
      const objects = await this.loadObjectStream(num, value);
      for (const inner of objects.keys()) if (!this.entries.has(inner)) this.addEntry(inner, { type: 2, stream: num });
    }
    // Sem trailer: o catálogo achado na varredura.
    if (!this.catalog()) {
      for (const num of this.entries.keys()) {
        const value = this.object(num);
        if (value instanceof PdfDict && isName(value.get('Type'), 'Catalog')) {
          this.trailer = new PdfDict([['Root', new PdfRef(num, 0)]]);
          break;
        }
      }
    }
  }

  parseObjectAt(offset) {
    try {
      const parser = new Parser(this.bytes, offset);
      const num = parser.value();
      const gen = parser.value();
      const keyword = parser.value();
      if (typeof num !== 'number' || typeof gen !== 'number' || !(keyword instanceof Keyword) || keyword.value !== 'obj') return null;
      const value = parser.value();
      if (value instanceof PdfDict) {
        const save = parser.pos;
        parser.skip();
        if (latin1(this.bytes, parser.pos, parser.pos + 6) === 'stream') {
          return { num, gen, value: this.readStream(value, parser.pos + 6) };
        }
        parser.pos = save;
      }
      return { num, gen, value };
    } catch {
      return null;
    }
  }

  readStream(dict, pos) {
    const { bytes } = this;
    if (bytes[pos] === 13) pos++;
    if (bytes[pos] === 10) pos++;
    let length = dict.get('Length');
    if (length instanceof PdfRef) length = this.resolve(length);
    const fits = (end) => latin1(bytes, end, Math.min(bytes.length, end + 12)).trimStart().startsWith('endstream');
    if (typeof length !== 'number' || length < 0 || pos + length > bytes.length || !fits(pos + length)) {
      // /Length errado ou ausente: procura o "endstream".
      const text = latin1(bytes, pos, Math.min(bytes.length, pos + 256 * 1024 * 1024));
      const end = text.indexOf('endstream');
      if (end < 0) throw new PdfError(t('Stream sem fim.'));
      length = end;
      while (length > 0 && (bytes[pos + length - 1] === 10 || bytes[pos + length - 1] === 13)) length--;
    }
    return new PdfStream(dict, bytes.subarray(pos, pos + length));
  }

  // Dados de um stream de estrutura (xref ou object stream) descompactados.
  async decode(stream) {
    let filters = this.resolve(stream.dict.get('Filter'));
    let params = this.resolve(stream.dict.get('DecodeParms'));
    if (filters instanceof PdfName) { filters = [filters]; params = [params]; }
    if (filters != null && !Array.isArray(filters)) throw new PdfError(t('Filtro inválido na estrutura do PDF.'));
    let data = stream.data;
    for (const [i, item] of (filters ?? []).entries()) {
      const filter = this.resolve(item);
      if (!isName(filter, 'FlateDecode')) {
        throw new PdfError(t('Filtro não suportado na estrutura do PDF: {filter}', { filter: filter instanceof PdfName ? filter.value : t('inválido') }));
      }
      const limit = Math.min(this.limits.maxStreamSize, this.limits.maxTotalSize - this.decoded);
      data = await inflate(data, 'deflate', limit, { lenient: true });
      this.decoded += data.length;
      const param = this.resolve(Array.isArray(params) ? params[i] : params);
      data = unpredict(data, param instanceof PdfDict ? param : null);
    }
    return data;
  }

  async loadObjectStream(num, stream) {
    if (this.objectStreams.has(num)) return this.objectStreams.get(num);
    const objects = new Map();
    this.objectStreams.set(num, objects);
    const data = await this.decode(stream);
    const count = stream.dict.get('N') ?? 0;
    const first = stream.dict.get('First') ?? 0;
    const parser = new Parser(data);
    const offsets = [];
    for (let i = 0; i < count; i++) offsets.push([parser.value(), parser.value()]);
    for (const [objNum, offset] of offsets) {
      if (typeof objNum !== 'number' || typeof offset !== 'number') continue;
      try {
        objects.set(objNum, new Parser(data, first + offset).value());
      } catch { /* objeto quebrado: fica null */ }
    }
    return objects;
  }

  // Carrega antes, de forma assíncrona, os object streams usados (o resto da leitura é síncrono).
  async preloadObjectStreams() {
    const streams = new Set([...this.entries.values()].filter((entry) => entry.type === 2).map((entry) => entry.stream));
    for (const num of streams) {
      const value = this.entries.get(num)?.type === 1 ? this.object(num) : null; // já decifrado, num PDF com senha
      if (value instanceof PdfStream) await this.loadObjectStream(num, value);
    }
  }

  // PDF com senha: confere a senha (a vazia primeiro) e decifra todos os objetos de uma vez, no cache. Os
  // objetos dentro de object streams não são cifrados um a um: vêm decifrados com o stream deles.
  // Senha que falta ou não confere (e proteção que o app não abre) sai como SecurityError: não é PDF quebrado,
  // e a reconstrução não pode engolir o erro.
  async unlock(password) {
    if (!this.crypt) {
      const { openSecurity } = await import('./pdf-crypt.js');
      const encrypt = this.resolveRaw(this.trailer.get('Encrypt'));
      if (!(encrypt instanceof PdfDict)) throw new SecurityError(new PdfError(t('O PDF está protegido por senha, mas a proteção está corrompida.')));
      const ids = this.resolveRaw(this.trailer.get('ID'));
      const id = Array.isArray(ids) && ids[0] instanceof PdfString ? ids[0].bytes : new Uint8Array(0);
      try {
        this.crypt = await openSecurity(encrypt, id, password, (value) => this.resolveRaw(value));
      } catch (err) {
        throw new SecurityError(err);
      }
      this.security = { hadPassword: this.crypt.hadPassword, restricted: this.crypt.restricted };
    }
    const encryptRef = this.trailer.get('Encrypt');
    this.cache.clear();
    for (const [num, entry] of this.entries) {
      if (entry.type !== 1) continue;
      const parsed = this.parseObjectAt(entry.offset);
      if (!parsed || parsed.num !== num) {
        this.cache.set(num, null);
        continue;
      }
      // O dicionário /Encrypt não é cifrado.
      const plain = encryptRef instanceof PdfRef && encryptRef.num === num;
      this.cache.set(num, plain ? parsed.value : await this.crypt.decrypt(parsed.value, num, parsed.gen));
    }
  }

  // Objeto sem passar pelo cache (para ler o /Encrypt e o /ID antes de decifrar o resto).
  resolveRaw(value, depth = 0) {
    while (value instanceof PdfRef && depth++ < 32) {
      const entry = this.entries.get(value.num);
      value = entry?.type === 1 ? this.parseObjectAt(entry.offset)?.value ?? null : null;
    }
    return value;
  }

  object(num) {
    if (this.cache.has(num)) return this.cache.get(num);
    const entry = this.entries.get(num);
    let value = null;
    if (entry?.type === 1) {
      const parsed = this.parseObjectAt(entry.offset);
      value = parsed && parsed.num === num ? parsed.value : null;
    } else if (entry?.type === 2) {
      value = this.objectStreams.get(entry.stream)?.get(num) ?? null;
    }
    this.cache.set(num, value);
    return value;
  }

  resolve(value, depth = 0) {
    while (value instanceof PdfRef && depth++ < 32) value = this.object(value.num);
    return value instanceof PdfRef ? null : value;
  }

  catalog() {
    const root = this.resolve(this.trailer.get('Root'));
    return root instanceof PdfDict && this.resolve(root.get('Pages')) instanceof PdfDict ? root : null;
  }

  // Árvore de páginas, com Resources, MediaBox, CropBox e Rotate herdados dos nós de cima.
  readPages() {
    const pages = [];
    const seen = new Set();
    const walk = (ref, inherited, depth) => {
      if (depth > 64 || pages.length >= this.limits.maxPages) {
        if (pages.length >= this.limits.maxPages) throw new PdfError(t('O PDF passa de {n} páginas.', { n: this.limits.maxPages }));
        return;
      }
      if (ref instanceof PdfRef) {
        if (seen.has(ref.num)) return;
        seen.add(ref.num);
      }
      const node = this.resolve(ref);
      if (!(node instanceof PdfDict)) return;
      const attrs = { ...inherited };
      for (const key of INHERITED) if (node.has(key)) attrs[key] = node.get(key);
      const kids = this.resolve(node.get('Kids'));
      if (Array.isArray(kids) && !isName(node.get('Type'), 'Page')) {
        for (const kid of kids) walk(kid, attrs, depth + 1);
      } else {
        pages.push({ ...this.pageInfo(node, attrs), ref: ref instanceof PdfRef ? ref : null });
      }
    };
    walk(this.catalog().get('Pages'), {}, 0);
    return pages;
  }

  // Retângulo [x1 y1 x2 y2]. Coordenada absurda (passa do inteiro de 32 bits dos leitores) invalida a caixa.
  box(value) {
    const box = this.resolve(value);
    if (!Array.isArray(box) || box.length !== 4) return null;
    const n = box.map((v) => this.resolve(v));
    if (!n.every((v) => typeof v === 'number' && Math.abs(v) < 2 ** 31)) return null;
    return [Math.min(n[0], n[2]), Math.min(n[1], n[3]), Math.max(n[0], n[2]), Math.max(n[1], n[3])];
  }

  pageInfo(node, attrs) {
    let media = this.box(attrs.MediaBox);
    const guessed = !media || media[2] - media[0] <= 0 || media[3] - media[1] <= 0; // sem MediaBox válida: A4
    if (guessed) media = A4_BOX;
    let crop = this.box(attrs.CropBox);
    if (crop) crop = [Math.max(crop[0], media[0]), Math.max(crop[1], media[1]), Math.min(crop[2], media[2]), Math.min(crop[3], media[3])];
    if (!crop || crop[2] - crop[0] <= 0 || crop[3] - crop[1] <= 0) crop = media;
    const turn = this.resolve(attrs.Rotate);
    const rotate = typeof turn === 'number' && Number.isFinite(turn) ? ((Math.round(turn / 90) % 4 + 4) % 4) * 90 : 0;
    const width = crop[2] - crop[0];
    const height = crop[3] - crop[1];
    const sideways = rotate % 180 !== 0;
    return {
      node, attrs, media, crop: crop === media ? null : crop, rotate, guessed,
      width: sideways ? height : width,
      height: sideways ? width : height,
    };
  }

  // PDF assinado digitalmente (gov.br, ICP-Brasil): a assinatura não sobrevive a juntar ou dividir.
  isSigned() {
    const form = this.acroForm();
    if (!form) return false;
    if ((this.resolve(form.get('SigFlags')) ?? 0) & 1) return true;
    return this.formFields().some((node) => node.type === 'Sig' && node.value != null);
  }

  // Dicionário do formulário (/AcroForm), ou null.
  acroForm() {
    const form = this.resolve(this.catalog().get('AcroForm'));
    return form instanceof PdfDict ? form : null;
  }

  /**
   * Campos do formulário, num caminhamento só da árvore do /AcroForm (ISO 32000-1, 12.7.3), usado pela assinatura
   * (isSigned e pdf-append.js) e pelo preenchimento (pdf-form.js). Cada nó vem com o que herda do campo de cima: tipo
   * (/FT), opções (/Ff), valor (/V e /DV), aparência do texto (/DA, que cai na do /AcroForm), alinhamento (/Q) e
   * tamanho máximo (/MaxLen). Filho sem nome (/T) e sem /Kids é widget do campo; com nome, é outro campo.
   * Cada objeto conta uma vez (referência repetida ou em ciclo é pulada), até 10000 objetos e 32 níveis. As entradas
   * de /Fields e /Kids também têm um teto (50000, contando as repetidas): 10 mil campos com o mesmo filho 10 mil vezes
   * seriam 100 milhões de voltas.
   * Nada é interpretado nem executado: /DA e /AA ficam como estão no arquivo.
   * @returns {Array<{ref: PdfRef | null, dict: PdfDict, parent: object | null, name: string, partial: string,
   *   top: boolean, terminal: boolean, type: string | null, flags: number, value: unknown, defaultValue: unknown,
   *   da: string | null, q: unknown, maxLen: unknown, widgets: Array<{ref: PdfRef | null, dict: PdfDict}>}>}
   *   name: o nome completo ("pai.filho"); top: está direto em /Fields; terminal: tem valor (não só campos embaixo)
   */
  formFields() {
    if (this.fieldNodes) return this.fieldNodes;
    const form = this.acroForm();
    const nodes = [];
    this.fieldNodes = nodes;
    if (!form) return nodes;
    const fields = this.resolve(form.get('Fields'));
    if (!Array.isArray(fields)) return nodes;
    const formDa = this.resolve(form.get('DA'));
    const seen = new Set();
    let count = 0;
    const visit = (ref) => {
      if (ref instanceof PdfRef) {
        if (seen.has(ref.num)) return null;
        seen.add(ref.num);
      }
      const dict = this.resolve(ref);
      if (!(dict instanceof PdfDict) || count >= 10000) return null;
      count++;
      return dict;
    };
    const own = (dict, key, inherited) => (dict.has(key) ? this.resolve(dict.get(key)) : inherited);
    let entries = MAX_FIELD_ENTRIES;
    // Pilha na ordem do arquivo (o primeiro campo sai primeiro).
    const stack = fields.slice(0, 10000).reverse().map((ref) => ({ ref, parent: null, depth: 0 }));
    entries -= stack.length;
    while (stack.length && count < 10000) {
      const { ref, parent, depth } = stack.pop();
      const dict = visit(ref);
      if (!dict) continue;
      const partial = textString(this.resolve(dict.get('T')), 1000);
      const ft = this.resolve(dict.get('FT'));
      const flags = own(dict, 'Ff', parent?.flags ?? 0);
      const da = own(dict, 'DA', parent ? parent.daValue : formDa);
      const node = {
        ref: ref instanceof PdfRef ? ref : null, dict, parent,
        name: parent?.name && partial ? `${parent.name}.${partial}` : parent?.name || partial, partial,
        top: !parent, terminal: false,
        type: ft instanceof PdfName ? ft.value : parent?.type ?? null,
        flags: Number.isInteger(flags) && flags >= 0 ? flags : 0,
        value: own(dict, 'V', parent?.value), defaultValue: own(dict, 'DV', parent?.defaultValue),
        daValue: da, da: da instanceof PdfString ? latin1(da.bytes, 0, Math.min(da.bytes.length, 1000)) : null,
        q: own(dict, 'Q', parent?.q), maxLen: own(dict, 'MaxLen', parent?.maxLen),
        widgets: [],
      };
      nodes.push(node);
      const kids = this.resolve(dict.get('Kids'));
      const children = [];
      if (Array.isArray(kids) && depth < 32) {
        for (const kid of kids) {
          if (entries-- <= 0) break;
          if (kid instanceof PdfRef && seen.has(kid.num)) continue; // já lido: nem entra na pilha
          const kidDict = this.resolve(kid);
          if (!(kidDict instanceof PdfDict)) continue;
          if (kidDict.has('T') || kidDict.has('Kids')) children.push(kid);
          else if (visit(kid)) node.widgets.push({ ref: kid instanceof PdfRef ? kid : null, dict: kidDict });
        }
      }
      // Sem filhos: o próprio campo é o widget (dicionários fundidos), quando tem cara de widget.
      if (!children.length && !node.widgets.length && (isName(this.resolve(dict.get('Subtype')), 'Widget') || dict.has('Rect'))) {
        node.widgets.push({ ref: node.ref, dict });
      }
      node.terminal = !children.length || node.widgets.length > 0;
      for (const kid of children.reverse()) stack.push({ ref: kid, parent: node, depth: depth + 1 });
    }
    return nodes;
  }

  // Páginas com links, comentários ou campos de formulário (que não vão para o PDF novo).
  hasAnnotations() {
    return this.pages.some((page) => {
      const annots = this.resolve(page.node.get('Annots'));
      return Array.isArray(annots) && annots.length > 0;
    });
  }
}

// ---------- Cópia de páginas ----------

// Aparências visíveis das anotações de uma página, já posicionadas: [{stream, matrix}].
// matrix leva a caixa da aparência (BBox, transformada pela Matrix dela) até o retângulo da anotação (Rect).
// fill: campos com valor (opção fill do copyPages), pelo número do widget: a aparência nova (stream) ou o estado
// escolhido (state), no lugar do /AP /N e do /AS guardados no arquivo.
export function flattenAnnotations(doc, page, fill) {
  const annots = doc.resolve(page.node.get('Annots'));
  if (!Array.isArray(annots)) return [];
  const out = [];
  for (const ref of annots.slice(0, 2000)) {
    const annot = doc.resolve(ref);
    if (!(annot instanceof PdfDict)) continue;
    const flags = doc.resolve(annot.get('F')) ?? 0;
    const subtype = doc.resolve(annot.get('Subtype'));
    if (flags & (2 | 32) || isName(subtype, 'Popup') || isName(subtype, 'Link')) continue; // oculta, sem exibição, ou só clique
    if (doc.layers?.isHidden(annot.get('OC'))) continue; // numa camada oculta
    const chosen = ref instanceof PdfRef ? fill?.get(ref.num) : undefined;
    let appearance = chosen?.stream ?? doc.resolve(doc.resolve(annot.get('AP'))?.get?.('N'));
    if (appearance instanceof PdfDict) { // um estado por valor (caixa de seleção marcada ou não)
      const state = typeof chosen?.state === 'string' ? new PdfName(chosen.state) : doc.resolve(annot.get('AS'));
      appearance = state instanceof PdfName ? doc.resolve(appearance.get(state.value)) : null;
    }
    if (!(appearance instanceof PdfStream)) continue;
    appearance = doc.layers?.streams.get(appearance) ?? appearance; // sem o que estiver em camadas ocultas
    const rect = doc.box(annot.get('Rect'));
    const bbox = doc.box(appearance.dict.get('BBox'));
    if (!rect || !bbox) continue;
    const m = doc.resolve(appearance.dict.get('Matrix'));
    const [a, b, c, d, e, f] = Array.isArray(m) && m.length === 6 && m.every((v) => typeof v === 'number') ? m : [1, 0, 0, 1, 0, 0];
    const corners = [[bbox[0], bbox[1]], [bbox[2], bbox[1]], [bbox[0], bbox[3]], [bbox[2], bbox[3]]]
      .map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
    const xs = corners.map(([x]) => x);
    const ys = corners.map(([, y]) => y);
    const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    if (box[2] - box[0] <= 0 || box[3] - box[1] <= 0) continue;
    const sx = (rect[2] - rect[0]) / (box[2] - box[0]);
    const sy = (rect[3] - rect[1]) / (box[3] - box[1]);
    // Aparência sem /Subtype /Form não pode ser desenhada com Do: completa o dicionário.
    const dict = new PdfDict(appearance.dict);
    dict.set('Type', new PdfName('XObject'));
    dict.set('Subtype', new PdfName('Form'));
    out.push({ stream: new PdfStream(dict, appearance.data), matrix: [sx, 0, 0, sy, rect[0] - box[0] * sx, rect[1] - box[1] * sy] });
  }
  return out;
}

// Chaves que não vão para o PDF novo, em qualquer objeto copiado: metadados, ações e estrutura.
// /OC (a camada de uma imagem ou formulário) também sai: sem a tabela de camadas, ela não tem mais efeito.
export const DROPPED_KEYS = new Set(['Metadata', 'PieceInfo', 'AA', 'OpenAction', 'JS', 'JavaScript', 'StructParent', 'StructParents', 'Parent', 'Annots', 'Thumb', 'OCProperties', 'OC', 'AF']);

// Dicionários de recursos por nome (/Font << /F1 ... >>, /XObject << /Im0 ... >>): as chaves são nomes livres
// escolhidos pelo programa que gerou o PDF, então nenhuma delas é descartada (uma imagem pode se chamar /JS).
export const NAME_MAPS = new Set(['Font', 'XObject', 'ExtGState', 'ColorSpace', 'Pattern', 'Shading', 'Properties']);

// Chaves do dicionário que vão para a cópia.
export function keptEntries(dict, names = false) {
  return [...dict].filter(([key]) => names || !DROPPED_KEYS.has(key));
}

// Número em PDF não tem notação exponencial ("1e+21"), Infinity nem NaN. Acima do inteiro de 32 bits dos leitores,
// vai como real ("1000000000000000000000.0").
export function formatNumber(n) {
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) >= 2 ** 31) return `${BigInt(Math.round(n))}.0`;
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(6)));
}

// /UserUnit (tamanho da unidade, em 1/72 pol.): só um número positivo de tamanho razoável vai para a cópia.
const validUserUnit = (value) => (typeof value === 'number' && value > 0 && value <= 75000 ? value : null);

export function formatName(name) {
  let out = '/';
  for (const char of name) {
    const code = char.charCodeAt(0);
    out += code < 0x21 || code > 0x7e || code === 0x23 || DELIMITERS.has(code) ? `#${code.toString(16).padStart(2, '0')}` : char;
  }
  return out;
}

export function formatString(bytes) {
  let out = '<';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return `${out}>`;
}

// Referência a um objeto novo da cópia (pela posição em objects), dentro de um valor que vai ser escrito.
class NewRef {
  constructor(index) { this.index = index; }
}

// A lista de recursos de uma página, para a cópia. A que é um objeto à parte vai como está; a escrita junto da página
// (ou no nó de cima da árvore, que vale para todas) vira uma só dela, com os nomes que ela usa (marks). own: a página
// ganha uma lista própria de qualquer jeito (anotações, edições ou OCR). Se não for um dicionário (aponta para um
// stream ou para nada), vira uma vazia.
function pageResources(doc, index, own, marks) {
  const value = doc.pages[index].attrs.Resources;
  const dict = doc.resolve(value);
  if (!(dict instanceof PdfDict)) return new PdfDict();
  if (!marks || (value instanceof PdfRef && !own)) return value;
  return new PdfDict(usedEntries(doc, marks, dict, 'resources').map(([key, item]) => (
    [key, NAME_MAPS.has(key) && (own || !(item instanceof PdfRef)) ? new PdfDict(usedEntries(doc, marks, doc.resolve(item), 'names')) : item])));
}

/**
 * Copia páginas de um PDF aberto, com tudo o que elas usam (conteúdo, fontes, imagens), renumerando os objetos.
 * Objetos compartilhados entre as páginas (uma fonte usada em todas, por exemplo) são copiados uma vez só.
 * @param {PdfDocument} doc
 * @param {number[]} indices posições das páginas (a partir de 0)
 * @param {{replace?: Map<number, PdfStream>, ocr?: Map<number, {words: object[], rotation: number}>,
 *   edits?: Map<number, {edits: object[], rotation: number}>,
 *   fill?: Map<number, {stream: PdfStream} | {state: string}>, whole?: boolean}} [options]
 *   replace: objetos trocados na cópia (ex.: imagens recomprimidas pelo pdf-compress.js), pelo número no PDF de
 *   origem; ocr: palavras reconhecidas (ocr.js) nas páginas escaneadas, pela posição da página, medidas na página
 *   como ela aparece com o /Rotate dela mais o giro rotation (o do app, que vai junto no /Rotate do PDF novo): viram
 *   uma camada de texto invisível por cima do conteúdo, como nas fotos (ocr-layer.js); edits: as edições da pessoa
 *   (edits.js), pela posição da página, de 0 a 1 na página como aparece (com o mesmo giro): viram conteúdo da
 *   página, por cima do original e das anotações, com recursos de nomes que a página ainda não usa; fill: os campos
 *   do formulário com valor (pdf-form.js), pelo número do widget no PDF de origem: a aparência nova (stream, um Form
 *   XObject) ou o estado escolhido da caixa ou do rádio (state), no lugar dos guardados no arquivo. A aparência antiga
 *   do campo nem é copiada; whole: leva as listas de recursos inteiras, sem ver o que cada página usa. Só para uma
 *   prévia na tela (pdf-open.js), nunca para um PDF que sai do app
 * Dos recursos, só vai o que o conteúdo das páginas copiadas chama (pdf-usage.js). Página que não dá para ler
 * (doc.unreadable) é recusada aqui: o app a transforma em imagem.
 * Anotações (links, comentários, campos de formulário) não são copiadas como anotações: o que elas mostram
 * (o valor preenchido num campo, um carimbo, o selo de uma assinatura) é desenhado na própria página.
 * Assim o PDF novo fica igual ao que se via, mas sem nada clicável nem editável.
 * @returns {{objects: Array<Array<string | Uint8Array | {ref: number}>>, pages: Map<number, object>}}
 *   objects: cada objeto como uma lista de partes; {ref: i} aponta para objects[i].
 *   pages: por página, {mediaBox, cropBox, rotate, resources, contents, group}, também em partes.
 */
export function copyPages(doc, indices, { replace, ocr, edits, fill, fonts, whole = false } = {}) {
  const drawings = new Map(indices.map((index) => [index, flattenAnnotations(doc, doc.pages[index], fill)]));
  const changed = (index) => Boolean(drawings.get(index).length || ocr?.get(index)?.words?.length || edits?.get(index)?.edits?.length);
  // As listas de recursos escritas junto da página são só dela: levam só os nomes que ela chama. Uma lista que é um
  // objeto à parte pode valer para várias páginas, e fica com a soma do que elas chamam.
  const lists = new Map(indices.map((index) => (
    [index, pageResources(doc, index, changed(index), whole ? null : pageMarks(doc, [index], { appearances: drawings }))])));
  const marks = whole ? null : pageMarks(doc, indices, { resources: lists, appearances: drawings });
  if (!marks && !whole) throw new PdfError(t('Não deu para separar o que cada página deste PDF usa.'));
  const objects = [];
  const local = new Map(); // num no PDF de origem → posição em objects
  const queue = [];

  // Objeto novo, que não existe no PDF de origem.
  function add(value) {
    const index = objects.push(null) - 1;
    const before = own;
    own = marks !== null && !marks.roles.has(value);
    objects[index] = write(value, [], true);
    own = before;
    return { ref: index };
  }

  // Objetos pedidos pelas edições (imagem, formulário, máscara), um por chave em todas as páginas desta cópia.
  const created = new Map();
  const createdFonts = new Map(); // fonte extra embutida → NewRef, uma vez por cópia
  function embedCopiedFont(font, data) {
    if (!createdFonts.has(font)) {
      const d = data.descriptor;
      const file = add(new PdfStream(new PdfDict([['Length1', data.length1], ['Filter', new PdfName('FlateDecode')]]), data.program));
      const unicode = add(new PdfStream(new PdfDict(), new TextEncoder().encode(data.toUnicode)));
      const descriptor = add(new PdfDict([
        ['Type', new PdfName('FontDescriptor')],
        ['FontName', new PdfName(data.baseFont)],
        ['Flags', d.flags],
        ['FontBBox', d.bbox],
        ['ItalicAngle', d.italicAngle],
        ['Ascent', d.ascent],
        ['Descent', d.descent],
        ['CapHeight', d.capHeight],
        ['StemV', d.stemV],
        ['FontFile2', new NewRef(file.ref)],
      ]));
      const dict = add(new PdfDict([
        ['Type', new PdfName('Font')],
        ['Subtype', new PdfName('TrueType')],
        ['BaseFont', new PdfName(data.baseFont)],
        ['FirstChar', data.firstChar],
        ['LastChar', data.lastChar],
        ['Widths', data.widths],
        ['Encoding', new PdfName('WinAnsiEncoding')],
        ['FontDescriptor', new NewRef(descriptor.ref)],
        ['ToUnicode', new NewRef(unicode.ref)],
      ]));
      createdFonts.set(font, new NewRef(dict.ref));
    }
    return createdFonts.get(font);
  }
  function editObject(key, { dict, data }, res) {
    if (!created.has(key)) {
      const value = toPdf(dict, res);
      created.set(key, add(data ? new PdfStream(value, data) : value).ref);
    }
    return new NewRef(created.get(key));
  }
  // Valor de um dict do coletor (edits.js) → valor do leitor: texto vira nome, objeto vira dicionário.
  function toPdf(value, res) {
    if (typeof value === 'string') return new PdfName(value);
    if (value instanceof ObjectRef) return editObject(value.key, res.objects.get(value.key), res);
    if (Array.isArray(value)) return value.map((item) => toPdf(item, res));
    if (value && typeof value === 'object') return new PdfDict(Object.entries(value).map(([key, item]) => [key, toPdf(item, res)]));
    return value;
  }

  const refTo = (ref) => {
    if (!local.has(ref.num)) {
      local.set(ref.num, objects.length);
      objects.push(null);
      queue.push(ref.num);
    }
    return { ref: local.get(ref.num) };
  };

  // As entradas de um dicionário que vão para a cópia. O que o próprio app cria (as edições) vai inteiro.
  let own = false;
  const entriesOf = (dict, names, role) => {
    if (own) return [...dict];
    return marks ? usedEntries(doc, marks, dict, role) : keptEntries(dict, names);
  };

  function writeEntries(entries, out) {
    out.push('<<');
    for (const [key, item] of entries) {
      out.push(formatName(key), ' ');
      write(item, out, false, NAME_MAPS.has(key) ? key : null);
      out.push(' ');
    }
    out.push('>>');
  }

  // Valor → partes. Referência a objeto que não existe vira null. Stream só existe como objeto próprio:
  // um stream novo dentro de outro valor (top = false) vira um objeto à parte, e no lugar fica a referência.
  // names: nome do dicionário de recursos (/Font, /XObject…) quando o valor é um deles. role: o papel do objeto
  // (pdf-usage.js), quando o valor escrito é uma versão nova dele.
  function write(value, out, top = false, names = null, role = undefined) {
    if (value instanceof NewRef) out.push({ ref: value.index });
    else if (value instanceof PdfRef) {
      // Objeto cujo valor é só outra referência ("9 0 obj 10 0 R endobj") não é válido no PDF gerado:
      // a cópia aponta direto para o objeto final da cadeia.
      let target = value;
      while (doc.object(target.num) instanceof PdfRef && doc.resolve(target) !== null) target = doc.object(target.num);
      const final = doc.resolve(value);
      if (final === null || (marks && isStray(marks, final))) out.push('null');
      else out.push(refTo(target));
    } else if (value instanceof PdfName) out.push(formatName(value.value));
    else if (value instanceof PdfString) out.push(formatString(value.bytes));
    else if (typeof value === 'number') out.push(formatNumber(value));
    else if (typeof value === 'boolean') out.push(String(value));
    else if (value === null || value === undefined || value instanceof Keyword) out.push('null');
    else if (Array.isArray(value)) {
      out.push('[');
      value.forEach((item, i) => { if (i) out.push(' '); write(item, out); });
      out.push(']');
    } else if (value instanceof PdfDict) {
      writeEntries(entriesOf(value, names, role), out);
    } else if (value instanceof PdfStream) {
      if (!top) {
        out.push(add(value));
        return out;
      }
      const dict = new PdfDict(entriesOf(value.dict, null, role ?? marks?.roles.get(value)));
      let { data } = value;
      // /Filter que não é nome nem lista de nomes (ex.: "/Filter true"): nenhum leitor decodifica esse stream, e
      // copiado assim ele deixaria o PDF gerado inválido. Vai vazio e sem filtro (achado do fuzzing).
      const filter = doc.resolve(dict.get('Filter'));
      if (filter != null && !(filter instanceof PdfName) && !(Array.isArray(filter) && filter.every((item) => doc.resolve(item) instanceof PdfName))) {
        dict.delete('Filter');
        dict.delete('DecodeParms');
        data = new Uint8Array(0);
      }
      dict.set('Length', data.length);
      dict.delete('DL');
      writeEntries(dict, out);
      out.push('\nstream\n', data, '\nendstream');
    }
    return out;
  }


  const pages = new Map();
  for (const index of indices) {
    const page = doc.pages[index];
    const group = page.node.get('Group');
    const appearances = drawings.get(index);
    const { words, rotation = 0 } = ocr?.get(index) ?? {};
    const { edits: drawn, rotation: turn = 0 } = edits?.get(index) ?? {};
    const userUnit = validUserUnit(doc.resolve(page.node.get('UserUnit')));
    let resources = lists.get(index);
    const visible = doc.layers?.contents.get(index); // conteúdo refeito sem as camadas ocultas
    // /Contents é um stream, uma lista deles ou uma referência a uma lista. Só streams vão para a cópia: qualquer
    // outra coisa na lista (um dicionário, uma referência quebrada) deixaria o PDF gerado inválido.
    const original = doc.resolve(page.node.get('Contents'));
    const parts = visible ? [visible] : (Array.isArray(original) ? original : [page.node.get('Contents')])
      .filter((item) => doc.resolve(item) instanceof PdfStream);
    let contents = null;

    if (changed(index)) {
      // Recursos: cópia só desta página (outras páginas podem usar os mesmos), com as aparências como XObjects
      // /Annot0, /Annot1…, os recursos das edições e a fonte da camada do OCR.
      const copy = new PdfDict(entriesOf(doc.resolve(resources), null).map(([key, value]) => {
        const map = NAME_MAPS.has(key) ? doc.resolve(value) : null;
        return [key, map instanceof PdfDict ? new PdfDict(entriesOf(map, key)) : value];
      }));
      const entries = (key) => (doc.resolve(copy.get(key)) instanceof PdfDict ? doc.resolve(copy.get(key)) : []);
      let ops = 'Q';
      if (appearances.length) {
        const xobjects = new PdfDict(entries('XObject'));
        appearances.forEach(({ stream, matrix }, i) => {
          xobjects.set(`Annot${i}`, stream);
          ops += `
q ${matrix.map(formatNumber).join(' ')} cm /Annot${i} Do Q`;
        });
        copy.set('XObject', xobjects);
      }
      if (drawn?.length) {
        // Edições por cima do original e das anotações, com nomes que a página ainda não usa em nenhum recurso.
        const taken = [...NAME_MAPS].flatMap((key) => [...new PdfDict(entries(key)).keys()]);
        const res = resourceCollector(taken);
        const content = editsContent(drawn, { box: page.crop ?? page.media, rotate: (page.rotate + turn) % 360, unit: userUnit ?? 1 }, res);
        const merge = (key, list) => {
          if (!list.length) return;
          const dict = new PdfDict(entries(key));
          for (const [name, value] of list) dict.set(name, value);
          copy.set(key, dict);
        };
        merge('Font', [...res.fonts].map(([name, font]) => {
          if (STANDARD_FONTS.includes(font)) {
            return [name, new PdfDict([['Type', new PdfName('Font')], ['Subtype', new PdfName('Type1')],
              ['BaseFont', new PdfName(font)], ['Encoding', new PdfName('WinAnsiEncoding')]])];
          }
          if (isExtraFont(font) && fonts?.has(font)) return [name, embedCopiedFont(font, fonts.get(font))];
          if (isExtraFont(font)) throw new Error('As fontes das edições precisam ir embutidas, mas não foram preparadas');
          throw new Error(`Fonte desconhecida: ${font}`);
        }));
        merge('ExtGState', [...res.states].map(([name, params]) => [name, toPdf(params, res)]));
        merge('XObject', [...res.xobjects].map(([name, { key, dict, data }]) => [name, editObject(key, { dict, data }, res)]));
        if (content) ops += `\n${content}`;
      }
      if (words?.length) {
        // Texto invisível por cima de tudo, com um nome de fonte que a página ainda não usa.
        const fonts = new PdfDict(entries('Font'));
        let name = 'OCR';
        for (let n = 1; fonts.has(name); n++) name = `OCR${n}`;
        fonts.set(name, new PdfDict([['Type', new PdfName('Font')], ['Subtype', new PdfName('Type1')],
          ['BaseFont', new PdfName(OCR_FONT)], ['Encoding', new PdfName('WinAnsiEncoding')]]));
        copy.set('Font', fonts);
        ops += `
${ocrLayer(words, { box: page.crop ?? page.media, rotate: (page.rotate + rotation) % 360 }, formatName(name))}`;
      }
      resources = copy;
      // O conteúdo original fica entre q e Q: o que ele mudar no estado gráfico não afeta as aparências.
      const before = add(new PdfStream(new PdfDict(), new TextEncoder().encode('q')));
      const after = add(new PdfStream(new PdfDict(), new TextEncoder().encode(ops)));
      contents = ['[', before];
      for (const item of parts) contents.push(' ', ...write(item, []));
      contents.push(' ', after, ']');
    } else if (parts.length) {
      contents = write(parts.length === 1 ? parts[0] : parts, []);
    }

    pages.set(index, {
      mediaBox: page.media,
      cropBox: page.crop,
      rotate: page.rotate,
      resources: write(resources, []),
      contents,
      group: group ? write(group, []) : null,
      userUnit,
    });
  }
  while (queue.length) {
    const num = queue.shift();
    // O conteúdo sem camadas ocultas vence a versão comprimida (que seria do conteúdo original).
    const original = doc.object(num);
    objects[local.get(num)] = write(doc.layers?.streams.get(original) ?? replace?.get(num) ?? original, [], true, null, marks?.roles.get(original));
  }
  return { objects, pages };
}
