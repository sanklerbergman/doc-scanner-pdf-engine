// A área sugerida pelo "Procurar dados para tarjar" (#104) em cada giro do texto, da página e do app: cobre o dado inteiro. O
// resto está em find-page.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sheet, areas, outside } from './helpers/find-page.js';

const CPF = '529.982.247-25';
const PLACES = { 'só o dado': ['', ''], 'no começo': ['', ' conferido hoje no local'], 'no fim': ['Documento do titular ', ''], 'no meio': ['CPF ', ' ok'] };
const LIMIT = 0.0101; // 1% do dado

for (const turn of [0, 90, 180, 270]) test(`o dado inteiro sob a tarja, com a página girada ${turn}° no app`, async () => {
  for (const rotate of [0, 90, 180]) for (const deg of [0, 10, 90, 170, 180, 270]) for (const [name, [before, after]] of Object.entries(PLACES)) {
    const scene = sheet({ deg, rotate, before, after, data: CPF });
    const marks = await areas(scene, turn);
    const label = `página ${rotate}, texto ${deg}, ${name}`;
    assert.equal(marks.length, 1, label);
    const free = outside(scene, 'data', marks, turn);
    assert.ok(free <= LIMIT, `${label}: ${(100 * free).toFixed(1)}% fora`);
  }
});

test('texto em outros ângulos: o dado inteiro sob a tarja', async () => {
  for (const deg of [5, 30, 45, 60, 89, 91, 120, 135, 150, 185, 200, 225, 250, 271, 300, 330]) for (const name of ['no começo', 'no fim']) {
    const [before, after] = PLACES[name];
    const scene = sheet({ deg, before, after, data: CPF });
    const free = outside(scene, 'data', await areas(scene));
    assert.ok(free <= LIMIT, `texto ${deg}, ${name}: ${(100 * free).toFixed(1)}% fora`);
  }
});
