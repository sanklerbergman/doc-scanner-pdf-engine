// Desenho que a página cita e que não existe no PDF (#75): os leitores ignoram a citação e mostram o resto. O PDF.js ignora
// também, mas avisa do mesmo jeito que avisa de uma imagem estragada, e aí o app recusaria a página (#68). Aqui, o leitor do
// app separa os dois casos: só sai a chamada do que com certeza não existe, e a página é desenhada de novo, sem ela. Se
// ainda faltar alguma coisa nesse desenho, a página continua recusada. O aviso da #68 não muda.
//
// Não existe: o nome não está na lista do bloco (e em nenhuma outra que a página alcança ele é algo), ou aponta para um
// objeto que a tabela do arquivo não tem e que uma busca nos bytes também não acha, nem solto nem dentro de um pacote de
// objetos. Todo o resto é dúvida, e na dúvida a chamada fica: objeto na tabela que não deu para ler, tabela refeita, pacote
// ou conteúdo ilegível.
import { PdfDict, PdfRef, PdfStream, isName, copyPages } from './pdf-reader.js';
import { Unreadable, decodeContent, contentNames, readContent, pageContents, current, sameBytes } from './pdf-usage.js';
import * as usage from './pdf-usage.js';
import * as append from './pdf-append.js';
import { buildPdf } from './pdf.js';

// A aba aberta antes da atualização pode ter estes dois módulos na versão anterior, sem estes nomes: aí nada é tirado, e a
// página com tarja continua recusada, como antes, até a aba ser recarregada.
const { walker, annotationForms } = usage;
const { write } = append;

const DOUBT = Symbol('dúvida');
const CHUNK = 1 << 20;
const OVERLAP = 256; // um cabeçalho "12 0 obj" cortado entre dois pedaços
const HEADER = /(?<!\d)(\d{1,10})[\s\0]{1,100}\d{1,10}[\s\0]{1,100}obj/g;

// ---------- O que está no arquivo ----------

/** Os números de todos os objetos que aparecem nos bytes, estejam ou não na tabela; null se algum pacote não dá para ler. */
async function numbersIn(doc) {
  const found = new Set();
  const reader = Object.create(doc, { decoded: { value: 0, writable: true } }); // a conta do que já foi descompactado é só daqui
  const latin1 = new TextDecoder('latin1');
  for (let from = 0; from < doc.bytes.length; from += CHUNK) {
    const start = Math.max(0, from - OVERLAP);
    for (const match of latin1.decode(doc.bytes.subarray(start, from + CHUNK)).matchAll(HEADER)) {
      const num = Number(match[1]);
      const offset = start + match.index;
      found.add(num);
      const entry = doc.entries.get(num);
      const listed = entry?.type === 1 && entry.offset === offset;
      const value = listed ? doc.object(num) : doc.parseObjectAt(offset)?.value;
      if (!(value instanceof PdfStream) || !(isName(doc.resolve(value.dict.get('Type')), 'ObjStm') || value.dict.has('First'))) continue;
      if (!listed && doc.security) return null; // cifrado, e a chave já foi embora
      const [count, first] = ['N', 'First'].map((key) => doc.resolve(value.dict.get(key)));
      const header = latin1.decode((await reader.decode(value)).subarray(0, first)).split(/[\s\0]+/).filter(Boolean);
      if (!(count >= 0) || header.length !== count * 2 || !header.every((each) => /^\d+$/.test(each))) return null;
      header.forEach((each, i) => { if (i % 2 === 0) found.add(Number(each)); });
    }
  }
  return found;
}

const numbers = new WeakMap(); // bytes do arquivo → promessa de numbersIn
async function isGone(doc, num) {
  if (doc.repaired || doc.entries.get(num)?.type) return false;
  if (!numbers.has(doc.bytes)) numbers.set(doc.bytes, numbersIn(doc).catch(() => null));
  const present = await numbers.get(doc.bytes);
  return !!present && !present.has(num);
}

// O valor no fim das referências; null: não existe; DOUBT: existe, ou pode existir, e não foi lido.
async function follow(doc, value) {
  for (let i = 0; value instanceof PdfRef; i++) {
    const next = i < 32 ? doc.object(value.num) : DOUBT;
    if (next === null || next === undefined) return await isGone(doc, value.num) ? null : DOUBT;
    value = next;
  }
  return value ?? null;
}

/** O nome numa lista de recursos: 'fora' (a lista não o tem), 'nada' (aponta para o que não existe), 'algo' ou 'dúvida'. */
async function named(doc, resources, name) {
  let list = await follow(doc, resources);
  if (list instanceof PdfDict) list = await follow(doc, list.get('XObject'));
  if (list === null) return 'fora';
  if (!(list instanceof PdfDict)) return 'dúvida';
  if (!list.has(name)) return 'fora';
  const value = await follow(doc, list.get(name));
  return value === null ? 'nada' : value instanceof PdfStream ? 'algo' : 'dúvida';
}

// ---------- A página sem as chamadas ----------

const SPACES = new Set([0, 9, 10, 12, 13, 32]);

// Troca por espaços as chamadas (/Nome Do) destes nomes. O tamanho não muda.
function blank(data, names) {
  const out = data.slice();
  readContent(data, (op, operands, _, end) => {
    const name = operands.at(-1);
    if (op !== 'Do' || !names.has(name)) return;
    let at = end - 2;
    while (at > 0 && SPACES.has(data[at - 1])) at--;
    const slash = at > 0 ? data.lastIndexOf(0x2f, at - 1) : -1;
    const raw = slash < 0 || at - slash > 1000 ? '' : String.fromCharCode(...data.subarray(slash + 1, at));
    if (raw.replace(/#([0-9a-f]{2})/gi, (_all, hex) => String.fromCharCode(parseInt(hex, 16))) !== name) throw new Unreadable();
    out.fill(32, slash, at);
    out.fill(32, end - 2, end);
  }, { numbers: false });
  return out;
}

/**
 * Os conteúdos de uma página (dela, dos blocos, padrões, letras e anotações) sem as chamadas do que não existe.
 * @returns {Promise<Map<PdfStream, PdfStream>>} o original → o novo, só dos que mudam. Vazio: nada a tirar com certeza
 */
async function withoutCalls(doc, index) {
  const page = doc.pages[index];
  const budget = { left: doc.limits.maxDecoded ?? 1024 * 1024 * 1024 };
  const lists = new Set([page.attrs.Resources]);
  const contents = new Map(); // o primeiro stream → o conteúdo, com as listas em que ele é lido (inside)
  const read = async (streams, resources) => {
    lists.add(resources);
    if (!contents.has(streams[0])) {
      const parts = [];
      for (const stream of streams) parts.push(await decodeContent(doc, current(doc, stream), budget));
      const data = new Uint8Array(parts.reduce((sum, part) => sum + part.length + 1, 0)).fill(10);
      let pos = 0;
      for (const part of parts) { data.set(part, pos); pos += part.length + 1; }
      contents.set(streams[0], { streams, parts, data, names: contentNames(data), inside: new Set() });
    }
    const content = contents.get(streams[0]);
    if (content.streams.length !== streams.length) throw new Unreadable(); // conteúdo da página e bloco ao mesmo tempo
    content.inside.add(resources);
    return content.names;
  };
  const { queue, form, use, step, startPage } = walker(doc, { role() {}, use() {}, failed() {} });
  startPage(page.attrs.Resources);
  const own = pageContents(doc, index);
  if (own.length) use(await read(own, page.attrs.Resources), page.attrs.Resources);
  for (const stream of annotationForms(doc, page)) form(stream, page.attrs.Resources);
  while (queue.length) {
    const [stream, resources] = queue.pop();
    step(stream, resources, await read([stream], resources));
  }

  // Nome fora da lista do bloco: vários leitores o procuram nas de fora. Se em alguma ele é algo, não é um que não existe.
  const absent = async (name, resources) => {
    const here = await named(doc, resources, name);
    if (here !== 'fora') return here === 'nada';
    for (const list of lists) if (!['fora', 'nada'].includes(await named(doc, list, name))) return false;
    return true;
  };
  const out = new Map();
  for (const { streams, parts, data, names, inside } of contents.values()) {
    const gone = new Set();
    for (const name of names.XObject) {
      let all = true;
      for (const list of inside) all &&= await absent(name, list);
      if (all) gone.add(name);
    }
    if (!gone.size) continue;
    const clean = blank(data, gone);
    let pos = 0;
    for (const [i, stream] of streams.entries()) {
      const part = clean.slice(pos, pos + parts[i].length);
      pos += parts[i].length + 1;
      const before = out.get(stream); // o mesmo stream duas vezes na página
      if (before && !sameBytes(before.data, part)) throw new Unreadable();
      const dict = new PdfDict(current(doc, stream).dict);
      for (const key of ['Filter', 'DecodeParms', 'DL']) dict.delete(key);
      dict.set('Length', part.length);
      out.set(stream, new PdfStream(dict, part));
    }
  }
  return out;
}

// O arquivo com os conteúdos trocados, acrescentados no fim com o mesmo número: o resto é lido como no original.
function appended(doc, changed) {
  if (doc.repaired || typeof doc.startxref !== 'number') return null;
  const chunks = [doc.bytes];
  let length = doc.bytes.length;
  const push = (data) => {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  let table = 'xref\n';
  let left = changed.size;
  for (const [num, value] of doc.cache) {
    const stream = changed.get(value);
    if (!stream) continue;
    const { gen } = doc.parseObjectAt(doc.entries.get(num).offset);
    left--;
    push('\n');
    table += `${num} 1\n${String(length).padStart(10, '0')} ${String(gen).padStart(5, '0')} n \n`;
    push(`${num} ${gen} obj\n${write(stream.dict)}\nstream\n`);
    push(stream.data);
    push('\nendstream\nendobj\n');
  }
  if (left) return null;
  const at = length;
  const trailer = ['Size', 'Root', 'ID'].filter((key) => doc.trailer.has(key)).map((key) => `/${key} ${write(doc.trailer.get(key))}`);
  push(`${table}trailer\n<< ${trailer.join(' ')} /Prev ${doc.startxref} >>\nstartxref\n${at}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let pos = 0;
  for (const chunk of chunks) { out.set(chunk, pos); pos += chunk.length; }
  return out;
}

/**
 * Um PDF com a página como o app a desenha, sem as chamadas do que não existe.
 * @param {object} doc documento do pdf-reader
 * @param {number} index página, a partir de 0
 * @param {boolean} copied o app desenha a página a partir de uma cópia que ele monta (PDF com senha ou campos com valor), e
 *   não do arquivo aberto
 * @returns {Promise<{bytes: Uint8Array, index: number} | null>} null: nada a tirar com certeza
 */
export async function withoutAbsent(doc, index, copied) {
  if (!walker || !annotationForms || !write) return null;
  try {
    if (!copied) {
      const plain = Object.create(doc, { layers: { value: null } }); // o PDF.js cuida sozinho das camadas ocultas
      const changed = await withoutCalls(plain, index);
      const bytes = changed.size ? appended(plain, changed) : null;
      return bytes && { bytes, index };
    }
    const changed = await withoutCalls(doc, index);
    if (!changed.size) return null;
    const { layers } = doc;
    const contents = new Map(layers?.contents);
    if (contents.has(index)) contents.set(index, changed.get(contents.get(index)) ?? contents.get(index));
    const streams = new Map([...layers?.streams ?? [], ...changed]);
    const view = Object.create(doc, { layers: { value: { isHidden: (oc) => !!layers?.isHidden(oc), contents, streams } } });
    const copy = copyPages(view, [index], { fill: doc.form?.fill([index]), whole: true });
    return { bytes: buildPdf([{ copy: { source: copy, page: copy.pages.get(index) } }]), index: 0 };
  } catch (err) {
    console.warn('Página de PDF com uma citação sem leitura:', err);
    return null;
  }
}
