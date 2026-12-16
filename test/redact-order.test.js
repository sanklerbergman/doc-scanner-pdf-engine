// O que é feito depois fica por cima (#52): cada tarja e cada edição guardam a ordem de criação (order). A tarja apaga o
// original e as edições criadas antes dela; a edição criada depois fica por cima dela, inteira, na tela e no PDF.
// Os exemplos da issue (Word e foto), a conferência das tarjas, o PDF/A, a prévia, "em todas as páginas" e o Desfazer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stackLayers, redactEdits, nextOrder, isAbove, coversOf, editCharacters } from '../web/js/edits.js';
import { textEdit, paintStack } from '../web/js/edit-text.js';
import { redactLayout, textUnderRedactions } from '../web/js/redact.js';
import { layoutPage, pageCovers, redactedEdits } from '../web/js/pdf.js';
import { embedFonts } from '../web/js/pdfa-fonts.js';
import { textWidth } from '../web/js/fonts.js';
import { buildPdf } from './helpers/qpdf.js';

const fixture = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');
const hex = (text) => `<${[...text].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')}>`;
const BOX = /q 0 0 0 rg [\d. ]+ re f Q/g;

// ---------- Página de Word com "CPF 123.456.789-09" ----------

const WORD = {
  width: 595.28, height: 841.89,
  items: [
    { type: 'text', x: 72, y: 100, text: 'CPF 123.456.789-09', font: 'Helvetica', size: 12 },
    { type: 'text', x: 72, y: 400, text: 'Telefone 98765-4321', font: 'Helvetica', size: 12 },
  ],
};
// A tarja sobre o número de uma linha (de 0 a 1), e o meio dela.
function overNumber(item, from) {
  const x0 = item.x + textWidth(item.text.slice(0, from), item.font, item.size);
  const x1 = item.x + textWidth(item.text, item.font, item.size);
  return { x0: x0 / WORD.width, x1: (x1 + 2) / WORD.width, y0: (item.y - item.size) / WORD.height, y1: (item.y + 4) / WORD.height };
}
const CPF = overNumber(WORD.items[0], 4);
const PHONE = overNumber(WORD.items[1], 9);
const center = (r) => [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2];
// Texto de 8 pontos, que cabe dentro da tarja.
const write = (text, at, order) => ({ ...textEdit({ text, size: 8 }, at, WORD), order });

// O PDF da página de Word com as tarjas (o original sob elas sai, redact.js) e as edições.
function wordPdf(rects, edits) {
  const { items } = redactLayout(WORD, rects);
  const page = { ...WORD, items, edits };
  return { page, text: latin1(buildPdf([page])) }; // conferido pelo qpdf, quando instalado
}

test('Word, exemplo 1: tarja e depois texto por cima: o original some, a tarja fica pintada e o texto vai por cima dela', () => {
  const T = { ...CPF, order: 1 };
  const { page, text } = wordPdf([T], [write('XXX', center(T), 2)]);
  assert.ok(!text.includes('123.456'), 'o CPF não está no arquivo');
  assert.ok(text.includes('(CPF )') || text.includes('(CPF'), 'o resto da linha fica');
  const box = text.search(BOX);
  assert.ok(box > 0, 'a tarja é pintada');
  const written = text.indexOf(`${hex('XXX')} Tj`);
  assert.ok(written > box, 'o texto novo vem depois da caixa: por cima dela, como texto (pesquisável)');
  assert.deepEqual(redactedEdits(page).map((edit) => edit.text), ['XXX'], 'inteiro, sem letra tirada');
  assert.equal(redactedEdits(page)[0].hidden, undefined);
});

test('Word, exemplo 2: texto e depois tarja por cima dele: o texto sai do arquivo, como antes', () => {
  const T = { ...CPF, order: 2 };
  const { page, text } = wordPdf([T], [write('Rascunho', center(T), 1)]);
  assert.ok(!text.includes(hex('Rascunho').slice(1, -1)), 'nenhuma letra do texto coberto');
  assert.deepEqual(redactedEdits(page), []);
  assert.ok(!text.includes('123.456'));
});

test('Word, exemplo 3: tarja T1, texto A por cima, tarja T2 sobre A: A sai, T1 e T2 pintadas', () => {
  const T1 = { ...CPF, order: 1 };
  const A = write('AAA', center(T1), 2);
  const T2 = { x0: A.x0 - 0.01, y0: A.y0 - 0.01, x1: A.x1 + 0.01, y1: A.y1 + 0.01, order: 3 };
  const { page, text } = wordPdf([T1, T2], [A]);
  assert.ok(!text.includes(hex('AAA').slice(1, -1)), 'A não está no arquivo');
  assert.deepEqual(redactedEdits(page), []);
  assert.equal(text.match(BOX).length, 2, 'as duas tarjas pintadas');
  assert.ok(!text.includes('123.456'));
});

test('Word, exemplo 4: tarja, texto por cima e a tarja movida: o texto fica onde está, e o original no lugar novo sai', () => {
  const T = { ...CPF, order: 1 };
  const A = write('AAA', center(T), 2);
  const moved = { ...PHONE, order: T.order }; // mover não muda a ordem
  const { page, text } = wordPdf([moved], [A]);
  assert.ok(text.includes(`${hex('AAA')} Tj`), 'A continua visível');
  assert.deepEqual(redactedEdits(page).map((edit) => [edit.x0, edit.y0, edit.hidden]), [[A.x0, A.y0, undefined]], 'no mesmo lugar');
  assert.ok(!text.includes('98765-4321'), 'o original sob a tarja, no lugar novo, sai');
  assert.ok(text.includes('123.456.789-09'), 'o que a tarja deixou de cobrir volta (como antes)');
});

test('Word, exemplo 5: texto antigo, tarja sobre ele e o texto movido para fora: ele volta inteiro', () => {
  const T = { ...CPF, order: 2 };
  const A = write('AAA', center(T), 1);
  const out = write('AAA', [0.5, 0.8], 1); // o mesmo texto, movido (a ordem fica)
  assert.deepEqual(redactedEdits(wordPdf([T], [A]).page), [], 'sob a tarja, saía');
  const { page, text } = wordPdf([T], [out]);
  assert.ok(text.includes(`${hex('AAA')} Tj`));
  assert.equal(redactedEdits(page)[0].hidden, undefined, 'inteiro');
});

// ---------- Foto (e página de PDF que virou imagem: o mesmo caminho) ----------

const PHOTO = { jpeg: fixture('rgb-40x30.jpg'), ...layoutPage(30, 40, 'a4', 36) };
// Tarja na imagem (de 0 a 1 nela) e na folha (onde as edições ficam).
function photoRect(rect) {
  const [sheet] = pageCovers({ ...PHOTO, redactions: [rect] });
  return { image: rect, sheet };
}
const SHEET = { width: PHOTO.width, height: PHOTO.height };
const photoWrite = (text, at, order) => ({ ...textEdit({ text, size: 8 }, at, SHEET), order });

test('foto, exemplos 1 a 3: o texto criado depois fica por cima; o criado antes e o coberto por uma tarja nova saem', () => {
  const t1 = photoRect({ x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.2, order: 1 });
  const over = photoWrite('XXX', center(t1.sheet), 2);
  let text = latin1(buildPdf([{ ...PHOTO, redactions: [t1.image], edits: [over] }]));
  const box = text.search(BOX);
  assert.ok(box > 0 && text.indexOf(`${hex('XXX')} Tj`) > box, 'exemplo 1: por cima da tarja');

  const before = photoWrite('Rascunho', center(t1.sheet), 0);
  text = latin1(buildPdf([{ ...PHOTO, redactions: [t1.image], edits: [before] }]));
  assert.ok(!text.includes(hex('Rascunho').slice(1, -1)), 'exemplo 2: o texto coberto sai');

  const t2 = photoRect({ x0: 0.05, y0: 0.05, x1: 0.95, y1: 0.25, order: 3 });
  text = latin1(buildPdf([{ ...PHOTO, redactions: [t1.image, t2.image], edits: [over] }]));
  assert.ok(!text.includes(hex('XXX').slice(1, -1)), 'exemplo 3: a tarja nova apaga o texto');
  assert.equal(text.match(BOX), null, 'sem edição que fique, as tarjas vão só nos pixels da imagem, como antes');
});

// ---------- As camadas ----------

test('camadas: a edição criada depois vai por cima da tarja, inteira; a criada antes, embaixo e cortada', () => {
  const T = { ...CPF, order: 5 };
  const before = write('ABC', center(T), 4);
  const after = write('XYZ', center(T), 6);
  const layers = stackLayers([after, before], [T], WORD);
  // De baixo para cima: o que foi criado antes (ABC, apagado pela tarja), a tarja, e XYZ por cima.
  assert.equal(layers.length, 2);
  assert.deepEqual(layers[0].rects, []);
  assert.deepEqual(layers[0].edits, [], 'ABC está inteiro sob a tarja: sai');
  assert.deepEqual(layers[1].rects, [T]);
  assert.deepEqual(layers[1].edits, [after], 'XYZ inteiro, o mesmo objeto');
  assert.ok(isAbove(after, T) && !isAbove(before, T));
  assert.deepEqual(coversOf(after, [T]), []);
  assert.deepEqual(redactEdits([after, before], [T], WORD), [after], 'redactEdits só usa as tarjas criadas depois');
});

test('camadas sem ordem: como antes do #52 (edições embaixo, cortadas por todas as tarjas; as caixas e o texto delas por cima)', () => {
  const T1 = { ...CPF, text: 'Novo' };
  const T2 = { ...PHONE };
  const edit = write('ABC', [0.5, 0.9], undefined);
  const layers = stackLayers([edit], [T1, T2], WORD, { over: (rects) => rects.filter((r) => r.text).map((r) => ({ type: 'text', ...r })) });
  assert.equal(layers.length, 2);
  assert.deepEqual(layers[0], { rects: [], edits: [edit] });
  assert.deepEqual(layers[1].rects, [T1, T2], 'as tarjas juntas, numa camada só');
  assert.deepEqual(layers[1].edits.map((e) => e.text), ['Novo'], 'o texto da tarja sem ordem não é cortado');
});

test('o texto escrito numa tarja (#24) é parte dela: a edição criada depois fica por cima dele, e uma tarja nova o apaga', () => {
  const T1 = { ...CPF, text: '000', order: 1 };
  const after = write('XXX', [0.5, 0.9], 2);
  const T2 = { ...CPF, order: 3 };
  const over = (rects) => rects.filter((r) => r.text).map((r) => ({ ...textEdit({ text: r.text, size: 8 }, center(r), WORD) }));
  const layers = stackLayers([after], [T1], WORD, { over });
  assert.deepEqual(layers.map((layer) => layer.edits.map((edit) => edit.text)), [['000', 'XXX']], 'o texto da tarja e depois a edição');
  const covered = stackLayers([], [T1, T2], WORD, { over });
  assert.deepEqual(covered.flatMap((layer) => layer.edits), [], 'a tarja criada depois apaga o texto da anterior');
});

test('Desfazer a criação de uma tarja devolve a edição que ela apagava (nada é apagado da lista de edições)', () => {
  const edit = write('ABC', center(CPF), nextOrder());
  const T = { ...CPF, order: nextOrder() };
  assert.ok(T.order > edit.order, 'o contador só cresce');
  assert.deepEqual(stackLayers([edit], [T], WORD).flatMap((layer) => layer.edits), []);
  assert.deepEqual(stackLayers([edit], [], WORD).flatMap((layer) => layer.edits), [edit], 'sem a tarja, a edição volta inteira');
  // E desfazer a edição criada depois da tarja não mexe na tarja.
  assert.deepEqual(stackLayers([], [T], WORD), [{ rects: [T], edits: [] }]);
});

test('imagem criada depois da tarja: fica por cima, sem pedir a versão cortada', () => {
  const T = { ...CPF, order: 1 };
  const image = { type: 'image', x0: T.x0, y0: T.y0, x1: T.x1, y1: T.y1 + 0.05, image: 'nenhuma', order: 2 };
  assert.deepEqual(redactEdits([image], [T], WORD), [image]);
  assert.throws(() => redactEdits([{ ...image, order: 0 }], [T], WORD), /não foi apagada/, 'a criada antes continua sendo cortada');
});

// ---------- Conferência das tarjas ----------

test('conferência: o texto de uma edição por cima da tarja não conta; o original sob ela continua contando', () => {
  const rect = { x0: 0.2, y0: 0.2, x1: 0.6, y1: 0.3, above: ['XXX', 'linha um\nlinha dois'] };
  const written = { str: 'XXX', x0: 0.25, y0: 0.22, x1: 0.35, y1: 0.26 };
  const second = { str: 'linha dois', x0: 0.25, y0: 0.26, x1: 0.45, y1: 0.29 };
  const original = { str: '123.456', x0: 0.25, y0: 0.22, x1: 0.4, y1: 0.26 };
  assert.deepEqual(textUnderRedactions([written, second, original], [rect]).map((box) => box.str), ['123.456']);
  assert.deepEqual(textUnderRedactions([written], [{ ...rect, above: [] }]).map((box) => box.str), ['XXX'], 'sem a edição por cima, conta');
});

// ---------- PDF/A ----------

test('PDF/A: as letras do texto por cima da tarja entram na fonte embutida; as do texto apagado, não', async () => {
  const T = { ...CPF, order: 2 };
  const { items } = redactLayout(WORD, [T]);
  const page = { ...WORD, items, edits: [write('Ýêç', center(T), 3), write('Ñõ', center(T), 1)] };
  assert.equal(editCharacters(redactedEdits(page)).get('Helvetica'), 'Ýêç');
  const fonts = await embedFonts([page]);
  assert.ok(['Ý', 'ê', 'ç'].every((char) => fonts.get('Helvetica').chars.includes(char)));
  assert.ok(!fonts.get('Helvetica').chars.includes('Ñ'), 'a letra apagada não vai para a fonte');
  const text = latin1(buildPdf([page], { pdfa: true, fonts })); // conferido pelo qpdf
  assert.match(text, /\/FontFile2/);
  assert.ok(text.indexOf(`${hex('Ýêç')} Tj`) > text.search(BOX));
});

// ---------- Prévia ----------

// Canvas falso que anota o que é pintado, em ordem.
function recorder() {
  const calls = [];
  const ctx = {
    canvas: { width: 600, height: 840 }, fillStyle: '', font: '', textBaseline: '', strokeStyle: '', lineWidth: 1,
    save() {}, restore() {}, setTransform() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, fill() {},
    fillRect(...args) { calls.push(['box', this.fillStyle, ...args]); },
    fillText(text) { calls.push(['text', text]); },
  };
  return { ctx, calls };
}

test('prévia: a tela pinta na mesma ordem do PDF (o criado antes, a tarja, o criado depois)', () => {
  const T = { ...CPF, order: 2, text: 'N' };
  const { ctx, calls } = recorder();
  paintStack(ctx, [write('DEPOIS', center(T), 3), write('ANTES', [0.5, 0.9], 1)], [T], WORD);
  assert.deepEqual(calls.map(([kind, a]) => (kind === 'text' ? a : kind)), ['ANTES', 'box', 'N', 'DEPOIS']);
  // A criada antes e coberta pela tarja não aparece (como no PDF).
  const hidden = recorder();
  paintStack(hidden.ctx, [write('ANTES', center(T), 1)], [T], WORD);
  assert.deepEqual(hidden.calls.map(([kind, a]) => (kind === 'text' ? a : kind)), ['box', 'N']);
});

// ---------- Em todas as páginas ----------

test('"em todas as páginas": a edição repetida leva a ordem de quando a opção foi ligada, e mudar a opção não muda', async () => {
  globalThis.document ??= { createElement: () => ({ dataset: {}, className: '' }) };
  const { addAllPagesOption, setupAllPages } = await import('../web/js/all-pages.js');
  let on = false;
  let changed = null;
  addAllPagesOption({
    id: 'teste-ordem', active: () => on, build: (_, notify) => { changed = notify; },
    produce: () => [write('Rodapé', [0.5, 0.95], undefined)],
  });
  const all = setupAllPages({ section: {}, container: { append() {} }, changed: () => {} });
  const before = { ...CPF, order: nextOrder() }; // tarja feita antes de ligar a opção
  on = true;
  changed();
  const after = { ...CPF, order: nextOrder() }; // tarja feita depois
  const [edit] = all.produce({ position: 1, total: 1 });
  assert.ok(edit.order > before.order && edit.order < after.order);
  changed(); // mudou o texto, o lugar…: a ordem fica
  assert.equal(all.produce({ position: 2, total: 2 })[0].order, edit.order, 'a mesma em toda página');
  on = false;
  changed();
  on = true;
  changed();
  assert.ok(all.produce({ position: 1, total: 1 })[0].order > after.order, 'desligar e ligar de novo é criar de novo');
});
