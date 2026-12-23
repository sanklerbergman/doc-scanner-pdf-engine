// O que uma edição tapou não vai para o arquivo (#54), em documento do Word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textWidth } from '../web/js/fonts.js';
import { allPagesText } from '../web/js/edit-text.js';
import { app, deps, state, open, generate, contents, until, said, copied, shown, drawn, allPages, words, ink, opaque, box, turned, nextOrder, recognized, SMALL, SECRET, OPEN, COVER, NOTE } from './helpers/cover-flow.js';
import { coverCases } from './helpers/cover-cases.js';

coverCases('word');

for (const turn of [0, 90]) {
  test(`Word com imagem, giro ${turn}: só a parte tapada sai dela`, async () => {
    const page = await open('word com imagem');
    const original = await contents(await generate());
    assert.ok(original.red > 100 && original.green > 100, 'as duas metades');
    page.rotation = turn;
    const at = page.layout.items.find((item) => item.type === 'image');
    const edit = opaque(at.x - 2, at.y - 2, at.x + 81, at.y + at.h + 2);
    await deps.saveEdits(page, [turn ? turned(edit) : edit]);
    const file = await contents(await generate());
    assert.equal(file.red, 0);
    assert.ok(file.green > 100 && file.has(OPEN), 'o resto fica');
  });
}
for (const [turn, more] of [[0], [90], [0, true]]) {
  test(`Word com imagem em que a cor só muda aos poucos, giro ${turn}${more ? ', e o texto tapado por outra edição' : ''}: a parte tapada sai branca no arquivo, com a nota`, async () => {
    const page = await open('word com imagem suave');
    page.rotation = turn;
    const at = page.layout.items.find((item) => item.type === 'image');
    const edit = opaque(at.x + 30, at.y + 20, at.x + 130, at.y + 100);
    const line = page.layout.items.find((item) => item.text === OPEN);
    const edits = [edit, ...(more ? [opaque(line.x - 2, line.y - 11, line.x + 90, line.y + 4)] : [])];
    assert.match(await deps.saveEdits(page, edits.map((each) => (turn ? turned(each) : each))), NOTE.word);
    assert.ok(recognized(page), 'reconhecido');
    const { pictures, has } = await contents(await generate());
    assert.match(said(), /Ainda não garantimos/);
    assert.equal(has(OPEN), !more, 'o texto');
    const photo = pictures.find((each) => each.width === 160);
    const level = (x, y) => photo.data[(y * 160 + x) * 4];
    for (const [x, y] of [[40, 30], [80, 60], [120, 90]]) assert.equal(level(x, y), 255, `${x}, ${y}`);
    for (const x of [10, 150]) assert.equal(level(x, 60), 100 + Math.round(x * 0.6), 'o que não foi tapado fica');
  });
}
test('Word: o texto do Editar tapado por uma imagem, com uma tarja ao lado: some ele, ficam os outros', async () => {
  const page = await open('word');
  await deps.saveRedactions(page, [{ ...box(34, 78, 170, 108), color: 'black' }]);
  await deps.saveEdits(page, [words('MANTIDO', 16, 60, 250), words('RASCUNHO', 16, 60, 200), opaque(50, 190, 170, 230)]);
  const file = await contents(await generate());
  assert.ok(!file.has('RASCUNHO') && !file.has(SECRET));
  assert.ok(file.has('MANTIDO') && file.has(OPEN));
});

test('Word: a cópia vem sem o que foi tapado', async () => {
  const page = await open('word');
  await deps.saveEdits(page, COVER['imagem opaca']());
  assert.equal(await copied(page), OPEN);
});
test('Word: ✓ dentro do quadradinho: nada muda na página', async () => {
  const page = await open('word com quadradinho');
  const sides = page.layout.items.filter((item) => item.type !== 'text');
  const [x, y] = ['x', 'y'].map((axis) => Math.min(...sides.map((item) => item[axis] ?? item[`${axis}1`])));
  assert.equal(await deps.saveEdits(page, [{ type: 'check', ...box(x + 1, y + 1, x + 11, y + 11), color: '#1d4ed8', order: nextOrder() }]), '');
  assert.ok(!recognized(page));
  const file = await contents(await generate());
  assert.ok(file.has(OPEN) && !file.jpeg, 'texto selecionável');
  assert.doesNotMatch(said(), /Conferido/);
});

// ---------- Edições com a mesma ordem de criação ----------
// Cabeçalho, rodapé e numeração são uma opção só, e saem com a mesma ordem.
const LINES = { header: { text: 'CABECALHO', spot: 'top-center' }, footer: { text: 'RODAPE', spot: 'bottom-center' }, number: { format: 'n-of', spot: 'bottom-right' } };
const lines = (order) => allPagesText(LINES, { position: 1, total: 1, size: { width: 300, height: 400 } }).map((edit) => ({ ...edit, order }));
const over = (edit) => opaque(edit.x0 * 300 - 2, edit.y0 * 400 - 2, edit.x1 * 300 + 2, edit.y1 * 400 + 2);
const dark = (picture, { x0, y0, x1, y1 }) => {
  let count = 0;
  for (let y = Math.floor(y0 * picture.height); y < y1 * picture.height; y++) {
    for (let x = Math.floor(x0 * picture.width); x < x1 * picture.width; x++) count += picture.data[(y * picture.width + x) * 4] < 90 && picture.data[(y * picture.width + x) * 4 + 2] < 90;
  }
  return count;
};
for (const [name, gone] of [['rodapé', 'RODAPE'], ['cabeçalho', 'CABECALHO'], ['número', '1 de 1']]) {
  test(`Word, cabeçalho, rodapé e numeração: imagem opaca sobre o ${name}: só ele sai do PDF e da prévia`, async () => {
    const page = await open('word');
    const order = nextOrder();
    const list = lines(order);
    const target = list.find((edit) => edit.text === gone);
    const cover = over(target);
    // Pelo painel, com a imagem na página: no PDF.
    await deps.saveEdits(page, [cover]);
    allPages(() => lines(order));
    const bytes = await generate();
    const file = await contents(bytes);
    assert.ok(!file.has(gone) && file.has(SECRET) && file.has(OPEN));
    if (gone !== 'CABECALHO') assert.ok(file.has('CABECALHO'), 'o cabeçalho continua como texto');
    // As mesmas, na própria página: na prévia.
    allPages(null);
    await deps.saveEdits(page, [...list, cover]);
    for (const [where, picture] of [['na prévia', await shown(page)], ['no PDF', await drawn(bytes)]]) {
      for (const edit of list) assert.equal(dark(picture, edit) > 10, edit !== target, `${edit.text} ${where}`);
    }
  });
}
test('Word: marca-texto com a mesma ordem do texto tapado: ficam a marca e o outro texto', async () => {
  const page = await open('word');
  const order = nextOrder();
  await deps.saveEdits(page, [{ ...words('MANTIDO', 16, 60, 250), order }, { ...words('RASCUNHO', 16, 60, 200), order }, { type: 'highlight', ...box(58, 248, 150, 270), tint: '#33cc66', order }, opaque(50, 190, 170, 230)]);
  const file = await contents(await generate());
  assert.ok(!file.has('RASCUNHO') && file.has('MANTIDO') && file.has(SECRET));
  assert.ok(file.has('/BM/Multiply') || file.has('/BM /Multiply'), 'a marca');
});
test('Word: duas tarjas com texto e a mesma ordem, uma tapada: o texto da outra fica', async () => {
  const page = await open('word');
  const order = nextOrder();
  await deps.saveRedactions(page, [{ ...box(40, 180, 160, 200), color: 'white', text: 'TROCADO', order }, { ...box(40, 230, 160, 250), color: 'white', text: 'RASCUNHO', order }]);
  await deps.saveEdits(page, [opaque(34, 224, 170, 256)]);
  const file = await contents(await generate());
  assert.ok(!file.has('RASCUNHO') && file.has('TROCADO') && file.has(SECRET) && file.has(OPEN));
});
test('Word: duas edições iguais em tudo, a de cima à vista: ela não some', async () => {
  const page = await open('word');
  const draft = words('RASCUNHO', 16, 60, 200);
  const thick = ink(Array.from({ length: 15 }, (_, i) => [[50, 192 + i * 2], [170, 192 + i * 2]]), 4);
  await deps.saveEdits(page, [draft, thick, { ...thick }]);
  const picture = await shown(page);
  const p = (Math.floor((210 / 400) * picture.height) * picture.width + Math.floor(picture.width / 3)) * 4;
  assert.ok(picture.data[p + 2] > 140 && picture.data[p] < 90, 'azul na prévia');
  assert.ok(!(await contents(await generate())).has('RASCUNHO'));
});
for (const [n, type] of [[1, 'FIRST'], [2, 'EVEN'], [3, 'DEFAULT']]) {
  test(`Word com cabeçalho e rodapé próprios: imagem opaca sobre o rodapé da página ${n}`, async () => {
    await open('word com cabeçalho', 3);
    const { page } = deps.step(null, n);
    const foot = page.layout.items.find((item) => item.type === 'text' && item.text.startsWith('RODAPE'));
    assert.equal(foot.text, `RODAPE-${type}`);
    await deps.saveEdits(page, [opaque(foot.x - 2, foot.y - 14, foot.x + 140, foot.y + 5)]);
    const file = await contents(await generate());
    for (const each of ['FIRST', 'EVEN', 'DEFAULT']) {
      assert.ok(file.has(`CABECA-${each}`), `cabeçalho ${each}`);
      assert.equal(file.has(`RODAPE-${each}`), each !== type, `rodapé ${each}`);
    }
  });
}

// ---------- A conferência, letra por letra ----------
const lettersAt = (page, text = SECRET) => {
  const item = page.layout.items.find((each) => each.text === text);
  let x = item.x;
  return [...text].map((char) => { const from = x; x += textWidth(char, item.font, item.size); return { char, x0: from, x1: x, y0: item.y - item.size * 0.75, y1: item.y + item.size * 0.22 }; });
};
for (const turn of [0, 90]) {
  test(`Word, giro ${turn}: uma letra só tapada, qualquer uma: o PDF sai sem ela`, async () => {
    const page = await open('word');
    page.rotation = turn;
    for (const [i, at] of lettersAt(page).entries()) {
      const edit = opaque(at.x0 + 0.6, at.y0 - 2, at.x1 - 0.6, at.y1 + 2);
      await deps.saveEdits(page, [turn ? turned(edit) : edit]);
      const file = await contents(await generate());
      assert.ok(!file.has(SECRET), at.char);
      const [before, after] = [SECRET.slice(0, i), SECRET.slice(i + 1)];
      assert.ok(file.has(before || after) && file.has(after || before), `os lados de ${at.char}, ${i}`);
    }
  });
}
for (const font of ['Arial', 'Times New Roman']) {
  test(`Word, ${font} 11: cada letra tapada sozinha, com as vizinhas encostadas: o PDF sai`, async () => {
    const page = await open(`word em ${font}`);
    let covered = 0;
    for (const at of lettersAt(page, SMALL)) {
      if (!at.char.trim()) continue;
      await deps.saveEdits(page, [opaque(at.x0, at.y0 - 2, at.x1, at.y1 + 1)]);
      if (!recognized(page)) continue; // ponto e vírgula: quase sem tinta
      covered++;
      assert.ok(!(await contents(await generate())).has(SMALL), at.char);
      assert.match(said(), /Ainda não garantimos/);
    }
    assert.ok(covered > 25, `${covered} letras`);
  });
}
for (const turn of [0, 90, 180, 270]) {
  test(`Word, giro ${turn}: uma palavra tapada no meio da linha, e ela ficou no arquivo: o PDF não sai`, async () => {
    const page = await open('word em Arial');
    page.rotation = turn;
    const from = SMALL.indexOf('1.234,56');
    const letters = lettersAt(page, SMALL).slice(from, from + 8);
    let edit = opaque(letters[0].x0 - 1, letters[0].y0 - 2, letters[7].x1 + 1, letters[0].y1 + 1);
    for (let i = 0; i < turn; i += 90) edit = turned(edit);
    await deps.saveEdits(page, [edit]);
    const file = await contents(await generate());
    assert.ok(!file.has('1.234,56') && file.has('parcelas iguais'), 'sem o erro, o PDF sai sem ela');
    state.late = true;
    app.find('#status').textContent = '';
    await app.find('#generate').fire('click');
    await until(() => /não foi gerado|PDF pronto/.test(said()), 'gerar');
    assert.match(said(), /A conferência achou texto sob o que você tapou na página 1/);
  });
}
test('Word: uma letra só tapada, e ela ficou no arquivo: o PDF não sai', async () => {
  const page = await open('word');
  for (const at of lettersAt(page)) {
    await deps.saveEdits(page, [opaque(at.x0 + 0.6, at.y0 - 2, at.x1 - 0.6, at.y1 + 2)]);
    state.late = true;
    app.find('#status').textContent = '';
    await app.find('#generate').fire('click');
    await until(() => /não foi gerado|PDF pronto/.test(said()), 'gerar');
    assert.match(said(), /A conferência achou texto sob o que você tapou na página 1/, at.char);
    state.late = false;
  }
});
