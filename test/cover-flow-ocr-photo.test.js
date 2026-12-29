// O que uma edição tapou não vai para o arquivo (#54), nem pelo OCR, em foto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deps, open, copied, words, opaque, box, nextOrder, SECRET, OPEN } from './helpers/cover-flow.js';
import { ocrCases } from './helpers/cover-ocr.js';

ocrCases('photo');

const typed = (text, ...at) => ({ ...words(text, 16, ...at), color: '#0000aa' });
test('foto com carimbo: a cópia traz o que a pessoa escreveu, na ordem da página, e não o texto tapado', async () => {
  const page = await open('photo');
  await deps.saveEdits(page, [opaque(34, 78, 190, 108), typed('Texto novo', 50, 82), typed('No fim', 50, 370)]);
  assert.equal(await copied(page), `Texto novo\n${OPEN}\nNo fim`);
});
// O OCR dos testes só conhece o texto escrito em verde.
const green = (...at) => ({ ...words('RASCUNHO', 16, ...at), color: '#00aa00' });
const OVER = {
  'outra edição': (page, edits) => deps.saveEdits(page, [...edits, opaque(40, 192, 200, 225)]),
  'uma tarja': async (page, edits) => {
    await deps.saveEdits(page, edits);
    await deps.saveRedactions(page, [{ ...box(40, 192, 200, 225), color: 'black', order: nextOrder() }]);
  },
};
for (const [name, cover] of Object.entries(OVER)) {
  test(`foto com carimbo: o que a pessoa escreveu e ${name} tapou não vai na cópia, e o que ficou à vista vai`, async () => {
    for (const [edits, text] of [
      [() => [opaque(34, 78, 190, 108), green(50, 82), typed('Coberto', 50, 200)], `RASCUNHO\n${OPEN}`],
      [() => [opaque(34, 78, 190, 108), green(50, 200)], OPEN],
    ]) {
      const page = await open('photo');
      await cover(page, edits());
      assert.equal(await copied(page), text);
    }
  });
}
test('foto só com texto escrito, sem nada que tape: a cópia é a do texto da foto', async () => {
  const page = await open('photo');
  await deps.saveEdits(page, [typed('Texto novo', 50, 200)]);
  assert.equal(await copied(page), `${SECRET}\n${OPEN}`);
});
