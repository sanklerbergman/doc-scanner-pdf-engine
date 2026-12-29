// Imagens PNG do Word editadas ou tarjadas (#86): documentos iguais, menos no que está tapado, dão o mesmo PDF.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIGITS, KINDS, LOOK_NAMES, RAMP, assertSame, dark, decodeJpeg, make, middle, pointsOf, scene } from './helpers/word-pictures.js';

const word = { size: [192, 48] };
const MARGIN = 18; // em volta do último ponto coberto
const SEEN = 0.65; // na beira suave, daqui para cima o ponto conta como coberto
let plain = null; // sem nada tapado

/** A maior diferença entre duas imagens a cada distância da caixa, em pontos. rows: também para cima e para baixo. */
function changes(a, b, box, { rows }) {
  assert.deepEqual([a.width, a.height], [b.width, b.height]);
  const worst = new Map();
  for (let y = 0, q = 0; y < a.height; y++) for (let x = 0; x < a.width; x++, q += 4) {
    const away = Math.max(box.x0 - x, x - box.x1 + 1, ...(rows ? [box.y0 - y, y - box.y1 + 1] : []));
    const change = Math.max(...[0, 1, 2].map((k) => Math.abs(a.data[q + k] - b.data[q + k])));
    worst.set(away, Math.max(worst.get(away) ?? 0, change));
  }
  return (from, to = Infinity) => Math.max(0, ...[...worst].filter(([away]) => away >= from && away <= to).map(([, change]) => change));
}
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
      plain ??= (await make('0', { kind: null, word })).pictures[0];
      const [points, all] = [pointsOf(made[0].pictures[0]), pointsOf(plain)];
      assert.ok(points && all, 'os pontos');
      const covered = kind === 'carimbo de beira suave' ? RAMP * (1 - SEEN) : 0; // o que a beira cobre por fora da caixa
      const last = Math.floor(covered + MARGIN + 1); // a área acaba no meio de um ponto: um a mais, no máximo
      assert.equal(changes(points, all, box, { rows: true })(last + 1), 0, 'além da margem');
      const after = changes(seen, await decodeJpeg(plain), box, { rows: false });
      assert.ok(after(21, 27) <= 7, `perto da margem: ${after(21, 27)}`);
      assert.ok(after(28) <= 1, `longe da edição: ${after(28)}`);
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
