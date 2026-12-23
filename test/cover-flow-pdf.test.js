// O que uma edição tapou não vai para o arquivo (#54), em página de PDF com texto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app, deps, open, generate, contents, said, copied, opaque, turned, SECRET, OPEN, COVER, NOTE } from './helpers/cover-flow.js';
import { coverCases } from './helpers/cover-cases.js';

coverCases('pdf');

test('PDF que já vem girado: imagem opaca tapa no lugar certo, e no errado não', async () => {
  const page = await open('pdf girado');
  assert.equal(await deps.saveEdits(page, [opaque(34, 190, 170, 220)].map(turned)), '');
  assert.ok((await contents(await generate())).has(SECRET));
  assert.match(await deps.saveEdits(page, COVER['imagem opaca']().map(turned)), NOTE.pdf);
  const file = await contents(await generate());
  assert.ok(!file.has(SECRET));
  assert.equal(file.red, 0);
});


test('PDF com texto: a cópia é a do OCR, sem o que foi tapado, e a página diz isso no resultado', async () => {
  const page = await open('pdf');
  assert.match(await copied(page), new RegExp(SECRET));
  app.find('#ocr').checked = true;
  assert.equal(await deps.saveEdits(page, COVER['imagem opaca']()), 'Esta página vai sair como imagem, e o texto dela deixa de ser selecionável.');
  assert.equal(await copied(page), OPEN);
  await generate({ '#ocr': true });
  assert.match(said(), /A página 1, de PDF, saiu como imagem: o texto vem do OCR\./);
});
