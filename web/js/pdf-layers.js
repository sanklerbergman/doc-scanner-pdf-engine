// Camadas de um PDF (conteúdo opcional, "OCG"): partes da página que o autor pode mostrar ou esconder, como
// anotações internas ou rascunhos. A tabela de camadas fica no catálogo (/OCProperties), que não vai para o
// PDF novo; sem ela, qualquer leitor mostraria tudo, inclusive o que estava escondido.
//
// Por isso, ao abrir um PDF com camadas, o conteúdo das camadas ocultas sai das páginas: texto, imagens e
// desenhos. O que muda o estado gráfico (posição, cor, recorte) continua, para o resto da página ficar no
// mesmo lugar. Quando não dá para garantir isso, a página sai como imagem, igual à prévia: o PDF.js a desenha do arquivo
// original, com as camadas. Num PDF com senha, o PDF.js a desenha do arquivo decifrado (pdf-plain.js), que tem as mesmas camadas.
//
// O nome de uma camada fica na lista de recursos, e há várias: a do bloco, a da página, as dos nós de cima da árvore e a
// do próprio conteúdo. Vale a que a prévia usa (joinResources). Quando outra diz o contrário, a página fica em dúvida.
//
// Importa do pdf-reader.js, que importa este arquivo de volta: os dois só se usam dentro das funções.
import { Parser, Keyword, PdfDict, PdfName, PdfRef, PdfStream, PdfError, isName, formatNumber, NAME_MAPS } from './pdf-reader.js';
import { t } from './i18n.js';

const MAX_STREAMS = 20000;
// O que não dá para separar, com o motivo (já no idioma da tela): a página fica em dúvida (prepareLayers).
class Inseparable extends Error {}
const refused = (reason) => new Inseparable(reason);

const encoder = new TextEncoder();
const WHITESPACE = new Set([0, 9, 10, 12, 13, 32]);

// Desenho de caminho. Numa camada oculta ele sai com o caminho todo; o que também recorta (W) só deixa de pintar ("n").
const PATH = new Set(['m', 'l', 'c', 'v', 'y', 'h', 're']);
const PAINT = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*']);
// Mudam a posição do texto para um ponto que não depende do texto mostrado antes.
const MOVE = new Set(['BT', 'ET', 'Td', 'TD', 'T*', 'Tm', "'", '"']);

const MAX_NESTED = 10; // níveis de uma expressão (/VE) que o PDF.js lê
const MAX_ITEMS = 10000; // partes de uma expressão: as listas podem se repetir, e cada nível multiplica o de cima
const idOf = (value) => (value instanceof PdfRef ? `${value.num} ${value.gen}` : null);

/**
 * Se cada camada está à vista, pela regra da prévia, e não pela norma do PDF: o que a pessoa não vê não pode ir junto. É a
 * conta do PDF.js de web/vendor (OptionalContentConfig.isVisible e, no worker, parseMarkedContentProps): a lista /OFF e o
 * /ViewState /OFF escondem, e nada religa (nem o /AS nem o /Intent). O test/pdf-layers-preview.test.js compara os dois.
 * @returns {((oc: unknown) => boolean | null) | null} null quando o PDF não tem camadas. A função devolve null quando o PDF.js
 *   não consegue ler o que está no lugar da camada: ele mostra a marca do conteúdo, e não desenha a imagem nem o bloco
 */
function visibility(doc) {
  const props = doc.resolve(doc.catalog().get('OCProperties'));
  if (!(props instanceof PdfDict)) return null;
  const groups = readGroups(doc, props);

  // [regra, camada ou outra expressão, ...]. A camada que não está na lista do PDF mostra tudo.
  const holds = ([rule, ...items]) => {
    if (!items.length) return true;
    for (const item of items) {
      if (!Array.isArray(item) && !groups.has(item)) return true;
      const on = Array.isArray(item) ? holds(item) : groups.get(item);
      if (rule === 'Not') return !on;
      if (rule === 'And' && !on) return false;
      if (rule === 'Or' && on) return true;
    }
    return rule === 'And';
  };
  let items = 0;
  const expression = (list, depth = 1) => {
    if ((items += list.length) > MAX_ITEMS) throw refused(t('conteúdos demais'));
    const rule = doc.resolve(list[0])?.value;
    if (depth > MAX_NESTED || list.length < 2 || !['And', 'Or', 'Not'].includes(rule)) return [];
    const out = [rule];
    for (const item of list.slice(1)) {
      const value = doc.resolve(item);
      if (Array.isArray(value)) out.push(expression(value, depth + 1));
      else if (item instanceof PdfRef) out.push(idOf(item));
    }
    return out;
  };
  // Um grupo (OCMD): a primeira camada que decide a regra vale.
  const DECIDES = new Map([['', [true, true]], ['AnyOn', [true, true]], ['AllOn', [false, false]], ['AnyOff', [false, true]], ['AllOff', [true, false]]]);
  const together = (ids, policy) => {
    const [state, answer] = DECIDES.get(policy) ?? [];
    if (state === undefined) return true;
    for (const id of ids) {
      if (!groups.has(id)) return true;
      if (groups.get(id) === state) return answer;
    }
    return !answer;
  };

  const read = (oc, dict) => {
    const type = doc.resolve(dict.get('Type'));
    if (isName(type, 'OCG')) return groups.get(idOf(oc)) ?? true;
    if (!isName(type, 'OCMD')) return true;
    const rules = doc.resolve(dict.get('VE'));
    items = 0;
    const parsed = Array.isArray(rules) ? expression(rules) : [];
    if (parsed.length) return !groups.size || holds(parsed);
    const list = doc.resolve(dict.get('OCGs'));
    if (!Array.isArray(list) && !(list instanceof PdfDict)) return true;
    if (Array.isArray(list) && list.some((item) => item == null)) return null;
    const policy = doc.resolve(dict.get('P'));
    return !groups.size || together((Array.isArray(list) ? list : [dict.get('OCGs')]).map(idOf), policy instanceof PdfName ? policy.value : 'AnyOn');
  };
  const known = new Map(); // camada → a resposta: a mesma marca pode vir milhares de vezes
  return (oc) => {
    const dict = doc.resolve(oc);
    if (!(dict instanceof PdfDict)) return null;
    const key = idOf(oc) ?? dict;
    if (!known.has(key)) known.set(key, read(oc, dict));
    return known.get(key);
  };
}

// As camadas do PDF: qual → à vista. Vazio quando o PDF.js não aproveita a lista, e aí nada é escondido.
function readGroups(doc, props) {
  const config = doc.resolve(props.get('D'));
  const list = doc.resolve(props.get('OCGs'));
  const groups = new Map();
  if (!(config instanceof PdfDict) || !Array.isArray(list)) return groups;
  const refs = (value) => { const items = doc.resolve(value); return Array.isArray(items) ? items.filter((item) => item instanceof PdfRef) : []; };
  const base = !isName(doc.resolve(config.get('BaseState')), 'OFF');
  const off = [];
  for (const ref of refs(list)) {
    const group = doc.resolve(ref);
    if (!(group instanceof PdfDict)) return new Map(); // uma só sem leitura, e ele desiste de todas
    groups.set(idOf(ref), base);
    const usage = doc.resolve(group.get('Usage'));
    const view = usage instanceof PdfDict ? doc.resolve(usage.get('View')) : null;
    if (view instanceof PdfDict && isName(doc.resolve(view.get('ViewState')), 'OFF')) off.push(ref);
  }
  const set = (items, on) => { for (const ref of items) if (groups.has(idOf(ref))) groups.set(idOf(ref), on); };
  set(refs(config.get('ON')), true);
  set([...refs(config.get('OFF')), ...off], false);
  return groups;
}

// Fim dos dados de uma imagem embutida (BI ... ID dados EI): "EI" entre espaços.
function inlineImageEnd(data, from) {
  for (let i = from; i + 1 < data.length; i++) {
    if (data[i] === 0x45 && data[i + 1] === 0x49 && WHITESPACE.has(data[i - 1])
      && (i + 2 === data.length || WHITESPACE.has(data[i + 2]))) return i + 2;
  }
  return -1;
}

const number = (n) => (typeof n === 'number' ? formatNumber(n) : '0');

const NEWLINE = Uint8Array.of(10);
const NOTHING = new Uint8Array(0); // no lugar do que saiu depois de escrito

// Junta pedaços de bytes, com um separador entre eles.
function concat(parts, separator) {
  const all = parts.flatMap((part, i) => (i ? [separator, part] : [part]));
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let pos = 0;
  for (const part of all) { out.set(part, pos); pos += part.length; }
  return out;
}

// ---------- Onde os nomes estão ----------

/**
 * Põe em page.attrs a lista de recursos da página como o PDF.js a monta, e a prévia com ela: a de cada nó da árvore, do mais perto ao
 * mais longe, e cada categoria (fontes, imagens, camadas...) vem inteira da primeira que a tem. A do conteúdo, quando ele é
 * um só, vem na frente, nome por nome. Quando a da própria página basta, é ela mesma, como está no arquivo.
 * Em page.lists ficam todas as listas em que algum leitor pode procurar um nome dela.
 */
export function joinResources(doc) {
  const memo = new Map(); // as já montadas, uma vez para cada grupo de listas
  for (const page of doc.pages) {
    const list = resourcesOf(doc, page, memo);
    if (list !== page.attrs.Resources) page.attrs = { ...page.attrs, Resources: list };
  }
}

function resourcesOf(doc, page, memo) {
  const [nearest, ...above] = page.lists;
  const value = page.node.get('Contents');
  const contents = doc.resolve(value);
  const own = (Array.isArray(contents) ? contents : [value]).map((item) => doc.resolve(item))
    .filter((stream) => stream instanceof PdfStream && stream.dict.has('Resources')).map((stream) => stream.dict.get('Resources'));
  if (own.length) page.lists = [...own, ...page.lists];
  const first = doc.resolve(nearest);
  let list = nearest;
  if (first instanceof PdfDict && above.length) {
    const known = memo.get(first) ?? [];
    memo.set(first, known);
    let entry = known.find(({ lists }) => lists.length === above.length && lists.every((each, i) => each === above[i]));
    if (!entry) {
      const merged = new PdfDict(first);
      for (const each of above) {
        const dict = doc.resolve(each);
        if (dict instanceof PdfDict) for (const [key, item] of dict) if (NAME_MAPS.has(key) && !merged.has(key)) merged.set(key, item);
      }
      entry = { lists: above, list: merged.size > first.size ? merged : nearest };
      known.push(entry);
    }
    list = entry.list;
  }
  const inner = own.length && !Array.isArray(contents) ? doc.resolve(own[0]) : null;
  if (!(inner instanceof PdfDict) || !inner.size) return list;
  const merged = new PdfDict(inner);
  const outer = doc.resolve(list);
  if (outer instanceof PdfDict) {
    for (const [key, item] of outer) {
      if (!merged.has(key)) merged.set(key, item);
      else if (merged.get(key) instanceof PdfDict && item instanceof PdfDict) merged.set(key, new PdfDict([...item, ...merged.get(key)]));
    }
  }
  return merged;
}

/**
 * Um lugar onde um conteúdo procura os nomes. A página usa a lista dela; others são as outras em que ela poderia procurar.
 * O bloco com lista própria só usa ela, e up é de onde ele foi chamado. No padrão (whole: false), a categoria que falta na
 * lista dele vem de quem o chama.
 */
class Place {
  constructor(doc, list, { up = null, others = [], whole = true } = {}) {
    Object.assign(this, { doc, list, up, others, whole, inside: new Map() });
  }

  map(category, list = this.list) {
    const map = this.doc.resolve(this.doc.resolve(list)?.get?.(category));
    return map instanceof PdfDict ? map : null;
  }

  // O que a prévia acha com este nome.
  find(category, name) {
    const map = this.map(category);
    if (!map && this.up && !this.whole) return this.up.find(category, name);
    return map?.get(name);
  }

  // O que há com este nome em todas as listas daqui para cima.
  *all(category, name) {
    for (const list of [this.list, ...this.others]) {
      const value = this.map(category, list)?.get(name);
      if (value != null) yield value;
    }
    if (this.up) yield* this.up.all(category, name);
  }

  // Um conteúdo chamado daqui, com a lista dele (ou sem nenhuma, e aí procura aqui).
  within(list, whole = true) {
    if (list == null) return this;
    const own = this.doc.resolve(list);
    for (let each = this; each; each = each.up) if (this.doc.resolve(each.list) === own) return each; // bloco dentro dele mesmo
    const key = own ?? list;
    if (!this.inside.has(key)) this.inside.set(key, new Place(this.doc, list, { up: this, whole }));
    return this.inside.get(key);
  }
}

// Se a camada com este nome está à vista. Nome que não está em lista nenhuma: à vista, como na prévia. O bloco que tem o
// nome na lista dele não olha as de fora: nomes como /MC0 se repetem em todas, para camadas diferentes.
function isShown(place, name, visible) {
  if (place.up && !place.whole && !place.map('Properties')) return isShown(place.up, name, visible);
  const value = place.find('Properties', name);
  const shown = value == null || visible(value) !== false;
  if (place.up && value != null) return shown;
  for (const other of place.all('Properties', name)) if ((visible(other) !== false) !== shown) throw refused(t('uma camada com dois estados'));
  return shown;
}

// Se a imagem ou o bloco com este nome está numa camada oculta (/OC dele). O que só está numa lista de fora também conta:
// a prévia não o desenha, mas outro leitor desenharia.
function isAway(place, name, visible) {
  const { doc } = place;
  const away = (value) => {
    const xobject = doc.resolve(value);
    if (!(xobject instanceof PdfStream) || !xobject.dict.has('OC')) return false;
    const layer = xobject.dict.get('OC');
    const named = doc.resolve(layer); // a camada pode vir pelo nome, da lista de quem desenha
    return !visible(named instanceof PdfName ? place.find('Properties', named.value) : layer);
  };
  const value = place.find('XObject', name);
  return value != null ? away(value) : [...place.all('XObject', name)].some(away);
}

// Se o estilo com este nome tem uma máscara de transparência, que leva conteúdo (texto, foto) dentro.
const isMasked = (place, name) => [...place.all('ExtGState', name)]
  .some((value) => place.doc.resolve(place.doc.resolve(value)?.get?.('SMask')) instanceof PdfDict);

// ---------- O conteúdo sem as camadas ocultas ----------

/**
 * Tira de um conteúdo (página, formulário, padrão ou aparência) o que está em camadas ocultas.
 * Marcas de camada (/OC /nome BDC) viram /OC BMC, para nenhuma referência à camada ir para o PDF novo.
 * @param {(kind: 'shown' | 'away' | 'masked', name: string) => boolean} ask por nome: a camada à vista, a imagem numa
 *   oculta, ou o estilo com máscara
 * @returns {{data: Uint8Array, removed: boolean} | null} null quando nada muda; removed: algo oculto saiu
 */
function rewrite(data, ask, visible) {
  const parser = new Parser(data);
  const read = () => {
    try {
      return parser.value();
    } catch {
      throw refused(t('conteúdo da página mal formado'));
    }
  };
  const out = [];
  const marked = []; // conteúdo marcado aberto: o valor de "hidden" de fora de cada um
  const textMode = [0]; // modo de renderização do texto (Tr), salvo e restaurado por q/Q
  let operands = [];
  let start = 0;
  let hidden = false;
  let changed = false;
  let removed = false;
  let path = []; // onde estão, em out, as partes do caminho aberto
  let clips = false; // o caminho aberto também recorta
  let masks = []; // máscaras escolhidas na camada oculta aberta: o nível de q e onde estão, em out
  let lost = false; // texto oculto tirado no meio de uma linha: o próximo texto da linha perderia a posição

  for (;;) {
    parser.skip();
    if (parser.pos >= data.length) break;
    if (!operands.length) start = parser.pos;
    const value = read();
    if (!(value instanceof Keyword)) {
      if (value !== null) operands.push(value); // o PDF.js ignora o null
      continue;
    }
    const op = value.value;
    const keep = () => out.push(data.subarray(start, parser.pos));
    const retag = (text) => { out.push(encoder.encode(text)); changed = true; };
    const replace = (text) => { retag(text); removed = true; };
    const drop = () => { changed = removed = true; };
    const ends = PAINT.has(op) || op === 'n';
    const last = (n = 1) => operands.at(-n); // com operandos a mais, a prévia usa os últimos
    // Marca sem nome: cada leitor fecha a camada num lugar.
    if ((op === 'BDC' || op === 'BMC') && !(last(op === 'BDC' ? 2 : 1) instanceof PdfName)) throw refused(t('conteúdo da página mal formado'));

    if (op === 'BI') {
      for (let n = 0; ; n++) { // dicionário da imagem até o ID
        parser.skip();
        if (parser.pos >= data.length || n > 1000) throw refused(t('imagem embutida sem fim'));
        const item = read();
        if (item instanceof Keyword && item.value === 'ID') break;
      }
      const end = inlineImageEnd(data, parser.pos + 1);
      if (end < 0) throw refused(t('imagem embutida sem fim'));
      parser.pos = end;
      if (hidden) drop(); else keep();
    } else if (hidden && (op === 'DP' || op === 'MP')) {
      drop(); // um ponto marcado leva dados e não desenha nada
    } else if (op === 'BDC' && isName(last(2), 'OC')) {
      const shown = last() instanceof PdfName ? ask('shown', last().value) : visible(last()) !== false;
      marked.push(hidden);
      hidden = hidden || !shown;
      retag('/OC BMC');
    } else if (op === 'BDC' || op === 'BMC') {
      marked.push(hidden);
      keep();
    } else if (op === 'EMC') {
      if (marked.length) hidden = marked.pop(); // EMC sobrando: os leitores ignoram
      // A máscara ainda vale para o que vem depois da camada: tirar mudaria a página, e deixar leva o que ela guarda.
      if (!hidden && masks.length) throw refused(t('máscara escolhida numa camada oculta'));
      keep();
    } else if (op === 'q') {
      textMode.push(textMode.at(-1));
      keep();
    } else if (op === 'Q') {
      if (textMode.length > 1) {
        for (const { level, at } of masks) if (level === textMode.length) out[at] = NOTHING;
        masks = masks.filter(({ level }) => level !== textMode.length);
        textMode.pop();
      }
      keep();
    } else if (op === 'gs' && hidden && last() instanceof PdfName && ask('masked', last().value)) {
      masks.push({ level: textMode.length, at: out.length }); // sai no Q dela, se vier ainda na camada
      drop();
      keep();
    } else if (op === 'Tr') {
      textMode[textMode.length - 1] = typeof last() === 'number' ? last() : 0;
      keep();
    } else if (op === 'Do') {
      const ownLayer = last() instanceof PdfName && ask('away', last().value);
      if (hidden || ownLayer) {
        drop();
      } else {
        keep();
      }
    } else if (PATH.has(op) || op === 'W' || op === 'W*') {
      if (PATH.has(op)) path.push(out.length); else clips = true;
      keep();
    } else if (ends && hidden && !clips) {
      for (const at of path) out[at] = NOTHING;
      drop();
    } else if (!hidden) {
      if ((op === 'Tj' || op === 'TJ') && lost) {
        throw refused(t('um texto visível continua na mesma linha de um texto oculto'));
      }
      if (MOVE.has(op)) lost = false;
      keep();
    } else if (PAINT.has(op)) {
      replace('n');
    } else if (op === 'Tj' || op === 'TJ' || op === "'" || op === '"') {
      // Texto que recorta (Tr 4 a 7) muda o que aparece depois: não dá para tirar sem mudar a página.
      if (textMode.at(-1) >= 4) throw refused(t('texto oculto usado como recorte'));
      if (op === "'") replace('T*');
      else if (op === '"') replace(`${number(last(3))} Tw ${number(last(2))} Tc T*`);
      else drop();
      lost = true;
    } else if (op === 'sh') {
      drop();
    } else {
      if (MOVE.has(op)) lost = false;
      keep();
    }
    if (ends) { path = []; clips = false; }
    operands = [];
  }
  for (const { at } of masks) out[at] = NOTHING; // a camada vai até o fim do conteúdo
  return changed ? { data: concat(out.filter((part) => part !== NOTHING), NEWLINE), removed } : null;
}

async function deflate(data) {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Stream novo, compactado, com o dicionário do original (sem os filtros dele).
async function newStream(dict, data) {
  const copy = new PdfDict(dict);
  for (const key of ['Filter', 'DecodeParms', 'DL', 'Length']) copy.delete(key);
  copy.set('Filter', new PdfName('FlateDecode'));
  return new PdfStream(copy, await deflate(data));
}

/**
 * Prepara a cópia de um PDF com camadas: conteúdos refeitos sem as camadas ocultas.
 * Deixa em doc.layers o que o copyPages usa:
 * - contents: conteúdo novo de cada página que mudou (os streams dela viram um só);
 * - streams: formulários, padrões e aparências que mudaram (o original → o novo);
 * - isHidden: se uma camada (/OC de uma anotação) está oculta;
 * - removed: se alguma coisa foi tirada (para avisar a pessoa);
 * - doubt: as páginas em que não dá para separar as camadas (→ o motivo). Só podem sair como imagem.
 * A imagem desenhada só numa camada oculta não vai junto: nenhum conteúdo visível a chama (pdf-usage.js).
 */
export async function prepareLayers(doc) {
  const visible = visibility(doc);
  if (!visible) return;
  const isOff = (oc) => oc != null && visible(oc) === false;
  const layers = {
    contents: new Map(), streams: new Map(), removed: false, doubt: new Map(),
    // A regra grande demais já deixou em dúvida toda página que a usa (readPage): a anotação não vai.
    isHidden: (oc) => { try { return isOff(oc); } catch { return true; } },
  };
  const done = new Map(); // stream → o que cada nome dele respondeu, para conferir nos outros lugares em que é usado
  let count = 0;

  const decode = async (stream) => {
    try {
      return await doc.decode(stream);
    } catch (err) {
      if (err instanceof PdfError) throw refused(t('conteúdo compactado num formato que o app não lê'));
      throw err;
    }
  };
  const answer = (place, kind, name) => ({ shown: isShown, away: isAway, masked: isMasked })[kind](place, name, visible);

  // Um formulário, padrão ou aparência é refeito uma vez só, e tem de dar no mesmo em todo lugar que o usa.
  const block = async (stream, place) => {
    const seen = done.get(stream);
    if (seen) {
      for (const [kind, names] of Object.entries(seen)) {
        for (const [name, value] of names) if (answer(place, kind, name) !== value) throw refused(t('formulário com recursos diferentes'));
      }
      return;
    }
    if (++count > MAX_STREAMS) throw refused(t('conteúdos demais'));
    const answers = { shown: new Map(), away: new Map(), masked: new Map() };
    const result = rewrite(await decode(stream), (kind, name) => {
      const value = answer(place, kind, name);
      answers[kind].set(name, value);
      return value;
    }, visible);
    done.set(stream, answers); // só o que deu certo: a dúvida de um lugar não vale para os outros
    if (!result) return;
    layers.streams.set(stream, await newStream(stream.dict, result.data));
    layers.removed ||= result.removed;
  };

  // Formulários, padrões, máscaras e fontes Type3 usados por um conteúdo: têm conteúdo próprio, com camadas também.
  const visit = (place, queue) => {
    const each = (category, fn) => { for (const item of place.map(category)?.values() ?? []) fn(doc.resolve(item)); };
    const add = (stream, list = stream.dict.get('Resources'), whole = true) => queue.push([stream, place.within(list, whole)]);
    each('XObject', (item) => {
      if (item instanceof PdfStream && isName(doc.resolve(item.dict.get('Subtype')), 'Form')) add(item);
    });
    each('Pattern', (item) => {
      if (item instanceof PdfStream && doc.resolve(item.dict.get('PatternType')) === 1) add(item, item.dict.get('Resources'), false);
    });
    each('ExtGState', (item) => {
      const group = doc.resolve(doc.resolve(item?.get?.('SMask'))?.get?.('G'));
      if (group instanceof PdfStream) add(group);
    });
    each('Font', (font) => {
      if (!(font instanceof PdfDict) || !isName(doc.resolve(font.get('Subtype')), 'Type3')) return;
      const procs = doc.resolve(font.get('CharProcs'));
      if (!(procs instanceof PdfDict)) return;
      for (const proc of procs.values()) {
        const stream = doc.resolve(proc);
        if (stream instanceof PdfStream) add(stream, font.get('Resources'));
      }
    });
  };

  const readPage = async (index, page) => {
    const place = new Place(doc, page.attrs.Resources, { others: page.lists });
    const none = new PdfDict();
    const list = doc.resolve(page.node.get('Contents'));
    const parts = [];
    for (const ref of Array.isArray(list) ? list : list ? [page.node.get('Contents')] : []) {
      const stream = doc.resolve(ref);
      if (stream instanceof PdfStream) parts.push(await decode(stream));
    }
    const result = rewrite(concat(parts, NEWLINE), (kind, name) => answer(place, kind, name), visible);
    const queue = [];
    visit(place, queue);
    // Aparências das anotações, que o copyPages desenha na página. Da caixa e do rádio, todos os estados: o valor
    // preenchido no app pode escolher outro que não o guardado (/AS). Sem lista própria, a prévia não acha nome nenhum.
    const annots = doc.resolve(page.node.get('Annots'));
    for (const ref of Array.isArray(annots) ? annots : []) {
      const annot = doc.resolve(ref);
      if (!(annot instanceof PdfDict) || isOff(annot.get('OC'))) continue;
      const appearance = doc.resolve(doc.resolve(annot.get('AP'))?.get?.('N'));
      const states = appearance instanceof PdfDict ? [...appearance.values()].slice(0, 100).map((item) => doc.resolve(item)) : [appearance];
      for (const state of states) if (state instanceof PdfStream) queue.push([state, place.within(state.dict.get('Resources') ?? none)]);
    }
    const walked = new Map(); // stream → lugares de onde já foi visto nesta página
    let steps = 0;
    while (queue.length) {
      const [stream, from] = queue.pop();
      const places = walked.get(stream) ?? new Set();
      if (places.has(from)) continue;
      walked.set(stream, places.add(from));
      if (++steps > MAX_STREAMS) throw refused(t('conteúdos demais'));
      await block(stream, from);
      visit(from, queue);
    }
    if (result) {
      layers.contents.set(index, await newStream(new PdfDict(), result.data));
      layers.removed ||= result.removed;
    }
  };

  for (const [index, page] of doc.pages.entries()) {
    try {
      await readPage(index, page);
    } catch (err) {
      if (!(err instanceof Inseparable)) throw err;
      layers.doubt.set(index, err.message);
    }
  }

  doc.layers = layers;
}
