// Imagem de uma página de PDF que não dá para desenhar (#68): o PDF.js só registra no console e desenha o resto; o app
// precisa saber, para não gerar uma folha em branco no lugar do documento.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startRenderer, stopRenderer } from './helpers/pdfjs.js';
import { makeRawPdf } from './helpers/pdf.js';
import { requireDrawn } from '../web/js/drawn-page.js';
import EN from '../web/js/i18n-en.js';

const file = (path) => new Uint8Array(readFileSync(new URL(`fixtures/${path}`, import.meta.url)));
const GRAY = '/ColorSpace /DeviceGray /BitsPerComponent 1';

let render;
before(async () => { render = (await startRenderer()).renderPdfPage; });
after(stopRenderer);

// Um PDF com as páginas dadas, cada uma com as imagens que ela desenha; images: nome → {dict, data}.
function pdfWith(images, pages = [Object.keys(images)], text = '') {
  const names = Object.keys(images);
  const objects = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 3: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>' };
  names.forEach((name, i) => { objects[4 + i] = { dict: `/Type /XObject /Subtype /Image /Width 140 /Height 200 ${images[name].dict}`, data: images[name].data }; });
  const first = 4 + names.length;
  pages.forEach((shown, i) => {
    objects[first + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 140 200] /Contents ${first + i * 2 + 1} 0 R /Resources << /Font << /F1 3 0 R >> /XObject << ${shown.map((name) => `/${name} ${4 + names.indexOf(name)} 0 R`).join(' ')} >> >> >>`;
    objects[first + i * 2 + 1] = { data: `${shown.map((name) => `q 140 0 0 200 0 0 cm /${name} Do Q`).join('\n')}\n${text}` };
  });
  objects[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${first + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  return makeRawPdf(objects).bytes;
}

const draw = (bytes, index = 0, key = {}) => render(key, bytes, index, { maxSide: 200 });
const JPEG = { dict: '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode', data: file('rgb-40x30.jpg') };
const BROKEN = { ...JPEG, data: file('rgb-40x30.jpg').slice(0, 40) };

test('imagem estragada: o desenho diz que falta uma imagem', async () => {
  assert.equal((await draw(pdfWith({ Im0: BROKEN }))).missing, true);
  assert.equal((await draw(pdfWith({ Im0: JPEG, Im1: BROKEN }))).missing, true, 'com outra imagem boa na mesma página');
});

test('máscara estragada e imagem estragada dentro do conteúdo da página: também', async () => {
  assert.equal((await draw(pdfWith({ Im0: { dict: '/ImageMask true /BitsPerComponent 1 /Filter /DCTDecode', data: BROKEN.data } }))).missing, true, 'máscara');
  const inline = (data) => ['q 100 0 0 100 0 0 cm BI /W 40 /H 30 /CS /RGB /BPC 8 /F [/AHx /DCT] ID ', Buffer.from(data).toString('hex'), '> EI Q'].join('');
  assert.equal((await draw(pdfWith({}, [[]], inline(JPEG.data)))).missing, false, 'dentro do conteúdo, boa');
  assert.equal((await draw(pdfWith({}, [[]], inline(BROKEN.data)))).missing, true, 'dentro do conteúdo, estragada');
});

test('página inteira, sem imagem e folha em branco: não falta nada', async () => {
  assert.equal((await draw(pdfWith({ Im0: JPEG }))).missing, false);
  assert.equal((await draw(pdfWith({}, [[]]))).missing, false, 'folha em branco');
  assert.equal((await draw(pdfWith({ Im0: { dict: GRAY, data: new Uint8Array(18 * 200).fill(255) } }))).missing, false, 'escaneada em branco');
});

test('imagem estragada usada em várias páginas: só conta nas que a usam', async () => {
  const bytes = pdfWith({ Im0: BROKEN, Im1: JPEG }, [['Im0'], ['Im0'], ['Im0'], ['Im1'], ['Im0', 'Im1']]);
  const key = {};
  const seen = [];
  for (const index of [0, 1, 2, 3, 4, 3, 0]) seen.push((await draw(bytes, index, key)).missing);
  assert.deepEqual(seen, [true, true, true, false, true, false, true]);
});

test('duas páginas desenhadas ao mesmo tempo: o aviso fica na página certa', async () => {
  const bytes = pdfWith({ Im0: { dict: `${GRAY} /Filter /JBIG2Decode`, data: new Uint8Array(30) }, Im1: JPEG }, [['Im1'], ['Im0'], ['Im1']]);
  const key = {};
  const drawn = await Promise.all([0, 1, 2].map((index) => draw(bytes, index, key)));
  assert.deepEqual(drawn.map(({ missing }) => missing), [false, true, false]);
});

const FORMATS = {
  'JBIG2': ['/Filter /JBIG2Decode', 'folha.jbig2'],
  'CCITT grupo 4': ['/Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 140 /Rows 200 >>', 'folha.g4'],
  'JPEG 2000': ['/Filter /JPXDecode', 'folha.jp2'],
};

for (const [name, [filter, path]] of Object.entries(FORMATS)) {
  test(`${name} estragado: falta a imagem, também quando ela é máscara`, async () => {
    const data = file(`imagens/${path}`).slice(0, 12).fill(0);
    assert.equal((await draw(pdfWith({ Im0: { dict: `${GRAY} ${filter}`, data } }))).missing, true, 'imagem');
    assert.equal((await draw(pdfWith({ Im0: { dict: `/ImageMask true /BitsPerComponent 1 ${filter}`, data } }))).missing, true, 'máscara');
  });
  test(`${name}: sem decodificador, falta a imagem`, async () => {
    const data = file(`imagens/${path}`);
    assert.equal((await draw(pdfWith({ Im0: { dict: `${GRAY} ${filter}`, data } }))).missing, true, 'imagem');
    assert.equal((await draw(pdfWith({ Im0: { dict: `/ImageMask true /BitsPerComponent 1 ${filter}`, data } }))).missing, true, 'máscara');
  });
}

test('a página que sai como imagem só vai para o PDF inteira, e a mensagem diz qual é ela', () => {
  const where = { n: 3, name: 'contrato.pdf' };
  assert.doesNotThrow(() => requireDrawn({ real: true, missing: false }, where, true));
  const message = 'Não deu para desenhar uma imagem da página 3 (do PDF contrato.pdf). O PDF não foi gerado, para ela não sair em branco. Tire essa página e gere de novo.';
  for (const redacted of [true, false]) {
    assert.throws(() => requireDrawn({ real: true, missing: true }, where, redacted), { name: 'RedactionError', message });
    assert.throws(() => requireDrawn({ real: false, missing: false }, where, redacted), { name: 'RedactionError', message: /Não deu para desenhar a página 3/ });
  }
  const key = message.replace('3', '{n}').replace('contrato.pdf', '{name}');
  assert.equal(EN[key], "Couldn't draw an image on page {n} (from {name}). The PDF wasn't created, so the image wouldn't come out blank. Remove that page and try again.");
});
