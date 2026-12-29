// Os casos que toda página tem de passar (#54), um tipo de página por arquivo de teste (cover-flow-*.test.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app, deps, state, open, generate, contents, until, said, words, opaque, box, turned, copied, allPages, nextOrder, recognized, SECRET, OPEN, COVER, KEEP, NOTE, ROOM } from './cover-flow.js';

// ---------- Preencher: a linha e o quadradinho ----------
const FILL = {
  'texto na linha de preencher': () => [words('Maria da Silva', 12, 78, 186)],
  '✓ dentro do quadradinho': () => [{ type: 'check', ...box(41, 240, 51, 250), color: '#1d4ed8', order: nextOrder() }],
};

// ---------- Os modos de saída ----------
const OUTPUTS = {
  comprimido: [{ '#pdf-compress': 'light' }, null],
  'com senha': [{ '#protect': true, '#protect-password': 'Senha!2026', '#protect-confirm': 'Senha!2026' }, 'Senha!2026'],
  'PDF/A': [{ '#pdfa': true }, null, ['photo', 'word']],
};

/** @param {'pdf' | 'scan' | 'photo' | 'word'} kind */
export function coverCases(kind) {
  // A nota de quem tem uma edição que não tapa nada: em foto e Word, aparece (#81); em página de PDF, não.
  const checkNote = () => {
    if (kind === 'pdf' || kind === 'scan') assert.doesNotMatch(said(), /Ainda não garantimos/);
    else assert.match(said(), /Ainda não garantimos/);
    assert.doesNotMatch(said(), /onferid/);
  };
  test(`${kind}: a busca acha o texto no arquivo sem edição`, async () => {
    await open(kind);
    const file = await contents(await generate());
    assert.ok(kind === 'pdf' || kind === 'word' ? file.has(SECRET) : file.red > 100, `vermelho: ${file.red}`);
  });
  for (const [name, edits] of Object.entries(COVER)) {
    test(`${kind}: ${name}: o que ficou embaixo não está no arquivo`, async () => {
      const page = await open(kind);
      assert.match(await deps.saveEdits(page, edits(kind === 'photo' ? 2 : 1)), NOTE[kind]);
      assert.ok(recognized(page), 'reconhecido');
      const file = await contents(await generate());
      assert.ok(!file.has(SECRET), 'texto');
      assert.equal(file.red, 0, 'pontos vermelhos');
      if (kind === 'word') assert.ok(file.has(OPEN), 'o resto continua como texto');
      else assert.ok(file.jpeg && !file.has(OPEN), 'a página é uma imagem');
      assert.match(said(), /Ainda não garantimos/);
      assert.doesNotMatch(said(), /onferid/, 'sem selo');
    });
  }
  test(`${kind}: texto do Editar em cima do outro: o antigo não sai ao copiar nem extrair`, async () => {
    const page = await open(kind);
    assert.match(await deps.saveEdits(page, [words('NOVO 1234', 20, 38, 80)]), NOTE[kind]);
    const file = await contents(await generate());
    assert.ok(!file.has(SECRET));
    if (kind === 'word') assert.ok(file.has(OPEN));
  });
  for (const [name, edits] of Object.entries(KEEP)) {
    test(`${kind}: ${name}: nada muda na página`, async () => {
      const page = await open(kind);
      assert.equal(await deps.saveEdits(page, edits()), '');
      const file = await contents(await generate());
      if (kind === 'pdf' || kind === 'word') assert.ok(file.has(SECRET) && file.has(OPEN) && !file.jpeg, 'texto selecionável');
      else assert.ok(file.red > 100);
      assert.ok(!recognized(page), 'nada reconhecido');
      checkNote();
    });
  }
  test(`${kind}: "Rascunho" e uma imagem opaca por cima: ele não está no arquivo`, async () => {
    const page = await open(kind);
    assert.match(await deps.saveEdits(page, [words('RASCUNHO', 16, 60, 200), opaque(50, 190, 170, 230)]), NOTE[kind]);
    const file = await contents(await generate());
    assert.ok(!file.has('RASCUNHO'));
    if (kind === 'word') assert.ok(file.has(SECRET) && file.has(OPEN), 'o texto do Word continua');
  });
  test(`${kind}: tarja num trecho e imagem opaca em outro`, async () => {
    const page = await open(kind);
    await deps.saveRedactions(page, [{ ...box(34, 308, 170, 340), color: 'black' }]);
    await deps.saveEdits(page, COVER['imagem opaca']());
    const file = await contents(await generate());
    assert.ok(!file.has(SECRET) && !file.has(OPEN));
    assert.equal(file.red, 0);
  });
  for (const [name, edits] of Object.entries(FILL).slice(0, kind === 'word' ? 1 : 2)) {
    test(`${kind}: ${name}: nada muda na página`, async () => {
      const page = await open(`${kind} com campo`);
      const line = kind === 'word' ? edits().map((edit) => ({ ...edit, y0: edit.y0 - 107 / 400, y1: edit.y1 - 107 / 400 })) : edits();
      assert.equal(await deps.saveEdits(page, line), '');
      const file = await contents(await generate());
      if (kind === 'pdf') assert.ok(file.has(SECRET) && file.has('Nome: ____') && !file.jpeg, 'texto selecionável');
      if (kind === 'word') assert.ok(file.has('Nome:') && file.has('____') && !file.jpeg, 'texto selecionável');
      assert.ok(!recognized(page), 'nada reconhecido');
      checkNote();
    });
  }
  test(`${kind}: sobrou no arquivo o que foi tapado: o PDF não sai`, async () => {
    const page = await open(kind);
    await deps.saveEdits(page, COVER['imagem opaca']());
    state.broken = true;
    await app.find('#generate').fire('click');
    await until(() => /não foi gerado|PDF pronto/.test(said()), 'gerar');
    assert.match(said(), /A conferência achou texto sob o que você tapou na página 1: o PDF não foi gerado/);
  });
  for (const [name, [choice, password, kinds = ['pdf', 'scan', 'photo', 'word']]] of Object.entries(OUTPUTS)) {
    if (!kinds.includes(kind)) continue;
    test(`${kind}, ${name}: imagem opaca: o que ficou embaixo não está no arquivo`, async () => {
      const page = await open(kind);
      await deps.saveEdits(page, COVER['imagem opaca']());
      const file = await contents(await generate(choice), password);
      assert.ok(!file.has(SECRET));
      assert.equal(file.red, 0);
    });
  }
  test(`${kind}, girada no app: imagem opaca: o que ficou embaixo não está no arquivo`, async () => {
    const page = await open(kind);
    page.rotation = 90;
    assert.match(await deps.saveEdits(page, COVER['imagem opaca']().map(turned)), NOTE[kind]);
    const file = await contents(await generate());
    assert.ok(!file.has(SECRET));
    assert.equal(file.red, 0);
    if (kind === 'word') assert.ok(file.has(OPEN));
  });

  // ---------- A medida que falha ----------
  const refused = /^Não deu para conferir o que as edições taparam na página 1: o PDF não foi gerado\. Tente de novo\.$/;
  const notCopied = { name: 'CopyError', message: 'Não deu para conferir o que as edições taparam na página 1: o texto não foi copiado. Tente de novo.' };
  const refuses = async () => {
    app.find('#status').textContent = '';
    app.files.length = 0;
    await app.find('#generate').fire('click');
    await until(() => /não foi gerado|PDF pronto/.test(said()), 'gerar');
    assert.match(said(), refused);
    assert.equal(app.files.length, 0);
  };
  test(`${kind}: sem conseguir medir, o aviso vale como se tivesse tapado, e nem a cópia nem o PDF saem`, async () => {
    const page = await open(kind);
    const list = COVER['imagem opaca']();
    state.failing = 1;
    assert.match(await deps.coverNote(page, list), NOTE[kind], 'durante a edição');
    state.failing = 1;
    assert.match(await deps.saveEdits(page, list), NOTE[kind], 'ao aplicar');
    state.failing = 99;
    await assert.rejects(copied(page), notCopied);
    await refuses();
    state.failing = 0; // a cópia mede de novo
    assert.equal(await copied(page), OPEN);
    assert.ok(!(await contents(await generate())).has(SECRET));
  });

  // ---------- "Em todas as páginas" ----------
  test(`${kind}: a cópia não traz o que uma edição de "em todas as páginas" tapa, e o resumo do OCR conta a página de PDF`, async () => {
    const page = await open(kind);
    const summary = () => app.find('#more-ocr-state').textContent;
    allPages(({ position }) => [words(`${position} de 1`, 10, 250, 376)]);
    assert.match(await copied(page), new RegExp(`${SECRET}[^]*${OPEN}`), 'na margem vazia, nada sai');
    allPages(({ position }) => [words(`Página ${position} de 1`, 20, 38, 80)]);
    assert.equal(await copied(page), OPEN);
    if (kind === 'pdf' || kind === 'scan') await until(() => summary() === 'Desligado · 1 página sai como imagem, sem texto', 'resumo');
    else assert.equal(summary(), 'Desligado');
    state.failing = 99;
    await assert.rejects(copied(page), notCopied, 'sem conseguir medir');
    await refuses();
    state.failing = 0;
    allPages(null);
    assert.equal(summary(), 'Desligado');
    assert.match(await copied(page), new RegExp(SECRET), 'desligada, o texto volta');
  });
  if (kind !== 'word') {
    test(`${kind}: imagem opaca sobre um trecho de foto em que a cor só muda aos poucos`, async () => {
      const page = await open(`${kind} suave`);
      const note = await deps.saveEdits(page, [opaque(102, 206, 158, 252)]);
      if (kind === 'pdf') assert.equal(note, '', 'com texto selecionável a perder, não conta');
      else assert.match(note, kind === 'photo' ? ROOM : NOTE[kind]); // na foto, a margem passa da borda do trecho
      assert.equal(recognized(page), kind !== 'pdf');
    });
  }
}
