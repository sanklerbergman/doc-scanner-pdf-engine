// Desenho que a página cita e que não existe no PDF (#75): os leitores ignoram a citação e mostram o resto. O PDF.js ignora
// também, mas avisa do mesmo jeito que avisa de uma imagem estragada, e aí o app recusaria a página (#68). Aqui, o leitor do
// app separa os dois casos: só sai a chamada do que com certeza não existe, e a página é desenhada de novo, sem ela. Se
// ainda faltar alguma coisa nesse desenho, a página continua recusada. O aviso da #68 não muda.
//
// Não existe: em todas as listas de recursos que a página alcança, o nome não está ou aponta para um objeto que a tabela do
// arquivo não tem e que uma busca nos bytes também não acha, nem solto nem dentro de um pacote de objetos. Contam as listas
// que o PDF.js soma: a da página, as de todos os níveis de cima, a do dicionário do próprio conteúdo e as dos blocos,
// padrões, letras e anotações. Todo o resto é dúvida, e na dúvida a chamada fica: objeto na tabela que não deu para ler,
// tabela refeita, pacote ou conteúdo ilegível.
import { PdfDict, PdfRef, PdfStream, Parser, isName, copyPages } from './pdf-reader.js';
import { Unreadable, decodeContent, contentNames, readContent, pageContents, current, sameBytes } from './pdf-usage.js';
import * as usage from './pdf-usage.js';
import * as append from './pdf-append.js';
import { decryptedFile } from './pdf-plain.js';
import { buildPdf } from './pdf.js';

// A aba aberta antes da atualização pode ter estes dois módulos na versão anterior, sem estes nomes: aí nada é tirado, e a
// página com tarja continua recusada, como antes, até a aba ser recarregada.
const { walker, annotationForms } = usage;
const { write } = append;

const DOUBT = Symbol('dúvida');
const CHUNK = 1 << 20;
const OVERLAP = 256; // um cabeçalho "12 0 obj" cortado entre dois pedaços
const HEADER = /(?<!\d)(\d{1,50})[\s\0]{1,100}\d{1,10}[\s\0]{1,100}obj/g;
const MAX_DICT = 1 << 20;
const latin1 = new TextDecoder('latin1');

// ---------- O que está no arquivo ----------

// O dicionário que vem logo depois de "obj", sem ler os dados: os de uma versão antiga podem não ter fim conhecido, e procurar
// o fim de cada um pararia a tela. null: não é um dicionário. O que não se lê, mas pode ser um pacote de objetos, recusa.
// spend: conta os bytes lidos, para a soma ter limite.
function dictAt(bytes, at, spend) {
  for (let size = 4096; ; size *= 16) {
    const part = bytes.subarray(at, at + size);
    const last = size >= MAX_DICT || part.length < size;
    const parser = new Parser(part);
    let dict = null;
    let other = false;
    try {
      parser.skip();
      if (parser.pos + 1 < part.length && !(part[parser.pos] === 0x3c && part[parser.pos + 1] === 0x3c)) {
        other = true;
      } else {
        dict = parser.value();
        parser.skip();
      }
    } catch { dict = null; }
    spend(dict || other ? parser.pos : part.length);
    if (other) return null;
    if (dict && (last || parser.pos + 6 <= part.length)) {
      const stream = latin1.decode(part.subarray(parser.pos, parser.pos + 6)) === 'stream';
      return { dict, data: stream ? at + parser.pos + 6 : null };
    }
    if (!last) continue; // pode só ter acabado o pedaço
    const text = latin1.decode(part);
    const end = text.indexOf('endobj');
    if (end < 0 || /First|ObjStm|#/.test(text.slice(0, end))) throw new Unreadable();
    return null;
  }
}

// Os dados de um pacote de objetos, a partir do fim da palavra "stream".
function packAt(doc, dict, at, spend) {
  const { bytes } = doc;
  let pos = at;
  if (bytes[pos] === 13) pos++;
  if (bytes[pos] === 10) pos++;
  const length = doc.resolve(dict.get('Length'));
  const after = Number.isInteger(length) && length >= 0 ? latin1.decode(bytes.subarray(pos + length, pos + length + 12)) : '';
  if (after.trimStart().startsWith('endstream')) {
    return new PdfStream(dict, bytes.subarray(pos, pos + length));
  }
  for (let from = pos; from < bytes.length; from += 4096) { // tamanho errado: até o primeiro "endstream"
    const part = bytes.subarray(from, from + 4096 + 8);
    spend(part.length);
    const found = latin1.decode(part).indexOf('endstream');
    if (found < 0) continue;
    let end = from + found;
    while (end > pos && (bytes[end - 1] === 10 || bytes[end - 1] === 13)) end--;
    return new PdfStream(dict, bytes.subarray(pos, end));
  }
  throw new Unreadable();
}

/** Os números de todos os objetos que aparecem nos bytes, estejam ou não na tabela. Recusa se algum pacote não dá para ler. */
async function numbersIn(doc) {
  const found = new Set();
  const { bytes } = doc;
  const reader = Object.create(doc, { decoded: { value: 0, writable: true } }); // a conta do que já foi descompactado é só daqui
  let left = bytes.length * 2 + 16 * CHUNK; // arquivo normal fica muito abaixo; o feito para prender a tela é recusado
  const spend = (count) => { left -= count; if (left < 0) throw new Unreadable(); };
  for (let from = 0; from < bytes.length; from += CHUNK) {
    const start = Math.max(0, from - OVERLAP);
    for (const match of latin1.decode(bytes.subarray(start, from + CHUNK)).matchAll(HEADER)) {
      const num = Number(match[1]);
      const offset = start + match.index;
      found.add(num);
      const head = dictAt(bytes, offset + match[0].length, spend);
      if (!head || head.data === null || !(head.dict.has('First') || isName(doc.resolve(head.dict.get('Type')), 'ObjStm'))) continue;
      const entry = doc.entries.get(num);
      const listed = entry?.type === 1 && entry.offset === offset;
      if (!listed && doc.security) throw new Unreadable(); // cifrado, e a chave já foi embora
      const pack = doc.security ? doc.object(num) : packAt(doc, head.dict, head.data, spend);
      if (!(pack instanceof PdfStream)) throw new Unreadable();
      const [count, first] = ['N', 'First'].map((key) => doc.resolve(pack.dict.get(key)));
      const header = latin1.decode((await reader.decode(pack)).subarray(0, first)).split(/[\s\0]+/).filter(Boolean);
      if (!(count >= 0) || header.length !== count * 2 || !header.every((each) => /^\d+$/.test(each))) throw new Unreadable();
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

/** Os desenhos de uma lista de recursos: o dicionário, null se não há ou DOUBT. */
async function drawings(doc, resources) {
  let list = await follow(doc, resources);
  if (list instanceof PdfDict) list = await follow(doc, list.get('XObject'));
  return list === null || list instanceof PdfDict ? list : DOUBT;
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
  const lists = []; // todas as listas de recursos que a página alcança, cada uma uma vez
  const known = new Set();
  const reach = (resources) => {
    const list = doc.resolve(resources) ?? resources;
    if (list === undefined || known.has(list)) return;
    known.add(list);
    lists.push(resources);
  };
  const contents = new Map(); // o primeiro stream → o conteúdo; left: os nomes que faltam na lista mais próxima dele
  const read = async (streams, resources) => {
    reach(resources);
    if (!contents.has(streams[0])) {
      const parts = [];
      for (const stream of streams) parts.push(await decodeContent(doc, current(doc, stream), budget));
      const data = new Uint8Array(parts.reduce((sum, part) => sum + part.length + 1, 0)).fill(10);
      let pos = 0;
      for (const part of parts) { data.set(part, pos); pos += part.length + 1; }
      contents.set(streams[0], { streams, parts, data, names: contentNames(data), near: new Set(), left: new Map() });
    }
    const content = contents.get(streams[0]);
    if (content.streams.length !== streams.length) throw new Unreadable(); // conteúdo da página e bloco ao mesmo tempo
    const near = doc.resolve(resources);
    if (content.near.has(near)) return content.names;
    content.near.add(near);
    for (const [key, names] of Object.entries(content.names)) {
      const map = names.size ? doc.resolve(near?.get?.(key)) : null;
      for (const name of names) {
        if (map instanceof PdfDict && map.has(name)) continue;
        if (!content.left.has(`${key}/${name}`)) content.left.set(`${key}/${name}`, { key, name, next: 0 });
      }
    }
    return content.names;
  };
  // Todas as letras das fontes Type3: a fonte pode ser escolhida fora do bloco que escreve com ela.
  const { queue, form, use, step, startPage } = walker(doc, { role() {}, use() {}, failed() {}, allLetters: true });
  startPage(page.attrs.Resources);
  const own = pageContents(doc, index);
  if (own.length) use(await read(own, page.attrs.Resources), page.attrs.Resources);
  // O PDF.js soma à lista da página as de todos os níveis de cima e, antes dela, a do dicionário do próprio conteúdo (o do
  // arquivo: o conteúdo refeito sem as camadas ocultas não a leva).
  reach(page.attrs.Resources);
  const nodes = new Set();
  for (let node = page.node; node !== null && !nodes.has(node); node = await follow(doc, node.get('Parent'))) {
    if (!(node instanceof PdfDict)) throw new Unreadable();
    nodes.add(node);
    reach(node.get('Resources'));
  }
  for (const { dict } of pageContents(Object.create(doc, { layers: { value: null }, clean: { value: null } }), index)) {
    if (!dict.has('Resources')) continue;
    reach(dict.get('Resources'));
    if (own.length) use(await read(own, dict.get('Resources')), dict.get('Resources'));
  }
  for (const stream of annotationForms(doc, page)) form(stream, page.attrs.Resources);
  // O nome que falta na lista mais próxima pode vir de outra: o bloco que está lá também é lido, com o que ele chama.
  let tries = 200000;
  const nothing = contentNames(new Uint8Array(0));
  const elsewhere = () => {
    for (const { left } of contents.values()) {
      for (const each of left.values()) {
        for (; each.next < lists.length; each.next++) {
          if (tries-- <= 0) throw new Unreadable();
          use({ ...nothing, [each.key]: new Set([each.name]) }, lists[each.next]);
        }
      }
    }
    return queue.length > 0;
  };
  do {
    while (queue.length) {
      const [stream, resources] = queue.pop();
      step(stream, resources, await read([stream], resources));
    }
  } while (elsewhere());

  const maps = [];
  for (const list of lists) maps.push(await drawings(doc, list));
  const answers = new Map();
  const absent = async (name) => {
    for (const map of maps) {
      if (map === DOUBT || (map?.has(name) && await follow(doc, map.get(name)) !== null)) return false;
    }
    return true;
  };
  const out = new Map();
  for (const { streams, parts, data, names } of contents.values()) {
    const gone = new Set();
    for (const name of names.XObject) {
      if (!answers.has(name)) answers.set(name, await absent(name));
      if (answers.get(name)) gone.add(name);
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
 *   não do arquivo aberto. A página em dúvida nas camadas nunca é copiada
 * @returns {Promise<{bytes: Uint8Array, index: number} | null>} null: nada a tirar com certeza
 */
export async function withoutAbsent(doc, index, copied) {
  if (!walker || !annotationForms || !write) return null;
  try {
    if (!copied) {
      // O arquivo como ele é: o PDF.js cuida sozinho das camadas ocultas e do que está fora da área visível.
      const plain = Object.create(doc, { layers: { value: null }, clean: { value: null } });
      const changed = await withoutCalls(plain, index);
      if (!changed.size) return null;
      // Com senha, não dá para acrescentar no arquivo cifrado: vai o decifrado, com os conteúdos trocados.
      if (doc.security && doc.repaired) return null;
      const bytes = doc.security ? decryptedFile(plain, index, changed) : appended(plain, changed);
      return bytes && { bytes, index: doc.security ? 0 : index };
    }
    // Sem o que o pdf-trim.js refez: é só um desenho, e a área visível corta o resto. Assim, os conteúdos são os das camadas.
    const drawn = Object.create(doc, { clean: { value: null } });
    const changed = await withoutCalls(drawn, index);
    if (!changed.size) return null;
    const { layers } = doc;
    const contents = new Map(layers?.contents);
    if (contents.has(index)) contents.set(index, changed.get(contents.get(index)) ?? contents.get(index));
    const streams = new Map([...layers?.streams ?? [], ...changed]);
    // A página em dúvida nas camadas (doubt) continua sem cópia.
    const view = Object.create(drawn, { layers: { value: { isHidden: (oc) => !!layers?.isHidden(oc), doubt: layers?.doubt ?? new Map(), contents, streams } } });
    const copy = copyPages(view, [index], { fill: doc.form?.fill([index]), whole: true });
    return { bytes: buildPdf([{ copy: { source: copy, page: copy.pages.get(index) } }]), index: 0 };
  } catch (err) {
    console.warn('Página de PDF com uma citação sem leitura:', err);
    return null;
  }
}
