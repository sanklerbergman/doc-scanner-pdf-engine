// O que sai das imagens da página com uma tarja ou uma edição por cima, o texto que fica e o aviso (#87): do arquivo aberto ao PDF
// pronto, pelo app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imageRecord, rubricFromStrokes, storeImage } from '../web/js/edit-media.js';
import { inkFromStrokes } from '../web/js/edit-shapes.js';
import { rotateEdits } from '../web/js/edits.js';
import * as clean from '../web/js/page-clean.js';
import { grownRect } from '../web/js/clear-area.js';
import { blankPage, jpegOf, makeCanvas } from './helpers/canvas.js';
import { decodeJpeg, encodeJpeg } from './helpers/jpeg.js';
import { makePng } from './helpers/browser.js';
import { drawing, makeDocx, p } from './helpers/docx.js';
import { allPages, app, box, contents, copied, deps, generate, ink, nextOrder, opaque, open, said, shown, state, until, words, wordsOn, OPEN, PAGE, SECRET } from './helpers/cover-flow.js';
import { SURFACES, middle, sameBytes, scene, stripes, word } from './helpers/surfaces.js';

const ROOM = /Para proteger o que você escondeu/;
const bar = (at, extra = {}) => ({ ...box(...at), color: 'black', order: nextOrder(), ...extra });
const paper = (width, height, color = '#ffffff') => {
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return { canvas, ctx };
};
const point = ({ width, data }, x, y) => [...data.slice((Math.round(y) * width + Math.round(x)) * 4, (Math.round(y) * width + Math.round(x)) * 4 + 3)];
const refused = async (message) => {
  app.find('#status').textContent = '';
  app.files.length = 0;
  await app.find('#generate').fire('click');
  await until(() => /não foi gerado|PDF pronto/.test(said()), 'gerar');
  assert.match(said(), message);
  assert.equal(app.files.length, 0);
};

// ---------- Página de PDF ----------
test('a lista das imagens que falhou é pedida de novo, e sem ela o PDF não sai', async () => {
  const make = async (undrawn) => {
    const page = await open('pdf', 1, stripes(await scene('1'), 400));
    state.undrawn = undrawn;
    await deps.saveRedactions(page, [bar(middle())]);
    state.undrawn = 0;
    return page;
  };
  await make(0);
  const right = await generate();
  await make(9);
  assert.ok(sameBytes([await generate(), right]));
  await make(9);
  state.unlisted = 99;
  await refused(/Não deu para apagar uma parte da página 1: o PDF não foi gerado/);
  state.unlisted = 0;
  assert.ok(sameBytes([await generate(), right]), 'na vez seguinte');
});

test('imagens encostadas ou sobrepostas são uma área só, e a pequena sozinha não conta', () => {
  const at = (y0, y1, down = 100) => ({ x0: 0, x1: 1, y0, y1, across: 1000, down });
  const boxes = (list) => clean.joinImages(list).map((group) => group.boxes.length);
  assert.deepEqual(boxes([at(0, 0.1), at(0.1, 0.2), at(0.2, 0.3)]), [3]);
  assert.deepEqual(boxes([at(0, 0.1), at(0.05, 0.2)]), [2]);
  assert.deepEqual(boxes([at(0, 0.1), at(0.5, 0.6)]), [1, 1]);
  assert.deepEqual(boxes(Array.from({ length: 50 }, (_, i) => at(i / 50, (i + 1) / 50, 8))), [50], 'faixas de 8 linhas');
  assert.deepEqual(boxes([at(0, 0.1), { x0: 0.2, y0: 0.5, x1: 0.8, y1: 0.501, across: 1, down: 1 }]), [1], 'linha de um pixel');
  assert.deepEqual(boxes([at(0, 0.1, 8), at(0.5, 0.6, 4)]), [1], 'nesta não cabe letra');
});

test('pedaços com um ou dois pixels de vão são uma área só, em pé ou deitados, e imagens separadas, não', () => {
  const groups = (gap, { across = 1200, page = 1700, from = 0.013, tall = 100, size = 1 } = {}) => {
    const unit = 1 / page;
    const list = Array.from({ length: 6 }, (_, i) => { const y0 = from + i * (tall + gap) * unit; return { x0: 0.1, x1: 0.1 + across * unit, y0, y1: y0 + tall * unit, across, down: tall }; });
    if (size !== 1) for (const box of list.filter((_, i) => i % 2)) Object.assign(box, { across: across / size, down: tall / size });
    const turned = list.map(({ x0, y0, x1, y1, across: a, down }) => ({ x0: y0, y0: x0, x1: y1, y1: x1, across: down, down: a }));
    return [list, turned].map((each) => clean.joinImages(each).length);
  };
  for (const from of [0, 0.013, 0.1, 1 / 3]) for (const page of [842, 1700, 2339]) for (const tall of [8, 100]) {
    for (const gap of [0, 1, 2]) assert.deepEqual(groups(gap, { from, page, tall }), [1, 1], `vão de ${gap}`);
    for (const gap of [3, 5, 40]) assert.deepEqual(groups(gap, { from, page, tall }), [6, 6], `a ${gap} pixels`);
  }
  assert.deepEqual(groups(12, { size: 10 }), [6, 6], 'ao lado de uma de pixels grandes');
});

for (const [gap, grows] of [[0, true], [1, true], [2, true], [6, false]]) {
  test(`na página em faixas com ${gap} pixels entre elas, a tarja ${grows ? 'cresce até a faixa vizinha' : 'fica na imagem dela'}`, async () => {
    const page = await open('pdf', 1, stripes(paper(1200, 400, '#c0d0e0').canvas, 100, 1 / 4, gap));
    const seam = 150 + gap / 4; // onde a segunda faixa acaba
    await deps.saveRedactions(page, [bar([100, seam - 24, 140, seam - 1])]);
    const [view] = (await contents(await generate({ '#quality': 'high' }))).pictures;
    const k = view.width / 300;
    assert.deepEqual(point(view, 120 * k, (seam + gap / 4 + 1.5) * k), grows ? [0, 0, 0] : [192, 208, 224], 'depois da emenda');
    assert.deepEqual(point(view, 120 * k, (seam + gap / 4 + 5) * k), [192, 208, 224]);
  });
}

// ---------- Tamanho da margem ----------
test('imagem posta que só dá para limpar na cópia guardada: a margem é a da cópia', async () => {
  const { cleanImages, imageUnit, ownSize } = await import('../web/js/page-cover.js');
  const { canvas } = paper(500, 375, '#c0d0e0');
  storeImage('copia', { kind: 'jpeg', width: 500, height: 375, data: jpegOf(canvas), picture: canvas, own: { width: 1500, height: 1125 }, file: new Blob([jpegOf(canvas)]), lossy: true });
  const edit = { type: 'image', x0: 0, y0: 0, x1: 1, y1: 1, image: 'copia', order: 1 };
  const rect = { x0: 0.4, y0: 0.4, x1: 0.6, y1: 0.6, order: 2 };
  const margin = () => { const { x0 } = grownRect(rect, clean.mapOf(imageUnit(edit, ownSize(imageRecord('copia')))), 18); return Math.round((rect.x0 - x0) * 500); };
  assert.equal(margin(), 6);
  const options = () => ({ page: { width: 500, height: 375 }, rects: [rect], shown: [[rect]], make: makeCanvas });
  assert.ok((await cleanImages([edit], options())).again);
  assert.equal(margin(), 18);
  assert.ok(!(await cleanImages([edit], options())).again);
});

for (const where of ['Word', 'página de PDF']) test(`imagem pequena muito esticada, ${where}: a margem inteira`, async () => {
  const { canvas, ctx } = paper(60, 25); // 5 pontos da página por pixel
  for (const [color, x] of [['#dc0000', 40], ['#00aa00', 54]]) { ctx.fillStyle = color; ctx.fillRect(x, 9, 4, 6); }
  const page = where === 'Word' ? await open('word', 1, word(canvas, { width: 300, height: 125 })) : await open('pdf', 1, stripes(canvas, 25, 5));
  if (where !== 'Word') await deps.saveRedactions(page, [bar([20, 380, 60, 390])]);
  await deps.saveEdits(page, [opaque(140, 155, 150, 165)]); // até o pixel 30: o vermelho a 10 dele, o verde a 24
  const file = await contents(await generate({ '#quality': 'high' }));
  assert.equal(file.red, 0, 'dentro da margem');
  assert.ok(file.green > 0, 'além dela');
});

// ---------- "Em todas as páginas" ----------
const line = (y, x0, x1) => ({ ...rubricFromStrokes([[[0, 0.5], [0.33, 0.5], [0.66, 0.5], [1, 0.5]]], { color: '#1d4ed8', width: 0.75 }, { width: 300, height: 100 }, 7), at: [y, x0, x1] });
function everywhere() {
  const { at: [y, x0, x1], ...rubric } = line(150, 60, 240); // passa por quase toda a altura dos pontos, não por toda
  const h = ((x1 - x0) * rubric.h) / rubric.w;
  return { type: 'rubric', ...box(x0, y - h / 2, x1, y + h / 2), rubric, order: nextOrder() };
}
for (const where of ['página de PDF', 'imagem do Word', 'imagem posta']) {
  test(`${where}: rubrica em todas as páginas: o que está embaixo sai da imagem, como o da própria página`, async () => {
    const out = [];
    for (const digit of ['1', '8']) for (const every of [false, true]) {
      const { page } = await SURFACES[where](await scene(digit, true, '#d0d0d0')); // cor clara
      if (where === 'página de PDF') await deps.saveRedactions(page, [bar([20, 20, 60, 40])]);
      const edit = everywhere();
      if (every) allPages(() => [{ ...edit }]);
      else await deps.saveEdits(page, [...page.edits ?? [], edit]);
      const { pictures } = await contents(await generate());
      out.push(Buffer.concat(pictures.map(({ data }) => Buffer.from(data))));
    }
    assert.ok(sameBytes(out));
  });
}

test('imagem posta: rabisco fechado em todas as páginas: a margem sai, como a do rabisco da própria página', async () => {
  const { canvas, ctx } = paper(1200, 400);
  ctx.fillStyle = '#dc0000';
  ctx.fillRect(425, 190, 4, 20); // a 11 pixels do rabisco, que vai do 440 ao 520
  for (const every of [false, true]) {
    const { page } = await SURFACES['imagem posta'](canvas);
    const edit = ink(Array.from({ length: 11 }, (_, i) => [[111, 145 + i], [129, 145 + i]]), 2);
    if (every) allPages(() => [{ ...edit, order: 5000 }]);
    else await deps.saveEdits(page, [...page.edits, edit]);
    assert.equal((await contents(await generate())).red, 0, every ? 'em todas' : 'na página');
  }
});

for (const every of [false, true]) test(`Word: a tarja ao lado de um nome coberto por uma rubrica${every ? ' de todas as páginas' : ''} tem um tamanho só`, async () => {
  const strokes = [Array.from({ length: 12 }, (_, i) => [[0.03, 0.04 + i * 0.083], [0.97, 0.04 + i * 0.083]]).flatMap((v, i) => (i % 2 ? v.reverse() : v))];
  const rubric = rubricFromStrokes(strokes, { color: '#1d4ed8', width: 3 }, { width: 300, height: 33 }, 1);
  const out = [];
  for (const name of ['Ana Li', 'Maria Limaaa']) {
    const body = ['Linha 01', 'Linha 02', name, 'Linha 04'].map((text) => p(text, { rPr: '<w:sz w:val="20"/>', pPr: '<w:spacing w:before="0" w:after="0"/>' })).join('');
    const page = await open('word', 1, word(paper(400, 533, '#f4f6fa').canvas, { width: 300, height: 400, top: 0, body }));
    const { x, y } = page.layout.items.find(({ text }) => text === name);
    await deps.saveRedactions(page, [bar([x - 2, y + 3.5, x + 110, y + 14.5])]);
    const edit = { type: 'rubric', ...box(x - 4, y - 8.6, x + 81, y + 1.4), rubric, order: nextOrder() };
    if (every) allPages(() => [{ ...edit }]);
    else await deps.saveEdits(page, [edit]);
    const pdf = await generate();
    assert.ok(!(await contents(pdf)).has(name));
    out.push({ pdf, bars: page.bars.list.map(({ order, ...rest }) => rest) });
  }
  assert.deepEqual(out[0].bars, out[1].bars);
});

// ---------- OCR ----------
test('a leitura feita antes de uma edição não vale depois dela', async () => {
  const { canvas, ctx } = blankPage(PAGE, 5);
  for (const [text, size, y, color] of [[SECRET, 3, 100, '#dc0000'], [OPEN, 20, 330, '#000000']]) { ctx.font = `${size}px Helvetica`; ctx.fillStyle = color; ctx.fillText(text, 40, y); }
  const lines = Array.from({ length: 4 }, (_, i) => [[38, 97.54 + i * 1.0084], [60.9, 97.54 + i * 1.0084]]); // traço fino, que quase não deixa vão
  const add = () => open('photo', 1, new File([jpegOf(canvas)], 'c.jpg', { type: 'image/jpeg' }));
  for (const every of [false, true]) {
    const page = await add();
    assert.match(await copied(page), new RegExp(SECRET));
    if (every) allPages(() => [{ ...ink(lines, 1.5), order: 5000 }]);
    else await deps.saveEdits(page, [ink(lines, 1.5)]);
    const file = await contents(await generate({ '#ocr': true }));
    assert.ok(!file.has(SECRET) && file.has(OPEN), every ? 'em todas as páginas' : 'na página');
    assert.equal(await copied(page), OPEN);
  }
});

// ---------- Conferência ----------
test('dois textos lado a lado sobre um carimbo: o PDF sai', async () => {
  for (const x of [80, 85, 90]) {
    const page = await open('photo');
    await deps.saveEdits(page, [opaque(34, 78, 270, 108), words('2.000', 14, 50, 82), words('00', 14, x, 82)]);
    const file = await contents(await generate());
    assert.ok(!file.has(SECRET) && file.red === 0, String(x));
  }
});

// "Girar" leva junto as edições: com 180 graus, o texto delas fica de cabeça para baixo.
const card = () => { const { canvas } = paper(600, 100, '#e8eef4'); storeImage('cartao', { kind: 'jpeg', width: 600, height: 100, data: jpegOf(canvas), picture: canvas }); return { type: 'image', ...box(30, 70, 280, 112), image: 'cartao', order: nextOrder() }; };
const typed = (text, size, x, y) => ({ ...words(text, size, x, y), color: '#0000aa' });
const pair = () => [opaque(34, 78, 270, 108), typed('2.000', 14, 50, 82), typed('00', 14, 90, 82)];
const TURNED = {
  foto: ['photo', pair], Word: ['word', pair], 'página de PDF': ['scan', pair], 'página de PDF com texto': ['pdf', pair],
  'imagem posta': ['word', () => [card(), ...pair()]],
  'Word, ao lado do texto da folha': ['word', () => [opaque(34, 78, 170, 108), typed('2.000', 14, 50, 82), typed('novo', 20, 131, 326)]],
};
for (const [name, [kind, make]] of Object.entries(TURNED)) for (const degrees of [0, 90, 180, 270]) {
  test(`${name}, girada ${degrees} graus: com textos lado a lado sobre um carimbo, o PDF sai`, async () => {
    const page = await open(kind);
    let list = make();
    for (let i = 0; i < degrees / 90; i++) list = rotateEdits(list, 90);
    page.rotation = degrees;
    await deps.saveEdits(page, list);
    const file = await contents(await generate());
    assert.ok(!file.has(SECRET) && file.red === 0);
  });
}
test('Word de cabeça para baixo: o texto do Editar ao lado da tarja não conta como embaixo dela', async () => {
  const page = await open('word', 1, word(paper(400, 533, '#f4f6fa').canvas, { width: 300, height: 400, top: 0 }));
  page.rotation = 180;
  await deps.saveEdits(page, [typed('19', 14, 60, 200)]);
  await deps.saveRedactions(page, [bar([20, 198, 43, 218])]);
  assert.ok((await contents(await generate())).has('19'));
});

test('de cabeça para baixo ou de pé, a conferência lê a linha no sentido dela', async () => {
  const { textLeft } = await import('../web/js/page-cover.js');
  const page = { width: 300, height: 400 };
  const built = { fused: true, ...page, box: { x: 0, y: 0, w: 300, h: 400 } };
  const edits = rotateEdits(rotateEdits([words('19', 14, 50, 82), words('91', 14, 72, 82)], 90), 90);
  const [x0, x1, y0, y1] = [Math.min(...edits.map((e) => e.x0)), Math.max(...edits.map((e) => e.x1)), edits[0].y0, edits[0].y1];
  const quad = [[x1, y0], [x0, y0], [x0, y1], [x1, y1]];
  const left = (str, extra) => textLeft([{ str, x0, y0, x1, y1, ...extra }], { share: () => 1 }, built, { edits, redactions: [] }).length;
  for (const way of [{ quad }, { turned: true }]) {
    assert.equal(left('19 91', way), 0);
    assert.equal(left('1919', way), 1, 'cada um uma vez');
  }
  assert.equal(left('19 91', {}), 1, 'de pé, fora de ordem');
});

test('a conferência só aceita o trecho feito dos textos que estão nele, em ordem', async () => {
  const { textLeft } = await import('../web/js/page-cover.js');
  const page = { width: 300, height: 400 };
  const cover = { share: () => 1 };
  const built = { fused: true, ...page, box: { x: 0, y: 0, w: 300, h: 400 } };
  const at = (edit, x0, x1) => ({ x0: x0 / 300, x1: x1 / 300, y0: edit.y0, y1: edit.y1 });
  const [one, nine] = [words('19', 14, 50, 82), words('91', 14, 72, 82)];
  const left = (str, x0, x1, edits) => textLeft([{ str, ...at(one, x0, x1) }], cover, built, { edits, redactions: [] }).length;
  assert.equal(left('19 91', 50, 90, [one, nine]), 0);
  assert.equal(left('91 19', 50, 90, [one, nine]), 1, 'fora de ordem');
  assert.equal(left('1991', 50, 90, [words('1', 14, 50, 300), words('9', 14, 72, 300)]), 1, 'de outro lugar');
  assert.equal(left('1991', 50, 90, [words('1', 14, 50, 82), words('9', 14, 60, 82)]), 1, 'cada um uma vez');
});

// ---------- Texto por cima da imagem ----------
// Numa faixa da página (de 0 a 1), a tinta é a mesma, do começo da linha até a última letra.
function sameInk(before, after, { x0, y0, x1, y1 }) {
  const { width, height } = before;
  const isDark = ({ data }, x, y) => data[(y * width + x) * 4] < 100;
  const spots = [];
  for (let y = Math.ceil(y0 * height); y < Math.floor(y1 * height); y++) for (let x = Math.ceil(x0 * width); x < Math.floor(x1 * width); x++) if (isDark(before, x, y)) spots.push([x, y]);
  assert.ok(spots.length > 100, 'há texto');
  const last = Math.max(...spots.map(([x]) => x));
  let changed = 0;
  for (let y = Math.min(...spots.map(([, v]) => v)); y <= Math.max(...spots.map(([, v]) => v)); y++) for (let x = Math.ceil(x0 * width); x <= last; x++) changed += isDark(before, x, y) !== isDark(after, x, y);
  assert.equal(changed, 0, 'a mesma tinta');
}
for (const where of ['foto', 'página de PDF', 'página de PDF em faixas', 'imagem do Word', 'imagem posta']) {
  test(`${where}: o texto do Editar ao lado da tarja sai inteiro`, async () => {
    const { page, at = (v) => v, times = 1, size = PAGE } = await SURFACES[where](paper(1200, 400).canvas);
    const [x, y] = at([60, 140, 0, 0]);
    const text = wordsOn(size, 'TOTAL 1938', 12 * times, x, y); // a tarja começa a 1 ponto do fim dele
    await deps.saveEdits(page, [...page.edits ?? [], text]);
    const before = await shown(page);
    const mark = { ...box(...at([0, 141, 0, 151])), x0: text.x1 - 1 / 300, x1: text.x1 + 30 / 300, color: 'black', order: nextOrder() };
    const note = await deps.saveRedactions(page, [mark]);
    assert.doesNotMatch(note ?? '', ROOM, 'só o papel mudou');
    const after = await shown(page);
    if (before.width === after.width) sameInk(before, after, text);
    const file = await contents(await generate());
    assert.ok(file.has('TOTAL 1938'));
    assert.doesNotMatch(said(), ROOM);
  });
}

const LINES = Array.from({ length: 14 }, (_, i) => `Linha ${String(i + 1).padStart(2, '0')} valor 1.234,56`);
for (const [width, height] of [[200, 267], [400, 533], [833, 1110]]) {
  test(`Word com fundo de ${width} x ${height}: a tarja numa linha só tira texto dela`, async () => {
    const body = LINES.map((text) => p(text, { rPr: '<w:sz w:val="20"/>', pPr: '<w:spacing w:before="0" w:after="0"/>' })).join('');
    const page = await open('word', 1, word(paper(width, height, '#f4f6fa').canvas, { width: 300, height: 400, top: 0, body }));
    const item = page.layout.items.find(({ text }) => /Linha 07/.test(text ?? ''));
    const before = await shown(page);
    assert.doesNotMatch(await deps.saveRedactions(page, [bar([item.x + 60, item.y - 9, item.x + 105, item.y + 3])]) ?? '', ROOM);
    const left = (await copied(page)).split('\n').map((text) => text.trim()).filter(Boolean);
    assert.deepEqual(left.filter((text) => !LINES.includes(text)).length, 1, left.join('|'));
    assert.equal(left.length, 14);
    const after = await shown(page);
    for (const other of page.layout.items.filter(({ text }) => /Linha 0[68]/.test(text ?? ''))) sameInk(before, after, { x0: 0, x1: 1, y0: (other.y - 7) / 400, y1: (other.y - 1) / 400 });
    await generate();
    assert.doesNotMatch(said(), ROOM);
  });
}

// ---------- A tarja que passa da borda ----------
test('tarja que passa da borda da imagem: a margem aparece na cor dela, sem sair da imagem', async () => {
  const page = await open('word', 1, word(paper(1200, 400, '#c0d0e0').canvas, { width: 200 }));
  await deps.saveRedactions(page, [bar([150, 140, 202, 150])]);
  const view = await shown(page);
  const k = view.width / 300;
  for (const y of [138, 152]) {
    assert.deepEqual(point(view, 180 * k, y * k), [0, 0, 0], 'dentro');
    assert.notDeepEqual(point(view, 203 * k, y * k), [0, 0, 0], 'fora');
  }
});

// ---------- Aviso ----------
const NOTED = { 'letra clara': [235, 190, true], 'papel na sombra': [105, 60, true], 'letra preta': [255, 0, true], 'só papel': [235, null, false], 'só papel na sombra': [105, null, false] };
for (const [name, [light, dark, expected]] of Object.entries(NOTED)) {
  test(`aviso da margem, ${name}: ${expected ? 'na prévia e no resultado' : 'não aparece'}`, async () => {
    const { canvas, ctx } = paper(900, 1200, `rgb(${light} ${light} ${light})`);
    if (dark !== null) { ctx.fillStyle = `rgb(${dark} ${dark} ${dark})`; ctx.font = '36px Helvetica'; ctx.fillText('4038', 300, 600); }
    const saved = dark === null ? await decodeJpeg(encodeJpeg(canvas, { step: 12 })) : canvas;
    const page = await open('photo', 1, new File([jpegOf(Object.assign(makeCanvas(900, 1200), { data: saved.data }))], 'x.jpg', { type: 'image/jpeg' }));
    const note = await deps.saveRedactions(page, [{ x0: 386 / 900, y0: 570 / 1200, x1: 0.6, y1: 604 / 1200, color: 'white', order: nextOrder() }]);
    assert.equal(ROOM.test(note ?? ''), expected, 'prévia');
    await generate();
    assert.equal(ROOM.test(said()), expected, 'resultado');
  });
}

// Ao lado da tarja, embaixo de onde ela cresce: uma imagem posta ou um desenho.
async function posted(color, clear = false, text = '40387198') {
  const { prepareImage } = await import('../web/js/edit-image.js');
  const { canvas, ctx } = paper(400, 100, '#ffffff');
  if (clear) canvas.data.fill(0);
  if (color) { ctx.fillStyle = color; ctx.font = '80px Helvetica'; ctx.fillText(text, 38, 80); }
  const { id } = await prepareImage(new File([makePng(canvas)], 'i.png', { type: 'image/png' }));
  return (at) => ({ type: 'image', ...box(...at), image: id, order: nextOrder() });
}
const drawing5 = (at, times, size) => {
  const [x0, y0, x1, y1] = at;
  const [wide, tall] = [(x1 - x0) / 9, (y1 - y0) / 2];
  const strokes = Array.from({ length: 5 }, (_, i) => { const x = x0 + ((x1 - x0) * (i + 0.45)) / 5; return [[x + wide, y0], [x, y0], [x, y0 + tall], [x + wide, y0 + tall], [x + wide, y1], [x, y1]].map(([u, v]) => [u / 300, v / 400]); });
  return { ...inkFromStrokes(strokes, { color: '#000000', width: times }, size), order: nextOrder() };
};
const BESIDE = {
  'imagem posta': { make: () => posted('#000000'), gap: 0.4, expected: true },
  'imagem posta sem fundo': { make: () => posted('#000000', true), gap: 0.4, expected: true },
  desenho: { make: async () => drawing5, gap: 0.4, expected: true },
  'desenho de todas as páginas': { make: async () => drawing5, gap: 0.4, expected: true, every: true },
  'imagem posta lisa': { make: () => posted(null), gap: 0.4, expected: false },
  'desenho longe': { make: async () => drawing5, gap: 8, expected: false },
};
for (const where of ['foto', 'página de PDF', 'imagem do Word']) for (const [name, { make, gap, expected, every }] of Object.entries(BESIDE)) {
  test(`${where}: ${name} ao lado da tarja: o aviso ${expected ? 'aparece na prévia e no resultado' : 'não aparece'}`, async () => {
    const { page, at = (v) => v, times = 1, size = PAGE } = await SURFACES[where](paper(1200, 400).canvas);
    const place = at([60, 140, 120, 155]);
    const edit = (await make())(place, times, size);
    if (every) allPages(() => [{ ...edit }]);
    else await deps.saveEdits(page, [edit]);
    const start = edit.x1 + gap / 300;
    const note = await deps.saveRedactions(page, [{ x0: start, x1: start + 40 / 300, y0: place[1] / 400, y1: place[3] / 400, color: 'black', order: nextOrder() }]);
    assert.equal(ROOM.test(note ?? ''), expected, 'prévia');
    await generate();
    assert.equal(ROOM.test(said()), expected, 'resultado');
  });
}

// Por cima de uma parte de uma imagem posta sem fundo: o que não é tarja também avisa, e longe do que está escrito, nada avisa.
const COVERS = {
  tarja: null,
  carimbo: (at) => opaque(...at),
  'retângulo cheio': (at, times, size) => { const own = box(...at); return { type: 'rect', ...own, color: '#1d4ed8', width: Math.min((own.x1 - own.x0) * size.width, (own.y1 - own.y0) * size.height) / 2 + 1, order: nextOrder() }; },
  'rabisco fechado': (at, times, size) => {
    const lines = Math.ceil(((at[3] - at[1]) / 400) * size.height / times) + 1;
    return { ...inkFromStrokes(Array.from({ length: lines }, (_, i) => [at[0], at[2]].map((x) => [x / 300, (at[1] + ((at[3] - at[1]) * i) / (lines - 1)) / 400])), { color: '#1d4ed8', width: 2 * times }, size), order: nextOrder() };
  },
};
for (const where of ['foto', 'página de PDF', 'imagem do Word']) for (const [name, cover] of Object.entries(COVERS)) for (const every of cover ? [false, true] : [false]) {
  test(`${where}: ${name}${every ? ' de todas as páginas' : ''} sobre uma imagem posta sem fundo: o aviso só aparece perto do que está escrito`, async () => {
    for (const [text, expected] of [['40387198', true], ['40', false]]) {
      const { page, at = (v) => v, times = 1, size = PAGE } = await SURFACES[where](paper(1200, 400).canvas);
      const edit = (await posted('#dc0000', true, text))(at([60, 140, 120, 155]));
      await deps.saveEdits(page, [edit]);
      const place = at([104, 138, 140, 157]);
      const over = cover?.(place, times, size);
      let note = null;
      if (!cover) note = await deps.saveRedactions(page, [bar(place)]);
      else if (every) allPages(() => [{ ...over, order: 5000 }]);
      else note = await deps.saveEdits(page, [edit, over]);
      if (!every) assert.equal(ROOM.test(note ?? ''), expected, `prévia, ${text}`);
      await generate();
      assert.equal(ROOM.test(said()), expected, `resultado, ${text}`);
    }
  });
}

for (const where of ['foto', 'página de PDF', 'imagem do Word']) for (const [name, make] of Object.entries({ 'imagem posta': () => posted('#dc0000'), desenho: async () => drawing5 })) {
  test(`${where}: ${name} por cima de uma tarja, com outra tarja encostada: o aviso aparece na prévia e no resultado`, async () => {
    const { page, at = (v) => v, times = 1, size = PAGE } = await SURFACES[where](paper(1200, 400).canvas);
    const first = bar(at([57, 138, 121, 157]));
    await deps.saveRedactions(page, [first]);
    const edit = (await make())(at([60, 140, 120, 155]), times, size);
    assert.doesNotMatch(await deps.saveEdits(page, [edit]) ?? '', ROOM, 'só com a de baixo');
    const second = { ...bar(at([0, 138, 0, 157])), x0: edit.x1 + 0.4 / 300, x1: edit.x1 + 40 / 300 };
    assert.match(await deps.saveRedactions(page, [first, second]) ?? '', ROOM, 'prévia');
    await generate();
    assert.match(said(), ROOM, 'resultado');
  });
}

// ---------- Aparelho que não desenha a imagem ----------
test('imagem posta que o aparelho não redesenha: "Aplicar" segue, e o PDF não sai', async () => {
  const page = await open('word');
  const { canvas } = paper(200, 50, '#c03020');
  storeImage('grande', { kind: 'flate', width: 200, height: 50, data: new Uint8Array([1, 2, 3]), picture: canvas, own: { width: 2400, height: 600 }, file: new Blob([new Uint8Array([0])]) });
  const list = [{ type: 'image', ...box(40, 180, 240, 230), image: 'grande', order: nextOrder() }, opaque(100, 190, 130, 220)];
  const { error } = console;
  console.error = () => {};
  try {
    await deps.saveEdits(page, list);
    await deps.saveRedactions(page, [bar([50, 185, 90, 225])]);
    assert.equal(page.edits, list);
    const view = await shown(page);
    assert.deepEqual(point(view, view.width * 0.7, view.height * 0.51), [192, 48, 32], 'a imagem aparece como veio');
    await refused(/Não deu para apagar uma parte de uma imagem posta no Editar: o PDF não foi gerado/);
  } finally {
    console.error = error;
  }
});

// ---------- Memória ----------
test('foto com a tela cheia aberta: trocar uma edição não deixa a imagem limpa de antes na memória', async () => {
  const [width, height] = [1800, 2400]; // maior que a prévia
  const page = await open('photo', 1, new File([jpegOf(paper(width, height, '#eeeeee').canvas)], 'f.jpg', { type: 'image/jpeg' }));
  const files = app.find('#output-files');
  files.closest = () => ({ dataset: { index: 0 } });
  await files.fire('click'); // a prévia de uma folha pronta abre a tela cheia
  const [bitmap, create] = [globalThis.createImageBitmap, document.createElement];
  const live = new Set();
  let most = 0;
  const look = () => { most = Math.max(most, [...live].filter((each) => !each.closed && each.width * each.height >= width * height * 0.95).length); };
  globalThis.createImageBitmap = async (...args) => {
    const image = await bitmap(...args);
    const each = { width: image.width, height: image.height, closed: false };
    const { close } = image;
    image.close = function () { each.closed = true; return close?.call(this); };
    live.add(each);
    look();
    return image;
  };
  document.createElement = (tag) => { const el = create.call(document, tag); if (tag === 'canvas') { live.add(el); const { getContext } = el; el.getContext = (...args) => { look(); return getContext.apply(el, args); }; } return el; };
  try {
    await deps.saveEdits(page, [opaque(34, 78, 170, 118)]);
    await deps.saveEdits(page, [opaque(34, 178, 170, 218)]);
  } finally {
    globalThis.createImageBitmap = bitmap;
    document.createElement = create;
  }
  assert.equal(most, 2, 'a foto aberta e a limpa');
});

test('Word com o mesmo fundo em todas as folhas: a imagem limpa é uma só', async () => {
  const anchor = '<wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV>';
  const sheet = '<w:sectPr><w:pgSz w:w="6000" w:h="8000"/><w:pgMar w:top="1000" w:bottom="400" w:left="800" w:right="400" w:header="0" w:footer="0"/></w:sectPr>';
  const body = [0, 1, 2, 3].map((i) => `<w:p>${i ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : ''}${drawing('rIdF', 300, 400, { anchor })}</w:p>`).join('') + sheet;
  const page = await open('word', 4, new File([makeDocx({ body, rels: [['rIdF', 'image', 'media/f.jpg']], extra: { 'word/media/f.jpg': jpegOf(paper(620, 827, '#f4f6fa').canvas) } })], 't.docx'));
  const create = document.createElement;
  let made = 0;
  document.createElement = (tag) => { const el = create.call(document, tag); if (tag === 'canvas') { const { getContext } = el; el.getContext = (...args) => { if (el.width === 620 && !el.counted) { el.counted = true; made++; } return getContext.apply(el, args); }; } return el; };
  try {
    await deps.saveRedactions(page, [bar([60, 100, 120, 112], { everywhere: true })]);
  } finally {
    document.createElement = create;
  }
  assert.ok(made > 0 && made <= 2, `${made} telas`);
  for (let each = page; each; each = deps.step(each, 1)?.page) assert.ok(!each.clean, 'nada preso na folha');
});

test('caixas sem outras caixas', () => {
  assert.deepEqual(clean.subtract([{ x0: 0, y0: 0, x1: 1, y1: 1 }], [{ x0: 0.25, y0: 0.5, x1: 0.5, y1: 2 }]), [
    { x0: 0, y0: 0, x1: 1, y1: 0.5 }, { x0: 0, y0: 0.5, x1: 0.25, y1: 1 }, { x0: 0.5, y0: 0.5, x1: 1, y1: 1 },
  ]);
});
