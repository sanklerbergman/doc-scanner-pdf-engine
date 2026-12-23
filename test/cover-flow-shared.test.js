// O que uma edição tapou não vai para o arquivo (#54), com objeto dividido por duas páginas e com edições de "em todas as páginas".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { state, app, deps, open, allPages, copied, generate, contents, words, SECRET, OPEN, COVER } from './helpers/cover-flow.js';

for (const kind of ['imagem dividida', 'bloco dividido']) {
  test(`${kind}: tapado numa página, não segue pela vizinha`, async () => {
    const page = await open(kind, 2);
    const original = await contents(await generate());
    assert.ok(original.has(SECRET) || original.red > 100, 'a busca acha no arquivo sem edição');
    await deps.saveEdits(page, COVER['imagem opaca']());
    const file = await contents(await generate());
    assert.ok(!file.has(SECRET));
    assert.equal(file.red, 0);
    const each = await generate({ '#output-mode': 'each' });
    assert.equal(each.length, 2);
    for (const bytes of each) {
      const one = await contents(bytes);
      assert.ok(!one.has(SECRET), 'um PDF por página');
      assert.equal(one.red, 0, 'um PDF por página');
    }
  });
}
for (const kind of ['pdf', 'photo', 'word', 'bloco dividido']) {
  test(`${kind}: edição de "em todas as páginas" que cai sobre o texto`, async () => {
    await open(kind, kind === 'bloco dividido' ? 2 : 1);
    state.extra = ({ position }) => [words(`Página ${position}`, 20, 38, 80)];
    const file = await contents(await generate());
    assert.ok(!file.has(SECRET));
    state.extra = ({ position }) => [words(`${position} de 1`, 10, 250, 376)];
    if (kind !== 'photo') assert.ok((await contents(await generate())).has(SECRET), 'na margem vazia, nada muda');
  });
}
test('foto com "em todas as páginas" e OCR: a palavra embaixo não vai no texto', async () => {
  await open('photo');
  state.extra = () => [words('Página 1', 20, 38, 80)];
  const file = await contents(await generate({ '#ocr': true }));
  assert.ok(!file.has(SECRET) && file.has(OPEN));
});
test('a cópia segue o jeito como a página sai: um arquivo só, ou um por página', async () => {
  const page = await open('bloco dividido', 2);
  allPages(({ total }) => (total === 1 ? [words('Página 1', 20, 38, 80)] : [words('1', 10, 250, 376)]));
  assert.match(await copied(page), new RegExp(SECRET));
  app.find('#output-mode').value = 'each';
  assert.equal(await copied(page), OPEN);
});
