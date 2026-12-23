// O que uma edição tapou não vai para o arquivo (#54), em foto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deps, open, add, generate, contents, said, COVER } from './helpers/cover-flow.js';
import { coverCases } from './helpers/cover-cases.js';

coverCases('photo');

test('foto com algo tapado e página de PDF no mesmo arquivo: vale a nota da página de PDF, sem selo', async () => {
  const page = await open('photo');
  await add('pdf');
  await deps.saveEdits(page, COVER['imagem opaca']());
  assert.equal((await contents(await generate())).red, 0);
  assert.match(said(), /Ainda não garantimos/);
  assert.doesNotMatch(said(), /Conferido/);
});
