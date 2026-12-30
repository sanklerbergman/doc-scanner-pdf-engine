// "Procurar dados para tarjar" do arquivo aberto ao PDF pronto, pelo próprio app.js: a folha de cada cena, a busca e quanto
// do dado e do texto vizinho fica sob a tarja sugerida. Todos os dados são fictícios.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { textWidth } from '../../web/js/fonts.js';
import { startApp } from './app.js';
import { stopRenderer } from './pdfjs.js';
import { makeRawPdf } from './pdf.js';

export const SHEET = { width: 300, height: 400 };
export let app;
let deps;
export const reading = { words: [] }; // o que o OCR de mentira lê em qualquer imagem
before(async () => {
  app = await startApp({ swap: {
    'viewer.js': (real) => ({ setupViewer: (given) => { deps = given; return real.setupViewer(given); } }),
    'ocr.js': () => ({ startOcr: async () => ({ workers: 1, recognize: async () => reading.words, cancel() {}, terminate() {} }), preloadOcr() {}, lowConfidence: () => false }),
  } });
});
after(stopRenderer);

const said = () => app.find('#status').textContent;
async function until(done, what) {
  for (let i = 0; i < 1200 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 10); });
  assert.ok(done(), `${what}: ${said()}`);
}

const turnOf = (deg) => { const r = (deg * Math.PI) / 180; return [Math.cos(r), Math.sin(r)].map((v) => Number(v.toFixed(6)) || 0); };
const wide = (text, size) => textWidth(text, 'Helvetica', size);

/**
 * Uma linha de texto numa folha: o dado com um retângulo vermelho no lugar dele e o texto vizinho com um preto.
 * @param {{deg?: number, rotate?: number, before?: string, data?: string | string[], after?: string, gap?: number, size?: number,
 *   other?: boolean}} scene deg: o giro do texto; rotate: o /Rotate da página; data: em vários trechos, com gap (em tamanhos de
 *   letra) entre eles; other: o segundo trecho em outra fonte
 */
export function sheet({ deg = 0, rotate = 0, before: start = '', data, after: end = '', gap = 0, size = 12, other = false }) {
  const parts = [data].flat();
  const texts = parts.map((text, i) => `${i ? '' : start}${text}${i === parts.length - 1 ? end : ''}`);
  const total = texts.reduce((sum, text) => sum + wide(text, size), 0) + gap * size * (parts.length - 1);
  const [a, b] = turnOf(deg);
  const [x, y] = [SHEET.width / 2 - (a * total) / 2, SHEET.height / 2 - (b * total) / 2];
  const at = (s) => `${x + a * s} ${y + b * s}`;
  const out = [];
  const spots = { data: [], rest: [] }; // [de, até] ao longo da linha
  let s = 0;
  texts.forEach((text, i) => {
    const matrix = [a, b, -b, a].map((v) => v || 0).join(' ');
    out.push(`BT /F${i && other ? 2 : 1} ${size} Tf 0 g ${matrix} ${at(s)} Tm <${Buffer.from(text, 'latin1').toString('hex')}> Tj ET`);
    const from = s + (i ? 0 : wide(start, size));
    spots.data.push([from, from + wide(parts[i], size)]);
    if (!i && start.trim()) spots.rest.push([s, s + wide(start.trimEnd(), size)]);
    if (i === parts.length - 1 && end.trim()) spots.rest.push([from + wide(parts[i] + end.match(/^\s*/)[0], size), s + wide(text, size)]);
    s += wide(text, size) + gap * size;
  });
  for (const [name, list] of [['R', spots.data], ['K', spots.rest]]) for (const [from, to] of list) {
    out.push(`q ${[a, b, -b || 0, a].map((v) => v * 1).join(' ')} ${at(from)} cm ${to - from} 0 0 ${size * 0.7} 0 0 cm /${name} Do Q`);
  }
  const color = (...rgb) => ({ dict: '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8', data: Uint8Array.from(rgb) });
  const { bytes } = makeRawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: `<< /Type /Page /Parent 2 0 R /Rotate ${rotate} /MediaBox [0 0 ${SHEET.width} ${SHEET.height}] /Contents 5 0 R /Resources << /Font << /F1 4 0 R /F2 8 0 R >> /XObject << /R 6 0 R /K 7 0 R >> >> >>`,
    4: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    5: { data: out.join('\n') }, 6: color(220, 0, 0), 7: color(0, 0, 0),
    8: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>',
  });
  // Um ponto da linha (s ao longo dela, u acima da linha de base) na página como o app a mostra, com o giro feito nele.
  const place = (along, up, turn = 0) => {
    let [px, py] = [(x + a * along - b * up) / SHEET.width, 1 - (y + b * along + a * up) / SHEET.height];
    for (let quarter = 0; quarter < ((rotate + turn) % 360) / 90; quarter++) [px, py] = [1 - py, px];
    return [px, py];
  };
  return { file: new File([bytes], 'x.pdf', { type: 'application/pdf' }), spots, place, size };
}

/** Abre um arquivo sozinho na lista, já com o giro feito no app. */
export async function open(file, turn = 0) {
  for (let i = 0; i < 2 && deps.step(null, 1); i++) await app.find('#clear').fire('click'); // o segundo toque confirma
  for (const [id, value] of Object.entries({ '#filter-all': 'original', '#page-size': 'fit', '#margin': 'none', '#quality': 'light', '#pdf-compress': 'none', '#output-mode': 'single', '#ranges': '' })) app.find(id).value = value;
  for (const id of ['#ocr', '#pdfa', '#protect']) app.find(id).checked = false;
  app.find('#status').textContent = '';
  const input = app.find('#file-input');
  input.files = [file];
  await input.fire('change');
  await until(() => /adicionada|added/.test(said()), 'abrir');
  const { page } = deps.step(null, 1);
  page.rotation = turn;
  return page;
}

/** Procura os dados. Devolve o que a janela mostra. */
export async function search() {
  app.find('#status').textContent = '';
  app.find('#find-list').replaceChildren = (...rows) => { app.find('#find-list').shown = rows; };
  app.find('#find-list').shown = [];
  await app.find('#find-data').fire('click');
  await until(() => /encontrado|Não achei|Não deu|found|Couldn't|No CPF/.test(said()), 'procurar');
  return { said: said(), summary: app.find('#find-summary').textContent };
}

/** Aceita tudo o que foi sugerido. Devolve as tarjas da página. */
export async function accept(page) {
  app.find('#find-list').querySelector = () => ({ checked: true });
  await app.find('#find-apply').fire('click');
  return page.redactions ?? [];
}

/** Abre a cena, procura e aceita: as áreas sugeridas. */
export async function areas(scene, turn = 0) {
  const page = await open(scene.file, turn);
  await search();
  return accept(page);
}

/** Mede um pedaço da linha (data ou rest) em relação às tarjas, de 0 a 1. */
export function outside({ spots, place, size }, name, marks, turn = 0) {
  let [n, free] = [0, 0];
  for (const [from, to] of spots[name]) for (let i = 0; i <= 100; i++) for (const up of [0.05, 0.35, 0.65]) {
    const [px, py] = place(from + ((to - from) * i) / 100, up * size, turn);
    n++;
    free += !marks.some((m) => px >= m.x0 && px <= m.x1 && py >= m.y0 && py <= m.y1);
  }
  return n ? free / n : 0;
}

export async function generate() {
  app.files.length = 0;
  app.find('#status').textContent = '';
  await app.find('#generate').fire('click');
  await until(() => /PDFs? prontos?|não foi gerado|deu errado|Não deu/.test(said()), 'gerar');
  assert.ok(app.files.length, said());
  return new Uint8Array(await app.files[0].arrayBuffer());
}
