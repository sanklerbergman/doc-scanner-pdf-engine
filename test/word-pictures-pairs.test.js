// Imagens PNG do Word editadas ou tarjadas (#86): documentos iguais, menos no que está tapado, dão o mesmo PDF.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIGITS, KINDS, LOOK_NAMES, assertSame, dark, decodeJpeg, make, middle, scene } from './helpers/word-pictures.js';

const word = { size: [192, 48] };
let plain = null; // sem nada tapado
for (const kind of KINDS) {
  for (const slack of [1, 2]) {
    test(`${kind}, folga de ${slack}: a imagem e o PDF não mudam com o algarismo tapado`, async () => {
      const made = [];
      for (const digit of DIGITS) made.push(await make(digit, { kind, slack, word }));
      for (const { pictures } of made) assert.equal(pictures.length, 1);
      const seen = await decodeJpeg(made[0].pictures[0]);
      const box = middle(slack);
      // Os vizinhos continuam lá, e longe da edição a imagem é a de sempre.
      assert.ok(dark(seen, { ...box, x0: 50, x1: 90 }) > 30 && dark(seen, { ...box, x0: 122, x1: 160 }) > 30, 'os vizinhos');
      plain ??= await decodeJpeg((await make('0', { kind: null, word })).pictures[0]);
      let worst = 0;
      for (let y = 0; y < seen.height; y++) for (let x = 0; x < seen.width; x++) {
        if (x > box.x0 - 16 && x < box.x1 + 16) continue;
        worst = Math.max(worst, Math.abs(seen.data[(y * seen.width + x) * 4] - plain.data[(y * seen.width + x) * 4]));
      }
      assert.ok(worst <= 1, `longe da edição: ${worst}`);
      assertSame(made.map(({ pictures }) => pictures[0]), 'as imagens');
      assertSame(made.map(({ pdf }) => pdf), 'os arquivos');
    });
  }
}

test('imagem grande, com textura: sem nada por cima do pedaço que muda, o PDF muda', async () => {
  const [a, b] = [await scene('vermelho', null), await scene('azul', null)];
  assert.ok(Buffer.compare(a.pictures[0], b.pictures[0]));
});
for (const kind of KINDS) {
  test(`imagem grande, com textura, ${kind} entre duas edições: a imagem e o PDF não mudam com as cores fortes tapadas`, async () => {
    const made = [];
    for (const look of LOOK_NAMES) made.push(await scene(look, kind));
    for (const { pictures: [bytes, ...more] } of made) {
      assert.equal(more.length, 0);
      const { width, height } = await decodeJpeg(bytes);
      assert.deepEqual([width, height], [1200, 900]);
    }
    assertSame(made.map(({ pictures }) => pictures[0]), 'as imagens');
    assertSame(made.map(({ pdf }) => pdf), 'os arquivos');
  });
}
