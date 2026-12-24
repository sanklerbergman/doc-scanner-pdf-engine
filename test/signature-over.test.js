// A assinatura em PNG sobre o texto de uma foto ou de uma imagem do Word (#81): quanto do texto à vista continua lá, em qualquer
// lugar da página, e o aviso do cartão do resultado, também com os traços do Editar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dictionary from '../web/js/i18n-en.js';
import { app, allPages, box, deps, ink, nextOrder, open, said, generate, contents, opaque, FILES, PAGE } from './helpers/cover-flow.js';
import { makeCanvas, jpegOf } from './helpers/canvas.js';
import { makeDocx, p, drawing } from './helpers/docx.js';
import { arrowFromLine } from '../web/js/edit-shapes.js';
import { lineFromDrag } from '../web/js/edit-marks.js';
import { RUBRIC_SIZES, rubricEdit, rubricFromStrokes } from '../web/js/edit-media.js';
import { FINE, faded, loops, reading, signature, signedImage, written } from './helpers/signature.js';

const HIDDEN = 'Ainda não garantimos que o que você escondeu ou removeu saiu do arquivo.';
const NOTE = 'O texto embaixo da assinatura ou do desenho pode ficar com falhas. Confira o PDF antes de enviar ou ponha a assinatura ou o desenho numa parte livre.';
const PEN = { color: '#1d4ed8', width: 1.5 };
const SHEET = '<w:sectPr><w:pgSz w:w="6000" w:h="8000"/><w:pgMar w:top="1640" w:bottom="400" w:left="800" w:right="400" w:header="0" w:footer="0"/></w:sectPr>';
const word = (canvas) => new File([makeDocx({
  body: `<w:p>${drawing('rIdFoto', 200, 100)}</w:p>${p('VISIVEL55')}${SHEET}`,
  rels: [['rIdFoto', 'image', 'media/foto.jpg']], extra: { 'word/media/foto.jpg': jpegOf(canvas) },
})], 'foto.docx');
const imageOf = (page) => page.layout.items.find((each) => each.type === 'image');
const paper = (width, height) => { const canvas = makeCanvas(width, height); canvas.data.fill(255); return canvas; };

// ---------- O texto à vista ----------
// Os limites do contrato com cada distância entre os traços, em pontos. ink: quanto da tinta à vista pode mudar, em %, com 4, 6
// e 8 pixels por ponto e com os outros tamanhos do PNG. letters: quantas letras podem ser lidas de outro jeito (com 3, não há
// promessa). own: o limite do próprio teste para a tinta, com 4 e 8 pixels por ponto, a 0,2 e a 0,3 ponto do ponto inteiro.
const LIMITS = {
  12: { ink: [1.7, 2.3], letters: 0 },
  6: { ink: [3.7, 4.3], letters: 3, own: 1.2 },
  4: { ink: [9.2, 9.7], letters: 1, own: 3.3 },
  3: { ink: [14.2, 26.3], letters: Infinity },
};
const FIRST = 1200 / (595.28 * 0.6); // pixels por ponto da prévia de um PNG de celular no tamanho em que o app o põe numa A4
for (const density of [FIRST, 4, 6, 8]) {
  for (const [gap, { ink, letters, own }] of Object.entries(LIMITS)) {
    test(`Word: assinatura em PNG de ${density.toFixed(1)} pixels por ponto, em qualquer lugar, ${gap} pontos entre os traços: o texto à vista continua lá, com o aviso`, async () => {
      const source = written();
      const over = {};
      for (const off of [0, 0.1, 0.2, 0.3, 0.4]) {
        const page = await open('word', 1, word(source));
        await deps.saveEdits(page, [await signedImage(Number(gap), imageOf(page), density, off)]);
        const { pictures } = await contents(await generate({ '#margin': 'none', '#quality': 'high' }));
        const sent = pictures.find(({ width, height }) => width === source.width && height === source.height);
        assert.ok(said().includes(NOTE), said());
        const line = makeCanvas(sent.width, sent.height); // o que está à vista sai do traço, e não do PNG
        signature(line.getContext('2d'), Number(gap), FINE, '#000000', off);
        const clear = Uint8Array.from({ length: sent.width * sent.height }, (_, i) => (line.data[i * 4 + 3] ? 0 : 1));
        const { all, share } = faded(source, sent, clear);
        const [before, after] = [reading(source, clear), reading(sent, clear)];
        assert.ok(all > 5000 && before.length > 10 && before.length === after.length, `${all} pontos, ${before.length} letras`);
        const changed = [...before].filter((char, i) => char !== after[i]).length;
        const limit = own && density % 4 === 0 && (off === 0.2 || off === 0.3) ? own : ink[density === FIRST ? 1 : 0];
        if (Math.round(share * 10) / 10 > limit || changed > letters) over[off] = `${share.toFixed(2)}%, ${changed} letras`;
      }
      assert.deepEqual(over, {});
    });
  }
}

// ---------- O aviso ----------
/** Uma foto de 300x400 pontos com o texto na metade de cima. */
const photo = () => {
  const canvas = paper(1200, 1600);
  canvas.getContext('2d').drawImage(written(), 160, 160, 800, 400);
  return new File([jpegOf(canvas)], 'foto.jpg', { type: 'image/jpeg' });
};
const at = (y) => ({ x: 40, y, w: 200, h: 100 });
for (const [name, kind, file, make, shown] of [
  ['foto com texto embaixo', 'photo', photo, () => signedImage(12, at(40)), true],
  ['imagem do Word com texto embaixo', 'word', () => word(written()), (page) => signedImage(12, imageOf(page)), true],
  ['parte lisa da foto', 'photo', photo, () => signedImage(12, at(240)), false],
  ['imagem lisa do Word', 'word', () => word(paper(1200, 600)), (page) => signedImage(12, imageOf(page)), false],
  ['texto do próprio Word', 'word', FILES.word, () => signedImage(12, at(60)), false],
  ['página de PDF', 'pdf', FILES.pdf, () => signedImage(12, at(60)), false],
  ['PDF escaneado', 'scan', FILES.scan, () => signedImage(12, at(60)), false],
  ['imagem sem transparência na foto', 'photo', photo, () => opaque(60, 60, 160, 100), false],
  ['imagem sem transparência no Word', 'word', () => word(written()), (page) => { const { x, y } = imageOf(page); return opaque(x + 20, y + 20, x + 120, y + 60); }, false],
]) {
  test(`o aviso da assinatura: ${name}, ${shown ? 'aparece' : 'não aparece'}`, async () => {
    const page = await open(kind, 1, file());
    await deps.saveEdits(page, [await make(page)]);
    await generate();
    assert.equal(said().includes(NOTE), shown, said());
    assert.equal(app.find('#result-notes').textContent.includes(NOTE), shown);
    if (shown) for (const text of [said(), app.find('#result-notes').textContent]) assert.ok(text.includes(HIDDEN) && text.indexOf(HIDDEN) < text.indexOf(NOTE), `os dois, a nota antes: ${text}`);
  });
}
/** Cada traço do Editar sobre a caixa de 200x100 pontos com canto em (x, y): cruza o texto, quando há. */
const line = (type, x, y) => ({ ...lineFromDrag(type, [(x + 20) / 300, y / 400], [(x + 180) / 300, y / 400], PEN, PAGE), order: nextOrder() });
const STROKES = {
  'desenho à mão': (x, y) => ink([loops(12).map(([u, v]) => [x + u, y + v])], 1.2),
  seta: (x, y) => ({ ...arrowFromLine([(x + 20) / 300, (y + 80) / 400], [(x + 180) / 300, (y + 20) / 400], PEN, PAGE), order: nextOrder() }),
  '✓': (x, y) => ({ type: 'check', ...box(x + 60, y + 25, x + 110, y + 75), ...PEN, order: nextOrder() }),
  '✗': (x, y) => ({ type: 'cross', ...box(x + 60, y + 25, x + 110, y + 75), ...PEN, order: nextOrder() }),
  sublinhado: (x, y) => line('underline', x, y + 47),
  riscado: (x, y) => line('strike', x, y + 45),
  retângulo: (x, y) => ({ type: 'rect', ...box(x + 20, y + 25, x + 160, y + 71), ...PEN, order: nextOrder() }),
  'marca-texto': (x, y) => ({ type: 'highlight', ...box(x + 20, y + 25, x + 160, y + 51), tint: '#33cc66', order: nextOrder() }),
};
const initials = rubricFromStrokes([loops(12).map(([u, v]) => [u / 200, v / 100])], { color: PEN.color, width: 1.2 }, { width: 200, height: 100 }, 1);
STROKES.rubrica = (x, y) => ({ type: 'rubric', ...box(x + 40, y + 22, x + 160, y + 78), rubric: initials, order: nextOrder() });
const QUIET = ['retângulo', 'marca-texto'];
for (const [name, make] of Object.entries(STROKES)) {
  for (const [place, kind, file, spot, marked] of [
    ['foto com texto embaixo', 'photo', photo, () => ({ x: 40, y: 40 }), true],
    ['imagem do Word com texto embaixo', 'word', () => word(written()), imageOf, true],
    ['parte lisa da foto', 'photo', photo, () => ({ x: 40, y: 240 }), false],
    ['imagem lisa do Word', 'word', () => word(paper(1200, 600)), imageOf, false],
    ['texto do próprio Word', 'word', FILES.word, () => ({ x: 40, y: 60 }), false],
    ['página de PDF', 'pdf', FILES.pdf, () => ({ x: 40, y: 60 }), false],
  ]) {
    const shown = marked && !QUIET.includes(name);
    test(`o aviso do desenho: ${name}, ${place}, ${shown ? 'aparece' : 'não aparece'}`, async () => {
      const page = await open(kind, 1, file());
      const { x, y } = spot(page);
      if (name === 'rubrica') allPages(() => [make(x, y)]); // como o painel a põe
      else await deps.saveEdits(page, [make(x, y)]);
      try {
        await generate();
      } finally {
        allPages(null);
      }
      assert.equal(said().includes(NOTE), shown, said());
      assert.equal(app.find('#result-notes').textContent.includes(NOTE), shown);
    });
  }
}
/** Papel liso, de uma cor só, com o texto em linhas ou sem ele. */
const tinted = (width, height, color, size) => {
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  Object.assign(ctx, { fillStyle: '#101010', font: `${size}px Helvetica` });
  for (let y = 2 * size; size && y < height; y += 1.4 * size) for (let x = size; x < width; x += 11 * size) ctx.fillText('Valor 1.234,56 conta', x, y);
  return canvas;
};
for (const [text, shown] of [['sem texto', false], ['com texto', true]]) {
  for (const gray of [190, 225]) {
    test(`o aviso na borda: rubrica na lateral de uma foto em papel cinza ${gray} ${text}, ${shown ? 'aparece' : 'não aparece'}`, async () => {
      await open('photo', 1, new File([jpegOf(tinted(900, 1600, `rgb(${gray},${gray},${gray})`, shown ? 30 : 0))], 'foto.jpg', { type: 'image/jpeg' }));
      let place = null;
      allPages(({ size }) => {
        place = { ...rubricEdit(initials, 'bottom-right', RUBRIC_SIZES.medium.side, size), order: nextOrder() };
        return [place];
      });
      try {
        await generate({ '#page-size': 'a4', '#margin': 'small' });
      } finally {
        allPages(null);
      }
      const side = 0.5 + (900 / 1600) * (841.89 / 595.28) / 2; // a lateral da foto, se ela tomasse a altura toda
      assert.ok(place.x0 < side - 0.05 && place.x1 > side, 'a rubrica cruza a lateral da foto');
      assert.equal(said().includes(NOTE), shown, said());
    });
  }
  test(`o aviso na borda: seta que entra numa imagem colorida do Word ${text}, ${shown ? 'aparece' : 'não aparece'}`, async () => {
    const page = await open('word', 1, word(tinted(1200, 600, '#7fb0e0', shown ? 60 : 0)));
    const { x, y } = imageOf(page);
    await deps.saveEdits(page, [{ ...arrowFromLine([(x - 25) / 300, (y + 70) / 400], [(x + 120) / 300, (y + 30) / 400], PEN, PAGE), order: nextOrder() }]);
    await generate();
    assert.equal(said().includes(NOTE), shown, said());
  });
}
test('o aviso em inglês', () => {
  assert.equal(dictionary[NOTE], 'Text under the signature or drawing may look damaged. Check the PDF before sending it, or place the signature or drawing in a clear area.');
});
