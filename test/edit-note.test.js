// Aviso fixo do Editar, em toda página (#81), e do Tarjar, do Substituir e do Trocar texto, em página de PDF (#54), em foto e em Word com imagem: nos
// dois idiomas, à vista assim que o modo abre e fora dele escondido.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import dictionary from '../web/js/i18n-en.js';
import { setupEditor } from '../web/js/editor.js';
import { setupViewer } from '../web/js/viewer.js';
import { installDom } from './helpers/dom.js';

const read = (path) => readFileSync(new URL(`../web/${path}`, import.meta.url), 'utf8');
const OPENED = 'Nas imagens, cubra com folga: deixe em volta do dado uma margem com quatro vezes a altura das letras dele. Tarja justa demais pode não esconder tudo.';
const PDF = 'Ainda não garantimos que o que você esconder aqui saia do PDF. Até corrigirmos, não compartilhe um PDF com dado escondido.';
const noteOf = (html, id) => html.match(new RegExp(`<p id="${id}" class="edit-note" hidden>([^<]*)</p>`))?.[1];

test('aviso do Editar e do Tarjar: o texto em português e em inglês, ligado à barra de ferramentas', () => {
  for (const [file, text] of [
    ['index.html', 'Ainda não garantimos que o que você esconder aqui saia do PDF. Até corrigirmos, não compartilhe um PDF com dado escondido.'],
    ['en/index.html', "We can't guarantee yet that what you hide here is removed from the PDF. Until we fix this, don't share a PDF with hidden data."],
  ]) {
    const html = read(file);
    assert.equal(noteOf(html, 'edit-note'), text, file);
    assert.equal(noteOf(html, 'redact-note'), text, `${file}, Tarjar`);
    assert.match(html, /<div id="edit-tools"[^>]* aria-describedby="edit-note"/, file);
  }
});

// O editor com o DOM de mentira. missing: seletores que a página não tem.
function openEditor(context, missing = []) {
  const { find, element } = installDom(context, missing);
  const zoom = { attach() {}, detach() {}, view() {}, layout() {} };
  return { find, editor: setupEditor({ stage: element(), hint: element(), save() {}, confirm() {}, leave() {}, zoom }) };
}
const BASE = { blob: new Blob([]), width: 595, height: 842 };
const EDIT = { type: 'rect', x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.2, color: '#000000', width: 2, order: 1 };

test('aviso do Editar: aparece em página de PDF, foto e Word, com ou sem edição; some ao fechar', async (context) => {
  const { find, editor } = openEditor(context);
  const note = find('#edit-note');
  for (const kind of ['pdf', 'photo', 'document']) {
    for (const edits of [undefined, [EDIT]]) {
      const name = `${kind}, ${edits ? 'com' : 'sem'} edição`;
      await editor.open({ kind, edits }, BASE, () => true);
      assert.equal(note.hidden, false, `ao abrir (${name})`);
      assert.equal(find('#edit-tools').getAttribute('aria-describedby'), 'edit-note', name);
      editor.close();
      assert.equal(note.hidden, true, `escondido fora do Editar (${name})`);
    }
  }
});

test('aba aberta com a página da versão anterior, sem o aviso: o Editar abre e fecha', async (context) => {
  const { find, editor } = openEditor(context, ['#edit-note']);
  await editor.open({ kind: 'pdf' }, BASE, () => true);
  assert.equal(find('#edit').hidden, false, 'aberto');
  assert.equal(find('#edit-tools').hidden, false, 'com as ferramentas');
  editor.close();
  assert.equal(find('#edit').hidden, true, 'fechado');
});

// A tela cheia com o DOM de mentira e uma página aberta.
function openViewer(context, kind, missing = [], mark = {}, layout = undefined) {
  const { find } = installDom(context, missing);
  const blob = async () => new Blob([]);
  const page = { kind, layout, rotation: 0, thumbUrl: '', redactions: [{ x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.2, text: 'novo', ...mark }] };
  const viewer = setupViewer({
    renderProcessed: blob, renderPlain: blob, canCrop: () => false, canCopy: () => true, redactHint: () => 'dica',
    saveRedactions: async () => '', textTargets: async () => [], step: () => null, onClose() {},
  });
  viewer.open(page, 'Página 1 de 1');
  return { find };
}

const items = (...types) => ({ items: types.map((type) => ({ type })) });
for (const [name, kind, text, layout] of [['de PDF', 'pdf', PDF], ['de foto', 'photo', OPENED], ['de Word com imagem', 'document', OPENED, items('text', 'image')], ['de Word sem imagem', 'document', '', items('text')]]) {
  const shown = !!text;
  test(`aviso do Tarjar e do Trocar texto: ${shown ? 'à vista' : 'não aparece'} em página ${name}`, async (context) => {
    const { find } = openViewer(context, kind, [], {}, layout);
    const note = find('#redact-note');
    for (const button of ['#viewer-redact', '#viewer-replace']) {
      await find(button).fire('click');
      assert.equal(find('#redact').hidden, false, `${button} abre o Tarjar`);
      assert.equal(note.hidden, !shown, button);
      assert.equal(note.textContent, text, button);
      assert.equal(find('#viewer-redact-actions').getAttribute('aria-describedby'), shown ? 'redact-note' : null, button);
      await find('#redact-write').fire('click');
      assert.equal(note.hidden, !shown, `${button}, com o painel do texto por cima da tarja`);
      await find('#redact-apply').fire('click');
      assert.equal(note.hidden, true, 'some ao aplicar');
    }
    await find('#viewer-redact').fire('click');
    await find('#viewer').fire('close');
    assert.equal(note.hidden, true, 'some ao fechar');
  });
}

test('aba aberta com a página da versão anterior, sem o aviso: o Tarjar abre e aplica', async (context) => {
  const { find } = openViewer(context, 'pdf', ['#redact-note']);
  await find('#viewer-redact').fire('click');
  assert.equal(find('#redact').hidden, false);
  await find('#redact-apply').fire('click');
  assert.equal(find('#redact').hidden, true);
});

test('dica do Tarjar: em página de PDF, com o resto; em foto e Word com imagem, só como marcar; em Word sem imagem, como antes', () => {
  const app = read('js/app.js');
  const [, pdf, image, other] = app.match(/redactHint: \(page\) => \(page\.kind === 'pdf'\s*\? t\('([^']*)'\)\s*: hasImage\(page\) \? t\('([^']*)'\) : t\('([^']*)'\)\)/);
  assert.equal(pdf, 'Arraste sobre o que esconder. Esta página é de um PDF: com tarja, ela sai como imagem, e o texto dela deixa de ser selecionável.');
  assert.equal(dictionary[pdf], 'Drag over what to hide. This page is from a PDF: with a redaction, it comes out as an image, and its text is no longer selectable.');
  assert.equal(image, 'Arraste sobre o que esconder.');
  assert.equal(dictionary[image], 'Drag over what to hide.');
  assert.match(other, /O que fica sob a tarja é apagado do PDF, não só coberto/);
});

test('texto por cima da tarja e texto trocado: em página de PDF, foto e Word com imagem a explicação só fala da medida; em Word sem imagem, também do que sai', async (context) => {
  for (const [kind, size, note, layout] of [
    ['pdf', undefined, 'Para a letra ficar menor, deixe a tarja mais baixa.'],
    ['pdf', 0.02, 'Se o texto for mais comprido, a tarja cresce para a direita.'],
    ['photo', undefined, 'Para a letra ficar menor, deixe a tarja mais baixa.'],
    ['photo', 0.02, 'Se o texto for mais comprido, a tarja cresce para a direita.'],
    ['document', 0.02, 'Se o texto for mais comprido, a tarja cresce para a direita.', items('text', 'image')],
    ['document', undefined, 'O que está embaixo da tarja é apagado do PDF, e este texto vai no lugar, do maior tamanho que cabe nela. Para a letra ficar menor, deixe a tarja mais baixa.', items('text')],
    ['document', 0.02, 'O texto original sai do PDF, e este vai no lugar, com a letra do mesmo tamanho. Se ele for mais comprido, a tarja cresce para a direita.', items('text')],
  ]) {
    const { find } = openViewer(context, kind, [], { size }, layout);
    await find('#viewer-redact').fire('click');
    await find('#redact-write').fire('click');
    assert.equal(find('#redact-text-note').textContent, note, `${kind} ${size}`);
  }
});

test('em página de PDF, foto e Word com imagem, a tarja branca e o aviso de aplicar não falam do que sai do arquivo', () => {
  assert.match(read('js/viewer.js'), /noteFor\(page\) \? t\('Tarja branca\.'\) : t\('Tarja branca: /);
  assert.match(read('js/app.js'), /redactNote\(page\) \? plural\(list\.length, 'Página \{page\}: \{n\} tarja\.', 'Página \{page\}: \{n\} tarjas\.', \{ page: index \}\)/);
});
