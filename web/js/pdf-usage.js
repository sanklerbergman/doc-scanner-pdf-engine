// O que as páginas de um PDF usam (#58). Um PDF guarda listas de recursos (imagens, formulários, fontes,
// padrões…) que várias páginas podem dividir: estar na lista não quer dizer que a página mostra. Aqui, o conteúdo de
// cada página é lido (sem ser desenhado), e só conta o nome que ele chama: a cópia (copyPages, em pdf-reader.js), a
// compressão (pdf-compress.js) e a conferência final (unusedObjects) usam a mesma leitura. Vale também por dentro dos
// formulários, padrões, máscaras e fontes Type3, que têm conteúdo e listas próprias.
//
// Conteúdo que não dá para ler com segurança (compactado num formato desconhecido, corrompido, operador que não existe):
// a página entra em doc.unreadable e não é copiada. O app a transforma em imagem, como a página com tarja.
//
// Importa do pdf-reader.js, que importa este arquivo de volta: os dois só se usam dentro das funções. Uma aba aberta
// antes de uma atualização pode ter o pdf-reader.js da versão anterior na memória: só importe daqui o que ele já
// exportava antes da 5.13.2.
import { PdfDict, PdfName, PdfRef, PdfStream, PdfError, isName, DROPPED_KEYS, unpredict } from './pdf-reader.js';
import { inflate, InflateError } from './inflate.js';

export { openPdf } from './pdf-reader.js';

/** As listas de recursos com nomes livres (/Font << /F1 … >>). */
const CATEGORIES = ['Font', 'XObject', 'ExtGState', 'ColorSpace', 'Pattern', 'Shading', 'Properties'];
// Cores que valem no lugar das do aparelho sem ninguém chamar pelo nome.
const DEFAULT_SPACES = ['DefaultGray', 'DefaultRGB', 'DefaultCMYK'];
const MAX_CONTENTS = 100000; // formulários, padrões e letras lidos por arquivo
const MAX_DECODED = 1024 * 1024 * 1024; // conteúdo descompactado por arquivo
const MAX_CONTENT = 128 * 1024 * 1024; // por conteúdo

/** Limites para reabrir um PDF que o próprio app montou: ele soma vários PDFs de origem, cada um com o limite dele. */
export const OWN_LIMITS = {
  maxObjects: Infinity, maxPages: Infinity, maxStreamSize: 512 * 1024 * 1024, maxTotalSize: Infinity, maxContents: Infinity, maxDecoded: Infinity,
  asIs: true, // não limpa de novo o que o app acabou de montar (pdf-trim.js)
};

export class Unreadable extends Error {}

// ---------- Descompactação do conteúdo ----------

function asciiHex(data) {
  const out = [];
  let high = -1;
  for (const b of data) {
    if (b === 0x3e) break;
    const v = b >= 0x30 && b <= 0x39 ? b - 0x30 : (b | 32) >= 0x61 && (b | 32) <= 0x66 ? (b | 32) - 0x57 : -1;
    if (v < 0) {
      if (isSpace(b)) continue;
      throw new Unreadable();
    }
    if (high < 0) high = v;
    else { out.push(high * 16 + v); high = -1; }
  }
  if (high >= 0) out.push(high * 16);
  return Uint8Array.from(out);
}

function ascii85(data) {
  let zeros = 0;
  for (const b of data) if (b === 0x7a) zeros++;
  const out = new Uint8Array(data.length + zeros * 4 + 4);
  let size = 0;
  let group = [];
  const flush = (count) => {
    let value = 0;
    for (let i = 0; i < 5; i++) value = value * 85 + (group[i] ?? 84);
    for (let i = 0; i < count; i++) out[size++] = Math.floor(value / 256 ** (3 - i)) & 255;
    group = [];
  };
  let i = data[0] === 0x3c && data[1] === 0x7e ? 2 : 0; // <~ do formato original
  for (; i < data.length; i++) {
    const b = data[i];
    if (isSpace(b)) continue;
    if (b === 0x7e) break; // ~>
    if (b === 0x7a && !group.length) size += 4; // z: quatro zeros
    else if (b >= 0x21 && b <= 0x75) {
      group.push(b - 0x21);
      if (group.length === 5) flush(4);
    } else throw new Unreadable();
  }
  if (group.length > 1) flush(group.length - 1);
  return out.subarray(0, size);
}

function runLength(data) {
  const parts = [];
  let size = 0;
  for (let i = 0; i < data.length && data[i] !== 128;) {
    const n = data[i++];
    const part = n < 128 ? data.subarray(i, i + n + 1) : new Uint8Array(257 - n).fill(data[i]);
    i += n < 128 ? n + 1 : 1;
    parts.push(part);
    size += part.length;
    if (size > MAX_CONTENT) throw new Unreadable();
  }
  return join(parts, size);
}

function lzw(data, early) {
  const parts = [];
  let size = 0;
  let table = [];
  let width = 9;
  let previous = null;
  let bits = 0;
  let count = 0;
  const reset = () => {
    table = Array.from({ length: 258 }, (_, i) => (i < 256 ? Uint8Array.of(i) : null));
    width = 9;
    previous = null;
  };
  reset();
  for (const b of data) {
    bits = (bits << 8) | b;
    count += 8;
    while (count >= width) {
      const code = (bits >>> (count - width)) & ((1 << width) - 1);
      count -= width;
      bits &= (1 << count) - 1;
      if (code === 257) return join(parts, size);
      if (code === 256) { reset(); continue; }
      let entry = table[code];
      if (previous) {
        if (!entry && code !== table.length) throw new Unreadable();
        const next = new Uint8Array(previous.length + 1);
        next.set(previous);
        next[previous.length] = (entry ?? previous)[0];
        entry ??= next;
        if (table.length < 4096) table.push(next);
      } else if (!entry) throw new Unreadable();
      parts.push(entry);
      size += entry.length;
      if (size > MAX_CONTENT) throw new Unreadable();
      previous = entry;
      if (table.length + early >= 1 << width && width < 12) width++;
    }
  }
  return join(parts, size);
}

function join(parts, size) {
  const out = new Uint8Array(size);
  let pos = 0;
  for (const part of parts) { out.set(part, pos); pos += part.length; }
  return out;
}

/**
 * Descompacta por inteiro, ou recusa. O navegador para no meio quando sobra um byte depois dos dados ou quando o
 * checksum do fim não confere, e entrega só uma parte: aqui, a parte nunca passa por inteiro.
 */
export async function inflateWhole(data, limit) {
  const attempt = async (raw, format) => {
    try {
      return await inflate(raw, format, limit);
    } catch (err) {
      if (err instanceof InflateError && err.reason === 'corrupted') return null;
      throw err;
    }
  };
  // O fim de linha antes do "endstream" às vezes conta no tamanho do stream.
  let end = data.length;
  for (let extra = 0; extra <= 4; extra++) {
    const whole = await attempt(data.subarray(0, end), 'deflate');
    if (whole) return whole;
    if (end < 3 || !isSpace(data[end - 1])) break;
    end--;
  }
  // Checksum errado ou ausente: os dados sem o cabeçalho e sem ele precisam terminar exatamente onde deviam.
  if (data.length > 6 && (data[0] & 15) === 8 && !(data[1] & 32)) {
    for (const cut of new Set([data.length - 4, end - 4, data.length, end])) {
      const whole = cut > 2 ? await attempt(data.subarray(2, cut), 'deflate-raw') : null;
      if (whole) return whole;
    }
    // Quem gravou parou num ponto de descarga (00 00 FF FF), sem o bloco final: tudo o que ele gravou está lá.
    if (end > 6 && [0, 0, 255, 255].every((b, k) => data[end - 4 + k] === b)) {
      const whole = await attempt(join([data.subarray(2, end), Uint8Array.of(3, 0)], end), 'deflate-raw');
      if (whole) return whole;
    }
  }
  throw new Unreadable();
}

const FILTERS = {
  FlateDecode: 'flate', Fl: 'flate', LZWDecode: 'lzw', LZW: 'lzw', ASCII85Decode: 'a85', A85: 'a85',
  ASCIIHexDecode: 'hex', AHx: 'hex', RunLengthDecode: 'run', RL: 'run',
};

export async function decodeContent(doc, stream, budget) {
  const listOf = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);
  const filters = listOf(doc.resolve(stream.dict.get('Filter')));
  if (!filters.every((item) => doc.resolve(item) instanceof PdfName)) return new Uint8Array(0); // nenhum leitor lê: vai vazio na cópia
  const params = listOf(doc.resolve(stream.dict.get('DecodeParms')));
  let { data } = stream;
  if (stream.dict.has('F')) throw new Unreadable(); // o conteúdo está em outro arquivo
  for (const [i, item] of filters.entries()) {
    const filter = doc.resolve(item);
    const param = doc.resolve(params[i]);
    const dict = param instanceof PdfDict ? param : null;
    const kind = filter instanceof PdfName ? FILTERS[filter.value] : null;
    if (kind === 'flate') data = data.length ? await inflateWhole(data, MAX_CONTENT) : data;
    else if (kind === 'lzw') data = lzw(data, doc.resolve(dict?.get('EarlyChange')) === 0 ? 0 : 1);
    else if (kind === 'a85') data = ascii85(data);
    else if (kind === 'hex') data = asciiHex(data);
    else if (kind === 'run') data = runLength(data);
    else throw new Unreadable();
    if (dict && (kind === 'flate' || kind === 'lzw')) {
      if (doc.resolve(dict.get('Predictor')) === 2) throw new Unreadable();
      data = unpredict(data, new PdfDict([...dict].map(([key, value]) => [key, doc.resolve(value)])));
    }
  }
  budget.left -= data.length;
  if (budget.left < 0) throw new Unreadable();
  return data;
}

// ---------- Leitura do conteúdo ----------

// O tipo de cada byte: 1 espaço, 2 separador, 4 parte de um número, 0 o resto. A tabela é o que mais pesa no tempo.
const KIND = new Uint8Array(256);
for (const b of [32, 10, 13, 9, 0, 12]) KIND[b] = 1;
for (const c of '()<>[]{}/%') KIND[c.charCodeAt(0)] = 2;
for (const c of '0123456789.-+') KIND[c.charCodeAt(0)] = 4;
const isSpace = (b) => KIND[b] === 1;
const isDelimiter = (b) => KIND[b] === 2;
const isNumeric = (b) => KIND[b] === 4;

const OPERATORS = new Set(['b', 'B', 'b*', 'B*', 'BDC', 'BI', 'BMC', 'BT', 'BX', 'c', 'cm', 'CS', 'cs', 'd', 'd0', 'd1', 'Do',
  'DP', 'EI', 'EMC', 'ET', 'EX', 'f', 'F', 'f*', 'G', 'g', 'gs', 'h', 'i', 'ID', 'j', 'J', 'K', 'k', 'l', 'm', 'M', 'MP', 'n', 'q', 'Q',
  're', 'RG', 'rg', 'ri', 's', 'S', 'SC', 'sc', 'SCN', 'scn', 'sh', 'T*', 'Tc', 'Td', 'TD', 'Tf', 'Tj', 'TJ', 'TL', 'Tm', 'Tr', 'Ts',
  'Tw', 'Tz', 'v', 'w', 'W', 'W*', 'y', "'", '"', 'true', 'false', 'null']);
// Os mesmos operadores pelos bytes: uma página de desenho tem milhões deles, e montar o texto de cada um custa caro.
const codeOf = (bytes, start, end) => {
  let code = 0;
  for (let k = start; k < end; k++) code = code * 256 + bytes[k];
  return code;
};
const BY_CODE = new Map([...OPERATORS].map((op) => [codeOf(new TextEncoder().encode(op), 0, op.length), op]));
const SHORT = Array.from({ length: 256 }, (_, b) => BY_CODE.get(b)); // os de uma letra, os mais comuns

// O que pode vir logo depois de uma imagem embutida: um operador, um número, um nome, um texto ou uma lista.
function startsLikeContent(data, from) {
  let k = from;
  while (k < data.length && isSpace(data[k])) k++;
  if (k >= data.length || isNumeric(data[k]) || isDelimiter(data[k])) return true;
  const start = k;
  while (k < data.length && k - start < 6 && !isSpace(data[k]) && !isDelimiter(data[k])) k++;
  return k - start < 6 && BY_CODE.has(codeOf(data, start, k));
}

// Fim de uma imagem embutida: o primeiro "EI", separado ou colado nos dados, seguido de espaço e de algo que tem cara
// de conteúdo (só letras e sinais, começando por um operador ou um operando).
function imageEnd(data, from) {
  for (let i = from; i + 1 < data.length; i++) {
    if (data[i] !== 0x45 || data[i + 1] !== 0x49) continue;
    if (i + 2 < data.length && !isSpace(data[i + 2])) continue;
    let k = i + 2;
    const end = Math.min(data.length, i + 18);
    while (k < end && (isSpace(data[k]) || (data[k] > 32 && data[k] < 127))) k++;
    if (k === end && startsLikeContent(data, i + 2)) return i + 2;
  }
  throw new Unreadable();
}

const INLINE_COLORS = { G: 1, DeviceGray: 1, RGB: 3, DeviceRGB: 3, CMYK: 4, DeviceCMYK: 4, I: 1, Indexed: 1 };

// Onde os dados de uma imagem embutida terminam com certeza, a partir das chaves dela; from quando não dá para saber.
function imageDataEnd(data, from, keys) {
  const filter = keys.get('F') ?? keys.get('Filter');
  if (filter === undefined) {
    const mask = (keys.get('IM') ?? keys.get('ImageMask')) === 'true';
    const [width, height, depth] = [['W', 'Width'], ['H', 'Height'], ['BPC', 'BitsPerComponent']].map(([a, b]) => Number(keys.get(a) ?? keys.get(b)));
    const bits = mask ? 1 : depth * INLINE_COLORS[keys.get('CS') ?? keys.get('ColorSpace')];
    const size = Math.ceil((width * bits) / 8) * height;
    let end = from + size;
    if (!(size >= 0) || end > data.length) return from;
    while (end < data.length && isSpace(data[end])) end++;
    return data[end] === 0x45 && data[end + 1] === 0x49 ? end : from; // o tamanho não bate: procura
  }
  // Dados em letras: podem ter um "EI" no meio, mas têm uma marca de fim.
  const mark = { A85: [0x7e, 0x3e], ASCII85Decode: [0x7e, 0x3e], AHx: [0x3e], ASCIIHexDecode: [0x3e] }[filter];
  if (!mark) return from;
  for (let i = from; i < data.length; i++) if (mark.every((b, k) => data[i + k] === b)) return i + mark.length;
  return from;
}

/**
 * Lê um conteúdo, operador por operador.
 * @param {Uint8Array} data o conteúdo já descompactado
 * @param {(op: string, names: string[], operands: number[], at: number, from: number) => void} on names: os nomes soltos antes do
 *   operador (na imagem embutida, BI, os nomes de cor); operands: onde cada número solto começa (numberAt); at: onde
 *   o operador termina; from: onde a instrução começa, com os operandos. As duas listas são reaproveitadas: quem quiser
 *   guardar, copie
 * @param {{numbers?: boolean}} [options] numbers: falso para não anotar os números, o que é mais rápido
 */
export function readContent(data, on, { numbers = true } = {}) {
  const n = data.length;
  let i = 0;
  let depth = 0; // dentro de << >> ou [ ]: os nomes e números de lá não são o operando
  const names = [];
  const operands = [];
  let lenient = 0; // entre BX e EX, operador desconhecido é ignorado
  let from = -1; // onde a instrução de agora começa

  const nameAt = () => { // i logo depois da barra
    let out = '';
    while (i < n && !isSpace(data[i]) && !isDelimiter(data[i])) out += String.fromCharCode(data[i++]);
    return out.includes('#') ? out.replace(/#([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))) : out;
  };
  const skipString = () => { // i logo depois do parêntese
    for (let open = 1; open; i++) {
      if (i >= n) throw new Unreadable();
      if (data[i] === 0x5c) i++;
      else if (data[i] === 0x28) open++;
      else if (data[i] === 0x29) open--;
    }
  };

  // Imagem embutida (BI chaves ID dados EI): só a cor dela pode ser um nome da lista.
  const inlineImage = () => {
    const keys = new Map(); // chave → o primeiro valor dela
    const colors = [];
    let previous = null;
    const value = (item) => {
      if (previous !== null && !keys.has(previous)) keys.set(previous, item);
      previous = null;
    };
    for (;;) {
      while (i < n && isSpace(data[i])) i++;
      if (i >= n) throw new Unreadable();
      const b = data[i];
      if (b === 0x2f) {
        i++;
        const name = nameAt();
        if (previous === 'CS' || previous === 'ColorSpace') colors.push(name);
        if (previous === null) previous = name;
        else value(name);
      } else if (b === 0x28) { i++; skipString(); value(''); } else if (b === 0x25) while (i < n && data[i] !== 10 && data[i] !== 13) i++;
      else if (b === 0x5b) { // /CS [/Indexed /Cs1 …], /F [/A85 /Fl]
        i++;
        let first = '';
        const color = previous === 'CS' || previous === 'ColorSpace';
        while (i < n && data[i] !== 0x5d) {
          if (data[i] === 0x2f) {
            i++;
            const name = nameAt();
            first ||= name;
            if (color) colors.push(name);
          } else if (data[i] === 0x28) { i++; skipString(); } else i++;
        }
        i++;
        value(first);
      } else if (isDelimiter(b)) i++;
      else {
        const start = i;
        while (i < n && !isSpace(data[i]) && !isDelimiter(data[i])) i++;
        if (i - start === 2 && data[start] === 0x49 && data[start + 1] === 0x44) break; // ID
        value(String.fromCharCode(...data.subarray(start, Math.min(i, start + 32))));
      }
    }
    i = imageEnd(data, imageDataEnd(data, i + 1, keys));
    return colors;
  };

  while (i < n) {
    const b = data[i];
    const kind = KIND[b];
    if (kind === 1) { i++; continue; }
    if (from < 0 && b !== 0x25) from = i;
    if (kind === 4) {
      if (numbers && !depth) operands.push(i);
      do i++; while (i < n && KIND[data[i]] === 4);
      // Operador colado no número ("40Tf"): é lido na próxima volta. "1e5" é um número que alguns programas escrevem.
      if (i < n && (data[i] | 32) === 0x65) {
        let k = i + 1;
        while (k < n && isNumeric(data[k])) k++;
        if (k > i + 1 && (k === n || isSpace(data[k]) || isDelimiter(data[k]))) i = k;
      }
    } else if (b === 0x25) while (i < n && data[i] !== 10 && data[i] !== 13) i++;
    else if (b === 0x2f) {
      i++;
      const name = nameAt();
      if (!depth) names.push(name);
    } else if (b === 0x28) { i++; skipString(); } else if (b === 0x3c && data[i + 1] !== 0x3c) {
      while (i < n && data[i] !== 0x3e) i++;
      if (i++ >= n) throw new Unreadable(); // sem fim: engoliria o que vem depois (as edições, o OCR)
    } else if (b === 0x3c) { depth++; i += 2; } else if (b === 0x5b) { depth++; i++; } else if (b === 0x3e || b === 0x5d) {
      depth = Math.max(0, depth - 1);
      i += b === 0x3e ? 2 : 1;
    } else if (isDelimiter(b)) i++; // chave ou parêntese perdido: os leitores ignoram
    else {
      const start = i;
      do i++; while (i < n && KIND[data[i]] !== 1 && KIND[data[i]] !== 2);
      const op = i - start === 1 ? SHORT[b] : i - start < 6 ? BY_CODE.get(codeOf(data, start, i)) : undefined;
      if (depth && (op === 'true' || op === 'false' || op === 'null')) continue;
      depth = 0; // lista ou dicionário sem fim: o operador fecha
      if (op === undefined) {
        if (!lenient) throw new Unreadable();
      } else if (op === 'BX') lenient++;
      else if (op === 'EX') lenient = Math.max(0, lenient - 1);
      else if (op === 'BI') on(op, inlineImage(), operands, i, from);
      else on(op, names, operands, i, from);
      from = -1;
      if (names.length) names.length = 0; // esvaziar sem precisar, milhões de vezes, custa caro
      if (operands.length) operands.length = 0;
    }
  }
}

/** O número que começa em data[at]. */
export function numberAt(data, at) {
  // Quase todos: sinal, dígitos e no máximo um ponto. O resto passa pelo caminho lento.
  let i = at;
  const minus = data[i] === 0x2d;
  if (minus || data[i] === 0x2b) i++;
  let whole = 0;
  let scale = 0;
  let digits = 0;
  for (; ; i++) {
    const d = data[i] - 0x30;
    if (d >= 0 && d <= 9) { whole = whole * 10 + d; scale *= 10; digits++; } else if (data[i] === 0x2e && !scale) scale = 1;
    else break;
  }
  if (digits && digits < 16 && !(KIND[data[i]] === 4 || (data[i] | 32) === 0x65)) return (minus ? -whole : whole) / (scale || 1);
  let end = at;
  while (end < data.length && (isNumeric(data[end]) || (data[end] | 32) === 0x65)) end++;
  const text = String.fromCharCode(...data.subarray(at, Math.min(end, at + 64)));
  const value = parseFloat(text.replace(/^[+-]+(?=[+-])/, ''));
  return Number.isFinite(value) ? value : 0;
}

const HEX = Uint8Array.from({ length: 256 }, (_, b) => (b >= 0x30 && b <= 0x39 ? b - 0x30 : (b | 32) >= 0x61 && (b | 32) <= 0x66 ? (b | 32) - 0x57 : 255));
const ESCAPES = { 0x6e: 10, 0x72: 13, 0x74: 9, 0x62: 8, 0x66: 12 };

/**
 * Os textos e os números dos operandos de um operador de texto (Tj, TJ, ' e "), na ordem.
 * @param {Uint8Array} data
 * @param {number} from onde a instrução começa (readContent)
 * @param {number} to onde ela termina
 * @returns {Array<number[] | number>} cada texto como a lista de bytes dele
 */
export function textPieces(data, from, to) {
  const out = [];
  let i = from;
  while (i < to) {
    const b = data[i];
    if (b === 0x28) {
      const bytes = [];
      i++;
      for (let open = 1; i < to;) {
        let c = data[i++];
        if (c === 0x5c) {
          c = data[i++];
          if (c >= 0x30 && c <= 0x37) {
            let code = c - 0x30;
            for (let k = 0; k < 2 && data[i] >= 0x30 && data[i] <= 0x37; k++) code = code * 8 + data[i++] - 0x30;
            bytes.push(code & 255);
          } else if (c === 13) { if (data[i] === 10) i++; } else if (c !== 10) bytes.push(ESCAPES[c] ?? c);
          continue;
        }
        if (c === 0x28) open++;
        else if (c === 0x29 && --open === 0) break;
        bytes.push(c);
      }
      out.push(bytes);
    } else if (b === 0x3c) {
      const bytes = [];
      let high = -1;
      for (i++; i < to && data[i] !== 0x3e; i++) {
        const v = HEX[data[i]];
        if (v > 15) continue;
        if (high < 0) high = v;
        else { bytes.push(high * 16 + v); high = -1; }
      }
      if (high >= 0) bytes.push(high * 16);
      i++;
      out.push(bytes);
    } else if (b === 0x25) while (i < to && data[i] !== 10 && data[i] !== 13) i++;
    else if (KIND[b] === 4) {
      out.push(numberAt(data, i));
      while (i < to && KIND[data[i]] === 4) i++;
    } else i++;
  }
  return out;
}

// O número dos operandos de um Tf, sem contar o nome da fonte; NaN se não há um só.
function sizeIn(data, from, to) {
  const out = [];
  let i = from;
  while (i < to) {
    const b = data[i];
    if (b === 0x25) while (i < to && data[i] !== 10 && data[i] !== 13) i++;
    else if (KIND[b] === 4) {
      out.push(numberAt(data, i));
      while (i < to && KIND[data[i]] === 4) i++;
    } else {
      i++;
      if (b === 0x2f) while (i < to && !isSpace(data[i]) && !isDelimiter(data[i])) i++;
    }
  }
  return out.length === 1 ? out[0] : NaN;
}

const SHOWS = new Set(['Tj', 'TJ', "'", '"']);
const CALLS = { Do: 'XObject', Tf: 'Font', gs: 'ExtGState', cs: 'ColorSpace', CS: 'ColorSpace', scn: 'Pattern', SCN: 'Pattern', sh: 'Shading' };

/**
 * Os nomes de recursos que um conteúdo chama, por lista.
 * @param {Uint8Array} data o conteúdo já descompactado
 * @returns {Record<string, Set<string>> & {letters: Map<string, Set<number>>}} letters: por fonte, os códigos de um byte
 *   dos textos escritos com ela ('' quando a fonte não foi escolhida neste conteúdo); exact: o texto pede a medida pelas letras
 *   (pageTextItems, em pdf-render.js)
 */
export function contentNames(data) {
  const used = Object.fromEntries(CATEGORIES.map((key) => [key, new Set()]));
  Object.defineProperty(used, 'letters', { value: new Map() }); // não é uma lista de recursos: fora da contagem
  Object.defineProperty(used, 'exact', { value: false, writable: true });
  let font = '';
  const stack = [];
  readContent(data, (op, names, _, at, from) => {
    if (op === 'q') { stack.push(font); return; }
    if (op === 'Q') { font = stack.length ? stack.pop() : font; return; }
    if (SHOWS.has(op)) {
      if (!used.letters.has(font)) used.letters.set(font, new Set());
      const codes = used.letters.get(font);
      for (const piece of textPieces(data, from, at)) if (typeof piece !== 'number') for (const code of piece) codes.add(code);
      return;
    }
    if (op === 'Tf') {
      if (!(sizeIn(data, from, at) > 0)) used.exact = true;
    }
    if (!names.length) return;
    if (op === 'Tf') font = names.at(-1);
    if (op === 'BI') for (const name of names) used.ColorSpace.add(name);
    else if (CALLS[op]) used[CALLS[op]].add(names.at(-1));
    else if ((op === 'BDC' || op === 'DP') && names.length > 1) used.Properties.add(names.at(-1));
  }, { numbers: false });
  return used;
}

// ---------- Quem usa o quê ----------

const NO_CODES = new Set();

// Os nomes das letras de uma fonte Type3 para estes códigos; null quando a lista da fonte não diz algum deles.
function glyphNames(doc, font, codes) {
  const encoding = doc.resolve(font.get('Encoding'));
  const list = encoding instanceof PdfDict ? doc.resolve(encoding.get('Differences')) : null;
  if (!Array.isArray(list)) return null;
  const named = new Map();
  let code = 0;
  for (const each of list) {
    const item = doc.resolve(each);
    if (typeof item === 'number') code = item;
    else if (item instanceof PdfName) named.set(code++, item.value);
  }
  const plain = !encoding.has('BaseEncoding');
  if (!plain && [...codes].some((each) => !named.has(each))) return null;
  return new Set([...codes].map((each) => named.get(each)));
}

// Um conteúdo (formulário, padrão ou letra) alcançado por outro, com a lista que ele herda se não tiver uma.
const ownResources = (stream, inherited) => stream.dict.get('Resources') ?? inherited;

// O stream que vai para a cópia: o refeito sem as camadas ocultas (pdf-layers.js), quando há.
// Depois, o sem descrições escondidas (pdf-trim.js) e, na imagem, o sem metadados (pdf-images.js).
export function current(doc, stream) {
  const plain = doc.layers?.streams.get(stream) ?? stream;
  return doc.clean?.streams.get(plain) ?? plain;
}

/**
 * Percorre o que um conteúdo usa e chama os visitantes. Cada par (conteúdo, lista) uma vez só.
 * @param {object} doc
 * @param {{role: (value: object, role: string, glyph?: boolean) => void, use: (map: PdfDict, name: string) => void,
 *   names: (stream: PdfStream) => Record<string, Set<string>> | null, failed: () => void, allLetters?: boolean}} on
 *   allLetters: de cada fonte Type3, conta todas as letras, e não só as escritas
 */
export function walker(doc, on) {
  const seen = new Map(); // conteúdo → listas com que já foi lido, com os nomes que cada uma não tem
  let page = null; // a lista da página: vários leitores procuram nela o nome que falta na lista do bloco
  let missed = new Set(); // as faltas já procuradas nesta página
  let drawnLetters = false; // a página usa uma fonte Type3
  let inherited = false; // um bloco escreve com a fonte de quem o chamou
  const queue = [];
  const startPage = (resources) => {
    page = resources;
    missed = new Set();
    drawnLetters = inherited = false;
  };
  // A letra desenhada numa fonte que o bloco não escolheu: não dá para saber de qual fonte ela é.
  const settle = () => { if (drawnLetters && inherited) on.failed(); };
  const content = (stream, resources) => queue.push([stream, resources]);
  // Uma cor pode apontar para outra da mesma lista pelo nome ([/Indexed /Cs1 …]).
  const color = (value, resources, depth = 0) => {
    const space = doc.resolve(value);
    if (Array.isArray(space) && depth < 4) for (const item of space.slice(0, 4)) color(item, resources, depth + 1);
    if (!(space instanceof PdfName)) return;
    const map = doc.resolve(doc.resolve(resources)?.get?.('ColorSpace'));
    if (!(map instanceof PdfDict) || !map.has(space.value) || depth > 4) return;
    on.role(doc.resolve(resources), 'resources');
    on.role(map, 'names');
    on.use(map, space.value);
    if (map.get(space.value) !== value) color(map.get(space.value), resources, depth + 1);
  };
  const image = (stream, resources) => {
    on.role(stream, 'image');
    color(stream.dict.get('ColorSpace'), resources);
    for (const key of ['SMask', 'Mask']) {
      const mask = doc.resolve(stream.dict.get(key));
      if (mask instanceof PdfStream) on.role(mask, 'image');
    }
  };
  const form = (stream, resources) => {
    on.role(stream, 'form');
    content(stream, ownResources(stream, resources));
  };
  // codes: as letras escritas com ela; sem saber quais, todas.
  const font = (value, resources, codes) => {
    if (!(value instanceof PdfDict)) return;
    if (!isName(doc.resolve(value.get('Subtype')), 'Type3')) return on.role(value, 'font');
    on.role(value, 'type3');
    drawnLetters = true;
    const own = value.get('Resources') ?? resources;
    const list = doc.resolve(own);
    if (list instanceof PdfDict && value.has('Resources')) on.role(list, 'resources');
    // De cada letra, conta o que ela chama.
    const letters = doc.resolve(value.get('CharProcs'));
    if (letters instanceof PdfDict) {
      on.role(letters, 'names');
      const called = codes ? glyphNames(doc, value, codes) : null;
      for (const [name, item] of letters) {
        if (called && !called.has(name)) continue;
        on.use(letters, name);
        const stream = doc.resolve(item);
        if (stream instanceof PdfStream) { on.role(stream, 'content', true); content(stream, own); }
      }
    }
  };
  const state = (value, resources) => {
    if (!(value instanceof PdfDict)) return;
    on.role(value, 'state');
    const mask = doc.resolve(value.get('SMask'));
    if (mask instanceof PdfDict) {
      on.role(mask, 'mask');
      const group = doc.resolve(mask.get('G'));
      if (group instanceof PdfStream) form(group, resources);
    }
    const pair = doc.resolve(value.get('Font'));
    if (Array.isArray(pair)) font(doc.resolve(pair[0]), resources);
  };
  const shading = (value, resources) => {
    const dict = value instanceof PdfStream ? value.dict : value;
    if (!(dict instanceof PdfDict)) return;
    on.role(value, 'shading');
    color(dict.get('ColorSpace'), resources);
  };
  const visit = {
    XObject(value, resources) {
      if (!(value instanceof PdfStream)) return false;
      const subtype = doc.resolve(value.dict.get('Subtype'));
      if (isName(subtype, 'Image')) image(value, resources);
      else if (isName(subtype, 'Form')) form(value, resources);
      else return false; // nenhum leitor desenha
      return true;
    },
    Pattern(value, resources) {
      if (value instanceof PdfStream) {
        on.role(value, 'tiling');
        content(value, ownResources(value, resources));
      } else if (value instanceof PdfDict) {
        on.role(value, 'pattern');
        shading(doc.resolve(value.get('Shading')), resources);
        state(doc.resolve(value.get('ExtGState')), resources);
      }
    },
    Font: font, ExtGState: state, Shading: shading, ColorSpace: color,
    Properties: () => false, // camadas e arquivos associados: nada do que ela guarda se vê, e as camadas já foram resolvidas
  };
  const use = (names, resources) => {
    const list = doc.resolve(resources);
    if (!(list instanceof PdfDict)) return;
    on.role(list, 'resources');
    for (const key of CATEGORIES) {
      const map = doc.resolve(list.get(key));
      if (!(map instanceof PdfDict)) continue;
      on.role(map, 'names');
      for (const name of key === 'ColorSpace' ? [...names[key], ...DEFAULT_SPACES] : names[key]) {
        if (map.has(name) && visit[key](doc.resolve(map.get(name)), resources, key === 'Font' && !on.allLetters ? names.letters?.get(name) ?? NO_CODES : undefined) !== false) on.use(map, name);
      }
    }
    if (names.letters?.has('')) inherited = true;
  };
  // Os nomes que a lista não tem, ou null.
  const missing = (names, list) => {
    let some = false;
    const left = Object.fromEntries(CATEGORIES.map((key) => {
      const map = doc.resolve(list?.get?.(key));
      const absent = [...names[key]].filter((name) => !(map instanceof PdfDict && map.has(name)));
      if (absent.length) some = true;
      return [key, new Set(absent)];
    }));
    left.letters = names.letters;
    return some ? left : null;
  };
  const step = (stream, resources, names) => {
    const list = doc.resolve(resources);
    if (!seen.has(stream)) seen.set(stream, new Map());
    const lists = seen.get(stream);
    if (!lists.has(list)) {
      lists.set(list, names && missing(names, list));
      if (names) use(names, resources);
      else on.failed();
    }
    const left = lists.get(list);
    if (left && !missed.has(left) && doc.resolve(page) !== list) {
      missed.add(left);
      use(left, page);
    }
  };
  return { queue, form, use, step, startPage, settle };
}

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
    const trimmed = doc.clean?.annots.get(page)?.get(annot);
    if (trimmed?.away) continue; // fora da área visível
    // Sem o que estiver em camadas ocultas nem fora da área visível.
    const placed = placeAppearance(doc, doc.box(annot.get('Rect')), trimmed?.streams.get(appearance) ?? current(doc, appearance));
    if (placed) out.push(placed);
  }
  return out;
}

/** Uma aparência na posição dela: {stream, matrix}, ou null se não há o que desenhar. */
export function placeAppearance(doc, rect, appearance) {
  const bbox = doc.box(appearance.dict.get('BBox'));
  if (!rect || !bbox) return null;
  const m = doc.resolve(appearance.dict.get('Matrix'));
  const [a, b, c, d, e, f] = Array.isArray(m) && m.length === 6 && m.every((v) => typeof v === 'number') ? m : [1, 0, 0, 1, 0, 0];
  const corners = [[bbox[0], bbox[1]], [bbox[2], bbox[1]], [bbox[0], bbox[3]], [bbox[2], bbox[3]]]
    .map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  if (box[2] - box[0] <= 0 || box[3] - box[1] <= 0) return null;
  const sx = (rect[2] - rect[0]) / (box[2] - box[0]);
  const sy = (rect[3] - rect[1]) / (box[3] - box[1]);
  // Aparência sem /Subtype /Form não pode ser desenhada com Do: completa o dicionário.
  const dict = new PdfDict(appearance.dict);
  dict.set('Type', new PdfName('XObject'));
  dict.set('Subtype', new PdfName('Form'));
  return { stream: new PdfStream(dict, appearance.data), matrix: [sx, 0, 0, sy, rect[0] - box[0] * sx, rect[1] - box[1] * sy] };
}

/**
 * As anotações que a cópia pode desenhar, com todos os desenhos de cada uma (a caixa pode ser marcada no app).
 * @returns {Array<{annot: PdfDict, rect: number[], streams: PdfStream[]}>}
 */
export function annotationStates(doc, page) {
  const annots = doc.resolve(page.node.get('Annots'));
  const out = [];
  for (const ref of Array.isArray(annots) ? annots.slice(0, 2000) : []) {
    const annot = doc.resolve(ref);
    if (!(annot instanceof PdfDict)) continue;
    const flags = doc.resolve(annot.get('F')) ?? 0;
    const subtype = doc.resolve(annot.get('Subtype'));
    if (flags & (2 | 32) || isName(subtype, 'Popup') || isName(subtype, 'Link') || doc.layers?.isHidden(annot.get('OC'))) continue;
    const rect = doc.box(annot.get('Rect'));
    const appearance = doc.resolve(doc.resolve(annot.get('AP'))?.get?.('N'));
    const states = appearance instanceof PdfDict ? [...appearance.values()].slice(0, 100).map((item) => doc.resolve(item)) : [appearance];
    if (rect) out.push({ annot, rect, streams: states.filter((item) => item instanceof PdfStream) });
  }
  return out;
}

// Todos os desenhos das anotações da página que a cópia pode pôr nela: os estados todos (a caixa pode ser marcada no app).
export function annotationForms(doc, page) {
  const annots = doc.resolve(page.node.get('Annots'));
  const out = [];
  for (const ref of Array.isArray(annots) ? annots.slice(0, 2000) : []) {
    const annot = doc.resolve(ref);
    const flags = annot instanceof PdfDict ? doc.resolve(annot.get('F')) ?? 0 : 0;
    const trimmed = doc.clean?.annots.get(page)?.get(annot);
    if (flags & (2 | 32) || trimmed?.away) continue; // oculta, ou fora da área visível: nunca vai
    const appearance = annot instanceof PdfDict ? doc.resolve(doc.resolve(annot.get('AP'))?.get?.('N')) : null;
    const states = appearance instanceof PdfDict ? [...appearance.values()].slice(0, 100).map((item) => doc.resolve(item)) : [appearance];
    out.push(...states.filter((item) => item instanceof PdfStream).map((item) => trimmed?.streams.get(item) ?? item));
  }
  return out;
}

export function pageContents(doc, index) {
  const clean = doc.clean?.contents.get(index); // só com o que a página mostra (pdf-trim.js)
  if (clean) return clean.map((ref) => doc.resolve(ref));
  const own = doc.layers?.contents.get(index); // refeito sem as camadas ocultas
  if (own) return [own];
  const value = doc.pages[index].node.get('Contents');
  const list = doc.resolve(value);
  return (Array.isArray(list) ? list : [value]).map((item) => doc.resolve(item)).filter((item) => item instanceof PdfStream);
}

// Conteúdos já lidos, pelos bytes: a conferência não descompacta nem lê de novo o que a cópia levou igual.
class Texts {
  constructor() { this.sizes = new Map(); }

  find(data, kind) {
    return this.sizes.get(data.length)?.find((each) => each.kind === kind && sameBytes(each.data, data))?.names ?? null;
  }

  add(data, kind, names) {
    if (!this.sizes.has(data.length)) this.sizes.set(data.length, []);
    const list = this.sizes.get(data.length);
    if (list.length < 1000) list.push({ data, kind, names });
  }
}

export function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Como o conteúdo está gravado; null se não é um dos jeitos comuns.
function textKind(doc, { dict }) {
  const filter = doc.resolve(dict.get('Filter')) ?? null;
  if (doc.resolve(dict.get('DecodeParms')) != null || dict.has('F') || (filter && !(filter instanceof PdfName))) return null;
  return filter?.value ?? '';
}

/**
 * Lê o conteúdo das páginas e de tudo o que elas chamam. Deixa em doc.usage os nomes de cada conteúdo, e em
 * doc.unreadable as páginas que não dá para ler com segurança (posições a partir de 0).
 */
export async function prepareUsage(doc) {
  const { maxDecoded = MAX_DECODED, maxContents = MAX_CONTENTS } = doc.limits;
  const budget = { left: maxDecoded };
  // streams: bytes do conteúdo → nomes, ou null se não deu para ler; drawn: por página, os streams que ela desenha
  // exact: o texto de alguma página pode pedir a medida pelas letras (contentNames)
  const usage = { pages: [], streams: new Map(), drawn: [], texts: new Texts(), exact: false };
  const breathe = breather();
  doc.usage = usage;
  doc.unreadable = new Set();
  const read = async (streams) => {
    // Os mesmos bytes já lidos: neste PDF ou, na conferência, no PDF de origem.
    const [stream] = streams;
    const kind = streams.length === 1 ? textKind(doc, stream) : null;
    if (kind !== null) {
      for (const texts of [usage.texts, ...(doc.limits.known ?? [])]) {
        const names = texts.find(stream.data, kind);
        if (names) { usage.exact ||= names.exact; return names; }
      }
    }
    const names = await readNew(streams);
    usage.exact ||= names?.exact ?? true;
    if (names && kind !== null) usage.texts.add(stream.data, kind, names);
    return names;
  };
  const readNew = async (streams) => {
    try {
      const parts = [];
      for (const stream of streams) parts.push(await decodeContent(doc, stream, budget), Uint8Array.of(10));
      return contentNames(join(parts, parts.reduce((sum, part) => sum + part.length, 0)));
    } catch (err) {
      if (err instanceof Unreadable || err instanceof InflateError || err instanceof PdfError) return null;
      throw err;
    }
  };
  const { queue, form, use, step, startPage } = walker(doc, {
    role(value, role) { if (role === 'state' && value.has('Font')) usage.exact = true; }, use() {}, failed() {},
  });
  for (const [index, page] of doc.pages.entries()) {
    await breathe();
    const names = await read(pageContents(doc, index));
    usage.pages.push(names);
    startPage(page.attrs.Resources);
    if (names) use(names, page.attrs.Resources);
    for (const stream of annotationForms(doc, page)) form(stream, page.attrs.Resources);
    while (queue.length) {
      const [original, resources] = queue.pop();
      const stream = current(doc, original);
      if (!usage.streams.has(stream.data)) {
        usage.streams.set(stream.data, usage.streams.size < maxContents ? await read([stream]) : null);
        if (!usage.streams.get(stream.data)) usage.exact = true;
      }
      step(original, resources, usage.streams.get(stream.data));
    }
  }
  for (const index of doc.pages.keys()) {
    await breathe();
    const marks = pageMarks(doc, [index], { forms: annotationForms(doc, doc.pages[index]) });
    if (!marks || doc.clean?.doubt.has(index)) doc.unreadable.add(index);
    usage.drawn.push(marks && [...marks.roles].filter(([value, role]) => value instanceof PdfStream && DRAWN.has(role) && !marks.glyphs.has(value))
      .map(([value]) => value));
  }
}

// Os papéis de um stream que carrega o que se vê. As letras das fontes Type3 ficam de fora, como as das outras fontes.
const DRAWN = new Set(['content', 'form', 'image', 'tiling', 'shading']);

/** Devolve o controle à tela de vez em quando: um PDF grande leva segundos para ser lido. */
export function breather(every = 40) {
  let last = performance.now();
  return () => {
    if (performance.now() - last < every) return undefined;
    return new Promise((resolve) => { setTimeout(() => { last = performance.now(); resolve(); }, 0); });
  };
}

// O papel de um objeto que já tinha um: null se os dois não podem ser o mesmo objeto. O conteúdo da página pode ser também
// um formulário, e um dicionário vazio serve para tudo (há programa que grava os objetos iguais uma vez só).
function bothRoles(value, before, role) {
  if (!before || before === role) return role;
  if ((before === 'form' && role === 'content') || (before === 'content' && role === 'form')) return 'form';
  return value instanceof PdfDict && !value.size ? role : null;
}

/**
 * As páginas que não podem ir juntas na mesma cópia, porque dividem um objeto que cada uma usa de um jeito.
 * @returns {Set<number>} vazio, quase sempre
 */
export function conflicting(doc, indices) {
  const out = new Set();
  if (!doc.usage || pageMarks(doc, indices)) return out;
  const roles = new Map();
  for (const index of indices) {
    const marks = pageMarks(doc, [index]);
    const own = marks && [...marks.roles].map(([value, role]) => [value, bothRoles(value, roles.get(value), role)]);
    if (!own || own.some(([, role]) => !role)) out.add(index);
    else for (const [value, role] of own) roles.set(value, role);
  }
  return out;
}

/**
 * O que estas páginas usam, juntas: a mesma lista dividida por várias páginas fica com a soma dos nomes que elas chamam.
 * @param {object} doc
 * @param {number[]} indices
 * @param {{appearances?: Map<number, Array<{stream: PdfStream}>>, resources?: Map<number, unknown>, forms?: PdfStream[]}} [options]
 *   appearances: os desenhos das anotações que a cópia põe em cada página; resources: a lista de recursos de cada
 *   página, no lugar da do arquivo; forms: outros desenhos que contam como usados
 * @returns {{roles: Map<object, string>, names: Map<PdfDict, Set<string>>} | null} null se alguma parte não dá para ler
 */
export function pageMarks(doc, indices, { appearances, resources, forms = [] } = {}) {
  const marks = { roles: new Map(), names: new Map(), glyphs: new Set() };
  let ok = true;
  const { queue, form, use, step, startPage, settle } = walker(doc, {
    role(value, role, glyph = false) {
      const both = bothRoles(value, marks.roles.get(value), role);
      if (!both) ok = false; // o mesmo objeto com dois papéis
      marks.roles.set(value, both ?? role);
      if (glyph) marks.glyphs.add(value);
      if (role === 'names' && !marks.names.has(value)) marks.names.set(value, new Set());
    },
    use: (map, name) => marks.names.get(map).add(name),
    failed: () => { ok = false; },
  });
  const read = (stream) => {
    const known = doc.usage.streams.get(stream.data);
    if (known !== undefined || stream.dict.has('Filter')) return known ?? null;
    try {
      return contentNames(stream.data); // desenho que o app acabou de fazer (pdf-form.js): sem compressão
    } catch (err) {
      if (err instanceof Unreadable) return null;
      throw err;
    }
  };
  const drain = () => {
    while (queue.length && ok) {
      const [stream, list] = queue.pop();
      step(stream, list, read(current(doc, stream)));
    }
  };
  for (const index of indices) {
    const page = doc.pages[index];
    for (const stream of pageContents(doc, index)) if (!marks.roles.has(stream)) marks.roles.set(stream, 'content');
    const list = resources?.has(index) ? resources.get(index) : page.attrs.Resources;
    startPage(list);
    if (doc.usage.pages[index]) use(doc.usage.pages[index], list);
    else ok = false;
    const drawn = appearances?.get(index) ?? flattenAnnotations(doc, page);
    for (const { stream } of drawn) form(stream, list);
    drain();
    settle();
  }
  startPage(null);
  for (const stream of forms) form(stream, null);
  drain();
  return ok ? marks : null;
}

// ---------- O que vai de cada objeto ----------

// As chaves de cada tipo que mudam o que se vê: o resto (metadados, versões alternativas, arquivos presos) não vai.
const STREAM_KEYS = ['Filter', 'DecodeParms', 'Length', 'DL'];
const KEYS = {
  content: STREAM_KEYS,
  image: [...STREAM_KEYS, 'Type', 'Subtype', 'Width', 'Height', 'ColorSpace', 'BitsPerComponent', 'Intent', 'ImageMask', 'Mask', 'Decode',
    'Interpolate', 'SMask', 'SMaskInData', 'Matte', 'Name'],
  form: [...STREAM_KEYS, 'Type', 'Subtype', 'FormType', 'BBox', 'Matrix', 'Resources', 'Group', 'Name'],
  tiling: [...STREAM_KEYS, 'Type', 'PatternType', 'PaintType', 'TilingType', 'BBox', 'XStep', 'YStep', 'Resources', 'Matrix'],
  pattern: ['Type', 'PatternType', 'Shading', 'Matrix', 'ExtGState'],
  shading: [...STREAM_KEYS, 'ShadingType', 'ColorSpace', 'Background', 'BBox', 'AntiAlias', 'Coords', 'Domain', 'Function', 'Extend', 'Matrix',
    'BitsPerCoordinate', 'BitsPerComponent', 'BitsPerFlag', 'Decode', 'VerticesPerRow'],
  state: ['Type', 'LW', 'LC', 'LJ', 'ML', 'D', 'RI', 'OP', 'op', 'OPM', 'Font', 'BG', 'BG2', 'UCR', 'UCR2', 'TR', 'TR2', 'HT', 'FL', 'SM', 'SA',
    'BM', 'SMask', 'CA', 'ca', 'AIS', 'TK', 'UseBlackPtComp', 'HTO'],
  mask: ['Type', 'S', 'G', 'BC', 'TR'],
};
KEYS.font = ['Type', 'Subtype', 'BaseFont', 'Name', 'FirstChar', 'LastChar', 'Widths', 'FontDescriptor', 'Encoding', 'ToUnicode', 'DescendantFonts'];
KEYS.type3 = [...KEYS.font, 'FontBBox', 'FontMatrix', 'CharProcs', 'Resources'];
const ALLOWED = Object.fromEntries(Object.entries(KEYS).map(([role, keys]) => [role, new Set(keys)]));

/**
 * As entradas de um dicionário que vão para a cópia (e que contam como usadas na conferência).
 * @param {object} doc
 * @param {{roles: Map<object, string>, names: Map<PdfDict, Set<string>>}} marks de pageMarks
 * @param {PdfDict} dict
 * @param {string} [role] o papel do objeto (o do stream, quando o dicionário é o dele)
 */
export function usedEntries(doc, marks, dict, role = marks.roles.get(dict)) {
  if (role === 'names') return [...dict].filter(([name]) => marks.names.get(dict)?.has(name));
  if (role === 'resources') {
    return [...dict].filter(([key, value]) => key === 'ProcSet' || (CATEGORIES.includes(key) && marks.names.get(doc.resolve(value))?.size));
  }
  if (ALLOWED[role]) return [...dict].filter(([key]) => ALLOWED[role].has(key));
  // Cores, funções, partes das fontes e o resto: tudo, menos o que não se vê e uma lista de recursos que ninguém lê.
  return [...dict].filter(([key]) => !DROPPED_KEYS.has(key) && key !== 'Resources');
}

/** Página, árvore de páginas, catálogo, anotação ou estrutura: nada que uma página desenha aponta para eles. */
function isStructure(value) {
  const type = value instanceof PdfDict ? value.get('Type') : null;
  return type instanceof PdfName && ['Page', 'Pages', 'Catalog', 'Annot', 'StructElem', 'StructTreeRoot'].includes(type.value);
}

/**
 * Objeto que alguma chave aponta, mas que nenhum conteúdo desenha: uma página, ou uma imagem, um formulário ou um padrão
 * sem papel nenhum. Na cópia, vira null.
 */
export function isStray(marks, value) {
  if (isStructure(value)) return true;
  if (marks.roles.has(value)) return false;
  const dict = value instanceof PdfStream ? value.dict : value;
  return dict instanceof PdfDict && (dict.has('PatternType')
    || (value instanceof PdfStream && ['Image', 'Form'].includes(dict.get('Subtype')?.value)));
}

/**
 * Os números dos objetos alcançados a partir de valores, só pelas entradas usadas.
 * @param {(value: object) => Array<[string, unknown]>} entries
 * @param {(value: unknown) => boolean} [stray] objetos em que o caminho para
 * @returns {Set<number>}
 */
function reach(doc, roots, entries, stray = () => false) {
  const seen = new Set();
  const direct = new Set();
  const stack = [...roots];
  while (stack.length) {
    const value = stack.pop();
    if (value instanceof PdfRef) {
      if (seen.has(value.num) || stray(doc.resolve(value))) continue;
      seen.add(value.num);
      stack.push(doc.object(value.num));
    } else if (Array.isArray(value) || value instanceof PdfDict || value instanceof PdfStream) {
      if (direct.has(value)) continue;
      direct.add(value);
      if (Array.isArray(value)) stack.push(...value);
      else for (const [, item] of entries(value)) stack.push(item);
    }
  }
  return seen;
}

/** Streams que as páginas usam (conteúdo, fontes, imagens, formulários), pelo número do objeto (pdf-compress.js). */
export function usedStreams(doc, indices) {
  if (!doc.usage) return []; // aberto pela versão anterior, numa aba que ficou aberta
  const readable = indices.filter((index) => !doc.unreadable.has(index));
  const marks = pageMarks(doc, readable);
  if (!marks) return [];
  const roots = readable.flatMap((index) => {
    const { attrs, node } = doc.pages[index];
    return [attrs.Resources, node.get('Contents'), node.get('Group')];
  });
  const entries = (value) => (value instanceof PdfStream ? usedEntries(doc, marks, value.dict, marks.roles.get(value))
    : usedEntries(doc, marks, value));
  return [...reach(doc, roots, entries, (value) => isStray(marks, value))].filter((num) => doc.object(num) instanceof PdfStream);
}

// ---------- Conferência do PDF pronto ----------

const CATALOG = new Set(['Type', 'Extensions', 'Pages', 'AcroForm', 'Metadata', 'OutputIntents']); // Extensions: AES-256 (pdf-crypt.js)
const PAGES = new Set(['Type', 'Kids', 'Count']);
const PAGE = new Set(['Type', 'Parent', 'MediaBox', 'CropBox', 'Rotate', 'UserUnit', 'Resources', 'Contents', 'Group', 'Annots']);

/**
 * O que sobra num PDF gerado: objetos que nenhuma página usa e nomes nas listas que nenhum conteúdo chama. Conta como
 * uso o que o próprio app põe: o campo da assinatura com o carimbo, a proteção com senha e os metadados do PDF/A.
 * @param {object} doc o PDF gerado, aberto de novo (openPdf)
 * @returns {string[]} vazio: tudo certo
 */
export function unusedObjects(doc) {
  if (doc.repaired) return ['xref'];
  if (doc.unreadable.size) return [...doc.unreadable].map((index) => `pagina ${index + 1}`);
  const catalog = doc.catalog();
  const special = new Map([[catalog, CATALOG], [doc.resolve(catalog.get('Pages')), PAGES], ...doc.pages.map(({ node }) => [node, PAGE])]);
  const stamps = doc.pages.flatMap((page) => annotationForms(doc, page));
  const marks = pageMarks(doc, doc.pages.map((_, index) => index), { appearances: new Map(doc.pages.map((_, index) => [index, []])), forms: stamps });
  if (!marks) return ['conteudo'];
  const left = [];
  const entries = (value) => {
    const dict = value instanceof PdfStream ? value.dict : value;
    const kept = special.has(value) ? [...value].filter(([key]) => special.get(value).has(key))
      : value instanceof PdfDict && isName(value.get('Type'), 'Annot') ? [...value] : usedEntries(doc, marks, dict, marks.roles.get(value));
    // Uma chave que a cópia nunca leva, com alguma coisa dentro: texto, lista, dicionário ou outro objeto.
    if (kept.length < dict.size && marks.roles.get(value) !== 'names') {
      const keys = new Set(kept.map(([key]) => key));
      for (const [key, item] of dict) if (!keys.has(key) && item !== null && typeof item === 'object' && !(item instanceof PdfName)) left.push(`chave ${key}`);
    }
    return kept;
  };
  const reached = reach(doc, [doc.trailer.get('Root'), doc.trailer.get('Encrypt')], entries);
  for (const [num, entry] of doc.entries) {
    if (entry.type && !reached.has(num) && doc.object(num) !== null) left.push(`objeto ${num}`);
  }
  for (const [map, names] of marks.names) for (const name of map.keys()) if (!names.has(name)) left.push(`nome ${name}`);
  return left;
}
