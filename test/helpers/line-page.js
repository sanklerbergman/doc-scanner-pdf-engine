// Uma linha de texto com um dado no meio, do arquivo aberto ao PDF pronto, pelo próprio app.js: a busca, a troca do texto, a
// imagem do "Editar" e a tarja à mão. Todos os dados são fictícios.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { textWidth } from '../../web/js/fonts.js';
import { storeImage } from '../../web/js/edit-media.js';
import { openPdf, PdfStream } from '../../web/js/pdf-reader.js';
import { replacementMark } from '../../web/js/replace-text.js';
import { startApp, openJpeg } from './app.js';
import { makeCanvas } from './canvas.js';
import { everything } from './everything.js';
import { encodeJpeg } from './jpeg.js';
import { makeRawPdf } from './pdf.js';
import { stopRenderer } from './pdfjs.js';

const PAGE = { width: 300, height: 400 };
const isRed = (d, q) => d[q] > 150 && d[q + 1] < 90 && d[q + 2] < 90;
const isDark = (d, q) => d[q] < 60 && d[q + 1] < 60 && d[q + 2] < 60;
const count = (d, test) => { let n = 0; for (let q = 0; q < d.length; q += 4) n += test(d, q); return n; };

let app;
let deps;
let seen = 0; // pontos do dado na última imagem mandada ao leitor
before(async () => {
  app = await startApp({ swap: {
    'viewer.js': (real) => ({ setupViewer: (given) => { deps = given; return real.setupViewer(given); } }),
    'ocr.js': () => ({
      startOcr: async () => ({
        workers: 1,
        recognize: async ({ data }) => {
          const n = count(data, isRed);
          seen = Math.max(seen, n);
          return [{ text: n ? 'DADOAVISTA' : 'resto', x0: 0.02, x1: 0.1, y0: 0.02, y1: 0.04, baseline: 0.036, size: 0.02, last: true, confidence: 90, angle: 0 }];
        },
        cancel() {}, terminate() {},
      }),
      preloadOcr() {}, lowConfidence: () => false,
    }),
  } });
});
after(stopRenderer);

const said = () => app.find('#status').textContent;
async function until(done, what) {
  for (let i = 0; i < 1200 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 10); });
  assert.ok(done(), `${what}: ${said()}`);
}

export const DATA = { cpf: '529.982.247-25', cnpj: '11.222.333/0001-81', email: 'maria.silva@exemplo.com', phone: '(11) 91234-5678' };
const TEXT = {
  3: 'Doc do dono ', 6: 'Doc do titular da conta e ', 12: 'O doc do dono da casa e da rua e o n ', 17: 'O doc do dono da casa e da rua e o n do lote e o a ',
};
/** As linhas: quantos espaços (0, 3, 6, 12 e 17) e onde o dado está (só ele, no começo, no meio e no fim). */
export function linesOf(counts = [0, 3, 6, 12, 17]) {
  return counts.flatMap((spaces) => {
    if (!spaces) return [{ name: 'só o dado', start: '', end: '' }];
    const text = TEXT[spaces];
    const words = text.trim().split(' ');
    const half = Math.ceil(words.length / 2);
    return [
      { name: `${spaces}, começo`, start: '', end: ` ${text.trim()}` },
      { name: `${spaces}, meio`, start: `${words.slice(0, half).join(' ')} `, end: ` ${words.slice(half).join(' ')}` },
      { name: `${spaces}, fim`, start: text, end: '' },
    ];
  });
}
export const TURNS = [0, 90, 180, 270].flatMap((deg) => [0, 90, 180, 270].map((rotate) => ({ deg, rotate })));
/** As folgas entre letras e entre palavras, em pontos. */
export const GAPS = [[0, 2], [0, -1], [0.4, 0], [-0.3, 0], [0.4, -1]].map(([letter, word]) => ({ letter, word }));
/** A cor do dado. As que não se veem no papel não têm o retângulo que marca o lugar delas. */
export const COLORS = { black: {}, paper: { paint: '1 g', marks: false }, near: { paint: '0.98 g', marks: false }, unseen: { paint: '3 Tr 0 g', marks: false } };

/**
 * A folha da cena: a linha no meio da página, com um retângulo vermelho no lugar do dado e um preto no do texto vizinho.
 * @param {{deg?: number, rotate?: number, start?: string, data?: string, end?: string, size?: number, k?: number, letter?: number,
 *   word?: number, paint?: string, marks?: boolean}} scene deg: o giro do texto; rotate: o /Rotate da página; k: o sinal (1 ou -1)
 *   com que o tamanho, as folgas e a matriz são gravados, sem mudar o que se vê
 */
export function sheet({ deg = 0, rotate = 0, start = '', data = DATA.cpf, end = '', size = 7, k = 1, letter = 0, word = 0, paint = '0 g', marks = true }) {
  const along = (text) => textWidth(text, 'Helvetica', size) + letter * text.length + word * (text.split(' ').length - 1);
  const [a, b] = [Math.cos, Math.sin].map((f) => Math.round(f((deg * Math.PI) / 180)) || 0);
  const total = along(start + data + end);
  const [x, y] = [PAGE.width / 2 - (a * total) / 2, PAGE.height / 2 - (b * total) / 2];
  const from = along(start);
  const to = from + along(data) - letter;
  const rest = [[0, along(start.trimEnd()) - letter], [from + along(`${data} `), total - letter]].filter((_, i) => [start, end][i].trim());
  const out = [`BT /F1 ${k * size} Tf ${k * letter} Tc ${k * word} Tw ${paint} ${[a, b, -b, a].map((v) => k * v || 0).join(' ')} ${x} ${y} Tm (${(start + data + end).replace(/[()]/g, '\\$&')}) Tj ET`];
  for (const [name, list] of marks ? [['R', [[from, to]]], ['K', rest]] : []) {
    for (const [s, e] of list) out.push(`q ${a} ${b} ${-b || 0} ${a} ${x + a * s} ${y + b * s} cm ${e - s} 0 0 ${size * 0.7} 0 0 cm /${name} Do Q`);
  }
  const dot = (...rgb) => ({ dict: '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8', data: Uint8Array.from(rgb) });
  const { bytes } = makeRawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: `<< /Type /Page /Parent 2 0 R /Rotate ${rotate} /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Contents 5 0 R /Resources << /Font << /F1 4 0 R >> /XObject << /R 6 0 R /K 7 0 R >> >> >>`,
    4: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    5: { data: out.join('\n') }, 6: dot(220, 0, 0), 7: dot(0, 0, 0),
  });
  // Um ponto da linha (s ao longo dela, u acima da linha de base) na página como o app a mostra.
  const place = (s, u) => {
    let [px, py] = [(x + a * s - b * u) / PAGE.width, 1 - (y + b * s + a * u) / PAGE.height];
    for (let quarter = 0; quarter < rotate / 90; quarter++) [px, py] = [1 - py, px];
    return [px, py];
  };
  return { file: new File([bytes], 'x.pdf', { type: 'application/pdf' }), data: [[from, to]], rest, place, size, text: data, paper: rotate % 180 ? { width: PAGE.height, height: PAGE.width } : PAGE };
}

/** Abre um arquivo sozinho na lista. */
export async function open(file) {
  for (let i = 0; i < 2 && deps.step(null, 1); i++) await app.find('#clear').fire('click'); // o segundo toque confirma
  for (const [id, value] of Object.entries({ '#filter-all': 'original', '#page-size': 'fit', '#margin': 'none', '#quality': 'light', '#pdf-compress': 'none', '#output-mode': 'single', '#ranges': '' })) app.find(id).value = value;
  for (const id of ['#pdfa', '#protect']) app.find(id).checked = false;
  app.find('#ocr').checked = true;
  app.find('#status').textContent = '';
  const input = app.find('#file-input');
  input.files = [file];
  await input.fire('change');
  await until(() => /adicionada/.test(said()), 'abrir');
  return deps.step(null, 1).page;
}

/** As áreas que o "Procurar dados" sugere, já aceitas. */
export async function suggested(scene) {
  const page = await open(scene.file);
  app.find('#status').textContent = '';
  app.find('#find-list').replaceChildren = () => {};
  await app.find('#find-data').fire('click');
  await until(() => /encontrado|Não achei|Não deu|No CPF/.test(said()), 'procurar');
  app.find('#find-list').querySelector = () => ({ checked: true });
  await app.find('#find-apply').fire('click');
  return page.redactions ?? [];
}

const signal = () => ({ signal: new AbortController().signal, progress() {} });

/** O que o "Trocar texto" põe na página, com todos os textos trocados. */
export async function replaced(page, scene) {
  return (await deps.textTargets(page, signal())).map((target) => ({ ...replacementMark(target, scene.paper), text: 'novo' }));
}

/** Quanto de um pedaço da linha (data ou rest) fica fora das áreas, de 0 a 1. */
export function outside(scene, name, marks) {
  let [n, free] = [0, 0];
  for (const [from, to] of scene[name]) for (let i = 0; i <= 100; i++) for (const up of [0.05, 0.35, 0.65]) {
    const [px, py] = scene.place(from + ((to - from) * i) / 100, up * scene.size);
    n++;
    free += !marks.some((m) => px >= m.x0 && px <= m.x1 && py >= m.y0 && py <= m.y1);
  }
  return n ? free / n : 0;
}

let order = 1000;
const AWAY = { x0: 0.02, y0: 0.9, x1: 0.06, y1: 0.95 };
/** Os jeitos de cobrir o dado. Com away, a edição fica longe dele, e ele tem de aparecer. */
export const COVERS = {
  awayHand: async (page) => { page.redactions = [AWAY]; },
  awayImage: async (page) => { addImage(page, AWAY); },
  replace: async (page, scene) => { page.redactions = await replaced(page, scene); },
  hand: async (page, scene) => { page.redactions = [boxOf(scene)]; },
  image: async (page, scene) => { addImage(page, boxOf(scene)); },
};
function addImage(page, box) {
  const picture = makeCanvas(40, 40);
  const ctx = picture.getContext('2d');
  ctx.fillStyle = '#2255aa';
  ctx.fillRect(0, 0, 40, 40);
  storeImage('capa', { kind: 'jpeg', width: 40, height: 40, data: encodeJpeg(picture), picture });
  page.edits = [{ type: 'image', ...box, image: 'capa', order: order++ }];
}
function boxOf({ place, size, data: [[from, to]] }) {
  const [[ax, ay], [bx, by]] = [place(from - 1, -0.25 * size), place(to + 1, 0.8 * size)];
  return { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) };
}

/**
 * Cobre o dado, copia o texto e gera o PDF. Devolve onde o dado ainda está: letters (nas letras do arquivo), copied (no texto
 * copiado), image (pontos dele na imagem do PDF) e read (na imagem mandada ao leitor); e dark, os pontos escuros do resto.
 */
export async function covered(scene, cover) {
  const page = await open(scene.file);
  await COVERS[cover](page, scene);
  seen = 0;
  const copied = await deps.copyText(page, signal()).catch((err) => err.name);
  const read = seen;
  app.files.length = 0;
  app.find('#status').textContent = '';
  await app.find('#generate').fire('click');
  await until(() => /PDFs? prontos?|não foi gerado|deu errado|Não deu/.test(said()), 'gerar');
  assert.ok(app.files.length, said());
  const bytes = new Uint8Array(await app.files[0].arrayBuffer());
  const all = await everything(bytes);
  const doc = await openPdf(bytes);
  let [image, dark] = [0, 0];
  for (const num of doc.entries.keys()) {
    const value = doc.object(num);
    if (!(value instanceof PdfStream) || value.dict.get('Filter')?.value !== 'DCTDecode') continue;
    const jpeg = await openJpeg(value.data);
    if (jpeg.width < 100) continue; // a imagem que cobre
    image += count(jpeg.data, isRed);
    dark += count(jpeg.data, isDark);
  }
  const pieces = [scene.text, scene.text.slice(0, 7), scene.text.slice(-6)];
  const has = (text) => pieces.some((piece) => text.includes(piece));
  return { letters: has(all), copied: has(copied), image, read, dark };
}
