// Imagem PNG posta pelo Editar e depois editada ou tarjada (#86): páginas iguais, menos no que está tapado, dão o mesmo PDF.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIGITS, KINDS, assertSame, post } from './helpers/word-pictures.js';

const THREE = ['0', '1', '4'];
async function same(how, digits = THREE) {
  const made = [];
  for (const digit of digits) made.push(await post(digit, how));
  assertSame(made, 'os arquivos');
  return made[0];
}

for (const kind of KINDS) {
  for (const slack of [1, 2]) {
    test(`em página de Word, ${kind}, folga de ${slack}: o PDF não muda com o algarismo tapado`, async () => {
      await same({ kind, slack }, DIGITS);
    });
  }
}

test('sem nada tapado, o PDF muda com o algarismo: a comparação enxerga a imagem', async () => {
  assert.ok(Buffer.compare(await post('0', { kind: null }), await post('1', { kind: null })));
});

// [caso, a página e a imagem]
const CASES = [
  ['com mais de 2000 pixels', { picture: { zoom: 2, width: 2880, shift: 600 }, size: [240, 10], slack: 2 }],
  ['de fundo transparente', { clear: true }],
  ['de fundo transparente, com mais de 2000 pixels', { clear: true, picture: { zoom: 2, width: 2880, shift: 600 }, size: [240, 10], slack: 2 }],
  ['de letra quase da cor do fundo', { picture: { ink: '#ececec' } }],
  ['em página de PDF que sai como imagem', { on: 'scan' }],
  ['em foto', { on: 'photo' }],
];
for (const [name, how] of CASES) {
  test(`imagem ${name}: o PDF não muda com o algarismo tapado`, async () => {
    for (const kind of KINDS) await same({ ...how, kind });
  });
}
