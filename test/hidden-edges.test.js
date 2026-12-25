// Imagens que uma edição cobre em foto e Word (#81), repetidas, sobrepostas, de vários tamanhos e com tarja, do arquivo
// aberto ao PDF pronto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app, deps, open, said, generate, contents, allPages, opaque, ink, words, box, turned, drawn, nextOrder, recognized, OPEN } from './helpers/cover-flow.js';
import * as media from '../web/js/edit-media.js';
import { paintEdits } from '../web/js/edits.js';
import { openPdf, PdfStream } from '../web/js/pdf-reader.js';
import { inflateWhole } from '../web/js/pdf-usage.js';
import { openJpeg } from './helpers/app.js';
import { makeCanvas, jpegOf, reduction } from './helpers/canvas.js';
import { makeDocx, p, drawing } from './helpers/docx.js';
import { FINE, faded, loops, reading, signedImage, written } from './helpers/signature.js';

const { flateImage, imageRecord, storeImage } = media;
const AROUND = [120, 160, 215];
const SHEET = '<w:sectPr><w:pgSz w:w="6000" w:h="8000"/><w:pgMar w:top="1640" w:bottom="400" w:left="800" w:right="400" w:header="0" w:footer="0"/></w:sectPr>';
const SIZE = [160, 120]; // a imagem na página do Word, em pontos

/** Uma imagem com a cor que color devolve em cada ponto dela, de 0 a 1. */
function picture(width, height, color) {
  const canvas = makeCanvas(width, height);
  for (let y = 0, q = 0; y < height; y++) for (let x = 0; x < width; x++, q += 4) canvas.data.set([...color((x + 0.5) / width, (y + 0.5) / height), 255], q);
  return canvas;
}
const photoFile = (canvas) => new File([jpegOf(canvas)], 'foto.jpg', { type: 'image/jpeg' });
const wordFile = (canvas, { size = SIZE, copies = 1 } = {}) => new File([makeDocx({
  body: `${Array(copies).fill(`<w:p><w:pPr><w:pageBreakBefore/></w:pPr>${drawing('rIdFoto', ...size)}</w:p>${p(OPEN)}`).join('')}${SHEET}`,
  rels: [['rIdFoto', 'image', 'media/foto.jpg']], extra: { 'word/media/foto.jpg': jpegOf(canvas) },
})], 'foto.docx');
/** Uma foto com a imagem num canto, a 40 e 82 pontos, de 160x120. */
const cornerPhoto = (canvas) => {
  const fine = canvas.width / 160;
  const whole = picture(300 * fine, 400 * fine, () => AROUND);
  whole.getContext('2d').drawImage(canvas, 40 * fine, 82 * fine, canvas.width, canvas.height);
  return photoFile(whole);
};
const FILES = { photo: photoFile, word: wordFile };
/** Uma caixa na imagem, de 0 a 1, em pontos da página. */
const on = (page, [x0, y0, x1, y1]) => {
  const item = page.layout?.items.find((each) => each.type === 'image') ?? { x: 0, y: 0, w: 300, h: 400 };
  return [item.x + x0 * item.w, item.y + y0 * item.h, item.x + x1 * item.w, item.y + y1 * item.h];
};
const biggest = ({ pictures }) => [...pictures].sort((a, b) => b.width * b.height - a.width * a.height)[0];
const at = ({ width, height, data }, u, v) => [...data.subarray((Math.floor(v * height) * width + Math.floor(u * width)) * 4).slice(0, 3)];
const near = (a, b, slack = 3) => a.every((v, c) => Math.abs(v - b[c]) <= slack);
let made = 0;
/** Uma imagem lisa, com a opacidade dada. */
async function plate(alpha, where, color = [34, 85, 170]) {
  const canvas = makeCanvas(40, 40);
  for (let q = 0; q < canvas.data.length; q += 4) canvas.data.set([...color, Math.round(alpha * 255)], q);
  const id = `lisa-${++made}`;
  storeImage(id, { ...await flateImage(canvas.data, 40, 40), picture: canvas });
  return { type: 'image', ...box(...where), image: id, order: nextOrder() };
}
const dense = ([x0, y0, x1, y1], unit) => ink(Array.from({ length: Math.ceil((y1 - y0) / 2) + 1 }, (_, i) => [[x0, y0 + i * 2], [x1, y0 + i * 2]]), 4 * unit);

// ---------- O que a edição cobre e o que ela não toca ----------
/** De cada ponto da imagem, medido à parte e mais fino que o app: 1, não se vê; 2, nenhuma das edições encosta nele. */
function veil(edits, page, w, h) {
  const item = page.layout?.items.find((each) => each.type === 'image');
  const sheet = item ? page.layout : { width: 595, height: (595 * 4) / 3 };
  const { x, y, w: across } = item ?? { x: 0, y: 0, w: sheet.width };
  const [fine, band] = [3, 60];
  const s = (w * fine) / across;
  const out = new Uint8Array(w * h);
  for (let top = 0; top < h; top += band) {
    const high = Math.min(band, h - top);
    const [white, black] = ['#ffffff', '#000000'].map((color) => {
      const canvas = makeCanvas(w * fine, high * fine);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      paintEdits(ctx, [edits].flat(), sheet, { x: -x * s, y: -y * s - top * fine, width: sheet.width * s, height: sheet.height * s });
      return canvas.data;
    });
    for (let v = 0; v < high; v++) {
      for (let u = 0; u < w; u++) {
        let [low, sum] = [255, 0]; // o quanto passa pela edição
        for (let j = 0; j < fine; j++) for (let i = 0; i < fine; i++) {
          const q = ((v * fine + j) * w * fine + u * fine + i) * 4;
          low = Math.min(low, white[q] - black[q]);
          sum += white[q] - black[q];
        }
        out[(top + v) * w + u] = sum <= 0.35 * 255 * fine * fine ? 1 : low === 255 ? 2 : 0;
      }
    }
  }
  return out;
}
const SPOT = [0.3, 0.3, 0.7, 0.6];
const TOOLS = { imagem: async (where) => opaque(...where), 'imagem quase opaca': (where) => plate(0.9, where), 'imagem translúcida': (where) => plate(0.7, where), desenho: async (where, unit) => dense(where, unit) };
for (const [kind, w, h, offsets] of [['word', 640, 480, [0, 0.24]], ['word', 960, 720, [0.13]], ['photo', 600, 800, [0.13, 0.24]]]) {
  for (const [tool, make] of Object.entries(TOOLS)) {
    for (const off of offsets) {
      test(`${kind} de ${w} pixels, ${tool}, ${off} ponto: o que não se vê não muda o arquivo, e o que a edição não toca fica igual`, async () => {
        const place = async (page) => make(on(page, SPOT).map((v) => v + off), kind === 'word' ? 1 : 2);
        const plain = picture(w, h, () => AROUND);
        const first = await open(kind, 1, FILES[kind](plain));
        const seen = veil(await place(first), first, w, h);
        assert.ok(seen.includes(1) && seen.includes(2));
        const sent = [];
        for (const tone of [6, -6]) {
          const canvas = picture(w, h, () => AROUND);
          seen.forEach((value, i) => { if (value === 1) canvas.data.set(AROUND.map((c) => c + tone), i * 4); });
          const page = await open(kind, 1, FILES[kind](canvas));
          page.quad = null;
          await deps.saveEdits(page, [await place(page)]);
          sent.push(biggest(await contents(await generate({ '#margin': 'none', '#quality': 'high' }))));
        }
        assert.deepEqual([sent[0].width, sent[0].height], [w, h]);
        let [different, touched] = [0, 0];
        for (let i = 0; i < w * h; i++) {
          const [one, other] = sent.map(({ data }) => data.subarray(i * 4, i * 4 + 3).join());
          if (one !== other) different++;
          if (seen[i] === 2 && one !== AROUND.join()) touched++;
        }
        assert.deepEqual({ different, touched }, { different: 0, touched: 0 });
      });
    }
  }
}
for (const off of [0.1, 0.24, 0.37]) {
  test(`Word: código de barras coberto, ${off} ponto: nenhuma linha dele no arquivo`, async () => {
    const bars = (x) => ((Math.floor((x - 32) / 2) * 7919 + 13) % 11) % 2;
    const canvas = picture(960, 720, (u, v) => {
      const [x, y] = [u * 160, v * 120];
      return x > 32 && x < 128 && y > 36 + off && y < 72 + off && bars(x) ? [0, 0, 0] : [255, 255, 255];
    });
    const page = await open('word', 1, wordFile(canvas));
    const dark = (image) => { let n = 0; for (let q = 0; q < image.data.length; q += 4) if (image.data[q] < 200) n++; return n; };
    assert.ok(dark(biggest(await contents(await generate()))) > 1000, 'na origem');
    const [x0, y0, x1, y1] = on(page, [0.2, 0.3, 0.8, 0.6]);
    assert.equal(await deps.saveEdits(page, [opaque(x0 - 1, y0 + off, x1 + 1, y1 + off + 1)]), '');
    assert.ok(recognized(page), 'reconhecido');
    assert.equal(dark((await contents(await generate())).pictures.find(({ width }) => width === 960)), 0);
    assert.match(said(), /Ainda não garantimos/);
    assert.doesNotMatch(said(), /onferid/);
  });
}

// ---------- A mesma imagem em várias páginas ----------
const paper = () => picture(320, 240, (u, v) => { const n = Math.floor(u * 320 * 7 + v * 240 * 13) % 9; return [228 + n, 232 + n, 238 + n]; });
const count = async (options) => { const file = await contents(await generate(options)); return file.pictures.filter(({ width }) => width === 320); };
test('Word: a mesma imagem em 8 páginas com numeração, cabeçalho e rodapé finos vai uma vez só, como estava', async () => {
  const source = paper();
  const page = await open('word', 8, wordFile(source, { copies: 8 }));
  const [x, y] = on(page, [0.3, 0.3, 0, 0]);
  const plain = (await generate()).length;
  allPages(({ position }) => [words(`${position} de 8`, 10, x, y), words('Relatório', 11, x, y + 20), words('Página', 9, x, y + 40)]);
  const bytes = await generate();
  const images = (await contents(bytes)).pictures;
  assert.equal(images.length, 1);
  assert.deepEqual(images[0].data, source.data);
  assert.ok(bytes.length < plain * 1.1, `${bytes.length} de ${plain}`);
  allPages(null);
});
test('Word: a mesma marca em 8 páginas: a imagem sem o que ela cobre vai uma vez só; num lugar diferente, outra', async () => {
  const page = await open('word', 8, wordFile(paper(), { copies: 8 }));
  const where = on(page, [0.3, 0.3, 0.6, 0.6]);
  const mark = opaque(...where);
  allPages(() => [{ ...mark }]);
  const [image, ...others] = await count();
  assert.equal(others.length, 0);
  assert.deepEqual(at(image, 0.45, 0.45), [255, 255, 255]);
  allPages(({ position }) => [position === 3 ? opaque(...on(page, [0.5, 0.5, 0.9, 0.9])) : { ...mark }]);
  assert.equal((await count()).length, 2);
  allPages(null);
});
test('Word: o que a pessoa põe na página sai sempre, também o texto fino', async () => {
  const page = await open('word', 1, wordFile(paper()));
  await deps.saveEdits(page, [words('1 de 8', 10, ...on(page, [0.3, 0.3, 0, 0]))]);
  assert.notDeepEqual((await count())[0].data, paper().data);
});
test('Word: letra grossa de "em todas as páginas" tira o que está embaixo', async () => {
  const page = await open('word', 1, wordFile(paper()));
  const [x, y] = on(page, [0.1, 0.1, 0, 0]);
  allPages(() => [words('III', 110, x, y, { bold: true })]);
  const [image] = await count();
  let white = 0;
  for (let q = 0; q < image.data.length; q += 4) if (image.data[q] === 255 && image.data[q + 2] === 255) white++;
  assert.ok(white > 200, `${white}`);
  allPages(null);
});

// ---------- Duas imagens que se encostam ----------
for (const kind of ['word', 'photo']) {
  for (const [turn, u, v] of [[0, 0.95, 0.5], [90, 0.5, 0.05], [180, 0.05, 0.5], [270, 0.5, 0.95]]) { // u, v: na imagem de pé, o que fica sob a outra
    test(`${kind}, imagem com giro ${turn}: duas que se encostam na margem e um texto depois: o texto continua texto, e a de baixo vai sem o que não se vê`, async () => {
      const page = await open(kind);
      const border = (x, y) => Math.min(x, 1 - x, y, 1 - y) < 0.12;
      const signature = picture(200, 200, (x, y) => (Math.abs(x - 0.5) < 0.15 && Math.abs(y - 0.5) < 0.03 ? [10, 20, 120] : border(x, y) ? [247, 251, 255] : [255, 255, 255]));
      const id = `assinatura-${++made}`;
      storeImage(id, { kind: 'jpeg', width: 200, height: 200, data: jpegOf(signature), picture: signature });
      const under = { type: 'image', ...box(40, 200, 140, 300), image: id, turn, order: nextOrder() };
      assert.equal(await deps.saveEdits(page, [under, opaque(127, 196, 228, 304), words('PROTOCOLO 123', 12, 60, 350)]), '');
      const file = await contents(await generate());
      assert.ok(file.has('PROTOCOLO 123'));
      const sent = file.pictures.find(({ width, height }) => width === 200 && height === 200);
      assert.deepEqual(at(sent, u, v), [255, 255, 255]);
      assert.deepEqual(at(sent, 1 - u, 1 - v), [247, 251, 255], 'o outro lado fica');
      assert.deepEqual(at(sent, 0.5, 0.5), [10, 20, 120], 'o traço da assinatura fica');
      assert.ok(signature.width, 'a prévia da original continua');
      assert.doesNotMatch(said(), /Conferido/);
    });
  }
}
test('Word girado: a imagem de baixo, com transparência, vai sem o que não se vê, e o resto dela fica', async () => {
  const page = await open('word');
  page.rotation = 90;
  const below = await plate(0.6, [40, 60, 140, 160]);
  await deps.saveEdits(page, [below, opaque(100, 50, 240, 170)]);
  const doc = await openPdf(await generate());
  const image = [...doc.entries.keys()].map((num) => doc.object(num)).find((each) => each instanceof PdfStream && each.dict.get('SMask'));
  const mask = doc.resolve(image.dict.get('SMask')).data;
  const [width, height] = ['Width', 'Height'].map((name) => image.dict.get(name));
  const data = await media.flatePixels({ data: image.data, mask, width, height, gray: image.dict.get('ColorSpace').value === 'DeviceGray' });
  const spot = (u, v) => { const q = (Math.floor(v * height) * width + Math.floor(u * width)) * 4; return [...data.subarray(q, q + 4)]; };
  assert.deepEqual(spot(0.2, 0.5), [34, 85, 170, 153], 'o que está à vista');
  assert.deepEqual(spot(0.9, 0.5), [255, 255, 255, 255], 'sob a outra');
  assert.ok(imageRecord(below.image).picture.width, 'a prévia da original continua');
});

// ---------- Imagem de poucos pixels ----------
for (const [w, h] of [[1, 1], [2, 1], [1, 60]]) {
  test(`Word: imagem de ${w}x${h} esticada: fora da edição, a cor não muda`, async () => {
    const page = await open('word', 1, wordFile(picture(w, h, () => [30, 50, 90]), { size: [200, 60] }));
    const [x0, y0, x1, y1] = on(page, [0.2, 0.5, 0.8, 0.5]);
    for (const make of [() => ink([[[x0, y0], [x1, y1]]], 2), () => opaque(...on(page, [0.4, 0.3, 0.6, 0.7]))]) {
      assert.equal(await deps.saveEdits(page, [make()]), '');
      const image = biggest(await contents(await generate()));
      for (const [u, v] of [[0.05, 0.05], [0.95, 0.95], [0.1, 0.5], [0.5, 0.05], [0.3, 0.2]]) assert.ok(near(at(image, u, v), [30, 50, 90]), `${u}, ${v}: ${at(image, u, v)}`);
    }
    assert.deepEqual(at(biggest(await contents(await generate())), 0.5, 0.5), [255, 255, 255], 'sob a edição');
  });
}
for (const [name, grain] of [['1 pixel', 1], ['12 pixels', 12]]) {
  test(`Word: QR de ${name} por módulo com uma rubrica: fora dela, nenhum módulo muda de cor`, async () => {
    const side = 29;
    const module = (u, v) => ((Math.floor(u * side) * 7 + Math.floor(v * side) * 13 + Math.floor(u * side) * Math.floor(v * side)) % 5 < 2 ? 0 : 255);
    const page = await open('word', 1, wordFile(picture(side * grain, side * grain, (u, v) => Array(3).fill(module(u, v))), { size: [100, 100] }));
    const stroke = [[0.05, 0.2], [0.5, 0.9], [0.6, 0.1], [0.95, 0.85]].map(([u, v]) => on(page, [u, v, u, v]).slice(0, 2));
    const edit = ink([stroke], 1.5);
    await deps.saveEdits(page, [edit]);
    const image = biggest(await contents(await generate()));
    const seen = veil(edit, page, 200, 200); // de meio em meio ponto, como a medida
    let [wrong, outside] = [0, 0];
    for (let y = 0; y < 200; y++) for (let x = 0; x < 200; x++) {
      if (seen[y * 200 + x] !== 2) continue;
      const [u, v] = [(x + 0.5) / 200, (y + 0.5) / 200];
      outside++;
      if (Math.abs(at(image, u, v)[0] - module(u, v)) > 40) wrong++;
    }
    assert.ok(outside > 34000);
    assert.equal(wrong, 0);
  });
}

// ---------- Edição translúcida sem ponto à vista na imagem ----------
const twoTones = (a, b) => picture(320, 240, (u) => (u < 0.5 ? a : b));
for (const [name, layers] of [['uma edição translúcida', [0.7]], ['duas translúcidas que juntas escondem', [0.5, 0.5]]]) {
  test(`Word: imagem toda sob ${name}: uma cor só`, async () => {
    const page = await open('word', 1, wordFile(twoTones([40, 50, 60], [60, 70, 80])));
    const list = [];
    for (const alpha of layers) list.push(await plate(alpha, on(page, [-0.05, -0.05, 1.05, 1.05]), [255, 255, 255]));
    await deps.saveEdits(page, list);
    const [image] = await count();
    const colors = new Set();
    for (let q = 0; q < image.data.length; q += 4) colors.add(image.data.subarray(q, q + 3).join());
    assert.equal(colors.size, 1, [...colors].slice(0, 4).join(' | '));
    assert.deepEqual(at(image, 0.5, 0.5), [255, 255, 255]);
  });
}
test('Foto: toda sob uma edição translúcida, com conteúdo reconhecido: uma cor só embaixo dela', async () => {
  const page = await open('photo', 1, photoFile(picture(600, 800, (u, v) => (Math.floor(u * 6 + Math.floor(v * 8)) % 2 ? [40, 50, 60] : [200, 210, 220]))));
  page.quad = null;
  await deps.saveEdits(page, [await plate(0.7, [-5, -5, 305, 405], [255, 255, 255])]);
  assert.ok(recognized(page), 'reconhecido');
  const image = biggest(await contents(await generate({ '#margin': 'none' })));
  const colors = new Set();
  for (let y = 0.05; y < 1; y += 0.05) for (let x = 0.05; x < 1; x += 0.05) colors.add(at(image, x, y).join());
  assert.deepEqual([...colors], ['255,255,255']);
});
test('Word: imagem toda sob uma edição opaca: branca, sem nada dela', async () => {
  const page = await open('word', 1, wordFile(twoTones([40, 50, 60], [60, 70, 80])));
  await deps.saveEdits(page, [opaque(...on(page, [-0.05, -0.05, 1.05, 1.05]))]);
  const [image] = await count();
  assert.ok(image.data.every((v) => v === 255));
});
test('Word: edição translúcida que deixa ver a imagem não tira nada', async () => {
  const source = twoTones([40, 50, 60], [60, 70, 80]);
  const page = await open('word', 1, wordFile(source));
  await deps.saveEdits(page, [await plate(0.3, on(page, [0, 0, 1, 1]), [255, 255, 0])]);
  assert.deepEqual((await count())[0].data, source.data);
});

// ---------- Imagem que o aparelho não desenha ----------
for (const [name, fail] of [
  ['canvas vazio', (canvas) => { const { getContext } = canvas; canvas.getContext = (...args) => Object.assign(getContext.apply(canvas, args), { drawImage() {} }); }],
  ['sem canvas', (canvas) => { canvas.getContext = () => null; }],
  ['sem o JPEG', (canvas) => { canvas.toBlob = (done) => done(null); }],
]) {
  test(`Word: imagem que o aparelho não desenha (${name}): nada sai, e a mensagem diz a página`, async (context) => {
    const page = await open('word', 1, wordFile(paper()));
    await deps.saveEdits(page, [opaque(...on(page, [0.3, 0.3, 0.6, 0.6]))]);
    const create = document.createElement;
    context.after(() => { document.createElement = create; });
    document.createElement = (tag, ...rest) => {
      const element = create.call(document, tag, ...rest);
      if (tag === 'canvas') fail(element);
      return element;
    };
    await assert.rejects(generate(), /Não deu para apagar uma parte de uma imagem da página 1: o PDF não foi gerado/);
    assert.equal(app.files.length, 0);
  });
}

// ---------- PNG com margem transparente ----------
const STAMPS = { bloco: 30, traço: 1.5 }; // a altura da parte opaca, de 60 pontos de largura, com 20 de margem
const copyOf = (canvas) => { const copy = makeCanvas(canvas.width, canvas.height); copy.data.set(canvas.data); return copy; };
// densities: pixels por ponto do PNG (a folha da foto tem o dobro do tamanho); fine: da imagem que ele cobre; places: a altura
// dele na imagem.
for (const [kind, densities, fine, places] of [['word', [5, 8, 12], 10, [10, 10.14, 10.31, 10.37]], ['photo', [24], 6, [31.485, 31.985]]]) {
  for (const [shape, tall] of Object.entries(STAMPS)) for (const ppp of densities) {
    test(`${kind}, ${shape} em PNG de ${ppp} pixels por ponto: nada do que ele cobre no arquivo`, async (context) => {
      const stamp = makeCanvas(100 * ppp, (tall + 40) * ppp);
      const inner = [20, 20, 80, 20 + tall].map((v) => Math.round(v * ppp));
      Object.assign(stamp.getContext('2d'), { fillStyle: '#2255aa' });
      stamp.getContext('2d').fillRect(inner[0], inner[1], inner[2] - inner[0], inner[3] - inner[1]);
      const encoded = await flateImage(stamp.data, stamp.width, stamp.height);
      context.after(() => { reduction.neighbors = false; });
      const lines = {};
      const high = kind === 'word' ? 80 : 120;
      const tone = Array(3).fill(kind === 'word' ? 0 : 243);
      for (const y of places) {
        const x = 30 + (y % 1); // o canto do PNG, em pontos na imagem
        const [x0, y0, x1, y1] = [x, y, x, y].map((v, i) => v + inner[i] / ppp);
        const sent = [];
        for (const version of [0, 1]) {
          reduction.neighbors = false;
          const code = picture(160 * fine, high * fine, (u, v) => { // só sob a parte opaca
            const [a, b, half] = [u * 160, v * high, 0.5 / fine];
            const under = a - half >= x0 && a + half <= x1 && b - half >= y0 && b + half <= y1;
            return under && ((((Math.floor((a - x0) / 2.15) * 7919 + 13) % 11) % 2) ^ version) ? tone : [255, 255, 255];
          });
          const page = await open(kind, 1, kind === 'word' ? wordFile(code, { size: [160, 80] }) : cornerPhoto(code));
          page.quad = null;
          const [left, top] = kind === 'word' ? on(page, [0, 0, 0, 0]) : [40, 82];
          const id = `carimbo-${++made}`;
          storeImage(id, { ...encoded, picture: copyOf(stamp) }); // o app libera a prévia quando a página sai
          reduction.neighbors = true;
          await deps.saveEdits(page, [{ type: 'image', ...box(left + x, top + y, left + x + 100, top + y + tall + 40), image: id, order: nextOrder() }]);
          sent.push(biggest(await contents(await generate({ '#margin': 'none', '#quality': 'high' }))));
        }
        const [one, other] = sent;
        assert.deepEqual([one.width, one.height], [other.width, other.height]);
        const across = (60 * one.width) / (kind === 'word' ? 160 : 300);
        lines[y] = 0;
        for (let row = 0; row < one.height; row++) {
          let different = 0;
          for (let q = row * one.width * 4; q < (row + 1) * one.width * 4; q += 4) if (Math.abs(one.data[q] - other.data[q]) > 1) different++;
          if (different > across * 0.9) lines[y]++;
        }
      }
      assert.deepEqual(lines, Object.fromEntries(places.map((y) => [y, 0])));
    });
  }
}

// ---------- Tarja e edição na mesma imagem ----------
const BAR = [30, 30, 130, 60]; // a tarja, em pontos na imagem
/** Os pontos de todas as imagens do arquivo. */
async function pixelsIn(bytes) {
  const doc = await openPdf(bytes);
  const images = [...doc.entries.keys()].map((num) => doc.object(num)).filter((each) => each instanceof PdfStream && each.dict.get('Subtype')?.value === 'Image');
  return Promise.all(images.map(async (each) => (each.dict.get('Filter')?.value === 'DCTDecode' ? (await openJpeg(each.data)).data : inflateWhole(each.data, 1e8))));
}
/** Uma imagem de 160x120 pontos com listras na área da tarja, em duas versões. */
const striped = (version, off) => picture(960, 720, (u, v) => {
  const [x, y] = [u * 160 - off, v * 120 - off];
  const inside = x > BAR[0] + 0.2 && x < BAR[2] - 0.2 && y > BAR[1] + 0.2 && y < BAR[3] - 0.2;
  return inside ? Array(3).fill((Math.floor(x / 2) + version) % 2 ? 0 : 255) : AROUND;
});
const BARRED = {
  'imagem do Word': ['word', (canvas) => wordFile(canvas)],
  'imagem do Editar no Word': ['word'],
  'imagem do Editar na foto': ['photo'],
  foto: ['photo', (canvas) => cornerPhoto(canvas)],
};
for (const [scene, [kind, fileOf]] of Object.entries(BARRED)) {
  for (const [name, alpha] of [['opaca', 1], ['translúcida', 0.7]]) {
    for (const [gap, off, turns] of [[0, 0, 0], [0, 0.24, 0], [-6, 0, 0], ...(kind === 'word' ? [[0, 0, 90], [0, 0.24, 90]] : [])]) {
      test(`${scene}, edição ${name} e tarja, caso ${gap} e ${off}, giro ${turns}: o que está sob a tarja não muda nada no arquivo`, async () => {
        const turn = (each) => (turns ? turned(each) : each);
        const sent = [];
        for (const version of [0, 1]) {
          const canvas = striped(version, off);
          const page = await open(kind, 1, ...(fileOf ? [fileOf(canvas)] : []));
          page.quad = null;
          page.rotation = turns;
          const [x, y] = [40 + off, 82 + off];
          const edits = [];
          if (!fileOf) {
            const id = `listras-${++made}`;
            storeImage(id, { kind: 'jpeg', width: 960, height: 720, data: jpegOf(canvas), picture: canvas });
            edits.push(turn({ type: 'image', ...box(40, 82, 200, 202), image: id, turn: turns, order: nextOrder() }));
          }
          edits.push(turn(await plate(alpha, [x + BAR[0], y + BAR[3] + gap, x + BAR[2], y + BAR[3] + 25])));
          page.redactions = [turn({ ...box(x + BAR[0], y + BAR[1], x + BAR[2], y + BAR[3]), order: nextOrder() })];
          await deps.saveEdits(page, edits);
          sent.push(await pixelsIn(await generate({ '#margin': 'none', '#quality': 'high' })));
          assert.match(said(), /Tarja justa demais/);
        }
        assert.equal(sent[0].length, sent[1].length);
        let different = 0;
        sent[0].forEach((one, i) => {
          assert.equal(one.length, sent[1][i].length);
          one.forEach((v, q) => { if (v !== sent[1][i][q]) different++; });
        });
        assert.equal(different, 0);
      });
    }
  }
}

// ---------- Tarja (#85) ----------
const lowText = (version) => new File([makeDocx({ body: `${p(['SEGREDO77', 'PALAVRA18'][version], { rPr: '<w:color w:val="DC0000"/><w:sz w:val="40"/>' })}${SHEET}` })], 'texto.docx');
const PLACES = {
  'texto do Word': ['word', (version) => lowText(version), [34, 78.3, 190.3, 112.3]],
  'imagem do Word': ['word', (version) => wordFile(striped(version, 0.3)), [70.3, 112.3, 170.3, 142.3]],
  foto: ['photo', (version) => BARRED.foto[1](striped(version, 0.3)), [70.3, 112.3, 170.3, 142.3]],
};
for (const [place, [kind, fileOf, where]] of Object.entries(PLACES)) {
  for (const color of ['black', 'white']) for (const turns of kind === 'word' ? [0, 90] : [0]) for (const edited of [false, true]) {
    test(`${place}, tarja ${color === 'black' ? 'preta' : 'branca'} em meio ponto, giro ${turns}, ${edited ? 'com' : 'sem'} edição: a página é a mesma`, async () => {
      const turn = (each) => (turns ? turned(each) : each);
      const sent = [];
      for (const version of [0, 1]) {
        const page = await open(kind, 1, fileOf(version));
        page.quad = null;
        page.rotation = turns;
        page.redactions = [turn({ ...box(...where), color, order: nextOrder() })];
        if (edited) { // outra tarja, uma imagem e a edição que cobre a palavra dela
          const canvas = striped(version, 0.3);
          Object.assign(canvas.getContext('2d'), { fillStyle: '#dc0000', font: '90px Helvetica' });
          canvas.getContext('2d').fillText('SEGREDO', 200, 600);
          const id = `borda-${++made}`;
          storeImage(id, { kind: 'jpeg', width: 960, height: 720, data: jpegOf(canvas), picture: canvas });
          const low = turn({ type: 'image', ...box(40, 220, 200, 340), image: id, turn: turns, order: nextOrder() });
          const bar = turn({ ...box(70.3, 250.3, 170.3, 280.3), color, order: nextOrder() });
          page.redactions.push(bar);
          await deps.saveEdits(page, [low, turn(await plate(1, [60, 300, 190, 330]))]);
        }
        const bytes = await generate({ '#margin': 'none', '#quality': 'high' });
        assert.match(said(), place === 'texto do Word' && !edited ? /Tarjas conferidas/ : /Tarja justa demais/);
        sent.push((await drawn(bytes)).data);
      }
      let different = 0;
      sent[0].forEach((v, q) => { if (v !== sent[1][q]) different++; });
      assert.equal(sent[0].length, sent[1].length);
      assert.equal(different, 0);
    });
  }
}

// ---------- Assinatura sobre texto ----------
const SIGNED = {
  PNG: signedImage,
  desenho: async (gap, item) => ink([loops(gap).map(([x, y]) => [item.x + x, item.y + y])], 1.2),
};
// Quanto da tinta à vista pode mudar, em %, com cada distância entre os traços.
for (const [tool, limits] of [['PNG', { 12: 0.4, 6: 1.4, 4: 2.6, 3: 4.9 }], ['desenho', { 12: 0.7, 6: 1.8, 4: 3.4, 3: 5.6 }]]) {
  for (const [gap, limit] of Object.entries(limits)) {
    test(`Word: assinatura em ${tool} sobre letra de 10 pontos, ${gap} pontos entre os traços: o texto à vista continua lá`, async () => {
      const source = written();
      const page = await open('word', 1, wordFile(source, { size: [200, 100] }));
      const item = page.layout.items.find((each) => each.type === 'image');
      const edit = await SIGNED[tool](Number(gap), item);
      await deps.saveEdits(page, [edit]);
      const sent = biggest(await contents(await generate()));
      assert.equal(sent.width, source.width);
      const [white, black] = [255, 0].map((tone) => {
        const canvas = picture(sent.width, sent.height, () => [tone, tone, tone]);
        paintEdits(canvas.getContext('2d'), [edit], page.layout, { x: -item.x * FINE, y: -item.y * FINE, width: page.layout.width * FINE, height: page.layout.height * FINE });
        return canvas.data;
      });
      const clear = Uint8Array.from({ length: sent.width * sent.height }, (_, p) => (white[p * 4] - black[p * 4] === 255 ? 1 : 0));
      const { all, share } = faded(source, sent, clear);
      assert.ok(all > 10000 && Math.round(share * 10) / 10 <= limit, `${share.toFixed(2)}%`);
      if (gap < 4) return;
      const before = reading(source, clear);
      assert.ok(before.length > 25, `${before.length} letras`);
      assert.equal(reading(sent, clear), before);
    });
  }
}

// ---------- Preparação que falha ----------
test('Word: se a preparação falha, as imagens já preparadas saem da memória', async (context) => {
  const page = await open('word');
  const [create, random] = [document.createElement, Math.random];
  context.after(() => { document.createElement = create; Math.random = random; });
  const edits = [];
  for (const x of [40, 160]) {
    const id = `par-${++made}`;
    const canvas = picture(200, 200, () => AROUND);
    storeImage(id, { kind: 'jpeg', width: 200, height: 200, data: jpegOf(canvas), picture: canvas });
    edits.push({ type: 'image', ...box(x, 200, x + 100, 300), image: id, order: nextOrder() }, await plate(1, [x + 60, 196, x + 110, 304]));
  }
  await deps.saveEdits(page, edits);
  const ids = [];
  const alive = () => ids.filter((id) => imageRecord(id));
  Math.random = () => { const value = random(); ids.push(`hidden-${value.toString(36).slice(2)}`); return value; };
  let ready = [];
  document.createElement = (tag, ...rest) => {
    const element = create.call(document, tag, ...rest);
    const { toBlob } = element;
    if (tag === 'canvas') element.toBlob = (done, ...how) => { if (!alive().length) toBlob.call(element, done, ...how); else { ready = alive(); done(null); } };
    return element;
  };
  await assert.rejects(generate());
  assert.equal(ready.length, 1, 'a primeira estava pronta');
  assert.deepEqual(alive(), []);
});
