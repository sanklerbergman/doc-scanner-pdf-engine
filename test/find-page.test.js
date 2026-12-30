// A área sugerida pelo "Procurar dados para tarjar" (#104), do arquivo aberto ao PDF pronto: cobre o dado inteiro, sem passar
// para o texto vizinho, em cada giro do texto, da página e do app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sheet, open, search, accept, areas, outside, generate, reading } from './helpers/find-page.js';
import { openJpeg } from './helpers/app.js';
import { everything } from './helpers/everything.js';
import { makeDocx, p } from './helpers/docx.js';
import { blankPage, jpegOf } from './helpers/canvas.js';
import { openPdf, PdfStream } from '../web/js/pdf-reader.js';
import { findInPieces } from '../web/js/find-data.js';
import { makeRawPdf } from './helpers/pdf.js';

const CPF = '529.982.247-25';
const PLACES = { 'só o dado': ['', ''], 'no começo': ['', ' conferido hoje no local'], 'no fim': ['Documento do titular ', ''], 'no meio': ['CPF ', ' ok'] };
const LIMIT = 0.0101; // 1% do dado

const WAYS = [[0, 0, 0], [180, 0, 0], [0, 180, 0], [0, 180, 180], [270, 90, 0]]; // giro do texto, da página e do app

test('dado partido em dois trechos na mesma linha: achado e coberto em cada giro', async () => {
  for (const [deg, rotate, turn] of WAYS) for (const how of [{ gap: 0 }, { gap: 1 }, { gap: 0, other: true }, { gap: 0.3, other: true }, { gap: 1, other: true }]) {
    for (const [name, [before, after]] of Object.entries(PLACES)) {
      const scene = sheet({ deg, rotate, before, after, data: ['529.982', '.247-25'], ...how });
      const marks = await areas(scene, turn);
      const label = `texto ${deg}, página ${rotate}, app ${turn}, ${name}, ${JSON.stringify(how)}`;
      assert.equal(marks.length, 1, label);
      assert.ok(outside(scene, 'data', marks, turn) <= LIMIT, label);
    }
  }
});

test('cada tipo de dado, com letras largas e estreitas ao lado: coberto, e o vizinho não mais que na folha de pé', async () => {
  for (const data of [CPF, '11.222.333/0001-81', 'maria.silva@exemplo.com', '(11) 91234-5678']) {
    for (const [before, after] of [['', ' WWW MMM illi'], ['illi fil ', ' WWM MW'], ['WWM MW ', ' illi fil'], ['WWW MMM illi ', '']]) {
      let upright;
      for (const [deg, rotate, turn] of WAYS) {
        const scene = sheet({ deg, rotate, before, after, data });
        const marks = await areas(scene, turn);
        const label = `${before}[${data}]${after}, texto ${deg}, página ${rotate}, app ${turn}`;
        assert.equal(marks.length, 1, label);
        assert.ok(outside(scene, 'data', marks, turn) <= LIMIT, label);
        const near = 1 - outside(scene, 'rest', marks, turn);
        upright ??= near;
        assert.ok(near <= upright + 1e-9 && near < 0.03, `${label}: ${near} do vizinho, de pé ${upright}`);
      }
    }
  }
});

test('no PDF gerado, o dado não está na imagem nem no texto, e o resto da linha continua', async () => {
  for (const [deg, rotate, turn] of WAYS) for (const [name, [before, after]] of Object.entries(PLACES)) {
    const scene = sheet({ deg, rotate, before, after, data: CPF });
    const marks = await areas(scene, turn);
    const bytes = await generate();
    const label = `texto ${deg}, página ${rotate}, app ${turn}, ${name}`;
    const all = await everything(bytes);
    assert.ok(!all.includes(CPF) && !all.includes('247-25'), `${label}: o texto`);
    const doc = await openPdf(bytes);
    const pictures = [...doc.entries.keys()].map((num) => doc.object(num)).filter((value) => value instanceof PdfStream && value.dict.get('Filter')?.value === 'DCTDecode');
    assert.equal(pictures.length, 1, label);
    const { width, height, data } = await openJpeg(pictures[0].data);
    let red = 0;
    for (let q = 0; q < data.length; q += 4) red += data[q] > 150 && data[q + 1] < 90 && data[q + 2] < 90;
    assert.equal(red, 0, `${label}: pontos do dado à vista`);
    // O retângulo preto do texto vizinho, fora da tarja (que também é preta).
    const { spots, place, size } = scene;
    for (const [from, to] of spots.rest) {
      const [x, y] = place((from + to) / 2, size * 0.35, turn);
      assert.ok(!marks.some((m) => x >= m.x0 && x <= m.x1 && y >= m.y0 && y <= m.y1), `${label}: vizinho sob a tarja`);
      assert.ok(data[(Math.floor(y * height) * width + Math.floor(x * width)) * 4] < 60, `${label}: o vizinho sumiu`);
    }
  }
});

// Medidas na v5.13.14.
const near = (marks, expected, label) => {
  assert.equal(marks.length, expected.length, label);
  marks.forEach((m, i) => [m.x0, m.y0, m.x1, m.y1].forEach((v, k) => assert.ok(Math.abs(v - expected[i][k]) < 1e-6, `${label}: ${JSON.stringify(m)}`)));
};
test('texto de pé, Word, foto e página digitalizada: as mesmas áreas de antes', async () => {
  near(await areas(sheet({ data: CPF, size: 9 })), [[0.385925, 0.47525, 0.614075, 0.51125]], 'PDF');
  near(await areas(sheet({ data: CPF, before: 'WWW illi ', after: ' MMM fil', size: 9 })), [[0.393397150, 0.47525, 0.621572477, 0.51125]], 'PDF, no meio');
  const word = await open(new File([makeDocx({ body: [CPF, 'maria.silva@exemplo.com'].map((d) => p(`Dado WWW ${d} illi fim`)).join('') })], 'w.docx'));
  await search();
  near(await accept(word), [[0.211413117, 0.084773545, 0.317800027, 0.097839385], [0.211413117, 0.098433287, 0.392050800, 0.111499127]], 'Word');
  const photo = await open(new File([jpegOf(blankPage({ width: 300, height: 400 }, 1).canvas)], 'f.jpg', { type: 'image/jpeg' }));
  const at = (text, x0, x1, last) => ({ text, x0, x1, y0: 0.1, y1: 0.12, baseline: 0.116, size: 0.02, last, confidence: 90, angle: 0 });
  reading.words = [at('Dado:', 0.08, 0.14, false), at(CPF, 0.152, 0.32, false), at('fim', 0.332, 0.368, true)];
  await search();
  near(await accept(photo), [[0.144, 0.094, 0.328, 0.126]], 'foto');
  // Página digitalizada: um PDF só com a imagem, sem texto próprio.
  const scan = await open(new File([makeRawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 4 0 R /Resources << /XObject << /K 5 0 R >> >> >>',
    4: { data: 'q 200 0 0 20 40 300 cm /K Do Q' },
    5: { dict: '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8', data: new Uint8Array(3) },
  }).bytes], 'd.pdf', { type: 'application/pdf' }));
  reading.words = [at('Nome:', 0.1, 0.17, false), at('Ana', 0.182, 0.23, true), { ...at('CPF', 0.1, 0.15, false), y0: 0.2, y1: 0.22, baseline: 0.216 },
    { ...at(CPF, 0.162, 0.33, false), y0: 0.2, y1: 0.22, baseline: 0.216 }, { ...at('ok', 0.342, 0.37, true), y0: 0.2, y1: 0.22, baseline: 0.216 }];
  await search();
  near(await accept(scan), [[0.154, 0.194, 0.338, 0.226]], 'página digitalizada');
});

test('trechos com as posições na ordem da leitura: a mesma área nos dois sentidos, e um não se junta ao outro', () => {
  const size = { width: 1000, height: 1000 };
  const piece = (str, x, step, y = 0.1) => ({ str, xs: Array.from({ length: str.length + 1 }, (_, i) => x + i * step), y0: y, y1: y + 0.02 });
  const forth = findInPieces([piece('CPF 529.982', 0.1, 0.01), piece('.247-25 ok', 0.22, 0.01)], size);
  const back = findInPieces([piece('CPF 529.982', 0.9, -0.01, 0.88), piece('.247-25 ok', 0.78, -0.01, 0.88)], size);
  assert.deepEqual([forth, back].map((list) => list.map(({ value }) => value)), [[CPF], [CPF]]);
  const [a, b] = [forth[0].rect, back[0].rect];
  for (const [v, w] of [[a.x0, 1 - b.x1], [a.x1, 1 - b.x0], [a.y0, 1 - b.y1], [a.y1, 1 - b.y0]]) assert.ok(Math.abs(v - w) < 1e-9, JSON.stringify([a, b]));
  assert.deepEqual(findInPieces([piece('529.982', 0.1, 0.01), piece('.247-25', 0.25, -0.01)], size), []);
});
