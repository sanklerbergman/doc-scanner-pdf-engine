// Imagem girada ou espelhada no Word (#63): leitura dos dois formatos, a caixa na página e, do .docx ao PDF, a imagem
// na posição do Word. O esperado é feito à mão, pixel a pixel, sem as contas do app.
// Os .docx são montados pelo formato documentado (OOXML); nenhum foi salvo pelo Word.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseXml } from '../web/js/xml.js';
import { readDocx } from '../web/js/docx.js';
import { layoutDocument } from '../web/js/layout.js';
import { drawDocumentPage, openDocument } from '../web/js/document.js';
import { croppedOrientation, pictureTurn, turnedBox, vmlTurn } from '../web/js/image-crop.js';
import { composeOrientation, turnOrientation } from '../web/js/jpeg-clean.js';
import { embedFonts } from '../web/js/pdfa-fonts.js';
import { redactLayout, toUnrotated, paintRedactions } from '../web/js/redact.js';
import { canvasToBlob } from '../web/js/imaging.js';
import { buildPdf } from './helpers/qpdf.js';
import { drawing, makeDocx, p, vmlPicture } from './helpers/docx.js';
import { decodeJpeg, encodeJpeg, exif, expandPdf, pdfImages, withSegments } from './helpers/jpeg.js';
import { fakeBrowser, makePng, orient } from './helpers/browser.js';

let browser;
const install = (options) => { browser?.remove(); browser = fakeBrowser(options); return browser; };
afterEach(() => { browser?.remove(); browser = null; });

const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');

// ---------- Imagens, à mão ----------

// Uma cor por quarto: dá para saber o lado de cima e a esquerda. A B em cima, C D embaixo.
const COLORS = { A: [230, 40, 40], B: [40, 200, 40], C: [40, 40, 230], D: [230, 220, 40] };
function paint(width, height, colorAt) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(colorAt(x, y), (y * width + x) * 4);
  return { width, height, data };
}
const quarters = (width, height) => paint(width, height, (x, y) => COLORS['ABCD'[(y >= height / 2 ? 2 : 0) + (x >= width / 2 ? 1 : 0)]]);
const pixel = ({ width, data }, x, y) => data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4);
const mirrorH = (image) => paint(image.width, image.height, (x, y) => pixel(image, image.width - 1 - x, y));
const mirrorV = (image) => paint(image.width, image.height, (x, y) => pixel(image, x, image.height - 1 - y));
// Um quarto de volta no sentido horário: a coluna da esquerda, de baixo para cima, vira a linha de cima.
const clockwise = (image) => paint(image.height, image.width, (x, y) => pixel(image, y, image.height - 1 - x));
const times = (image, n) => (n ? times(clockwise(image), n - 1) : image);
/** Como o Word mostra: espelha e depois gira. */
const inWord = (image, { rot = 0, h = false, v = false }) => {
  let out = image;
  if (h) out = mirrorH(out);
  if (v) out = mirrorV(out);
  return times(out, rot / 90);
};
const piece = (image, x0, y0, width, height) => paint(width, height, (x, y) => pixel(image, x0 + x, y0 + y));

const VIEW = quarters(32, 48);
const INVERSE = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 8, 7: 7, 8: 6 };
const photoSeenAs = (view, orientation, extra = {}) => withSegments(encodeJpeg(orient(view, INVERSE[orientation])), exif({ orientation, ...extra }));

function corners({ width, height, data }) {
  return [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].map(([u, v]) => {
    const at = (Math.floor(v * height) * width + Math.floor(u * width)) * 4;
    const near = (other) => other.every((value, i) => Math.abs(value - data[at + i]) < 30);
    return Object.keys(COLORS).find((key) => near(COLORS[key])) ?? (near([0, 0, 0]) ? '#' : near([255, 255, 255]) ? '_' : '?');
  }).join('');
}
function assertClose(a, b, label) {
  assert.deepEqual([a.width, a.height], [b.width, b.height], label);
  let worst = 0;
  for (let i = 0; i < a.data.length; i++) worst = Math.max(worst, Math.abs(a.data[i] - b.data[i]));
  assert.ok(worst <= 6, `${label}: diferença de ${worst}`);
}
const near = (a, b, label) => a.forEach((value, i) => assert.ok(Math.abs(value - b[i]) < 0.01, `${label}: ${a} em vez de ${b}`));

// ---------- .docx ----------

const TURNS = [0, 90, 180, 270].flatMap((rot) => [[false, false], [true, false], [false, true], [true, true]].map(([h, v]) => ({ rot, h, v })));
const nameOf = ({ rot, h, v }) => `giro ${rot}${h ? ', espelho H' : ''}${v ? ', espelho V' : ''}`;
const xfrm = ({ rot = 0, h = false, v = false }, [w, y] = []) =>
  `<a:xfrm${rot ? ` rot="${rot * 60000}"` : ''}${h ? ' flipH="1"' : ''}${v ? ' flipV="true"' : ''}>${w ? `<a:off x="0" y="0"/><a:ext cx="${w * 12700}" cy="${y * 12700}"/>` : ''}</a:xfrm>`;
// O mesmo no VML, que gira antes de espelhar: com um espelho só, o ângulo é o contrário.
const vmlStyle = ({ rot = 0, h = false, v = false }) => `${rot ? `rotation:${h === v ? rot : -rot};` : ''}${h || v ? `flip:${[h && 'x', v && 'y'].filter(Boolean).join(' ')};` : ''}`;
const run = (id, [w, h], turn, { old = false, fill, crop, anchor } = {}) =>
  (old ? vmlPicture(id, w, h, crop, vmlStyle(turn)) : drawing(id, w, h, { anchor, fill, spPr: xfrm(turn, [w, h]) }));

/** .docx com uma imagem e o miolo que a usa como "img". */
const docxWith = (bytes, body, parts = {}) => makeDocx({ body, rels: [['img', 'image', 'media/a.img']], ...parts, extra: { 'word/media/a.img': bytes, ...parts.extra } });
const open = (docx) => openDocument(new Blob([docx]));
const imagesOf = (pages) => pages.flatMap((page) => page.items.filter((item) => item.type === 'image'));
const paragraph = (inner) => `<w:p>${inner}</w:p>`;
async function openImages(bytes, runs, parts) {
  const { pages, notes } = await open(docxWith(bytes, p('Relatório') + runs.map(paragraph).join(''), parts));
  return { pages, notes, items: imagesOf(pages) };
}

// ---------- Leitura ----------

const turnOf = (attrs) => pictureTurn(parseXml(`<x ${attrs}/>`));

test('formato atual: giro negativo, acima de 360 graus, quase reto, torto e ilegível', () => {
  const RIGHT = 6; // um quarto de volta no sentido horário
  for (const rot of [5400000, 5400000 - 21600000, 5400000 + 21600000, 5400000 + 3 * 21600000, 89.9 * 60000, 89.5 * 60000, 90.5 * 60000]) assert.equal(turnOf(`rot="${rot}"`), RIGHT, String(rot));
  assert.equal(turnOf('rot="-5400000"'), 8);
  assert.equal(turnOf('rot="10800000"'), 3);
  for (const rot of [15 * 60000, 89.4 * 60000, 45 * 60000, 0, 21600000, 359.8 * 60000, 'abc', '', '90deg']) assert.equal(turnOf(`rot="${rot}"`), 1, String(rot));
  assert.equal(turnOf('rot="900000" flipH="1"'), 2, 'o ângulo torto sai, o espelho fica');
  assert.equal(turnOf('flipH="true"'), 2);
  assert.equal(turnOf('flipV="1"'), 4);
  for (const off of ['flipH="0"', 'flipV="false"', 'flipH="x"', '']) assert.equal(turnOf(off), 1, off);
  assert.equal(pictureTurn(undefined), 1);
});

test('formato antigo: graus, fd e os espelhos', () => {
  const styles = {
    'width:1pt;rotation:90': 6, 'rotation:90;flip:': 6, 'ROTATION : 90deg ;': 6, 'rotation:-270': 6, 'rotation:450': 6, 'rotation:89.9': 6, 'rotation:5898240fd': 6, 'rotation:-5898240fd': 8, 'rotation:180': 3,
    'rotation:15': 1, 'rotation:983040fd': 1, 'rotation:x': 1, 'mso-rotation:90': 1, '': 1, 'flip:x': 2, 'flip:y': 4, 'flip:xy': 3, 'flip:yx': 3, 'flip:x y': 3, 'flip:y x': 3, 'rotation:15;flip:x': 2, 'flip:z': 1,
  };
  for (const [style, orientation] of Object.entries(styles)) assert.equal(vmlTurn(style), orientation, style);
  assert.equal(vmlTurn(undefined), 1);
});

test('formato antigo com giro e espelho: os pares que o Word grava lado a lado são a mesma posição', () => {
  // Copiados de arquivos salvos pelo Word 14 (testes do LibreOffice): a:xfrm no mc:Choice, style no mc:Fallback.
  for (const [now, old] of [
    ['rot="5400000" flipH="1"', 'rotation:-90;flip:x'], ['rot="16200000" flipV="1"', 'rotation:90;flip:y'],
    ['rot="5400000" flipH="1" flipV="1"', 'rotation:90;flip:x y'], ['rot="10800000" flipV="1"', 'rotation:180;flip:y'],
  ]) assert.equal(vmlTurn(old), turnOf(now), old);
});

test('compor orientações: igual a aplicar uma e depois a outra nos pixels', () => {
  const image = quarters(4, 6);
  for (let first = 1; first <= 8; first++) {
    for (let second = 1; second <= 8; second++) {
      assert.deepEqual(orient(image, composeOrientation(first, second)), orient(orient(image, first), second), `${first} e ${second}`);
    }
  }
  for (const turn of TURNS) assert.deepEqual(orient(image, turnOrientation(turn.rot, turn.h, turn.v)), inWord(image, turn), nameOf(turn));
});

test('a caixa: troca os lados uma vez só', () => {
  const [w, h] = [160, 100];
  const size = (width, height) => ({ width, height });
  assert.deepEqual(turnedBox(1, size(w, h), size(h, w)), size(w, h));
  assert.deepEqual(turnedBox(3, size(w, h), size(h, w)), { ...size(w, h), turn: { orientation: 3, w, h } });
  assert.deepEqual(turnedBox(6, size(w, h), size(w, h)), { ...size(h, w), turn: { orientation: 6, w, h } });
  assert.deepEqual(turnedBox(6, size(w, h)), { ...size(h, w), turn: { orientation: 6, w, h } }, 'sem a:ext');
  assert.deepEqual(turnedBox(6, size(w, h), size(NaN, NaN)), { ...size(h, w), turn: { orientation: 6, w, h } });
  assert.deepEqual(turnedBox(6, size(h, w), size(w, h)), { ...size(h, w), turn: { orientation: 6, w, h } }, 'wp:extent já trocado');
  assert.deepEqual(turnedBox(6, size(w, h), size(50, 70)), { ...size(h, w), turn: { orientation: 6, w, h } }, 'diferente por outro motivo');
});

test('recorte: a posição se decide pela caixa sem giro, e a dúvida continua dúvida', () => {
  const photo = { width: 400, height: 300 };
  const cut = { l: 0.1, t: 0.2, r: 0.3, b: 0 };
  const upright = turnedBox(6, { width: 300 * 0.6, height: 400 * 0.8 }).turn;
  const lying = turnedBox(6, { width: 400 * 0.6, height: 300 * 0.8 }).turn;
  assert.equal(croppedOrientation(8, photo, cut, upright), 8);
  assert.equal(croppedOrientation(8, photo, cut, lying), 1);
  assert.equal(croppedOrientation(8, photo, cut, { w: 1, h: 9 }), null);
});

// ---------- Exemplos da issue ----------

const LYING_VIEW = quarters(48, 32);
const EXAMPLES = {
  'foto gravada deitada, caixa deitada, giro de 90': [encodeJpeg(LYING_VIEW), [240, 160], { rot: 90 }, 'CADB', [160, 240]],
  'foto com orientação no EXIF, sem giro': [photoSeenAs(VIEW, 6), [160, 240], {}, 'ABCD', [160, 240]],
  'PNG com giro de 180': [makePng(VIEW), [160, 240], { rot: 180 }, 'DCBA', [160, 240]],
  'espelhada na horizontal': [encodeJpeg(VIEW), [160, 240], { h: true }, 'BADC', [160, 240]],
  'espelhada e com giro de 90': [encodeJpeg(VIEW), [160, 240], { rot: 90, h: true }, 'DBCA', [240, 160]],
};

test('cada exemplo da issue: na prévia, no PDF normal e no PDF/A, nos dois formatos', async () => {
  for (const [name, [bytes, box, turn, seen, size]] of Object.entries(EXAMPLES)) {
    for (const old of [false, true]) {
      install();
      const label = `${name}${old ? ', formato antigo' : ''}`;
      const { pages, notes, items: [item] } = await openImages(bytes, [run('img', box, turn, { old })]);
      assert.deepEqual(notes, [], label);
      assert.equal(corners(item.bitmap.pixels()), seen, label);
      near([item.w, item.h], size, label);
      assert.equal(item.bitmap.width > item.bitmap.height, item.w > item.h, `${label}: sem esticar`);
      for (const { quality } of browser.encoded) assert.ok(quality >= 0.92, label);
      for (const pdf of [buildPdf(pages), buildPdf(pages, { pdfa: true, fonts: await embedFonts(pages) })]) {
        const [shown, ...rest] = (await pdfImages(pdf)).flat();
        assert.equal(rest.length, 0);
        assertClose(shown, item.bitmap.pixels(), label);
        near([shown.matrix[0], shown.matrix[3]], size, label);
      }
    }
  }
});

test('sem giro nem espelho: os mesmos bytes, o mesmo item e nada redesenhado', async () => {
  install();
  const bytes = readFileSync(new URL('./fixtures/rgb-40x30.jpg', import.meta.url));
  const { items } = await openImages(bytes, [drawing('img', 100, 75), run('img', [100, 75], {}), run('img', [100, 75], { rot: 15 }), run('img', [100, 75], { rot: 180, h: true, v: true }), run('img', [100, 75], {}, { old: true })]);
  assert.equal(items.length, 5);
  for (const item of items) {
    assert.deepEqual(item.jpeg, new Uint8Array(bytes));
    near([item.w, item.h], [100, 75], 'caixa');
    assert.ok(!('turn' in item));
  }
  assert.deepEqual(browser.encoded, []);
});

// ---------- Todas as posições ----------

for (const old of [false, true]) {
  test(`4 giros, os espelhos e as 8 orientações do EXIF, em caixa em pé e deitada${old ? ', no formato antigo' : ''}`, async () => {
    for (const noneRotates of [true, false]) {
      for (let orientation = 1; orientation <= 8; orientation++) {
        install({ noneRotates });
        const cases = [[40, 60], [60, 40]].flatMap((box) => TURNS.map((turn) => ({ box, turn })));
        const { pages, notes, items } = await openImages(photoSeenAs(VIEW, orientation, { gps: 'MARCA-GIRO' }), cases.map(({ box, turn }) => run('img', box, turn, { old })));
        assert.deepEqual(notes, []);
        assert.equal(items.length, cases.length);
        const decoded = new Map();
        cases.forEach(({ box, turn }, i) => {
          const label = `orientação ${orientation}, caixa ${box}, ${nameOf(turn)}`;
          // A caixa sem giro decide entre o EXIF e a foto como gravada; o espelho e o giro vêm depois.
          const base = orientation >= 5 && box[0] > box[1] ? orient(VIEW, INVERSE[orientation]) : VIEW;
          assertClose(items[i].bitmap.pixels(), inWord(base, turn), label);
          near([items[i].w, items[i].h], turn.rot % 180 ? [box[1], box[0]] : box, label);
          if (!decoded.has(items[i].jpeg)) decoded.set(items[i].jpeg, items[i].bitmap.pixels());
        });
        assert.ok(decoded.size <= 8 && browser.encoded.length <= 8, 'uma variante por posição final');
        for (const [jpeg, pixels] of decoded) assertClose(await decodeJpeg(jpeg), pixels, 'PDF e prévia');
        const pdf = buildPdf(pages);
        const shown = (await pdfImages(pdf)).flat();
        assert.equal(shown.length, items.length);
        items.forEach((item, i) => {
          assertClose(shown[i], item.bitmap.pixels(), `PDF, orientação ${orientation}, ${nameOf(cases[i].turn)}`);
          near([shown[i].matrix[0], shown[i].matrix[3]], [item.w, item.h], 'caixa no PDF');
        });
        const text = expandPdf(pdf);
        assert.doesNotMatch(text, /MARCA|Exif/);
        assert.equal(text.match(/\/Subtype ?\/Image\b/g).length, decoded.size);
      }
    }
  });
}

test('imagem convertida e girada respeita o limite de tamanho; a foto sai no tamanho original', async () => {
  install();
  const long = quarters(2560, 8);
  const { items: [png] } = await openImages(makePng(long), [run('img', [320, 1], { rot: 90 })]);
  assert.deepEqual([png.bitmap.width, png.bitmap.height], [8, 2400]);
  const { items: [photo] } = await openImages(encodeJpeg(long), [run('img', [320, 1], { rot: 90 })]);
  assert.deepEqual([photo.bitmap.width, photo.bitmap.height], [8, 2560]);
});

// ---------- Recorte ----------

// A parte cortada é magenta, que não existe no resto.
const CUT = [230, 30, 230];
const countCut = ({ data }) => {
  let count = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] > 150 && data[i + 1] < 110 && data[i + 2] > 150) count++;
  return count;
};
const WHOLE = paint(64, 96, (x, y) => (x >= 8 && x < 40 && y >= 6 && y < 54 ? pixel(VIEW, x - 8, y - 6) : CUT)); // a VIEW com margens
const CROP = { fill: '<a:srcRect l="12500" t="6250" r="37500" b="43750"/><a:stretch><a:fillRect/></a:stretch>', crop: 'cropleft="8192f" croptop="4096f" cropright="24576f" cropbottom="28672f"' };

test('recortada, espelhada e girada: só o pedaço, na posição do Word, e a parte cortada fora do arquivo', async () => {
  for (const old of [false, true]) {
    for (const orientation of [1, 5, 6, 7, 8]) {
      install({ noneRotates: false });
      const bytes = photoSeenAs(WHOLE, orientation, { gps: 'MARCA-CORTE' });
      const docx = docxWith(bytes, p('Relatório') + TURNS.map((turn) => paragraph(run('img', [40, 60], turn, { old, ...CROP }))).join(''));
      const source = [...(await readDocx(docx)).images.values()][0].bytes;
      assert.ok(countCut(await decodeJpeg(source)) >= 2000 && latin1(source).includes('MARCA-CORTE'), 'a parte cortada está no Word');
      const { pages, notes } = await open(docx);
      assert.deepEqual(notes, []);
      const items = imagesOf(pages);
      TURNS.forEach((turn, i) => {
        const label = `orientação ${orientation}, ${nameOf(turn)}`;
        assertClose(items[i].bitmap.pixels(), inWord(VIEW, turn), label);
        near([items[i].w, items[i].h], turn.rot % 180 ? [60, 40] : [40, 60], label);
      });
      const pdf = buildPdf(pages);
      const shown = (await pdfImages(pdf)).flat();
      assert.equal(shown.length, TURNS.length);
      TURNS.forEach((turn, i) => {
        assertClose(shown[i], inWord(VIEW, turn), `PDF, orientação ${orientation}, ${nameOf(turn)}`);
        assert.equal(countCut(shown[i]), 0);
      });
      const text = expandPdf(pdf);
      assert.doesNotMatch(text, /MARCA|Exif/);
      assert.equal(text.match(/\/Subtype ?\/Image\b/g).length, 8, 'uma imagem por posição final');
    }
  }
});

test('mesma posição final e mesmo recorte, mas com a foto noutra posição: pedaços diferentes', async () => {
  install();
  // Em pé pelo EXIF, sem giro; e como gravada, com o giro que a põe em pé. As frações caem em lados diferentes.
  const { items: [byExif, stored] } = await openImages(photoSeenAs(WHOLE, 6), [run('img', [40, 60], {}, CROP), run('img', [60, 40], { rot: 90 }, CROP)]);
  assertClose(byExif.bitmap.pixels(), VIEW, 'pelo EXIF');
  const asStored = orient(WHOLE, 8); // 96 × 64
  assertClose(stored.bitmap.pixels(), clockwise(piece(asStored, 12, 4, 48, 32)), 'como gravada e girada');
});

test('recorte com giro: ângulo torto segue a mesma comparação, e a caixa que não diz deixa a imagem de fora', async () => {
  install();
  const photo = photoSeenAs(WHOLE, 6, { gps: 'MARCA-CORTE' });
  const { items, notes } = await openImages(photo, [run('img', [40, 60], { rot: 15 }, CROP)]);
  assertClose(items[0].bitmap.pixels(), VIEW, '15 graus');
  assert.deepEqual(notes, []);
  for (const turn of [{}, { rot: 15 }, { rot: 90 }, { h: true }]) {
    const { pages, notes: left, items: none } = await openImages(photo, [run('img', [50, 50], turn, CROP)]);
    assert.deepEqual([none.length, left], [0, ['Ficou de fora do PDF: 1 imagem.']], nameOf({ rot: 0, ...turn }));
    assert.doesNotMatch(expandPdf(buildPdf(pages)), /MARCA/);
  }
});

test('recorte e a caixa que não bate com o a:ext: a foto fica de fora em vez de mostrar a parte cortada', async () => {
  const photo = photoSeenAs(WHOLE, 6, { gps: 'MARCA-CORTE' });
  const [w, h] = [96, 144]; // sem giro, a caixa do pedaço que aparece
  const around = (degrees) => {
    const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)].map(Math.abs);
    return [w * c + h * s, w * s + h * c];
  };
  const openCrop = async (degrees, extent, own, fill = CROP.fill) => {
    install();
    const docx = docxWith(photo, paragraph(drawing('img', ...extent, { fill, spPr: xfrm({ rot: degrees }, own) })));
    assert.ok(latin1([...(await readDocx(docx)).images.values()][0].bytes).includes('MARCA-CORTE'));
    const { pages, notes } = await open(docx);
    const pdf = buildPdf(pages);
    assert.doesNotMatch(expandPdf(pdf), /MARCA|Exif/);
    return { notes, items: imagesOf(pages), shown: (await pdfImages(pdf)).flat() };
  };
  const out = {
    'sem giro, trocado': [0, [h, w], [w, h]], '60 graus, trocado': [60, [h, w], [w, h]], '88 graus, a caixa em volta': [88, around(88), [w, h]], '90 graus, trocado com 2%': [90, [h * 1.02, w], [w, h]],
    '60 graus, sem a:ext': [60, [w, h]], '90 graus, sem a:ext': [90, [w, h]],
  };
  for (const [label, args] of Object.entries(out)) {
    const { notes, items, shown } = await openCrop(...args);
    assert.deepEqual([items.length, shown.length, notes], [0, 0, ['Ficou de fora do PDF: 1 imagem.']], label);
  }
  const kept = {
    '60 graus, iguais': [[60, [w, h], [w, h]], VIEW, [w, h]], '90 graus, iguais': [[90, [w, h], [w, h]], clockwise(VIEW), [h, w]],
    '90 graus, trocado exato': [[90, [h, w], [w, h]], clockwise(VIEW), [h, w]], 'sem giro, iguais': [[0, [w, h], [w, h]], VIEW, [w, h]], 'sem giro, sem a:ext': [[0, [w, h]], VIEW, [w, h]],
  };
  for (const [label, [args, view, size]] of Object.entries(kept)) {
    const { notes, items: [item], shown } = await openCrop(...args);
    assert.deepEqual([notes, shown.length], [[], 1], label);
    assertClose(shown[0], view, label);
    assert.equal(countCut(shown[0]), 0, label);
    near([item.w, item.h], size, label);
  }
  // Recorte que mostra o mesmo pedaço nas duas posições: não há o que errar.
  const even = '<a:srcRect l="12500" t="12500" r="12500" b="12500"/>';
  for (const [degrees, fill] of [[60, even], [0, even], [0, '']]) { // e a imagem sem recorte não muda
    const { notes, shown } = await openCrop(degrees, [h, w], [w, h], fill);
    assert.deepEqual([notes, shown.length], [[], 1], `${degrees} graus, ${fill}`);
  }
});

test('giro com número grande demais: sem giro, e o documento abre', async () => {
  install();
  for (const digits of [25, 400]) {
    const huge = '1234567890'.repeat(40).slice(0, digits);
    const body = p('Relatório') + paragraph(drawing('img', 40, 60, { spPr: `<a:xfrm rot="${huge}" flipH="1"/>` })) + paragraph(drawing('img', 40, 60, { spPr: `<a:xfrm rot="-${huge}"/>` }))
      + ['', 'fd'].map((unit) => paragraph(vmlPicture('img', 40, 60, '', `rotation:${huge}${unit}`))).join('');
    const { pages, notes } = await open(docxWith(encodeJpeg(VIEW), body));
    assert.deepEqual([notes, imagesOf(pages).length], [[], 4], `${digits} dígitos`);
  }
  assert.equal(turnOf(`rot="${'9'.repeat(400)}" flipH="1"`), 2);
  assert.equal(vmlTurn(`rotation:${'9'.repeat(400)};flip:x`), 2);
});

// ---------- Solta na página, no formato antigo ----------

test('solta no formato antigo: sem o giro de 90 ou 270; o de 180 e o espelho valem', async () => {
  const loose = 'position:absolute;margin-left:10pt;';
  const inText = 'mso-position-horizontal:absolute;'; // outro atributo: a imagem está na linha do texto
  const cases = [
    [`${loose}rotation:90`, VIEW], [`${loose}rotation:-90`, VIEW], [`rotation:270;${loose}`, VIEW], [`${loose}rotation:180`, times(VIEW, 2)], [`${loose}flip:x`, mirrorH(VIEW)],
    [`${loose}rotation:-90;flip:x`, mirrorH(VIEW)], [`${loose}rotation:180;flip:y`, mirrorH(VIEW)], [`${inText}rotation:90`, clockwise(VIEW)],
  ];
  install();
  const { items } = await openImages(encodeJpeg(VIEW), cases.map(([style]) => vmlPicture('img', 40, 60, '', style)));
  cases.forEach(([style, view], i) => {
    assertClose(items[i].bitmap.pixels(), view, style);
    near([items[i].w, items[i].h], view.width > view.height ? [60, 40] : [40, 60], style);
  });
  // Recortada: sai recortada, sem o giro.
  const { items: [cut], pages, notes } = await openImages(photoSeenAs(WHOLE, 6), [vmlPicture('img', 40, 60, CROP.crop, `${loose}rotation:90`)]);
  assert.deepEqual(notes, []);
  assertClose(cut.bitmap.pixels(), VIEW, 'recortada');
  const [[shown]] = await pdfImages(buildPdf(pages));
  assertClose(shown, VIEW, 'recortada, no PDF');
  assert.equal(countCut(shown), 0);
});

test('faixa larga solta no cabeçalho, girada no formato antigo: o documento continua com as mesmas páginas', async () => {
  install();
  const rels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdH" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/a.img"/></Relationships>';
  const { pages } = await open(docxWith(encodeJpeg(quarters(600, 40)),
    `${Array.from({ length: 120 }, (_, i) => p(`linha ${i + 1}`)).join('')}<w:sectPr><w:headerReference w:type="default" r:id="hdr1"/></w:sectPr>`,
    { extra: { 'word/_rels/hdr1.xml.rels': rels }, headers: { hdr1: paragraph(vmlPicture('rIdH', 600, 40, '', 'position:absolute;margin-left:0;margin-top:0;rotation:90;')) } }));
  assert.equal(pages.length, 2);
  const column = pages[0].width - 2 * 70.87;
  for (const item of imagesOf(pages)) near([item.w, item.h], [column, (column * 40) / 600], 'a caixa de antes, na largura da coluna');
});

// ---------- Lugar na página ----------

test('na linha do texto: o vizinho não é coberto, e a imagem larga girada cabe na coluna', async () => {
  install();
  const words = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  for (const old of [false, true]) {
    const body = p('acima') + paragraph(words('antes ') + run('img', [240, 100], { rot: 90 }, { old }) + words(' depois')) + p('abaixo') + paragraph(run('img', [600, 900], { rot: 270 }, { old })) + p('fim');
    const { pages } = await open(docxWith(encodeJpeg(LYING_VIEW), body));
    const [image, wide] = imagesOf(pages);
    near([image.w, image.h], [100, 240], 'caixa final');
    const { items } = pages[0];
    const word = (text) => items.find((item) => item.text?.trim() === text);
    assert.ok(word('antes').x < image.x && word('depois').x >= image.x + image.w - 0.01, 'dos lados');
    assert.ok(word('acima').y <= image.y && word('abaixo').y - 11 >= image.y + image.h - 3, 'acima e abaixo');
    // 600 × 900 com giro: 900 × 600 na página, encolhida para a coluna sem deformar.
    const column = pages[0].width - 2 * 70.87;
    near([wide.w, wide.h], [column, column * (600 / 900)], 'encolhe pela largura final');
  }
});

test('flutuante: o centro é o da caixa sem giro, por posição, por alinhamento e com o tamanho já trocado', async () => {
  install();
  const at = (h, v) => `<wp:positionH relativeFrom="page">${h}</wp:positionH><wp:positionV relativeFrom="page">${v}</wp:positionV>`;
  const offset = (x, y) => at(`<wp:posOffset>${x * 12700}</wp:posOffset>`, `<wp:posOffset>${y * 12700}</wp:posOffset>`);
  const aligned = at('<wp:align>right</wp:align>', '<wp:align>bottom</wp:align>');
  const swapped = drawing('img', 80, 200, { anchor: offset(100, 300), spPr: xfrm({ rot: 90 }, [200, 80]) });
  const box = [200, 80];
  const { pages: [page], items } = await openImages(encodeJpeg(LYING_VIEW), [
    ...[0, 90, 180, 270].map((rot) => run('img', box, { rot }, { anchor: offset(100, 300) })), run('img', box, { rot: 90, h: true }, { anchor: aligned }), swapped,
  ]);
  const centers = items.map((item) => [item.x + item.w / 2, item.y + item.h / 2]);
  for (let i = 0; i < 4; i++) near(centers[i], [200, 340], `giro ${i * 90}`);
  near([items[1].x, items[1].y, items[1].w, items[1].h], [160, 240, 80, 200], 'caixa final');
  near(centers[4], [page.width - 100, page.height - 40], 'alinhada');
  near([items[5].x, items[5].y, items[5].w, items[5].h], [100, 300, 80, 200], 'wp:extent já trocado: não troca nem anda');
});

test('no cabeçalho e na célula de tabela', async () => {
  install();
  const rels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdH" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/a.img"/></Relationships>';
  const cell = (width, inner) => `<w:tc><w:tcPr><w:tcW w:w="${width * 20}" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
  const { pages } = await open(docxWith(encodeJpeg(VIEW), `<w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid><w:tr>${cell(120, paragraph(run('img', [80, 200], { rot: 90 })))}${cell(120, p('vizinha'))}</w:tr></w:tbl>${p('abaixo')}
    <w:sectPr><w:headerReference w:type="default" r:id="hdr1"/></w:sectPr>`,
  { extra: { 'word/_rels/hdr1.xml.rels': rels }, headers: { hdr1: paragraph(run('rIdH', [20, 30], { rot: 90 })) } }));
  const items = imagesOf(pages);
  assert.equal(items.length, 2);
  for (const item of items) assertClose(item.bitmap.pixels(), clockwise(VIEW), 'posição');
  assert.equal(items[0].jpeg, items[1].jpeg, 'a mesma variante');
  const header = items.find((item) => Math.abs(item.w - 30) < 0.01);
  near([header.w, header.h], [30, 20], 'cabeçalho');
  const inCell = items.find((item) => item !== header);
  assert.ok(inCell.w <= 120 && Math.abs(inCell.w / inCell.h - 200 / 80) < 0.01, 'encolhe para a célula pela largura final');
  const text = (value) => pages[0].items.find((item) => item.text === value);
  assert.ok(text('vizinha').x >= inCell.x + inCell.w && text('abaixo').y > inCell.y + inCell.h);
});

// ---------- Tarja, Trocar texto e Editar ----------

// A função de verdade do app.js, que não dá para importar no Node.
const source = /\nasync function redactDocumentPage\(page\) \{\n[^]*?\n\}\n/.exec(readFileSync(new URL('../web/js/app.js', import.meta.url), 'utf8'))[0];
const redactDocumentPage = new Function('redactLayout', 'toUnrotated', 'paintRedactions', 'canvasToBlob', `${source}; return redactDocumentPage;`)(
  redactLayout, toUnrotated, paintRedactions, canvasToBlob);

// Um retângulo da página em pé, em frações, visto com a página girada no app.
const turnRect = (rect, times90) => (times90 ? turnRect({ x0: 1 - rect.y1, y0: rect.x0, x1: 1 - rect.y0, y1: rect.x1 }, times90 - 1) : rect);

test('tarja e Trocar texto sobre imagem girada: some o quarto coberto na prévia, com a página girada ou não', async () => {
  for (const noneRotates of [true, false]) {
    for (const orientation of [1, 6]) {
      for (const turn of TURNS) {
        for (const [extra, mark, rotation] of [[{}, '#', 0], [{ color: 'white', text: 'NOVO' }, '_', 90]]) {
          install({ noneRotates });
          const label = `orientação ${orientation}, ${nameOf(turn)}, página a ${rotation}`;
          const docx = docxWith(photoSeenAs(VIEW, orientation, { gps: 'MARCA-TARJA' }), p('Relatório') + paragraph(run('img', [160, 240], turn)));
          assert.ok(latin1([...(await readDocx(docx)).images.values()][0].bytes).includes('MARCA-TARJA'), 'o marcador está no Word');
          const { pages: [layout] } = await open(docx);
          const [item] = imagesOf([layout]);
          const seen = corners(item.bitmap.pixels());
          assert.equal(seen, corners(inWord(VIEW, turn)), label);
          const upright = { x0: item.x / layout.width, y0: item.y / layout.height, x1: (item.x + item.w / 2) / layout.width, y1: (item.y + item.h / 2) / layout.height };
          const redacted = await redactDocumentPage({ layout, rotation, redactions: [{ ...extra, ...turnRect(upright, rotation / 90) }] });
          const pdf = buildPdf([{ ...redacted, redactions: undefined }]);
          const text = expandPdf(pdf);
          assert.doesNotMatch(text, /MARCA|Exif/, label);
          assert.equal(text.match(/\/Subtype ?\/Image\b/g).length, 1, label);
          const [[shown]] = await pdfImages(pdf);
          assert.equal(corners(shown), mark + seen.slice(1), label);
        }
      }
    }
  }
});

test('Editar sobre imagem girada e tarja por cima: o que foi coberto sai, e o resto fica na posição do Word', async () => {
  install();
  const { pages: [layout] } = await openImages(photoSeenAs(VIEW, 6, { gps: 'MARCA-EDITAR' }), [run('img', [160, 240], { rot: 90 })]);
  const [item] = imagesOf([layout]);
  const quarter = (dx, dy) => ({
    x0: (item.x + (dx * item.w) / 2) / layout.width, y0: (item.y + (dy * item.h) / 2) / layout.height,
    x1: (item.x + ((dx + 1) * item.w) / 2) / layout.width, y1: (item.y + ((dy + 1) * item.h) / 2) / layout.height,
  });
  const redacted = await redactDocumentPage({ layout, rotation: 0, redactions: [quarter(1, 1)] });
  const pdf = buildPdf([{ ...redacted, redactions: undefined, edits: [{ type: 'rect', color: 'red', size: 'medium', ...quarter(0, 0) }] }]);
  const [images] = await pdfImages(pdf);
  assert.equal(images.length, 1);
  assert.equal(corners(images[0]), 'CAD#');
  assert.doesNotMatch(expandPdf(pdf), /MARCA|Exif/);
});

test('a prévia da página, que o OCR lê, mostra a imagem na posição do Word, com a página girada ou não', async () => {
  install();
  const { pages: [layout] } = await openImages(encodeJpeg(LYING_VIEW), [run('img', [240, 160], { rot: 90 })]);
  const [item] = imagesOf([layout]);
  const image = { type: 'image', bitmap: item.bitmap, x: 0, y: 0, w: item.w, h: item.h };
  const page = { width: item.w, height: item.h, items: [image] };
  assert.equal(corners(drawDocumentPage(page, { maxSide: 48 }).pixels()), 'CADB');
  assert.equal(corners(drawDocumentPage(page, { maxSide: 48, rotation: 90 }).pixels()), corners(clockwise(clockwise(LYING_VIEW))));
});

test('o item guarda a caixa sem giro para escolher a posição da foto', async () => {
  const doc = await readDocx(docxWith(makePng(VIEW), paragraph(run('img', [40, 60], { rot: 90 }))));
  const [item] = imagesOf(layoutDocument(doc).pages);
  assert.deepEqual([item.turn.orientation, Math.round(item.turn.w), Math.round(item.turn.h), Math.round(item.w), Math.round(item.h)], [6, 40, 60, 60, 40]);
});
