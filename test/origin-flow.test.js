// O que o PDF de origem não mostra, do arquivo aberto ao entregue, pelo próprio app.js (#59): PDFs que outro programa
// separou e o app junta, "Copiar texto", o aviso do texto que não aparece e o "Sem metadados".
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';
import { stopRenderer } from './helpers/pdfjs.js';
import { makeRawPdf } from './helpers/pdf.js';
import { everything } from './helpers/everything.js';
import { encodeJpeg, exif, withSegments } from './helpers/jpeg.js';
import EN from '../web/js/i18n-en.js';

const NOTE = 'Este PDF tem texto que não aparece na tela, comum em documento escaneado com OCR. Ele continua no arquivo novo.';
let app;
let deps; // o que o app entrega à tela cheia
let pending = null; // o que o resultado pode dizer
before(async () => {
  app = await startApp({ swap: {
    'viewer.js': (real) => ({ setupViewer: (given) => { deps = given; return real.setupViewer(given); } }),
    'pending-notes.js': (real) => ({ pendingNotes: (...args) => (pending = real.pendingNotes(...args)) }),
  } });
});
after(stopRenderer);
beforeEach(async () => {
  for (let i = 0; i < 2 && deps.step(null, 1); i++) await app.find('#clear').fire('click'); // o segundo toque confirma
});

const said = () => app.find('#status').textContent;
async function until(done, what) {
  for (let i = 0; i < 800 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 25); });
  assert.ok(done(), `${what}: ${said()}`);
}
async function open(...files) {
  app.find('#status').textContent = '';
  const input = app.find('#file-input');
  input.files = files.map((bytes, i) => new File([bytes], `${i}.pdf`, { type: 'application/pdf' }));
  await input.fire('change');
  await until(() => /adicionada/.test(said()), 'abrir');
  return files.map((_, i) => deps.step(null, i + 1).page);
}
async function generate(choice = {}) {
  for (const [selector, value] of Object.entries({ '#output-mode': 'single', '#ranges': '', '#quality': 'light', '#pdf-compress': 'none', '#page-size': 'fit', '#margin': 'none', ...choice })) app.find(selector).value = value;
  app.files.length = 0;
  app.find('#status').textContent = '';
  await app.find('#generate').fire('click');
  await until(() => /PDFs? prontos?|não foi gerado|deu errado|Não deu/.test(said()), 'gerar');
  assert.equal(app.files.length, 1, said());
  return everything(new Uint8Array(await app.files[0].arrayBuffer()));
}

const pageWith = (content, more = '', objects = {}, catalog = '') => makeRawPdf({
  1: `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`, 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F1 9 0 R >> /XObject << /I 5 0 R >> /Properties << /C1 6 0 R >> >> ${more} >>`,
  4: { data: content }, 5: { dict: '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8', data: 'x' }, 6: '<< /Type /OCG /Name (C) >>',
  9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', ...objects,
}).bytes;
const line = (text, x, y, more = '') => `BT ${more} /F1 12 Tf ${x} ${y} Td (${text}) Tj ET\n`;

test('folha que outro programa separou em dois arquivos, juntados no app: o tarjado num não vai pelo outro', async () => {
  const sheet = `${line('METADE-ESQUERDA', 50, 400)}${line('METADE-DIREITA', 350, 400)}`;
  const files = ['/CropBox [0 0 300 800]', '/CropBox [300 0 600 800]'].map((crop) => pageWith(sheet, crop));
  for (const bytes of files) assert.match(await everything(bytes), /METADE-ESQUERDA[^]*METADE-DIREITA/);
  const [left] = await open(...files);
  const both = await generate();
  assert.equal(both.match(/METADE-ESQUERDA/g).length, 1);
  assert.equal(both.match(/METADE-DIREITA/g).length, 1);
  await deps.saveRedactions(left, [{ x0: 0.1, y0: 0.4, x1: 0.9, y1: 0.6 }]);
  const redacted = await generate();
  assert.ok(!redacted.includes('METADE-ESQUERDA'));
  assert.ok(redacted.includes('METADE-DIREITA'));
  const alone = await generate({ '#output-mode': 'ranges', '#ranges': '2' });
  assert.ok(!alone.includes('METADE-ESQUERDA') && alone.includes('METADE-DIREITA'));
});

test('"Copiar texto" devolve só o que vai para o PDF novo: nem camada oculta nem fora da área visível', async () => {
  const content = `/OC /C1 BDC ${line('CAMADA-OCULTA', 150, 300)}EMC ${line('FORA-DA-AREA', 110, 50)}${line('TEXTO-QUE-FICA', 150, 400)}`;
  const layers = '/OCProperties << /OCGs [6 0 R] /D << /OFF [6 0 R] >> >>';
  const copy = (page) => deps.copyText(page, { signal: new AbortController().signal, progress() {} });
  for (const [name, crop, hidden] of [['as duas', '/CropBox [100 100 500 700]', layers], ['só fora', '/CropBox [100 100 500 700]', ''], ['só camada', '', layers]]) {
    for (let i = 0; i < 2 && deps.step(null, 1); i++) await app.find('#clear').fire('click');
    const [page] = await open(pageWith(content, crop, {}, hidden));
    const copied = await copy(page);
    assert.match(copied, /TEXTO-QUE-FICA/, name);
    assert.equal(copied.includes('CAMADA-OCULTA'), !hidden, name);
    assert.equal(copied.includes('FORA-DA-AREA'), !crop, name);
    const file = await generate();
    for (const word of ['CAMADA-OCULTA', 'FORA-DA-AREA', 'TEXTO-QUE-FICA']) assert.equal(file.includes(word), copied.includes(word), `${name}: ${word}`);
  }
});

test('texto que não aparece: o resultado avisa, e a página à vista não ganha aviso', async () => {
  const [page] = await open(pageWith(line('OCR-DE-OUTRO', 100, 400, '3 Tr')));
  assert.ok((await generate()).includes('OCR-DE-OUTRO'));
  assert.ok(said().includes(NOTE));
  assert.ok(app.find('#result-notes').textContent.includes(NOTE));
  assert.equal(EN[NOTE], "This PDF has text that isn't visible on screen, common in scanned documents with OCR. It stays in the new file.");
  // Com tarja, a página sai como imagem: não há texto escondido no arquivo.
  await deps.saveRedactions(page, [{ x0: 0.1, y0: 0.4, x1: 0.9, y1: 0.6 }]);
  assert.ok(!(await generate()).includes('OCR-DE-OUTRO'));
  assert.ok(!said().includes(NOTE));
  for (let i = 0; i < 2 && deps.step(null, 1); i++) await app.find('#clear').fire('click');
  await open(pageWith(line('A-VISTA', 100, 400)));
  await generate();
  assert.ok(!said().includes(NOTE));
});

test('foto de dentro do PDF: sai sem metadados, e só então o resultado diz "Sem metadados"', async () => {
  const picture = { width: 16, height: 16, data: new Uint8ClampedArray(1024).fill(128) };
  const photo = withSegments(encodeJpeg(picture), exif({ make: 'APARELHO', gps: 'LOCAL', date: 'DATA', thumbnail: 'MINIATURA' }));
  const file = pageWith('q 200 0 0 200 100 300 cm /I Do Q', '', { 5: { dict: '/Type /XObject /Subtype /Image /Width 16 /Height 16 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode', data: photo } });
  assert.match(await everything(file), /APARELHO/);
  await open(file);
  const text = await generate();
  for (const word of ['APARELHO', 'LOCAL', 'MINIATURA']) assert.ok(!text.includes(word), word);
  assert.ok(text.includes('DCTDecode'), 'a foto vai como JPEG, sem ser recomprimida');
  assert.equal(pending.metadata, true);
});

test('camada que não dá para separar: a página sai como imagem, com o aviso, e o texto dela não é lido do arquivo', async () => {
  const content = `${line('TEXTO-QUE-FICA', 150, 500)}BT /F1 12 Tf 150 400 Td /OC /C1 BDC (CAMADA-OCULTA) Tj EMC ( continua) Tj ET`;
  const bytes = pageWith(content, '', {}, '/OCProperties << /OCGs [6 0 R] /D << /OFF [6 0 R] >> >>');
  assert.match(await everything(bytes), /CAMADA-OCULTA/);
  const [page] = await open(bytes);
  const file = await generate();
  assert.ok(!file.includes('CAMADA-OCULTA') && !file.includes('TEXTO-QUE-FICA'), 'só a imagem');
  assert.match(file, /DCTDecode/);
  assert.match(app.find('#result-notes').textContent, /saiu como imagem/);
  const { pdfPageTextItems } = await import('../web/js/pdf-open.js');
  assert.deepEqual((await pdfPageTextItems(page.doc, 0)).items, []);
});
