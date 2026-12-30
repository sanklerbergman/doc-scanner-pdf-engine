// Camada de texto invisível do OCR: o texto reconhecido vai por cima da imagem, em modo invisível (3 Tr), para dar
// para buscar, selecionar e copiar. Serve para as fotos (pdf.js) e para as páginas de PDF escaneado copiadas para o
// PDF novo (pdf-reader.js). Só ASCII: o tamanho em caracteres é o tamanho em bytes.
import { textWidth, winAnsiCode } from './fonts.js';
import { visibleToPdf, uprightMatrix, unskew } from './geometry.js';

// A mesma Helvetica das páginas de texto, com WinAnsi, sem embutir: texto invisível não precisa de fonte embutida,
// nem no PDF/A.
export const OCR_FONT = 'Helvetica';

const num = (v) => String(Math.round(v * 100) / 100);
const clamp = (v) => Math.min(1, Math.max(0, v));

// Matriz do texto inclinado `angle` radianos (anti-horário) na página como ela aparece, depois a que o deixa de pé
// na página girada (uprightMatrix). Quatro casas: com duas, o seno de 5° perde 3% e a palavra longa sai da linha.
function tiltMatrix(angle, [a, b, c, d]) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [cos * a + sin * c, cos * b + sin * d, cos * c - sin * a, cos * d - sin * b]
    .map((v) => String(Math.round(v * 10000) / 10000 || 0)).join(' ');
}

// Texto que veio do OCR, só com caracteres da WinAnsi: o que as fontes padrão não têm vira "?".
export const ocrText = (text) => [...text].map((char) => (winAnsiCode(char) === undefined ? '?' : char)).join('');

// String hexadecimal (<...>): o texto reconhecido na imagem nunca entra cru no conteúdo da página, então um ")"
// ou uma "\" lida na foto não tem como quebrar o PDF.
const hexString = (text) => `<${[...text].map((char) => winAnsiCode(char).toString(16).padStart(2, '0')).join('')}>`;

/**
 * Onde a camada escreve uma palavra, com os números já arredondados como vão no arquivo.
 * @param {import('./ocr.js').OcrWord[]} words
 * @param {number} i qual delas
 * @param {{box: number[], rotate: number, width: number, height: number}} area como em ocrLayer
 * @returns {{text: string, size: string, scale: string, matrix: string, x: string, y: string}}
 */
function place(words, i, { box, rotate, width, height }) {
  const [x1, y1] = box;
  const [a, b, c, d] = uprightMatrix(rotate);
  const word = words[i];
  const next = word.last ? null : words[i + 1];
  const text = ocrText(word.text) + (next ? ' ' : '');
  const size = Math.max(1, word.size * height);
  // Página torta: as medidas ao longo da linha são as da imagem endireitada (straight, ocr.js).
  const at = word.angle ? word.straight : word;
  const x0 = clamp(at.x0);
  const end = clamp(next ? Math.max(at.x1, (next.angle ? next.straight : next).x0) : at.x1);
  const natural = textWidth(text, OCR_FONT, size);
  const scale = natural > 0 ? Math.min(1000, Math.max(1, (100 * (end - x0) * width) / natural)) : 100;
  const out = { text, size: num(size), scale: num(scale) };
  if (word.angle) {
    // O começo da linha de base volta para a imagem como ela está (torta), e o texto vai inclinado junto, para
    // a seleção cair em cima da palavra.
    const [u, v] = unskew(x0 * width, clamp(at.baseline) * height, word.angle, width, height);
    const [x, y] = visibleToPdf(box, rotate, Math.min(width, Math.max(0, u)), Math.min(height, Math.max(0, v)));
    return { ...out, matrix: tiltMatrix(word.angle, [a, b, c, d]), x: num(x), y: num(y) };
  }
  // Sem giro, a conta é a de sempre (o PDF das fotos sai igual ao de antes).
  const [x, y] = rotate
    ? visibleToPdf(box, rotate, x0 * width, clamp(word.baseline) * height)
    : [x1 + x0 * width, y1 + (1 - clamp(word.baseline)) * height];
  return { ...out, matrix: `${a} ${b} ${c} ${d}`, x: num(x), y: num(y) };
}

/**
 * Camada de texto invisível (3 Tr): cada palavra na posição em que aparece na imagem. O tamanho da letra sai da
 * altura da linha, e a largura é ajustada com Tz para a seleção cair em cima da palavra. Entre as palavras da
 * mesma linha vai um espaço, esticado até a próxima, para copiar e colar sair com espaços. Na página torta (palavra
 * com angle), o texto vai inclinado como a linha, em cima da palavra torta.
 * @param {import('./ocr.js').OcrWord[]} words medidas de 0 a 1 relativas à imagem
 * @param {{box: number[], rotate?: number, width?: number, height?: number}} area onde a imagem aparece: box
 *   [x1 y1 x2 y2] nas coordenadas do PDF e o giro da página (/Rotate). Na página girada, as palavras são medidas na
 *   página como ela aparece, e o texto ganha a matriz que o deixa de pé. width e height: o tamanho exato da imagem,
 *   quando quem chama já tem (as fotos).
 * @param {string} fontName nome da fonte nos recursos da página (/F1)
 */
export function ocrLayer(words, { box, rotate = 0, ...exact }, fontName) {
  const [x1, y1, x2, y2] = box;
  const sideways = rotate % 180 !== 0;
  const width = exact.width ?? (sideways ? y2 - y1 : x2 - x1);
  const height = exact.height ?? (sideways ? x2 - x1 : y2 - y1);
  const ops = ['BT', '3 Tr'];
  let tf = '';
  let tz = '100';
  words.forEach((_, i) => {
    const { text, size, scale, matrix, x, y } = place(words, i, { box, rotate, width, height });
    const font = `${fontName} ${size} Tf`;
    if (font !== tf) ops.push((tf = font));
    if (scale !== tz) ops.push(`${(tz = scale)} Tz`);
    ops.push(`${matrix} ${x} ${y} Tm ${hexString(text)} Tj`);
  });
  ops.push('ET');
  return ops.join('\n');
}

// Quando o PDF.js junta uma palavra à anterior num trecho só (getTextContent), em tamanhos da letra: o vão entre as duas, da
// menor sobreposição ao maior espaço, e quanto a linha de base pode variar. Acima disso, até `gap`, a palavra começa outro
// trecho, mas o vão fica no anterior.
const JOIN = { overlap: -0.2, touching: 0.03, tight: 0.102, wide: 0.6, drift: 0.25, gap: 1 };

// Quanto a linha de base (`line`) varia da palavra anterior para a que começa em `start`, ao longo da linha, em tamanhos da
// letra. Infinity: o vão entre as duas já as separa. before.spaces: os espaços escritos depois da anterior.
function drift(before, start, line, size) {
  if (before?.size !== size) return Infinity;
  const gap = (start - before.end) / size;
  if (gap < JOIN.overlap || gap > JOIN.wide || (before.spaces === 1 && gap > JOIN.touching && gap <= JOIN.tight)) return Infinity;
  return Math.abs(line - before.line) / size;
}

// Até onde vai, em pontos, a parte da palavra torta que o PDF.js lê: ele pula as letras que começam fora da página (page, com
// as medidas como vão no arquivo).
function insidePage(text, long, scale, { x, y, size, matrix: [a, b] }, page) {
  const out = (s) => x + a * s > page.width || y + b * s < 0 || y + b * s > page.height;
  if (!out(long)) return long;
  let end = 0;
  for (const char of text) {
    if (out(end)) break;
    end += (textWidth(char, OCR_FONT, size) * scale) / 100;
  }
  return end;
}

/**
 * O lugar de cada palavra da camada no texto que o PDF.js lê de uma página sem giro (pageTexts, em pdf-render.js). A
 * palavra que ele junta à anterior tem a altura do começo do trecho e leva o vão entre as duas. Na página torta, ela leva o
 * trecho inteiro, dos quatro cantos: é nele que a conferência das tarjas mede a parte da altura que entra na tarja.
 * @param {import('./ocr.js').OcrWord[]} words
 * @param {{x: number, y: number, w: number, h: number}} at onde a imagem fica na página, em pontos
 * @param {{width: number, height: number}} page
 * @returns {Array<{str: string, x0: number, y0: number, x1: number, y1: number, quad?: number[][]}>} de 0 a 1 na página
 */
export function layerBoxes(words, at, page) {
  const area = { box: [at.x, at.y, at.x + at.w, at.y + at.h], rotate: 0, width: at.w, height: at.h };
  const sheet = { width: Number(num(page.width)), height: Number(num(page.height)) }; // como no /MediaBox (pdf.js)
  // A palavra anterior: onde ela acaba, a linha de base dela e o começo do trecho (base na página reta, run na torta).
  let before = null;
  const boxes = words.map((word, i) => {
    const placed = place(words, i, area);
    const [size, x, y] = [placed.size, placed.x, placed.y].map(Number);
    const long = (textWidth(ocrText(word.text), OCR_FONT, size) * Number(placed.scale)) / 100;
    const spaces = placed.text.endsWith(' ') ? 1 : 0;
    if (word.angle) {
      // O PDF.js mede a distância até a linha de base dividida pela largura das letras (Tz) de cada palavra.
      const matrix = placed.matrix.split(' ').map(Number);
      const [a, b, c, d] = matrix;
      const scale = Number(placed.scale);
      const unit = a * a + b * b; // perto de 1: a matriz vai arredondada
      const start = (a * x + b * y) / unit;
      const line = ((c * x + d * y) * 100) / (scale * unit);
      const inside = insidePage(ocrText(word.text), long, scale, { x, y, size, matrix }, sheet);
      if (!inside) {
        // Toda fora da página: o PDF.js pula as letras, sem mexer no trecho, mas conta o espaço e a troca de tamanho.
        if (before?.size === size) before.spaces += spaces;
        else before = null;
        return { str: word.text, run: { x, y, matrix, size, long: 0 } };
      }
      const off = before?.run ? drift(before, start, line, size) : Infinity;
      if (off > JOIN.drift && off <= JOIN.gap) before.run.long = start - before.run.start;
      const run = off <= JOIN.drift ? before.run : { x, y, start, matrix, size };
      const end = start + inside;
      run.long = end - run.start;
      before = { end, line, size, spaces, run };
      return { str: word.text, run };
    }
    const joined = !before?.run && drift(before, x, y, size) <= JOIN.drift;
    const base = joined ? before.base : y;
    const from = joined ? Math.min(x, before.end) : x;
    before = { end: x + long, line: y, base, size, spaces };
    return { str: word.text, x0: from / page.width, y0: (page.height - base - size * 0.8) / page.height, x1: (x + long) / page.width, y1: (page.height - base + size * 0.2) / page.height };
  });
  return boxes.map(({ run, ...box }) => (run ? { ...box, ...(run.box ??= runBox(run, sheet)) } : box));
}

// A caixa de um trecho torto, como a do pdf-render.js (tiltedBox).
function runBox({ x, y, matrix: [a, b, c, d], size, long }, page) {
  const quad = [[0, -0.2], [long, -0.2], [long, 0.8], [0, 0.8]]
    .map(([s, t]) => [(x + a * s + c * t * size) / page.width, (page.height - y - b * s - d * t * size) / page.height]);
  const [xs, ys] = [quad.map(([u]) => u), quad.map(([, v]) => v)];
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), quad };
}
