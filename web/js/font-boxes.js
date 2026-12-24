// O tamanho real de cada letra de uma fonte embutida num PDF (#59): TrueType (glyf), Type 1 e CFF (Type 1C, CID e OpenType).
// O pdf-trim.js precisa dele perto da borda da página, onde a caixa comum de uma letra não serve: a integral do LaTeX desce
// três linhas, e o f itálico passa do avanço dele. Só mede: nada daqui vai para o PDF novo nem é executado.
//
// Também daqui: os nomes das letras por código, nas codificações padrão (Adobe, Mac e WinAnsi), e as fontes padrão pelos
// nomes que os programas dão a elas. Não ficam no fonts.js porque ele já está na aba que abriu na versão anterior.
import { pdfFont, textWidth } from './fonts.js';

const upper = 'A B C D E F G H I J K L M N O P Q R S T U V W X Y Z';
const accents = (list) => list.split(' ');
// Os primeiros 229 nomes que a CFF não grava (Adobe TN 5176, anexo A). Os seguintes são de fontes de sinais.
const SID = `.notdef space exclam quotedbl numbersign dollar percent ampersand quoteright parenleft parenright asterisk plus comma hyphen period slash
zero one two three four five six seven eight nine colon semicolon less equal greater question at ${upper} bracketleft backslash bracketright asciicircum
underscore quoteleft ${upper.toLowerCase()} braceleft bar braceright asciitilde exclamdown cent sterling fraction yen florin section currency quotesingle
quotedblleft guillemotleft guilsinglleft guilsinglright fi fl endash dagger daggerdbl periodcentered paragraph bullet quotesinglbase quotedblbase
quotedblright guillemotright ellipsis perthousand questiondown grave acute circumflex tilde macron breve dotaccent dieresis ring cedilla hungarumlaut
ogonek caron emdash AE ordfeminine Lslash Oslash OE ordmasculine ae dotlessi lslash oslash oe germandbls onesuperior logicalnot mu trademark Eth onehalf
plusminus Thorn onequarter divide brokenbar degree thorn threequarters twosuperior registered minus eth multiply threesuperior copyright
Aacute Acircumflex Adieresis Agrave Aring Atilde Ccedilla Eacute Ecircumflex Edieresis Egrave Iacute Icircumflex Idieresis Igrave Ntilde Oacute
Ocircumflex Odieresis Ograve Otilde Scaron Uacute Ucircumflex Udieresis Ugrave Yacute Ydieresis Zcaron aacute acircumflex adieresis agrave aring atilde
ccedilla eacute ecircumflex edieresis egrave iacute icircumflex idieresis igrave ntilde oacute ocircumflex odieresis ograve otilde scaron uacute
ucircumflex udieresis ugrave yacute ydieresis zcaron`.split(/\s+/);

/** Código → nome da letra na codificação padrão da Adobe (StandardEncoding). */
export const STANDARD_ENCODING = new Map([[32, 1, 95], [161, 96, 15], [177, 111, 4], [182, 115, 8], [191, 123, 1], [193, 124, 8], [202, 132, 2], [205, 134, 4],
  [225, 138, 1], [227, 139, 1], [232, 140, 4], [241, 144, 1], [245, 145, 1], [248, 146, 4]]
  .flatMap(([code, sid, count]) => Array.from({ length: count }, (_, i) => [code + i, SID[sid + i]])));

/** Código → nome da letra na codificação do Mac (MacRomanEncoding). */
export const MAC_ENCODING = new Map([...STANDARD_ENCODING].filter(([code]) => code < 127));
MAC_ENCODING.set(0x27, 'quotesingle').set(0x60, 'grave');
accents(`Adieresis Aring Ccedilla Eacute Ntilde Odieresis Udieresis aacute agrave acircumflex adieresis atilde aring ccedilla eacute egrave ecircumflex edieresis iacute igrave icircumflex idieresis ntilde oacute ograve ocircumflex odieresis otilde uacute ugrave ucircumflex udieresis dagger degree cent sterling section bullet paragraph germandbls registered copyright trademark acute dieresis notequal AE Oslash infinity plusminus lessequal greaterequal yen mu partialdiff summation product pi integral ordfeminine ordmasculine Omega ae oslash questiondown exclamdown logicalnot radical florin approxequal Delta guillemotleft guillemotright ellipsis space Agrave Atilde Otilde OE oe endash emdash quotedblleft quotedblright quoteleft quoteright divide lozenge ydieresis Ydieresis fraction currency guilsinglleft guilsinglright fi fl daggerdbl periodcentered quotesinglbase quotedblbase perthousand Acircumflex Ecircumflex Aacute Edieresis Egrave Iacute Icircumflex Idieresis Igrave Oacute Ocircumflex apple Ograve Uacute Ucircumflex Ugrave dotlessi circumflex tilde macron breve dotaccent ring cedilla hungarumlaut ogonek caron`)
  .forEach((name, i) => MAC_ENCODING.set(128 + i, name));

// Os nomes das letras do WinAnsi, a partir do 32, como as fontes os escrevem ("-": sem letra).
const GLYPHS = `space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash
zero one two three four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z
bracketleft backslash bracketright asciicircum underscore grave a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde -
Euro - quotesinglbase florin quotedblbase ellipsis dagger daggerdbl circumflex perthousand Scaron guilsinglleft OE - Zcaron - - quoteleft quoteright
quotedblleft quotedblright bullet endash emdash tilde trademark scaron guilsinglright oe - zcaron Ydieresis - exclamdown cent sterling currency yen brokenbar
section dieresis copyright ordfeminine guillemotleft logicalnot - registered macron degree plusminus twosuperior threesuperior acute mu paragraph
periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown Agrave Aacute Acircumflex Atilde Adieresis
Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply
Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex
edieresis igrave iacute icircumflex idieresis eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute
thorn ydieresis`.split(/\s+/);
const GLYPH_CODES = new Map(GLYPHS.flatMap((name, i) => (name === '-' ? [] : [[name, i + 32]])));

/** O código WinAnsi de uma letra pelo nome dela na fonte, ou undefined. */
export const glyphCode = (name) => GLYPH_CODES.get(name);

const NAMES_BY_CODE = new Map([...GLYPH_CODES].map(([name, code]) => [code, name]));
NAMES_BY_CODE.set(0xa0, 'space');

/** O nome da letra de um código WinAnsi, ou undefined. */
export const winAnsiName = (code) => NAMES_BY_CODE.get(code);

// As fontes padrão do PDF por qualquer dos nomes com que os programas as gravam, sem espaço, vírgula nem hífen.
export const STANDARD_NAMES = Object.fromEntries([
  [['helvetica', 'arial', 'arialmt'], 'sans'],
  [['times', 'timesroman', 'timesnewroman', 'timesnewromanps', 'timesnewromanpsmt'], 'serif'],
  [['courier', 'couriernew', 'couriernewps', 'couriernewpsmt'], 'mono'],
].flatMap(([names, family]) => names.flatMap((name) => ['', 'bold', 'italic', 'bolditalic', 'oblique', 'boldoblique'].flatMap((style) => {
  const font = pdfFont(family, style.includes('bold'), /italic|oblique/.test(style));
  return name.endsWith('mt') ? [[name.replace(/mt$/, `${style}mt`), font]] : [[name + style, font]];
}))));

const windows = new TextDecoder('windows-1252');
/** O caractere de um código WinAnsi. */
export const winAnsiChar = (code) => windows.decode(Uint8Array.of(code));

/** Largura de um código (WinAnsi) numa fonte padrão, em milésimos do tamanho dela. */
export const codeWidth = (font, code) => textWidth(winAnsiChar(code), font, 1000);

const MAX_STEPS = 200000; // comandos de uma letra
const latin1 = (bytes) => new TextDecoder('latin1').decode(bytes);
class Bad extends Error {}

/** A caixa de um desenho, ponto a ponto. */
class Pen {
  constructor() { this.x = this.y = 0; this.box = [Infinity, Infinity, -Infinity, -Infinity]; this.steps = 0; }

  put(x, y) {
    const { box } = this;
    if (x < box[0]) box[0] = x;
    if (y < box[1]) box[1] = y;
    if (x > box[2]) box[2] = x;
    if (y > box[3]) box[3] = y;
  }

  move(dx, dy) { this.x += dx; this.y += dy; }

  line(dx, dy) {
    this.put(this.x, this.y);
    this.move(dx, dy);
    this.put(this.x, this.y);
  }

  curve(a, b, c, d, e, f) { this.line(a, b); this.line(c, d); this.line(e, f); }

  step() { if (++this.steps > MAX_STEPS) throw new Bad('letra longa demais'); }
}

// ---------- TrueType ----------

function readTrueType(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tables = new Map();
  const count = view.getUint16(4);
  for (let i = 0; i < count && 28 + i * 16 <= data.length; i++) {
    const at = 12 + i * 16;
    tables.set(latin1(data.subarray(at, at + 4)), data.subarray(view.getUint32(at + 8), view.getUint32(at + 8) + view.getUint32(at + 12)));
  }
  const of = (name) => { const table = tables.get(name); return table?.length ? new DataView(table.buffer, table.byteOffset, table.byteLength) : null; };
  const maps = readMaps(of('cmap'));
  if (tables.has('CFF ')) return { ...readCff(tables.get('CFF ')), maps, trueType: true };
  const [head, loca, glyf] = [of('head'), of('loca'), of('glyf')];
  if (!head || !loca || !glyf) throw new Bad('TrueType sem as letras');
  const em = head.getUint16(18) || 1000;
  const long = head.getInt16(50) === 1;
  const total = loca.byteLength / (long ? 4 : 2) - 1;
  const [hhea, hmtx] = [of('hhea'), of('hmtx')];
  const pairs = hhea?.byteLength >= 36 ? hhea.getUint16(34) : 0;
  // Os leitores põem a letra no recuo da hmtx, e não onde os pontos dela dizem. O que falta no fim da tabela vale zero.
  const bearing = (gid) => {
    const at = gid < pairs ? gid * 4 + 2 : pairs * 4 + (gid - pairs) * 2;
    return at + 2 <= hmtx.byteLength ? hmtx.getInt16(at) : 0;
  };
  // Quanto a letra anda. A composta pode seguir o recuo de uma das partes dela (USE_MY_METRICS): a última marcada.
  const shiftOf = (gid, depth = 0) => {
    const from = place(gid);
    let metrics = -1;
    for (let at = from + 10, flags = 0x20, parts = 0; glyf.getInt16(from) < 0 && flags & 0x20 && at + 4 <= glyf.byteLength && parts < 256; parts++) {
      flags = glyf.getUint16(at);
      const part = glyf.getUint16(at + 2);
      if (flags & 0x200 && part < total && place(part + 1) > place(part) && place(part) + 10 <= glyf.byteLength) metrics = part;
      at += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
    }
    return metrics >= 0 && depth < 8 ? shiftOf(metrics, depth + 1) : bearing(gid) - glyf.getInt16(from + 2);
  };
  const place = (gid) => (long ? loca.getUint32(gid * 4) : loca.getUint16(gid * 2) * 2);
  let names = null;
  return {
    trueType: true, maps, count: total,
    limits: [36, 38, 40, 42].map((at) => head.getInt16(at) / em),
    box(gid) {
      if (!(gid >= 0 && gid < total)) return undefined;
      const [from, to] = [place(gid), place(gid + 1)];
      if (to <= from) return null;
      if (from + 10 > glyf.byteLength) return undefined;
      if (!glyf.getInt16(from)) return null;
      if (!hmtx) return undefined; // cada leitor põe num lugar
      const shift = shiftOf(gid);
      return [2, 4, 6, 8].map((at, i) => (glyf.getInt16(from + at) + (i % 2 ? 0 : shift)) / em);
    },
    byName(name) { return (names ??= readPost(of('post'))).get(name); },
    byCid: (cid) => cid,
  };
}

// As tabelas de caracteres: cada uma, uma função de código para letra.
function readMaps(cmap) {
  const out = [];
  if (!cmap) return out;
  const count = Math.min(cmap.getUint16(2), 50);
  for (let i = 0; i < count; i++) {
    const at = cmap.getUint32(4 + i * 8 + 4);
    const u16 = (k) => (at + k + 2 <= cmap.byteLength ? cmap.getUint16(at + k) : 0);
    const u32 = (k) => (at + k + 4 <= cmap.byteLength ? cmap.getUint32(at + k) : 0);
    const format = u16(0);
    if (format === 0) out.push((code) => (code < 256 && at + 6 + code < cmap.byteLength ? cmap.getUint8(at + 6 + code) : 0));
    else if (format === 6) out.push((code) => (code >= u16(6) && code < u16(6) + u16(8) ? u16(10 + (code - u16(6)) * 2) : 0));
    else if (format === 4) {
      const parts = u16(6) / 2;
      out.push((code) => {
        for (let k = 0; k < parts; k++) {
          if (u16(14 + k * 2) < code) continue;
          const start = u16(16 + (parts + k) * 2);
          if (start > code) return 0;
          const delta = u16(16 + (parts * 2 + k) * 2);
          const where = 16 + (parts * 3 + k) * 2;
          const jump = u16(where);
          if (!jump) return (code + delta) & 0xffff;
          const gid = u16(where + jump + (code - start) * 2);
          return gid ? (gid + delta) & 0xffff : 0;
        }
        return 0;
      });
    } else if (format === 12) {
      const parts = Math.min(u32(12), 100000);
      out.push((code) => {
        for (let k = 0; k < parts; k++) if (code <= u32(20 + k * 12)) return code >= u32(16 + k * 12) ? u32(24 + k * 12) + code - u32(16 + k * 12) : 0;
        return 0;
      });
    }
  }
  return out;
}

// Os nomes que não são os do Mac, na tabela post.
function readPost(post) {
  const names = new Map();
  if (!post || post.byteLength < 34 || post.getUint32(0) !== 0x20000) return names;
  const count = post.getUint16(32);
  const list = [];
  for (let at = 34 + count * 2; at < post.byteLength;) {
    const size = post.getUint8(at);
    list.push(latin1(new Uint8Array(post.buffer, post.byteOffset + at + 1, Math.min(size, post.byteLength - at - 1))));
    at += size + 1;
  }
  for (let gid = 0; gid < count && 36 + gid * 2 <= post.byteLength; gid++) {
    const name = list[post.getUint16(34 + gid * 2) - 258];
    if (name !== undefined && !names.has(name)) names.set(name, gid);
  }
  return names;
}

// ---------- CFF ----------

function readCff(data) {
  const u16 = (at) => (data[at] << 8) | data[at + 1];
  const index = (from) => {
    const count = u16(from);
    if (!(count > 0)) return { items: [], end: from + 2 };
    const size = data[from + 2];
    const offset = (i) => { let value = 0; for (let k = 0; k < size; k++) value = value * 256 + data[from + 3 + i * size + k]; return value; };
    const base = from + 2 + (count + 1) * size;
    if (!(size >= 1 && size <= 4) || base > data.length) throw new Bad('CFF cortada');
    return { items: Array.from({ length: count }, (_, i) => data.subarray(base + offset(i), base + offset(i + 1))), end: base + offset(count) };
  };
  const dict = (bytes) => {
    const out = new Map();
    let list = [];
    for (let i = 0; i < bytes.length;) {
      const b = bytes[i++];
      if (b <= 21) { out.set(b === 12 ? 1200 + bytes[i++] : b, list); list = []; } else if (b === 28) { list.push(((bytes[i] << 8) | bytes[i + 1]) << 16 >> 16); i += 2; } else if (b === 29) {
        list.push((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]);
        i += 4;
      } else if (b === 30) {
        let text = '';
        for (let end = false; !end && i < bytes.length; i++) for (const n of [bytes[i] >> 4, bytes[i] & 15]) { if (n === 15) { end = true; break; } text += '0123456789.EE -'[n] + (n === 12 ? '-' : ''); }
        list.push(Number(text.replace(' ', '')) || 0);
      } else if (b >= 32 && b <= 246) list.push(b - 139);
      else if (b >= 247 && b <= 250) list.push((b - 247) * 256 + bytes[i++] + 108);
      else if (b >= 251 && b <= 254) list.push(-(b - 251) * 256 - bytes[i++] - 108);
    }
    return out;
  };
  const tops = index(index(data[2]).end);
  const strings = index(tops.end);
  const globals = index(strings.end).items;
  const top = dict(tops.items[0] ?? new Uint8Array());
  const letters = index(top.get(17)?.[0] ?? data.length).items;
  if (!letters.length) throw new Bad('CFF sem letras');
  const isCid = top.has(1230);
  const local = (from) => {
    const [size, at] = from.get(18) ?? [0, 0];
    const own = dict(data.subarray(at, at + size));
    return own.has(19) ? index(at + own.get(19)[0]).items : [];
  };
  // Na CID, cada grupo de letras tem as próprias rotinas e a própria medida.
  const parts = (isCid ? index(top.get(1236)[0]).items.map(dict) : [top]).map((from) => ({ subrs: local(from), matrix: from.get(1207) }));
  const groupOf = isCid ? readSelect(data, top.get(1237)[0], letters.length) : () => 0;

  const charset = [0]; // letra → nome (SID) ou CID
  const at = top.get(15)?.[0] ?? 0;
  if (at > 2) {
    const format = data[at];
    for (let i = at + 1; charset.length < letters.length;) {
      if (i + 1 >= data.length) throw new Bad('CFF sem os nomes');
      const first = u16(i);
      i += 2;
      const left = format === 0 ? 0 : format === 1 ? data[i++] : u16((i += 2) - 2);
      for (let k = 0; k <= left && charset.length < letters.length; k++) charset.push(first + k);
    }
  } else for (let i = 1; i < letters.length; i++) charset.push(at ? -1 : i);
  const nameOf = (sid) => (sid < 391 ? SID[sid] : strings.items[sid - 391] && latin1(strings.items[sid - 391]));
  const byCharset = new Map();
  charset.forEach((id, gid) => { const key = isCid ? id : nameOf(id); if (key !== undefined && !byCharset.has(key)) byCharset.set(key, gid); });

  const codes = new Map();
  const encoding = top.get(16)?.[0] ?? 0;
  if (encoding > 1) {
    const format = data[encoding] & 127;
    const count = data[encoding + 1];
    let gid = 1;
    let i = encoding + 2;
    for (let k = 0; k < count; k++) {
      if (format === 0) codes.set(data[i++], gid++);
      else { for (let n = 0; n <= data[i + 1]; n++) codes.set(data[i] + n, gid++); i += 2; }
    }
    if (data[encoding] & 128) for (let k = data[i++]; k > 0; k--, i += 3) codes.set(data[i], byCharset.get(nameOf(u16(i + 1))));
  } else if (!encoding) for (const [code, name] of STANDARD_ENCODING) codes.set(code, byCharset.get(name));

  const known = new Map();
  const box = (gid, depth = 0) => {
    if (!letters[gid]) return undefined;
    if (!known.has(gid)) {
      known.set(gid, undefined);
      const part = parts[groupOf(gid)] ?? parts[0];
      const pen = new Pen();
      const joined = drawType2(letters[gid], pen, globals, part.subrs);
      if (joined && depth < 2) {
        const [dx, dy, base, accent] = joined;
        for (const [code, x, y] of [[base, 0, 0], [accent, dx, dy]]) {
          const other = box(byCharset.get(STANDARD_ENCODING.get(code)), depth + 1);
          if (other) { pen.put(other[4][0] + x, other[4][1] + y); pen.put(other[4][2] + x, other[4][3] + y); }
        }
      }
      known.set(gid, scaled(pen.box, isCid && top.has(1207) && part.matrix ? combine(part.matrix, top.get(1207)) : part.matrix ?? top.get(1207)));
    }
    return known.get(gid);
  };
  const limits = top.get(5)?.length === 4 ? scaled(top.get(5), top.get(1207)) : null;
  return {
    box, limits, isCid, count: letters.length, maps: [], byName: (name) => (isCid ? undefined : byCharset.get(name)),
    byCid: (cid) => (isCid ? byCharset.get(cid) : cid), byCode: isCid ? undefined : (code) => codes.get(code),
  };
}

const combine = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];

// Da medida da fonte para o tamanho da letra; o quinto item guarda a caixa original, para as letras compostas.
function scaled(box, matrix) {
  if (box[0] > box[2]) return null;
  const [a, b, c, d, e, f] = matrix?.length === 6 && matrix.some(Boolean) ? matrix : [0.001, 0, 0, 0.001, 0, 0];
  const xs = [box[0], box[2]].flatMap((x) => [box[1], box[3]].map((y) => a * x + c * y + e));
  const ys = [box[0], box[2]].flatMap((x) => [box[1], box[3]].map((y) => b * x + d * y + f));
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), box];
}

function readSelect(data, at, count) {
  if (data[at] === 0) return (gid) => data[at + 1 + gid];
  if (data[at] !== 3) throw new Bad('CFF com grupos desconhecidos');
  const groups = new Uint8Array(count);
  const ranges = (data[at + 1] << 8) | data[at + 2];
  for (let i = 0; i < ranges; i++) {
    const k = at + 3 + i * 3;
    groups.fill(data[k + 2], (data[k] << 8) | data[k + 1], (data[k + 3] << 8) | data[k + 4]);
  }
  return (gid) => groups[gid];
}

// Desenha uma letra da CFF (Adobe TN 5177). Devolve [dx, dy, base, acento] quando ela junta duas outras.
function drawType2(code, pen, globals, locals) {
  const stack = [];
  let hints = 0;
  let joined = null;
  const bias = (list) => (list.length < 1240 ? 107 : list.length < 33900 ? 1131 : 32768);
  const lines = (horizontal) => { let h = horizontal; for (const v of stack) { pen.line(h ? v : 0, h ? 0 : v); h = !h; } };
  // Curvas que começam e terminam retas, alternando o lado.
  const turns = (horizontal) => {
    let h = horizontal;
    let i = 0;
    for (; i + 4 <= stack.length; i += 4, h = !h) {
      const extra = stack.length - i === 5 ? stack[i + 4] : 0;
      const [a, b, c, d] = stack.slice(i, i + 4);
      if (h) pen.curve(a, 0, b, c, extra, d); else pen.curve(0, a, b, c, d, extra);
    }
  };
  const run = (bytes, depth) => {
    if (depth > 12) throw new Bad('letra aninhada demais');
    for (let i = 0; i < bytes.length;) {
      pen.step();
      const b = bytes[i++];
      if (b === 28) { stack.push(((bytes[i] << 8) | bytes[i + 1]) << 16 >> 16); i += 2; continue; }
      if (b >= 32) {
        if (b <= 246) stack.push(b - 139);
        else if (b <= 250) stack.push((b - 247) * 256 + bytes[i++] + 108);
        else if (b <= 254) stack.push(-(b - 251) * 256 - bytes[i++] - 108);
        else { stack.push(((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) / 65536); i += 4; }
        if (stack.length > 600) throw new Bad('letra quebrada');
        continue;
      }
      if (b === 10 || b === 29) {
        const list = b === 10 ? locals : globals;
        const next = list[stack.pop() + bias(list)];
        if (!next) throw new Bad('rotina que falta');
        if (run(next, depth + 1)) return true;
        continue;
      }
      if (b === 11) return false;
      const n = stack.length;
      switch (b) {
        case 1: case 3: case 18: case 23: hints += n >> 1; break;
        case 19: case 20: hints += n >> 1; i += (hints + 7) >> 3; break;
        case 21: pen.move(stack[n - 2] ?? 0, stack[n - 1] ?? 0); break;
        case 22: pen.move(stack[n - 1] ?? 0, 0); break;
        case 4: pen.move(0, stack[n - 1] ?? 0); break;
        case 5: for (let k = 0; k + 2 <= n; k += 2) pen.line(stack[k], stack[k + 1]); break;
        case 6: lines(true); break;
        case 7: lines(false); break;
        case 8: for (let k = 0; k + 6 <= n; k += 6) pen.curve(...stack.slice(k, k + 6)); break;
        case 24: { let k = 0; for (; k + 8 <= n; k += 6) pen.curve(...stack.slice(k, k + 6)); pen.line(stack[k], stack[k + 1]); break; }
        case 25: { let k = 0; for (; k + 8 <= n; k += 2) pen.line(stack[k], stack[k + 1]); pen.curve(...stack.slice(k, k + 6)); break; }
        case 26: { let k = n & 1; let x = k ? stack[0] : 0; for (; k + 4 <= n; k += 4, x = 0) pen.curve(x, stack[k], stack[k + 1], stack[k + 2], 0, stack[k + 3]); break; }
        case 27: { let k = n & 1; let y = k ? stack[0] : 0; for (; k + 4 <= n; k += 4, y = 0) pen.curve(stack[k], y, stack[k + 1], stack[k + 2], stack[k + 3], 0); break; }
        case 30: turns(false); break;
        case 31: turns(true); break;
        case 14: if (n >= 4) joined = stack.slice(-4); return true;
        case 12: {
          const s = stack;
          const e = bytes[i++];
          if (e === 34) { pen.curve(s[0], 0, s[1], s[2], s[3], 0); pen.curve(s[4], 0, s[5], -s[2], s[6], 0); } else if (e === 35) { pen.curve(...s.slice(0, 6)); pen.curve(...s.slice(6, 12)); } else if (e === 36) {
            pen.curve(s[0], s[1], s[2], s[3], s[4], 0);
            pen.curve(s[5], 0, s[6], s[7], s[8], -(s[1] + s[3] + s[7]));
          } else if (e === 37) {
            const [dx, dy] = [s[0] + s[2] + s[4] + s[6] + s[8], s[1] + s[3] + s[5] + s[7] + s[9]];
            pen.curve(...s.slice(0, 6));
            if (Math.abs(dx) > Math.abs(dy)) pen.curve(...s.slice(6, 10), s[10], -dy); else pen.curve(...s.slice(6, 10), -dx, s[10]);
          } else throw new Bad('conta dentro da letra');
          break;
        }
        default: throw new Bad('comando desconhecido na letra');
      }
      stack.length = 0;
    }
    return false;
  };
  run(code, 0);
  return joined;
}

// ---------- Type 1 ----------

function decrypt(bytes, key, skip) {
  const out = new Uint8Array(bytes.length);
  let r = key;
  for (let i = 0; i < bytes.length; i++) {
    out[i] = bytes[i] ^ (r >> 8);
    r = ((bytes[i] + r) * 52845 + 22719) & 0xffff;
  }
  return out.subarray(skip);
}

function readType1(file) {
  // Os pedaços do formato .pfb: 80, tipo, tamanho em 4 bytes, dados.
  const pieces = [];
  for (let i = 0; file[i] === 0x80 && file[i + 1] < 3;) {
    const size = file[i + 2] + file[i + 3] * 256 + file[i + 4] * 65536;
    pieces.push(...file.subarray(i + 6, i + 6 + size));
    i += 6 + size;
  }
  const data = pieces.length ? Uint8Array.from(pieces) : file;
  const text = latin1(data);
  let from = text.indexOf('eexec');
  if (from < 0) throw new Bad('Type 1 sem letras');
  const clear = text.slice(0, from);
  from += 5;
  while ([9, 10, 13, 32].includes(data[from])) from++;
  let secret = data.subarray(from);
  if (/^[0-9a-fA-F\s]{8}/.test(text.slice(from, from + 8))) {
    const hex = text.slice(from).replace(/[^0-9a-fA-F]/g, '');
    secret = Uint8Array.from({ length: hex.length >> 1 }, (_, i) => parseInt(hex.substr(i * 2, 2), 16));
  }
  const body = decrypt(secret, 55665, 4);
  const inner = latin1(body);
  const lead = Number(/\/lenIV\s+(-?\d+)/.exec(inner)?.[1] ?? 4);
  const open = (at, size) => (lead < 0 ? body.subarray(at, at + size) : decrypt(body.subarray(at, at + size), 4330, lead));
  const start = inner.indexOf('/CharStrings');
  if (start < 0) throw new Bad('Type 1 sem letras');
  const subrs = [];
  const eachSubr = /dup\s+(\d+)\s+(\d+)\s+\S+\s/y;
  let at = inner.indexOf('/Subrs');
  if (at >= 0 && at < start) {
    at = inner.indexOf('dup', at);
    for (;;) {
      eachSubr.lastIndex = at;
      const found = at >= 0 && at < start ? eachSubr.exec(inner) : null;
      if (!found) break;
      const size = Number(found[2]);
      if (Number(found[1]) < 65536) subrs[Number(found[1])] = open(eachSubr.lastIndex, size);
      at = inner.indexOf('dup', eachSubr.lastIndex + size);
    }
  }
  const letters = [];
  const names = new Map();
  const eachLetter = /\/(\S+)\s+(\d+)\s+\S+\s/y;
  for (at = inner.indexOf('/', start + 1); at >= 0;) {
    eachLetter.lastIndex = at;
    const found = eachLetter.exec(inner);
    if (!found) break;
    const size = Number(found[2]);
    names.set(found[1], letters.length);
    letters.push(open(eachLetter.lastIndex, size));
    at = inner.indexOf('/', eachLetter.lastIndex + size);
  }
  if (!letters.length) throw new Bad('Type 1 sem letras');
  const numbers = (key, count) => {
    const list = new RegExp(`/${key}\\s*[[{]([^\\]}]*)`).exec(clear)?.[1].trim().split(/\s+/).map(Number);
    return list?.length === count && list.every(Number.isFinite) ? list : null;
  };
  const matrix = numbers('FontMatrix', 6);
  const codes = new Map();
  if (/\/Encoding\s+StandardEncoding/.test(clear)) for (const [code, name] of STANDARD_ENCODING) codes.set(code, names.get(name));
  else for (const [, code, name] of clear.matchAll(/dup\s+(\d+)\s*\/(\S+)\s+put/g)) codes.set(Number(code), names.get(name));
  const known = new Map();
  const box = (gid, depth = 0) => {
    if (!letters[gid]) return undefined;
    if (!known.has(gid)) {
      known.set(gid, undefined);
      const pen = new Pen();
      const joined = drawType1(letters[gid], pen, subrs);
      if (joined && depth < 2) {
        for (const [code, x, y] of [[joined[2], 0, 0], [joined[3], joined[0], joined[1]]]) {
          const other = box(names.get(STANDARD_ENCODING.get(code)), depth + 1);
          if (other) { pen.put(other[4][0] + x, other[4][1] + y); pen.put(other[4][2] + x, other[4][3] + y); }
        }
      }
      known.set(gid, scaled(pen.box, matrix));
    }
    return known.get(gid);
  };
  const limits = numbers('FontBBox', 4);
  return { box, count: letters.length, limits: limits && scaled(limits, matrix), maps: [], byName: (name) => names.get(name), byCid: (cid) => cid, byCode: (code) => codes.get(code) };
}

// Desenha uma letra Type 1. Devolve [dx, dy, base, acento] quando ela junta duas outras.
function drawType1(code, pen, subrs) {
  const stack = [];
  const back = []; // o que as rotinas do PostScript devolvem
  let flex = -1; // dentro de uma curva suave: quantos pontos já vieram
  let side = 0;
  let joined = null;
  const move = (dx, dy) => {
    pen.move(dx, dy);
    if (flex >= 0 && flex++ > 0) pen.put(pen.x, pen.y); // o primeiro é só a referência
  };
  const run = (bytes, depth) => {
    if (depth > 12) throw new Bad('letra aninhada demais');
    for (let i = 0; i < bytes.length;) {
      pen.step();
      const b = bytes[i++];
      if (b >= 32) {
        if (b <= 246) stack.push(b - 139);
        else if (b <= 250) stack.push((b - 247) * 256 + bytes[i++] + 108);
        else if (b <= 254) stack.push(-(b - 251) * 256 - bytes[i++] - 108);
        else { stack.push((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]); i += 4; }
        if (stack.length > 600) throw new Bad('letra quebrada');
        continue;
      }
      const s = stack;
      switch (b) {
        case 13: pen.x = side = s[0] ?? 0; break;
        case 1: case 3: case 9: break;
        case 4: move(0, s.at(-1) ?? 0); break;
        case 21: move(s.at(-2) ?? 0, s.at(-1) ?? 0); break;
        case 22: move(s.at(-1) ?? 0, 0); break;
        case 5: pen.line(s[0], s[1]); break;
        case 6: pen.line(s[0], 0); break;
        case 7: pen.line(0, s[0]); break;
        case 8: pen.curve(...s.slice(0, 6)); break;
        case 30: pen.curve(0, s[0], s[1], s[2], s[3], 0); break;
        case 31: pen.curve(s[0], 0, s[1], s[2], 0, s[3]); break;
        case 10: {
          const next = subrs[s.pop()];
          if (!next) throw new Bad('rotina que falta');
          if (run(next, depth + 1)) return true;
          continue;
        }
        case 11: return false;
        case 14: return true;
        case 12: {
          const e = bytes[i++];
          if (e === 6) { joined = [s[1] + side - s[0], s[2], s[3], s[4]]; return true; }
          if (e === 7) { pen.x = side = s[0] ?? 0; pen.y = s[1] ?? 0; break; }
          if (e === 12) { const d = s.pop(); s.push(s.pop() / d); continue; }
          if (e === 16) {
            const which = s.pop();
            const args = s.splice(Math.max(0, s.length - 1 - s.at(-1)));
            args.pop();
            back.length = 0;
            if (which === 1) flex = 0;
            else if (which === 0) { flex = -1; back.push(args[2] ?? 0, args[1] ?? 0); } else if (which === 3) back.push(3);
            else if (which !== 2) back.push(...args.reverse());
            continue;
          }
          if (e === 17) { s.push(back.pop() ?? 0); continue; }
          if (e > 2 && e !== 33) throw new Bad('comando desconhecido na letra');
          break;
        }
        default: throw new Bad('comando desconhecido na letra');
      }
      stack.length = 0;
    }
    return false;
  };
  run(code, 0);
  return joined;
}

/**
 * Lê o programa de uma fonte.
 * @param {Uint8Array} data /FontFile, /FontFile2 ou /FontFile3, já descompactado
 * @returns {{box: (gid: number) => number[] | null | undefined, limits: number[] | null, byName: (name: string) => number | undefined,
 *   byCid: (cid: number) => number | undefined, byCode?: (code: number) => number | undefined, maps: Array<(code: number) => number>,
 *   trueType?: boolean} | null} box: a caixa da letra, em tamanhos de letra, a partir da posição dela; null: letra sem
 *   desenho; undefined: não dá para saber. limits: a caixa de todas, como a fonte diz. null: fonte que não dá para ler
 */
export function readFont(data) {
  let font;
  try {
    const kind = latin1(data.subarray(0, 4));
    if (kind.startsWith('%!') || data[0] === 0x80) font = readType1(data);
    else if (data[0] === 1 && data[1] < 4 && data[2] >= 4 && data[2] < 32) font = readCff(data);
    else if (['\0\x01\0\0', 'true', 'OTTO'].includes(kind)) font = readTrueType(data);
    else return null;
  } catch { return null; }
  const guard = (read) => read && ((value) => { try { return read(value); } catch { return undefined; } });
  return { ...font, box: guard((gid) => font.box(gid)?.slice(0, 4) ?? (font.box(gid) === null ? null : undefined)), maps: font.maps.map(guard), byName: guard(font.byName) };
}
