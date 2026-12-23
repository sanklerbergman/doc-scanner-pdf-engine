// Limpeza do JPEG (#55): o que fica, o que sai e o que é recusado. Os pixels são conferidos pelo PDF.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanJpeg, readOrientation, withoutOrientation, orientationInBox, orientationMatrix, JpegError } from '../web/js/jpeg-clean.js';
import { decodeJpeg, encodeJpeg, exif, iccSegments, join, segment, segments, withSegments } from './helpers/jpeg.js';
import { orient } from './helpers/browser.js';

const fixture = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const has = (bytes, text) => Buffer.from(bytes).includes(Buffer.from(text, 'latin1'));
const noise = (width, height) => {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  let seed = 7;
  for (let i = 0; i < data.length; i++) if (i % 4 < 3) data[i] = 128 + 80 * Math.sin(i / 37) + ((seed = (seed * 75 + 74) % 65537) % 40);
  return { width, height, data };
};
const EOI = Uint8Array.of(0xff, 0xd9);
const ADOBE = segment(0xee, 'Adobe', Uint8Array.of(0, 100, 0, 0, 0, 0, 1));
const refused = (bytes, reason) => assert.throws(() => cleanJpeg(bytes), (err) => err instanceof JpegError && reason.test(err.message));

const SAMPLES = {
  'sequencial': fixture('rgb-40x30.jpg'),
  'cinza': fixture('gray-16x24.jpg'),
  'progressivo': fixture('progressive-40x30.jpg'),
  'com RST': encodeJpeg(noise(90, 50), { restart: 3 }),
  'sem RST': encodeJpeg(noise(33, 47)),
};

test('JPEG sem nada a tirar sai igual, byte a byte', () => {
  for (const [name, jpeg] of Object.entries(SAMPLES)) assert.deepEqual(cleanJpeg(jpeg), jpeg, name);
});

test('metadados, comentários e o que vem depois do fim saem, e os pixels são os mesmos', async () => {
  const dirt = {
    exif: exif({ make: 'MARCA-A', gps: 'MARCA-B', date: 'MARCA-C', thumbnail: 'MARCA-D' }),
    xmp: segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x>MARCA-E</x>'),
    iptc: segment(0xed, 'Photoshop 3.0\x008BIM MARCA-F'),
    c2pa: segment(0xeb, 'JP MARCA-G'),
    mpf: segment(0xe2, 'MPF\0MARCA-H'),
    jfxx: segment(0xe0, 'JFXX\0\x10MARCA-I'),
    comentario: segment(0xfe, 'MARCA-J'),
    outroApp: segment(0xef, 'MARCA-K'),
    adobeFalso: segment(0xee, 'Outro MARCA-L'),
    soltos: 'MARCA-M',
  };
  for (const [name, jpeg] of Object.entries(SAMPLES)) {
    const dirty = join(withSegments(jpeg, ...Object.values(dirt)), 'MARCA-N', jpeg);
    for (const letter of 'ABCDEFGHIJKLMN') assert.ok(has(dirty, `MARCA-${letter}`), `${letter} na origem`);
    const clean = cleanJpeg(dirty);
    assert.ok(!has(clean, 'MARCA'), name);
    assert.deepEqual(clean, jpeg, name);
    assert.deepEqual((await decodeJpeg(clean)).data, (await decodeJpeg(dirty)).data, name);
  }
});

test('JFIF fica sem a miniatura; Adobe e JFIF perdem os bytes a mais', () => {
  const jpeg = SAMPLES['sem RST'];
  const [, , after] = segments(jpeg)[0];
  const thumb = segment(0xe0, 'JFIF\0', Uint8Array.of(1, 1, 0, 0, 1, 0, 1, 2, 1), 'MARCA1', 'MARCA2');
  assert.deepEqual(cleanJpeg(join(jpeg.subarray(0, 2), thumb, jpeg.subarray(after))), jpeg);
  const longAdobe = segment(0xee, 'Adobe', Uint8Array.of(0, 100, 0, 0, 0, 0, 1), 'MARCA3');
  assert.deepEqual(cleanJpeg(withSegments(jpeg, longAdobe)), withSegments(jpeg, ADOBE));
});

test('perfil de cor fica inteiro, em um ou vários segmentos, sem o que passar do tamanho dele', () => {
  const jpeg = SAMPLES['sequencial'];
  for (const parts of [iccSegments(600), iccSegments(1000, 300)]) {
    const colored = withSegments(jpeg, ...parts);
    assert.deepEqual(cleanJpeg(colored), colored, `${parts.length} parte(s)`);
    assert.deepEqual(cleanJpeg(withSegments(jpeg, exif({ make: 'MARCA' }), ...parts)), colored);
  }
  const [only] = iccSegments(600);
  const longer = segment(0xe2, only.subarray(4), 'MARCA');
  assert.deepEqual(cleanJpeg(withSegments(jpeg, longer)), withSegments(jpeg, only));
  const parts = iccSegments(1000, 300);
  refused(withSegments(jpeg, ...parts.slice(1)), /perfil de cor/);
  refused(withSegments(jpeg, ...parts, segment(0xe2, 'ICC_PROFILE\0', Uint8Array.of(5, 5), 'MARCA')), /perfil de cor/);
  refused(withSegments(jpeg, segment(0xe2, 'ICC_PROFILE\0', Uint8Array.of(1, 1), 'MARCA')), /perfil de cor/);
});

test('progressivo: segmentos entre os scans também saem', async () => {
  const jpeg = SAMPLES['progressivo'];
  // Marcadores fora dos dados comprimidos: cada DHT ou SOS depois do primeiro SOS.
  let dirty = jpeg;
  let places = 0;
  for (let i = segments(jpeg).at(-1)[2] + 200; i > 0; i--) {
    if (i >= segments(jpeg).at(-1)[2] && jpeg[i] === 0xff && (jpeg[i + 1] === 0xc4 || jpeg[i + 1] === 0xda)) {
      places++;
      dirty = join(dirty.subarray(0, i), exif({ make: 'MARCA' }), segment(0xfe, 'MARCA'), segment(0xe2, 'ICC_PROFILE\0\x01\x01MARCA'), dirty.subarray(i));
    }
  }
  assert.ok(places > 0 && has(dirty, 'MARCA'));
  assert.deepEqual(cleanJpeg(dirty), jpeg);
  assert.deepEqual((await decodeJpeg(cleanJpeg(dirty))).data, (await decodeJpeg(jpeg)).data);
});

test('preenchimento 0xFF antes dos marcadores é aceito e sai', () => {
  const jpeg = SAMPLES['com RST'];
  const parts = [];
  let from = 0;
  for (let i = 2; i < jpeg.length - 1; i++) {
    if (jpeg[i] !== 0xff || !((jpeg[i + 1] >= 0xd0 && jpeg[i + 1] <= 0xd9) || jpeg[i + 1] === 0xda || jpeg[i + 1] === 0xdb)) continue;
    parts.push(jpeg.subarray(from, i), Uint8Array.of(0xff, 0xff, 0xff));
    from = i;
  }
  const filled = join(...parts, jpeg.subarray(from));
  assert.ok(filled.length > jpeg.length + 10);
  assert.deepEqual(cleanJpeg(filled), jpeg);
});

test('segunda imagem (MPF) depois do fim da principal sai', () => {
  const jpeg = SAMPLES['sequencial'];
  assert.deepEqual(cleanJpeg(join(withSegments(jpeg, segment(0xe2, 'MPF\0II*\0')), withSegments(SAMPLES['cinza'], exif({ make: 'MARCA' })))), jpeg);
});

test('bytes escritos entre os dados da imagem e o marcador seguinte são percebidos', () => {
  for (const [name, jpeg] of Object.entries(SAMPLES)) {
    refused(join(jpeg.subarray(0, -2), 'MARCA', EOI), /bytes a mais|código|cortados/);
    assert.throws(() => cleanJpeg(join(jpeg.subarray(0, -2), 'M', EOI)), JpegError, name);
  }
});

test('estrutura inesperada é recusada: cortado em qualquer ponto, sem fim, tamanho inválido, marcador desconhecido', () => {
  for (const [name, jpeg] of Object.entries(SAMPLES)) {
    for (let size = 0; size < jpeg.length; size += 1 + Math.floor(jpeg.length / 400)) {
      assert.throws(() => cleanJpeg(jpeg.subarray(0, size)), JpegError, `${name} cortado em ${size}`);
    }
    refused(jpeg.subarray(0, -2), /cortados/);
    assert.throws(() => cleanJpeg(join(jpeg.subarray(0, -12), EOI)), JpegError, `${name}: dados cortados com fim`);
  }
  const jpeg = SAMPLES['sequencial'];
  refused(withSegments(jpeg, Uint8Array.of(0xff, 0xe1, 0, 1)), /tamanho de segmento/);
  refused(withSegments(jpeg, Uint8Array.of(0xff, 0xe1, 0xff, 0xff)), /tamanho de segmento/);
  refused(withSegments(jpeg, segment(0xf5, 'MARCA')), /marcador f5/);
  refused(withSegments(jpeg, segment(0x42, 'MARCA')), /marcador 42/);
  refused(withSegments(jpeg, Uint8Array.of(0xff, 0xd3)), /marcador d3/);
  refused(withSegments(jpeg, segment(0xcc, Uint8Array.of(0, 1))), /marcador cc/);
  refused(withSegments(jpeg, segment(0xdb, Uint8Array.of(0), new Uint8Array(64).fill(1), 'MARCA')), /quantização/);
  refused(withSegments(jpeg, segment(0xdd, Uint8Array.of(0, 0), 'MARCA')), /reinício/);
  refused(join('GIF89a'), /começo/);
});

test('orientação do EXIF: lida nas duas ordens de bytes, e zerada sem mudar o resto', () => {
  const jpeg = SAMPLES['sequencial'];
  for (const little of [false, true]) {
    for (let orientation = 1; orientation <= 8; orientation++) {
      const photo = withSegments(jpeg, exif({ orientation, little }));
      const { orientation: read, offsets } = readOrientation(photo);
      assert.equal(read, orientation);
      const flat = withoutOrientation(photo, offsets);
      assert.equal(readOrientation(flat).orientation, 1);
      assert.equal(flat.filter((byte, i) => byte !== photo[i]).length, 1);
    }
    for (const orientation of [0, 9, 300]) assert.equal(readOrientation(withSegments(jpeg, exif({ orientation, little }))).orientation, 1);
  }
  assert.equal(readOrientation(jpeg).orientation, 1);
  const photo = withSegments(jpeg, exif({ orientation: 6 }));
  for (let size = 0; size < 200; size++) assert.ok([1, 6].includes(readOrientation(photo.subarray(0, size)).orientation));
});

test('posição pela caixa: qual vale em cada orientação e proporção', () => {
  const photo = { width: 900, height: 600 }; // como gravada, deitada; pelo EXIF 5 a 8, em pé
  const upright = { w: 240, h: 360 };
  const lying = { w: 360, h: 240 };
  for (const orientation of [1, 2, 3, 4]) {
    for (const box of [upright, lying]) assert.equal(orientationInBox(orientation, photo, box), orientation);
  }
  for (const orientation of [5, 6, 7, 8]) {
    const pick = (box, size = photo) => orientationInBox(orientation, size, box);
    assert.equal(pick(upright), orientation, 'caixa em pé');
    assert.equal(pick(lying), 1, 'caixa deitada');
    assert.equal(pick({ w: 100, h: 90 }), 1, 'sem par, mais perto da deitada');
    assert.equal(pick({ w: 500, h: 20 }), 1, 'sem par, bem larga');
    assert.equal(pick({ w: 90, h: 100 }), orientation, 'sem par, mais perto da em pé');
    assert.equal(pick({ w: 200, h: 200 }), orientation, 'empate');
    assert.equal(pick(lying, { width: 600, height: 900 }), orientation, 'gravada em pé');
    assert.equal(pick(upright, { width: 600, height: 900 }), 1, 'gravada em pé, caixa em pé');
    assert.equal(pick(lying, { width: 1050, height: 1000 }), orientation, 'quase quadrada, no limite');
    assert.equal(pick(lying, { width: 1000, height: 1000 }), orientation, 'quadrada');
    assert.equal(pick(lying, { width: 1051, height: 1000 }), 1, 'logo acima do limite');
  }
});

test('matriz do canvas: leva cada pixel aonde a definição da orientação manda', () => {
  const [width, height] = [5, 3];
  const data = Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => i >> 2);
  for (let orientation = 1; orientation <= 8; orientation++) {
    const expected = orient({ width, height, data }, orientation);
    const { matrix: [a, b, c, d, e, f], ...size } = orientationMatrix(orientation, width, height);
    assert.deepEqual(size, { width: expected.width, height: expected.height });
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const px = Math.floor(a * (x + 0.5) + c * (y + 0.5) + e);
        const py = Math.floor(b * (x + 0.5) + d * (y + 0.5) + f);
        assert.equal(expected.data[(py * expected.width + px) * 4], y * width + x, `orientação ${orientation}`);
      }
    }
  }
});
