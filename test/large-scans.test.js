// Folhas escaneadas grandes, acima de 8 milhões de pontos, com a margem cortada (#59): cada folha do PDF gerado tem de sair
// com o mesmo desenho da prévia, e o PDF aberto depois também. O decodificador é trocado depois de cada uma (guard.js).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startRenderer, stopRenderer } from './helpers/pdfjs.js';
import { makeRawPdf } from './helpers/pdf.js';
import { openPdf, copyPages } from '../web/js/pdf-reader.js';
import { cleanImages } from '../web/js/pdf-images.js';
import { pagesToDraw } from '../web/js/pdf-view.js';
import { buildPdf } from '../web/js/pdf.js';
import { guarded } from '../web/js/pdfjs-decoders/guard.js';

let render;
before(async () => { ({ renderPdfPage: render } = await startRenderer()); });
after(stopRenderer);

const [WIDTH, HEIGHT] = [2480, 3508]; // A4 a 300 dpi: 8,7 milhões de pontos

// Os códigos do fax usados aqui: 64, 640 e 1280 pontos brancos, e 64 e 640 pretos.
const WHITE = { 64: '11011', 640: '01100111', 1280: '010011001' };
const BLACK_640 = '00000010010100000110111'; // com o zero que fecha
const BLACK_64 = '00000011110000110111';
const bits = (text) => Uint8Array.from(text.match(/.{1,8}/g), (byte) => parseInt(byte.padEnd(8, '0'), 2));

const DASHES = 15; // de 64 pontos, com 64 brancos antes de cada um
/**
 * Uma folha branca em grupo 4, com faixas pretas de 640 pontos: [primeira linha, última, onde começa]. Sem começo, é uma faixa
 * de traços, escrita por inteiro em cada linha: a folha fica com os 40 KB de uma escaneada, e com 1 KB o erro não aparecia.
 */
function sheet(bands) {
  let out = '';
  let row = 0;
  for (const [from, to, x] of bands) {
    out += '1'.repeat(from - row); // branca, igual à de cima
    row = to + 1;
    if (!x) {
      out += `${`001${WHITE[64]}00110101${BLACK_64}`.repeat(DASHES)}1`.repeat(to - from);
      out += `${'0001'.repeat(DASHES)}1`;
      continue;
    }
    out += `001${WHITE[x]}00110101${BLACK_640}1`; // a faixa começa
    out += '111'.repeat(to - from - 1); // igual à de cima
    out += '00011'; // acaba: volta ao branco
  }
  return bits(`${out}${'1'.repeat(HEIGHT - row)}000000000001000000000001`);
}
const SHEETS = [
  sheet([[400, 900, 64], [1500, 1600, 1280], [2300, 2900]]),
  sheet([[300, 900], [1200, 1800, 640], [2400, 3000, 1280]]),
  sheet([[600, 700, 1280], [1000, 1600], [2000, 2900, 64]]),
];

const be32 = (n) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
/** A mesma folha em JBIG2: a página e uma região só, com os dados em grupo 4 (MMR). */
const jbig2 = (data) => Uint8Array.from([
  ...be32(0), 0x30, 0, 1, ...be32(19), ...be32(WIDTH), ...be32(HEIGHT), ...be32(0), ...be32(0), 0, 0, 0,
  ...be32(1), 0x26, 0, 1, ...be32(18 + data.length), ...be32(WIDTH), ...be32(HEIGHT), ...be32(0), ...be32(0), 0, 1, ...data,
]);

const FAX = (columns, rows) => `/Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns ${columns} /Rows ${rows} >>`;
/** Um PDF com uma folha escaneada em cada página; crop: a área à vista. */
function scans(list, [width, height], filter, crop) {
  const objects = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: `<< /Type /Pages /Kids [${list.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] /Count ${list.length} >>` };
  list.forEach((data, i) => {
    const at = 3 + i * 3;
    objects[at] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /CropBox [${crop}] /Resources << /XObject << /I ${at + 2} 0 R >> >> /Contents ${at + 1} 0 R >>`;
    objects[at + 1] = { data: 'q 595 0 0 842 0 0 cm /I Do Q' };
    objects[at + 2] = { dict: `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 1 ${filter}`, data };
  });
  return makeRawPdf(objects).bytes;
}

/** O PDF que o app gera com todas as páginas de um. */
async function generated(bytes, count) {
  const doc = await openPdf(bytes);
  const all = Array.from({ length: count }, (_, i) => i);
  await cleanImages(doc, all);
  assert.deepEqual([...(await pagesToDraw(doc, all, [])).keys()], [], 'nenhuma página vira imagem');
  const copy = copyPages(doc, all, {});
  return buildPdf(all.map((i) => ({ copy: { source: copy, page: copy.pages.get(i) }, rotation: 0 })));
}

// Quanto de cada folha é tinta, em 20 x 28 quadrados.
async function inkOf(bytes, count) {
  const key = {};
  const out = [];
  for (let page = 0; page < count; page++) {
    const drawn = await render(key, bytes, page, { maxSide: 280 });
    assert.equal(drawn.missing, false, `folha ${page + 1}`);
    const { width, height, data } = drawn;
    const squares = new Array(20 * 28).fill(0);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) squares[Math.floor((y * 28) / height) * 20 + Math.floor((x * 20) / width)] += (255 - data[(y * width + x) * 4]) / 255;
    out.push(squares.map((sum) => sum / ((width * height) / squares.length)));
  }
  return out;
}

async function sameDrawing(bytes, count, name) {
  const [preview, made] = [await inkOf(bytes, count), await inkOf(await generated(bytes, count), count)];
  for (let page = 0; page < count; page++) {
    const total = preview[page].reduce((sum, v) => sum + v, 0);
    assert.ok(total > 10, `${name}, folha ${page + 1}: a prévia tem tinta (${total})`);
    const worst = Math.max(...preview[page].map((v, i) => Math.abs(v - made[page][i])));
    assert.ok(worst < 0.2, `${name}, folha ${page + 1}: o desenho mudou (${worst})`);
  }
  return preview;
}

const CROP = '30 40 565 802';
const small = scans([new Uint8Array(readFileSync(new URL('fixtures/imagens/folha.g4', import.meta.url)))], [140, 200], FAX(140, 200), CROP);

for (const [name, list, filter] of [['fax', SHEETS, FAX(WIDTH, HEIGHT)], ['JBIG2', SHEETS.map(jbig2), '/Filter /JBIG2Decode']]) {
  test(`três folhas grandes em ${name}, com a margem cortada: cada uma sai igual à prévia, e o PDF aberto depois também`, async () => {
    const [a, b, c] = await sameDrawing(scans(list, [WIDTH, HEIGHT], filter, CROP), 3, name);
    for (const [one, other] of [[a, b], [b, c], [a, c]]) assert.ok(one.some((v, i) => Math.abs(v - other[i]) > 0.5), 'as folhas são diferentes');
    await sameDrawing(small, 1, `o PDF comum depois do ${name}`);
  });
}

test('decodificador: cada um tem as opções só dele, e a memória volta para quem a deu, mesmo com a troca', async () => {
  const [seen, freed] = [[], []];
  // Como o Emscripten: monta o decodificador dentro do objeto que recebe.
  const load = async () => ({ default: async (options) => {
    const id = seen.push(options);
    return Object.assign(options, { _malloc: () => id, _free: (at) => freed.push([id, at]), _d: () => {} });
  } });
  const given = { wasmUrl: 'x' };
  const decoder = await guarded(load, { _d: ([size]) => size }, 100e6)(given);
  for (let i = 0; i < 3; i++) {
    const at = decoder._malloc(1);
    decoder._d(9e6);
    decoder._free(at);
    await new Promise((done) => { setTimeout(done, 0); });
  }
  assert.equal(seen.length, 4);
  assert.equal(new Set([given, ...seen]).size, 5, 'nenhum objeto usado duas vezes');
  assert.deepEqual(Object.keys(given), ['wasmUrl'], 'e o de quem pediu fica como estava');
  assert.ok(seen.every(({ wasmUrl }) => wasmUrl === 'x'));
  assert.deepEqual(freed, [[1, 1], [2, 2], [3, 3]]);
});
