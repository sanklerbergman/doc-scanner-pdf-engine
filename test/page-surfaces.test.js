// Tarja, carimbo, rabisco e traço em cada lugar em que há uma imagem, feitos na página e em "em todas as páginas" (#87): o PDF
// pronto é o mesmo com um número ou outro embaixo, e o que está em volta sai ou fica conforme a margem.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coverage } from '../web/js/page-clean.js';
import { makeCanvas } from './helpers/canvas.js';
import { PAGE } from './helpers/cover-flow.js';
import { KINDS, SURFACES, markedScene, narrowScene, run, sameBytes } from './helpers/surfaces.js';

const count = (pictures, test) => pictures.reduce((sum, { data }) => sum + data.reduce((n, _, q) => n + (q % 4 === 0 && test(data[q], data[q + 1], data[q + 2])), 0), 0);
const greens = (pictures) => count(pictures, (r, g, b) => r < 90 && g > 130 && b < 90);
const reds = (pictures) => count(pictures, (r, g, b) => r > 150 && g < 90 && b < 90);

for (const where of Object.keys(SURFACES)) test(`${where}: a cena: o rabisco estreito tem menos de 5 pontos e nenhum vão, e o fechado é largo`, async () => {
  const { at = (v) => v, times = 1, size = PAGE } = await SURFACES[where](narrowScene('1'));
  const covered = (kind) => coverage([KINDS[kind](at, times, size)], [], size, { scale: 8, make: makeCanvas });
  const { wide, thin } = covered('rabisco estreito');
  assert.equal(wide.length, 0);
  const middle = thin.filter(({ x0, x1 }) => x0 < 0.4 && x1 > 0.4).sort((a, b) => a.y0 - b.y0);
  const tall = (middle.at(-1).y1 - middle[0].y0) * size.height;
  assert.ok(tall > 3 && tall < 5, `${tall} pontos`);
  middle.slice(1).forEach((box, i) => assert.ok(box.y0 - middle[i].y1 < 1e-9, 'sem vão'));
  assert.ok(covered('rabisco fechado').wide.length > 0);
});

for (const where of Object.keys(SURFACES)) for (const kind of Object.keys(KINDS)) for (const every of kind === 'tarja' ? [false] : [false, true]) for (const fail of [false, true]) {
  if (fail && kind !== 'tarja' && kind !== 'carimbo') continue;
  test(`${where}: ${kind}${every ? ' em todas as páginas' : ''}${fail ? ', com o primeiro desenho que falha' : ''}`, async () => {
    const out = [];
    for (const digit of ['1', '8']) out.push(await run(where, kind, digit, { every, fail }));
    if (!fail) assert.ok(out[0].pdf, out[0].said);
    assert.equal(out[0].said, out[1].said);
    if (out[0].pdf) assert.ok(sameBytes(out.map(({ pdf }) => pdf)), 'o mesmo PDF');
    if (kind !== 'rabisco estreito') return;
    for (const { pictures } of out) {
      assert.equal(reds(pictures), 0, 'o que está debaixo dele saiu');
      assert.ok(greens(pictures) > 0, 'o que está ao lado continua');
    }
  });
}

for (const where of Object.keys(SURFACES)) for (const kind of ['tarja', 'carimbo', 'rabisco fechado']) for (const every of kind === 'tarja' ? [false] : [false, true]) {
  test(`${where}: ${kind}${every ? ' em todas as páginas' : ''}: a margem`, async () => {
    const { pdf, pictures, said } = await run(where, kind, null, { every, canvas: markedScene() });
    assert.ok(pdf, said);
    assert.equal(reds(pictures), 0, 'dentro da margem');
    assert.ok(greens(pictures) > 0, 'além dela');
  });
}
