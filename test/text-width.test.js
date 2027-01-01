// A largura dos trechos de texto de uma página (pageTextItems, em pdf-render.js): a mesma página gravada de dois jeitos, que
// se veem iguais, tem de dar os mesmos trechos nos mesmos lugares. Dados fictícios.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startRenderer, stopRenderer } from './helpers/pdfjs.js';
import { makeRawPdf } from './helpers/pdf.js';
import { openPdf } from '../web/js/pdf-reader.js';
import { findInPieces } from '../web/js/find-data.js';

let textItems;
before(async () => { ({ pageTextItems: textItems } = await startRenderer()); });
after(stopRenderer);

const CMAP = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def
1 begincodespacerange <0000> <FFFF> endcodespacerange
7 beginbfchar <0028> <0301> <0029> <0078> <0003> <0020> <0024> <0041> <0025> <00660069> <0026> <05D0> <0027> <05D1> endbfchar
1 beginbfrange <0030> <0039> <0030> endbfrange endcmap end end`;

// content: o conteúdo da página; form, mask e note: os de um bloco, de uma máscara e de uma anotação. Cada um é uma lista de
// instruções, e k (1 ou -1) diz o sinal com que o tamanho, as folgas, a matriz e os deslocamentos do texto são gravados.
function pdf({ content, form = '', inner = '', mask = '', note = '', size = 8 }, k) {
  const block = (data, more = '') => ({ dict: `/Type /XObject /Subtype /Form /BBox [0 0 600 400] ${more} /Resources 10 0 R`, data: data || ' ' });
  return makeRawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Contents 4 0 R /Resources 10 0 R /Annots [17 0 R] >>',
    4: { data: content },
    5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    6: '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding /WinAnsiEncoding >>',
    7: '<< /Type /Font /Subtype /Type0 /BaseFont /Arial /Encoding /Identity-H /ToUnicode 8 0 R /DescendantFonts [9 0 R] >>',
    8: { data: CMAP },
    9: '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Arial /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 600 /W [3 [280] 36 [700 520 610 480 600 0]] /FontDescriptor 18 0 R >>',
    10: `<< /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R /F4 11 0 R >> /XObject << /B 12 0 R /C 13 0 R /G 14 0 R >> /ExtGState << /E << /Font [5 0 R ${k * size}] >> /M << /SMask << /S /Luminosity /G 15 0 R >> >> >> >>`,
    11: '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 10 10] /FontMatrix [0.1 0 0 0.1 0 0] /FirstChar 97 /LastChar 98 /Widths [7 5] /Encoding << /Differences [97 /a /b] >> /CharProcs << /a 16 0 R /b 16 0 R >> >>',
    12: block(form, '/Matrix [0.9 0.1 -0.1 0.9 12 7]'), 13: block(inner, '/Matrix [1 0 0 1 5 -20]'),
    14: block(form, '/Group << /S /Transparency /I true >>'), 15: block(mask, '/Group << /S /Transparency /CS /DeviceGray >>'),
    16: { data: '7 0 0 0 6 6 d1 0 0 6 6 re f' },
    17: '<< /Type /Annot /Subtype /Stamp /Rect [0 0 600 400] /AP << /N 19 0 R >> /F 4 >>',
    18: '<< /Type /FontDescriptor /FontName /Arial /Flags 32 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>',
    19: block(note),
  }).bytes;
}

const T = '(O doc do dono da casa e da rua 529.982.247-25 no fim da linha) Tj';
// font: a letra; at: a matriz; gaps: as folgas; go: um deslocamento de linha.
const font = (k, name, size) => `/${name} ${k * size} Tf`;
const at = (k, x, y, [a, b, c, d] = [1, 0, 0, 1]) => `${k * a} ${k * b} ${k * c} ${k * d} ${x} ${y} Tm`;
const gaps = (k, letter, word) => `${k * letter} Tc ${k * word} Tw`;
const go = (k, x, y, op = 'Td') => `${k * x} ${k * y} ${op}`;
const turned = (deg) => { const r = (deg * Math.PI) / 180; return [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r)].map((v) => Number(v.toFixed(6))); };

const SCENES = {
  'uma linha': (k) => ({ content: `BT ${font(k, 'F1', 8)} ${at(k, 30, 200)} ${T} ET` }),
  'letras e tamanhos diferentes na linha': (k) => ({ content: `BT ${font(k, 'F1', 8)} ${at(k, 30, 200)} (Nome do dono ) Tj ${font(k, 'F2', 8)} (da casa e da rua ) Tj ${font(k, 'F2', 11)} (a b c ) Tj ${font(k, 'F1', 6)} (529.982.247-25 no fim) Tj ET` }),
  'os dois jeitos na mesma linha': (k) => ({ content: `BT ${font(1, 'F1', 8)} ${at(1, 30, 200)} (Nome do dono da casa) Tj ET BT ${font(k, 'F1', 8)} ${at(k, 130, 200)} (e da rua 529.982.247-25) Tj ET BT ${font(1, 'F1', 8)} ${at(1, 260, 200)} (e do lote a b c) Tj ET` }),
  'folga entre palavras e letras': (k) => ({ content: [[0, 2], [0, -1], [0.5, 0], [-0.4, 0], [0.5, -1], [-0.3, 3]].map(([l, w], i) => `BT ${font(k, 'F1', 8)} ${gaps(k, l, w)} ${at(k, 30, 350 - 20 * i)} ${T} ET`).join('\n') }),
  'ajustes dentro do texto': (k) => ({ content: `BT ${font(k, 'F1', 8)} ${at(k, 30, 200)} [(O d) 40 (oc do) -300 (dono ) -90 (da) 120 (casa) -450 (529.982) -60 (.247-25) -2000 (longe daqui a b)] TJ ET` }),
  'escala horizontal': (k) => ({ content: [80, 130, 50].map((z, i) => `BT ${font(k, 'F1', 8)} ${z} Tz ${gaps(k, 0.3, -0.5)} ${at(k, 30, 300 - 30 * i)} ${T} ET`).join('\n') }),
  'dentro de blocos': (k) => ({ content: `BT ${font(k, 'F1', 8)} ${at(k, 30, 300)} ${T} ET /B Do /G Do BT ${font(k, 'F1', 8)} ${at(k, 30, 100)} ${T} ET`, form: `q 1.5 0 0 1.5 10 10 cm BT ${font(k, 'F1', 8)} ${at(k, 20, 100)} ${T} ET Q /C Do`, inner: `BT ${font(k, 'F2', 9)} ${at(k, 20, 80)} ${T} ET` }),
  'bloco com a letra de quem o chamou': (k) => ({ content: `${font(k, 'F1', 8)} ${gaps(k, 0.2, 1)} /B Do`, form: `BT ${at(k, 30, 200)} ${T} ET` }),
  'a mesma frase repetida': (k) => ({ content: [[30, 300], [30, 300], [30.3, 300], [30, 250], [200, 250], [30, 300]].map(([x, y]) => `BT ${font(k, 'F1', 8)} ${at(k, x, y)} (a casa 529.982.247-25 e a rua) Tj ET`).join('\n') }),
  'uma frase que começa no meio da outra': (k) => ({ content: `BT ${font(k, 'F1', 8)} ${at(k, 30, 200)} (a casa e a rua) Tj ET BT ${font(k, 'F1', 8)} ${at(k, 36.672, 200)} (casa do dono) Tj ET` }),
  'linhas com os outros comandos': (k) => ({ content: `BT ${font(k, 'F1', 8)} ${k * 12} TL ${at(k, 30, 300)} (a casa do dono) Tj T* (e a rua 529.982.247-25) Tj (o lote a b c) ' ${k} ${k * 0.2} (o n do lote e o a) " ${go(k, 15, -14)} (mais uma linha aqui) Tj ${go(k, 5, -16, 'TD')} (e outra linha) Tj T* (e a do fim) Tj ET` }),
  'letra dada pelo estado': (k) => ({ content: `/E gs BT ${at(k, 30, 200)} ${T} ET` }),
  'texto acima e abaixo da linha': (k) => ({ content: `BT ${font(k, 'F1', 8)} ${at(k, 30, 200)} (a casa do ) Tj ${k * 3} Ts (dono a b) Tj 0 Ts ( e a rua) Tj ET` }),
  'página com máscara': (k) => ({ content: `BT ${font(k, 'F1', 8)} ${at(k, 30, 250)} (a casa do dono) Tj ET q /M gs BT ${font(k, 'F1', 8)} ${at(k, 30, 200)} ${T} ET Q`, mask: `1 g BT ${font(k, 'F1', 8)} ${at(k, 30, 200)} (a casa do dono e mais) Tj ET` }),
  'espaço no fim do trecho, com uma máscara antes do seguinte': (k) => ({ content: `BT ${font(k, 'F1', 8)} ${at(k, 30, 200)} (O doc do dono da casa e da rua 529.982.247-25 ) Tj /M gs ${k * 3} Ts (1) Tj ET`, mask: `BT ${font(k, 'F1', 8)} ${at(k, 30, 180)} (X) Tj ET` }),
  'espaço no fim do trecho, com outra linha depois': (k) => ({ content: `BT ${font(k, 'F1', 8)} ${at(k, 200, 200)} (O doc do dono 529.982.247-25 ) Tj ${k * 3} Ts (1) Tj 0 Ts ${at(k, 30, 180)} (a casa ) Tj ${at(k, 30, 160)} (e a rua) Tj ET` }),
  'máscara com a mesma frase no mesmo ponto': (k) => ({ content: `q /M gs BT ${font(k, 'F1', 8)} ${at(k, 30, 200)} ${T} ET Q`, mask: `BT ${font(1, 'F1', 8)} ${at(1, 30, 200)} ${T} ET BT ${font(-1, 'F1', 4)} ${at(-1, 30, 200)} ${T} ET` }),
  'a mesma frase em dois tamanhos no mesmo ponto': (k) => ({ content: `BT ${font(k, 'F1', 4)} ${at(k, 30, 200)} ${T} ET BT ${font(k, 'F1', 8)} ${at(k, 30, 200)} ${T} ET` }),
  'acento no começo do trecho': (k) => ({ content: `BT ${font(k, 'F3', 9)} ${at(k, 30, 200)} <0028002400030025000300350032> Tj ET` }),
  'letra sem largura no começo do trecho': (k) => ({ content: `BT ${font(k, 'F3', 9)} ${at(k, 30, 200)} <0029002400030025000300350032> Tj ET` }),
  'ajustes seguidos e no começo': (k) => ({ content: `BT ${font(k, 'F1', 8)} ${gaps(k, 1, 0.5)} ${at(k, 30, 200)} [-300 (a casa) 40 -60 (do dono) -90 0 (529.982.247-25) 20] TJ (e a rua) Tj ET` }),
  'matriz ampliada junto da borda': (k) => ({ content: [[7, 0], [9, 1], [560, 0]].map(([x, w], i) => `BT ${font(k, 'F1', 8)} ${gaps(k, 0.2, w)} ${at(k, x, 340 - 60 * i, [3, 0, 0, 3])} (a b c 529.982 e a) Tj ET`).join('\n') }),
  'anotação com texto': (k) => ({ content: `BT ${font(k, 'F1', 8)} ${at(k, 30, 200)} (a casa do dono) Tj ET`, note: `BT ${font(k, 'F1', 8)} ${at(k, 90, 200)} ( e a rua) Tj ET` }),
  'letras de dois bytes, com ligação': (k) => ({ content: `BT ${font(k, 'F3', 9)} ${gaps(k, 0.2, 1)} ${at(k, 30, 200)} <002400030025000300350032003900030025002400030024> Tj ET` }),
  'letras desenhadas': (k) => ({ content: `BT ${font(k, 'F4', 8)} ${gaps(k, 1, 0)} ${at(k, 30, 200)} (abba) Tj -400 0 0 rg [(ab) ${-300} (ba)] TJ ET` }),
  'linhas giradas': (k) => ({ content: [90, 180, 270, 37, 184].map((deg, i) => `BT ${font(k, 'F1', 8)} ${at(k, 300 + 20 * i, 200, turned(deg))} ${gaps(k, 0.1, 0.5)} (a casa 529.982.247-25 e a rua) Tj ET`).join('\n') }),
  'matriz com o tamanho': (k) => ({ content: `BT ${font(k, 'F1', 1)} ${at(k, 30, 200, [8, 0, 0, 8])} ${T} ${at(k, 30, 180, [6, 0, 1, 9])} ${T} ET q 2 0 0 -2 20 390 cm BT ${font(k, 'F1', 4)} ${at(k, 10, 50, [1, 0, 0, -1])} ${T} ET Q` }),
  'linha que passa da página': (k) => ({ content: `BT ${font(k, 'F1', 8)} ${at(k, 500, 200)} ${T} ET BT ${font(k, 'F1', 8)} ${at(k, 30, 100)} ${T} ET` }),
};

const round = (items) => items.map(({ str, x0, y0, x1, y1, quad, loose }) => [str, loose ? 'inteiro' : '', ...[x0, y0, x1, y1, ...(quad ?? []).flat()].map((v) => Number(v.toFixed(5)))].join(' '));
const close = (a, b, name) => {
  assert.equal(a.length, b.length, name);
  a.forEach((item, i) => {
    assert.equal(item.str, b[i].str, name);
    assert.ok(!item.loose, `${name}: ${item.str} sem medida`);
    const flat = (each) => [each.x0, each.y0, each.x1, each.y1, ...(each.quad ?? []).flat()];
    flat(item).forEach((v, k) => assert.ok(Math.abs(v - flat(b[i])[k]) < 1e-4, `${name}: ${round([item])} e ${round([b[i]])}`));
  });
};

for (const [name, scene] of Object.entries(SCENES)) {
  test(`largura do texto: ${name}`, async () => {
    const plain = await textItems({}, pdf(scene(1), 1), 0);
    assert.ok(plain.items.length, 'sem texto, a cena não prova nada');
    close((await textItems({}, pdf(scene(-1), -1), 0, { exact: true })).items, plain.items, name);
    assert.deepEqual((await textItems({}, pdf(scene(1), 1), 0, { exact: true })).items, plain.items, `${name}, sem mudança`);
  });
}

// Duas linhas iguais no mesmo ponto, com folgas diferentes: não dá para saber qual é qual.
test('trecho sem medida certa: fica com a maior largura possível, marcado, e nunca com menos que a da página', async () => {
  const scene = (k) => ({ content: [1, 0].map((word) => `BT ${font(k, 'F1', 8)} ${gaps(k, 0.5, word)} ${at(k, 30, 200)} ${T} ET`).join('\n') });
  const [plain] = (await textItems({}, pdf(scene(1), 1), 0)).items;
  const [item] = (await textItems({}, pdf(scene(-1), -1), 0, { exact: true })).items;
  assert.equal(item.str, plain.str);
  assert.equal(item.loose, true);
  assert.equal(item.x0, plain.x0);
  assert.ok(item.x1 >= plain.x1, `${item.x1} e ${plain.x1}`);
});

test('trecho que muda de direção no meio: marcado', async () => {
  const scene = (k) => ({ content: `BT ${font(k, 'F3', 9)} ${at(k, 200, 200)} <0028> Tj ${at(k, 200, 200, [0.8, 0.6, -0.6, 0.8])} <0024002500350032> Tj ET` });
  const [item] = (await textItems({}, pdf(scene(-1), -1), 0, { exact: true })).items;
  assert.equal(item.loose, true);
});

test('dado partido em dois trechos, com o primeiro marcado: um dado só, com os dois na área; o texto vizinho fica fora', () => {
  const size = { width: 1, height: 1 };
  const made = (str, x0, x1, more) => ({ str, xs: Array.from({ length: str.length + 1 }, (_, i) => x0 + ((x1 - x0) * i) / str.length), y0: 0.1, y1: 0.12, ...more });
  const turned = (pieces) => pieces.map((piece) => ({ ...piece, xs: piece.xs.map((x) => 1 - x) }));
  for (const [value, cut] of [['529.982.247-25', 5], ['529.982.247-25', 8], ['11.222.333/0001-81', 14], ['(11) 91234-5678', 8], ['maria.silva@exemplo.com', 3], ['maria.silva@exemplo.com', 11], ['maria.silva@exemplo.com', 12], ['maria.silva@exemplo.com', 15], ['maria.silva@exemplo.com.br', 23]]) {
    for (const second of [{}, { loose: true }]) for (const turn of [(pieces) => pieces, turned]) {
      const found = findInPieces(turn([made(`Nome ${value.slice(0, cut)}`, 0.1, 0.5, { loose: true }), made(value.slice(cut), 0.3, 0.45, second), made(' Rua', 0.45, 0.5)]), size);
      assert.deepEqual(found.map((each) => each.value), [value], `${value}, ${cut}`);
      const [from, to] = turn === turned ? [1 - found[0].rect.x1, 1 - found[0].rect.x0] : [found[0].rect.x0, found[0].rect.x1];
      assert.ok(from <= 0.1 + 1e-9 && to >= 0.5 - 1e-9, `${value}, ${cut}`);
    }
  }
  for (const [value, next] of [['529.982.247-25', 'Rua'], ['529.982.247-25', '1 lote'], ['maria.silva@exemplo.com', 'Rua'], ['(11) 91234-5678', 'e a rua']]) {
    const [found, ...others] = findInPieces([made(`Nome ${value}`, 0.1, 0.5, { loose: true }), made(next, 0.3, 0.45)], size);
    assert.equal(others.length, 0);
    assert.equal(found.value, value, next);
  }
});

test('só o documento que pede a medida pelas letras a recebe', async () => {
  const made = ({ content = '', form = ' ', state = '', extra = '' }) => openPdf(makeRawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R 8 0 R] /Count 2 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 4 0 R /Resources 7 0 R >>', 4: { data: content, dict: extra },
    5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    6: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 300 400] /Resources 7 0 R', data: form },
    7: `<< /Font << /F-1 5 0 R >> /XObject << /B 6 0 R >> /ExtGState << /E << ${state} >> >> >>`,
    8: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << >> >>',
  }).bytes).then((doc) => doc.usage.exact);
  const write = (size) => `BT /F-1 ${size} Tf 1 0 0 1 30 200 Tm (a casa) Tj ET`;
  for (const scene of [{ content: write(8) }, { content: `${write('+8.5')} -3 0 0 1 2 3 cm /B Do`, form: write(12) }, { content: '/E gs', state: '/LW 2' }, { content: `/F-1 % -3 Tf\n 8 Tf` }, { content: '/F-1 8.50 Tf -3 0 Td' }]) assert.equal(await made(scene), false, JSON.stringify(scene));
  for (const scene of [
    { content: write(-8) }, { content: write('-.5') }, { content: write('--8') }, { content: write('-\n8') }, { content: `${write(8)} BT /F-1 -8Tf ET` },
    { content: '/F-1 -8 % Tf\n Tf' }, { content: '/F-1 -8\0Tf' }, { content: `/F-1 -8${' '.repeat(90)}Tf` }, { content: `/F-1 -8.${'0'.repeat(90)} Tf` }, { content: '/F-1 -8e+0 Tf' },
    { content: '/F-1 - 8 Tf' }, { content: '/F-1 Tf' }, { content: '/F-1 3 -8 Tf' },
    { content: '/B Do', form: write(-8) }, { content: '/E gs', state: '/Font [5 0 R -8]' }, { content: write(8), extra: '/Filter /Desconhecido' },
  ]) assert.equal(await made(scene), true, JSON.stringify(scene));
});
