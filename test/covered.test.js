// O que conta como tapado (#54): os exemplos do contrato, dos dois lados, medidos nos pixels da página. Os limites de
// web/js/covered.js foram escolhidos com estes casos, em vários tamanhos de letra.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCovered, measureSide, lettersOf } from '../web/js/covered.js';
import { keepWords } from '../web/js/page-cover.js';
import { inkFromStrokes } from '../web/js/edit-shapes.js';
import { storeImage, rubricFromStrokes } from '../web/js/edit-media.js';
import { textEdit } from '../web/js/edit-text.js';
import { lineFromDrag, watermarkEdit } from '../web/js/edit-marks.js';
import { rotateEdits } from '../web/js/edits.js';
import { textWidth } from '../web/js/fonts.js';
import '../web/js/edit-types.js';
import { blankPage, makeCanvas } from './helpers/canvas.js';

globalThis.document ??= { createElement: () => makeCanvas(1, 1) }; // o canvas da medida das imagens do Editar

const PAGE = { width: 300, height: 200 };
const S = measureSide(PAGE) / 300;
const box = (x0, y0, x1, y1) => ({ x0: x0 / 300, y0: y0 / 200, x1: x1 / 300, y1: y1 / 200 });

// Imagens do Editar: uma opaca lisa, uma com desenho e uma assinatura de fundo transparente.
function stored(id, draw, width = 60, height = 60) {
  const picture = makeCanvas(width, height);
  draw(picture.getContext('2d'));
  storeImage(id, { kind: 'jpeg', width, height, data: new Uint8Array(1), picture });
  return id;
}
const PLAIN = stored('lisa', (ctx) => { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 60, 60); });
const SEAL = stored('selo', (ctx) => {
  ctx.fillStyle = '#ffcc00'; ctx.fillRect(0, 0, 60, 60);
  ctx.fillStyle = '#aa0000'; ctx.fillRect(10, 10, 40, 8); ctx.fillRect(26, 10, 8, 40);
});
const SIGNATURE = stored('assinatura', (ctx) => {
  ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = 1.2; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(4, 30); ctx.bezierCurveTo(20, 0, 25, 60, 40, 25); ctx.lineTo(56, 34); ctx.stroke();
});
const image = (id, ...at) => ({ type: 'image', ...box(...at), image: id });
const ink = (strokes, width, color = '#000000') => inkFromStrokes(strokes.map((s) => s.map(([x, y]) => [x / 300, y / 200])), { color, width }, PAGE);
const line = (type, x0, y0, x1, y1, width = 2) => lineFromDrag(type, [x0 / 300, y0 / 200], [x1 / 300, y1 / 200], { color: '#dc2626', width }, PAGE);
const words = (text, size, x, y) => {
  const edit = textEdit({ text, size }, [0.5, 0.5], PAGE);
  const [w, h] = [edit.x1 - edit.x0, edit.y1 - edit.y0];
  return { ...edit, x0: x / 300, y0: y / 200, x1: x / 300 + w, y1: y / 200 + h };
};

// Uma página com texto (e o mais que draw puser), medida com as edições na ordem dada.
async function covered(edits, { text = [], draw = () => {}, letters, redactions, uncertain, smooth = photo } = {}) {
  const { canvas, ctx } = blankPage(PAGE, S);
  for (const [str, size, x, y] of text) {
    ctx.font = `${size}px Helvetica`;
    ctx.fillText(str, x, y);
  }
  draw(ctx);
  return findCovered({ base: canvas, page: PAGE, edits: edits.map((edit, i) => ({ ...edit, order: edit.order ?? i + 1 })), letters, redactions, uncertain, smooth, make: makeCanvas });
}

// Compara só se há resposta: ela tem o desenho da página, e o diff de um assert.equal com ela enche a memória.
const clean = (cover, name = 'nada devia contar como tapado') => assert.ok(cover === null, name);
const yes = (name, run) => test(`tapado: ${name}`, async () => assert.ok(await run()));
// O que não tapa nada não tapa também na foto e na página escaneada, onde a cor que muda aos poucos conta.
let photo = false;
const no = (name, run) => test(`nada tapado: ${name}`, async () => {
  clean(await run());
  photo = true;
  try {
    clean(await run(), 'em foto ou página escaneada');
  } finally {
    photo = false;
  }
});

for (const size of [6, 8, 10, 12, 16, 24, 40]) {
  const wide = textWidth('CPF 123', 'Helvetica', size);
  const text = [['CPF 123', size, 40, 100]];
  const [top, mid] = [100 - size * 0.8, 100 - size * 0.36];
  yes(`imagem opaca sobre "CPF 123", letra ${size}`, () => covered([image(PLAIN, 36, top - 4, 44 + wide, 106)], { text }));
  yes(`imagem opaca sobre um dígito só, letra ${size}`, () => covered([image(SEAL, 40 + wide - size * 0.56, top, 40 + wide + 1, 101)], { text }));
  yes(`desenho grosso em várias passadas, letra ${size}`, () => covered([ink([Array.from({ length: Math.ceil(size / 2.5) + 2 }, (_, i) => [i % 2 ? 44 + wide : 36, top - 1 + i * 2.5])], 4)], { text }));
  yes(`retângulos repetidos, letra ${size}`, () => covered(Array.from({ length: Math.ceil((size + 4) / 4) + 1 }, (_, i) => ({ type: 'rect', ...box(36 + i * 1.8, top - 3 + i * 1.8, 60 + wide - i * 1.8, 100 + size - i * 1.8), color: '#000000', width: 2 })), { text }));
  yes(`texto do Editar em cima de outro texto, letra ${size}`, () => covered([words('NOVO 987', size, 38, 100 - size)], { text }));
  if (size < 8) continue;
  no(`riscado simples, letra ${size}`, () => covered([line('strike', 36, mid, 44 + wide, mid)], { text }));
  no(`sublinhado, letra ${size}`, () => covered([line('underline', 36, 102.5, 44 + wide, 102.5)], { text }));
  no(`marca-texto, letra ${size}`, () => covered([{ type: 'highlight', ...box(36, top - 2, 44 + wide, 103), tint: '#3399ff' }], { text }));
  no(`marca d'água clara, letra ${size}`, () => covered([watermarkEdit('CÓPIA')], { text }));
  no(`rubrica de traço fino que cruza o nome, letra ${size}`, () => covered([ink([[[34, 104], [50, top - 6], [58, 106], [76, top], [96, 104], [120, top - 2]]], 1.5, '#1d4ed8')], { text }));
  no(`assinatura em imagem de fundo transparente, letra ${size}`, () => covered([image(SIGNATURE, 40, 70, 100, 130)], { text }));
}

// Linhas de preencher, em desenho e em letra, e o texto logo em cima delas.
const fields = {
  'letras "_"': { text: [['Nome: ______________', 12, 40, 100]] },
  'pontos': { text: [['Nome: ........................', 12, 40, 100]] },
  'linha desenhada': { text: [['Nome:', 12, 40, 100]], draw: (ctx) => ctx.fillRect(74, 100, 120, 0.7) },
  'linha tracejada': { text: [['Nome:', 12, 40, 100]], draw: (ctx) => { for (let x = 74; x < 190; x += 6) ctx.fillRect(x, 100, 3.5, 0.8); } },
  'quadro da tabela': { text: [['Nome:', 12, 40, 100]], draw: (ctx) => { for (const [x, y, w, h] of [[70, 86, 120, 0.7], [70, 103, 120, 0.7], [70, 86, 0.7, 24], [190, 86, 0.7, 24]]) ctx.fillRect(x, y, w, h); } },
};
for (const [name, content] of Object.entries(fields)) {
  for (const drop of [0, 1.5, 3]) {
    no(`texto do Editar na linha de preencher (${name}, ${drop} pt abaixo)`, () => covered([words('Maria da Silva', 12, 76, 87 + drop)], content));
  }
}
no('texto invisível de "Nome: ____" com o texto do Editar na linha', () => covered([words('Maria', 12, 78, 88)], {
  text: [['Nome: ______________', 12, 40, 100]],
  letters: lettersOf([{ str: 'Nome: ______________', x0: 40 / 300, y0: 90 / 200, x1: (40 + textWidth('Nome: ______________', 'Helvetica', 12)) / 300, y1: 102 / 200 }]),
}));

const square = (ctx) => { for (const [x, y, w, h] of [[100, 90, 10, 1], [100, 99, 10, 1], [100, 90, 1, 10], [109, 90, 1, 10]]) ctx.fillRect(x, y, w, h); };
for (const [name, at] of [['dentro', [101, 91, 109, 99]], ['no tamanho do toque', [93, 83, 117, 107]], ['um pouco fora', [98, 86, 114, 102]]]) {
  no(`✓ no quadradinho (${name})`, () => covered([{ type: 'check', ...box(...at), color: '#1d4ed8', width: 2 }], { text: [['Sim', 10, 114, 99]].filter(() => name === 'dentro'), draw: square }));
}
no('numeração, cabeçalho e rubrica em margem vazia', () => covered([
  words('1 de 7', 10, 250, 176), words('Contrato', 10, 24, 8), { type: 'rubric', ...box(20, 160, 76, 185), rubric: rubricFromStrokes([[[0.1, 0.5], [0.3, 0.1], [0.5, 0.9], [0.9, 0.4]]], { color: '#1d4ed8', width: 2 }, { width: 200, height: 90 }, 1) },
], { text: [['Texto da página', 12, 40, 100]] }));
no('imagem ao lado do texto, sem encostar', () => covered([image(SEAL, 40 + textWidth('CPF 123', 'Helvetica', 12) + 2, 80, 160, 120)], { text: [['CPF 123', 12, 40, 100]] }));
no('imagem opaca em papel vazio e em fundo liso', () => covered([image(SEAL, 200, 20, 240, 60), image(SEAL, 20, 130, 60, 170)], {
  text: [['CPF 123', 12, 40, 100]], draw: (ctx) => { ctx.fillStyle = '#c7d2fe'; ctx.fillRect(0, 120, 300, 80); },
}));
no('imagem opaca sobre a borda de um fundo liso', () => covered([image(SEAL, 100, 100, 160, 140)], { draw: (ctx) => { ctx.fillStyle = '#c7d2fe'; ctx.fillRect(0, 120, 300, 80); } }));

// ---------- Fotos, desenhos e código de barras ----------
const scene = (ctx) => {
  for (let x = 0; x < 160; x++) for (let y = 0; y < 100; y += 2) {
    const v = Math.round(128 + 70 * Math.sin(x / 19) * Math.cos(y / 23) + 20 * Math.sin(x / 3));
    ctx.fillStyle = `rgb(${v} ${255 - v} ${Math.round(v / 2)})`;
    ctx.fillRect(60 + x, 40 + y, 1, 2);
  }
};
yes('imagem opaca sobre parte de uma foto', () => covered([image(PLAIN, 100, 70, 130, 95)], { draw: scene }));
yes('foto desfocada: só degradê', () => covered([image(PLAIN, 90, 60, 140, 110)], { draw: (ctx) => { for (let x = 0; x < 160; x++) { const v = Math.round(128 + 100 * Math.sin(x / 9)); ctx.fillStyle = `rgb(${v} ${v} ${v})`; ctx.fillRect(60 + x, 40, 1, 100); } } }));
// Cor que só muda aos poucos: v dá o cinza de cada ponto; noise, o ruído do sensor.
const shade = (v, { noise = 0 } = {}) => (ctx) => {
  let seed = 1;
  const { canvas } = ctx;
  for (let y = 0, q = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++, q += 4) {
      seed = (seed * 16807) % 2147483647;
      const value = v(x / S, y / S) + (noise ? ((seed % 1000) / 500 - 1) * noise : 0);
      for (let c = 0; c < 3; c++) canvas.data[q + c] = value;
      canvas.data[q + 3] = 255;
    }
  }
};
const slope = (x) => 40 + x * 1.2; // 60 níveis em 50 pontos
const shadow = (x, y) => 250 - 0.5 * Math.max(0, y - 80); // a sombra do scanner no pé da folha: 60 níveis em 120 pontos
for (const noise of [0, 6]) {
  yes(`em foto, trecho sem borda nenhuma sob uma imagem opaca de 50 × 40, ruído ${noise}`, () => covered([image(PLAIN, 100, 70, 150, 110)], { smooth: true, draw: shade(slope, { noise }) }));
  yes(`em foto, o mesmo de cima para baixo, com desenho grosso, ruído ${noise}`, () => covered([ink([Array.from({ length: 24 }, (_, i) => [i % 2 ? 170 : 100, 50 + i * 2.5])], 4)], { smooth: true, draw: shade((x, y) => 120 + y, { noise }) }));
  no(`numeração, rubrica, ✓ e riscado em margem com sombra, ruído ${noise}`, () => covered([
    words('Página 1 de 7', 10, 220, 176), words('Contrato', 14, 24, 150), { type: 'check', ...box(100, 150, 112, 162), color: '#1d4ed8', width: 2 }, line('strike', 130, 120, 200, 190),
    { type: 'rubric', ...box(20, 160, 76, 185), rubric: rubricFromStrokes([[[0.1, 0.5], [0.3, 0.1], [0.5, 0.9], [0.9, 0.4]]], { color: '#1d4ed8', width: 2 }, { width: 200, height: 90 }, 1) },
  ], { draw: shade(shadow, { noise }) }));
  no(`imagem opaca em papel com ruído ${noise} e quase sem sombra`, () => covered([image(SEAL, 200, 20, 240, 60)], { draw: shade((x) => 250 - x / 20, { noise }) }));
}
test('página com texto selecionável: a cor que muda aos poucos não conta', async () => clean(await covered([image(PLAIN, 100, 70, 150, 110)], { draw: shade(slope) })));
yes('em foto, imagem do Editar com cor que muda aos poucos, e outra opaca por cima', () => {
  stored('suave', (ctx) => shade((x) => 100 + x * 4)(ctx), 120, 120);
  return covered([image('suave', 100, 60, 180, 140), image(PLAIN, 104, 70, 170, 120)], { smooth: true });
});
no('traço fino sobre a foto', () => covered([ink([[[70, 60], [180, 120]]], 2)], { draw: scene }));
yes('imagem opaca sobre um código de barras', () => covered([image(PLAIN, 90, 60, 150, 120)], { draw: (ctx) => { for (let i = 0, x = 80; i < 40; i++) { ctx.fillRect(x, 60, 1 + (i % 3) * 0.6, 50); x += 2.4 + (i * 7 % 3) * 0.8; } } }));
yes('letra clara em fundo escuro', () => covered([image(PLAIN, 36, 84, 100, 106)], { draw: (ctx) => { ctx.fillStyle = '#1e293b'; ctx.fillRect(20, 60, 200, 80); ctx.fillStyle = '#ffffff'; ctx.font = '12px Helvetica'; ctx.fillText('CPF 123', 40, 100); } }));

// ---------- O que não se vê, e o que a pessoa pôs antes ----------
const hidden = lettersOf([{ str: 'CPF 123', x0: 40 / 300, y0: 90 / 200, x1: 90 / 300, y1: 103 / 200 }]);
yes('texto invisível sob uma imagem opaca', () => covered([image(PLAIN, 36, 84, 100, 106)], { letters: hidden }));
yes('texto invisível sob o texto do Editar', () => covered([words('NOVO', 12, 40, 88)], { letters: hidden }));
no('texto invisível longe da edição', () => covered([image(PLAIN, 36, 20, 100, 60)], { letters: hidden }));
no('texto invisível sob um traço fino', () => covered([line('strike', 36, 96, 100, 96)], { letters: hidden }));

const draft = words('Rascunho', 14, 60, 80);
yes('"Rascunho" do Editar e uma imagem opaca por cima', () => covered([draft, image(PLAIN, 50, 70, 140, 110)]));
no('a imagem primeiro e "Rascunho" por cima dela, em papel vazio', () => covered([image(PLAIN, 50, 70, 140, 110), draft]));
yes('assinatura do Editar e uma imagem opaca por cima', () => covered([image(SIGNATURE, 60, 60, 120, 120), image(PLAIN, 50, 50, 130, 130)]));
yes('texto escrito numa tarja e uma imagem opaca por cima', () => covered([image(PLAIN, 50, 70, 160, 110)], { redactions: [{ ...box(60, 80, 150, 96), text: 'NOVO NOME', color: 'white', order: 0.5 }] }));
no('a mesma imagem embaixo da tarja', () => covered([image(PLAIN, 62, 82, 80, 94)], { redactions: [{ ...box(60, 80, 150, 96), text: 'NOVO NOME', color: 'white', order: 5 }] }));
for (const [name, at] of [['à direita', [62, 82]], ['à esquerda', [20, 82]], ['em cima', [46, 60]], ['embaixo', [46, 91]]]) {
  no(`texto do Editar que cruza a borda de uma imagem branca lisa, ${name}`, () => covered([image(PLAIN, 50, 70, 80, 94), words('NOVO NOME', 12, ...at)]));
}
const WHITE_LETTERS = stored('letras-brancas', (ctx) => { ctx.fillStyle = '#ffffff'; ctx.font = '14px Helvetica'; ctx.fillText('CPF 123', 2, 34); });
yes('imagem de letra branca e fundo transparente, com outra opaca por cima', () => covered([image(WHITE_LETTERS, 40, 60, 100, 120), image(PLAIN, 36, 76, 104, 100)]));
yes('texto branco do Editar e uma imagem opaca por cima', () => covered([{ ...words('Rascunho', 14, 60, 80), color: '#ffffff' }, image(PLAIN, 50, 70, 140, 110)]));
yes('desenho de dentro de uma imagem, com outra opaca por cima', () => covered([image(SEAL, 40, 60, 100, 120), image(PLAIN, 60, 66, 90, 100)]));
yes('duas imagens translúcidas que, somadas, tapam', () => {
  const half = stored('meia', (ctx) => { ctx.globalAlpha = 0.5; ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 60, 60); });
  return covered([image(half, 36, 84, 100, 106), image(half, 36, 84, 100, 106)], { text: [['CPF 123', 12, 40, 100]] });
});
no('uma imagem translúcida só: ainda dá para ler', () => covered([image('meia', 36, 84, 100, 106)], { text: [['CPF 123', 12, 40, 100]] }));

test('na dúvida, vale como tapado: a imagem que o leitor de PDF não abre', async () => {
  assert.ok(await covered([image(PLAIN, 36, 84, 100, 106)], { uncertain: true }));
  clean(await covered([line('strike', 36, 96, 100, 96, 1)], {}));
});

test('página girada: a mesma resposta nos quatro giros', async () => {
  for (const turn of [0, 90, 180, 270]) {
    const sideways = turn % 180 !== 0;
    const page = sideways ? { width: 200, height: 300 } : PAGE;
    const draw = () => {
      const { canvas, ctx } = blankPage(page, S);
      ctx.translate(page.width / 2, page.height / 2);
      ctx.rotate((turn * Math.PI) / 180);
      ctx.translate(-150, -100);
      ctx.font = '12px Helvetica';
      ctx.fillText('CPF 123', 40, 100);
      return canvas;
    };
    const run = (edits) => findCovered({ base: draw(), page, edits: rotateEdits(edits, turn), make: makeCanvas });
    assert.ok(await run([image(PLAIN, 36, 84, 100, 106)]), `imagem, ${turn}`);
    assert.ok(await run([words('NOVO', 12, 40, 88)]), `texto, ${turn}`);
    clean(await run([line('strike', 36, 96, 100, 96)]), `riscado, ${turn}`);
  }
});

// ---------- Página enorme ----------
// Um cartaz com linhas de texto de ponta a ponta e uma edição do tamanho dele.
function poster(page, { size = 8, every = 90, across = 130 } = {}) {
  const side = measureSide(page);
  const scale = side / Math.max(page.width, page.height);
  const { canvas, ctx } = blankPage(page, scale);
  ctx.font = `${size}px Helvetica`;
  for (let y = 60; y < page.height - 20; y += every) for (let x = 20; x < page.width - 60; x += across) ctx.fillText('CPF 123', x, y);
  return { canvas, scale, every, across };
}
const placed = (page, id, x0, y0, x1, y1) => ({ type: 'image', image: id, x0: x0 / page.width, y0: y0 / page.height, x1: x1 / page.width, y1: y1 / page.height, order: 1 });

test('cartaz: a medida anda por pedaços, e nenhuma letra pequena se perde entre eles', async () => {
  const page = { width: 1190, height: 1684 }; // A2: 8 milhões de pontos
  const { canvas, scale, every, across } = poster(page);
  let [largest, pauses] = [0, 0];
  const make = (w, h) => { largest = Math.max(largest, w * h); return makeCanvas(w, h); };
  const cover = await findCovered({ base: canvas, page, edits: [placed(page, PLAIN, 0, 0, 1190, 1684)], make, pause: async () => { pauses++; } });
  assert.ok(cover, 'a imagem tapa a página inteira');
  assert.ok(largest <= 1e6, `pedaço de ${largest} pontos`);
  assert.ok(pauses >= 12, `${pauses} pausas`);
  for (let y = 60; y < page.height - 20; y += every) {
    for (let x = 20; x < page.width - 60; x += across) {
      const part = cover.share({ x0: x / page.width, y0: (y - 6) / page.height, x1: (x + 28) / page.width, y1: y / page.height });
      assert.ok(part > 0.9, `${part} da letra em ${x}, ${y}, escala ${scale}`);
    }
  }
});

test('página grande demais para medir a letra pequena: o que a edição pega vale como tapado', async () => {
  const page = { width: 2384, height: 3370 }; // A0
  const { canvas } = blankPage(page, measureSide(page) / page.height);
  assert.ok(await findCovered({ base: canvas, page, edits: [placed(page, PLAIN, 100, 100, 200, 200)], make: makeCanvas }));
});

// ---------- As palavras que ficam no OCR ----------
test('palavra tapada por uma edição nova sai, mesmo que outra tenha deixado de tapar ali', () => {
  const words = [{ text: 'RASCUNHO', x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.2, last: true }, { text: 'FICA', x0: 0.1, y0: 0.6, x1: 0.3, y1: 0.7, last: true }];
  const cover = (parts) => ({ patches: new Map(Object.entries(parts)), shareOf: (key, { y0 }) => (y0 < 0.5 ? parts[key] ?? 0 : 0) });
  const kept = (now, since) => keepWords(words, cover(now), { edits: [], since: since && cover(since) }).map(({ text }) => text);
  assert.deepEqual(kept({ pagina: 0, 1: 0.8 }, { pagina: 0.9 }), ['FICA']);
  assert.deepEqual(kept({ pagina: 0.9 }, { pagina: 0.9 }), ['RASCUNHO', 'FICA'], 'o que já estava tapado na leitura não conta de novo');
  assert.deepEqual(kept({ pagina: 0.9 }, null), ['FICA']);
});
