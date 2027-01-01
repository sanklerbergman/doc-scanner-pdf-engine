// Busca automática de dados para tarjar: CPF e CNPJ (com dígito verificador, inclusive o CNPJ alfanumérico),
// e-mail, telefone, CEP e número de cartão (com o dígito de Luhn). Os padrões são brasileiros.
// Só sugere: a pessoa confirma cada dado antes de virar tarja (app.js). Os dados achados só existem na memória e
// nunca vão para o console. Código puro, sem DOM.
import { t } from './i18n.js';

export const TYPE_LABELS = { cpf: 'CPF', cnpj: 'CNPJ', email: t('E-mail'), telefone: t('Telefone'), cep: 'CEP', cartao: t('Cartão'), site: t('E-mail ou site') };

// Prioridade quando dois achados se sobrepõem: fica o de cima (um CPF não vira também "telefone").
const PRIORITY = ['cpf', 'cnpj', 'cartao', 'email', 'cep', 'telefone'];

// Sem dígito, ponto, barra ou hífen colado antes; nem dígito (ou separador seguido de dígito) depois. Assim um
// número maior (processo, boleto, código de barras) não vira CPF por ter 11 dígitos no meio.
const BEFORE = String.raw`(?<![\p{L}\p{N}.\/-])`;
const AFTER = String.raw`(?![\p{L}\p{N}]|[.\/-]\p{N})`;

const PATTERNS = {
  cpf: new RegExp(`${BEFORE}\\d{3}\\.?\\d{3}\\.?\\d{3}-?\\d{2}${AFTER}`, 'gu'),
  // CNPJ numérico (com ou sem pontuação) e alfanumérico (só com a pontuação, para não pegar palavras soltas).
  cnpj: new RegExp(`${BEFORE}(?:\\d{2}\\.?\\d{3}\\.?\\d{3}\\/?\\d{4}-?\\d{2}|[0-9A-Z]{2}\\.[0-9A-Z]{3}\\.[0-9A-Z]{3}\\/[0-9A-Z]{4}-\\d{2})${AFTER}`, 'gu'),
  email: /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}(?![\p{L}\p{N}])/gu,
  // Telefone: com DDD entre parênteses, com +55, com DDD e celular com hífen, ou só o número com hífen.
  telefone: new RegExp(`${BEFORE}(?:(?:\\+55\\s?)?\\(\\d{2}\\)\\s?9?\\d{4}[\\s-]?\\d{4}|\\+55\\s?\\d{2}\\s?9?\\d{4}[\\s-]?\\d{4}|\\d{2}\\s9\\d{4}-\\d{4}|9\\d{4}-\\d{4}|[2-5]\\d{3}-\\d{4})${AFTER}`, 'gu'),
  cep: new RegExp(`(?:${BEFORE}(?:\\d{5}-\\d{3}|\\d{2}\\.\\d{3}-\\d{3})|(?<=\\bCEP:?\\s{0,3})\\d{8})${AFTER}`, 'gu'),
  // Cartão: 4 grupos de 4 (com espaço ou hífen) ou de 13 a 19 dígitos seguidos, começando como as bandeiras.
  cartao: new RegExp(`${BEFORE}(?:[2-6]\\d{3}([ -])\\d{4}\\1\\d{4}\\1\\d{1,7}|[2-6]\\d{12,18})${AFTER}`, 'gu'),
};

const digits = (text) => text.replace(/\D/g, '');

export function validCpf(text) {
  const d = digits(text);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  for (const size of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < size; i++) sum += Number(d[i]) * (size + 1 - i);
    const check = ((sum * 10) % 11) % 10;
    if (check !== Number(d[size])) return false;
  }
  return true;
}

// CNPJ numérico e alfanumérico (Receita Federal, a partir de 2026): cada caractere vale o código ASCII menos 48
// (os dígitos continuam valendo 0 a 9), com os pesos de sempre. Os dois dígitos verificadores são numéricos.
export function validCnpj(text) {
  const c = text.toUpperCase().replace(/[.\/-]/g, '');
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(.)\1{13}$/.test(c)) return false;
  const value = (char) => char.charCodeAt(0) - 48;
  const check = (size) => {
    const weights = size === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = weights.reduce((total, weight, i) => total + value(c[i]) * weight, 0);
    return sum % 11 < 2 ? 0 : 11 - (sum % 11);
  };
  return check(12) === Number(c[12]) && check(13) === Number(c[13]);
}

export function validLuhn(text) {
  const d = digits(text);
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    sum += n;
  }
  return sum % 10 === 0;
}

// DDD válido: dois dígitos de 1 a 9 (não existe DDD com zero).
const validPhone = (text) => {
  const ddd = text.match(/\((\d{2})\)|\+55\s?(\d{2})|^(\d{2})\s/);
  const code = ddd && (ddd[1] ?? ddd[2] ?? ddd[3]);
  return !code || /^[1-9]{2}$/.test(code);
};

const VALIDATE = { cpf: validCpf, cnpj: validCnpj, cartao: validLuhn, telefone: validPhone };

/**
 * Dados num texto.
 * @param {string} text
 * @returns {Array<{type: string, start: number, end: number, value: string}>} em ordem, sem sobreposição
 */
export function findSensitive(text) {
  const plain = text.replace(/[   ]/g, ' '); // espaços especiais viram espaço (mesmo tamanho)
  const found = [];
  for (const type of PRIORITY) {
    for (const match of plain.matchAll(PATTERNS[type])) {
      const value = match[0];
      if (VALIDATE[type] && !VALIDATE[type](value)) continue;
      const start = match.index;
      const end = start + value.length;
      if (found.some((other) => start < other.end && other.start < end)) continue; // um de prioridade maior já pegou
      found.push({ type, start, end, value: text.slice(start, end) });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

// ---------- E-mail no texto lido por OCR ----------
// O OCR costuma ler o "@" como outra coisa ("G", "Q", "&", "(D", "O"...) e às vezes parte o endereço ali. Por isso, no texto
// dele, vale a palavra que termina como endereço da internet, com ou sem o "@". O fim é todo minúsculo ou todo maiúsculo:
// "casa.Com" é o fim de uma frase colado na outra.
const NET_END = /[\p{L}\p{N}]\.((?:com|net|org|gov|edu|mil|info|biz|app|online|co(?=\.))(?:\.\p{L}{2})?|br|pt)$/iu;
const endsAsAddress = (text) => {
  const end = NET_END.exec(text)?.[1];
  return !!end && (end === end.toLowerCase() || end === end.toUpperCase());
};

// O texto sem os sinais do fim (o ponto final, o parêntese de fora). Num laço, e não numa expressão regular: com ela, uma
// fila longa de sinais levaria um tempo que cresce com o quadrado do tamanho.
function trimEnd(text) {
  let end = text.length;
  while (end) {
    const size = end > 1 && /[\uDC00-\uDFFF]/.test(text[end - 1]) && /[\uD800-\uDBFF]/.test(text[end - 2]) ? 2 : 1;
    if (/[\p{L}\p{N}]/u.test(text.slice(end - size, end))) break;
    end -= size;
  }
  return text.slice(0, end);
}

// Um e-mail com o "@" lido, com o nome antes dele.
const EMAIL = new RegExp(PATTERNS.email.source, 'u');
// Uma palavra que começa como site, ou tem um site dentro.
const SITE = /(?:^|[^\p{L}\p{N}.])(?:w{2,4}[.,]|http)/iu;
// O começo de um site partido pela leitura ("http://" e "exemplo.com", "www." e "exemplo.com.br").
const SITE_START = /(?:^|[^\p{L}\p{N}])(?:https?:?\/*|w{2,4}[.,])$/iu;

// O "@" mal lido no começo de uma palavra (ou sozinho) e no fim dela.
const SIGN_FIRST = /^(?:[(\p{Lu}]?[@&©®]|\([DOPQB](?=[\p{L}\p{N}]|$)|Q(?=\p{Ll}|$))/u;
const SIGN_LAST = /(?:^|[\p{L}\p{N}(])[@&©®]$|(?:^|[\p{L}\p{N}])\([DOPQB]$|(?:^|\p{Ll})Q$/u;

// Duas palavras vizinhas são o mesmo endereço, partido pela leitura. gap: o vão entre elas, em alturas de letra (o espaço
// comum mede de 0,28 a 0,6).
function sameAddress(before, after, gap) {
  if (gap >= 1) return false;
  // Juntos, "http://" e o resto começam como site e ficam de fora.
  if (SITE_START.test(before) && /^[:/.]*[\p{L}\p{N}]/u.test(after)) return true;
  // A palavra que já termina como endereço só se junta à seguinte para completar o fim dele (".com" e ".br").
  if (endsAsAddress(trimEnd(before)) && !(/^\.?\p{L}{2,6}(?:\.\p{L}{2})?$/u.test(trimEnd(after)) && endsAsAddress(trimEnd(before + after)))) return false;
  // A que já traz um e-mail com o "@" só cresce para a esquerda com prova de que a leitura a partiu: ponto, "_" ou hífen no
  // fim da anterior, com um vão menor que o espaço comum.
  if (EMAIL.test(after)) return gap < 0.27 && /[\p{L}\p{N}][._-]$/u.test(before);
  if (SIGN_FIRST.test(after) && /[\p{L}\p{N}]$/u.test(before)) return true;
  if (SIGN_LAST.test(before) && /^[\p{L}\p{N}]/u.test(after)) return true;
  if (/^\.\p{L}/u.test(after) && endsAsAddress(`x${after}`)) return true;
  // O "@" lido como uma maiúscula colada no nome ("amarildoG" e "exemplo.com"), e o endereço partido depois do ponto.
  if (/\p{Ll}\p{Lu}$/u.test(before) && /^[\p{Ll}\p{N}]/u.test(after) && endsAsAddress(trimEnd(after))) return true;
  // ("anaGexemplo." e "com"). Aqui, só com sinal de "@" lido antes: "etc. com" e "casa. com" são texto comum.
  if (/(?:[@&©®]|[\p{Ll}\p{N}](?:\p{Lu}|\())[^@]*\.$/u.test(before) && /^\p{Ll}{2,6}(?:\.\p{Ll}{2})?$/u.test(trimEnd(after)) && endsAsAddress(trimEnd(before + after))) return true;
  return gap < 0.27 && (/[\p{L}\p{N}][._,-]$/u.test(before) || /^[._-][\p{L}\p{N}]/u.test(after));
}

/**
 * Endereços num texto lido por OCR: as palavras que terminam como endereço da internet, menos as que começam como site
 * ("www." ou "http").
 * @param {string} text
 * @returns {Array<{start: number, end: number}>}
 */
export function findAddresses(text) {
  const found = [];
  const add = (raw, index) => {
    const address = addressIn(raw);
    if (address) found.push({ start: index + address.start, end: index + address.end });
  };
  for (const { 0: raw, index } of text.matchAll(/[^\s;<>"]+/g)) {
    // A vírgula logo depois de um endereço o termina: dois endereços separados por vírgula são dois. (Só o fim da palavra
    // decide, para o tempo crescer em linha reta.)
    let from = 0;
    // A barra e os dois-pontos só separam dois endereços: "exemplo.com/ajuda" e "www.exemplo.com/outro.com" são um site.
    const last = endsAsAddress(trimEnd(raw)) && !SITE.test(raw);
    for (const { 0: sign, index: comma } of raw.matchAll(/[,/:]/g)) {
      if (comma > from && (sign === ',' || last) && endsAsAddress(raw.slice(Math.max(from, comma - 16), comma))) {
        add(raw.slice(from, comma), index + from);
        from = comma + 1;
      }
    }
    add(raw.slice(from), index + from);
  }
  return found;
}

// Onde fica o endereço numa palavra, sem "E-mail:" nem os sinais de fora; null se ela não termina como endereço ou começa
// como site.
function addressIn(raw) {
  const word = trimEnd(raw);
  if (!endsAsAddress(word) || SITE.test(word)) return null;
  const start = word.match(/^(?:.*[:/])?[^\p{L}\p{N}]*/u)[0].length; // "E-mail:" e o parêntese de fora
  return /\p{L}/u.test(word.slice(start).replace(NET_END, '')) ? { start, end: word.length } : null;
}

/**
 * Acha os dados no texto de uma página e devolve a área de cada um, para virar tarja.
 * @param {Array<{str: string, xs: number[], y0: number, y1: number, line?: number, loose?: boolean}>} pieces trechos de texto, com a
 *   posição de cada caractere na ordem da leitura (xs: str.length + 1 valores, de 0 a 1) e a altura da linha (de 0 a 1).
 *   line: a linha do trecho, quando quem chama já sabe (as palavras do OCR); sem ela, a linha sai da altura. loose: a
 *   área de um dado dele é o trecho todo
 * @param {{width: number, height: number}} size tamanho da página (qualquer unidade), para medir os espaços
 * @param {{ocr?: boolean}} [options] ocr: o texto foi lido por OCR, e o endereço sem o "@" também vale (tipo site)
 * @returns {Array<{type: string, value: string, rect: {x0: number, y0: number, x1: number, y1: number}}>}
 */
export function findInPieces(pieces, size, options = {}) {
  const back = (piece) => piece.xs.at(-1) < piece.xs[0];
  const turn = ({ y0, y1, ...rest }) => ({ ...rest, y0: 1 - y1, y1: 1 - y0 });
  return [
    ...findInLines(pieces.filter((piece) => !back(piece)), size, options),
    ...findInLines(pieces.filter(back).map((piece) => turn({ ...piece, xs: piece.xs.map((x) => 1 - x) })), size, options)
      .map((found) => ({ ...found, rect: turn({ ...found.rect, x0: 1 - found.rect.x1, x1: 1 - found.rect.x0 }) })),
  ];
}

// Os trechos de um sentido só, com xs crescente.
function findInLines(pieces, { width, height }, { ocr = false }) {
  const lines = [];
  const sorted = pieces.filter((piece) => piece.str).sort((a, b) => (a.y0 + a.y1) - (b.y0 + b.y1) || a.xs[0] - b.xs[0]);
  for (const piece of sorted) {
    const middle = (piece.y0 + piece.y1) / 2;
    // Na página um pouco torta (2°), as palavras da mesma linha descem ao longo dela e não se encontram pela altura:
    // aí vale a linha que o OCR leu.
    const line = piece.line !== undefined
      ? lines.find((item) => item.id === piece.line)
      : lines.find((item) => item.id === undefined && middle > item.y0 && middle < item.y1);
    if (line) {
      line.pieces.push(piece);
      line.y0 = Math.min(line.y0, piece.y0);
      line.y1 = Math.max(line.y1, piece.y1);
    } else {
      lines.push({ id: piece.line, y0: piece.y0, y1: piece.y1, pieces: [piece] });
    }
  }
  const out = [];
  for (const line of lines) {
    line.pieces.sort((a, b) => a.xs[0] - b.xs[0]);
    const cells = new Map(line.pieces.map((piece) => [piece, Array.from({ length: piece.str.length }, (_, i) => ({ piece, i }))]));
    // Texto da linha, com um espaço entre trechos afastados; map: de cada caractere para o trecho e a posição. joins: quando
    // dois trechos afastados continuam juntos, pela palavra lida até ali (os trechos já juntos), pelo trecho seguinte, pelo vão e
    // pelo trecho anterior.
    const read = (joins, apart = true) => {
      let text = '';
      const map = [];
      let previous = null;
      let word = '';
      for (const piece of line.pieces) {
        if (previous) {
          const gap = (piece.xs[0] - previous.xs[previous.xs.length - 1]) * width;
          // Na linha do OCR, a altura é a das duas palavras: a da linha torta inteira vai além da altura das letras.
          const lineHeight = (line.id === undefined ? line.y1 - line.y0 : Math.max(piece.y1 - piece.y0, previous.y1 - previous.y0)) * height;
          if ((gap > lineHeight * 0.2 || (previous.loose && (apart || /[a-z\d]$/.test(word) && /^\p{Lu}/u.test(piece.str)))) && !joins(word.slice(-64), piece.str, gap / lineHeight, previous.str) && !/\s$/.test(text) && !/^\s/.test(piece.str)) {
            text += ' ';
            map.push(null);
            word = '';
          }
        }
        word = /\s/.test(piece.str) ? piece.str.split(/\s/).at(-1) : word + piece.str;
        text += piece.str;
        map.push(...cells.get(piece));
        previous = piece;
      }
      return { text, map };
    };
    // O OCR às vezes parte um número na pontuação ("123.456" e ".789-09"), com um vão entre as palavras: perto assim, número e
    // pontuação continuam juntos, sem espaço.
    const near = (word, after, gap, before) => gap < 1.5 && (/\d$/.test(before) && /^[.\/-]\d/.test(after) || /\d[.\/-]$/.test(before) && /^\d/.test(after));
    const plain = read(near);
    const search = ({ text, map }) => findSensitive(text).map(({ type, start, end, value }) => ({ type, value, at: map.slice(start, end).filter(Boolean) }));
    let results = search(plain);
    if (line.pieces.some((piece) => piece.loose)) results = withJoined(results, search(read(near, false)), plain.map);
    if (ocr) results = withAddresses(results, read(sameAddress), plain.map);
    for (const { type, value, at } of results) {
      let rect = null;
      for (const { piece, i } of at) {
        const box = { x0: piece.xs[piece.loose ? 0 : i], x1: piece.loose ? piece.xs.at(-1) : piece.xs[i + 1], y0: piece.y0, y1: piece.y1 };
        rect = rect ? { x0: Math.min(rect.x0, box.x0), y0: Math.min(rect.y0, box.y0), x1: Math.max(rect.x1, box.x1), y1: Math.max(rect.y1, box.y1) } : box;
      }
      if (rect) out.push({ type, value, rect });
    }
  }
  return out;
}

// Os dados de uma linha com os que só aparecem com os trechos juntos (joined). O dado que um deles contém inteiro dá lugar a ele.
function withJoined(results, joined, order) {
  const added = joined.filter(({ at }) => at.some(({ piece }) => piece !== at[0].piece)
    && !results.some((found) => at.every((cell) => found.at.includes(cell))));
  if (!added.length) return results;
  const kept = results.filter(({ at }) => !added.some((found) => at.every((cell) => found.at.includes(cell))));
  return [...kept, ...added].sort((a, b) => order.indexOf(a.at[0]) - order.indexOf(b.at[0]));
}

// Os dados de uma linha do OCR com os endereços dela. O e-mail com "@" fica como está, a não ser que a leitura o tenha partido
// e só um pedaço dele tenha sido achado: aí vale o endereço inteiro.
function withAddresses(results, { text, map }, order) {
  const added = [];
  let kept = results;
  // As letras de outro dado achado (CPF, CNPJ, telefone, CEP, cartão) não entram no endereço: ele começa depois delas.
  const taken = new Set(results.filter(({ type }) => type !== 'email').flatMap(({ at }) => at));
  for (let { start, end } of findAddresses(text)) {
    let cut = end;
    while (cut > start && !taken.has(map[cut - 1])) cut--;
    if (cut > start) {
      const rest = addressIn(text.slice(cut, end));
      if (!rest) continue;
      start = cut + rest.start;
    }
    const at = map.slice(start, end);
    const inside = kept.filter(({ type, at: cells }) => type === 'email' && cells.some((cell) => at.includes(cell)));
    if (inside.length && at.every(({ piece }) => piece === at[0].piece)) continue;
    if (inside.some(({ at: cells }) => at.every((cell) => cells.includes(cell)))) continue;
    kept = kept.filter((found) => !inside.includes(found));
    const all = [...new Set([...inside.flatMap(({ at: cells }) => cells), ...at])].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    added.push({ type: inside.length ? 'email' : 'site', value: all.map(({ piece, i }) => piece.str[i]).join(''), at: all });
  }
  return added.length ? [...kept, ...added].sort((a, b) => order.indexOf(a.at[0]) - order.indexOf(b.at[0])) : results;
}

/**
 * Margem em volta da área achada, para cobrir a borda das letras (a posição de cada letra é estimada no PDF e na
 * foto). pad: em proporção da altura da linha.
 */
export function padRect({ x0, y0, x1, y1 }, { width, height }, pad = 0.15) {
  const extra = (y1 - y0) * pad;
  const extraX = (extra * height) / width;
  const clamp = (v) => Math.min(1, Math.max(0, v));
  return { x0: clamp(x0 - extraX), y0: clamp(y0 - extra), x1: clamp(x1 + extraX), y1: clamp(y1 + extra) };
}
