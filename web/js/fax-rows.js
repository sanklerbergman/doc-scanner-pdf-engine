// Onde terminam, nos dados de um fax (CCITT, ITU T.4 e T.6), as linhas que a imagem mostra (#59). Os leitores param na
// linha /Height; o que vem depois não aparece em lugar nenhum e não pode ir para o PDF novo. Só anda pelos códigos:
// não monta a imagem.

const list = (text) => text.trim().split(/[\s,]+/);
const WHITE = list(`00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000 000011 110100 110101 101010 101011 0100111 0001100 0001000
0010111 0000011 0000100 0101000 0101011 0010011 0100100 0011000 00000010 00000011 00011010 00011011 00010010 00010011 00010100 00010101 00010110 00010111
00101000 00101001 00101010 00101011 00101100 00101101 00000100 00000101 00001010 00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000
01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100`);
const WHITE_LONG = list(`11011 10010 010111 0110111 00110110 00110111 01100100 01100101 01101000 01100111 011001100 011001101 011010010 011010011 011010100
011010101 011010110 011010111 011011000 011011001 011011010 011011011 010011000 010011001 010011010 011000 010011011`);
const BLACK = list(`0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101 0000111 00000100 00000111 000011000 0000010111 0000011000 0000001000
00001100111 00001101000 00001101100 00000110111 00000101000 00000010111 00000011000 000011001010 000011001011 000011001100 000011001101 000001101000
000001101001 000001101010 000001101011 000011010010 000011010011 000011010100 000011010101 000011010110 000011010111 000001101100 000001101101 000011011010
000011011011 000001010100 000001010101 000001010110 000001010111 000001100100 000001100101 000001010010 000001010011 000000100100 000000110111 000000111000
000000100111 000000101000 000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111`);
const BLACK_LONG = list(`0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101 0000001101100 0000001101101 0000001001010
0000001001011 0000001001100 0000001001101 0000001110010 0000001110011 0000001110100 0000001110101 0000001110110 0000001110111 0000001010010 0000001010011
0000001010100 0000001010101 0000001011010 0000001011011 0000001100100 0000001100101`);
const LONGER = list(`00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 000000010110 000000010111 000000011100 000000011101
000000011110 000000011111`);
const [PASS, ACROSS] = [100, 101];
const MODES = [['0001', PASS], ['001', ACROSS], ['1', 0], ['011', 1], ['000011', 2], ['0000011', 3], ['010', -1], ['000010', -2], ['0000010', -3]];

// Cada código pelos bits dele, com um 1 na frente para guardar o tamanho.
const table = (pairs) => new Map(pairs.map(([bits, value]) => [parseInt(`1${bits}`, 2), value]));
const runs = (short, long) => table([...short.map((bits, i) => [bits, i]), ...long.map((bits, i) => [bits, 64 * (i + 1)]), ...LONGER.map((bits, i) => [bits, 1792 + 64 * i])]);
const RUNS = [runs(WHITE, WHITE_LONG), runs(BLACK, BLACK_LONG)];
const MODE = table(MODES);

/**
 * @param {Uint8Array} data
 * @param {{k: number, columns: number, height: number, align: boolean}} options
 * @returns {{bits: number, marked: boolean, rows: number} | null} bits: onde terminam as linhas à vista, com a marca do fim
 *   quando ela vem logo depois (marked); null: um código desconhecido no caminho
 */
export function faxEnd(data, { k, columns, height, align }) {
  const size = data.length * 8;
  let at = 0;
  const bit = (i) => (i < size ? (data[i >> 3] >> (7 - (i & 7))) & 1 : 0);
  const code = (codes, longest) => {
    let bits = 1;
    for (let n = 0; n < longest && at < size; n++) {
      bits = (bits << 1) | bit(at++);
      const value = codes.get(bits);
      if (value !== undefined) return value;
    }
    return null;
  };
  const run = (black) => {
    for (let total = 0; ;) {
      const value = code(RUNS[black], 13);
      if (value === null) return null;
      total += value;
      if (value < 64) return total;
    }
  };
  // Um fim de linha: onze zeros ou mais, e um 1.
  const lineEnd = () => {
    let i = at;
    while (i < size && !bit(i)) i++;
    if (i - at < 11 || i >= size) return false;
    at = i + 1;
    return true;
  };
  // Uma linha: onde a cor muda. Duas mudanças no mesmo ponto se anulam.
  const add = (out, x) => { if (out.length && out.at(-1) >= Math.min(x, columns)) out.pop(); else out.push(Math.min(x, columns)); };
  const flat = () => {
    const out = [];
    for (let x = 0, black = 0; x < columns; black ^= 1) {
      const length = run(black);
      if (length === null) return null;
      x += length;
      add(out, x);
    }
    return out;
  };
  const relative = (above) => {
    const out = [];
    let x = -1;
    let black = 0;
    let i = 0;
    while (x < columns) {
      const mode = code(MODE, 7);
      if (mode === null) return null;
      // A primeira mudança de cor da linha de cima depois daqui, e do lado certo.
      while (i > 0 && above[i - 1] > x) i--;
      while (i < above.length && (above[i] <= x || (i & 1) !== black)) i++;
      const b1 = above[i] ?? columns;
      const b2 = above[i + 1] ?? columns;
      if (mode === PASS) x = b2;
      else if (mode === ACROSS) {
        const [a, b] = [run(black), run(black ^ 1)];
        if (a === null || b === null) return null;
        const from = Math.max(x, 0);
        add(out, from + a);
        add(out, from + a + b);
        x = from + a + b;
      } else {
        x = b1 + mode;
        if (x < 0) return null;
        add(out, x);
        black ^= 1;
      }
    }
    return out;
  };

  let above = [];
  let rows = 0;
  for (; rows < height; rows++) {
    if (align) at = (at + 7) & ~7;
    if (at >= size) break; // acabou antes: o resto da imagem é branco
    const start = at;
    let marks = 0;
    let tag = 0;
    while (lineEnd()) {
      marks++;
      if (k > 0) tag = bit(at++);
      if (marks > 1 || k < 0) break;
    }
    if (marks > 1 || (marks && k < 0)) { at = start; break; } // a marca do fim
    if (k > 0 && !marks) tag = bit(at++);
    const next = k < 0 || (k > 0 && !tag) ? relative(above) : flat();
    if (!next) return tidy(start) ? { bits: start, marked: false, rows } : null;
    above = next;
  }
  // Só sobram zeros: o enchimento do último byte.
  function tidy(from) {
    if (size - from > 64) return false;
    for (let i = from; i < size; i++) if (bit(i)) return false;
    return true;
  }
  const end = Math.min(at, size);
  let marks = 0;
  while (marks < (k < 0 ? 2 : 6) && lineEnd()) {
    marks++;
    if (k > 0) at++;
  }
  return marks > 1 ? { bits: Math.min(at, size), marked: true, rows } : { bits: end, marked: false, rows };
}
