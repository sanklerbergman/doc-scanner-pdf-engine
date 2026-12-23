// Aviso fixo do Editar (página de PDF, foto e Word), #54: nos dois idiomas, à vista assim que o modo abre e fora dele
// escondido.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setupEditor } from '../web/js/editor.js';
import { installDom } from './helpers/dom.js';

const read = (path) => readFileSync(new URL(`../web/${path}`, import.meta.url), 'utf8');
const noteOf = (html, id) => html.match(new RegExp(`<p id="${id}" class="edit-note" hidden>([^<]*)</p>`))?.[1];

test('aviso do Editar: o texto em português e em inglês, ligado à barra de ferramentas', () => {
  for (const [file, text] of [
    ['index.html', 'Ainda não garantimos que o que você esconder aqui saia do PDF. Até corrigirmos, não compartilhe um PDF com dado escondido.'],
    ['en/index.html', "We can't guarantee yet that what you hide here is removed from the PDF. Until we fix this, don't share a PDF with hidden data."],
  ]) {
    const html = read(file);
    assert.equal(noteOf(html, 'edit-note'), text, file);
    assert.equal(noteOf(html, 'redact-note'), undefined, `${file}: só no Editar`);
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

test('aviso do Editar: aparece ao abrir em página de PDF, foto e Word, com ou sem edição, e some ao fechar', async (context) => {
  const { find, editor } = openEditor(context);
  const note = find('#edit-note');
  for (const kind of ['pdf', 'photo', 'document']) {
    for (const edits of [undefined, [EDIT]]) {
      const name = `${kind}, ${edits ? 'com' : 'sem'} edição`;
      await editor.open({ kind, edits }, BASE, () => true);
      assert.equal(note.hidden, false, `à vista ao abrir (${name})`);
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
