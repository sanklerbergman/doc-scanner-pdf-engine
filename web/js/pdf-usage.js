// O que as páginas de um PDF usam de verdade (#58). Um PDF guarda listas de recursos (imagens, formulários, fontes,
// padrões…) que várias páginas podem dividir: estar na lista não quer dizer que a página mostra. Aqui, o conteúdo de
// cada página é lido (sem ser desenhado), e só conta o nome que ele chama: a cópia (copyPages, em pdf-reader.js), a
// compressão (pdf-compress.js) e a conferência final (unusedObjects) usam a mesma leitura. Vale também por dentro dos
// formulários, padrões, máscaras e fontes Type3, que têm conteúdo e listas próprias.
//
// Conteúdo que não dá para ler com segurança (compactado num formato desconhecido, corrompido, operador que não existe):
// a página entra em doc.unreadable e não é copiada. O app a transforma em imagem, como a página com tarja.
//
// Importa do pdf-reader.js, que importa este arquivo de volta: os dois só se usam dentro das funções.
import { PdfDict, PdfName, PdfRef, PdfStream, PdfError, isName, DROPPED_KEYS, flattenAnnotations, unpredict } from './pdf-reader.js';
import { inflate, InflateError } from './inflate.js';

export { openPdf } from './pdf-reader.js';

/** As listas de recursos com nomes livres (/Font << /F1 … >>). */
const CATEGORIES = ['Font', 'XObject', 'ExtGState', 'ColorSpace', 'Pattern', 'Shading', 'Properties'];
// Cores que valem no lugar das do aparelho sem ninguém chamar pelo nome.
const DEFAULT_SPACES = ['DefaultGray', 'DefaultRGB', 'DefaultCMYK'];
const MAX_CONTENTS = 100000; // formulários, padrões e letras lidos por arquivo
const MAX_DECODED = 1024 * 1024 * 1024; // conteúdo descompactado por arquivo
const MAX_CONTENT = 128 * 1024 * 1024; // por conteúdo

class Unreadable extends Error {}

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

const FILTERS = {
  FlateDecode: 'flate', Fl: 'flate', LZWDecode: 'lzw', LZW: 'lzw', ASCII85Decode: 'a85', A85: 'a85',
  ASCIIHexDecode: 'hex', AHx: 'hex', RunLengthDecode: 'run', RL: 'run',
};

async function decodeContent(doc, stream, budget) {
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
    if (kind === 'flate') data = data.length ? await inflate(data, 'deflate', MAX_CONTENT, { lenient: true }) : data;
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

const isSpace = (b) => b === 32 || b === 10 || b === 13 || b === 9 || b === 0 || b === 12;
const isDelimiter = (b) => b === 0x28 || b === 0x29 || b === 0x3c || b === 0x3e || b === 0x5b || b === 0x5d || b === 0x7b || b === 0x7d || b === 0x2f || b === 0x25;

const OPERATORS = new Set(['b', 'B', 'b*', 'B*', 'BDC', 'BI', 'BMC', 'BT', 'BX', 'c', 'cm', 'CS', 'cs', 'd', 'd0', 'd1', 'Do',
  'DP', 'EI', 'EMC', 'ET', 'EX', 'f', 'F', 'f*', 'G', 'g', 'gs', 'h', 'i', 'ID', 'j', 'J', 'K', 'k', 'l', 'm', 'M', 'MP', 'n', 'q', 'Q',
  're', 'RG', 'rg', 'ri', 's', 'S', 'SC', 'sc', 'SCN', 'scn', 'sh', 'T*', 'Tc', 'Td', 'TD', 'Tf', 'Tj', 'TJ', 'TL', 'Tm', 'Tr', 'Ts',
  'Tw', 'Tz', 'v', 'w', 'W', 'W*', 'y', "'", '"', 'true', 'false', 'null']);

// Fim de uma imagem embutida: "EI" entre espaços, e o que vem depois tem cara de conteúdo (só letras e sinais).
// Alguns programas colam o EI nos dados: só vale se não houver nenhum separado.
function imageEnd(data, from, glued = false) {
  for (let i = from; i + 1 < data.length; i++) {
    if (data[i] !== 0x45 || data[i + 1] !== 0x49 || (!glued && !isSpace(data[i - 1]))) continue;
    if (i + 2 < data.length && !isSpace(data[i + 2])) continue;
    let k = i + 2;
    const end = Math.min(data.length, i + 18);
    while (k < end && (isSpace(data[k]) || (data[k] > 32 && data[k] < 127))) k++;
    if (k === end) return i + 2;
  }
  if (!glued) return imageEnd(data, from, true);
  throw new Unreadable();
}

/**
 * Os nomes de recursos que um conteúdo chama, por lista.
 * @param {Uint8Array} data o conteúdo já descompactado
 * @returns {Record<string, Set<string>>}
 */
export function contentNames(data) {
  const used = Object.fromEntries(CATEGORIES.map((key) => [key, new Set()]));
  const n = data.length;
  let i = 0;
  let depth = 0; // dentro de << >> ou [ ]: os nomes de lá não são o operando
  let names = []; // os nomes soltos antes do operador
  let lenient = 0; // entre BX e EX, operador desconhecido é ignorado

  const nameAt = () => { // i logo depois da barra
    let out = '';
    while (i < n && !isSpace(data[i]) && !isDelimiter(data[i])) out += String.fromCharCode(data[i++]);
    return out.replace(/#([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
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
    let previous = null;
    for (;;) {
      while (i < n && isSpace(data[i])) i++;
      if (i >= n) throw new Unreadable();
      const b = data[i];
      if (b === 0x2f) {
        i++;
        const name = nameAt();
        if (previous === 'CS' || previous === 'ColorSpace') used.ColorSpace.add(name);
        previous = name;
        continue;
      }
      previous = null;
      if (b === 0x28) { i++; skipString(); } else if (isDelimiter(b)) {
        if (b === 0x25) while (i < n && data[i] !== 10 && data[i] !== 13) i++;
        else {
          i++;
          if (b === 0x5b) { // /CS [/Indexed /Cs1 …]
            while (i < n && data[i] !== 0x5d) {
              if (data[i] === 0x2f) { i++; used.ColorSpace.add(nameAt()); } else if (data[i] === 0x28) { i++; skipString(); } else i++;
            }
          }
        }
      } else {
        const start = i;
        while (i < n && !isSpace(data[i]) && !isDelimiter(data[i])) i++;
        if (i - start === 2 && data[start] === 0x49 && data[start + 1] === 0x44) break; // ID
      }
    }
    i = imageEnd(data, i + 1);
  };

  while (i < n) {
    const b = data[i];
    if (isSpace(b)) i++;
    else if (b === 0x25) while (i < n && data[i] !== 10 && data[i] !== 13) i++;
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
      while (i < n && !isSpace(data[i]) && !isDelimiter(data[i])) i++;
      if ((b >= 0x30 && b <= 0x39) || b === 0x2b || b === 0x2d || b === 0x2e) continue; // número
      let op = '';
      for (let k = start; k < Math.min(i, start + 32); k++) op += String.fromCharCode(data[k]);
      if (depth && (op === 'true' || op === 'false' || op === 'null')) continue;
      depth = 0; // lista ou dicionário sem fim: o operador fecha
      if (!OPERATORS.has(op)) {
        if (!lenient) throw new Unreadable();
      } else if (op === 'BX') lenient++;
      else if (op === 'EX') lenient = Math.max(0, lenient - 1);
      else if (op === 'BI') inlineImage();
      else if (names.length) {
        const last = names.at(-1);
        if (op === 'Do') used.XObject.add(last);
        else if (op === 'Tf') used.Font.add(last);
        else if (op === 'gs') used.ExtGState.add(last);
        else if (op === 'cs' || op === 'CS') used.ColorSpace.add(last);
        else if (op === 'scn' || op === 'SCN') used.Pattern.add(last);
        else if (op === 'sh') used.Shading.add(last);
        else if ((op === 'BDC' || op === 'DP') && names.length > 1) used.Properties.add(last);
      }
      names = [];
    }
  }
  return used;
}

// ---------- Quem usa o quê ----------

// Um conteúdo (formulário, padrão ou letra) alcançado por outro, com a lista que ele herda se não tiver uma.
const ownResources = (stream, inherited) => stream.dict.get('Resources') ?? inherited;

// O stream que vai para a cópia: o refeito sem as camadas ocultas (pdf-layers.js), quando há.
const current = (doc, stream) => doc.layers?.streams.get(stream) ?? stream;

/**
 * Percorre o que um conteúdo usa e chama os visitantes. Cada par (conteúdo, lista) uma vez só.
 * @param {object} doc
 * @param {{role: (value: object, role: string) => void, use: (map: PdfDict, name: string) => void,
 *   names: (stream: PdfStream) => Record<string, Set<string>> | null, failed: () => void}} on
 */
function walker(doc, on) {
  const seen = new Map(); // conteúdo → Set das listas com que já foi lido
  const queue = [];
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
  const font = (value, resources) => {
    if (!(value instanceof PdfDict)) return;
    if (!isName(doc.resolve(value.get('Subtype')), 'Type3')) return on.role(value, 'font');
    on.role(value, 'type3');
    const own = value.get('Resources') ?? resources;
    const list = doc.resolve(own);
    if (list instanceof PdfDict && value.has('Resources')) on.role(list, 'resources');
    // As letras ficam todas, como o mapa de letras das outras fontes; de cada uma, só o que ela chama.
    const letters = doc.resolve(value.get('CharProcs'));
    if (letters instanceof PdfDict) {
      for (const item of letters.values()) {
        const stream = doc.resolve(item);
        if (stream instanceof PdfStream) { on.role(stream, 'content'); content(stream, own); }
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
    Font: font, ExtGState: state, Shading: shading, ColorSpace: color, Properties() {},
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
        if (map.has(name) && visit[key](doc.resolve(map.get(name)), resources) !== false) on.use(map, name);
      }
    }
  };
  const step = (stream, resources, names) => {
    const list = doc.resolve(resources);
    if (!seen.has(stream)) seen.set(stream, new Set());
    if (seen.get(stream).has(list)) return;
    seen.get(stream).add(list);
    if (names) use(names, resources);
    else on.failed();
  };
  return { queue, form, use, step };
}

// Todos os desenhos das anotações da página que a cópia pode pôr nela: os estados todos (a caixa pode ser marcada no app).
function annotationForms(doc, page) {
  const annots = doc.resolve(page.node.get('Annots'));
  const out = [];
  for (const ref of Array.isArray(annots) ? annots.slice(0, 2000) : []) {
    const annot = doc.resolve(ref);
    const flags = annot instanceof PdfDict ? doc.resolve(annot.get('F')) ?? 0 : 0;
    if (flags & (2 | 32)) continue; // oculta: nunca vai
    const appearance = annot instanceof PdfDict ? doc.resolve(doc.resolve(annot.get('AP'))?.get?.('N')) : null;
    const states = appearance instanceof PdfDict ? [...appearance.values()].slice(0, 100).map((item) => doc.resolve(item)) : [appearance];
    out.push(...states.filter((item) => item instanceof PdfStream));
  }
  return out;
}

function pageContents(doc, index) {
  const own = doc.layers?.contents.get(index); // refeito sem as camadas ocultas
  if (own) return [own];
  const value = doc.pages[index].node.get('Contents');
  const list = doc.resolve(value);
  return (Array.isArray(list) ? list : [value]).map((item) => doc.resolve(item)).filter((item) => item instanceof PdfStream);
}

/**
 * Lê o conteúdo das páginas e de tudo o que elas chamam. Deixa em doc.usage os nomes de cada conteúdo, e em
 * doc.unreadable as páginas que não dá para ler com segurança (posições a partir de 0).
 */
export async function prepareUsage(doc) {
  const budget = { left: MAX_DECODED };
  const usage = { pages: [], streams: new Map() }; // streams: bytes do conteúdo → nomes, ou null se não deu para ler
  doc.usage = usage;
  doc.unreadable = new Set();
  const read = async (streams) => {
    try {
      const parts = [];
      for (const stream of streams) parts.push(await decodeContent(doc, stream, budget), Uint8Array.of(10));
      return contentNames(join(parts, parts.reduce((sum, part) => sum + part.length, 0)));
    } catch (err) {
      if (err instanceof Unreadable || err instanceof InflateError || err instanceof PdfError) return null;
      throw err;
    }
  };
  const { queue, form, use, step } = walker(doc, { role() {}, use() {}, failed() {} });
  for (const [index, page] of doc.pages.entries()) {
    const names = await read(pageContents(doc, index));
    usage.pages.push(names);
    if (names) use(names, page.attrs.Resources);
    for (const stream of annotationForms(doc, page)) form(stream, page.attrs.Resources);
    while (queue.length) {
      const [original, resources] = queue.pop();
      const stream = current(doc, original);
      if (!usage.streams.has(stream.data)) {
        usage.streams.set(stream.data, usage.streams.size < MAX_CONTENTS ? await read([stream]) : null);
      }
      step(original, resources, usage.streams.get(stream.data));
    }
  }
  doc.pages.forEach((_, index) => {
    if (!pageMarks(doc, [index], { forms: annotationForms(doc, doc.pages[index]) })) doc.unreadable.add(index);
  });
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
  const marks = { roles: new Map(), names: new Map() };
  let ok = true;
  const { queue, form, use, step } = walker(doc, {
    role(value, role) {
      const before = marks.roles.get(value);
      if (before === 'form' && role === 'content') role = 'form'; // o conteúdo da página é também um formulário
      if (before && before !== role && !(before === 'content' && role === 'form')) ok = false; // o mesmo objeto com dois papéis
      marks.roles.set(value, role);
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
  for (const index of indices) {
    const page = doc.pages[index];
    for (const stream of pageContents(doc, index)) if (!marks.roles.has(stream)) marks.roles.set(stream, 'content');
    const list = resources?.has(index) ? resources.get(index) : page.attrs.Resources;
    if (doc.usage.pages[index]) use(doc.usage.pages[index], list);
    else ok = false;
    const drawn = appearances?.get(index) ?? flattenAnnotations(doc, page);
    for (const { stream } of drawn) form(stream, list);
  }
  for (const stream of forms) form(stream, null);
  while (queue.length && ok) {
    const [stream, list] = queue.pop();
    step(stream, list, read(current(doc, stream)));
  }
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
