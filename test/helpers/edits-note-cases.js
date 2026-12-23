// O que o app diz de um arquivo com edição do Editar em foto e Word (#81), do arquivo aberto ao cartão do resultado, em
// português e em inglês (um arquivo de teste por idioma: edits-note-*.test.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app, deps, open, add, generate, said, allPages, words, box, COVER, KEEP } from './cover-flow.js';

const TEXTS = {
  pt: {
    note: 'Ainda não garantimos que o que você escondeu ou removeu saiu do arquivo. Até corrigirmos, não compartilhe este PDF se ele tinha um dado que ninguém pode ver.',
    seal: 'Tarjas conferidas: nada sob elas',
    spoken: 'Tarjas conferidas: não sobrou texto embaixo delas.',
    image: 'Esta página vai sair como imagem, e o texto dela deixa de ser selecionável.',
    noText: 'Esta página vai sair como imagem, sem texto. Para o texto continuar pesquisável, ligue o OCR nos ajustes.',
    promise: /sob o que você tapou|O que você tapou sai do PDF/,
  },
  en: {
    note: "We can't guarantee yet that what you hid or removed is gone from the file. Until we fix this, don't share this PDF if it had data no one should see.",
    seal: 'Redactions checked: nothing underneath',
    spoken: 'Redactions checked: no text is left under them.',
    image: 'This page will come out as an image, and its text will no longer be selectable.',
    noText: 'This page will come out as an image, without text. To keep the text searchable, turn on OCR in the settings.',
    promise: /under what you covered|What you covered is removed/,
  },
};
const MARK = { ...box(34, 308, 170, 340), color: 'black' };

// [caso, páginas, a página editada e as edições dela, páginas com tarja, a nota aparece, um PDF por página]
const CASES = ['photo', 'word'].flatMap((kind) => [
  [`${kind} sem edição`, [kind], null, [], false],
  [`${kind} sem edição, com tarja`, [kind], null, [0], false],
  [`${kind} com algo tapado`, [kind], [0, COVER['imagem opaca']], [], true],
  [`${kind} com algo tapado e tarja`, [kind], [0, COVER['imagem opaca']], [0], true],
  [`${kind} só com numeração e rubrica`, [kind], [0, KEEP['numeração e rubrica em margem vazia']], [], true],
  [`${kind} só com numeração e rubrica, e tarja`, [kind], [0, KEEP['numeração e rubrica em margem vazia']], [0], true],
]).concat([
  ['foto e Word, algo tapado só na foto', ['photo', 'word'], [0, COVER['imagem opaca']], [], true],
  ['foto e Word, algo tapado só no Word, tarja na foto', ['photo', 'word'], [1, COVER['imagem opaca']], [0], true],
  ['duas fotos, edição só na primeira', ['photo', 'photo'], [0, KEEP['numeração e rubrica em margem vazia']], [], true],
  ['duas fotos, edição só na segunda, tarja na primeira', ['photo', 'photo'], [1, COVER['imagem opaca']], [0], true],
  ['duas fotos, edição só na segunda, um PDF por página', ['photo', 'photo'], [1, COVER['imagem opaca']], [], true, true],
  ['duas fotos sem edição, tarja na segunda', ['photo', 'photo'], null, [1], false],
]);

/** @param {'pt' | 'en'} lang */
export function editsNoteCases(lang) {
  const text = TEXTS[lang];
  const stamps = [];
  // O selo entra num <span> novo a cada resultado: guarda os que o app cria.
  let watching = false;
  const watch = () => {
    if (watching) return;
    watching = true;
    const create = document.createElement;
    document.createElement = (tag) => {
      const node = create(tag);
      if (tag === 'span') stamps.push(node);
      return node;
    };
  };
  /** Gera e confere o cartão e o que o leitor de tela ouve. */
  const check = async (choice, { note, seal }) => {
    watch();
    stamps.length = 0;
    await generate(choice);
    const shown = stamps.filter((node) => /\bstamp\b/.test(node.className)).map((node) => node.textContent);
    const notes = app.find('#result-notes').textContent;
    assert.equal(notes.includes(text.note), note, `nota no cartão: ${notes}`);
    assert.equal(said().includes(text.note), note, `nota falada: ${said()}`);
    assert.equal(shown.includes(text.seal), seal, `selo: ${shown}`);
    assert.equal(said().includes(text.spoken), seal, `selo falado: ${said()}`);
    assert.doesNotMatch([...shown, notes, said()].join(' '), text.promise);
  };
  const openAll = async (kinds) => {
    const pages = [await open(kinds[0])];
    for (const kind of kinds.slice(1)) {
      await add(kind);
      pages.push(deps.step(null, pages.length + 1).page);
    }
    return pages;
  };

  for (const [name, kinds, edited, redacted, note, each] of CASES) {
    test(`${lang}: ${name}`, async () => {
      const pages = await openAll(kinds);
      for (const i of redacted) await deps.saveRedactions(pages[i], [{ ...MARK }]);
      if (edited) {
        const [page, list] = [pages[edited[0]], edited[1]()];
        assert.equal(await deps.coverNote(page, list), '', 'durante a edição');
        assert.equal(await deps.saveEdits(page, list), '', 'ao aplicar');
        assert.doesNotMatch(said(), text.promise);
      }
      await check(each ? { '#output-mode': 'each' } : {}, { note, seal: redacted.length > 0 });
    });
  }
  for (const kind of ['photo', 'word']) {
    test(`${lang}: ${kind} só com a numeração de "em todas as páginas"`, async () => {
      await open(kind);
      allPages(({ position }) => [words(`${position} de 1`, 10, 250, 376)]);
      await check({}, { note: true, seal: false });
      allPages(null);
      await check({}, { note: false, seal: false });
    });
  }
  test(`${lang}: página de PDF continua como estava`, async () => {
    const [page] = await openAll(['pdf']);
    await check({}, { note: false, seal: false });
    assert.equal(await deps.saveEdits(page, KEEP['numeração e rubrica em margem vazia']()), '');
    await check({}, { note: false, seal: false });
    await deps.saveEdits(page, []);
    allPages(({ position }) => [words(`${position} de 1`, 10, 250, 376)]);
    await check({}, { note: false, seal: false });
    allPages(null);
    const list = COVER['imagem opaca']();
    assert.equal(await deps.coverNote(page, list), text.image);
    assert.equal(await deps.saveEdits(page, list), text.noText, 'com o OCR desligado');
    await check({}, { note: true, seal: false });
    await deps.saveEdits(page, []);
    await deps.saveRedactions(page, [{ ...MARK }]);
    await check({}, { note: true, seal: false });
  });
}
