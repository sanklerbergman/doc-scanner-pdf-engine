// Imagens de um PDF que vai para outro (#59), por formato: o que não aparece sai, os pontos à vista são os mesmos, e o
// que atravessa a borda da página perde a parte de fora. test/fixtures/imagens: a mesma folha inventada de 140 x 200.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';
import { openPdf } from '../web/js/pdf-reader.js';
import { cleanImages, cleanJpx, cleanJbig2, inflateUpTo, spanOf, dirtyImages } from '../web/js/pdf-images.js';
import { faxEnd } from '../web/js/fax-rows.js';
import { trimJpeg } from '../web/js/jpeg-trim.js';
import { cleanJpeg } from '../web/js/jpeg-clean.js';
import { makeRawPdf } from './helpers/pdf.js';
import { decodeJpeg, encodeJpeg, join, segment, segments, withSegments } from './helpers/jpeg.js';

const file = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const has = (bytes, text) => Buffer.from(bytes).includes(Buffer.from(text, 'latin1'));
const paper = file('imagens/folha.pbm').slice(-18 * 200); // 1 é preto, 18 bytes por linha

/** Uma página de 100 x 100 com uma imagem na posição cm; devolve a imagem como vai para o PDF novo. */
async function cleaned(data, keys, { cm = '100 0 0 100 0 0', size = [140, 200], crop = '', objects = {} } = {}) {
  const doc = await openPdf(makeRawPdf({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] ${crop} /Resources << /XObject << /I 5 0 R >> >> /Contents 4 0 R >>`, 4: { data: `q ${cm} cm /I Do Q` },
    5: { dict: `/Type /XObject /Subtype /Image /Width ${size[0]} /Height ${size[1]} ${keys}`, data }, ...objects }).bytes);
  await cleanImages(doc, [0]);
  const [stream] = [...doc.clean.images.keys()];
  const out = doc.clean.streams.get(stream) ?? stream;
  return { doc, out, clean: doc.clean.images.get(stream), why: doc.clean.failed?.get(stream), same: out === stream };
}
const FAX = (k, more = '') => `/ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms << /K ${k} /Columns 140 /Rows 200 ${more} >>`;
const FAXES = { 'grupo 4': ['folha.g4', FAX(-1)], 'grupo 3': ['folha.g3', FAX(0, '/EndOfLine true')], 'grupo 3 de duas dimensões': ['folha.g32d', FAX(4, '/EndOfLine true')] };
const JBIG2 = '/ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode';

test('fax e JBIG2: o que vem depois do fim sai, e a imagem limpa não muda mais', async () => {
  for (const [name, [path, keys]] of Object.entries({ ...FAXES, JBIG2: ['folha.jbig2', JBIG2] })) {
    const data = file(`imagens/${path}`);
    const { out, clean, why } = await cleaned(join(data, 'SOBRA-DEPOIS-DO-FIM'), keys);
    assert.ok(clean, `${name}: ${why}`);
    assert.ok(!has(out.data, 'SOBRA'), name);
    assert.ok(out.data.length <= data.length && data.length - out.data.length <= 2, `${name}: ${data.length} → ${out.data.length}`);
    assert.deepEqual(out.data, data.slice(0, out.data.length), name);
    const again = await cleaned(out.data, keys);
    assert.deepEqual(again.out.data, out.data, `${name}: de novo`);
  }
});

test('fax com mais linhas do que a altura da imagem: só as à vista vão, com os mesmos pontos', async () => {
  for (const [name, [path, keys]] of Object.entries(FAXES)) {
    const data = file(`imagens/${path}`);
    for (const height of [1, 100, 199]) {
      const { doc, out, clean, why } = await cleaned(data, keys.replace(' /Rows 200', ''), { size: [140, height] });
      assert.ok(clean, `${name} ${height}: ${why}`);
      if (doc.resolve(out.dict.get('Filter')).value === 'FlateDecode') {
        const [got, want] = [inflateSync(out.data), paper.slice(0, 18 * height)].map((bits) => [...bits].map((byte, i) => (i % 18 === 17 ? byte & 0xf0 : byte)));
        assert.deepEqual(got, want.map((byte, i) => (i % 18 === 17 ? ~byte & 0xf0 : ~byte & 0xff)), `${name} ${height}`);
        continue;
      }
      // Os mesmos bytes até a última linha à vista, e nenhuma linha depois dela, mesmo pedindo as 200.
      assert.deepEqual(out.data.slice(0, -4), data.slice(0, out.data.length - 4), `${name} ${height}`);
      assert.equal(faxEnd(out.data, { k: Number(/K (-?\d+)/.exec(keys)[1]), columns: 140, height: 200, align: false })?.rows, height, `${name} ${height}`);
    }
  }
});

test('fax sem a marca do fim: o fim é o menor começo que dá a mesma imagem', async () => {
  // 16 x 16, metade branca e metade preta: a primeira linha inteira, e as outras iguais a ela (11 em cada uma).
  const bits = `001${'10011'}${'000101'}${'11'.repeat(15)}`;
  const data = Uint8Array.from(bits.match(/.{1,8}/g), (byte) => parseInt(byte.padEnd(8, '0'), 2));
  const keys = '/ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 16 /Rows 16 /EndOfBlock false >>';
  const { out, clean, why } = await cleaned(join(data, 'SOBRA-DEPOIS-DO-FIM'), keys, { size: [16, 16] });
  assert.ok(clean, why);
  assert.ok(!has(out.data, 'SOBRA'));
  assert.deepEqual(out.data.slice(0, data.length), data);
});

test('fax e JBIG2 na borda da página: a parte de fora some, sem trocar preto e branco', async () => {
  for (const [name, [path, keys]] of Object.entries({ ...FAXES, 'grupo 4 com BlackIs1': ['folha.g4', FAX(-1, '/BlackIs1 true')], JBIG2: ['folha.jbig2', JBIG2] })) {
    // A área mostra a metade de baixo da imagem.
    const { out, clean, why } = await cleaned(file(`imagens/${path}`), keys, { crop: '/CropBox [0 0 100 50]' });
    assert.ok(clean, `${name}: ${why}`);
    const got = inflateSync(out.data);
    const flip = name.includes('BlackIs1') ? 0 : 0xff;
    const ink = (row) => paper.slice(row * 18, row * 18 + 18).map((byte, i) => (byte ^ flip) & (i === 17 ? 0xf0 : 0xff));
    const line = (row) => got.subarray(row * 18, row * 18 + 18).map((byte, i) => byte & (i === 17 ? 0xf0 : 0xff));
    for (let row = 102; row < 200; row++) assert.deepEqual(Buffer.from(line(row)), Buffer.from(ink(row)), `${name}: linha ${row}`);
    const top = Buffer.from(line(0));
    for (let row = 0; row < 94; row++) assert.deepEqual(Buffer.from(line(row)), top, `${name}: a linha ${row}, de fora, repete a da borda`);
  }
});

test('JBIG2: comentário e pedaço desconhecido saem; os dados comuns também são limpos', () => {
  const data = file('imagens/folha.jbig2');
  const comment = join(Uint8Array.of(0, 0, 0, 90, 62, 0, 1, 0, 0, 0, 18), Uint8Array.of(0x20, 0, 0, 0), 'SEGREDO-NO-MEIO');
  assert.equal(comment.length, 11 + 19);
  comment[10] = 19;
  const first = cleanJbig2(data);
  const dirty = join(comment, data);
  assert.ok(has(dirty, 'SEGREDO'));
  assert.deepEqual(cleanJbig2(dirty), first);
  assert.throws(() => cleanJbig2(Uint8Array.from('não é imagem', (c) => c.charCodeAt(0))));
});

// ---------- JPEG 2000 ----------

const box = (type, data) => join(Uint8Array.of(0, 0, (data.length + 8) >> 8, (data.length + 8) & 255), type, data);
const at = (data, type) => Buffer.from(data).indexOf(Buffer.from(type, 'latin1')) - 4;

test('JPEG 2000: XMP, UUID, comentário e sobra saem, em caixas ou só com os dados; a imagem é a mesma', async () => {
  for (const name of ['folha.jp2', 'folha-cor.jp2']) {
    const data = file(`imagens/${name}`);
    const start = at(data, 'jp2c');
    const code = data.subarray(start + 8);
    const siz = 2 + 2 + ((code[4] << 8) | code[5]);
    const commented = join(code.subarray(0, siz), segment(0x64, Uint8Array.of(0, 1), 'COMENTARIO-NA-IMAGEM'), code.subarray(siz));
    const plain = cleanJpx(code);
    assert.deepEqual(cleanJpx(join(commented, 'SOBRA')), plain, name);
    const boxed = join(data.subarray(0, start), box('xml ', join('<x>XMP-SECRETO</x>')), box('uuid', join('0123456789abcdefEXIF-SECRETO')), Uint8Array.of(0, 0, 0, 0), 'jp2c', commented);
    const clean = cleanJpx(boxed);
    for (const marker of ['SECRETO', 'COMENTARIO', 'xml ', 'uuid']) assert.ok(!has(clean, marker), `${name} ${marker}`);
    assert.deepEqual(clean.subarray(at(clean, 'jp2c') + 8), plain);
    assert.deepEqual(cleanJpx(clean), clean, 'limpo, não muda mais');
    assert.ok(at(clean, 'ihdr') > 0 && at(clean, 'colr') > 0);
  }
  assert.throws(() => cleanJpx(join('nada')));
});

test('JPEG 2000 na borda da página: a página sai como imagem', async () => {
  const { doc, clean } = await cleaned(file('imagens/folha.jp2'), '/ColorSpace /DeviceGray /Filter /JPXDecode', { crop: '/CropBox [0 0 100 50]' });
  assert.equal(clean, false);
  assert.deepEqual([...doc.unreadable], [0]);
});

// ---------- JPEG ----------

const noise = (width, height) => {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  let seed = 7;
  for (let i = 0; i < data.length; i++) if (i % 4 < 3) data[i] = 128 + 80 * Math.sin(i / 37) + ((seed = (seed * 75 + 74) % 65537) % 40);
  return { width, height, data };
};
const HALF = [[0.5, 0], [1, 0], [1, 1], [0.5, 1]]; // a metade da direita
const span = (width, height, shape = HALF) => spanOf(shape, width, height);

test('JPEG aparado: à vista os pontos são os mesmos, e de fora não sobra nada (sequencial, progressivo, cinza e com RST)', async () => {
  const samples = { sequencial: file('rgb-40x30.jpg'), progressivo: file('progressive-40x30.jpg'), cinza: file('gray-16x24.jpg'), 'com RST': encodeJpeg(noise(90, 50), { restart: 3 }), 'sem RST': encodeJpeg(noise(33, 47)) };
  for (const [name, jpeg] of Object.entries(samples)) {
    const before = await decodeJpeg(jpeg);
    const { width, height } = before;
    const all = await decodeJpeg(trimJpeg(jpeg, span(width, height, [[0, 0], [1, 0], [1, 1], [0, 1]])));
    assert.deepEqual(all.data, before.data, `${name}: inteira à vista, nada muda`);
    const trimmed = trimJpeg(jpeg, span(width, height));
    assert.deepEqual(cleanJpeg(trimmed), trimmed, `${name}: passa pela limpeza sem mudar`);
    const after = await decodeJpeg(trimmed);
    assert.deepEqual([after.width, after.height], [width, height]);
    const edge = Math.floor(width / 2) - 2;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = (y * width + x) * 4;
        for (let c = 0; c < 3; c++) {
          const change = Math.abs(after.data[p + c] - before.data[p + c]);
          // Blocos inteiros à vista não são refeitos; no da borda, o arredondamento da mesma tabela.
          if (x >= Math.ceil(edge / 16) * 16 + 1) assert.ok(change <= 1, `${name}: ${x},${y} mudou ${change}`);
          else if (x >= edge + 4) assert.ok(change <= 24, `${name}: ${x},${y}, na borda, mudou ${change}`);
        }
      }
      // Longe da borda, cada linha de blocos é lisa.
      for (let x = 1; x < Math.floor(edge / 16) * 16 - 1; x++) for (let c = 0; c < 3; c++) assert.ok(Math.abs(after.data[(y * width + x) * 4 + c] - after.data[(y * width) * 4 + c]) <= 1, `${name}: ${x},${y} não é liso`);
    }
  }
});

test('JPEG aparado: o perfil de cor, o segmento Adobe e as quatro cores (CMYK) continuam', () => {
  // Quatro cores: a mesma tabela para todas, com o cabeçalho e o scan refeitos.
  const gray = encodeJpeg(noise(64, 48), { gray: true });
  const adobe = segment(0xee, 'Adobe', Uint8Array.of(0, 100, 0, 0, 0, 0, 2));
  const list = segments(gray);
  const flat = 6 * 8 * 4; // blocos: 8 por linha, 6 linhas, 4 cores, cada um só com DC zero e fim do bloco
  const sos = list.at(-1);
  const sof = segment(0xc0, Uint8Array.of(8, 0, 48, 0, 64, 4), ...[1, 2, 3, 4].map((n) => Uint8Array.of(n, 0x11, 0)));
  const scan = segment(0xda, Uint8Array.of(4), ...[1, 2, 3, 4].map((n) => Uint8Array.of(n, 0)), Uint8Array.of(0, 63, 0));
  // DC de tamanho 0 (4 bits 0000) e AC 0x00 (o primeiro código de 8 bits): 12 bits zero por bloco.
  const head = list.filter(([marker]) => ![0xc0, 0xda].includes(marker)).map(([, from, to]) => gray.subarray(from, to));
  const cmyk = join(Uint8Array.of(0xff, 0xd8), adobe, ...head, sof, scan, new Uint8Array((flat * 12) / 8), Uint8Array.of(0xff, 0xd9));
  assert.ok(sos);
  const trimmed = trimJpeg(cmyk, span(64, 48));
  assert.ok(has(trimmed, 'Adobe'));
  const frame = segments(trimmed).find(([marker]) => marker === 0xc0);
  assert.equal(trimmed[frame[1] + 9], 4);
  assert.deepEqual(cleanJpeg(trimmed), trimmed);
  assert.throws(() => trimJpeg(withSegments(gray.subarray(0, 80)), span(64, 48)));
});

// ---------- Sem perda ----------

test('Flate com sobra: a leitura para no fim dos dados, em blocos fixos, dinâmicos e sem compressão', () => {
  const samples = Uint8Array.from({ length: 70000 }, (_, i) => (i % 7 ? (i * i) >> 5 : i) & 255);
  for (const [level, data] of [[0, samples], [1, samples], [9, samples], [9, new Uint8Array(5000)], [9, samples.subarray(0, 20)]]) {
    const packed = join(deflateSync(data, { level }), 'SOBRA');
    assert.deepEqual(Buffer.from(inflateUpTo(packed, 1e6)), Buffer.from(data), `nível ${level}`);
    assert.equal(inflateUpTo(packed, 10).length, 10);
    assert.ok(inflateUpTo(packed.subarray(0, packed.length >> 1), 1e6).length < data.length);
  }
});

test('imagem na borda: paleta de 4 bits, preditor PNG, LZW e máscara de 1 bit perdem só a parte de fora', async () => {
  const width = 9;
  const height = 6;
  const index = (x, y) => (x * 3 + y * 5) % 16;
  const row4 = (y) => Uint8Array.from({ length: 5 }, (_, i) => (index(i * 2, y) << 4) | (i * 2 + 1 < width ? index(i * 2 + 1, y) : 0));
  const four = join(...Array.from({ length: height }, (_, y) => row4(y)));
  const eight = (x, y) => (x * 20 + y * 7) & 255;
  const up = join(...Array.from({ length: height }, (_, y) => Uint8Array.from({ length: width + 1 }, (__, i) => (i === 0 ? 2 : (eight(i - 1, y) - (y ? eight(i - 1, y - 1) : 0)) & 255))));
  const one = Uint8Array.from({ length: height * 2 }, (_, i) => (i % 2 ? 0x80 : 0xa5 ^ i));
  const cases = {
    'paleta de 4 bits': [four, `/ColorSpace [/Indexed /DeviceGray 15 <${'00112233445566778899aabbccddeeff'}>] /BitsPerComponent 4`, 4, (x, y) => index(x, y)],
    'preditor PNG': [deflateSync(up), '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Columns 9 >>', 8, eight],
    'máscara de 1 bit': [one, '/ImageMask true', 1, (x, y) => (one[y * 2 + (x >> 3)] >> (7 - (x & 7))) & 1],
  };
  for (const [name, [data, keys, bits, value]] of Object.entries(cases)) {
    // À vista, da metade para a direita: os pontos de 4 em diante.
    const { out, clean, why } = await cleaned(data, keys, { size: [width, height], crop: '/CropBox [51 0 100 100]' });
    assert.ok(clean, `${name}: ${why}`);
    const got = inflateSync(out.data);
    const line = Math.ceil((width * bits) / 8);
    assert.equal(got.length, line * height, name);
    const pixel = (x, y) => (bits === 8 ? got[y * line + x] : (got[y * line + ((x * bits) >> 3)] >> (8 - bits - ((x * bits) & 7))) & ((1 << bits) - 1));
    for (let y = 0; y < height; y++) {
      for (let x = 4; x < width; x++) assert.equal(pixel(x, y), value(x, y), `${name}: ${x},${y} à vista`);
      for (let x = 0; x < 4; x++) assert.equal(pixel(x, y), pixel(4, y), `${name}: ${x},${y} de fora`);
    }
  }
});

test('imagem girada na borda: a parte à vista é um triângulo, e o resto some', async () => {
  const data = Uint8Array.from({ length: 100 * 100 }, (_, i) => (i * 31) & 255);
  // Girada em 45 graus, com o canto de baixo fora da página.
  const { out, clean } = await cleaned(data, '/ColorSpace /DeviceGray /BitsPerComponent 8', { size: [100, 100], cm: '60 60 -60 60 50 -60' });
  assert.ok(clean);
  const got = inflateSync(out.data);
  assert.equal(got[5 * 100 + 95], data[5 * 100 + 95], 'o alto continua');
  let same = 0;
  for (let y = 60; y < 100; y++) for (let x = 0; x < 100 - y; x++) same += got[y * 100 + x] === data[y * 100 + x];
  assert.ok(same < 60, `sobraram ${same} pontos do canto de fora`);
});

// ---------- A tira que só encosta na borda pintada ----------

// Como o Chrome grava um fundo repetido: uma imagem esticada que só encosta na borda da caixa pintada, num padrão maior do que
// a folha (150 de largura numa folha de 100). axis: a borda em que ela encosta, a de cima da imagem ('y') ou a da direita ('x').
const strip = (data, keys, size, axis = 'y') => cleaned(data, keys, { size, objects: {
  3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /Pattern << /P 6 0 R >> >> /Contents 4 0 R >>',
  4: { data: axis === 'y' ? '/Pattern cs /P scn 0 60 100 40 re f' : '/Pattern cs /P scn 60 0 40 100 re f' },
  6: { dict: `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 ${axis === 'y' ? '150 100] /XStep 152 /YStep 102' : '100 150] /XStep 102 /YStep 152'} /Resources << /XObject << /I 5 0 R >> >>`,
    data: axis === 'y' ? '1 0 0 rg 0 60 150 40 re f q 150 0 0 20 0 40 cm /I Do Q' : '1 0 0 rg 60 0 40 150 re f q 20 0 0 150 40 0 cm /I Do Q' },
} });
const GRAY8 = '/ColorSpace /DeviceGray /BitsPerComponent 8';

test('tira de 1 ponto encostada na borda pintada, num padrão que passa da folha: continua com a cor dela', async () => {
  const data = Uint8Array.from({ length: 9 }, (_, x) => 90 + x * 10);
  const { out, clean, why, same } = await strip(data, GRAY8, [9, 1]);
  assert.ok(clean && !same, why);
  // À vista, 6 dos 9 pontos; os outros três repetem o último deles.
  assert.deepEqual([...inflateSync(out.data)], [90, 100, 110, 120, 130, 140, 140, 140, 140]);
});

test('tira de 1 ponto encostada na borda pintada, em JPEG: continua com a cor dela', async () => {
  const plain = { width: 48, height: 1, data: new Uint8ClampedArray(48 * 4).fill(200) };
  const jpeg = await strip(encodeJpeg(plain), '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode', [48, 1]);
  assert.ok(jpeg.clean && !jpeg.same, jpeg.why);
  const after = await decodeJpeg(jpeg.out.data);
  for (let x = 0; x < 32; x++) assert.ok(Math.abs(after.data[x * 4] - 200) <= 3, `JPEG: ${x} ficou ${after.data[x * 4]}`);
});

const GRID = { width: 9, height: 8, value: (x, y) => 20 + y * 25 + x };
GRID.data = Uint8Array.from({ length: 72 }, (_, i) => GRID.value(i % 9, Math.floor(i / 9)));

test('imagem à vista só numa tira fina: vai a linha em que ela está, e nenhuma outra', async () => {
  const { width, height, value, data } = GRID;
  const row = inflateSync((await strip(data, GRAY8, [width, height])).out.data);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) assert.equal(row[y * width + x], value(Math.min(x, 5), 0), `linha: ${x},${y}`);
});

test('imagem à vista só numa tira fina de lado: vai a coluna em que ela está, e nenhuma outra', async () => {
  const { width, height, value, data } = GRID;
  const column = inflateSync((await strip(data, GRAY8, [width, height], 'x')).out.data);
  // De baixo para cima, dois terços à vista: as linhas de 2 em diante. As de cima repetem a primeira delas.
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) assert.equal(column[y * width + x], value(width - 1, Math.max(y, 2)), `coluna: ${x},${y}`);
});

test('JPEG à vista só numa tira fina: vai a linha em que ela está, e nenhuma outra', async () => {
  // A linha de quadradinhos em que a tira está fica, refeita só com a linha à vista; as outras não têm nada.
  const picture = noise(48, 48);
  const { out, clean, why } = await strip(encodeJpeg(picture), '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode', [48, 48]);
  assert.ok(clean, why);
  const [before, after] = [await decodeJpeg(encodeJpeg(picture)), await decodeJpeg(out.data)];
  const gap = (y, x) => Math.abs(after.data[(y * 48 + x) * 4] - before.data[x * 4]);
  for (let x = 0; x < 30; x++) for (let y = 0; y < 48; y++) assert.ok(gap(y, x) <= 40, `JPEG: ${x},${y} não segue a linha à vista (${gap(y, x)})`);
});

test('imagem que não dá para limpar: a página sai como imagem, e a conferência do arquivo pronto acusa a que sobrar', async () => {
  const { doc, clean } = await cleaned(join('isto não é um JPEG'), '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode');
  assert.equal(clean, false);
  assert.deepEqual([...doc.unreadable], [0]);
  const { doc: other } = await cleaned(join(encodeJpeg(noise(16, 16)), 'SOBRA'), '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode', { size: [16, 16] });
  assert.equal((await dirtyImages(other, [0])).length, 1);
});

test('imagem embutida com paleta de nome curto (/I): é limpa, e a página é copiada', async () => {
  const page = (data) => makeRawPdf({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 600 800] >>', 3: '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
    4: { data: `q 90 0 0 90 100 100 cm BI /W 8 /H 2 /CS [/I /RGB 1 <FF00000000FF>] /BPC 1 /I true ID ${data} EI Q` } }).bytes;
  const doc = await openPdf(page('ab'));
  assert.equal(doc.unreadable.size, 0);
});
