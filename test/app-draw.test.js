// A página de PDF com tarja, do arquivo aberto ao PDF pronto, pelo próprio app.js (#68): com uma imagem que não desenha, o
// PDF não sai; inteira, ela sai como imagem, sem nada do que estava sob a tarja. E a busca de dados segue sem essa página.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openPdf, PdfStream } from '../web/js/pdf-reader.js';
import { inflateWhole } from '../web/js/pdf-usage.js';
import { startApp } from './helpers/app.js';
import { stopRenderer } from './helpers/pdfjs.js';
import { makeRawPdf } from './helpers/pdf.js';
import { pixelsOf } from './helpers/canvas.js';

const STAMP = new Uint8Array(readFileSync(new URL('fixtures/imagens/folha.jbig2', import.meta.url)));
let app;
let deps; // o que o app entrega à tela cheia
before(async () => {
  app = await startApp({ swap: {
    'viewer.js': (real) => ({ setupViewer: (given) => { deps = given; return real.setupViewer(given); } }),
    'ocr.js': () => ({ startOcr: async () => ({ workers: 1, recognize: async () => WORDS.map((word) => ({ ...word })), cancel() {}, terminate() {} }), preloadOcr() {}, lowConfidence: () => false }),
  } });
});
after(stopRenderer);

const word = (text, y) => ({ text, x0: 0.1, y0: y, x1: 0.6, y1: y + 0.06, baseline: y + 0.05, size: 0.05, last: true });
const WORDS = [word('SEGREDO77', 0.22), word('VISIVEL55', 0.82)]; // o que o OCR lê: uma palavra sob a tarja, outra fora
const COVER = { x0: 0, y0: 0.1, x1: 1, y1: 0.6, color: 'black' };

const said = () => app.find('#status').textContent;
async function until(done) {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 25); });
  assert.ok(done(), said());
}

// Folha 1: texto e um carimbo em JBIG2 sob a tarja, e texto fora dela; folha 2: só texto.
async function open(stamp) {
  if (deps.step(null, 1)) for (let i = 0; i < 2; i++) await app.find('#clear').fire('click'); // o segundo toque confirma
  const page = (content) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Contents ${content} 0 R /Resources << /Font << /F 9 0 R >> /XObject << /Im 8 0 R >> >> >>`;
  const { bytes } = makeRawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>', 3: page(5), 4: page(6),
    5: { data: `q 70 0 0 100 100 140 cm /Im Do Q${stamp.text === false ? '' : ' BT /F 12 Tf 20 220 Td (SEGREDO77) Tj 0 -180 Td (VISIVEL55) Tj ET'}` },
    6: { data: 'BT /F 12 Tf 20 220 Td (CPF 529.982.247-25) Tj ET' },
    8: { dict: '/Type /XObject /Subtype /Image /Width 140 /Height 200 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode', data: stamp.data },
    9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  });
  app.find('#status').textContent = '';
  const input = app.find('#file-input');
  input.files = [new File([bytes], 'folhas.pdf', { type: 'application/pdf' })];
  await input.fire('change');
  await until(() => /2 páginas adicionadas/.test(said()));
  return deps.step(null, 1).page;
}
const GOOD = { data: STAMP };
const BROKEN = { data: STAMP.slice(0, 12).fill(0) };

async function generate(ocr) {
  for (const [selector, value] of Object.entries({ '#output-mode': 'single', '#quality': 'light', '#pdf-compress': 'none', '#page-size': 'fit', '#margin': 'none' })) app.find(selector).value = value;
  app.find('#ocr').checked = ocr;
  app.files.length = 0;
  app.find('#status').textContent = '';
  await app.find('#generate').fire('click');
  await until(() => /PDF pronto|não foi gerado|deu errado|Não deu/.test(said()));
  return app.files.length ? new Uint8Array(await app.files[0].arrayBuffer()) : null;
}

test('página com tarja e uma imagem que não desenha: o PDF não é gerado, e a mensagem diz qual é a página', async () => {
  const page = await open(BROKEN);
  await deps.saveRedactions(page, [COVER]);
  assert.ok(!await generate(false), 'nenhum arquivo');
  assert.match(said(), /Não deu para desenhar uma imagem da página 1 \(do PDF folhas\.pdf\)\. O PDF não foi gerado/);
  assert.ok(!await generate(true), 'nenhum arquivo, com o OCR ligado');
  assert.match(said(), /Não deu para desenhar .*página 1/);
});

for (const ocr of [false, true]) {
  test(`texto e carimbo sob a tarja${ocr ? ', com OCR' : ''}: nenhum dos dois vai para o arquivo`, async () => {
    const page = await open(GOOD);
    const whole = Buffer.from(await generate(false)).toString('latin1');
    const mark = Buffer.from(STAMP.slice(40, 80)).toString('latin1');
    assert.ok(whole.includes(mark), 'sem a tarja, o carimbo está no arquivo');
    await deps.saveRedactions(page, [COVER]);
    const bytes = await generate(ocr);
    assert.ok(bytes, said());
    const doc = await openPdf(bytes);
    let text = '';
    let picture;
    for (const num of doc.entries.keys()) {
      const value = doc.object(num);
      if (!(value instanceof PdfStream)) continue;
      const filter = value.dict.get('Filter')?.value;
      if (filter === 'DCTDecode') picture = pixelsOf(value.data);
      else text += Buffer.from(filter === 'FlateDecode' ? await inflateWhole(value.data, 1e7) : value.data).toString('latin1');
    }
    const has = (each) => text.includes(each) || text.toLowerCase().includes(Buffer.from(each).toString('hex'));
    assert.ok(!has('SEGREDO77') && !text.includes(mark) && !Buffer.from(bytes).includes(mark, 0, 'latin1'));
    assert.equal(has('VISIVEL55'), ocr, 'o que está fora volta pelo OCR');
    assert.ok(has('529.982.247-25'), 'a outra página segue como texto');
    const { width, height, data } = picture;
    for (let y = Math.ceil(height * 0.11); y < height * 0.59; y++) for (let x = 0; x < width; x++) assert.equal(data[(y * width + x) * 4], 0, `${x},${y}`);
  });
}

test('procurar dados: a página que não desenha entra na lista das não lidas, e a busca segue nas outras', async () => {
  await open({ ...BROKEN, text: false });
  app.find('#status').textContent = '';
  await app.find('#find-data').fire('click');
  await until(() => /encontrado|Não achei|Não deu/.test(said()));
  assert.match(said(), /^1 dado encontrado/);
  assert.match(app.find('#find-summary').textContent, /^1 dado em 1 página\..* Não deu para ler o texto da página 1\.$/);
});
