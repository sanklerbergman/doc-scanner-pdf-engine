// Foto com um PNG de fundo transparente e uma tarja por cima dele (#81): na imagem que vai no PDF, o lugar da tarja tem uma
// cor só, a dela, e o arquivo não muda com o que estava ali.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deps, open, add, generate, contents, box, nextOrder, opaque } from './helpers/cover-flow.js';
import { flateImage, storeImage } from '../web/js/edit-media.js';
import { makeCanvas, jpegOf } from './helpers/canvas.js';

const COLORS = { black: 0, white: 255 };
const PLACE = [60, 180, 220, 220]; // o PNG, em pontos da página de 300 x 400
const OVER = [120, 176, 160, 224]; // a tarja, no meio dele
/** Uma foto lisa de w x h pixels, com a cor dada. */
const photo = (w, h, color) => {
  const canvas = makeCanvas(w, h);
  Object.assign(canvas.getContext('2d'), { fillStyle: color });
  canvas.getContext('2d').fillRect(0, 0, w, h);
  return new File([jpegOf(canvas)], 'foto.jpg', { type: 'image/jpeg' });
};
/** O PNG: um algarismo no meio, sob a tarja, e outros dois que ficam à vista. */
async function number(digit, id) {
  const canvas = makeCanvas(640, 160);
  Object.assign(canvas.getContext('2d'), { fillStyle: '#000000', font: '150px Helvetica' });
  for (const [char, x] of [['5', 40], [digit, 278], ['2', 520]]) canvas.getContext('2d').fillText(char, x, 135);
  storeImage(id, { ...await flateImage(canvas.data, canvas.width, canvas.height), picture: canvas });
  return { type: 'image', ...box(...PLACE), image: id, order: nextOrder() };
}
const bar = ([x0, y0, x1, y1], color) => ({ ...box(x0, y0, x1, y1), color, order: nextOrder() });
/** Quantos pontos da imagem, dentro das tarjas, não têm a cor da última que passa por eles. */
function off({ width, height, data }, bars) {
  let n = 0;
  const inside = (v, from, to, size) => v >= Math.ceil(from * size) && v < Math.floor(to * size);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const last = bars.findLast((each) => inside(x, each.x0, each.x1, width) && inside(y, each.y0, each.y1, height));
    if (last && [0, 1, 2].some((c) => data[(y * width + x) * 4 + c] !== COLORS[last.color])) n++;
  }
  return n;
}

const [X0, Y0, X1, Y1] = OVER;
const BARS = {
  'uma preta': [[OVER, 'black']],
  'uma branca': [[OVER, 'white']],
  'duas lado a lado, de cores diferentes': [[[X0, Y0, 141, Y1], 'black'], [[140, Y0, X1, Y1], 'white']],
  'duas, uma sobre parte da outra': [[OVER, 'black'], [[X0 - 5, 200, X1 + 5, Y1 + 5], 'white']],
};
const FILES = { 'foto de 900 x 1200': [900, 1200], 'foto de 240 x 320': [240, 320] };
let made = 0;
/** O PDF de uma foto com o PNG e as tarjas. everywhere: a tarja vem de outra página; over: outra edição tapa o texto da foto. */
async function pdfOf(digit, { size, bars, rotation = 0, filter = 'original', everywhere = false, choice = {} }) {
  const file = photo(...size, '#9fb4c8');
  let page = await open('photo', 1, file);
  if (everywhere) {
    await add('photo');
    page = deps.step(page, 1).page;
  }
  Object.assign(page, { quad: null, rotation, filter });
  const edits = [await number(digit, `algarismo-${++made}`)];
  const marks = bars.map(([place, color]) => bar(place, color));
  if (everywhere) await deps.saveRedactions(deps.step(page, -1).page, marks.map((mark) => ({ ...mark, everywhere: true })));
  else page.redactions = marks; // a ordem é a de criação: o PNG primeiro
  await deps.saveEdits(page, edits);
  assert.equal(page.redactions.length, bars.length);
  const bytes = await generate({ '#margin': 'none', '#quality': 'high', ...choice });
  return { page, bytes, picture: (await contents(bytes)).pictures.at(-1) };
}
async function check(options) {
  const sent = [];
  for (const digit of ['1', '8']) sent.push(await pdfOf(digit, options));
  assert.deepEqual(sent.map(({ picture, page }) => off(picture, page.redactions)), [0, 0], 'só a cor das tarjas');
  assert.ok(Buffer.from(sent[0].bytes).equals(Buffer.from(sent[1].bytes)), 'o mesmo arquivo');
  return sent[0];
}

for (const [name, size] of Object.entries(FILES)) {
  for (const [label, bars] of Object.entries(BARS)) if (size[0] < 900 || bars.length === 1) test(`${name}, ${label}: a tarja sai lisa na imagem do PDF`, async () => { await check({ size, bars }); });
}
for (const rotation of [90, 180, 270]) test(`foto girada ${rotation} graus: a tarja sai lisa na imagem do PDF`, async () => { await check({ size: [240, 320], bars: BARS['uma preta'], rotation }); });
for (const [margin, pageSize] of [['small', 'fit'], ['normal', 'a4']]) {
  test(`margem ${margin}, folha ${pageSize}: a tarja sai lisa na imagem do PDF`, async () => { await check({ size: [240, 320], bars: BARS['uma preta'], choice: { '#margin': margin, '#page-size': pageSize } }); });
}
test('filtro Documento: a tarja sai lisa na imagem do PDF', async () => {
  const { Worker } = globalThis;
  globalThis.Worker = class { constructor() { globalThis.Worker = Worker; throw new Error('sem Worker'); } }; // só o do filtro: o próximo é o do leitor de PDF
  await check({ size: [900, 1200], bars: BARS['uma preta'], filter: 'document' });
});
test('tarja repetida em todas as páginas: lisa também na outra foto', async () => { await check({ size: [240, 320], bars: BARS['uma preta'], everywhere: true }); });
test('foto que vira uma imagem só com as edições: a tarja sai lisa', async () => {
  const page = await open('photo');
  const edits = [await number('8', 'algarismo-junto'), opaque(36, 78, 160, 110)];
  page.redactions = [bar(OVER, 'black')];
  await deps.saveEdits(page, edits);
  const { pictures } = await contents(await generate({ '#margin': 'none' }));
  assert.equal(page.cover.value.quiet, false);
  assert.equal(off(pictures.at(-1), page.redactions), 0);
});
test('tarja sobre parte do algarismo: lisa, e o resto do PNG continua no arquivo', async () => {
  const [one, other] = [await pdfOf('1', { size: [900, 1200], bars: [[[X0, Y0, X1, 200], 'black']] }), await pdfOf('8', { size: [900, 1200], bars: [[[X0, Y0, X1, 200], 'black']] })];
  for (const { picture, page } of [one, other]) assert.equal(off(picture, page.redactions), 0);
  assert.ok(!Buffer.from(one.bytes).equals(Buffer.from(other.bytes)), 'a parte de fora da tarja aparece');
});
