// Imagens PNG do Word editadas ou tarjadas (#86): girada, espelhada, recortada, usada duas vezes, grande e com a página girada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KINDS, assertSame, dark, decodeJpeg, make, middle } from './helpers/word-pictures.js';
import { Canvas } from './helpers/canvas.js';

const ROT = (degrees) => ` rot="${degrees * 60000}"`;
const LEFT_OUT = '<a:srcRect l="10000"/>';
const cut = ([u, v]) => [(u - 0.1) / 0.9, v];
const mirror = ([u, v]) => [1 - u, v];
const quarter = ([u, v]) => [1 - v, u];
const LARGE = { zoom: 2, width: 2880, shift: 600 };
// [caso, o documento, do ponto na imagem ao ponto na caixa, a imagem, o giro da página]
const CASES = [
  ['girada 90 graus', { size: [192, 48], attrs: ROT(90) }, quarter],
  ['girada 270 graus', { size: [192, 48], attrs: ROT(270) }, ([u, v]) => [v, 1 - u]],
  ['espelhada', { size: [192, 48], attrs: ' flipH="1"' }, mirror],
  ['recortada', { size: [172.8, 48], fill: LEFT_OUT }, cut],
  ['recortada, espelhada e girada', { size: [172.8, 48], fill: LEFT_OUT, attrs: `${ROT(90)} flipH="1"` }, (point) => quarter(mirror(cut(point)))],
  ['numa página girada', { size: [192, 48] }, undefined, undefined, 90],
  ['com mais de 2400 pixels', { size: [240, 10] }, undefined, LARGE],
  ['com mais de 2400 pixels, espelhada', { size: [240, 10], attrs: ' flipH="1"' }, mirror, LARGE],
  ['com mais de 2400 pixels, recortada', { size: [216, 10], fill: LEFT_OUT }, cut, LARGE],
];
for (const [name, word, at, picture, rotation] of CASES) {
  test(`imagem ${name}: ela e o PDF não mudam com o algarismo tapado`, async () => {
    for (const kind of KINDS) {
      const made = [];
      for (const digit of ['0', '1', '4']) made.push(await make(digit, { kind, slack: picture ? 2 : 1, word, at, picture, rotation }));
      assert.ok(made.every(({ pictures }) => pictures.length === 1));
      assertSame(made.map(({ pictures }) => pictures[0]), `${kind}, as imagens`);
      assertSame(made.map(({ pdf }) => pdf), `${kind}, os arquivos`);
    }
  });
}

test('a mesma imagem duas vezes, uma tapada e a outra não: a tapada não muda com o algarismo, e a outra fica inteira', async () => {
  const word = { size: [192, 48], times: 2 };
  for (const kind of KINDS) {
    const first = [];
    for (const digit of ['0', '1', '4']) {
      const { pictures } = await make(digit, { kind, word });
      const plain = await make(digit, { kind: null, word });
      assert.equal(plain.pictures.length, 1, 'sem edição, uma só para as duas');
      assert.equal(pictures.length, 2);
      assert.deepEqual(pictures[1], plain.pictures[0], 'a outra é a de sempre');
      assert.ok(dark(await decodeJpeg(pictures[1]), middle(0)) > 10);
      first.push(pictures[0]);
    }
    assertSame(first, kind);
  }
});

test('imagem maior que o canvas do aparelho: sem nada tapado, sai como sempre; tapada, o PDF não sai, com a explicação', async () => {
  middle(2, LARGE); // as imagens de origem já feitas, antes do limite
  const cases = [['0', { word: { size: [240, 10] }, picture: LARGE }], ['0', { word: { size: [240, 10], attrs: ' flipH="1"' }, at: mirror, picture: LARGE }]];
  const plain = [];
  for (const [digit, how] of cases) plain.push(await make(digit, { ...how, kind: null }));
  // Como no iPhone: o canvas grande demais não desenha nada, nem dá erro.
  const context = Object.getPrototypeOf(new Canvas(1, 1).getContext('2d'));
  const real = { drawImage: context.drawImage, fillRect: context.fillRect };
  const silent = console.error;
  for (const [name, run] of Object.entries(real)) context[name] = function limited(...args) { if (this.canvas.width <= 2500) run.apply(this, args); };
  try {
    for (const [i, [digit, how]] of cases.entries()) {
      const { pictures, pdf } = await make(digit, { ...how, kind: null });
      assert.equal(pictures.length, 1);
      assertSame([pdf, plain[i].pdf], 'sem nada tapado');
      console.error = () => {};
      for (const kind of KINDS) await assert.rejects(make(digit, { ...how, kind, slack: 2 }), /Diminua essa imagem no Word/, kind);
      console.error = silent;
    }
  } finally {
    Object.assign(context, real);
    console.error = silent;
  }
});
