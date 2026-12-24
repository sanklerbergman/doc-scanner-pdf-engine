// A qualidade lida do próprio JPEG (page-cover.js): a imagem do Word regravada não cresce à toa (#81).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jpegQuality } from '../web/js/page-cover.js';

// A tabela de luminância do padrão, e a de uma qualidade como a libjpeg a calcula.
const LUMA = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const at = (q) => LUMA.map((v) => Math.min(255, Math.max(1, Math.floor((v * (q < 50 ? 5000 / q : 200 - 2 * q) + 50) / 100))));
const segment = (marker, body) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
const jpeg = (...segments) => new Uint8Array([0xff, 0xd8, ...segments.flat(), 0xff, 0xda, 0, 2]);

test('a qualidade lida é a que gravou, com a tabela sozinha, depois de outra ou em 16 bits', () => {
  for (const q of [40, 60, 75, 80, 85, 90, 92, 95]) {
    const wide = at(q).flatMap((v) => [0, v]);
    for (const bytes of [jpeg(segment(0xe0, [1, 2, 3]), segment(0xdb, [0, ...at(q)])), jpeg(segment(0xdb, [1, ...at(20), 0, ...at(q)])), jpeg(segment(0xdb, [16, ...wide]))]) {
      assert.ok(Math.abs(jpegQuality(bytes) - q / 100) <= 0.0101, `${q}: ${jpegQuality(bytes)}`);
    }
  }
});
test('fora do comum, a qualidade fica entre 0,3 e 0,95; sem tabela, 0,92', () => {
  assert.equal(jpegQuality(jpeg(segment(0xdb, [0, ...at(100)]))), 0.95);
  assert.equal(jpegQuality(jpeg(segment(0xdb, [0, ...at(5)]))), 0.3);
  for (const bytes of [jpeg(), new Uint8Array(), new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0, 67, 0, 1, 2])]) assert.equal(jpegQuality(bytes), 0.92);
});
