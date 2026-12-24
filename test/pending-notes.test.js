// Avisos provisórios do cartão do resultado (#54): quando a nota aparece e quando saem "Tarjas conferidas" e "Sem
// metadados".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import dictionary from '../web/js/i18n-en.js';
import { pendingNotes, coverNote, redactNote, unproven, unprovenCover } from '../web/js/pending-notes.js';

const NOTE = 'Ainda não garantimos que o que você escondeu ou removeu saiu do arquivo. Até corrigirmos, não compartilhe este PDF se ele tinha um dado que ninguém pode ver.';
const TIGHT = 'Tarja justa demais sobre uma imagem pode não esconder tudo. Antes de compartilhar, confira se há em volta do dado uma margem com quatro vezes a altura das letras dele. Se não houver, aumente a tarja e gere de novo. Se o dado for sensível, não compartilhe este PDF por enquanto.';
const OPENED = 'Nas imagens, cubra com folga: deixe em volta do dado uma margem com quatro vezes a altura das letras dele. Tarja justa demais pode não esconder tudo.';
const RECT = { x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.2 };
const EDIT = { type: 'rect', ...RECT };

const doc = { pages: [{}, {}, {}], clean: {} }; // passou pela limpeza ao abrir (pdf-trim.js)
const pdf = (index, more = {}, from = doc) => ({ kind: 'pdf', doc: from, index, ...more });
const whole = [pdf(0), pdf(1), pdf(2)];
const photo = (more = {}) => ({ kind: 'photo', ...more });
const word = (more = {}, items = [{ type: 'text' }]) => ({ kind: 'document', layout: { items }, ...more });
const picture = (more) => word(more, [{ type: 'text' }, { type: 'image' }]);
const one = (list) => [list.map((_, i) => i)];
const each = (list) => list.map((_, i) => [i]);

// [caso, páginas, arquivos, a nota aparece, o selo das tarjas aparece, "Sem metadados" pode, alguma edição tapou, edições de
// "em todas as páginas" por arquivo e posição]
const CASES = [
  ['só foto', [photo()], one, false, '', true],
  ['foto com tarja', [photo({ redactions: [RECT] })], one, false, 'folga', true],
  ['foto e Word com tarja, um PDF por página', [photo({ redactions: [RECT] }), word({ redactions: [RECT] })], each, false, 'folga', true],
  ['só Word sem imagem', [word()], one, false, '', true],
  ['Word com imagem', [picture()], one, false, '', true],
  ['Word com imagem e tarja', [picture({ redactions: [RECT] })], one, false, 'folga', true],
  ['Word com imagem fora dos intervalos', [word(), picture()], () => [[0]], false, '', true],
  ['PDF inteiro sem mudança', whole, one, false, '', true],
  ['PDF aberto pela versão anterior, sem a limpeza', [pdf(0, {}, { pages: [{}] })], one, false, '', false],
  ['PDF inteiro, fora de ordem, com uma foto', [pdf(2), photo(), pdf(0), pdf(1)], one, false, '', true],
  ['dois PDFs inteiros juntos', [...whole, pdf(0, {}, { pages: [{}], clean: {} })], one, false, '', true],
  ['PDF de uma página e foto, um PDF por página', [pdf(0, {}, { pages: [{}], clean: {} }), photo()], each, false, '', true],
  ['PDF com tarja', [pdf(0, { redactions: [RECT] }), pdf(1), pdf(2)], one, true, '', true],
  ['PDF com texto trocado', [pdf(0), pdf(1, { redactions: [{ ...RECT, color: 'white', text: 'novo', size: 0.02 }] }), pdf(2)], one, true, '', true],
  ['foto com tarja junto de um PDF inteiro', [photo({ redactions: [RECT] }), ...whole], one, true, 'folga', true],
  ['PDF com lista de tarjas vazia', [pdf(0, { redactions: [], edits: [] }), pdf(1), pdf(2)], one, false, '', true],
  ['uma página do PDF removida', [pdf(0), pdf(2)], one, true, '', true],
  ['um PDF por página', whole, each, true, '', true],
  ['PDF dividido por intervalos', whole, () => [[0, 1], [2]], true, '', true],
  ['intervalo que deixa uma página do PDF de fora', whole, () => [[0, 1]], true, '', true],
  ['PDF com edição', [pdf(0, { edits: [EDIT] }), pdf(1), pdf(2)], one, false, '', true],
  ['foto com edição', [photo({ edits: [EDIT] })], one, true, '', true],
  ['Word com edição', [word({ edits: [EDIT] })], one, true, '', true],
  ['foto com lista de edições vazia', [photo({ edits: [] })], one, false, '', true, false, [[[]]]],
  ['foto com tarja e edição', [photo({ redactions: [RECT], edits: [EDIT] })], one, true, 'folga', true],
  ['foto em que uma edição tapou', [photo({ edits: [EDIT] })], one, true, '', true, true],
  ['Word com imagem, tarja e edição que tapou', [picture({ redactions: [RECT], edits: [EDIT] })], one, true, 'folga', true, true],
  ['Word com imagem sem tarja, junto de um sem imagem com tarja', [picture(), word({ redactions: [RECT] })], one, false, 'tarjas', true],
  ['Word sem imagem própria, com uma posta no Editar, e tarja', [word({ redactions: [RECT], edits: [{ type: 'image', ...RECT }] })], one, true, 'folga', true],
  ['foto e Word sem imagem, os dois com tarja', [photo({ redactions: [RECT] }), word({ redactions: [RECT] })], one, false, 'folga', true],
  ['foto com tarja, junto de um PDF com tarja', [photo({ redactions: [RECT] }), pdf(0, { redactions: [RECT] }), pdf(1), pdf(2)], one, true, 'folga', true],
  ['foto com tarja fora dos intervalos', [photo(), photo({ redactions: [RECT] })], () => [[0]], false, '', true],
  ['foto e Word, edição só na foto, tarja só no Word', [photo({ edits: [EDIT] }), word({ redactions: [RECT] })], one, true, 'tarjas', true, true],
  ['duas fotos, edição só na segunda, um PDF por página', [photo(), photo({ edits: [EDIT] })], each, true, '', true],
  ['duas fotos, a que tem edição fora dos intervalos', [photo(), photo({ edits: [EDIT] })], () => [[0]], false, '', true],
  ['foto numerada em "em todas as páginas"', [photo()], one, true, '', true, false, [[[EDIT]]]],
  ['PDF inteiro numerado em "em todas as páginas"', whole, one, false, '', true, false, [[[EDIT], [EDIT], [EDIT]]]],
  ['foto com edição que não tapa, junto de um PDF inteiro', [photo({ edits: [EDIT] }), ...whole], one, true, '', true],
  ['PDF em que uma edição tapou', [pdf(0, { edits: [EDIT] }), pdf(1), pdf(2)], one, true, '', true, true],
  ['foto em que uma edição tapou, junto de um PDF inteiro', [photo({ edits: [EDIT] }), ...whole], one, true, '', true, true],
];

const SEALS = {
  '': ['', ''],
  folga: ['', ''], // tarja em página com imagem: a nota dela, sem o selo
  tarjas: ['Tarjas conferidas: nada sob elas', 'Tarjas conferidas: não sobrou texto embaixo delas.'],
};
for (const [name, list, split, note, kind, metadata, covered, extras] of CASES) {
  test(`cartão do resultado: ${name}`, () => {
    assert.deepEqual(pendingNotes(list, split(list), covered, extras), { hidden: note ? NOTE : '', tight: /folga/.test(kind) ? TIGHT : '', seal: SEALS[kind][0], spoken: SEALS[kind][1], metadata });
  });
}

test('a nota do resultado em inglês', () => {
  assert.equal(dictionary[NOTE], "We can't guarantee yet that what you hid or removed is gone from the file. Until we fix this, don't share this PDF if it had data no one should see.");
});

test('a cópia recusada por falta da medida, em inglês', () => {
  assert.equal(dictionary['Não deu para conferir o que as edições taparam na página {n}: o texto não foi copiado. Tente de novo.'],
    "Couldn't check what the edits covered on page {n}: the text was not copied. Try again.");
});

test('o aviso ao tapar: em página de PDF, que ela sai como imagem; em foto e Word, nenhum', () => {
  assert.equal(coverNote(photo()), '');
  assert.equal(coverNote(word()), '');
  assert.equal(coverNote(pdf(0)), 'Esta página vai sair como imagem, e o texto dela deixa de ser selecionável.');
  assert.equal(dictionary[coverNote(pdf(0))], 'This page will come out as an image, and its text will no longer be selectable.');
});

test('a tarja sobre imagem: o aviso ao abrir em foto e em Word com imagem; em PDF, só o dele; em Word sem imagem, nenhum', () => {
  const PDF = 'Ainda não garantimos que o que você esconder aqui saia do PDF. Até corrigirmos, não compartilhe um PDF com dado escondido.';
  assert.deepEqual([photo(), picture(), { kind: 'document' }, word({ edits: [{ type: 'image', ...RECT }] }), word({ edits: [EDIT] }), word(), pdf(0)].map(redactNote), [OPENED, OPENED, OPENED, OPENED, '', '', PDF]);
  assert.equal(dictionary[OPENED], 'On images, cover generously: leave a margin around the data four times as tall as its letters. A redaction that is too tight may not hide everything.');
  assert.equal(dictionary[TIGHT], 'A redaction that is too tight over an image may not hide everything. Before sharing, check that there is a margin around the data four times as tall as its letters. If not, enlarge the redaction and create the PDF again. If the data is sensitive, do not share this PDF for now.');
});

test('o aviso à vista: no Editar, em toda página; no Tarjar, só em página de PDF', () => {
  for (const page of [photo(), word(), pdf(0)]) assert.equal(unprovenCover(page), true, page.kind);
  assert.deepEqual([photo(), word(), pdf(0)].map(unproven), [false, false, true]);
});

test('as frases que prometiam a conferência do que foi tapado não existem mais no app, em português nem em inglês', () => {
  const files = ['index.html', 'en/index.html', 'js/app.js', 'js/viewer.js', 'js/editor.js', 'js/pending-notes.js', 'js/i18n-en.js'];
  for (const file of files) {
    assert.doesNotMatch(readFileSync(new URL(`../web/${file}`, import.meta.url), 'utf8'),
      /nem sob o que você tapou|O que você tapou sai do PDF|or under what you covered|What you covered is removed/, file);
  }
});

test('o cartão e o leitor de tela usam as condições', () => {
  const app = readFileSync(new URL('../web/js/app.js', import.meta.url), 'utf8');
  assert.match(app, /const pending = pendingNotes\(list, groups, covers\.some\(.*\), extras\);/);
  assert.match(app, /pending\.metadata && t\('Sem metadados'\)/);
  assert.match(app, /^ {6}pending\.seal,$/m);
  assert.match(app, /notes: \[pending\.hidden, pending\.tight, signedOver, /);
  assert.match(app, /announce\(\[ready, pending\.hidden, pending\.tight, locked, pending\.spoken, /);
});
