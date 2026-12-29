// Texto novo na página (edits.js): a pessoa escreve num painel (edit-text-tool.js) e a caixa vai para a página. Também é
// o texto de "em todas as páginas": numeração, cabeçalho e rodapé (all-pages-text.js). Código puro, sem DOM.
//
// Só as letras das fontes padrão do PDF (WinAnsi), que cobrem todo o português: o resto é avisado e não entra
// (winAnsiText). No PDF, Helvetica, Times ou Courier sem embutir; com o PDF/A, a Liberation embutida (characters), pelo
// caminho do carimbo. O texto vai em hexadecimal: nenhuma letra quebra o conteúdo da página.
//
// A caixa é do tamanho do texto: largura da linha mais comprida e altura das linhas, com uma folga de 0,2 da letra.
// O tamanho da letra sai da caixa, então mudar o tamanho pelas alças aumenta ou diminui a letra (a proporção fica
// travada); só quebra linha onde a pessoa quebrou.
import { registerEditType, editFrame, boxAround, pdfNumber, paintEdits, stackLayers, redactEdits } from './edits.js';
import { paintRedactions } from './redact.js';
import { textWidth, winAnsiCode, loadDisplayFont } from './fonts.js';
import { t } from './i18n.js';

/** As famílias disponíveis no painel, com o nome que aparece na tela. */
export const TEXT_FAMILIES = {
  sans: t('Sem serifa'),
  serif: t('Com serifa'),
  mono: t('De máquina'),
  carlito: t('Como a Calibri'),
  caladea: t('Como a Cambria'),
  caveat: t('Manuscrita'),
};
const FONTS = {
  sans: 'Helvetica',
  serif: 'Times-Roman',
  mono: 'Courier',
  carlito: 'Carlito',
  caladea: 'Caladea',
  caveat: 'Caveat',
};
// Fontes na prévia da tela. As extras (Carlito, Caladea e Caveat) entram via FontFace a partir dos mesmos arquivos de
// vendor/fonts; a prévia usa as larguras exatas do PDF (maxWidth), então nada sai do lugar.
const CSS_FAMILIES = {
  Helvetica: 'Helvetica, Arial, "Liberation Sans", sans-serif',
  'Times-Roman': '"Times New Roman", Times, "Liberation Serif", serif',
  Courier: '"Courier New", Courier, "Liberation Mono", monospace',
  Carlito: '"ScannerDoc Carlito", Calibri, Carlito, sans-serif',
  Caladea: '"ScannerDoc Caladea", Cambria, Caladea, serif',
  Caveat: '"ScannerDoc Caveat", Caveat, cursive',
};
/** Tamanhos de letra do painel, em pontos. */
export const TEXT_SIZES = [8, 9, 10, 11, 12, 13, 14, 15, 16, 20, 24, 32, 40, 48];
/** Intensidades (opacidade) da letra no painel: 100%, 75%, 50% e 25%. */
export const TEXT_OPACITIES = [1, 0.75, 0.5, 0.25];
export const TEXT_MAX = 2000; // letras por caixa

const LINE = 1.25; // altura da linha, em relação ao tamanho da letra
const PAD = 0.2; // folga em volta do texto
const BASE = 0.95; // do alto da linha até a linha de base
const LETTER_TOP = 0.75; // altura das maiúsculas (a mesma conta das tarjas do Word, redact.js)
const LETTER_BOTTOM = 0.22; // abaixo da linha de base
const MIN_COVER = 0.2; // a tarja tira a letra quando cobre pelo menos 20% da altura dela (a conferência acusa 30%)

const COLOR = /^#[0-9a-f]{6}$/i;
const colorOf = (edit) => (COLOR.test(edit.color ?? '') ? edit.color : '#000000');
const rgb = (hex) => [1, 3, 5].map((i) => pdfNumber(parseInt(hex.slice(i, i + 2), 16) / 255, 3)).join(' ');
const hexString = (text) => `<${[...text].map((char) => winAnsiCode(char).toString(16).padStart(2, '0')).join('')}>`;
const n = (v) => pdfNumber(v, 2);

/** A fonte do PDF da família (sans, serif, mono, carlito, caladea ou caveat). */
export const textFont = (family) => FONTS[family] ?? FONTS.sans;

/** Opacidade efetiva de uma edição de texto (textos antigos sem intensidade gravada saem em 100%). */
export function textOpacity(edit) {
  const value = Number(edit?.opacity);
  return Number.isFinite(value) && value > 0 && value < 1 ? value : 1;
}

/** O tamanho da lista mais perto do valor (para caixa redimensionada pelas alças). */
export const nearestTextSize = (value) => TEXT_SIZES.reduce((best, size) => (Math.abs(size - value) < Math.abs(best - value) ? size : best));

/** A intensidade da lista mais perto do valor. */
export const nearestTextOpacity = (value) => TEXT_OPACITIES.reduce((best, opacity) => (Math.abs(opacity - value) < Math.abs(best - value) ? opacity : best));

// Última família escolhida na sessão (só na memória): compartilhada entre Editar → Texto e Trocar texto (OCR).
let rememberedFamily = 'sans';
export const lastTextFamily = () => rememberedFamily;
export function rememberTextFamily(family) {
  if (Object.hasOwn(FONTS, family)) rememberedFamily = family;
}

/** Carrega a fonte real na tela (FontFace) para uma família, se for uma das extras. */
export const ensureTextFont = (family) => loadDisplayFont(textFont(family));

/** Carrega na tela as fontes extras usadas nas edições e tarjas de uma página. */
export function ensurePageTextFonts(edits = [], rects = []) {
  const families = new Set();
  for (const edit of edits ?? []) if (edit?.type === 'text' && edit.family) families.add(edit.family);
  for (const rect of rects ?? []) if (rect?.text?.trim() && rect.family) families.add(rect.family);
  return Promise.all([...families].map((family) => ensureTextFont(family)));
}

/**
 * Só o que as fontes do PDF têm: quebra de linha fica, tabulação vira espaço, letra fora da WinAnsi sai e é contada.
 * Letras acentuadas compostas (a + acento, como o macOS cola) viram a letra acentuada antes.
 * @returns {{text: string, dropped: string[]}} dropped: as letras que ficaram de fora, uma de cada
 */
export function winAnsiText(text) {
  const dropped = new Set();
  let out = '';
  for (const char of String(text).normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, ' ')) {
    if (char === '\n' || winAnsiCode(char) !== undefined) out += char;
    else if (!/[\u0000-\u001f\u007f-\u009f​-‏︀-️]/.test(char)) dropped.add(char);
  }
  return { text: out, dropped: [...dropped] };
}

/** O aviso das letras que ficaram de fora (winAnsiText), ou vazio. */
export function droppedMessage(dropped) {
  if (!dropped.length) return '';
  if (dropped.length === 1) return t('A letra {char} não existe nas fontes do PDF e ficou de fora.', { char: dropped[0] });
  const list = t('{a} e {b}', { a: dropped.slice(0, -1).join(' '), b: dropped.at(-1) });
  return t('As letras {list} não existem nas fontes do PDF e ficaram de fora.', { list });
}

// Linhas e largura da mais comprida, com a letra de tamanho 1.
function measure(text, font) {
  const lines = String(text ?? '').split('\n');
  return { lines, width: Math.max(0.5, ...lines.map((line) => textWidth(line, font, 1))) };
}

/**
 * Tamanho da caixa do texto, em pontos, com a letra de tamanho size.
 * @returns {[number, number]}
 */
export function textBox(text, family, size) {
  const { lines, width } = measure(text, textFont(family));
  return [size * (width + 2 * PAD), size * (lines.length * LINE + 2 * PAD)];
}

// Letra, linhas e tamanho da letra no quadro da edição (w × h em pontos): o maior que cabe na caixa.
function layout(edit, { w, h }) {
  const font = textFont(edit.family);
  const { lines, width } = measure(edit.text, font);
  const size = Math.min(h / (lines.length * LINE + 2 * PAD), w / (width + 2 * PAD));
  return { font, lines, size };
}

/** Tamanho da letra de uma edição de texto, em pontos, na página como aparece (em pontos). */
export function editTextSize(edit, page) {
  return layout(edit, editFrame(edit, page.width, page.height).size).size;
}

// Trechos visíveis de uma linha: sem as letras escondidas pela tarja (hidden, de redact), cada um no lugar dele.
function runs(line, index, hidden) {
  const out = [];
  let start = -1;
  [...line, null].forEach((char, k) => {
    const visible = char !== null && !hidden.has(`${index}:${k}`);
    if (visible && start < 0) start = k;
    if (!visible && start >= 0) {
      const text = line.slice(start, k);
      if (text.trim()) out.push({ start, text });
      start = -1;
    }
  });
  return out;
}

// Cada letra de uma edição de texto, linha por linha, com a caixa dela em pontos na página como aparece.
function lettersIn(edit, page) {
  const { size: frame, matrix } = editFrame(edit, page.width, page.height);
  const { font, lines, size } = layout(edit, frame);
  const at = ([x, y]) => [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]];
  return lines.map((line, i) => {
    const baseline = (PAD + i * LINE + BASE) * size;
    let x = PAD * size;
    return [...line].map((char) => {
      const advance = textWidth(char, font, size);
      const a = at([x, baseline - LETTER_TOP * size]);
      const b = at([x + Math.max(advance, 0.02), baseline + LETTER_BOTTOM * size]);
      x += advance;
      return { char, x0: Math.min(a[0], b[0]), x1: Math.max(a[0], b[0]), y0: Math.min(a[1], b[1]), y1: Math.max(a[1], b[1]) };
    });
  });
}

/**
 * As palavras de uma edição de texto, com a caixa de 0 a 1 na página como aparece; last: a última da linha. A que perdeu uma
 * letra para uma tarja (hidden) fica de fora.
 */
export function textWords(edit, page) {
  const hidden = new Set((edit.hidden ?? []).map(([line, k]) => `${line}:${k}`));
  return lettersIn(edit, page).flatMap((line, i) => {
    const words = [];
    let open = null;
    line.forEach(({ char, x0, y0, x1, y1 }, k) => {
      if (!char.trim()) { open = null; return; }
      if (!open) words.push(open = { text: '', x0, y0, x1, y1, whole: true });
      Object.assign(open, { text: open.text + char, x0: Math.min(open.x0, x0), y0: Math.min(open.y0, y0), x1: Math.max(open.x1, x1), y1: Math.max(open.y1, y1), whole: open.whole && !hidden.has(`${i}:${k}`) });
    });
    const left = words.filter((word) => word.whole);
    return left.map((word, n) => ({ text: word.text, x0: word.x0 / page.width, y0: word.y0 / page.height, x1: word.x1 / page.width, y1: word.y1 / page.height, last: n === left.length - 1 }));
  });
}

/**
 * Onde há letra à vista de uma edição de texto, um trecho por vez, de 0 a 1 na página como aparece, com a folga dos acentos.
 * De um trecho saem as letras tiradas por uma tarja (hidden) e as que gone aponta.
 * @param {(letter: object) => boolean} [gone] recebe a caixa da letra, de 0 a 1
 */
export function textRuns(edit, page, gone = () => false) {
  const hidden = new Set((edit.hidden ?? []).map(([line, k]) => `${line}:${k}`));
  return lettersIn(edit, page).flatMap((line, i) => {
    const runs = [];
    let open = null;
    line.forEach(({ char, ...at }, k) => {
      const letter = { x0: at.x0 / page.width, y0: at.y0 / page.height, x1: at.x1 / page.width, y1: at.y1 / page.height };
      if (!char.trim()) return;
      if (hidden.has(`${i}:${k}`) || gone(letter)) { open = null; return; }
      if (!open) runs.push(open = letter);
      else Object.assign(open, { x0: Math.min(open.x0, letter.x0), y0: Math.min(open.y0, letter.y0), x1: Math.max(open.x1, letter.x1), y1: Math.max(open.y1, letter.y1) });
    });
    return runs.map((run) => roomFor(run, page, (edit.turn ?? 0) % 180 !== 0));
  });
}

/** A caixa de um trecho de texto com a folga dos acentos e do que passa da linha. sideways: a linha está de pé na página. */
export function roomFor({ x0, y0, x1, y1 }, page, sideways = false) {
  const room = (sideways ? (x1 - x0) * page.width : (y1 - y0) * page.height) * ACCENT;
  return { x0: x0 - room / page.width, y0: y0 - room / page.height, x1: x1 + room / page.width, y1: y1 + room / page.height };
}
const ACCENT = 0.25; // em alturas da letra

registerEditType('text', {
  label: t('Texto'), gender: 'm', keepRatio: true,
  describe(edit) {
    const first = String(edit.text ?? '').split('\n')[0];
    return t('Texto "{text}"', { text: first.length > 40 ? `${first.slice(0, 39)}…` : first });
  },
  // Na tela, como no PDF: sem as letras que a tarja tira (hidden), e o resto da linha no mesmo lugar.
  paint(ctx, edit, frame) {
    const { font, lines, size } = layout(edit, frame);
    const hidden = new Set((edit.hidden ?? []).map(([line, k]) => `${line}:${k}`));
    const alpha = textOpacity(edit);
    if (alpha < 1) ctx.globalAlpha *= alpha;
    ctx.fillStyle = colorOf(edit);
    ctx.font = `${size}px ${CSS_FAMILIES[font]}`;
    ctx.textBaseline = 'alphabetic';
    lines.forEach((line, i) => {
      for (const run of hidden.size ? runs(line, i, hidden) : [{ start: 0, text: line }]) {
        const width = textWidth(run.text, font, size);
        const x = PAD * size + textWidth(line.slice(0, run.start), font, size);
        if (width > 0) ctx.fillText(run.text, x, (PAD + i * LINE + BASE) * size, width);
      }
    });
  },
  pdf(edit, frame, res) {
    const { font, lines, size } = layout(edit, frame);
    const hidden = new Set((edit.hidden ?? []).map(([line, k]) => `${line}:${k}`));
    const out = [];
    lines.forEach((line, i) => {
      for (const run of runs(line, i, hidden)) {
        const x = (PAD * size) + textWidth(line.slice(0, run.start), font, size);
        // Quadro com y para baixo: a matriz do texto desvira a letra.
        out.push(`1 0 0 -1 ${n(x)} ${n((PAD + i * LINE + BASE) * size)} Tm ${hexString(run.text)} Tj`);
      }
    });
    if (!out.length) return '';
    const alpha = textOpacity(edit);
    const gs = alpha < 1 ? `${res.extGState({ Type: 'ExtGState', ca: alpha, CA: alpha })} gs\n` : '';
    return `${gs}${[`BT ${res.font(font)} ${n(size)} Tf ${rgb(colorOf(edit))} rg`, ...out, 'ET'].join('\n')}`;
  },
  // Só as letras que ficam: as escondidas pelas tarjas (hidden) não entram nem no subconjunto da fonte do PDF/A.
  characters(edit) {
    const hidden = new Set((edit.hidden ?? []).map(([line, k]) => `${line}:${k}`));
    const kept = String(edit.text ?? '').split('\n').map((line, i) => [...line].filter((_, k) => !hidden.has(`${i}:${k}`)).join(''));
    return new Map([[textFont(edit.family), kept.join('')]]);
  },
  // Letra sob a tarja sai do arquivo, como no Word (redact.js): o resto da linha fica no mesmo lugar.
  redact(edit, rects, page) {
    const boxes = rects.map((r) => ({ x0: r.x0 * page.width, y0: r.y0 * page.height, x1: r.x1 * page.width, y1: r.y1 * page.height }));
    const hidden = [];
    let visible = 0;
    lettersIn(edit, page).forEach((line, i) => {
      line.forEach(({ char, ...letter }, k) => {
        // Medidas na página como aparece: com o giro, a altura da letra pode estar na horizontal.
        const sideways = (edit.turn ?? 0) % 180 !== 0;
        const covered = boxes.some((box) => {
          const across = Math.min(letter.x1, box.x1) - Math.max(letter.x0, box.x0);
          const down = Math.min(letter.y1, box.y1) - Math.max(letter.y0, box.y0);
          const [along, tall, height] = sideways ? [down, across, letter.x1 - letter.x0] : [across, down, letter.y1 - letter.y0];
          return along > 0.01 && tall >= height * MIN_COVER;
        });
        if (covered) hidden.push([i, k]);
        else if (char.trim()) visible++;
      });
    });
    if (!hidden.length) return [edit];
    return visible ? [{ ...edit, hidden }] : [];
  },
});

/**
 * Caixa de texto nova, com a letra de tamanho size, centrada em (cx, cy) e dentro da página. Texto largo demais para a
 * página fica com a letra menor, para caber.
 * @param {{text: string, family?: string, size: number, color?: string, opacity?: number}} content
 * @param {{width: number, height: number}} page a página como aparece, em pontos
 */
export function textEdit({ text, family = 'sans', size, color = '#000000', opacity = 1 }, [cx, cy], page, margin = 12) {
  const [w, h] = textBox(text, family, size);
  const fit = Math.min(1, (page.width - 2 * margin) / w, (page.height - 2 * margin) / h);
  const alpha = textOpacity({ opacity });
  return {
    type: 'text', ...boxAround(cx, cy, [w * fit, h * fit], page), text, family, color,
    ...(alpha < 1 ? { opacity: alpha } : {}),
  };
}

/**
 * A mesma caixa com outro texto, letra, tamanho, cor ou intensidade: o canto de cima à esquerda e o giro ficam; se não
 * couber, ela anda para dentro da página (e, no limite, a letra diminui).
 */
export function retext(edit, { text, family = 'sans', size, color = '#000000', opacity = 1 }, page) {
  const [w, h] = textBox(text, family, size);
  const sideways = (edit.turn ?? 0) % 180 !== 0;
  const bw = (sideways ? h : w) / page.width;
  const bh = (sideways ? w : h) / page.height;
  const fit = Math.min(1, 1 / bw, 1 / bh);
  const x0 = Math.max(0, Math.min(edit.x0, 1 - bw * fit));
  const y0 = Math.max(0, Math.min(edit.y0, 1 - bh * fit));
  const { opacity: _removed, ...rest } = edit;
  const alpha = textOpacity({ opacity });
  return {
    ...rest, x0, y0, x1: x0 + bw * fit, y1: y0 + bh * fit, text, family, color,
    ...(alpha < 1 ? { opacity: alpha } : {}),
  };
}

// ---------- Em todas as páginas ----------

/** Formatos da numeração, com o exemplo que aparece na tela. */
export const NUMBER_FORMATS = {
  n: '1', 'n-of': t('{n} de {total}', { n: 1, total: 7 }), 'page-n-of': t('Página {n} de {total}', { n: 1, total: 7 }),
};

/** O número da página no formato escolhido. position e total contam dentro do arquivo. */
export function pageNumber(format, position, total) {
  if (format === 'n-of') return t('{n} de {total}', { n: position, total });
  if (format === 'page-n-of') return t('Página {n} de {total}', { n: position, total });
  return String(position);
}

const ALL_PAGES_SIZE = 10; // pontos
const ALL_PAGES_MARGIN = 24; // da borda, como o carimbo
const STACK = 2; // pontos entre textos que caem no mesmo lugar

/**
 * Numeração, cabeçalho e rodapé numa página: cada um num dos seis lugares (STAMP_POSITIONS, em stamp.js), a 24
 * pontos da borda. O que cai no mesmo lugar fica um sobre o outro: embaixo, o número fica mais perto da borda.
 * @param {{number?: {format: string, spot: string}, header?: {text: string, spot: string},
 *   footer?: {text: string, spot: string}}} settings o que estiver ligado
 * @param {{position: number, total: number, size: {width: number, height: number}}} context a posição e o total dentro
 *   do arquivo, e a página como aparece, em pontos
 * @returns {object[]} edições de texto
 */
export function allPagesText(settings, { position, total, size: page }) {
  const items = [];
  if (settings.header?.text?.trim()) items.push({ text: settings.header.text.trim(), spot: settings.header.spot });
  if (settings.footer?.text?.trim()) items.push({ text: settings.footer.text.trim(), spot: settings.footer.spot });
  if (settings.number) items.push({ text: pageNumber(settings.number.format, position, total), spot: settings.number.spot });
  const room = Math.max(10, page.width - 2 * ALL_PAGES_MARGIN);
  const offsets = new Map(); // lugar → pontos já ocupados, a partir da borda
  const ordered = [...items.filter(({ spot }) => spot.startsWith('top')), ...items.filter(({ spot }) => !spot.startsWith('top')).reverse()];
  return ordered.map(({ text, spot }) => {
    const [w, h] = textBox(text, 'sans', ALL_PAGES_SIZE);
    const fit = Math.min(1, room / w);
    const width = w * fit;
    const height = h * fit;
    const [row, column] = spot.split('-');
    const used = offsets.get(spot) ?? 0;
    offsets.set(spot, used + height + STACK);
    const u = column === 'left' ? ALL_PAGES_MARGIN : column === 'center' ? (page.width - width) / 2 : page.width - width - ALL_PAGES_MARGIN;
    const v = row === 'top' ? ALL_PAGES_MARGIN + used : page.height - ALL_PAGES_MARGIN - used - height;
    const x0 = Math.max(0, u / page.width);
    const y0 = Math.min(1 - height / page.height, Math.max(0, v / page.height));
    return { type: 'text', x0, y0, x1: Math.min(1, x0 + width / page.width), y1: y0 + height / page.height, text, family: 'sans', color: '#000000' };
  });
}

// ---------- Substituir texto (tarja com texto por cima) ----------
// A tarja (redact.js) pode levar um texto (rect.text): o que estava embaixo sai, a caixa é pintada e o texto novo vai
// por cima dela, na cor que contrasta (preto na tarja branca, branco na preta). O texto fica do maior tamanho que cabe
// na tarja, encostado à esquerda e no meio da altura. A tarja do Trocar texto (#38) leva o tamanho (size, em fração da
// altura da página) e a família (family) da letra do original. A conta não depende da unidade: pontos no PDF, pixels
// na tela.

// A tarja que cobre mais que o marcado (room, de 0 a 1 nela): o texto continua no lugar e no tamanho do que foi marcado.
function roomOf(rect) {
  if (!rect.room) return rect;
  const [w, h] = [rect.x1 - rect.x0, rect.y1 - rect.y0];
  const [a, b, c, d] = rect.room;
  return { ...rect, x0: rect.x0 + a * w, y0: rect.y0 + b * h, x1: rect.x0 + c * w, y1: rect.y0 + d * h };
}

/** Cor do texto escrito por cima de uma tarja. */
export const replacementColor = (rect) => (rect.color === 'white' ? '#000000' : '#ffffff');

/**
 * As edições de texto escritas por cima das tarjas que têm texto, de 0 a 1 na página como aparece.
 * @param {Array<{x0: number, y0: number, x1: number, y1: number, color?: string, text?: string}>} rects tarjas na
 *   página como aparece
 * @param {{width: number, height: number}} page a página como aparece, em qualquer unidade
 */
export function replacementEdits(rects, page) {
  const out = [];
  for (const each of rects ?? []) {
    const rect = roomOf(each);
    const text = String(rect.text ?? '').replace(/\s+$/, '');
    if (!text.trim()) continue;
    const family = Object.hasOwn(FONTS, rect.family) ? rect.family : 'sans';
    const [bw, bh] = textBox(text, family, 1);
    const w = (rect.x1 - rect.x0) * page.width;
    const h = (rect.y1 - rect.y0) * page.height;
    // Com o tamanho da letra do original (Trocar texto, #38): ele mesmo, ou menor se o texto novo não couber na
    // largura. Sem ele, o maior que cabe na tarja.
    const size = rect.size > 0 ? Math.min(w / bw, rect.size * page.height) : Math.min(w / bw, h / bh);
    if (!(size > 0)) continue;
    const y0 = rect.y0 + (h - size * bh) / 2 / page.height;
    out.push({
      type: 'text', x0: rect.x0, y0, x1: rect.x0 + (size * bw) / page.width, y1: y0 + (size * bh) / page.height,
      text, family, color: replacementColor(rect),
    });
  }
  return out;
}

/**
 * Texto por cima das tarjas, num canvas que mostra a página como aparece (as tarjas já pintadas). Só na tela: nos
 * pixels da foto que vai para o PDF ele não entra, porque o PDF leva o texto como texto (pdf.js).
 * @param {CanvasRenderingContext2D} ctx
 */
export function paintReplacements(ctx, rects, width, height) {
  const size = { width, height };
  const edits = replacementEdits(rects, size);
  if (!edits.length) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  paintEdits(ctx, edits, size);
  ctx.restore();
}

/**
 * Edições e tarjas (com o texto escrito nelas) num canvas que mostra a página como aparece, na ordem em que foram
 * criadas (stackLayers, #52): o mesmo que o PDF. A edição criada antes de uma tarja sai sem as letras que ela tira e
 * fica coberta por ela; a criada depois fica por cima, inteira. Desenho, forma, rubrica e imagem pegos em parte saem
 * cortados no PDF; na tela, a tarja pintada por cima mostra o mesmo (a imagem é cortada só ao gerar, edit-image.js).
 * @param {CanvasRenderingContext2D} ctx o canvas inteiro é a página
 * @param {object[]} edits
 * @param {object[]} rects as tarjas, de 0 a 1 na página como aparece
 * @param {{width: number, height: number}} page a página como aparece, em pontos
 */
export function paintStack(ctx, edits, rects, page) {
  const cut = (list, hit) => list.flatMap((edit) => (edit.type === 'image' ? [edit] : redactEdits([edit], hit, page)));
  for (const layer of stackLayers(edits, rects, page, { over: (list) => replacementEdits(list, page), cut })) {
    paintRedactions(ctx, layer.rects, ctx.canvas.width, ctx.canvas.height);
    paintEdits(ctx, layer.edits, page);
  }
}

/**
 * O texto de uma tarja para mostrar num SVG por cima da caixa dela (telas de tarjar e de editar): as linhas no quadro
 * da tarja, na unidade de page, com o viewBox do tamanho dela.
 * @returns {{viewBox: string, size: number, font: string, color: string, lines: Array<{text: string, x: number,
 *   y: number, width: number}>} | null}
 */
export function replacementLayout(rect, page) {
  const [edit] = replacementEdits([rect], page);
  if (!edit) return null;
  const font = textFont(edit.family);
  const w = (edit.x1 - edit.x0) * page.width;
  const h = (edit.y1 - edit.y0) * page.height;
  const { lines, size } = layout(edit, { w, h });
  const left = (edit.x0 - rect.x0) * page.width;
  const top = (edit.y0 - rect.y0) * page.height;
  return {
    viewBox: `0 0 ${(rect.x1 - rect.x0) * page.width} ${(rect.y1 - rect.y0) * page.height}`,
    size, font: CSS_FAMILIES[font], color: edit.color,
    lines: lines.map((line, i) => ({
      text: line, x: left + PAD * size, y: top + (PAD + i * LINE + BASE) * size, width: textWidth(line, font, size),
    })).filter((line) => line.text.trim()),
  };
}
