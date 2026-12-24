// O que uma página de PDF não mostra não vai para o PDF novo (#59). Ao abrir, o conteúdo de cada página é lido
// (readContent, em pdf-usage.js) acompanhando a posição de cada desenho, e o que está inteiro fora da área visível
// (CropBox ou MediaBox) sai: texto (letra por letra, com o avanço compensado para nada mudar de lugar), imagem, bloco e
// caminho. A imagem que atravessa a borda ganha uma versão só desta página, com os pontos de fora apagados
// (pdf-images.js). O bloco que atravessa a borda também ganha uma cópia só dela. A regra é por página: não compara uma
// com a outra. Página sem nada fora segue com o conteúdo que veio.
//
// Saem também as descrições escondidas nas marcas do conteúdo (Alt, ActualText, E e AF), sem o texto que elas marcam.
//
// A letra é medida pelo desenho dela na fonte embutida (font-boxes.js). Sem ele, vale a caixa comum de uma letra; quando a
// fonte pode passar dela, a faixa entre as duas é dúvida. Na dúvida (letra sem medida na borda, texto usado como recorte,
// padrão repetido cortado), a página entra em doc.clean.doubt e sai como imagem.
//
// Os limites estão no README.
import { Parser, PdfDict, PdfName, PdfRef, PdfStream, isName, formatName, formatNumber, formatString, NAME_MAPS } from './pdf-reader.js';
import { readContent, numberAt, textPieces, decodeContent, pageContents, breather, placeAppearance, annotationStates } from './pdf-usage.js';
import { times, inverse, apply, mapRect, cross, isStraight } from './pdf-view.js';
import { cleanInline, deflate } from './pdf-images.js';
import { readFont, codeWidth, glyphCode, winAnsiName, winAnsiChar, STANDARD_NAMES, STANDARD_ENCODING, MAC_ENCODING } from './font-boxes.js';

const IDENTITY = [1, 0, 0, 1, 0, 0];
const NO_FONT = { bytes: 1, unsure: true, width: () => 0, up: 0.95, down: -0.25, left: 0.08, right: 0.08, boxes: new Map() }; // escolhida nunca, ou que falta na lista
const HUGE = 1e9;
const EVERYWHERE = [-HUGE, -HUGE, HUGE, HUGE];
const SLACK = 1; // folga na borda, em pontos: arredondamento de quem gerou o PDF
// A caixa comum de uma letra, em tamanhos de letra: quanto ela pode passar do avanço, e da linha de base até o alto da mais
// alta (com acento) e o pé da mais baixa.
const PAD = 0.08;
const UP = 0.95;
const DOWN = -0.25;
const SLANT = 0.2; // quanto a letra inclinada pode passar do avanço
const BEYOND = 0.15; // sem o desenho, a caixa da fonte (FontBBox) só conta se passar tudo isto da comum
const TALLEST = 5; // nenhuma letra vai além disto, em tamanhos de letra: mais longe que isso, o bloco sai sem ler
const EXACT = 0.01; // folga da letra medida: o arredondamento de quem desenha
const CLEAR = 0.02; // transparência que não deixa ver nada
const MAX_DEPTH = 24;
const MAX_VARIANTS = 5000; // cópias próprias de uma página, por arquivo
const MAX_PAINTS = 4000; // fundos lembrados por conteúdo, para achar texto da cor do fundo
const MAX_KEPT = 64 * 1024 * 1024; // conteúdo descompactado guardado de uma página para a outra
const MAX_WIDTHS = 1e6; // larguras lidas de uma fonte
const MAX_LOOKS = 2e7; // fundos conferidos por página, na procura de texto da cor deles
const HIDDEN_KEYS = ['Alt', 'ActualText', 'E', 'AF'];
const WHITE = '1,1,1';
const BLACK = '0,0,0';
const SPACE = Uint8Array.of(32);
const COLORS = new Set(['G', 'RGB', 'CMYK', 'I', 'DeviceGray', 'DeviceRGB', 'DeviceCMYK', 'Indexed', 'Pattern']);

// O que um bloco herda de quem o chama e pode mudar onde as coisas dele caem ou se aparecem: [bit, chave, valor de quem não herda nada].
const START = { font: null, size: 0, tc: 0, tw: 0, tz: 1, tl: 0, rise: 0, mode: 0, lw: 1, miter: 10, ca: 1, CA: 1, fill: BLACK, stroke: BLACK, fillSpace: 1, strokeSpace: 1 };
const FROM_FILL = 'cor de quem chama'; // dentro de um bloco, a cor que ele não escolheu
const FROM_STROKE = 'traço de quem chama';
const [FONT, TC, TW, TZ, TL, RISE, MODE, LW, MITER, CLEAR_FILL, CLEAR_LINE, FILL, STROKE] = Array.from({ length: 13 }, (_, i) => 1 << i);
const INHERITED = [[FONT, 'font'], [FONT, 'size'], [TC, 'tc'], [TW, 'tw'], [TZ, 'tz'], [TL, 'tl'], [RISE, 'rise'], [MODE, 'mode'], [LW, 'lw'], [MITER, 'miter'],
  [CLEAR_FILL, 'ca'], [CLEAR_LINE, 'CA']];

/** A página não pode ser limpa com certeza: sai como imagem. */
class Doubt extends Error {}

const grow = (r, d) => [r[0] - d, r[1] - d, r[2] + d, r[3] + d];
const holds = (outer, inner) => outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];
const apart = (a, b) => a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1];
const isNothing = (r) => r[0] > r[2];
const isVoid = (r) => r[0] > r[2] || r[1] > r[3];
const join = (a, b) => {
  if (b[0] < a[0]) a[0] = b[0];
  if (b[1] < a[1]) a[1] = b[1];
  if (b[2] > a[2]) a[2] = b[2];
  if (b[3] > a[3]) a[3] = b[3];
};
const rounded = (list) => list.map((v) => Math.round(v * 1e4)).join(' ');
const encoder = new TextEncoder();
const widthOf = (m) => Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]));

// A parte de um quadrado de lado 1 (a imagem) que cai na área: um polígono convexo, nas medidas do quadrado.
function visiblePart(ctm, area) {
  const back = inverse(ctm);
  if (!back) return null;
  let shape = [[area[0], area[1]], [area[2], area[1]], [area[2], area[3]], [area[0], area[3]]].map(([x, y]) => apply(back, x, y));
  for (const [axis, side, limit] of [[0, 1, 0], [0, -1, 1], [1, 1, 0], [1, -1, 1]]) {
    const inside = (p) => (p[axis] - limit) * side >= 0;
    shape = shape.flatMap((p, i) => {
      const q = shape[(i + 1) % shape.length];
      const cut = () => {
        const k = (limit - p[axis]) / (q[axis] - p[axis]);
        return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k];
      };
      if (inside(p)) return inside(q) ? [p] : [p, cut()];
      return inside(q) ? [cut()] : [];
    });
  }
  return shape;
}

// O mapa de códigos gravado no arquivo (de uma fonte Type0): {bytes, cid}, ou null se não dá para ler por inteiro.
// Lido numa passada só, e cada código uma vez, para um arquivo pequeno não prender a abertura.
function readCMap(data) {
  if (data.length > 4e6) return null;
  const text = new TextDecoder('latin1').decode(data);
  const sizes = new Set();
  const ranges = [];
  let kind = '';
  let row = [];
  for (const [token] of text.matchAll(/%[^\r\n]*|<[0-9a-fA-F\s]*>|[^\s<>%[\]()]+|[[\]()<>]/g)) {
    if (token[0] === '%') continue;
    if (token === 'usecmap') return null;
    const begin = /^begin([a-z]+)$/.exec(token);
    if (begin) {
      // Só o mapa entendido por inteiro serve: há programa que põe nele tabelas de outro tipo (bfchar), que os leitores seguem.
      if (!['cmap', 'codespacerange', 'cidrange', 'cidchar'].includes(begin[1])) return null;
      if (kind) return null; // um bloco sem fim
      kind = begin[1] === 'cmap' ? '' : begin[1];
      row = [];
    } else if (token === `end${kind}`) kind = '';
    else if (kind) {
      if (token[0] === '<') {
        const hex = token.slice(1, -1).replace(/\s+/g, '');
        if (kind === 'codespacerange') sizes.add(hex.length);
        row.push(parseInt(hex, 16));
      } else row.push(Number(token));
      if (kind === 'cidrange' && row.length === 3) { ranges.push(row); row = []; }
      if (kind === 'cidchar' && row.length === 2) { ranges.push([row[0], row[0], row[1]]); row = []; }
      if (ranges.length > 20000 || !ranges.at(-1)?.every(Number.isFinite) && ranges.length) return null;
    }
  }
  const [digits] = sizes;
  if (kind || sizes.size !== 1 || (digits !== 2 && digits !== 4)) return null; // letras de tamanhos diferentes no mesmo texto
  const known = new Int32Array(65536).fill(-1);
  const next = Uint32Array.from({ length: 65537 }, (_, i) => i); // o próximo código ainda livre
  const free = (code) => {
    let at = code;
    while (next[at] !== at) { next[at] = next[next[at]]; at = next[at]; }
    return at;
  };
  // A última faixa que tem o código vale: de trás para a frente, só os que ainda não têm.
  for (const [a, b, cid] of ranges.reverse()) for (let code = free(Math.min(a, 65536)); code <= Math.min(b, 65535); code = free(code)) { known[code] = cid + code - a; next[code] = code + 1; }
  return { bytes: digits / 2, cid: (code) => known[code] ?? -1 };
}

// Quantas letras um texto tem, no máximo, numa fonte Type0 de que só se sabe o nome do mapa de códigos.
function lettersIn(name) {
  if (/Identity|UCS2|UTF16/.test(name)) return (piece) => Math.ceil(piece.length / 2);
  const isLead = /RKSJ/.test(name) ? (b) => (b >= 0x81 && b <= 0x9f) || b >= 0xe0 : /EUC|GBK|GB|B5|KSC|HKscs/.test(name) ? (b) => b >= 0x81 : () => false;
  return (piece) => {
    let n = 0;
    for (let i = 0; i < piece.length; i++, n++) if (isLead(piece[i])) i++;
    return n;
  };
}

// Troca pedaços de um conteúdo. splices: [{from, to, text}]; ends: onde cada stream dele termina no conteúdo juntado.
function applySplices(all, ends, splices) {
  const parts = ends.map(() => []);
  let at = 0;
  let k = 0;
  const copy = (to) => {
    while (at < to) {
      const end = Math.min(to, ends[k] - 1); // o último byte é a quebra de linha entre os streams
      if (end > at) parts[k].push(all.subarray(at, end));
      at = Math.max(at, end);
      if (at < to && at === ends[k] - 1) { at++; k++; }
    }
  };
  for (const { from, to, text } of splices.sort((a, b) => a.from - b.from)) {
    if (from < at) continue; // dentro de um pedaço que já saiu
    copy(from);
    while (k < ends.length - 1 && from >= ends[k]) k++;
    parts[k].push(text === '' ? SPACE : typeof text === 'string' ? encoder.encode(` ${text} `) : text);
    at = to;
    while (k < ends.length - 1 && at >= ends[k]) k++;
  }
  copy(all.length);
  return parts.map((list) => {
    const out = new Uint8Array(list.reduce((sum, part) => sum + part.length, 0));
    let pos = 0;
    for (const part of list) { out.set(part, pos); pos += part.length; }
    return out;
  });
}

const cmyk = (c, m, y, k) => [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
const toneOf = (list) => {
  const rgb = list.length === 1 ? [list[0], list[0], list[0]] : list.length === 3 ? list : list.length === 4 ? cmyk(...list) : null;
  return rgb && rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 100) / 100).join(',');
};

const BASES = {
  WinAnsiEncoding: winAnsiName, MacRomanEncoding: (code) => MAC_ENCODING.get(code), StandardEncoding: (code) => STANDARD_ENCODING.get(code),
};
// O caractere (Unicode) de uma letra pelo nome dela na fonte.
const charOf = (name) => {
  const code = glyphCode(name);
  if (code !== undefined) return winAnsiChar(code).codePointAt(0);
  const hex = /^(?:uni|u)([0-9A-F]{4,6})$/.exec(name)?.[1];
  return hex ? parseInt(hex, 16) : undefined;
};
// O pé e o alto de uma letra reta sem o desenho dela no arquivo, com folga para as fontes de texto comuns.
const heightOf = (name = '') => (
  /^[acemnorsuvwxz]$/.test(name) ? [-0.03, 0.6] : /^[bdhiklt]$/.test(name) ? [-0.03, 0.82] : /^[gpqy]$/.test(name) ? [DOWN - 0.03, 0.6]
    : /^[A-IK-PR-Z]$/.test(name) ? [-0.03, 0.8] : [DOWN, UP]);
// O maior de uma lista, que pode ter um milhão de números.
const largest = (list, start) => { let most = start; for (const v of list) if (v > most) most = v; return most; };
const changed = (outer) => INHERITED.reduce((bits, [bit, key]) => (outer[key] === START[key] ? bits : bits | bit), 0);
const pick = (outer, bits) => Object.fromEntries(INHERITED.filter(([bit]) => bits & bit).map(([, key]) => [key, outer[key]]));

// A caixa de uma malha de gradiente (ISO 32000-1, 8.7.4.5.5 a 8.7.4.5.8), nas medidas dela: a dos pontos ou, sem poder
// ler todos, a que a lista /Decode permite.
function meshBox(doc, stream, data) {
  const get = (key) => doc.resolve(stream.dict.get(key));
  const type = get('ShadingType');
  const decode = get('Decode');
  const limits = Array.isArray(decode) ? decode.map((v) => doc.resolve(v)) : [];
  if (limits.length < 6 || !limits.every(Number.isFinite)) return EVERYWHERE;
  const whole = [Math.min(limits[0], limits[1]), Math.min(limits[2], limits[3]), Math.max(limits[0], limits[1]), Math.max(limits[2], limits[3])];
  const [place, tone, flag] = [get('BitsPerCoordinate'), get('BitsPerComponent'), type === 5 ? 0 : get('BitsPerFlag')];
  const colors = (limits.length - 4) / 2;
  if (!data || ![place, tone, flag].every((v) => Number.isInteger(v) && v >= 0 && v <= 32) || !place || (type === 5 && (2 * place + colors * tone) % 8)) return whole;
  let at = 0;
  const take = (n) => { let v = 0; for (let k = 0; k < n; k++, at++) v = v * 2 + ((data[at >> 3] >> (7 - (at & 7))) & 1); return v; };
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  const top = 2 ** place - 1;
  const point = () => {
    const x = limits[0] + (take(place) * (limits[1] - limits[0])) / top;
    const y = limits[2] + (take(place) * (limits[3] - limits[2])) / top;
    join(box, [x, y, x, y]);
  };
  const [full, next] = type === 6 ? [12, 8] : type === 7 ? [16, 12] : [1, 1];
  while (at + 8 <= data.length * 8) {
    const joined = flag ? take(flag) & 3 : 0;
    const patch = type > 5;
    const points = patch && joined ? next : full;
    const tones = patch ? (joined ? 2 : 4) : 1;
    if (at + points * 2 * place + tones * colors * tone > data.length * 8) break;
    for (let k = 0; k < points; k++) point();
    at += tones * colors * tone;
    at = (at + 7) & ~7;
  }
  return isNothing(box) ? whole : box;
}

class Trimmer {
  /** @param {Trimmer} [before] o de uma página que entrou em dúvida: dele só servem os dados do arquivo, e nada medido nem copiado. */
  constructor(doc, before = null) {
    this.doc = doc;
    this.budget = before?.budget ?? { left: doc.limits.maxDecoded ?? 1024 * 1024 * 1024 };
    this.texts = before?.texts ?? new Map(); // stream → conteúdo descompactado, ou null se não deu
    this.kept = before?.kept ?? 0;
    this.lists = before?.lists ?? new Set(); // listas de recursos já percorridas
    this.programs = before?.programs ?? new Map(); // arquivo da fonte → o desenho das letras (font-boxes.js), ou null
    this.cleaned = before?.cleaned ?? new Map(); // bloco sem as descrições, já em doc.clean.streams → a lista com que foi lido
    this.contents = before?.contents ?? new Map();
    this.ids = before?.ids ?? new Map(); // lista, fonte ou conteúdo → o número dele nas chaves
    this.next = before?.next ?? 1e10; // número dos objetos novos: não vai para arquivo nenhum
    this.count = before?.count ?? 0;
    // Só as fontes lidas até o fim. A Type3 depende do que as letras dela mediram.
    this.fonts = new Map([...before?.fonts ?? []].filter(([, font]) => !font.pending && !font.drawn));
    this.cmaps = new Map();
    this.meshes = new Map(); // malha → a caixa dos pontos dela
    this.measured = new Map(); // bloco → o que ele desenha, por lista
    this.queued = new Map(); // como cleaned, mas ainda na fila desta página
    this.variants = new Map(); // stream → Map(posição → objeto novo)
    this.jobs = []; // conteúdos novos, montados no fim da leitura da página
    this.looks = MAX_LOOKS;
  }

  // Objeto que não existe no arquivo, alcançado como os outros.
  make(value) {
    const ref = new PdfRef(this.next++, 0);
    this.doc.cache.set(ref.num, value);
    return ref;
  }

  // ---------- Conteúdos descompactados ----------

  async load(stream) {
    if (this.texts.has(stream)) return;
    let data = null;
    try {
      data = await decodeContent(this.doc, stream, this.budget);
    } catch { /* a página que o usa fica em dúvida */ }
    this.texts.set(stream, data);
    this.kept += data?.length ?? 0;
  }

  // Tudo o que um conteúdo com esta lista pode chamar. A leitura, depois, não espera nada.
  async loadList(root) {
    const { doc, lists: seen } = this;
    const queue = [root];
    const content = async (stream, own = stream.dict.get('Resources')) => {
      await this.load(this.own(stream));
      if (own) queue.push(own);
    };
    while (queue.length) {
      const list = doc.resolve(queue.pop());
      if (!(list instanceof PdfDict) || seen.has(list)) continue;
      seen.add(list);
      const each = (key) => {
        const map = doc.resolve(list.get(key));
        return map instanceof PdfDict ? [...map.values()].map((item) => doc.resolve(item)) : [];
      };
      for (const item of each('XObject')) if (item instanceof PdfStream && isName(doc.resolve(item.dict.get('Subtype')), 'Form')) await content(item);
      for (const item of each('Pattern')) if (item instanceof PdfStream) await content(item);
      for (const item of each('ExtGState')) {
        const group = doc.resolve(doc.resolve(item?.get?.('SMask'))?.get?.('G'));
        if (group instanceof PdfStream) await content(group);
      }
      for (const font of each('Font')) {
        const map = font instanceof PdfDict ? doc.resolve(font.get('Encoding')) : null;
        if (map instanceof PdfStream) await this.load(map);
        const letters = font instanceof PdfDict && isName(doc.resolve(font.get('Subtype')), 'Type3') ? doc.resolve(font.get('CharProcs')) : null;
        if (!(letters instanceof PdfDict)) continue;
        for (const item of letters.values()) {
          const letter = doc.resolve(item);
          if (letter instanceof PdfStream) await content(letter, font.get('Resources'));
        }
      }
    }
  }

  // O que só a página com alguma coisa fora da área precisa: o desenho das letras e os pontos das malhas.
  async loadDetails({ fonts, shades }) {
    for (const font of fonts) {
      if (font.toGid) await this.load(font.toGid);
      if (!font.file || this.programs.has(font.file)) continue;
      await this.load(font.file);
      const data = this.texts.get(font.file);
      this.programs.set(font.file, data ? readFont(data) : null);
      this.texts.delete(font.file);
    }
    for (const shade of shades) {
      if (this.meshes.has(shade)) continue;
      await this.load(shade);
      this.meshes.set(shade, meshBox(this.doc, shade, this.texts.get(shade)));
    }
  }

  // O stream sem as camadas ocultas.
  own(stream) { return this.doc.layers?.streams.get(stream) ?? stream; }

  text(stream) {
    const data = this.texts.get(stream);
    if (!data) throw new Doubt('conteúdo sem leitura');
    return data;
  }

  // ---------- Leitura ----------

  /**
   * O que um bloco desenha, nas medidas dele. Lido uma vez por lista de recursos e pelo estado que ele herda e usa.
   * @param {PdfStream} original
   * @param {object} [outer] o estado de quem chama o bloco
   */
  measure(original, lists, depth, outer = null) {
    const { doc } = this;
    const stream = this.own(original);
    const ids = lists.map((list) => this.listId(doc.resolve(list)));
    const [own, full] = [`own ${ids[0]}`, ids.join(' ')];
    if (!this.measured.has(original)) this.measured.set(original, new Map());
    const known = this.measured.get(original);
    let entry = known.get(own) ?? known.get(full);
    if (!entry) {
      entry = { info: null, states: new Map() };
      known.set(full, entry);
      const info = this.walk([stream], lists, { depth: depth + 1, bbox: doc.box(original.dict.get('BBox')) });
      const where = info.leans ? full : own;
      known.set(where, entry);
      // As descrições escondidas saem do bloco em todas as páginas: posto no lugar, se mudar, ao montar (flush).
      const before = this.cleaned.get(original) ?? this.queued.get(original);
      if (before === undefined) {
        this.queued.set(original, where);
        this.jobs.push({ info, streams: [stream], lists, original, where, done: ([data]) => this.replace(stream, data) });
      } else if (before !== where && info.inline.length) throw new Doubt('bloco com listas diferentes');
      else info.all = null;
      entry.info = info;
    }
    if (!entry.info) throw new Doubt('bloco dentro dele mesmo');
    let { info } = entry;
    for (let bits = 0; outer;) {
      const more = changed(outer) & info.takes;
      if (!(more & ~bits)) break;
      bits |= more;
      const key = this.stateKey(outer, bits);
      if (!entry.states.has(key)) {
        if (++this.count > MAX_VARIANTS) throw new Doubt('cópias demais');
        const next = this.walk([stream], lists, { depth: depth + 1, bbox: doc.box(original.dict.get('BBox')), outer: pick(outer, bits) });
        next.all = null;
        next.takes |= entry.info.takes;
        entry.states.set(key, next);
      }
      info = entry.states.get(key);
    }
    return info;
  }

  stateKey(outer, bits) {
    return INHERITED.map(([bit, key]) => (bits & bit ? (key === 'font' ? this.listId(outer.font) : outer[key]) : '')).join(',');
  }

  async replace(stream, data) {
    this.doc.clean.streams.set(stream, await this.rewritten(stream, data));
  }

  async rewritten(stream, data, extra = []) {
    const dict = new PdfDict(stream.dict);
    for (const key of ['Filter', 'DecodeParms', 'DL', 'Length']) dict.delete(key);
    for (const [key, value] of extra) dict.set(key, value);
    dict.set('Filter', new PdfName('FlateDecode'));
    const made = new PdfStream(dict, await deflate(data));
    this.doc.clean.made.set(made.data, stream.data);
    return made;
  }

  // O mapa de códigos embutido; null quando não dá para ler.
  cmap(stream) {
    const { cmaps } = this;
    if (!cmaps.has(stream)) cmaps.set(stream, this.texts.get(stream) ? readCMap(this.texts.get(stream)) : null);
    return cmaps.get(stream);
  }

  /**
   * As medidas de uma fonte. width: o avanço de cada código; up, down, left e right: até onde uma letra dela pode ir, em
   * tamanhos de letra (left e right a partir do começo e do fim do texto); boxes: as caixas possíveis de uma letra (boxesOf).
   */
  font(value, lists, depth) {
    const { doc } = this;
    if (!(value instanceof PdfDict)) return null;
    if (this.fonts.has(value)) return this.fonts.get(value);
    const get = (dict, key) => doc.resolve(dict?.get?.(key));
    const number = (v, or) => (typeof v === 'number' && Number.isFinite(v) ? v : or);
    const font = { pending: true, bytes: 1, unsure: false, width: () => 0, up: UP, down: DOWN, left: PAD, right: PAD, boxes: new Map() };
    this.fonts.set(value, font);
    const subtype = get(value, 'Subtype');
    const list = get(value, 'Widths');
    const first = number(get(value, 'FirstChar'), 0);
    const widths = Array.isArray(list) ? list.map((v) => number(doc.resolve(v), 0)) : null;
    const encoding = get(value, 'Encoding');
    const name = String(get(value, 'BaseFont')?.value ?? '').replace(/^[A-Z]{6}\+/, '');
    let descriptor = get(value, 'FontDescriptor');
    // Letras trocadas na lista da fonte.
    const swaps = encoding instanceof PdfDict ? get(encoding, 'Differences') : null;
    const named = new Map();
    let code = 0;
    for (const each of Array.isArray(swaps) ? swaps : []) {
      const item = doc.resolve(each);
      if (typeof item === 'number') code = item;
      else named.set(code++, item?.value);
    }
    const base = BASES[encoding instanceof PdfName ? encoding.value : get(encoding, 'BaseEncoding')?.value];
    const isTrueType = isName(subtype, 'TrueType');
    font.nameOf = (each) => (named.has(each) ? named.get(each) : base?.(each));

    if (isName(subtype, 'Type0')) {
      const child = doc.resolve(get(value, 'DescendantFonts')?.[0]);
      font.bytes = 2;
      const map = encoding instanceof PdfStream && !encoding.dict.has('UseCMap') ? this.cmap(encoding) : null;
      const mapName = encoding?.value ?? '';
      // Escrita de cima para baixo (WMode 1, ou o nome com -V); wavy: não dá para saber em que sentido.
      const inside = encoding instanceof PdfStream ? new TextDecoder('latin1').decode((this.texts.get(encoding) ?? new Uint8Array()).subarray(0, 4e6)) : '';
      const mode = inside ? doc.resolve(encoding.dict.get('WMode')) === 1 || /\/WMode\s+1\b|-V\s+usecmap/.test(inside) : /-V$/.test(mapName);
      font.wavy = !inside && !/-[HV]$/.test(mapName);
      font.upright = mode || font.wavy;
      font.unsure = !(child instanceof PdfDict) || font.upright || (!map && mapName !== 'Identity-H');
      font.count = map ? (piece) => Math.ceil(piece.length / map.bytes) : lettersIn(mapName);
      if (map) font.bytes = map.bytes;
      if (child instanceof PdfDict) {
        const usual = number(get(child, 'DW'), 1000) / 1000;
        const known = new Map();
        let twice = false; // faixas que se cruzam: os leitores procuram por divisão ao meio, e erram até as que não se cruzam
        const set = (cid, width) => { twice ||= known.has(cid); known.set(cid, width); };
        const w = get(child, 'W');
        let filled = 0;
        for (let i = 0; Array.isArray(w) && i < w.length;) {
          const from = number(doc.resolve(w[i]), 0);
          const next = doc.resolve(w[i + 1]);
          if (Array.isArray(next)) {
            next.forEach((v, k) => set(from + k, number(doc.resolve(v), 0) / 1000));
            i += 2;
          } else {
            const all = number(doc.resolve(w[i + 2]), 0) / 1000;
            // Só os códigos que existem (0 a 65535): um número enorme no arquivo não prende a leitura.
            const last = Math.min(number(next, from), 65535);
            for (let c = Math.max(0, Math.ceil(from)); c <= last && filled < MAX_WIDTHS; c++, filled++) set(c, all);
            i += 3;
          }
        }
        if (filled >= MAX_WIDTHS) font.unsure = true;
        const cidOf = map ? map.cid : (each) => each;
        if (map || twice) font.guess = (each) => twice || cidOf(each) < 0; // código que o mapa não tem
        font.width = (each) => known.get(cidOf(each)) ?? usual;
        font.most = known.size ? largest(known.values(), usual) : usual;
        if (font.upright) {
          // O avanço para baixo: /DW2 e /W2, um em por letra quando não dizem.
          const falls = [doc.resolve(get(child, 'DW2')?.[1])];
          const w2 = get(child, 'W2');
          for (const each of Array.isArray(w2) ? w2 : []) { const item = doc.resolve(each); for (const v of Array.isArray(item) ? item : [item]) falls.push(doc.resolve(v)); }
          font.most = largest(falls.map((v) => (typeof v === 'number' && v < 0 ? -v / 1000 : 0)), Math.max(font.most, 1));
        }
        descriptor = get(child, 'FontDescriptor');
        const toGid = get(child, 'CIDToGIDMap');
        if (toGid instanceof PdfStream) font.toGid = toGid;
        const byGid = isName(get(child, 'Subtype'), 'CIDFontType2');
        font.glyphs = (each, program) => {
          const cid = cidOf(each);
          if (font.toGid) { const list2 = this.texts.get(font.toGid); return list2 ? [(list2[cid * 2] << 8) | list2[cid * 2 + 1]] : []; }
          return [byGid ? cid : program.byCid(cid)];
        };
      }
    } else if (isName(subtype, 'Type3')) {
      const m = get(value, 'FontMatrix');
      const matrix = Array.isArray(m) && m.length === 6 ? m.map((v) => number(doc.resolve(v), 0)) : [0.001, 0, 0, 0.001, 0, 0];
      const letters = get(value, 'CharProcs');
      const own = value.has('Resources') ? [value.get('Resources'), lists.at(-1)] : lists;
      const box = [Infinity, Infinity, -Infinity, -Infinity];
      const drawn = new Map();
      for (const [key, item] of letters instanceof PdfDict ? letters : []) {
        const letter = doc.resolve(item);
        if (!(letter instanceof PdfStream)) continue;
        const { extent } = this.measure(letter, own, depth);
        if (isNothing(extent)) continue;
        drawn.set(key, mapRect(extent, matrix));
        join(box, drawn.get(key));
      }
      font.drawn = true;
      if (isNothing(box)) join(box, [0, 0, 0, 0]);
      Object.assign(font, { down: Math.min(0, box[1]), up: Math.max(0, box[3]), left: Math.max(0, -box[0]), right: Math.max(0, box[2]) });
      font.width = (each) => (widths?.[each - first] ?? 0) * matrix[0];
      // A letra que a lista não diz qual é pode ser qualquer uma; a sem desenho é só o avanço.
      font.shape = (each) => {
        const empty = [Math.min(0, font.width(each)), 0, Math.max(0, font.width(each)), 0];
        return named.has(each) ? [drawn.get(named.get(each)) ?? empty] : [empty, box];
      };
    } else if (widths) {
      const missing = number(get(descriptor, 'MissingWidth'), 0);
      font.width = (each) => (widths[each - first] ?? missing) / 1000;
      // Fora da lista e sem /MissingWidth, cada leitor usa uma medida.
      if (!missing) font.guess = (each) => widths[each - first] === undefined;
    } else {
      // Uma das 14 fontes padrão, sem as larguras no arquivo: a letra vem da codificação da fonte. Sem ela, a da TrueType
      // depende do leitor nos códigos que não são comuns a todas.
      const standard = STANDARD_NAMES[name.replace(/[\s,-]/g, '').toLowerCase()];
      font.unsure = !standard;
      if (/^(Symbol|ZapfDingbats)$/.test(name)) font.most = 1.05;
      const usual = isTrueType ? (each) => (each > 126 || each === 0x27 || each === 0x60 ? undefined : STANDARD_ENCODING.get(each)) : (each) => STANDARD_ENCODING.get(each);
      font.nameOf = (each) => (named.has(each) ? named.get(each) : base ? base(each) : usual(each));
      const codeAt = (each) => glyphCode(font.nameOf(each));
      if (standard) font.width = (each) => codeWidth(standard, codeAt(each) ?? 0) / 1000;
      font.guess = (each) => codeAt(each) === undefined; // .notdef também: uns pulam, outros usam a da codificação
    }

    if (!font.drawn) {
      for (const key of ['FontFile', 'FontFile2', 'FontFile3']) { const file = get(descriptor, key); if (file instanceof PdfStream) font.file = file; }
      const limits = doc.box(get(descriptor, 'FontBBox'))?.map((v) => v / 1000);
      font.limits = limits && limits[2] > limits[0] && limits[3] > limits[1] && limits.every((v) => Math.abs(v) <= 20) ? limits : null;
      font.slanted = /ital|obli/i.test(name) || !!number(get(descriptor, 'ItalicAngle'), 0) || !!(number(get(descriptor, 'Flags'), 0) & 64);
      const reach = font.limits ?? [0, 0, 0, 0];
      const side = font.slanted ? SLANT : PAD;
      if (font.file) Object.assign(font, { up: Math.max(UP, reach[3]), down: Math.min(DOWN, reach[1]), left: Math.max(side, -reach[0]), right: Math.max(side, reach[2]) });
      else Object.assign(font, { up: reach[3] > UP + BEYOND ? reach[3] : UP, down: reach[1] < DOWN - BEYOND ? reach[1] : DOWN, left: side, right: side });
      font.glyphs ??= (each, program) => {
        const named1 = font.nameOf(each);
        if (!program.trueType) return [(named1 !== undefined ? program.byName(named1) : undefined) ?? (named.has(each) ? undefined : program.byCode?.(each))];
        // Cada leitor procura a letra de um jeito: todas as que ela pode ser.
        const from = (...codes) => codes.filter((v) => v !== undefined).flatMap((v) => program.maps.map((map) => map(v)));
        const byName = named1 === undefined ? [] : [program.byName(named1), ...from(charOf(named1))].filter(Boolean);
        return named.has(each) && byName.length ? byName : [...byName, ...from(each, 0xf000 + each, 0xf100 + each)].filter(Boolean);
      };
    }
    font.pending = false;
    return font;
  }

  /**
   * As caixas que uma letra pode ter, em tamanhos de letra, a partir da posição dela. Uma só: a medida é certa. Mais de uma:
   * a letra entre elas é dúvida.
   */
  boxesOf(font, code) {
    if (!font.boxes.has(code)) font.boxes.set(code, font.shape?.(code) ?? this.readBoxes(font, code));
    return font.boxes.get(code);
  }

  readBoxes(font, code) {
    const width = font.width(code);
    const [from, to] = [Math.min(0, width), Math.max(0, width)];
    const usual = [from - PAD, DOWN, to + PAD, UP];
    const program = font.file ? this.programs.get(font.file) : null;
    const gids = program ? [...new Set(font.glyphs(code, program))] : [];
    const drawn = gids.map((gid) => (gid === undefined ? undefined : program.box(gid)));
    // Letra sem desenho nenhum (espaço, ou o texto invisível de um OCR): a caixa comum.
    if (drawn.length && !drawn.includes(undefined)) return drawn.map((box) => (box ? grow(box, EXACT) : usual));
    const wide = [...usual];
    if (font.file) {
      join(wide, font.limits ?? usual);
      join(wide, program?.limits ?? usual);
      return [usual, wide];
    }
    if (font.slanted) { wide[0] = from - SLANT; wide[2] = to + SLANT; }
    wide[1] = font.down;
    wide[3] = font.up;
    if (holds(usual, wide)) {
      const [low, high] = heightOf(font.count ? undefined : font.nameOf(code));
      return [[usual[0], low, usual[2], high]];
    }
    return [usual, wide];
  }

  /**
   * Lê um conteúdo.
   * @param {PdfStream[]} streams um bloco, ou os conteúdos da página, na ordem
   * @param {unknown[]} lists a lista de recursos dele e, depois, a da página
   * @param {{area?: number[], ctm?: number[], bbox?: number[], outer?: object, depth?: number}} [options] area: a área visível;
   *   sem ela, só mede. ctm: onde o conteúdo cai na página; bbox: a caixa do bloco, que recorta tudo nele; outer: o estado
   *   herdado de quem o chamou, só o que muda alguma coisa (INHERITED)
   */
  walk(streams, lists, { area = null, ctm = IDENTITY, bbox = null, outer = null, depth = 0 } = {}) {
    if (depth > MAX_DEPTH) throw new Doubt('blocos aninhados demais');
    const { doc } = this;
    const chunks = streams.map((stream) => this.text(stream));
    const ends = [];
    const all = new Uint8Array(chunks.reduce((sum, data) => sum + data.length + 1, 0));
    let size = 0;
    for (const data of chunks) {
      all.set(data, size);
      size += data.length + 1;
      all[size - 1] = 10;
      ends.push(size);
    }
    // hidden: tem texto que não aparece; texts: textos que só não aparecem se o fundo, fora do bloco, for da cor deles;
    // takes: o que usa do estado de quem o chama; seen: sobrou algum desenho; tallest: o maior tamanho de letra.
    const info = { all, ends, splices: [], inline: [], added: new Map(), extent: [Infinity, Infinity, -Infinity, -Infinity],
      hidden: false, texts: [], written: false, paints: [], leans: false, takes: 0, seen: false, tallest: 0, fonts: new Set(), shades: new Set() };
    const { splices, extent, paints } = info;
    const tones = new Set([WHITE]);
    const wide = area && grow(area, SLACK);
    const page = depth === 0;
    let state = { ...START, ...outer, ctm, clip: EVERYWHERE, dark: false, bent: false, own: page ? -1 : 0, fillWith: null, strokeWith: null };
    if (!page) Object.assign(state, { fill: FROM_FILL, stroke: FROM_STROKE, fillSpace: null, strokeSpace: null });
    const stack = [];

    const use = (bits) => { info.takes |= bits & ~state.own; };
    const clipTo = (box) => {
      state.clip = cross(state.clip, box);
      state.dark ||= !!wide && (apart(box, wide) || apart(state.clip, wide));
    };
    if (bbox) {
      clipTo(mapRect(bbox, ctm));
      if (!isStraight(ctm)) state.bent = true;
    }
    // Um desenho nesta caixa. O recorte que não deixa ver nada dele conta também: pode estar fora da área.
    const reach = (box) => {
      join(extent, box);
      if (state.clip !== EVERYWHERE && isVoid(cross(state.clip, box))) join(extent, state.clip);
    };
    const leaves = (box) => !!wide && (state.dark || apart(wide, box));

    const find = (category, name) => {
      for (const [i, list] of lists.entries()) {
        const map = doc.resolve(doc.resolve(list)?.get?.(category));
        if (!(map instanceof PdfDict) || !map.has(name)) continue;
        if (i) info.leans = true;
        return doc.resolve(map.get(name));
      }
      info.leans = true;
      return null;
    };
    // Desenho citado que não existe no arquivo: os leitores ignoram, e aqui também. O que está na tabela e não deu para ler é
    // dúvida, para não sumir calado.
    const unread = (name) => {
      for (const list of lists) {
        const map = doc.resolve(doc.resolve(list)?.get?.('XObject'));
        if (!(map instanceof PdfDict) || !map.has(name)) continue;
        let value = map.get(name);
        for (let i = 0; value instanceof PdfRef && i < 32; i++) {
          const entry = doc.entries.get(value.num);
          const next = doc.object(value.num);
          if (next === null && entry?.type) return entry.type === 1 ? doc.parseObjectAt(entry.offset)?.num !== value.num : !doc.objectStreams.get(entry.stream)?.has(value.num);
          value = next;
        }
        return value instanceof PdfRef;
      }
      return false;
    };
    // Um nome novo na lista deste conteúdo, para uma versão só desta página.
    const renamed = new Map();
    const rename = (category, ref) => {
      const key = `${category} ${ref.num}`;
      if (renamed.has(key)) return renamed.get(key);
      if (!info.added.has(category)) info.added.set(category, new Map());
      const names = info.added.get(category);
      const taken = lists.map((list) => doc.resolve(doc.resolve(list)?.get?.(category)));
      let n = names.last ?? 1;
      while (taken.some((map) => map?.has?.(`Cut${n}`))) n++;
      names.last = n + 1;
      names.set(`Cut${n}`, ref);
      renamed.set(key, `Cut${n}`);
      return `Cut${n}`;
    };
    // Um fundo pintado. thick: a espessura, quando é um traço.
    const paint = (box, tone, exact, thick = Infinity) => {
      if (page || paints.length < 60) {
        if (paints.length < MAX_PAINTS) paints.push({ box: cross(box, state.clip), tone, exact: exact && !state.bent, thick });
        if (tone) tones.add(tone);
      } else { join(paints[0].box, box); paints[0].exact = false; paints[0].thick = Infinity; }
    };
    // A cor atrás de uma caixa: 'paper' quando nada foi pintado ali, ou null quando não dá para dizer.
    const behind = (box) => {
      const least = Math.min(box[2] - box[0], box[3] - box[1]) / 2; // traço mais fino que isto não é fundo
      for (let i = paints.length - 1; i >= 0; i--) {
        if (--this.looks < 0) return null;
        if (paints[i].thick < least || apart(paints[i].box, box)) continue;
        return paints[i].exact && holds(paints[i].box, box) ? paints[i].tone : null;
      }
      return paints.length >= MAX_PAINTS ? null : 'paper';
    };
    const blends = (box, tone) => {
      if (info.hidden || !tone || (page && !tones.has(tone))) return;
      const back = behind(box);
      if (back === tone || (back === 'paper' && page && tone === WHITE)) info.hidden = true;
      else if (!page && info.texts.length < 200 && (back === 'paper' || back === FROM_FILL || back === FROM_STROKE)) {
        info.texts.push({ box, tone, over: back === 'paper' ? null : back });
      }
    };

    // ---------- Padrões ----------
    // O padrão escolhido vale pelo que se pinta com ele: a parte dele que aparece é a que cai nessas caixas.
    const records = [];
    const cover = (box, fills, lines) => {
      const shown = cross(box, state.clip);
      if (isVoid(shown) || (wide && apart(shown, wide))) return;
      for (const record of [fills && state.fillWith, lines && state.strokeWith]) {
        if (!record) continue;
        record.used = true;
        if (!wide) { join(record.hull, shown); continue; }
        join(record.hull, cross(shown, wide));
        record.crosses ||= !holds(wide, shown);
      }
    };

    // ---------- Caminhos ----------
    // Cada parte (m … h, ou um re) sai sozinha: fora da área, ela não muda o que o resto pinta. runs: os pedaços do conteúdo
    // só com operadores dela, sem o que estiver no meio (uma cor, uma espessura).
    let groups = [];
    let group = null;
    let pending = false;
    let step = 0; // o número da instrução
    const open = (rect) => { group = { rect, runs: [], points: 0, curved: false, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }; groups.push(group); };
    const mark = (from, to) => {
      const last = group.runs.at(-1);
      if (last?.step === step - 1) { last.to = to; last.step = step; } else group.runs.push({ from, to, first: step, step });
    };
    const point = (x, y) => {
      const m = state.ctm;
      const px = m[0] * x + m[2] * y + m[4];
      const py = m[1] * x + m[3] * y + m[5];
      group.points++;
      if (px < group.x0) group.x0 = px;
      if (px > group.x1) group.x1 = px;
      if (py < group.y0) group.y0 = py;
      if (py > group.y1) group.y1 = py;
    };
    const remove = (list) => {
      let last = null;
      for (const each of list) {
        for (const run of each.runs) {
          if (last && last.step === run.first - 1) { last.splice.to = run.to; last.step = run.step; continue; }
          last = { splice: { from: run.from, to: run.to, text: '' }, step: run.step };
          splices.push(last.splice);
        }
      }
    };
    const finish = (op, from, at) => {
      const fills = /^[fFbB]/.test(op);
      const lines = /^[sSbB]/.test(op);
      const m = state.ctm;
      const empty = () => [Infinity, Infinity, -Infinity, -Infinity];
      const whole = empty(); // o caminho todo, que é também o recorte
      const box = empty();
      const out = [];
      if (lines) use(LW | MITER);
      const thick = lines ? state.lw * widthOf(m) : 0;
      const spread = lines ? Math.max(0.5, (thick * Math.max(1, state.miter)) / 2) : 0;
      for (const each of groups) {
        const own = [each.x0, each.y0, each.x1, each.y1];
        if (isNothing(own)) continue;
        join(whole, own);
        if (leaves(grow(own, spread))) out.push(each);
        else join(box, own);
      }
      const none = isNothing(box);
      if (!isNothing(whole) && (op !== 'n' || !pending)) {
        reach(grow(whole, spread));
        if (none && pending) {
          // O recorte continua escondendo o que escondia, sem dizer que caminho era.
          remove(groups);
          const back = inverse(m);
          const [x, y] = back ? apply(back, wide[0] - 30, wide[1] - 30) : [0, 0];
          const first = splices.findLast((splice) => splice.from === groups[0].runs[0].from);
          first.text = `${formatNumber(x)} ${formatNumber(y)} 0 0 re`;
          splices.push({ from, to: at, text: 'n' });
        } else if (none) {
          remove(groups);
          splices.push({ from, to: at, text: '' });
        } else if (out.length) remove(out);
      }
      if (!none && op !== 'n') {
        info.seen = true;
        if (fills) {
          use(FILL);
          cover(box, true, false);
          paint(box, state.fill, groups.length === 1 && groups[0].rect && isStraight(m) && state.ca > 0.98);
        }
        if (lines) {
          use(STROKE);
          cover(grow(box, spread), false, true);
          const one = groups[0];
          const flat = groups.length === 1 && one.points === 2 && !one.curved && isStraight(m) && (one.x0 === one.x1 || one.y0 === one.y1);
          const half = thick / 2;
          if (flat) paint(one.y0 === one.y1 ? [one.x0, one.y0 - half, one.x1, one.y1 + half] : [one.x0 - half, one.y0, one.x1 + half, one.y1], state.stroke, state.CA > 0.98, thick);
          else paint(grow(box, half), null, false, thick);
        }
      }
      if (pending && !isNothing(whole)) {
        clipTo(whole);
        if (groups.length !== 1 || !groups[0].rect || !isStraight(m)) state.bent = true;
      }
      groups = [];
      group = null;
      pending = false;
    };

    // ---------- Texto ----------
    let tm = IDENTITY;
    let line = IDENTITY;
    let ahead = 0; // quanto o texto pode estar adiante, atrás e abaixo da posição lida, depois de um sem medida
    let back = 0;
    let below = 0;
    let above = 0;
    let tail = null; // o fim de um texto que saiu: o avanço dele só fica se outro texto continuar dali
    const move = (m) => { line = m; tm = m; ahead = back = below = above = 0; tail = null; };
    const show = (op, from, at) => {
      const pieces = textPieces(all, from, at);
      let head = '';
      if (op === '"') {
        [state.tw, state.tc] = pieces.splice(0, 2).map((v) => (typeof v === 'number' ? v : 0));
        state.own |= TW | TC;
        head = `${formatNumber(state.tw)} Tw ${formatNumber(state.tc)} Tc T*`;
      } else if (op === "'") head = 'T*';
      if (head) { use(TL); move(times([1, 0, 0, 1, 0, -state.tl], line)); }
      if (tail) {
        if (tail.unsure) throw new Doubt('texto depois de um sem medida');
        tail.splice.text = tail.full;
        tail = null;
      }
      use(FONT | TC | TW | TZ | RISE | MODE);
      const { size: em, tz, mode } = state;
      const font = state.font ?? NO_FONT;
      if (font.pending) throw new Doubt('fonte dentro dela mesma');
      if (state.font) info.fonts.add(font);
      const paints0 = mode === 0 || mode === 2 || mode === 4 || mode === 6;
      const paints1 = mode === 1 || mode === 2 || mode === 5 || mode === 6;
      const matrix = times(tm, state.ctm);
      info.tallest = Math.max(info.tallest, Math.abs(em) * Math.max(1, Math.abs(tz)) * widthOf(matrix));
      if (paints1) use(LW | MITER);
      const thick = paints1 ? (state.lw * widthOf(state.ctm)) / 2 : 0;
      const bottom = state.rise + Math.min(font.down * em, font.up * em);
      const top = state.rise + Math.max(font.down * em, font.up * em);
      const pad = Math.abs(em * tz);
      const boxOf = (x0, x1, more = 0) => {
        const [low, high] = x0 < x1 ? [x0, x1] : [x1, x0];
        const tall = Math.abs(em) * more;
        return grow(mapRect([low - Math.max(font.left, more) * pad - back, bottom - tall - below, high + Math.max(font.right, more) * pad + ahead, top + tall + above], matrix), thick);
      };
      let x = 0;
      let low = Infinity;
      let high = -Infinity;
      let written = false;
      const letters = []; // por texto: [{code, x0, x1, step}]
      const blank = !font.count && !font.drawn && !font.file; // o código 32 é o espaço
      const unsure = em !== 0 && (font.unsure || !!font.guess && pieces.some((piece) => {
        if (typeof piece === 'number') return false;
        for (let i = 0; i < piece.length; i += font.bytes) if (font.guess(font.bytes === 1 ? piece[i] : (piece[i] << 8) | (piece[i + 1] ?? 0))) return true;
        return false;
      }));
      if (unsure) {
        const most = font.most ?? 1.2;
        const wider = Math.max(0, state.tc) + Math.max(0, state.tw);
        const tighter = Math.max(0, -state.tc) + Math.max(0, -state.tw);
        let [plus, minus] = [0, 0];
        for (const piece of pieces) {
          if (typeof piece !== 'number') {
            written ||= piece.length > 0;
            const n = font.count ? font.count(piece) : piece.length;
            plus += n * (most * Math.abs(em) + wider);
            minus += n * tighter;
          } else if (piece < 0) plus -= (piece / 1000) * Math.abs(em);
          else minus += (piece / 1000) * Math.abs(em);
        }
        if (em * tz < 0) plus = minus = plus + minus;
        if (!font.upright || font.wavy) {
          ahead += plus * Math.abs(tz);
          back += minus * Math.abs(tz);
        }
        if (font.upright) {
          // De cima para baixo, a letra fica dos dois lados da linha.
          below += plus;
          above += minus;
          ahead = Math.max(ahead, Math.abs(em));
          back = Math.max(back, Math.abs(em));
        }
        low = high = 0;
      } else {
        for (const piece of pieces) {
          if (typeof piece === 'number') { x -= (piece / 1000) * em * tz; letters.push(null); continue; }
          const list = [];
          for (let i = 0; i < piece.length; i += font.bytes) {
            const code = font.bytes === 1 ? piece[i] : (piece[i] << 8) | (piece[i + 1] ?? 0);
            const wide1 = font.width(code) * em;
            const forward = wide1 + state.tc + (font.bytes === 1 && code === 32 ? state.tw : 0);
            const x1 = x + wide1 * tz;
            if (code !== 32 || !blank) {
              written = true;
              if (x < low) low = x;
              if (x1 < low) low = x1;
              if (x > high) high = x;
              if (x1 > high) high = x1;
            }
            if (area) list.push({ code, x0: x, x1, step: forward });
            x += forward * tz;
          }
          letters.push(list);
        }
      }
      const box = written ? boxOf(low, high) : null;
      let left = written; // sobrou letra à vista
      if (box) reach(box);
      if (box && area) {
        const far = font.file ? boxOf(low, high, TALLEST) : box; // até onde o desenho de uma letra pode ir
        const shaky = ahead || back || below || above;
        let gone = state.dark || apart(area, far);
        if (!gone && unsure && !holds(area, box)) {
          // Sem a medida de cada letra: todas ficam se a borda só corta o texto ao longo da linha dele.
          const k = Math.abs(matrix[0]) >= Math.abs(matrix[1]) ? 0 : 1;
          if (font.upright || !isStraight(matrix) || box[k] < wide[k] || box[k + 2] > wide[k + 2]) throw new Doubt('texto sem medida na borda');
          const usual = mapRect([-pad, state.rise + Math.min(DOWN * em, UP * em), pad, state.rise + Math.max(DOWN * em, UP * em)], matrix);
          if (usual[1 - k] > area[3 - k] || usual[3 - k] < area[1 - k]) throw new Doubt('letra na borda sem medida certa');
        }
        const inner = inverse(matrix);
        const turned = inner && !isStraight(matrix);
        const seenFrom = turned && [0, 1].map((i) => mapRect(grow(area, i ? thick * Math.max(1, state.miter) : thick), inner));
        const out = (letter) => {
          if (gone) return true;
          let [some, none] = [false, false];
          for (const each of em ? this.boxesOf(font, letter.code) : [[0, 0, 0, 0]]) {
            const [xa, xb] = [letter.x0 + each[0] * em * tz, letter.x0 + each[2] * em * tz];
            const [ya, yb] = [state.rise + each[1] * em, state.rise + each[3] * em];
            const flat = [Math.min(xa, xb) - back, Math.min(ya, yb) - below, Math.max(xa, xb) + ahead, Math.max(ya, yb) + above];
            const placed = mapRect(flat, matrix);
            const misses = (i) => apart(area, grow(placed, i ? thick * Math.max(1, state.miter) : thick)) || (turned && apart(flat, seenFrom[i]));
            const [near, sharp] = [misses(0), thick ? misses(1) : null];
            if (near) none = true; else some = true;
            if (sharp === false) some = true; // a ponta do contorno
            if (shaky && !near && !holds(area, placed)) none = true;
          }
          if (some && none) throw new Doubt('letra na borda sem medida certa');
          return none;
        };
        const cuts = !gone && !unsure && !holds(area, far) ? letters.map((list) => list?.map(out)) : null;
        const some = cuts?.some((list) => list?.includes(true));
        if (some && !cuts.some((list) => list?.includes(false))) gone = true;
        if (gone || some) {
          if (mode >= 4 && !state.dark) throw new Doubt('texto de recorte fora da área');
          const isOut = (i, k) => gone || cuts[i][k];
          left = !gone && letters.some((list, i) => list?.some((letter, k) => !isOut(i, k) && !(letter.code === 32 && font.bytes === 1) && !(letter.code === 3 && font.bytes === 2)));
          if (!em && !gone) throw new Doubt('texto de tamanho zero na borda');
          const parts = [];
          let shift = 0;
          const flush = () => { if (Math.abs(shift) > 1e-6) parts.push(formatNumber(shift)); shift = 0; };
          if (em) {
            pieces.forEach((piece, i) => {
              if (typeof piece === 'number') { shift += piece; return; }
              let run = [];
              const close = () => { if (run.length) { flush(); parts.push(formatString(run)); run = []; } };
              for (const [k, letter] of (letters[i] ?? []).entries()) {
                if (isOut(i, k)) { close(); shift -= (letter.step * 1000) / em; } else run.push(...(font.bytes === 1 ? [letter.code] : [letter.code >> 8, letter.code & 255]));
              }
              close();
            });
          }
          const splice = { from, to: at, text: parts.length ? `${head} [${parts.join(' ')}] TJ` : head };
          flush();
          // Sem tamanho de letra, não há número que ande o que o espaçamento andou.
          tail = { splice, full: parts.length ? `${head} [${parts.join(' ')}] TJ` : head, unsure: unsure || (!em && x !== 0) };
          splices.push(splice);
        }
        if (!gone) info.seen = true;
        if (gone) left = false;
      }
      if (left && box) cover(box, paints0 || !!font.drawn, paints1 || !!font.drawn);
      tm = times([1, 0, 0, 1, x, 0], tm);
      if (!left) return;
      if (paints0 || font.drawn) use(FILL);
      if (paints1 || font.drawn) use(STROKE);
      info.written = true;
      if (paints0) use(CLEAR_FILL);
      if (paints1) use(CLEAR_LINE);
      if (!em || mode === 3 || ((paints0 || paints1) && !(paints0 && state.ca >= CLEAR) && !(paints1 && state.CA >= CLEAR))) info.hidden = true;
      else if (!unsure && (paints0 || paints1) && (!paints0 || !paints1 || state.fill === state.stroke)) blends(box, paints0 ? state.fill : state.stroke);
    };

    // ---------- Imagens e blocos ----------
    // value: a imagem, ou null para a embutida.
    const image = (value, from, at) => {
      const box = mapRect([0, 0, 1, 1], state.ctm);
      reach(box);
      if (leaves(box) || (area && apart(area, box))) { splices.push({ from, to: at, text: '' }); return; }
      const cut = wide && !holds(wide, box) ? visiblePart(state.ctm, area) : null;
      if (cut && !cut.length) { splices.push({ from, to: at, text: '' }); return; }
      info.seen = true;
      if (!value || doc.resolve(value.dict.get('ImageMask')) === true) { use(FILL); cover(box, true, false); }
      paint(box, null, false);
      if (!value) info.inline.push({ from, to: at, shape: cut });
      else if (cut) splices.push({ from, to: at, text: `${formatName(rename('XObject', this.trimImage(value, cut)))} Do` });
    };
    // O que um bloco lido traz para quem o chama. alone: um grupo ou padrão, que não herda a transparência ou nada.
    const adopt = (inner, own = state.own, not = 0) => {
      info.leans ||= inner.leans;
      info.takes |= inner.takes & ~own & ~not;
      for (const font of inner.fonts) info.fonts.add(font);
      for (const shade of inner.shades) info.shades.add(shade);
    };
    // Um bloco em matrix (já com a Matrix dele): fica como está ('keep'), sai ('drop') ou ganha uma cópia (a referência).
    const block = (value, matrix, own, mask = false) => {
      const group = isName(doc.resolve(doc.resolve(value.dict.get('Group'))?.get?.('S')), 'Transparency');
      const outer = mask ? null : group ? { ...state, ca: 1, CA: 1 } : state;
      const inner = this.measure(value, own, depth, outer);
      adopt(inner, mask ? -1 : state.own, group ? CLEAR_FILL | CLEAR_LINE : 0);
      if (inner.written) {
        info.written = true;
        if (group && !mask) {
          use(CLEAR_FILL);
          if (state.ca < CLEAR) info.hidden = true;
        }
      }
      if (isNothing(inner.extent)) return { fate: 'keep', inner };
      const box = mapRect(inner.extent, matrix);
      info.tallest = Math.max(info.tallest, inner.tallest * widthOf(matrix));
      if (mask) join(extent, box); else reach(box);
      if (!wide || (holds(wide, box) && (mask || !state.dark))) return { fate: 'keep', inner, box };
      // O desenho de uma letra pode passar da caixa da fonte: perto da área, só lendo letra por letra.
      const near = inner.written && !apart(wide, grow(box, TALLEST * inner.tallest * widthOf(matrix)));
      if (!mask && (state.dark || (apart(wide, box) && !near))) return { fate: 'drop', inner };
      const cut = this.trimBlock(value, own, { area, ctm: matrix, outer: outer && pick(outer, inner.takes), depth: depth + 1 });
      if (!mask && !cut.info.seen) return { fate: 'drop', inner };
      return { fate: cut.ref ?? 'keep', inner: cut.info, box, placed: true };
    };
    // O que um bloco deixou para quem o chama saber: os fundos que pintou, e o texto da cor do papel.
    const settle = ({ inner, box, placed }, matrix) => {
      if (inner.hidden) info.hidden = true;
      const to = placed ? (r) => r : (r) => mapRect(r, matrix);
      const toneOf1 = (tone) => (tone === FROM_FILL ? state.fill : tone === FROM_STROKE ? state.stroke : tone);
      for (const { box: each, tone, over } of inner.texts) {
        if (!over) blends(to(each), toneOf1(tone));
        else if (toneOf1(tone) && toneOf1(tone) === toneOf1(over)) info.hidden = true;
      }
      if (!box) return;
      info.seen = true;
      cover(box, !!(inner.takes & FILL), !!(inner.takes & STROKE));
      const straight = isStraight(matrix) && inner.paints.length < 60;
      const scale = placed ? 1 : widthOf(matrix);
      if (straight) for (const each of inner.paints) paint(to(each.box), toneOf1(each.tone), each.exact && state.ca > 0.98, each.thick * scale);
      else if (inner.paints.length) paint(box, null, false);
    };
    const ownLists = (value) => (value.dict.has('Resources') ? [value.dict.get('Resources'), lists.at(-1)] : lists);
    const matrixOf = (dict) => {
      const m = doc.resolve(dict.get('Matrix'));
      const list = Array.isArray(m) && m.length === 6 ? m.map((v) => doc.resolve(v)) : IDENTITY;
      return list.every(Number.isFinite) ? list : IDENTITY;
    };
    const setState = (name, from, at) => {
      const value = find('ExtGState', name);
      if (!(value instanceof PdfDict)) return;
      for (const [key, to, bit] of [['ca', 'ca', CLEAR_FILL], ['CA', 'CA', CLEAR_LINE], ['LW', 'lw', LW], ['ML', 'miter', MITER]]) {
        const number = doc.resolve(value.get(key));
        if (typeof number === 'number') { state[to] = number; state.own |= bit; }
      }
      const pair = doc.resolve(value.get('Font'));
      if (Array.isArray(pair)) { state.font = this.font(doc.resolve(pair[0]), lists, depth); state.size = Number(doc.resolve(pair[1])) || 0; state.own |= FONT; }
      const mask = doc.resolve(value.get('SMask'));
      const shape = mask instanceof PdfDict ? doc.resolve(mask.get('G')) : null;
      if (!(shape instanceof PdfStream)) return;
      const { fate } = block(shape, times(matrixOf(shape.dict), state.ctm), ownLists(shape), true);
      if (fate === 'keep') return;
      const memo = this.memo(value, `gs ${fate.num}`, () => this.make(new PdfDict([...value, ['SMask', new PdfDict([...mask, ['G', fate]])]])));
      splices.push({ from, to: at, text: `${formatName(rename('ExtGState', memo))} gs` });
    };
    const setPattern = (name, from, at) => {
      const value = find('Pattern', name);
      if (value instanceof PdfStream) {
        const inner = this.measure(value, ownLists(value), depth);
        adopt(inner, -1);
        if (inner.hidden) info.hidden = true;
      }
      const record = { value, from, at, hull: [Infinity, Infinity, -Infinity, -Infinity], crosses: false, used: false };
      records.push(record);
      return record;
    };
    // As repetições do padrão que a parte pintada usa. O padrão é posto na página a partir da posição em que o conteúdo
    // começa, não da de agora. reach: a caixa de tudo o que elas guardam, que pode passar da parte pintada e da caixa do
    // próprio padrão. null: o padrão está vazio, ou não há como pintar com ele.
    const repeats = (value, hull) => {
      const own = ownLists(value);
      const { extent: full } = this.measure(value, own, depth);
      const cell = cross(full, doc.box(value.dict.get('BBox')) ?? EVERYWHERE);
      const matrix = times(matrixOf(value.dict), ctm);
      const inner = inverse(matrix);
      if (!inner || isNothing(full)) return null;
      if (isVoid(cell)) return { own, cell, matrix, shown: cell, steps: [0, 0], spans: [[1, 0], [1, 0]], reach: mapRect(full, matrix) };
      const shown = mapRect(hull, inner);
      const steps = ['XStep', 'YStep'].map((key) => Math.abs(Number(doc.resolve(value.dict.get(key))) || 0));
      // Em cada eixo, de que repetições a parte à vista mostra alguma coisa.
      const hair = 0.01 / widthOf(matrix); // encostar não é aparecer
      const spans = steps.map((by, k) => (by ? [Math.ceil((shown[k] + hair - cell[k + 2]) / by), Math.floor((shown[k + 2] - hair - cell[k]) / by)] : shown[k] <= cell[k + 2] && shown[k + 2] >= cell[k] ? [0, 0] : [1, 0]));
      const [x, y] = spans.map((span, k) => [Math.min(...span) * steps[k], Math.max(...span) * steps[k]]);
      const reach = mapRect([full[0] + x[0], full[1] + y[0], full[2] + x[1], full[3] + y[1]], matrix);
      return { own, cell, matrix, shown, steps, spans, reach };
    };
    const cutPattern = ({ value, from, at, hull, crosses }) => {
      if (isNothing(hull)) { splices.push({ from, to: at, text: '' }); return; } // nada à vista foi pintado com ele
      if (crosses && value instanceof PdfDict && doc.resolve(doc.resolve(value.get('ExtGState'))?.get?.('SMask')) instanceof PdfDict) throw new Doubt('padrão com máscara');
      const used = value instanceof PdfStream ? repeats(value, hull) : null;
      if (!used) return;
      const { own, cell, matrix, shown, steps, spans, reach: whole } = used;
      if (!crosses && holds(wide, whole)) return; // a parte pintada cabe na área, e as repetições dela também
      const none = spans.some(([first, last]) => first > last);
      const one = spans.every(([first, last]) => first === last);
      let cut = null;
      if (none) cut = { area: hull, ctm: matrix };
      else if (one || !isStraight(matrix)) {
        const spot = spans.map(([first, last], k) => Math.min(last, Math.max(first, Math.round(((shown[k] + shown[k + 2] - cell[k] - cell[k + 2]) / 2) / (steps[k] || 1)))) * steps[k]);
        const placed = times([1, 0, 0, 1, ...spot], matrix);
        const copy = mapRect(cell, placed);
        const shows = holds(grow(hull, SLACK), copy); // uma repetição inteira à vista
        if (!shows && !one) throw new Doubt('padrão repetido, cortado na borda');
        cut = { area: shows ? copy : hull, ctm: placed };
      } else {
        // Num eixo em que a parte à vista tem o tamanho da repetição, tudo dele aparece.
        const part = [...cell];
        for (const k of [0, 1]) {
          const [first, last] = spans[k];
          if (steps[k] && shown[k + 2] - shown[k] >= steps[k] - 1e-6) { part[k] -= 1; part[k + 2] += 1; continue; }
          if (first < last) {
            const middle = Math.min(last, Math.max(first, Math.round(((shown[k] + shown[k + 2] - cell[k] - cell[k + 2]) / 2) / steps[k]))) * steps[k];
            if (cell[k] + middle < shown[k] || cell[k + 2] + middle > shown[k + 2]) throw new Doubt('padrão repetido, cortado na borda');
            part[k] -= 1; part[k + 2] += 1;
            continue;
          }
          part[k] = shown[k] - first * steps[k];
          part[k + 2] = shown[k + 2] - first * steps[k];
        }
        cut = { area: mapRect(part, matrix), ctm: matrix };
      }
      const { ref } = this.trimBlock(value, own, { ...cut, depth: depth + 1 });
      if (!ref) return;
      const slash = all.subarray(from, at).lastIndexOf(0x2f) + from;
      let end = slash + 1;
      while (end < at && ![0, 9, 10, 12, 13, 32].includes(all[end])) end++;
      splices.push({ from: slash, to: end, text: formatName(rename('Pattern', ref)) });
    };
    // O gradiente posto direto na página pinta o recorte inteiro, até onde ele mesmo vai.
    const shade = (name, from, at) => {
      const value = find('Shading', name);
      const dict = value instanceof PdfStream ? value.dict : value;
      if (!(dict instanceof PdfDict)) { paint(state.clip, null, false); return; }
      let box = state.clip;
      const limit = doc.box(dict.get('BBox'));
      if (limit) box = cross(box, mapRect(limit, state.ctm));
      if (value instanceof PdfStream && doc.resolve(dict.get('ShadingType')) >= 4) {
        info.shades.add(value);
        const mesh = this.meshes.get(value) ?? meshBox(doc, value, null);
        if (mesh !== EVERYWHERE) box = cross(box, mapRect(mesh, state.ctm));
      }
      if (!isVoid(box)) join(extent, box);
      else for (const each of [limit && mapRect(limit, state.ctm), state.clip]) if (each) join(extent, each);
      if (wide && (state.dark || (!isVoid(box) && apart(wide, box)))) { splices.push({ from, to: at, text: '' }); return; }
      info.seen = true;
      paint(box, null, false);
    };
    const spaceOf = (name) => {
      if (/^Device(Gray|RGB|CMYK)$/.test(name)) return { DeviceGray: 1, DeviceRGB: 3, DeviceCMYK: 4 }[name];
      const space = find('ColorSpace', name);
      const kind = doc.resolve(Array.isArray(space) ? space[0] : space)?.value;
      if (kind === 'ICCBased') return doc.resolve(doc.resolve(space[1])?.dict?.get('N')) ?? 0;
      return { DeviceGray: 1, CalGray: 1, DeviceRGB: 3, CalRGB: 3, DeviceCMYK: 4 }[kind] ?? 0;
    };
    // As marcas do conteúdo ficam sem descrição (Alt, ActualText, E e AF) e sem ligação com a lista /Properties: a camada
    // que vale já foi resolvida (pdf-layers.js), e o resto que ela guarda (um arquivo associado) ninguém vê.
    const describe = (op, names, from, at) => {
      const list = all.subarray(from, at);
      const named = names.length > 1;
      if (!named && names[0] !== 'AF' && !list.includes(0x3c)) return;
      let tag = null;
      try {
        const parser = new Parser(list);
        tag = parser.value();
        const deep = (value, level = 0) => (Array.isArray(value) || value instanceof PdfDict) && (level > 8
          || (value instanceof PdfDict && HIDDEN_KEYS.some((key) => value.has(key))) || [...value.values()].some((each) => deep(each, level + 1)));
        if (!named && tag instanceof PdfName && tag.value !== 'AF') {
          let found = false; // todos os valores: pode haver um a mais entre o nome e a lista
          while (!found && parser.pos < list.length) found = deep(parser.value());
          if (!found) return;
        }
      } catch { /* marca quebrada: sai a lista dela */ }
      splices.push({ from, to: at, text: `${formatName(tag instanceof PdfName && tag.value !== 'AF' ? tag.value : 'Span')} ${op === 'DP' ? 'MP' : 'BMC'}` });
    };
    const color = (key, value) => {
      const fills = key === 'fill';
      state[key] = value;
      state[`${key}With`] = null;
      state.own |= fills ? FILL : STROKE;
    };

    readContent(all, (op, names, operands, at, from) => {
      const count = operands.length;
      const n = (k) => (k < count ? numberAt(all, operands[count - 1 - k]) : 0); // de trás para a frente
      const list = () => operands.map((_, k) => numberAt(all, operands[k]));
      step++;
      switch (op) {
        case 'q': stack.push({ ...state }); break;
        case 'Q': if (stack.length) state = stack.pop(); break;
        case 'cm': state.ctm = times([n(5), n(4), n(3), n(2), n(1), n(0)], state.ctm); break;
        case 'w': state.lw = n(0); state.own |= LW; break;
        case 'M': state.miter = n(0); state.own |= MITER; break;
        case 're': {
          open(true);
          mark(from, at);
          const [x, y, w, h] = [n(3), n(2), n(1), n(0)];
          point(x, y); point(x + w, y); point(x + w, y + h); point(x, y + h);
          break;
        }
        case 'm': open(false); mark(from, at); point(n(1), n(0)); break;
        case 'l': case 'c': case 'v': case 'y':
          if (!group) open(false);
          group.rect = false;
          mark(from, at);
          if (op !== 'l') { group.curved = true; point(n(3), n(2)); }
          if (op === 'c') point(n(5), n(4));
          point(n(1), n(0));
          break;
        case 'h': if (group) mark(from, at); break;
        case 'W': case 'W*': pending = true; break;
        case 'n': case 'b': case 'B': case 'b*': case 'B*': case 'f': case 'F': case 'f*': case 's': case 'S': finish(op, from, at); break;
        case 'BT': move(IDENTITY); break;
        case 'ET': tail = null; break;
        case 'Td': move(times([1, 0, 0, 1, n(1), n(0)], line)); break;
        case 'TD': state.tl = -n(0); state.own |= TL; move(times([1, 0, 0, 1, n(1), n(0)], line)); break;
        case 'T*': use(TL); move(times([1, 0, 0, 1, 0, -state.tl], line)); break;
        case 'Tm': move([n(5), n(4), n(3), n(2), n(1), n(0)]); break;
        case 'Tc': state.tc = n(0); state.own |= TC; break;
        case 'Tw': state.tw = n(0); state.own |= TW; break;
        case 'Tz': state.tz = n(0) / 100; state.own |= TZ; break;
        case 'TL': state.tl = n(0); state.own |= TL; break;
        case 'Ts': state.rise = n(0); state.own |= RISE; break;
        case 'Tr': state.mode = n(0); state.own |= MODE; break;
        case 'Tf':
          state.size = n(0);
          state.own |= FONT;
          if (names.length) state.font = this.font(find('Font', names.at(-1)), lists, depth);
          break;
        case 'Tj': case 'TJ': case "'": case '"': show(op, from, at); break;
        case 'g': color('fill', toneOf([n(0)])); state.fillSpace = 1; break;
        case 'G': color('stroke', toneOf([n(0)])); state.strokeSpace = 1; break;
        case 'rg': color('fill', toneOf([n(2), n(1), n(0)])); state.fillSpace = 3; break;
        case 'RG': color('stroke', toneOf([n(2), n(1), n(0)])); state.strokeSpace = 3; break;
        case 'k': color('fill', toneOf([n(3), n(2), n(1), n(0)])); state.fillSpace = 4; break;
        case 'K': color('stroke', toneOf([n(3), n(2), n(1), n(0)])); state.strokeSpace = 4; break;
        case 'cs': if (names.length) { state.fillSpace = spaceOf(names.at(-1)); color('fill', state.fillSpace ? BLACK : null); } break;
        case 'CS': if (names.length) { state.strokeSpace = spaceOf(names.at(-1)); color('stroke', state.strokeSpace ? BLACK : null); } break;
        case 'sc': case 'scn':
          color('fill', !names.length && state.fillSpace && count === state.fillSpace ? toneOf(list()) : null);
          if (names.length) state.fillWith = setPattern(names.at(-1), from, at);
          break;
        case 'SC': case 'SCN':
          color('stroke', !names.length && state.strokeSpace && count === state.strokeSpace ? toneOf(list()) : null);
          if (names.length) state.strokeWith = setPattern(names.at(-1), from, at);
          break;
        case 'sh': if (names.length) shade(names.at(-1), from, at); break;
        case 'gs': if (names.length) setState(names.at(-1), from, at); break;
        case 'BI':
          for (const name of names) if (!COLORS.has(name)) find('ColorSpace', name); // a limpeza dela depende desta lista
          image(null, from, at);
          break;
        case 'BDC': case 'DP': describe(op, names, from, at); break;
        case 'Do': {
          const value = names.length ? find('XObject', names.at(-1)) : null;
          if (!(value instanceof PdfStream)) {
            if (names.length && unread(names.at(-1))) throw new Doubt('desenho sem leitura');
            break;
          }
          const subtype = doc.resolve(value.dict.get('Subtype'));
          if (isName(subtype, 'Image')) image(value, from, at);
          else if (isName(subtype, 'Form')) {
            const matrix = times(matrixOf(value.dict), state.ctm);
            const result = block(value, matrix, ownLists(value));
            if (result.fate === 'drop') splices.push({ from, to: at, text: '' });
            else {
              settle(result, matrix);
              if (result.fate !== 'keep') splices.push({ from, to: at, text: `${formatName(rename('XObject', result.fate))} Do` });
            }
          }
          break;
        }
        default:
      }
    });
    if (area) for (const record of records) cutPattern(record);
    else if (records.some(({ used }) => !used)) join(extent, EVERYWHERE); // padrão que não pinta nada: sai, como o que está fora
    else {
      // As repetições usadas contam pelo tamanho todo, e não só pela parte pintada.
      for (const { value, hull } of records) {
        const used = value instanceof PdfStream && !isNothing(hull) ? repeats(value, hull) : null;
        if (used) join(extent, used.reach);
      }
    }
    return info;
  }

  // ---------- Versões de uma página ----------

  memo(value, key, make) {
    if (!this.variants.has(value)) this.variants.set(value, new Map());
    const known = this.variants.get(value);
    if (!known.has(key)) {
      if (++this.count > MAX_VARIANTS) throw new Doubt('cópias demais');
      known.set(key, make());
    }
    return known.get(key);
  }

  // A imagem com só a parte de shape: os pontos são apagados quando ela é limpa (cleanImages, em pdf-images.js).
  trimImage(value, shape) {
    return this.memo(value, rounded(shape.flat()), () => {
      const dict = new PdfDict(value.dict);
      for (const key of ['SMask', 'Mask']) {
        const mask = this.doc.resolve(dict.get(key));
        if (mask instanceof PdfStream) dict.set(key, this.trimImage(mask, shape));
      }
      const made = new PdfStream(dict, value.data);
      this.doc.clean.shapes.set(made, shape);
      return this.make(made);
    });
  }

  // A cópia de um bloco numa posição, sem o que está fora. ref: null quando nada precisou sair.
  trimBlock(value, lists, { area, ctm, outer = null, depth }) {
    const { doc } = this;
    const ids = lists.map((list) => this.listId(doc.resolve(list)));
    const key = `${rounded([...area, ...ctm])} ${ids.join(' ')} ${this.stateKey({ ...START, ...outer }, -1)}`;
    return this.memo(value, key, () => {
      const stream = this.own(value);
      const info = this.walk([stream], lists, { area, ctm, bbox: doc.box(value.dict.get('BBox')), outer, depth });
      const base = this.measure(value, lists, depth, outer && { ...START, ...outer });
      if (info.splices.length === base.splices.length && !info.added.size && !info.inline.some(({ shape }) => shape)) { info.all = null; return { ref: null, info }; }
      const made = new PdfStream(stream.dict, stream.data);
      // Sempre com uma lista de recursos dela: a do original é escrita com os nomes que o original usa, e não com os da cópia.
      this.jobs.push({ info, streams: [stream], lists, always: true, done: async ([data]) => {
        const next = await this.rewritten(stream, data, [['Resources', this.withNames(lists[0], info.added)]]);
        made.dict = next.dict;
        made.data = next.data;
      } });
      return { ref: this.make(made), info };
    });
  }

  listId(value) {
    if (!value) return 0;
    if (!this.ids.has(value)) this.ids.set(value, this.ids.size + 1);
    return this.ids.get(value);
  }

  // Uma lista de recursos com os nomes novos, sem dividir nenhum mapa de nomes com a de origem.
  withNames(list, added) {
    const { doc } = this;
    const out = new PdfDict(doc.resolve(list) instanceof PdfDict ? doc.resolve(list) : []);
    for (const category of NAME_MAPS) {
      const map = doc.resolve(out.get(category));
      const names = added.get(category) ?? [];
      if (map instanceof PdfDict || added.has(category)) out.set(category, new PdfDict([...(map instanceof PdfDict ? map : []), ...names]));
    }
    return out;
  }

  // Monta os conteúdos novos desta página: as imagens embutidas são limpas aqui, porque esperam a descompactação.
  async flush() {
    const { doc } = this;
    for (const { info, always, done, lists, original, where } of this.jobs) {
      const splices = [...info.splices];
      for (const { from, to, shape } of info.inline) {
        const text = await cleanInline(doc, info.all.subarray(from, to), shape, lists);
        if (text) splices.push({ from, to, text });
      }
      if (always || splices.length) await done(applySplices(info.all, info.ends, splices));
      if (original) this.cleaned.set(original, where);
      info.all = null; // o conteúdo descompactado não fica na memória
    }
    this.jobs = [];
    this.queued.clear();
  }

  // ---------- Página ----------

  async page(index) {
    const { doc } = this;
    if (this.kept > MAX_KEPT) {
      this.texts.clear();
      this.programs.clear();
      this.lists.clear();
      this.kept = 0;
    }
    this.looks = MAX_LOOKS;
    const page = doc.pages[index];
    const area = page.crop ?? page.media;
    this.area = grow(area, SLACK);
    const list = page.attrs.Resources;
    const streams = pageContents(doc, index);
    for (const stream of streams) await this.load(stream);
    await this.loadList(list);
    let info = this.walk(streams, [list]);
    const outside = !isNothing(info.extent) && !holds(this.area, info.extent);
    if (outside) {
      await this.loadDetails(info);
      info = this.walk(streams, [list], { area });
    }
    if (info.hidden) doc.clean.hiddenText.add(index);
    const memo = outside || info.added.size ? null : this.contentMemo(streams, info.inline.length ? list : null);
    this.jobs.push({ info, streams, lists: [list], done: async (parts) => {
      if (memo?.refs) { doc.clean.contents.set(index, memo.refs); return; }
      const refs = [];
      for (const [i, data] of parts.entries()) refs.push(this.make(await this.rewritten(new PdfStream(new PdfDict(), streams[i].data), data)));
      doc.clean.contents.set(index, refs);
      if (memo) memo.refs = refs;
      if (info.added.size) page.attrs = { ...page.attrs, Resources: this.withNames(list, info.added) };
    } });
    await this.annotations(index, page, area, list);
    await this.flush();
  }

  // O mesmo conteúdo em várias páginas continua um só.
  contentMemo(streams, list) {
    if (!streams.length) return null;
    const key = [this.doc.resolve(list), ...streams].map((each) => this.listId(each)).join(' ');
    if (!this.contents.has(key)) this.contents.set(key, { refs: null });
    return this.contents.get(key);
  }

  // Os desenhos das anotações (campos, carimbos) seguem a mesma regra. A mesma anotação pode estar em páginas diferentes.
  async annotations(index, page, area, list) {
    const { doc } = this;
    const known = new Map();
    doc.clean.annots.set(page, known);
    for (const { annot, rect, streams } of annotationStates(doc, page)) {
      const own = { away: apart(rect, this.area), streams: new Map() };
      known.set(annot, own);
      if (own.away) continue;
      if (isName(doc.resolve(annot.get('Subtype')), 'Widget') && !holds(this.area, rect)) throw new Doubt('campo na borda');
      for (const stream of streams) {
        const placed = placeAppearance(doc, rect, this.own(stream));
        if (!placed) continue;
        await this.load(this.own(stream));
        const res = stream.dict.get('Resources');
        if (res) await this.loadList(res);
        const lists = res ? [res, list] : [list];
        const m = doc.resolve(stream.dict.get('Matrix'));
        const matrix = Array.isArray(m) && m.length === 6 && m.every((v) => typeof v === 'number') ? times(m, placed.matrix) : placed.matrix;
        let info = this.measure(stream, lists, 0);
        if (!isNothing(info.extent) && !holds(this.area, mapRect(info.extent, matrix))) {
          await this.loadDetails(info);
          const cut = this.trimBlock(stream, lists, { area, ctm: matrix, depth: 1 });
          if (cut.ref) own.streams.set(stream, doc.resolve(cut.ref));
          info = cut.info;
        }
        if (info.hidden) doc.clean.hiddenText.add(index);
      }
    }
  }
}

/**
 * Prepara cada página para a cópia: só com o que ela mostra e sem descrições escondidas. Deixa em doc.clean:
 * - contents: por página que mudou, os conteúdos novos; a lista de recursos nova fica em page.attrs;
 * - streams: blocos, letras e imagens que mudaram em todas as páginas (o original → o novo);
 * - shapes: imagens de uma página só → a parte que ela mostra; annots: por página, os desenhos das anotações;
 * - made: bytes novos → os bytes de onde vieram, para a comparação entre páginas (pdf-view.js);
 * - doubt: páginas que só podem sair como imagem; hiddenText: páginas com texto que não aparece na tela.
 */
export async function prepareClean(doc) {
  doc.clean = { contents: new Map(), streams: new Map(), shapes: new Map(), annots: new Map(), made: new Map(), images: new Map(), doubt: new Set(), hiddenText: new Set() };
  if (doc.limits.asIs) return; // o PDF que o próprio app acabou de montar
  let trimmer = new Trimmer(doc);
  const breathe = breather();
  for (const [index, page] of doc.pages.entries()) {
    await breathe();
    const { attrs } = page;
    try {
      if (doc.layers?.doubt.has(index)) throw new Doubt(doc.layers.doubt.get(index));
      await trimmer.page(index);
    } catch (err) {
      // Nada medido nem copiado nesta página serve à seguinte: um bloco pode ter ficado pela metade.
      trimmer = new Trimmer(doc, trimmer);
      page.attrs = attrs;
      doc.clean.contents.delete(index);
      doc.clean.annots.delete(page);
      doc.clean.hiddenText.delete(index);
      doc.clean.doubt.add(index);
      doc.clean.reasons ??= new Map();
      doc.clean.reasons.set(index, err.message || err.name);
    }
  }
}
