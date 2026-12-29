// Página de PDF com um fundo repetido, como o que o navegador grava ao salvar uma página da web: com tarja, nada do que está
// sob ela vai no arquivo, e o aviso da página de PDF continua no Tarjar e no resultado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deps, open, scan, generate, contents, copied, said, state, box, nextOrder, SECRET, OPEN } from './helpers/cover-flow.js';
import { encodeJpeg } from './helpers/jpeg.js';
import { makeRawPdf } from './helpers/pdf.js';
import { redactNote } from '../web/js/pending-notes.js';

const WARNING = /não compartilhe este PDF se ele tinha um dado que ninguém pode ver/;
const SEAL = /Tarjas conferidas/;
const BAR = () => ({ ...box(34, 78, 170, 108), color: 'black', order: nextOrder() });

/** Uma folha de 300 x 400 com o fundo em JPEG, repetido como padrão. */
function backgroundPdf() {
  const sheet = scan();
  const image = encodeJpeg(sheet);
  return makeRawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 4 0 R /Resources << /Pattern << /P 5 0 R >> >> >>`,
    4: { data: '/Pattern cs /P scn 0 0 300 400 re f' },
    5: { dict: '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 300 400] /XStep 302 /YStep 402 /Resources << /XObject << /I 6 0 R >> >>', data: 'q 300 0 0 400 0 0 cm /I Do Q' },
    6: { dict: `/Type /XObject /Subtype /Image /Width ${sheet.width} /Height ${sheet.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, data: image },
  }).bytes;
}
const openBackground = () => open('fundo', 1, new File([backgroundPdf()], 'fundo.pdf', { type: 'application/pdf' }));

test('página de PDF com fundo repetido: o que está sob a tarja não vai em nenhuma parte do arquivo', async () => {
  const page = await openBackground();
  const before = await contents(await generate());
  assert.ok(before.red > 100 && before.has('PatternType'), 'sem a tarja, o fundo vai inteiro');

  await deps.saveRedactions(page, [BAR()]);
  const text = await copied(page);
  assert.ok(!text.includes(SECRET) && text.includes(OPEN), text);
  const file = await contents(await generate());
  assert.equal(file.red, 0, 'em nenhuma imagem do arquivo');
  assert.equal(file.images, file.pictures.length, 'toda imagem do arquivo foi lida');
  assert.ok(!file.has('PatternType'), 'nem o fundo repetido');
  for (const picture of file.pictures) assert.ok(picture.data.some((v, i) => i % 4 === 0 && v < 90 && i > picture.data.length * 0.7), 'o resto da página continua');
});

for (const [name, start] of [['só com texto', () => open('pdf')], ['com fundo repetido', openBackground]]) {
  test(`página de PDF ${name}, com tarja: o aviso continua no Tarjar e no resultado, sem o selo`, async () => {
    const page = await start();
    assert.match(redactNote(page), /não compartilhe um PDF com dado escondido/);
    await deps.saveRedactions(page, [BAR()]);
    assert.match(redactNote(page), /não compartilhe um PDF com dado escondido/);
    await generate();
    assert.match(said(), WARNING);
    assert.doesNotMatch(said(), SEAL);
    if (name === 'só com texto') assert.ok(state.listed.length && state.listed.every((n) => n === 0), `sem imagem na página: ${state.listed}`);
  });
}
