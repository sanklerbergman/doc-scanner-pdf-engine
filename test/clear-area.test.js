// As áreas escondidas de uma imagem, com a margem (clear-area.js), num canvas de mentira só com os pixels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearAreas, sourceMap, paintedRect, grownRect, rectQuad } from '../web/js/clear-area.js';
import { coverage, hiddenParts, above } from '../web/js/page-clean.js';
import '../web/js/edit-types.js';
import { inkFromStrokes } from '../web/js/edit-shapes.js';
import { storeImage } from '../web/js/edit-media.js';
import { makeCanvas } from './helpers/canvas.js';

function picture(width, height, color) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p += 4) data.set([...color(x, y), 255], p);
  const each = (x0, y0, w, h, move) => { for (let y = 0; y < h; y++) move((y0 + y) * width * 4 + x0 * 4, y * w * 4, w * 4); };
  return {
    canvas: { width, height },
    at: (x, y) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)],
    getImageData(x, y, w, h) {
      const out = new Uint8ClampedArray(w * h * 4);
      each(x, y, w, h, (from, to, n) => out.set(data.subarray(from, from + n), to));
      return { data: out, width: w, height: h };
    },
    putImageData(image, x, y) { each(x, y, image.width, image.height, (to, from, n) => data.set(image.data.subarray(from, from + n), to)); },
  };
}
const square = (x0, y0, x1, y1) => ({ quads: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]] });

test('a área e a margem levam a cor do papel, e o resto da imagem não muda', () => {
  const ink = (x, y) => (x >= 100 && x < 120 && y >= 90 && y < 100 ? [200, 0, 0] : [240, 235, 220]);
  const ctx = picture(300, 200, ink);
  assert.deepEqual(clearAreas(ctx, [square(100.4, 90, 119.2, 100)], 4), { written: false });
  for (let y = 0; y < 200; y++) for (let x = 0; x < 300; x++) assert.deepEqual(ctx.at(x, y), [240, 235, 220, 255], `${x},${y}`);

  const lines = (x, y) => (y % 20 < 4 ? [0, 0, 0] : [255, 255, 255]);
  const page = picture(300, 200, lines);
  assert.deepEqual(clearAreas(page, [square(100, 84, 120, 98)], 4), { written: true });
  for (let y = 0; y < 200; y++) {
    for (let x = 0; x < 300; x++) {
      const inside = x >= 96 && x < 124 && y >= 80 && y < 102;
      assert.deepEqual(page.at(x, y), inside ? [255, 255, 255, 255] : [...lines(x, y), 255], `${x},${y}`);
    }
  }
});

test('duas áreas vizinhas não dão cor uma à outra, e a imagem toda escondida fica branca', () => {
  const ctx = picture(200, 100, (x) => (x >= 50 && x < 150 ? [10, 90, 10] : [250, 250, 250]));
  clearAreas(ctx, [square(50, 0, 100, 100), square(100, 0, 150, 100)], 2);
  for (let x = 0; x < 200; x++) assert.deepEqual(ctx.at(x, 50), [250, 250, 250, 255]);
  const all = picture(80, 80, () => [10, 90, 10]);
  clearAreas(all, [square(-5, -5, 90, 90)], 2);
  assert.deepEqual(all.at(40, 40), [255, 255, 255, 255]);
});

const PAGE = { width: 200, height: 300 };
const at = (x0, y0, x1, y1) => ({ x0: x0 / PAGE.width, y0: y0 / PAGE.height, x1: x1 / PAGE.width, y1: y1 / PAGE.height });
const line = (y, width) => ({ type: 'underline', ...at(20, y - width / 2, 120, y + width / 2), from: [0, 0.5], to: [1, 0.5], color: '#1d4ed8', width });
const measure = (edits, rects = []) => coverage(edits, rects, PAGE, { scale: 4, make: makeCanvas });
const reach = (boxes) => boxes.length && [Math.min(...boxes.map((b) => b.y0)) * PAGE.height, Math.max(...boxes.map((b) => b.y1)) * PAGE.height].map((v) => Math.round(v * 4) / 4);

test('a cobertura larga ganha margem, e o traço fino isolado, não', () => {
  const thin = measure([line(50, 1)]);
  assert.deepEqual([thin.wide.length, reach(thin.thin)], [0, [49.5, 50.5]]);
  const thick = measure([line(50, 8)]);
  assert.deepEqual([reach(thick.wide), thick.thin.length], [[46, 54], 0]);
  const both = measure([line(50, 1), line(200, 8)]); // duas edições longe uma da outra: cada uma na sua regra
  assert.deepEqual([reach(both.thin), reach(both.wide)], [[49.5, 50.5], [196, 204]]);
  // Vários traços finos que se tocam somam na largura; com espaço entre eles, não.
  const near = measure([48, 49, 50, 51, 52, 53].map((y) => line(y, 1)));
  assert.ok(near.wide.length && !near.thin.length);
  assert.equal(measure([48, 49.5, 51, 52.5, 54].map((y) => line(y, 1))).wide.length, 0);
  // O marca-texto deixa ver o que está embaixo.
  assert.deepEqual(measure([{ type: 'highlight', ...at(20, 20, 120, 60) }]), { wide: [], thin: [] });
});

test('o carimbo opaco e o retângulo cheio ganham margem a partir de 3 pontos nos dois lados', () => {
  const picture = makeCanvas(4, 4);
  picture.getContext('2d').fillRect(0, 0, 4, 4);
  storeImage('carimbo-opaco', { kind: 'jpeg', width: 4, height: 4, data: new Uint8Array(0), picture });
  const stamp = (tall) => ({ type: 'image', image: 'carimbo-opaco', ...at(20, 50, 120, 50 + tall) });
  const full = (tall) => ({ type: 'rect', color: '#000000', width: tall / 2, ...at(20, 50, 120, 50 + tall) });
  for (const make of [stamp, full]) {
    for (const tall of [3, 4]) assert.ok(measure([make(tall)]).wide.length, `${make.name} ${tall}`);
    assert.equal(measure([make(2.5)]).wide.length, 0, make.name);
  }
  assert.equal(measure([{ ...full(40), width: 1 }]).wide.length, 0, 'moldura');
});

test('o rabisco fechado ganha margem em letra de 6 a 12 pontos', () => {
  const sheet = { width: 595, height: 842 };
  // Espessura, distância entre uma volta e a outra e os tamanhos de letra: a altura do rabisco é 1,4 vez o dela.
  for (const [width, step, sizes] of [[2, 1.5, [10, 12]], [2, 1, [6, 8, 10, 12]], [4, 4, [12]], [4, 3, [8, 10, 12]], [4, 2, [6, 8, 10, 12]]]) {
    for (const size of sizes) {
      const points = Array.from({ length: Math.floor(60 / step) + 1 }, (_, i) => [(30 + i * step) / sheet.width, (60 + (i % 2 ? 0.7 : -0.7) * size) / sheet.height]);
      const { wide } = coverage([inkFromStrokes([points], { color: '#1d4ed8', width }, sheet)], [], sheet, { scale: 8, make: makeCanvas });
      assert.ok(wide.length, `traço ${width}, passo ${step}, letra ${size}`);
    }
  }
});

test('o traço fino ao lado de uma tarja soma com ela', () => {
  assert.ok(measure([line(50, 1)], [at(20, 50.5, 120, 60)]).wide.length);
});

test('as áreas ficam dentro da imagem, e só conta o que está por cima dela', () => {
  const map = ([u, v]) => [u * 800, v * 1200];
  const bars = { rects: [at(10, 10, 60, 30)], shown: [at(5, 5, 65, 35)] };
  const view = { page: PAGE, map, bars, make: makeCanvas };
  const parts = hiddenParts({ rects: bars.rects }, { ...view, area: at(40, 0, 200, 300) });
  assert.deepEqual(parts.map((part) => [part.quads[0][0], part.quads[0][2]].map((p) => p.map(Math.round))), [[[160, 40], [240, 120]]]);
  assert.deepEqual(hiddenParts({ rects: bars.rects }, { ...view, area: at(100, 100, 200, 300) }), []);
  const edits = [{ type: 'image', order: 2 }, { type: 'rect', order: 1 }, { type: 'rect', order: 3 }, { type: 'text', order: 4 }];
  assert.deepEqual(above(edits, 0, [{ order: 1 }, { order: 5 }]), { edits: [edits[2]], rects: [{ order: 5 }] });
});

test('a página volta à imagem original com o giro e o recorte, e a tarja que cresce não passa da margem', () => {
  const size = { width: 4000, height: 3000 };
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
  assert.ok(near(sourceMap(size, { rotation: 90 })([1, 0]), [0, 0]));
  assert.ok(near(sourceMap(size, { rotation: 90 })([1, 1]), [4000, 0]));
  const quad = [[0.1, 0.1], [0.9, 0.15], [0.85, 0.9], [0.12, 0.8]];
  const map = sourceMap(size, { quad });
  assert.ok(near(map([1, 1]), [3400, 2700]) && near(map([0, 1]), [480, 2400]));

  const out = { width: 1600, height: 1200 };
  const rect = { x0: 0.50001, y0: 0.5, x1: 0.6, y1: 0.55, color: 'white' };
  assert.deepEqual(paintedRect(rect, out), { x0: 0.5, y0: 0.5, x1: 0.6, y1: 0.55, color: 'white' });
  const plain = sourceMap(size);
  const grown = rectQuad(grownRect(rect, plain, 18), plain);
  assert.ok([[0, 1982], [2, 2418]].every(([i, x]) => Math.abs(grown[i][0] - x) < 0.1) && Math.abs(grown[0][1] - 1482) < 0.01);
  assert.equal(grownRect({ ...rect, x0: 0 }, plain, 18).x0, 0);
});
