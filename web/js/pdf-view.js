// O que cada página de um PDF deixa ver dos objetos que divide com outras (#58). Uma imagem, um bloco ou um conteúdo
// pode aparecer só em parte numa página (recorte, margem, folha dividida), e a cópia leva o objeto inteiro. Quando a
// outra página que usa o mesmo objeto não vai para o arquivo, ou vai como imagem, as duas são comparadas: a que fica é
// copiada se já mostra o que a outra mostrava dele; se não, ou na dúvida, ela também sai como imagem.
//
// As páginas não são desenhadas: o conteúdo é lido (pdf-usage.js) acompanhando a posição (cm, Matrix) e os recortes
// (W, W*, BBox, CropBox e MediaBox). Recorte que não é um retângulo reto, máscara, transparência total, padrão e texto
// usado como recorte contam como dúvida. O mesmo objeto é reconhecido pelos bytes, porque pode estar gravado mais de uma vez.
import { PdfDict, PdfName, PdfStream, PdfString, DROPPED_KEYS, isName } from './pdf-reader.js';
import { readContent, numberAt, decodeContent, pageContents, flattenAnnotations, current, conflicting, breather, sameBytes } from './pdf-usage.js';

const HUGE = 1e9;
const ALL = [-HUGE, -HUGE, HUGE, HUGE];
const UNIT = [0, 0, 1, 1]; // uma imagem é sempre desenhada no quadrado de lado 1
const IDENTITY = [1, 0, 0, 1, 0, 0];
const SLACK = 1; // folga na borda, em pontos: arredondamento de quem gerou o PDF
const MAX_DENSITY = 60; // pixels por ponto: mais que isso, a imagem está encolhida demais para ser vista
const MAX_PLACES = 50000; // desenhos por página
const MAX_DEPTH = 24;
const CLEAR = 0.02; // transparência que não deixa ver nada
const HIDDEN_TEXT = 3; // a partir deste modo (Tr), o texto não aparece ou vira recorte

// ---------- Contas ----------

export const times = (m, n) => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
export const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export function inverse([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  if (!(Math.abs(det) > 1e-12)) return null;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}
const boundsOf = (points) => points.reduce(([x0, y0, x1, y1], [x, y]) => (
  [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)]), [Infinity, Infinity, -Infinity, -Infinity]);
export const mapRect = ([x0, y0, x1, y1], m) => boundsOf([apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)]);
export const cross = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const isEmpty = (r) => !(r[2] > r[0] && r[3] > r[1]);
const holds = (outer, inner, dx, dy) => (
  outer[0] <= inner[0] + dx && outer[1] <= inner[1] + dy && outer[2] >= inner[2] - dx && outer[3] >= inner[3] - dy);
// Um retângulo reto continua reto: sem giro, ou com giro de 90 graus.
export function isStraight([a, b, c, d]) {
  const size = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d)) * 1e-4;
  return (Math.abs(b) <= size && Math.abs(c) <= size) || (Math.abs(a) <= size && Math.abs(d) <= size);
}

// Resumo de uma sequência de números: dois desenhos iguais têm o mesmo.
const floats = new Float64Array(1);
const words = new Uint32Array(floats.buffer);
function mix(hash, value) {
  floats[0] = value;
  let a = Math.floor(hash / 2 ** 21) ^ words[0];
  let b = (hash % 2 ** 21) ^ words[1];
  a = Math.imul(a ^ (b >>> 15), 2654435761);
  b = Math.imul(b ^ (a >>> 13), 1597334677) ^ a;
  a ^= b >>> 16;
  return (a >>> 0) * 2 ** 21 + ((b >>> 0) % 2 ** 21);
}

// ---------- O mesmo objeto, pelos bytes ----------

/** Um número por sequência de bytes diferente. */
class Registry {
  constructor() {
    this.known = new WeakMap(); // bytes → número
    this.sizes = new Map(); // tamanho → [bytes, número]
    this.count = 0;
    this.first = new Map(); // número → os primeiros bytes com ele
    this.hashes = new WeakMap();
    this.followed = new Map(); // versões já incluídas, por documento
  }

  /** @param {boolean} [add] falso: só procura, e devolve -1 se os bytes não são conhecidos */
  id(data, add = true) {
    if (this.known.has(data)) return this.known.get(data);
    const same = this.sizes.get(data.length)?.find(([each]) => sameBytes(each, data));
    if (!same && !add) return -1;
    if (same) this.known.set(data, same[1]);
    else this.set(data, ++this.count);
    return this.known.get(data);
  }

  /** As versões que a limpeza do documento fez (pdf-trim.js e pdf-images.js) contam como os objetos de onde vieram. */
  follow(doc) {
    const made = doc.clean?.made;
    if (!made || this.followed.get(doc) === made.size) return;
    for (const [data, original] of made) this.alias(data, original);
    this.followed.set(doc, made.size);
  }

  /** Um resumo dos bytes, igual nas versões do mesmo objeto. */
  hash(data) {
    const base = this.first.get(this.id(data, false)) ?? data;
    if (!this.hashes.has(base)) {
      let hash = base.length;
      for (let i = 0; i < base.length; i++) hash = Math.imul(hash ^ base[i], 16777619);
      this.hashes.set(base, hash >>> 0);
    }
    return this.hashes.get(base);
  }

  set(data, id) {
    if (!this.first.has(id)) this.first.set(id, data);
    this.known.set(data, id);
    if (!this.sizes.has(data.length)) this.sizes.set(data.length, []);
    this.sizes.get(data.length).push([data, id]);
  }

  /** Outra versão do mesmo objeto (a imagem recomprimida). */
  alias(data, original) { if (this.id(data, false) < 0) this.set(data, this.id(original)); }
}

// ---------- Leitura de um conteúdo ----------

const listOf = (value) => (value instanceof PdfDict ? value : null);

/** Lê as páginas de um documento. Guarda o que já leu: um bloco repetido em muitas páginas é lido uma vez só. */
class Viewer {
  constructor(doc, registry, add) {
    this.doc = doc;
    this.registry = registry;
    this.id = (stream) => registry.id(current(doc, stream).data, add);
    this.budget = { left: doc.limits.maxDecoded ?? 1024 * 1024 * 1024 };
    this.blocks = new Map(); // conteúdo → o que ele desenha, por lista de recursos
    this.pages = new Map(); // página → a árvore dela
    this.drawn = new Map(); // página → os objetos que ela desenha
  }

  // O valor de um nome, na lista do bloco ou, se faltar, na da página.
  find(category, name, lists) {
    for (const list of lists) {
      const map = this.doc.resolve(listOf(this.doc.resolve(list))?.get(category));
      if (map instanceof PdfDict && map.has(name)) return this.doc.resolve(map.get(name));
    }
    return null;
  }

  // Resumo de um valor com tudo o que ele alcança (gradiente, função, cor), sem o que muda na cópia.
  digest(value, depth = 0) {
    const item = this.doc.resolve(value);
    if (depth > 12) return 0;
    if (typeof item === 'number') return mix(1, Math.round(item * 1e4));
    const text = (string, start) => [...string].reduce((hash, char) => mix(hash, char.charCodeAt(0)), start);
    if (item instanceof PdfName) return text(item.value, 2);
    if (item instanceof PdfString) return item.bytes.reduce(mix, 3);
    if (Array.isArray(item)) return item.reduce((hash, each) => mix(hash, this.digest(each, depth + 1)), 4);
    const dict = item instanceof PdfStream ? item.dict : item;
    if (!(dict instanceof PdfDict)) return Number(item === true);
    const skip = item instanceof PdfStream ? ['Length', 'Filter', 'DecodeParms', 'DL', 'Resources'] : ['Resources'];
    const keys = [...dict.keys()].filter((key) => !DROPPED_KEYS.has(key) && !skip.includes(key)).sort();
    return keys.reduce((hash, key) => mix(text(key, hash), this.digest(dict.get(key), depth + 1)),
      item instanceof PdfStream ? mix(5, this.registry.hash(current(this.doc, item).data)) : 5);
  }

  /**
   * O que um conteúdo desenha, nas medidas dele.
   * @param {PdfStream[]} streams um bloco, ou os conteúdos da página, na ordem
   * @returns {Promise<{parts: object[], places: object[]}>} parts: por stream, a posição e o recorte em que ele começa,
   *   e se ele próprio pinta alguma coisa; places: os objetos que ele chama, cada um com a posição e o recorte
   */
  async read(streams, lists) {
    const { doc } = this;
    const chunks = [];
    const ends = [];
    let size = 0;
    for (const stream of streams) {
      const data = await decodeContent(doc, current(doc, stream), this.budget);
      chunks.push(data);
      size += data.length + 1;
      ends.push(size);
    }
    const all = new Uint8Array(size);
    chunks.forEach((data, i) => {
      all.set(data, i ? ends[i - 1] : 0);
      all[ends[i] - 1] = 10;
    });

    let state = { ctm: IDENTITY, upper: ALL, sure: ALL, clip: 0, mode: 0, masked: false, clear: false, clearLine: false, hazy: false };
    const stack = [];
    let path = []; // pontos do caminho, já na posição
    let shape = 0; // resumo do caminho, para saber se dois recortes são iguais
    let curved = false;
    let broken = false; // o caminho tem um pulo: os quatro cantos não estão ligados
    let pending = false; // W: vale depois do operador que termina o caminho
    let textClip = false;
    let loose = false; // Q sem o q dele
    const places = [];
    const parts = [];
    let part = null;
    let serial = 0; // a ordem de um gs ou ET no conteúdo: não muda quando a limpeza tira um desenho
    const enter = () => { // o stream seguinte começa: guarda a posição e o recorte de agora
      const doubt = state.masked || state.clear || state.clearLine;
      const look = state.mode >= HIDDEN_TEXT ? mix(1, state.mode) : 0;
      part = { stream: streams[parts.length], ...state, sure: doubt ? null : state.sure, hazy: state.hazy || doubt, paints: false, look };
      parts.push(part);
      serial = 0;
    };
    enter();
    const add = (kind, stream, extra = {}) => {
      if (places.length >= MAX_PLACES) throw new Error('desenhos demais');
      // Máscara, transparência total, padrão e texto como recorte: não dá para saber o que aparece (hazy).
      const doubt = state.masked || state.clear || !!extra.doubt || (kind === 'form' && (state.mode >= HIDDEN_TEXT || state.clearLine));
      places.push({
        kind, stream, lists, ...state, sure: doubt ? null : state.sure, hazy: state.hazy || (doubt && !(kind === 'letter' && !state.masked && !state.clear)),
        matrix: IDENTITY, ...extra, part: parts.length - 1,
      });
    };
    const point = (x, y) => {
      path.push(apply(state.ctm, x, y));
      shape = mix(mix(shape, x), y);
    };
    const step = (op) => { shape = mix(shape, op.charCodeAt(0)); };
    const finish = () => {
      if (pending) {
        const rect = path.length ? boundsOf(path) : ALL;
        const straight = !curved && !broken && isRect(path);
        const clip = [state.clip, shape, ...state.ctm].reduce(mix);
        state = { ...state, upper: cross(state.upper, rect), sure: straight && state.sure ? cross(state.sure, rect) : null, clip };
      }
      path = [];
      shape = 0;
      curved = broken = pending = false;
    };
    const setState = (name, at) => {
      const value = this.find('ExtGState', name, lists);
      if (!(value instanceof PdfDict)) return;
      const mask = doc.resolve(value.get('SMask'));
      const alphas = ['ca', 'CA'].map((key) => doc.resolve(value.get(key)));
      // O mesmo nome pode levar a máscaras diferentes em cada página: o que muda a vista entra no resumo do conteúdo.
      const hides = mask instanceof PdfDict || alphas.some((alpha) => alpha < CLEAR);
      if (hides || part.look) {
        const group = mask instanceof PdfDict ? doc.resolve(mask.get('G')) : null;
        const kind = mask instanceof PdfDict ? 2 + Number(isName(doc.resolve(mask.get('S')), 'Luminosity')) : Number(mask instanceof PdfName);
        const rest = mask instanceof PdfDict ? ['BC', 'TR'].map((key) => (mask.has(key) ? this.digest(mask.get(key)) : 0)) : [];
        part.look = [at, kind, ...rest, group instanceof PdfStream ? this.id(group) : 0, ...alphas.map((alpha) => (typeof alpha === 'number' ? Number(alpha < CLEAR) : 2))].reduce(mix, part.look);
      }
      if (mask instanceof PdfDict) {
        state = { ...state, masked: true };
        const group = doc.resolve(mask.get('G'));
        if (group instanceof PdfStream) add('form', group, { doubt: true });
      } else if (mask instanceof PdfName) state = { ...state, masked: false };
      if (typeof alphas[0] === 'number') state = { ...state, clear: alphas[0] < CLEAR };
      if (typeof alphas[1] === 'number') state = { ...state, clearLine: alphas[1] < CLEAR };
    };
    const setPattern = (name) => {
      const value = this.find('Pattern', name, lists);
      if (value instanceof PdfStream) return add('form', value, { doubt: true });
      const shading = value instanceof PdfDict ? doc.resolve(value.get('Shading')) : null;
      if (shading) part.look = mix(part.look, this.digest(shading));
      if (shading instanceof PdfStream) add('mesh', shading, { doubt: true });
      const extra = value instanceof PdfDict ? doc.resolve(doc.resolve(value.get('ExtGState'))?.get?.('SMask')) : null;
      const group = extra instanceof PdfDict ? doc.resolve(extra.get('G')) : null;
      if (group instanceof PdfStream) add('form', group, { doubt: true });
      return undefined;
    };
    const fonts = new Set();
    const setFont = (name) => {
      if (fonts.has(name)) return;
      fonts.add(name);
      const value = this.find('Font', name, lists);
      if (!(value instanceof PdfDict) || !isName(doc.resolve(value.get('Subtype')), 'Type3')) return;
      const letters = doc.resolve(value.get('CharProcs'));
      const own = value.has('Resources') ? [value.get('Resources'), lists.at(-1)] : lists;
      if (!(letters instanceof PdfDict)) return;
      for (const item of letters.values()) {
        const letter = doc.resolve(item);
        if (letter instanceof PdfStream) add('letter', letter, { doubt: true, lists: own });
      }
    };

    readContent(all, (op, names, operands, at) => {
      while (parts.length < streams.length && at > ends[parts.length - 1]) enter();
      const n = (k) => (k < operands.length ? numberAt(all, operands[operands.length - 1 - k]) : 0); // de trás para a frente
      switch (op) {
        case 'q': stack.push(state); break;
        case 'Q':
          if (stack.length) state = stack.pop();
          else loose = true;
          break;
        case 'cm': state = { ...state, ctm: times([n(5), n(4), n(3), n(2), n(1), n(0)], state.ctm) }; break;
        case 're': {
          step(op);
          broken ||= path.length > 0;
          const [x, y, w, h] = [n(3), n(2), n(1), n(0)];
          point(x, y); point(x + w, y); point(x + w, y + h); point(x, y + h);
          break;
        }
        case 'm': step(op); broken ||= path.length > 0; point(n(1), n(0)); break;
        case 'l': step(op); broken ||= !path.length; point(n(1), n(0)); break;
        case 'h': step(op); break;
        case 'c': step(op); curved = true; point(n(5), n(4)); point(n(3), n(2)); point(n(1), n(0)); break;
        case 'v': case 'y': step(op); curved = true; point(n(3), n(2)); point(n(1), n(0)); break;
        case 'W': case 'W*': shape = mix(shape, op.length); pending = true; break;
        case 'n': finish(); break;
        case 'b': case 'B': case 'b*': case 'B*': case 'f': case 'F': case 'f*': case 's': case 'S':
          part.paints = true;
          finish();
          break;
        case 'Tj': case 'TJ': case "'": case '"':
          part.paints = true;
          textClip ||= state.mode >= 4;
          break;
        case 'BI': part.paints = true; break;
        case 'sh': {
          part.paints = true;
          const shading = names.length ? this.find('Shading', names.at(-1), lists) : null;
          if (shading) part.look = mix(part.look, this.digest(shading)); // o mesmo conteúdo, com outro gradiente
          if (shading instanceof PdfStream) add('mesh', shading, { doubt: true });
          break;
        }
        case 'Tr': state = { ...state, mode: n(0) }; break; // o q guarda, e o Q devolve
        case 'ET': // o texto virou recorte
          if (textClip || state.mode >= 4) state = { ...state, sure: null, hazy: true, clip: mix(state.clip, ++serial) };
          textClip = false;
          break;
        case 'gs': if (names.length) setState(names.at(-1), ++serial); break;
        case 'Tf': if (names.length) setFont(names.at(-1)); break;
        case 'scn': case 'SCN': if (names.length) setPattern(names.at(-1)); break;
        case 'Do': {
          const value = names.length ? this.find('XObject', names.at(-1), lists) : null;
          if (!(value instanceof PdfStream)) break;
          const subtype = doc.resolve(value.dict.get('Subtype'));
          if (isName(subtype, 'Image')) add('image', value);
          else if (isName(subtype, 'Form')) add('form', value);
          break;
        }
        default:
      }
    });
    while (parts.length < streams.length) enter();
    return { parts, places, loose };
  }

  // Matrix e BBox de um bloco (ou de um padrão).
  frame(stream) {
    const m = this.doc.resolve(stream.dict.get('Matrix'));
    const matrix = Array.isArray(m) && m.length === 6 ? m.map((v) => this.doc.resolve(v)) : IDENTITY;
    return { matrix: matrix.every(Number.isFinite) ? matrix : IDENTITY, box: this.doc.box(stream.dict.get('BBox')) ?? ALL };
  }

  // O que um bloco desenha, e um resumo do que ele chama por dentro, para saber se dois blocos são o mesmo.
  async block(stream, lists, depth) {
    const { doc } = this;
    const key = lists.map((list) => doc.resolve(list));
    if (!this.blocks.has(stream)) this.blocks.set(stream, []);
    const found = this.blocks.get(stream).find((each) => key.length === each.key.length && key.every((list, i) => list === each.key[i]));
    if (found) return found;
    const made = { key, places: [], paints: true, look: 0, inside: 0 };
    this.blocks.get(stream).push(made);
    if (depth > MAX_DEPTH) throw new Error('blocos aninhados demais');
    const { parts, places } = await this.read([stream], lists);
    made.paints = parts[0].paints;
    made.look = parts[0].look;
    made.places = places;
    for (const place of places) await this.identify(place, depth);
    made.inside = places.reduce((hash, { id, inside }) => mix(mix(hash, id), inside), mix(1, made.look));
    return made;
  }

  async identify(place, depth) {
    const { doc } = this;
    const { kind, stream, lists } = place;
    place.id = kind === 'letter' ? 0 : this.id(stream);
    place.inside = 0;
    if (kind === 'image') {
      const { dict } = stream;
      const size = [dict.get('Width'), dict.get('Height')].map((v) => doc.resolve(v));
      place.size = size.every(Number.isFinite) ? size : null;
      place.masks = ['SMask', 'Mask'].map((name) => doc.resolve(dict.get(name)));
      // A imagem com uma máscara esconde pontos que outra, com os mesmos bytes e sem ela, mostra.
      const mask = place.masks.map((value) => (value instanceof PdfStream ? this.id(value)
        : Array.isArray(value) ? value.reduce((hash, v) => mix(hash, Number(doc.resolve(v)) || 0), 7) : 0));
      place.inside = mask.some(Boolean) ? mask.reduce(mix, 3) : 0;
    } else if (kind !== 'mesh') {
      const own = stream.dict.get('Resources');
      const page = lists.at(-1);
      place.block = await this.block(stream, kind === 'letter' ? lists : own ? [own, page] : lists, depth + 1);
      // O mesmo desenho com outro limite ou outra posição (BBox, Matrix) mostra outra coisa.
      const { matrix, box } = kind === 'letter' ? { matrix: IDENTITY, box: ALL } : this.frame(stream);
      place.inside = [...matrix, ...box].reduce((hash, v) => mix(hash, Math.round(v * 1000)), place.block.inside);
    }
  }

  /** Os objetos que uma página desenha, sem a posição. */
  objects(index) {
    if (!this.drawn.has(index)) {
      const streams = this.doc.usage.drawn[index] ?? reachable(this.doc, index);
      this.drawn.set(index, [...new Set(streams.map((stream) => this.id(stream)))]);
    }
    return this.drawn.get(index);
  }

  /**
   * O que uma página mostra dos objetos.
   * @returns {Promise<object[] | null>} a árvore: cada nó com o objeto (id), o pedaço dele que aparece (shown, nas medidas
   *   dele), o pedaço que com certeza está à vista (sure, ou null) e os que ele chama (nodes). null: não deu para ler
   */
  page(index) {
    if (!this.pages.has(index)) this.pages.set(index, this.readPage(index).catch(() => null));
    return this.pages.get(index);
  }

  async readPage(index) {
    const { doc } = this;
    if (doc.unreadable.has(index)) return null;
    const page = doc.pages[index];
    const list = page.attrs.Resources;
    const box = page.crop ?? page.media;
    const outer = { ctm: IDENTITY, upper: box, sure: box, clip: 0 };
    const roots = [];
    const streams = pageContents(doc, index);
    if (streams.length) {
      const { parts, places, loose } = await this.read(streams, [list]);
      roots.loose = loose;
      const nodes = [];
      for (const part of parts) {
        const node = this.node({ ...part, id: this.id(part.stream), inside: 0, matrix: IDENTITY }, outer, ALL);
        node.paints = part.paints;
        node.look = part.look;
        node.inside = mix(1, part.look);
        node.part = true;
        nodes.push(node);
        roots.push(node);
      }
      for (const place of places) await this.identify(place, 0);
      for (const place of places) {
        const node = nodes[place.part];
        node.inside = mix(mix(node.inside, place.id), place.inside);
        this.expand(place, outer, node.nodes, 0);
      }
    }
    for (const { stream, matrix } of flattenAnnotations(doc, page)) {
      const place = { kind: 'form', stream, lists: [list], ctm: matrix, upper: ALL, sure: ALL, clip: 0 };
      await this.identify(place, 0);
      this.expand(place, outer, roots, 0);
    }
    this.placed = 0;
    return roots;
  }

  // Um objeto numa posição: o que aparece dele, nas medidas dele.
  node({ id, inside, matrix, ctm, upper, sure, clip, hazy }, outer, extent) {
    const straight = isStraight(outer.ctm);
    const inPage = {
      ctm: times(times(matrix, ctm), outer.ctm),
      upper: cross(outer.upper, upper === ALL ? ALL : mapRect(upper, outer.ctm)),
      sure: !outer.sure || !sure ? null : sure[2] >= HUGE && sure[0] <= -HUGE && sure[3] >= HUGE && sure[1] <= -HUGE ? outer.sure
        : straight ? cross(outer.sure, mapRect(sure, outer.ctm)) : null,
      // O recorte foi lido nas medidas do bloco: a posição do bloco faz parte dele.
      clip: mix(clip ? outer.ctm.reduce((hash, v) => mix(hash, Math.round(v * 1000)), outer.clip) : outer.clip, clip),
      hazy: !!outer.hazy || !!hazy,
    };
    const back = inverse(inPage.ctm);
    const node = { id, inside, look: 0, letter: !!outer.letter, paints: true, nodes: [], place: inPage, extent, shown: null, sure: null, slack: [0, 0] };
    if (!back || isEmpty(inPage.upper)) return node; // não aparece nada
    const scale = [Math.hypot(inPage.ctm[0], inPage.ctm[1]), Math.hypot(inPage.ctm[2], inPage.ctm[3])];
    node.slack = scale.map((s, k) => Math.min(SLACK / s, (extent[k + 2] - extent[k]) * 0.04));
    const shown = cross(extent, mapRect(inPage.upper, back));
    node.shown = isEmpty(shown) ? null : shown;
    if (inPage.sure && !isEmpty(inPage.sure)) {
      if (isStraight(inPage.ctm)) node.sure = cross(extent, mapRect(inPage.sure, back));
      else if (extent !== ALL && holds(inPage.sure, mapRect(extent, inPage.ctm), SLACK, SLACK)) node.sure = extent;
    }
    return node;
  }

  expand(place, outer, out, depth) {
    this.placed = (this.placed ?? 0) + 1;
    if (this.placed > MAX_PLACES || depth > MAX_DEPTH) {
      this.placed = 0;
      throw new Error('desenhos demais');
    }
    const { kind, stream } = place;
    const isBlock = kind === 'form';
    const frame = isBlock ? this.frame(stream) : { matrix: IDENTITY, box: kind === 'image' ? UNIT : ALL };
    const node = this.node({ ...place, matrix: frame.matrix }, outer, frame.box);
    if (kind === 'image') {
      const tiny = place.size?.some((pixels, k) => pixels > MAX_DENSITY * Math.hypot(node.place.ctm[k * 2], node.place.ctm[k * 2 + 1]));
      if (tiny) node.sure = null;
      node.masked = place.inside !== 0;
      for (const mask of place.masks) if (mask instanceof PdfStream) out.push({ ...node, id: this.id(mask), inside: 0 });
    } else if (kind === 'letter') node.paints = false; // a letra é da fonte; o que conta é o que ela chama
    else if (isBlock) node.paints = place.block.paints;
    if (place.block) node.look = place.block.look;
    out.push(node);
    if (!place.block) return;
    // Por dentro, o recorte do bloco (BBox) também vale.
    const straight = isStraight(node.place.ctm);
    const box = frame.box === ALL ? ALL : mapRect(frame.box, node.place.ctm);
    const inner = {
      ...node.place,
      upper: cross(node.place.upper, box),
      sure: place.sure === null || !node.place.sure || !(straight || frame.box === ALL) ? null : cross(node.place.sure, box),
      // Girado, o limite do bloco não é um retângulo reto, e upper não o distingue: entra no resumo do recorte.
      clip: straight || frame.box === ALL ? node.place.clip : frame.box.reduce(mix, node.place.clip),
      letter: node.letter || kind === 'letter',
    };
    for (const child of place.block.places) this.expand(child, inner, node.nodes, depth + 1);
  }
}

// Quatro cantos (o quinto ponto pode fechar no primeiro), com cada lado reto.
function isRect(points) {
  const near = (a, b) => Math.abs(a - b) < 0.01;
  const same = (p, q) => near(p[0], q[0]) && near(p[1], q[1]);
  if (points.length < 4 || points.length > 5 || (points.length === 5 && !same(points[4], points[0]))) return false;
  const [a, b, c, d] = points;
  return (near(a[1], b[1]) && near(b[0], c[0]) && near(c[1], d[1]) && near(d[0], a[0]))
    || (near(a[0], b[0]) && near(b[1], c[1]) && near(c[0], d[0]) && near(d[1], a[1]));
}

// ---------- Comparação entre páginas ----------

// O mesmo desenho, na mesma posição e com o mesmo recorte: o que uma página mostra, a outra também mostra. "Não sei" dos
// dois lados não é igual: é dúvida.
function samePlace(a, b) {
  const near = (p, q, slack) => p === q || (!!p && !!q && p.every((v, i) => Math.abs(v - q[i]) <= slack));
  return !a.place.hazy && !b.place.hazy && a.place.clip === b.place.clip && near(a.extent, b.extent, 0.05)
    && near(a.place.ctm, b.place.ctm, 0.01) && near(a.place.upper, b.place.upper, 0.05) && near(a.place.sure, b.place.sure, 0.05);
}

function covers(mine, theirs) {
  if (theirs.unknown && !mine.paints) return true;
  if (mine.masked && mine.inside !== theirs.inside) return false;
  if (mine.paints && mine.look !== (theirs.look ?? 0)) return false;
  // Imagem chamada pela letra de uma fonte: bastam as conferências acima.
  if (mine.letter && theirs.letter) return true;
  const wanted = theirs.unknown ? mine.extent : theirs.shown; // sem saber o que ela mostrava, só vale inteiro à vista
  return (mine.sure && holds(mine.sure, wanted, ...mine.slack)) || samePlace(mine, theirs);
}

/**
 * As páginas que dividem um objeto com uma página escondida sem mostrar tudo o que ela mostrava dele.
 * @param {{doc: object, pages: number[]}} kept as páginas copiadas
 * @param {{doc: object, pages: number[]}} hidden as páginas de fora, ou que foram escondidas
 * @param {Array<[Uint8Array, Uint8Array]>} [versions] [bytes no arquivo, bytes na origem] do que a cópia mudou
 * @returns {Promise<Set<number>>}
 */
export async function partlyShown(kept, hidden, versions = []) {
  const out = new Set();
  if (!kept.pages.length || !hidden.pages.length) return out;
  const breathe = breather();
  const origin = (hidden.doc.usage.view ??= { registry: new Registry() });
  const { registry } = origin;
  origin.viewer ??= new Viewer(hidden.doc, registry, true);
  const other = kept.doc === hidden.doc ? origin.viewer : new Viewer(kept.doc, registry, false);
  registry.follow(hidden.doc);
  for (const [data, original] of versions) registry.alias(data, original);

  // Quais páginas dividem alguma coisa: só elas são lidas com a posição.
  if (!origin.users) {
    origin.users = new Map(); // objeto → as páginas da origem que o desenham
    for (const index of hidden.doc.pages.keys()) {
      for (const id of origin.viewer.objects(index)) {
        if (!origin.users.has(id)) origin.users.set(id, []);
        origin.users.get(id).push(index);
      }
    }
  }
  const away = new Set(hidden.pages);
  const demands = new Map(); // página escondida → os objetos no alto da árvore dela, ou null se não deu para ler
  for (const index of kept.pages) {
    await breathe();
    const shared = new Map(); // página escondida → os objetos que esta divide com ela
    for (const id of other.objects(index)) {
      for (const from of origin.users.get(id) ?? []) {
        if (!away.has(from)) continue;
        if (!shared.has(from)) shared.set(from, []);
        shared.get(from).push(id);
      }
    }
    if (!shared.size) continue;
    const roots = await other.page(index);
    // Com Q sobrando, a cópia (que põe o conteúdo dentro de um q) não desenha igual à origem: sai como imagem.
    if (!roots || (roots.loose && kept.doc === hidden.doc)) { out.add(index); continue; }
    const mine = new Map(); // objeto → os desenhos dele nesta página
    const collect = (nodes) => {
      for (const node of nodes) {
        if (!mine.has(node.id)) mine.set(node.id, []);
        mine.get(node.id).push(node);
        collect(node.nodes);
      }
    };
    collect(roots);
    const passed = new Set(); // o mesmo pedido, vindo de várias páginas
    const satisfies = (nodes) => nodes.every((node) => {
      if (!node.shown) return true; // a outra página não mostra nada dele
      const places = mine.get(node.id);
      if (places) {
        const key = `${node.id} ${node.inside} ${node.look} ${node.letter} ${node.place.clip} ${node.place.ctm} ${node.shown}`;
        if (passed.has(key)) return true;
        let any = false;
        const same = places.some((place) => (!any || place.inside === node.inside) && covers(place, node) && (any = true) && place.inside === node.inside);
        if (!any && node.paints) return false;
        if (same) {
          passed.add(key);
          return true;
        }
      }
      return satisfies(node.nodes);
    });
    for (const [from, ids] of shared) {
      const pause = breathe();
      if (pause) await pause;
      if (!demands.has(from)) demands.set(from, await origin.viewer.page(from));
      const wanted = demands.get(from) ?? unknown(ids);
      if (!satisfies(wanted)) { out.add(index); break; }
    }
  }
  return out;
}

// Página escondida que não deu para ler: pode ter mostrado qualquer parte do que divide.
const unknown = (ids) => ids.map((id) => ({ id, inside: NaN, unknown: true, paints: true, shown: ALL, nodes: [], place: { clip: NaN } }));

// Tudo o que uma página que não dá para ler pode ter desenhado.
function reachable(doc, index) {
  const page = doc.pages[index];
  const seen = new Set();
  const stack = [page.attrs.Resources, page.node.get('Contents'), ...flattenAnnotations(doc, page).map(({ stream }) => stream)];
  while (stack.length) {
    const value = doc.resolve(stack.pop());
    if (!value || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) stack.push(...value);
    else if (value instanceof PdfDict || value instanceof PdfStream) {
      const dict = value instanceof PdfStream ? value.dict : value;
      if (!['Page', 'Pages', 'Catalog'].includes(dict.get('Type')?.value)) stack.push(...[...dict].filter(([key]) => key !== 'Parent').map(([, item]) => item));
    }
  }
  return [...seen].filter((value) => value instanceof PdfStream);
}

/**
 * As páginas de um PDF de origem que, neste arquivo, precisam sair como imagem em vez de copiadas.
 * @param {object} doc
 * @param {number[]} indices as páginas dele que iriam copiadas
 * @param {number[]} hidden as páginas dele que ficam fora deste arquivo ou têm algo escondido
 * @returns {Promise<Set<number>>}
 */
export async function pagesToDraw(doc, indices, hidden) {
  const out = await partlyShown({ doc, pages: indices }, { doc, pages: hidden });
  for (const index of conflicting(doc, indices.filter((each) => !out.has(each)))) out.add(index);
  return out;
}

/**
 * A mesma regra no arquivo pronto, contra as páginas da origem.
 * @param {object} result o PDF gerado, aberto de novo
 * @param {Array<{doc: object, pages: number[], hidden: number[], versions?: Array<[Uint8Array, Uint8Array]>}>} sources por PDF
 *   de origem: as páginas do arquivo pronto copiadas dele e as páginas dele que ficaram de fora ou têm algo escondido
 * @returns {Promise<number[]>} páginas do arquivo pronto que levam mais do que mostram; vazio: tudo certo
 */
export async function hiddenLeft(result, sources) {
  const out = [];
  for (const { doc, pages, hidden, versions } of sources) {
    out.push(...await partlyShown({ doc: result, pages }, { doc, pages: hidden }, versions));
  }
  return out;
}
