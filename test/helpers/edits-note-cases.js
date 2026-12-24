// O que o app diz de um arquivo com edição do Editar em foto e Word (#81), do arquivo aberto ao cartão do resultado, em
// português e em inglês (um arquivo de teste por idioma: edits-note-*.test.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDocx, p, drawing } from './docx.js';
import { jpegOf, makeCanvas } from './canvas.js';
import { app, deps, open, add, generate, said, until, allPages, words, box, COVER, KEEP } from './cover-flow.js';

const TEXTS = {
  pt: {
    note: 'Ainda não garantimos que o que você escondeu ou removeu saiu do arquivo. Até corrigirmos, não compartilhe este PDF se ele tinha um dado que ninguém pode ver.',
    seal: 'Tarjas conferidas: nada sob elas',
    spoken: 'Tarjas conferidas: não sobrou texto embaixo delas.',
    image: 'Esta página vai sair como imagem, e o texto dela deixa de ser selecionável.',
    noText: 'Esta página vai sair como imagem, sem texto. Para o texto continuar pesquisável, ligue o OCR nos ajustes.',
    opened: 'Nas imagens, cubra com folga: deixe em volta do dado uma margem com quatro vezes a altura das letras dele. Tarja justa demais pode não esconder tudo.',
    applied: ['Página 1: 1 tarja.', /apagado do PDF/, /encontrado/],
    tight: 'Tarja justa demais sobre uma imagem pode não esconder tudo. Antes de compartilhar, confira se há em volta do dado uma margem com quatro vezes a altura das letras dele. Se não houver, aumente a tarja e gere de novo. Se o dado for sensível, não compartilhe este PDF por enquanto.',
    promise: /sob o que você tapou|O que você tapou sai do PDF/,
  },
  en: {
    note: "We can't guarantee yet that what you hid or removed is gone from the file. Until we fix this, don't share this PDF if it had data no one should see.",
    seal: 'Redactions checked: nothing underneath',
    spoken: 'Redactions checked: no text is left under them.',
    image: 'This page will come out as an image, and its text will no longer be selectable.',
    noText: 'This page will come out as an image, without text. To keep the text searchable, turn on OCR in the settings.',
    opened: 'On images, cover generously: leave a margin around the data four times as tall as its letters. A redaction that is too tight may not hide everything.',
    applied: ['Page 1: 1 redaction.', /erased from the PDF/, /item found/],
    tight: 'A redaction that is too tight over an image may not hide everything. Before sharing, check that there is a margin around the data four times as tall as its letters. If not, enlarge the redaction and create the PDF again. If the data is sensitive, do not share this PDF for now.',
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
  ['Word com imagem sem edição, com tarja', ['word com imagem'], null, [0], false],
  ['foto e Word sem imagem, tarja nos dois', ['photo', 'word'], null, [0, 1], false],
  ['foto e Word sem imagem, tarja só no Word', ['photo', 'word'], null, [1], false],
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
  const check = async (choice, { note, seal, tight = false }) => {
    watch();
    stamps.length = 0;
    await generate(choice);
    const shown = stamps.filter((node) => /\bstamp\b/.test(node.className)).map((node) => node.textContent);
    const notes = app.find('#result-notes').textContent;
    assert.equal(notes.includes(text.note), note, `nota no cartão: ${notes}`);
    assert.equal(said().includes(text.note), note, `nota falada: ${said()}`);
    assert.equal(notes.includes(text.tight), tight, `nota da tarja no cartão: ${notes}`);
    assert.equal(said().includes(text.tight), tight, `nota da tarja falada: ${said()}`);
    if (note && tight) for (const all of [notes, said()]) assert.ok(all.indexOf(text.note) < all.indexOf(text.tight), 'a nota antiga antes');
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
      const placed = edited ? edited[1]() : [];
      const tight = redacted.some((i) => kinds[i] !== 'word' || (edited?.[0] === i && placed.some(({ type }) => type === 'image'))); // o Word destes casos só tem a imagem do Editar
      for (const i of redacted) await deps.saveRedactions(pages[i], [{ ...MARK }]);
      if (edited) {
        const [page, list] = [pages[edited[0]], placed];
        assert.equal(await deps.coverNote(page, list), '', 'durante a edição');
        assert.equal(await deps.saveEdits(page, list), '', 'ao aplicar');
        assert.doesNotMatch(said(), text.promise);
      }
      await check(each ? { '#output-mode': 'each' } : {}, { note, seal: redacted.length > 0 && !tight, tight });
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
  for (const [kind, plain] of [['photo', true], ['word com imagem', true], ['word', false]]) {
    test(`${lang}: ao aplicar a tarja, ${kind}: ${plain ? 'só a conta das tarjas' : 'como antes'}`, async () => {
      const [page] = await openAll([kind]);
      await deps.saveRedactions(page, [{ ...MARK }]);
      assert.ok(said().startsWith(text.applied[0]), said());
      assert.equal(text.applied[1].test(said()), !plain, said());
    });
  }
  for (const image of [true, false]) {
    test(`${lang}: procurar dados numa página do Word ${image ? 'com' : 'sem'} imagem: o aviso da folga ${image ? 'aparece' : 'não aparece'} na janela`, async () => {
      const body = `${image ? `<w:p>${drawing('rIdFoto', 40, 20)}</w:p>` : ''}${p('CPF 529.982.247-25')}`;
      await open('word', 1, new File([makeDocx(image ? { body, rels: [['rIdFoto', 'image', 'media/foto.jpg']], extra: { 'word/media/foto.jpg': jpegOf(makeCanvas(40, 20)) } } : { body })], 'dados.docx'));
      app.find('#status').textContent = '';
      await app.find('#find-data').fire('click');
      await until(() => text.applied[2].test(said()), 'procurar');
      assert.equal(app.find('#find-summary').textContent.endsWith(` ${text.opened}`), image, app.find('#find-summary').textContent);
      assert.equal(app.find('#find-summary').textContent.includes(text.opened), image);
    });
  }
  test(`${lang}: foto com tarja junto de uma página de PDF com tarja: as duas notas, sem selo`, async () => {
    const pages = await openAll(['photo', 'pdf']);
    for (const page of pages) await deps.saveRedactions(page, [{ ...MARK }]);
    await check({}, { note: true, seal: false, tight: true });
  });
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
