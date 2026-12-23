// O Editar numa página que cita um desenho que não existe no arquivo (#75): a medida do que a edição tapou (#54) e o PDF
// pronto ignoram a citação, como a prévia. O desenho que existe e não pôde ser lido continua recusado (#68).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { app, deps, open, contents, generate, said, until, opaque, SECRET, OPEN, COVER, NOTE } from './helpers/cover-flow.js';
import { keepWarnings } from './helpers/pdfjs-warnings.js';
import { makeRawPdf } from './helpers/pdf.js';

// O before do cover-flow.js, que inicia o app, ainda está em andamento quando os daqui começam.
before(async () => {
  while (!deps) await new Promise((resolve) => { setTimeout(resolve, 5); });
  keepWarnings();
});

const FONT = '/Font << /F 9 0 R >>';
const TEXT = `BT 0.86 0 0 rg /F 20 Tf 40 300 Td (${SECRET}) Tj ET BT 0 g /F 20 Tf 40 70 Td (${OPEN}) Tj ET`;
const file = ({ page = '', list = '', block = '', inner = '' }) => new File([makeRawPdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 5 0 R /Resources << ${FONT} /XObject << /Fm 6 0 R ${list} >> >> >>`,
  5: { data: `${TEXT} ${page} /Fm Do` },
  6: { dict: `/Type /XObject /Subtype /Form /BBox [0 0 300 400] /Resources << ${FONT} /XObject << ${inner} >> >>`, data: `0 g 200 20 20 20 re f ${block}` },
  7: { dict: '/Type /XObject /Subtype /Image /Width 140 /Height 200 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode', data: new Uint8Array(12) },
  9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
}).bytes], 'folha.pdf', { type: 'application/pdf' });

const ABSENT = {
  'fora da lista': { page: '/Nada Do' },
  'na lista, sem o objeto': { page: '/Nada Do', list: '/Nada 90 0 R' },
  'fora da lista, dentro de outro desenho': { block: '/Nada Do' },
  'na lista, sem o objeto, dentro de outro desenho': { block: '/Nada Do', inner: '/Nada 90 0 R' },
};
for (const [what, change] of Object.entries(ABSENT)) {
  test(`Editar, desenho que não existe (${what}): o que a edição tapa sai do PDF, e ao lado do texto a página continua copiada`, async () => {
    const page = await open('pdf', 1, file(change));
    assert.equal(await deps.saveEdits(page, [opaque(40, 180, 200, 260)]), '', 'nada tapado: a página foi vista inteira');
    const copied = await contents(await generate());
    assert.ok(copied.has(SECRET) && copied.has(OPEN));
    assert.match(await deps.saveEdits(page, COVER['imagem opaca']()), NOTE.pdf);
    const covered = await contents(await generate());
    assert.ok(!covered.has(SECRET));
    assert.equal(covered.red, 0);
  });
}

for (const [what, change] of Object.entries({ 'na página': { page: '/Ruim Do', list: '/Ruim 7 0 R' }, 'dentro de outro desenho, ao lado de um que não existe': { block: '/Ruim Do /Nada Do', inner: '/Ruim 7 0 R' } })) {
  test(`Editar, desenho estragado (${what}): o PDF é recusado com a página e o arquivo`, async () => {
    const page = await open('pdf', 1, file(change));
    await deps.saveEdits(page, COVER['imagem opaca']());
    app.files.length = 0;
    app.find('#status').textContent = '';
    await app.find('#generate').fire('click');
    await until(() => /pronto|não foi gerado|deu errado|Não deu/.test(said()), 'gerar');
    assert.equal(app.files.length, 0);
    assert.match(said(), /^Não deu para desenhar uma imagem da página 1 \(do PDF folha\.pdf\)\. O PDF não foi gerado/);
  });
}
