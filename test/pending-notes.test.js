// Avisos provisórios do cartão do resultado (#54): quando a nota aparece e quando saem "Tarjas conferidas" e "Sem
// metadados".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import dictionary from '../web/js/i18n-en.js';
import { pendingNotes, coverNote } from '../web/js/pending-notes.js';

const NOTE = 'Ainda não garantimos que o que você escondeu ou removeu saiu do arquivo. Até corrigirmos, não compartilhe este PDF se ele tinha um dado que ninguém pode ver.';
const RECT = { x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.2 };
const EDIT = { type: 'rect', ...RECT };

const doc = { pages: [{}, {}, {}] };
const pdf = (index, more = {}, from = doc) => ({ kind: 'pdf', doc: from, index, ...more });
const whole = [pdf(0), pdf(1), pdf(2)];
const photo = (more = {}) => ({ kind: 'photo', ...more });
const word = (more = {}, items = [{ type: 'text' }]) => ({ kind: 'document', layout: { items }, ...more });
const picture = (more) => word(more, [{ type: 'text' }, { type: 'image' }]);
const one = (list) => [list.map((_, i) => i)];
const each = (list) => list.map((_, i) => [i]);

// [caso, páginas, arquivos, a nota aparece, o selo (tarjas, tapado ou nenhum), "Sem metadados" pode, alguma edição tapou]
const CASES = [
  ['só foto', [photo()], one, false, '', true],
  ['foto com tarja', [photo({ redactions: [RECT] })], one, false, 'tarjas', true],
  ['foto e Word com tarja, um PDF por página', [photo({ redactions: [RECT] }), word({ redactions: [RECT] })], each, false, 'tarjas', true],
  ['só Word sem imagem', [word()], one, false, '', true],
  ['Word com imagem', [picture()], one, false, '', true],
  ['Word com imagem e tarja', [picture({ redactions: [RECT] })], one, false, 'tarjas', true],
  ['Word com imagem fora dos intervalos', [word(), picture()], () => [[0]], false, '', true],
  ['PDF inteiro sem mudança', whole, one, false, '', false],
  ['PDF inteiro, fora de ordem, com uma foto', [pdf(2), photo(), pdf(0), pdf(1)], one, false, '', false],
  ['dois PDFs inteiros juntos', [...whole, pdf(0, {}, { pages: [{}] })], one, false, '', false],
  ['PDF de uma página e foto, um PDF por página', [pdf(0, {}, { pages: [{}] }), photo()], each, false, '', false],
  ['PDF com tarja', [pdf(0, { redactions: [RECT] }), pdf(1), pdf(2)], one, true, '', false],
  ['PDF com texto trocado', [pdf(0), pdf(1, { redactions: [{ ...RECT, color: 'white', text: 'novo', size: 0.02 }] }), pdf(2)], one, true, '', false],
  ['foto com tarja junto de um PDF inteiro', [photo({ redactions: [RECT] }), ...whole], one, true, '', false],
  ['PDF com lista de tarjas vazia', [pdf(0, { redactions: [], edits: [] }), pdf(1), pdf(2)], one, false, '', false],
  ['uma página do PDF removida', [pdf(0), pdf(2)], one, true, '', false],
  ['um PDF por página', whole, each, true, '', false],
  ['PDF dividido por intervalos', whole, () => [[0, 1], [2]], true, '', false],
  ['intervalo que deixa uma página do PDF de fora', whole, () => [[0, 1]], true, '', false],
  ['PDF com edição', [pdf(0, { edits: [EDIT] }), pdf(1), pdf(2)], one, false, '', false],
  ['foto com edição', [photo({ edits: [EDIT] })], one, false, '', true],
  ['Word com edição', [word({ edits: [EDIT] })], one, false, '', true],
  ['foto em que uma edição tapou', [photo({ edits: [EDIT] })], one, false, 'tapado', true, true],
  ['Word com imagem, tarja e edição que tapou', [picture({ redactions: [RECT], edits: [EDIT] })], one, false, 'tapado', true, true],
  ['PDF em que uma edição tapou', [pdf(0, { edits: [EDIT] }), pdf(1), pdf(2)], one, true, '', false, true],
  ['foto em que uma edição tapou, junto de um PDF inteiro', [photo({ edits: [EDIT] }), ...whole], one, true, '', false, true],
];

const SEALS = {
  '': ['', ''],
  tarjas: ['Tarjas conferidas: nada sob elas', 'Tarjas conferidas: não sobrou texto embaixo delas.'],
  tapado: ['Conferido: nada sob as tarjas nem sob o que você tapou', 'Conferido: nada sob as tarjas nem sob o que você tapou.'],
};
for (const [name, list, split, note, kind, metadata, covered] of CASES) {
  test(`cartão do resultado: ${name}`, () => {
    assert.deepEqual(pendingNotes(list, split(list), covered), { hidden: note ? NOTE : '', seal: SEALS[kind][0], spoken: SEALS[kind][1], metadata });
  });
}

test('a nota do resultado em inglês', () => {
  assert.equal(dictionary[NOTE], "We can't guarantee yet that what you hid or removed is gone from the file. Until we fix this, don't share this PDF if it had data no one should see.");
});

test('a cópia recusada por falta da medida, em inglês', () => {
  assert.equal(dictionary['Não deu para conferir o que as edições taparam na página {n}: o texto não foi copiado. Tente de novo.'],
    "Couldn't check what the edits covered on page {n}: the text was not copied. Try again.");
});

test('o aviso ao tapar: em foto e Word, que saiu do PDF; em página de PDF, só que ela sai como imagem', () => {
  assert.equal(coverNote(photo()), 'O que você tapou sai do PDF.');
  assert.equal(coverNote(word()), 'O que você tapou sai do PDF.');
  assert.equal(coverNote(pdf(0)), 'Esta página vai sair como imagem, e o texto dela deixa de ser selecionável.');
  assert.equal(dictionary[coverNote(photo())], 'What you covered is removed from the PDF.');
  assert.equal(dictionary[coverNote(pdf(0))], 'This page will come out as an image, and its text will no longer be selectable.');
});

test('o cartão e o leitor de tela usam as condições', () => {
  const app = readFileSync(new URL('../web/js/app.js', import.meta.url), 'utf8');
  assert.match(app, /const pending = pendingNotes\(list, groups, covers\.some\(/);
  assert.match(app, /pending\.metadata && t\('Sem metadados'\)/);
  assert.match(app, /^ {6}pending\.seal,$/m);
  assert.match(app, /notes: \[pending\.hidden, /);
  assert.match(app, /announce\(\[ready, pending\.hidden, locked, pending\.spoken, /);
});
