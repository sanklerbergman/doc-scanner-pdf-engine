// Do PDF aberto ao arquivo entregue, pelo próprio app.js: a página que divide um objeto com a que ficou de fora sai como
// imagem, e o arquivo que a conferência recusa não é entregue.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openPdf, PdfStream } from '../web/js/pdf-reader.js';
import { startApp } from './helpers/app.js';
import { stopRenderer } from './helpers/pdfjs.js';
import { makeRawPdf } from './helpers/pdf.js';

let app;
let blind = false; // a escolha das páginas erra: não manda nenhuma sair como imagem
before(async () => {
  app = await startApp({ swap: { 'pdf-view.js': (real) => ({ pagesToDraw: async (...args) => (blind ? new Set() : real.pagesToDraw(...args)) }) } });
  const page = (content) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 60 80] /Contents ${content} 0 R /Resources << /XObject << /Im 8 0 R >> >> >>`;
  const { bytes } = makeRawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>', 3: page(5), 4: page(6),
    5: { data: 'q 40 0 0 60 10 -30 cm /Im Do Q' }, 6: { data: 'q 40 0 0 60 10 50 cm /Im Do Q' }, // no pé de uma e no alto da outra
    8: { dict: '/Type /XObject /Subtype /Image /Width 40 /Height 30 /ColorSpace /DeviceRGB /BitsPerComponent 8', data: Buffer.from('DIVIDIDA'.repeat(450)) },
  });
  const input = app.find('#file-input');
  input.files = [new File([bytes], 'folhas.pdf', { type: 'application/pdf' })];
  await input.fire('change');
  await until(() => /2 páginas adicionadas/.test(said()));
});
after(stopRenderer);

const said = () => app.find('#status').textContent;
async function until(done) {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 25); });
  assert.ok(done(), said());
}

/** Toca em Gerar PDF e espera o fim: os arquivos entregues. */
async function generate(ranges, choice = {}) {
  for (const [selector, value] of Object.entries({ '#output-mode': ranges ? 'ranges' : 'one', '#ranges': ranges, '#quality': 'light', '#pdf-compress': 'none', '#page-size': 'fit', '#margin': 'none', ...choice })) app.find(selector).value = value;
  app.files.length = 0;
  app.find('#status').textContent = '';
  await app.find('#generate').fire('click');
  await until(() => /PDF pronto|não foi gerado|deu errado/.test(said()));
  return Promise.all(app.files.map(async (file) => {
    const doc = await openPdf(new Uint8Array(await file.arrayBuffer()));
    const streams = [...doc.entries.keys()].map((num) => doc.object(num)).filter((value) => value instanceof PdfStream);
    return { pages: doc.pages.length, whole: streams.some(({ data }) => Buffer.from(data).includes('DIVIDIDA')), photo: streams.some(({ dict }) => dict.get('Filter')?.value === 'DCTDecode') };
  }));
}

test('página que divide uma imagem com a que ficou de fora: sai como imagem', async () => {
  blind = false;
  assert.deepEqual(await generate('2'), [{ pages: 1, whole: false, photo: true }]);
  assert.match(said(), /A página 2, de PDF, saiu como imagem/);
});

test('com as duas páginas no arquivo, as duas são copiadas', async () => {
  blind = false;
  // Cada uma leva a imagem só com a parte que mostra (#59): a inteira não está no arquivo.
  assert.deepEqual(await generate(''), [{ pages: 2, whole: false, photo: false }]);
});

test('se a escolha errar, a conferência recusa, e nenhum arquivo é entregue', async () => {
  blind = true;
  assert.deepEqual(await generate('2'), []);
  assert.match(said(), /o PDF não foi gerado/);
});
