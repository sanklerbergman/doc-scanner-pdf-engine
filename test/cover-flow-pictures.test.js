// O que uma edição tapou não vai para o arquivo (#54) quando a imagem não aparece como está gravada: a foto que o EXIF
// vira, e a imagem do Word girada, espelhada ou recortada. As fotos são JPEG de verdade.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deps, open, scan, generate, contents, copied, shown, opaque, nextOrder, turned, isRed, isYellow, recognized, SECRET, OPEN, COVER, NOTE, ROOM } from './helpers/cover-flow.js';
import { makeCanvas } from './helpers/canvas.js';
import { makeDocx, p, drawing } from './helpers/docx.js';
import { encodeJpeg, exif, withSegments } from './helpers/jpeg.js';
import { orient } from './helpers/browser.js';

const MARKS = { make: 'APARELHO77', gps: 'LUGAR77', date: 'DATA77', thumbnail: 'MINIATURA77' };
const UNDO = { 6: 8, 8: 6 }; // as outras orientações desfazem a si mesmas
/** O JPEG que aparece como view depois de virado pela orientação do EXIF. */
const photoSeenAs = (view, orientation) => withSegments(encodeJpeg(orient(view, UNDO[orientation] ?? orientation)), exif({ orientation, ...MARKS }));
const noMarks = (file) => { for (const mark of Object.values(MARKS)) assert.ok(!file.has(mark), mark); };

/** Quantos pontos da cor há dentro e fora da área (de 0 a 1). */
function count({ width, height, data }, isColor, at) {
  const found = { inside: 0, outside: 0 };
  for (let y = 0, q = 0; y < height; y++) for (let x = 0; x < width; x++, q += 4) {
    if (!isColor(data[q], data[q + 1], data[q + 2])) continue;
    const [u, v] = [(x + 0.5) / width, (y + 0.5) / height];
    found[u > at.x0 && u < at.x1 && v > at.y0 && v < at.y1 ? 'inside' : 'outside']++;
  }
  return found;
}

// ---------- Foto ----------
let sheet = null; // a mesma folha nas três
for (const orientation of [3, 5, 6]) {
  test(`foto com orientação ${orientation} no EXIF: a edição tapa o que está embaixo dela como a foto aparece`, async () => {
    sheet ??= scan();
    const page = await open('photo', 1, new File([photoSeenAs(sheet, orientation)], 'foto.jpg', { type: 'image/jpeg' }));
    const list = COVER['imagem opaca']();
    const plain = count(await shown(page), isRed, list[0]);
    assert.ok(plain.inside > 100 && !plain.outside, `sem a edição, o texto aparece em pé, no lugar dele: ${JSON.stringify(plain)}`);
    assert.match(await copied(page), new RegExp(`${SECRET}[^]*${OPEN}`));

    assert.match(await deps.saveEdits(page, list), NOTE.photo); assert.ok(recognized(page));
    assert.equal(count(await shown(page), isRed, list[0]).inside, 0, 'na prévia');
    const text = await copied(page);
    assert.ok(!text.includes(SECRET) && text.includes(OPEN), text);
    const file = await contents(await generate({ '#ocr': true }));
    assert.ok(!file.has(SECRET) && file.has(OPEN), 'no texto do OCR');
    assert.equal(file.red, 0, 'nos pixels do PDF');
    noMarks(file);
  });
}

// ---------- Word ----------
// 160 x 120: amarelo à esquerda (o que o recorte tira), vermelho ao lado, no alto, e verde no resto.
function picture() {
  const canvas = makeCanvas(160, 120);
  const ctx = canvas.getContext('2d');
  for (const [color, ...at] of [['#00aa00', 0, 0, 160, 120], ['#ffff00', 0, 0, 40, 120], ['#dc0000', 40, 0, 60, 40]]) { ctx.fillStyle = color; ctx.fillRect(...at); }
  return canvas;
}
const SHEET = '<w:sectPr><w:pgSz w:w="6000" w:h="8000"/><w:pgMar w:top="1640" w:bottom="400" w:left="800" w:right="400" w:header="0" w:footer="0"/></w:sectPr>';
const xfrm = (attrs, w, h) => `<a:xfrm${attrs}><a:off x="0" y="0"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm>`;
const LEFT_OUT = '<a:srcRect l="25000"/>';
const ROT = (degrees) => ` rot="${degrees * 60000}"`;
// [caso, tamanho no Word antes do giro, a:xfrm, recorte, orientação do EXIF, tamanho na página, onde o vermelho aparece]
const CASES = [
  ['girada 90 graus', [160, 120], ROT(90), '', 1, [120, 160], [2 / 3, 1 / 4, 1, 5 / 8]],
  ['girada 270 graus', [160, 120], ROT(270), '', 1, [120, 160], [0, 3 / 8, 1 / 3, 3 / 4]],
  ['espelhada', [160, 120], ' flipH="1"', '', 1, [160, 120], [3 / 8, 0, 3 / 4, 1 / 3]],
  ['recortada', [120, 120], '', LEFT_OUT, 1, [120, 120], [0, 0, 1 / 2, 1 / 3]],
  ['recortada, espelhada e girada', [120, 120], `${ROT(90)} flipH="1"`, LEFT_OUT, 1, [120, 120], [2 / 3, 1 / 2, 1, 1]],
  ['com orientação no EXIF', [160, 120], '', '', 6, [160, 120], [1 / 4, 0, 5 / 8, 1 / 3]],
  ['com orientação no EXIF, girada', [160, 120], ROT(90), '', 6, [120, 160], [2 / 3, 1 / 4, 1, 5 / 8]],
];
const inPage = ({ x, y, w, h }, [x0, y0, x1, y1]) => [x + x0 * w, y + y0 * h, x + x1 * w, y + y1 * h];
for (const [name, size, attrs, fill, orientation, shownSize, red] of CASES) {
  test(`foto do Word ${name}: só a parte tapada sai dela`, async () => {
    const page = await open('word', 1, new File([makeDocx({
      body: `<w:p>${drawing('rIdFoto', ...size, { fill, spPr: xfrm(attrs, ...size) })}</w:p>${p(SECRET)}${p(OPEN)}${SHEET}`,
      rels: [['rIdFoto', 'image', 'media/foto.jpg']], extra: { 'word/media/foto.jpg': photoSeenAs(picture(), orientation) },
    })], 'foto.docx'));
    const image = page.layout.items.find((item) => item.type === 'image');
    assert.deepEqual([image.w, image.h].map(Math.round), shownSize, 'a caixa na página');
    const [x0, y0, x1, y1] = inPage(image, red);
    const line = page.layout.items.find((item) => item.text === SECRET);
    const list = () => [opaque(x0 - 3, y0 - 3, x1 + 3, y1 + 3), opaque(line.x - 2, line.y - 11, line.x + 90, line.y + 4)];
    const plain = count(await shown(page), isRed, list()[0]);
    assert.ok(plain.inside > 100 && !plain.outside, `sem a edição, o vermelho está onde se espera: ${JSON.stringify(plain)}`);
    const before = await contents(await generate());
    assert.ok(before.red > 100 && before.has(SECRET), 'e no arquivo');

    for (const turn of [0, 90]) {
      page.rotation = turn;
      const edits = list().map((edit) => (turn ? turned(edit) : edit));
      assert.match(await deps.saveEdits(page, edits), fill ? NOTE.word : ROOM, 'o amarelo encosta no vermelho, se não foi recortado'); assert.ok(recognized(page));
      const view = await shown(page);
      assert.equal(count(view, isRed, edits[0]).inside + count(view, isRed, edits[0]).outside, 0, `na prévia, giro ${turn}`);
      assert.equal(await copied(page), OPEN, 'na cópia');
      for (const choice of [{}, { '#ocr': true }]) {
        const file = await contents(await generate(choice));
        assert.equal(file.red, 0, `nos pixels do PDF, giro ${turn}`);
        assert.ok(!file.has(SECRET) && file.has(OPEN), 'no texto do PDF');
        assert.ok(file.green > 1000, 'o resto da foto fica');
        assert.equal(file.yellow > 100, !fill, 'a parte recortada não volta');
        if (fill) assert.equal(count(view, isYellow, edits[0]).outside, 0, 'nem na prévia');
        noMarks(file);
      }
    }
  });
}

// ---------- Foto escura ----------
const NIGHT = [35, 40, 46];
for (const turn of [0, 90]) for (const left of [60, 65]) {
  test(`foto escura do Word, giro ${turn}, com uma edição a ${left} pontos do canto: em volta dela, a foto continua escura`, async () => {
    const canvas = makeCanvas(320, 240);
    for (let q = 0; q < canvas.data.length; q += 4) canvas.data.set([...NIGHT, 255], q);
    const page = await open('word', 1, new File([makeDocx({ body: `<w:p>${drawing('rIdFoto', 160, 120)}</w:p>${p(OPEN)}`, rels: [['rIdFoto', 'image', 'media/foto.jpg']], extra: { 'word/media/foto.jpg': encodeJpeg(canvas) } })], 'noite.docx'));
    page.rotation = turn;
    const { width, height } = page.layout;
    const { x, y } = page.layout.items.find((item) => item.type === 'image');
    const spot = (each, [x0, y0, x1, y1]) => { const at = { ...each, x0: (x + x0) / width, y0: (y + y0) / height, x1: (x + x1) / width, y1: (y + y1) / height }; return turn ? turned(at) : at; };
    page.redactions = [spot({ order: nextOrder() }, [20, 40, 60, 80])];
    const where = [left, 30, 130, 90];
    await deps.saveEdits(page, [spot(opaque(0, 0, 1, 1), where)]);
    const { data } = (await contents(await generate())).pictures.find((each) => each.width === 320 && each.height === 240);
    let lightest = 0;
    for (let v = 0; v < 240; v++) for (let u = 0; u < 320; u++) {
      const inside = Math.min(u / 2 - where[0], where[2] - (u + 1) / 2, v / 2 - where[1], where[3] - (v + 1) / 2);
      if (inside < 1) lightest = Math.max(lightest, ...data.subarray((v * 320 + u) * 4, (v * 320 + u) * 4 + 3));
    }
    assert.ok(lightest <= NIGHT[2] + 6, `${lightest}`);
  });
}
