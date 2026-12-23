// O OCR e a cópia do texto depois de uma edição que tapa (#54), na foto e na página escaneada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deps, open, generate, contents, words, copied, opaque, allPages, SECRET, OPEN, COVER } from './cover-flow.js';

const DRAFT = 'RASCUNHO';

/** @param {'scan' | 'photo'} kind */
export function ocrCases(kind) {
  for (const [name, edits] of [...Object.entries(COVER), ['texto do Editar', () => [words('NOVO 1234', 20, 38, 80)]]]) {
    test(`${kind}, OCR feito antes e depois da edição (${name}): nem a busca nem a cópia trazem o que foi tapado`, async () => {
      const page = await open(kind);
      assert.match(await copied(page), new RegExp(`${SECRET}[^]*${OPEN}`), 'antes da edição');
      const list = edits(kind === 'photo' ? 2 : 1);
      await deps.saveEdits(page, list);
      // O PDF antes da cópia: a leitura guardada é a de antes da edição.
      const file = await contents(await generate({ '#ocr': true }));
      assert.ok(!file.has(SECRET) && file.has(OPEN), 'no PDF');
      const text = await copied(page);
      assert.ok(!text.includes(SECRET) && text.includes(OPEN), text);
      await deps.saveEdits(page, []);
      assert.match(await copied(page), new RegExp(SECRET), 'sem a edição, o texto volta');
      await deps.saveEdits(page, list);
      assert.ok(!(await copied(page)).includes(SECRET), 'com ela de novo');
    });
  }
  const green = (...at) => ({ ...words(DRAFT, 16, ...at), color: '#00aa00' });
  test(`${kind}, OCR: o que a própria pessoa escreveu e uma edição de "em todas as páginas" tapou não vai no texto`, async () => {
    const page = await open(kind);
    await deps.saveEdits(page, [...COVER['imagem opaca'](), green(60, 200)]);
    const before = await contents(await generate({ '#ocr': true }));
    assert.ok(before.has(DRAFT) && !before.has(SECRET), 'sem a de todas as páginas, o texto escrito fica');
    allPages(({ position }) => [words(`Página ${position} do contrato`, 18, 56, 199)]);
    const file = await contents(await generate({ '#ocr': true }));
    assert.ok(!file.has(DRAFT) && !file.has(SECRET) && file.has(OPEN), 'no PDF');
    const text = await copied(page);
    assert.ok(!text.includes(DRAFT) && !text.includes(SECRET) && text.includes(OPEN), text);
  });
  test(`${kind}, OCR: a numeração na margem não tira o texto escrito por cima do que foi tapado`, async () => {
    const page = await open(kind);
    await deps.saveEdits(page, [opaque(34, 78, 190, 108), green(50, 82)]);
    allPages(({ position }) => [words(`${position} de 1`, 10, 250, 376)]);
    const file = await contents(await generate({ '#ocr': true }));
    assert.ok(file.has(DRAFT) && !file.has(SECRET));
    assert.match(await copied(page), new RegExp(DRAFT));
  });
}
