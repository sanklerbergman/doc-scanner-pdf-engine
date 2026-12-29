// Imagens cobertas por tarja e edição juntas, só pela tarja e pela assinatura, do arquivo aberto ao PDF pronto. As outras
// edições: hidden-edges.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deps, open, said, generate, contents, ink, box, turned, drawn, nextOrder } from './helpers/cover-flow.js';
import { inkFromStrokes } from '../web/js/edit-shapes.js';
import { paintEdits } from '../web/js/edits.js';
import { openPdf, PdfStream } from '../web/js/pdf-reader.js';
import { inflateWhole } from '../web/js/pdf-usage.js';
import { openJpeg } from './helpers/app.js';
import { makeCanvas, jpegOf } from './helpers/canvas.js';
import { makeDocx, p } from './helpers/docx.js';
import { FINE, faded, loops, reading, signedImage, written } from './helpers/signature.js';
import { imageRecord, storeImage } from '../web/js/edit-media.js';
import { AROUND, SHEET, picture, photoFile, wordFile, cornerPhoto, biggest, plate } from './helpers/hidden-scenes.js';

let made = 0;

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
          assert.match(said(), /Tarjas conferidas/);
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
        assert.match(said(), /Tarjas conferidas/);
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
for (const [tool, limits] of [['PNG', { 12: 0.4, 6: 1.4, 4: 2.6, 3: 4.9 }], ['desenho', { 12: 0.7, 6: 1.8, 4: 3.4, 3: 5.7 }]]) {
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
      if (tool === 'desenho' && gap === '3') { // a 2 pixels do traço, só muda ponto que já mudava na versão 5.13.12
        assert.deepEqual(beyond(source, sent, clear, 2), []);
        const known = new Set(JSON.parse(readFileSync(new URL('./fixtures/assinatura-5.13.12.json', import.meta.url), 'utf8')).flatMap(([y, ...xs]) => xs.map((x) => `${x},${y}`)));
        assert.deepEqual(beyond(source, sent, clear, 1).filter((point) => !known.has(point)), []);
      }
      if (gap < 4) return;
      const before = reading(source, clear);
      assert.ok(before.length > 25, `${before.length} letras`);
      assert.equal(reading(sent, clear), before);
    });
  }
}

/** Os pontos que mudam a mais de slack pontos da imagem do traço, que clear diz onde está. */
function beyond(source, sent, clear, slack) {
  const { width, height } = sent;
  const out = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x;
    if (![0, 1, 2].some((c) => sent.data[p * 4 + c] !== source.data[p * 4 + c])) continue;
    let close = false;
    for (let b = Math.max(0, y - slack); b <= Math.min(height - 1, y + slack) && !close; b++) for (let a = Math.max(0, x - slack); a <= Math.min(width - 1, x + slack); a++) if (!clear[b * width + a]) close = true;
    if (!close) out.push(`${x},${y}`);
  }
  return out;
}
// A assinatura de laços a 3 pontos na foto, com o texto de letra 10: a mesma cena da imagem do Word, acima.
for (const side of [1600, 4000]) {
  test(`foto de ${side} pontos: assinatura enrolada, 3 pontos entre os traços: nada muda a mais de 2 pixels do traço`, async () => {
    const sheet = { width: 595, height: (595 * 4) / 3 };
    const [w, s] = [side * 0.75, (side * 0.75) / sheet.width];
    const canvas = picture(w, side, () => [255, 255, 255]);
    Object.assign(canvas.getContext('2d'), { fillStyle: '#101010', font: `${10 * s}px Helvetica` });
    for (let i = 0; i < 6; i++) canvas.getContext('2d').fillText('Recibo 4038 de Maria Souza, total 57,16', 30 * s, (82 + i * 13) * s);
    const edit = { ...inkFromStrokes([loops(3).map(([x, y]) => [(20 + x) / sheet.width, (60 + y) / sheet.height])], { color: '#1d2e88', width: 1.2 }, sheet), order: nextOrder() };
    const sent = [];
    for (const edits of [[], [edit]]) {
      const page = await open('photo', 1, photoFile(canvas));
      await deps.saveEdits(page, edits);
      sent.push(biggest(await contents(await generate({ '#quality': 'high' }))));
    }
    const [plain, signed] = sent;
    assert.deepEqual([signed.width, signed.height], [plain.width, plain.height]);
    const line = makeCanvas(signed.width, signed.height);
    const fine = signed.width / sheet.width;
    paintEdits(line.getContext('2d'), [edit], sheet, { x: 0, y: 0, width: sheet.width * fine, height: sheet.height * fine });
    const clear = Uint8Array.from({ length: signed.width * signed.height }, (_, i) => (line.data[i * 4 + 3] ? 0 : 1));
    assert.deepEqual(beyond(plain, signed, clear, 2), []);
  });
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
