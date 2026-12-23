// Recorte de imagem do Word (#60): leitura dos dois formatos, a posição em que ele vale e o pedaço que sobra.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseXml } from '../web/js/xml.js';
import { readDocx } from '../web/js/docx.js';
import { layoutDocument } from '../web/js/layout.js';
import { UNREADABLE, croppedOrientation, cropRegion, hasOrientation, pictureCrop, vmlCrop } from '../web/js/image-crop.js';
import { drawing, makeDocx, p, vmlPicture } from './helpers/docx.js';
import { makePng } from './helpers/browser.js';

const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const picture = (inner) => pictureCrop(parseXml(`<f xmlns:a="${A}" xmlns:mc="urn:mc"><a:blip/>${inner}</f>`, { a: A, mc: 'urn:mc' }));
const vml = (attrs) => vmlCrop(parseXml(`<i ${attrs}/>`));
const crop = (l, t, r, b) => ({ l, t, r, b });

test('formato atual: milésimos de %, "50%", ausente, zero e negativo', () => {
  assert.deepEqual(picture('<a:srcRect b="50000"/><a:stretch><a:fillRect/></a:stretch>'), crop(0, 0, 0, 0.5));
  assert.deepEqual(picture('<a:srcRect l="12.5%" r="50%" t="-10%"/>'), crop(0.125, -0.1, 0.5, 0));
  assert.deepEqual(picture('<a:srcRect l="-25000" r="+25000"/>'), crop(-0.25, 0, 0.25, 0));
  assert.deepEqual(picture('<mc:Choice><a:srcRect t="10000"/></mc:Choice>'), crop(0, 0.1, 0, 0), 'dentro de outro elemento');
  for (const none of ['', '<a:srcRect/>', '<a:srcRect l="0" b="0%"/>', '<a:stretch><a:fillRect l="0" r="0%"/></a:stretch>']) assert.equal(picture(none), null, none);
});

test('formato antigo: partes de 65536 e decimal', () => {
  assert.deepEqual(vml('cropleft="16384f" cropbottom=".5"'), crop(0.25, 0, 0, 0.5));
  assert.deepEqual(vml('croptop="-6553.6f" cropright="0.125"'), crop(0, -0.1, 0.125, 0));
  for (const none of ['', 'cropleft="0"', 'croptop="0f"']) assert.equal(vml(none), null, none);
});

test('ilegível: valor estranho, soma de 100% ou mais, lado a lado e caixa esticada', () => {
  for (const inner of [
    '<a:srcRect l="abc"/>', '<a:srcRect l=""/>', '<a:srcRect l="10,5%"/>', '<a:srcRect l="NaN"/>', '<a:srcRect l="0x10"/>',
    `<a:srcRect l="-${'9'.repeat(400)}"/>`, '<a:srcRect l="50000" r="50000"/>', '<a:srcRect t="70000" b="30000"/>', '<a:srcRect b="100000"/>',
    '<a:srcRect l="70%" r="10%" t="1%"/><a:srcRect/>', '<a:tile/>', '<a:srcRect b="1000"/><a:tile/>',
    '<a:stretch><a:fillRect b="-100000"/></a:stretch>', '<a:stretch><a:fillRect l="x"/></a:stretch>',
  ]) assert.equal(picture(inner), UNREADABLE, inner);
  for (const attrs of ['cropleft="x"', 'cropleft=""', 'cropleft="f"', 'cropleft="."', 'cropleft="10%"', 'cropleft="6554"', 'croptop="32768f" cropbottom=".5"']) {
    assert.equal(vml(attrs), UNREADABLE, attrs);
  }
});

test('o recorte vai do Word até a página: na linha, flutuante, no cabeçalho e no formato antigo', async () => {
  const png = makePng({ width: 1, height: 1, data: new Uint8ClampedArray(4) });
  const fill = '<a:srcRect b="50000"/>';
  const anchor = '<wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH>';
  const rels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdH" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/a.png"/></Relationships>';
  const doc = await readDocx(makeDocx({
    rels: [['img', 'image', 'media/a.png']],
    extra: { 'word/media/a.png': png, 'word/_rels/hdr1.xml.rels': rels },
    headers: { hdr1: `<w:p>${drawing('rIdH', 11, 10, { fill })}</w:p>` },
    body: `<w:p>${drawing('img', 12, 10, { fill, spPr: '<a:xfrm rot="5400000"/>' })}</w:p><w:p>${drawing('img', 13, 10, { fill, anchor })}</w:p>
      <w:p>${vmlPicture('img', 14, 10, 'cropbottom="32768f"')}</w:p><w:p>${vmlPicture('img', 15, 10, 'cropbottom=".5"', 'rotation:90')}</w:p>
      <w:p>${drawing('img', 16, 10)}</w:p><w:p>${drawing('img', 17, 10, { fill: '<a:srcRect b="100000"/>' })}${vmlPicture('img', 18, 10, 'cropleft="?"')}</w:p>
      ${p('fim')}<w:sectPr><w:headerReference w:type="default" r:id="hdr1"/></w:sectPr>`,
  }));
  assert.equal(doc.notes.images, 2, 'os dois ilegíveis ficam de fora');
  const { pages } = layoutDocument(doc);
  const found = Object.fromEntries(pages[0].items.filter((item) => item.type === 'image').map((item) => [Math.round(item.w), item.crop]));
  const cut = (turned) => ({ ...crop(0, 0, 0, 0.5), turned });
  assert.deepEqual(found, { 11: cut(false), 12: cut(true), 13: cut(false), 14: cut(false), 15: cut(true), 16: undefined });
});

// ---------- Posição ----------

const LYING = { width: 400, height: 300 }; // como gravada

test('posição do recorte: a caixa decide quando combina com uma só', () => {
  const cut = crop(0.1, 0.2, 0.3, 0); // sobra 0,6 × 0,8
  const asStored = { w: 400 * 0.6, h: 300 * 0.8 };
  const asExif = { w: 300 * 0.6, h: 400 * 0.8 };
  for (const orientation of [5, 6, 7, 8]) {
    assert.equal(croppedOrientation(orientation, LYING, cut, asStored), 1);
    assert.equal(croppedOrientation(orientation, LYING, cut, asExif), orientation);
    assert.equal(croppedOrientation(orientation, LYING, cut, { w: asExif.w * 1.029, h: asExif.h }), orientation, 'folga de 3%');
    assert.equal(croppedOrientation(orientation, LYING, cut, { w: asExif.w * 1.031, h: asExif.h }), null, 'nenhuma combina');
    assert.equal(croppedOrientation(orientation, { width: 300, height: 301 }, cut, { w: 180, h: 240 }), null, 'as duas combinam');
    assert.equal(croppedOrientation(orientation, LYING, { ...cut, turned: true }, asExif), null, 'girada no Word');
  }
  assert.equal(croppedOrientation(1, LYING, { ...cut, turned: true }, { w: 1, h: 9 }), 1, 'sem orientação, não há dúvida');
});

test('posição do recorte: na dúvida, só vale o que mostraria o mesmo pedaço nas duas', () => {
  const box = { w: 7, h: 1 };
  const same = {
    2: [crop(0.2, 0.1, 0.2, 0), crop(0, 0.3, 0, 0)], 3: [crop(0.2, 0.1, 0.2, 0.1)], 4: [crop(0.3, 0.1, 0, 0.1), crop(0.3, 0, 0, 0)],
    5: [crop(0.1, 0.1, 0.2, 0.2)], 6: [crop(0.1, 0.1, 0.1, 0.1)], 7: [crop(0.1, 0.2, 0.2, 0.1)], 8: [crop(-0.1, -0.1, -0.1, -0.1)],
  };
  const other = {
    2: crop(0.2, 0, 0.1, 0), 3: crop(0, 0.1, 0, 0), 4: crop(0, 0.1, 0, 0),
    5: crop(0.1, 0.2, 0.1, 0.2), 6: crop(0.1, 0.1, 0.1, 0.2), 7: crop(0.1, 0.1, 0.2, 0.2), 8: crop(0.1, 0, 0, 0),
  };
  for (const [orientation, crops] of Object.entries(same)) {
    for (const cut of crops) assert.ok([1, Number(orientation)].includes(croppedOrientation(Number(orientation), LYING, cut, box)), orientation);
    assert.equal(croppedOrientation(Number(orientation), LYING, other[orientation], box), null, orientation);
  }
  assert.equal(croppedOrientation(2, LYING, same[2][0], box), 2, 'segue o EXIF, como a foto inteira');
});

// ---------- Pedaço ----------

test('o pedaço em pixels inteiros: arredonda para dentro, sem perder pixel por erro de conta', () => {
  const at = (size, cut, orientation) => {
    const { x, y, w, h } = cropRegion(size, cut, orientation);
    return [x, y, w, h];
  };
  assert.deepEqual(at({ width: 100, height: 10 }, crop(0.123, 0, 0.456, 0)), [13, 0, 41, 10]);
  assert.deepEqual(at({ width: 100, height: 100 }, crop(0.29, 0.57, 0.58, 0.28)), [29, 57, 13, 15]);
  for (let k = 1; k < 1000; k++) assert.deepEqual(at({ width: 1000, height: 1 }, crop(k / 1000, 0, 0, 0)), [k, 0, 1000 - k, 1]);
  assert.deepEqual(at({ width: 100000, height: 1 }, crop(0.50001, 0, 0, 0)), [50001, 0, 49999, 1]);
  assert.equal(cropRegion({ width: 10, height: 10 }, crop(0.11, 0, 0.8, 0)), null, 'nenhum pixel inteiro');
});

test('sobra do recorte negativo: em volta do pedaço, na proporção', () => {
  const region = cropRegion({ width: 100, height: 50 }, crop(-0.5, 0, 0.25, -1));
  assert.deepEqual(region, { x: 0, y: 0, w: 75, h: 50, frame: { left: 50, top: 0, width: 125, height: 100 } });
});

test('PNG e WebP: acha a orientação do EXIF', () => {
  const tiff = (value) => `MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0${String.fromCharCode(value)}\0\0\0\0\0\0`;
  const pixel = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
  const png = (...extra) => makePng(pixel, extra);
  assert.equal(hasOrientation(png(['tEXt', 'a\0b'], ['eXIf', tiff(6)]), 'image/png'), true);
  for (const plain of [png(), png(['eXIf', tiff(1)]), png(['eXIf', 'MM'])]) assert.equal(hasOrientation(plain, 'image/png'), false);
  const chunk = (type, text) => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(text.length);
    return Buffer.concat([Buffer.from(type), size, Buffer.from(text, 'latin1'), Buffer.alloc(text.length % 2)]);
  };
  const webp = (...chunks) => new Uint8Array(Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP'), ...chunks]));
  assert.equal(hasOrientation(webp(chunk('VP8X', 'abc'), chunk('EXIF', tiff(3))), 'image/webp'), true);
  assert.equal(hasOrientation(webp(chunk('EXIF', `Exif\0\0${tiff(8)}`)), 'image/webp'), true);
  assert.equal(hasOrientation(webp(chunk('VP8 ', 'abc')), 'image/webp'), false);
  assert.equal(hasOrientation(png(['eXIf', tiff(6)]), 'image/gif'), false);
});
