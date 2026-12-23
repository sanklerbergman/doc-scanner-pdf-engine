// Avisos provisórios do cartão do resultado (#54): quando a nota aparece e quando saem "Tarjas conferidas" e "Sem
// metadados".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import dictionary from '../web/js/i18n-en.js';
import { pendingNotes } from '../web/js/pending-notes.js';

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

// [caso, páginas, arquivos, a nota aparece, "Tarjas conferidas" pode, "Sem metadados" pode, edições de todas as páginas]
const CASES = [
  ['só foto', [photo()], one, false, true, true],
  ['foto com tarja', [photo({ redactions: [RECT] })], one, false, true, true],
  ['foto e Word com tarja, um PDF por página', [photo({ redactions: [RECT] }), word({ redactions: [RECT] })], each, false, true, true],
  ['só Word sem imagem', [word()], one, false, true, true],
  ['Word com imagem', [picture()], one, false, true, false],
  ['Word com imagem e tarja', [picture({ redactions: [RECT] })], one, false, true, false],
  ['Word com imagem fora dos intervalos', [word(), picture()], () => [[0]], false, true, true],
  ['PDF inteiro sem mudança', whole, one, false, false, false],
  ['PDF inteiro, fora de ordem, com uma foto', [pdf(2), photo(), pdf(0), pdf(1)], one, false, false, false],
  ['dois PDFs inteiros juntos', [...whole, pdf(0, {}, { pages: [{}] })], one, false, false, false],
  ['PDF de uma página e foto, um PDF por página', [pdf(0, {}, { pages: [{}] }), photo()], each, false, false, false],
  ['PDF com tarja', [pdf(0, { redactions: [RECT] }), pdf(1), pdf(2)], one, true, false, false],
  ['PDF com texto trocado', [pdf(0), pdf(1, { redactions: [{ ...RECT, color: 'white', text: 'novo', size: 0.02 }] }), pdf(2)], one, true, false, false],
  ['foto com tarja junto de um PDF inteiro', [photo({ redactions: [RECT] }), ...whole], one, true, false, false],
  ['PDF com lista de tarjas vazia', [pdf(0, { redactions: [], edits: [] }), pdf(1), pdf(2)], one, false, false, false],
  ['uma página do PDF removida', [pdf(0), pdf(2)], one, true, false, false],
  ['um PDF por página', whole, each, true, false, false],
  ['PDF dividido por intervalos', whole, () => [[0, 1], [2]], true, false, false],
  ['intervalo que deixa uma página do PDF de fora', whole, () => [[0, 1]], true, false, false],
  ['PDF com edição', [pdf(0, { edits: [EDIT] }), pdf(1), pdf(2)], one, true, false, false],
  ['foto com edição', [photo({ edits: [EDIT] })], one, true, true, true],
  ['Word com edição', [word({ edits: [EDIT] })], one, true, true, true],
  ['edição em todas as páginas, só fotos', [photo(), photo()], one, true, true, true, [[[EDIT], [EDIT]]]],
  ['"em todas as páginas" desligado', [photo(), photo()], one, false, true, true, [[[], []]]],
];

for (const [name, list, split, note, redactions, metadata, extras] of CASES) {
  test(`cartão do resultado: ${name}`, () => {
    assert.deepEqual(pendingNotes(list, split(list), extras), { hidden: note ? NOTE : '', redactions, metadata });
  });
}

test('a nota do resultado em inglês', () => {
  assert.equal(dictionary[NOTE], "We can't guarantee yet that what you hid or removed is gone from the file. Until we fix this, don't share this PDF if it had data no one should see.");
});

test('o cartão e o leitor de tela usam as condições', () => {
  const app = readFileSync(new URL('../web/js/app.js', import.meta.url), 'utf8');
  assert.match(app, /const pending = pendingNotes\(list, groups, extras\);/);
  assert.match(app, /const covered = !redacted\.length \|\| !pending\.redactions \? '' : t\('Tarjas conferidas: não sobrou/);
  assert.match(app, /pending\.metadata && t\('Sem metadados'\)/);
  assert.match(app, /pending\.redactions && t\('Tarjas conferidas: nada sob elas'\)/);
  assert.match(app, /notes: \[pending\.hidden, /);
  assert.match(app, /announce\(\[ready, pending\.hidden, /);
});
