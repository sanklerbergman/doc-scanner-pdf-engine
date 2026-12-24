// Uma aba aberta na v5.13.7 quando o site foi atualizado: o app.js e o resto da abertura são os dela, e o que ela baixa depois
// é o de agora. PDFs com tabela de camadas têm de abrir, desenhar e gerar o PDF novo, com e sem senha (#59).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { gunzipSync } from 'node:zlib';
import { makeRawPdf } from './pdf.js';

const PASSWORD = 'senha-de-teste';
const FORMS = { 'sem senha': [], 'com senha': ['--encrypt', PASSWORD, 'dono', '256', '--'], 'só com restrição': ['--encrypt', '', 'dono', '256', '--print=none', '--modify=none', '--'] };
const old = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/aba-5.13.7.json.gz', import.meta.url))));

const line = (text, y) => `BT /F1 24 Tf 60 ${y} Td (${text}) Tj ET `;
const dark = (y) => `q 200 0 0 60 300 ${y} cm /I Do Q `; // o canvas dos testes desenha as imagens, e não as letras
const HIDDEN = `/OC /c BDC ${line('CAMADA-OCULTA', 500)}${dark(500)}EMC `;
const pdf = (content) => makeRawPdf({
  1: '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [6 0 R 7 0 R] /D << /OFF [6 0 R] >> >> >>',
  2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 600 800] >>',
  3: `<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Resources << /Font << /F1 9 0 R >> /Properties << /c 6 0 R /v 7 0 R >> /XObject << /I 10 0 R >> >> >>`,
  4: '<< /Type /Page /Parent 2 0 R /Contents 8 0 R /Resources << /Font << /F1 9 0 R >> >> >>',
  5: { data: content }, 6: '<< /Type /OCG /Name (Um) >>', 7: '<< /Type /OCG /Name (Dois) >>', 8: { data: line('SEGUNDA', 400) },
  9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  10: { dict: '/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8', data: new Uint8Array(4) },
}).bytes;
const CASES = {
  'camada oculta e camada à vista': [pdf(`${line('VISIVEL', 700)}${dark(700)}${HIDDEN}/OC /v BDC ${line('LIGADA', 300)}EMC`), ['VISIVEL', 'LIGADA'], ['CAMADA-OCULTA']],
  'um desenho que não existe no arquivo': [pdf(`${line('VISIVEL', 700)}${dark(700)}${HIDDEN}/Nada Do`), ['VISIVEL'], ['CAMADA-OCULTA']],
  'tabela de camadas, e nada oculto': [pdf(`${line('VISIVEL', 700)}${dark(700)}/OC /v BDC ${line('LIGADA', 300)}EMC`), ['VISIVEL', 'LIGADA'], []],
};
const DOUBT = pdf(`${line('VISIVEL', 700)}${dark(700)}BT /F1 24 Tf 60 500 Td /OC /c BDC (CAMADA-OCULTA) Tj EMC (DEPOIS) Tj ET`);
const shades = ({ width, height, data }) => [730, 530].map((y) => data[(Math.round(height * (1 - y / 800)) * width + Math.round(width * (400 / 600))) * 4] < 128);

/** @param {boolean} used a aba já gerou um PDF antes da atualização: o leitor e a conferência também são os dela */
export async function oldTabCases(used) {
  const has = new Set([...old.opening, ...(used ? old.used : [])]);
  const asked = new Set(); // os módulos antigos que a aba usou mesmo
  registerHooks({ load(url, context, next) {
    const name = /\/web\/js\/([\w-]+\.js)$/.exec(url)?.[1];
    if (!has.has(name)) return next(url, context);
    asked.add(name);
    return { format: 'module', source: old.sources[name], shortCircuit: true };
  } });
  // Só agora: estes também importam módulos do app, e o que já foi carregado não muda mais.
  const [{ startApp }, { stopRenderer }, { makeCanvas }, { qpdfCheck, qpdfRun }, { everything }] = await Promise.all(
    ['./app.js', './pdfjs.js', './canvas.js', './qpdf.js', './everything.js'].map((path) => import(path)));
  let app;
  let deps;
  let tools;
  before(async () => {
    app = await startApp({ swap: { 'viewer.js': (real) => ({ setupViewer: (given) => { deps = given; return real.setupViewer(given); } }) } });
    Object.getPrototypeOf(makeCanvas(1, 1).getContext('2d')).roundRect ??= () => {}; // o cartão da página sem desenho
    tools = await import('../../web/js/pdf-open.js');
  });
  after(stopRenderer);

  const said = () => app.find('#status').textContent;
  async function until(done) {
    for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 25); });
    assert.ok(done(), said());
  }
  async function open(bytes, form) {
    if (deps.step(null, 1)) for (let i = 0; i < 2; i++) await app.find('#clear').fire('click'); // o segundo toque confirma
    app.find('#status').textContent = '';
    const input = app.find('#file-input');
    input.files = [new File([bytes], 'folhas.pdf', { type: 'application/pdf' })];
    const opening = input.fire('change');
    if (form === 'com senha') {
      await until(() => /protegido por senha/.test(said()));
      app.find('#pdf-password-input').value = PASSWORD;
      await app.find('#pdf-password-open').fire('click');
    }
    await opening;
    await until(() => /adicionada|Não consegui/.test(said()));
    return deps.step(null, 1)?.page;
  }
  async function generate() {
    for (const [selector, value] of Object.entries({ '#output-mode': 'single', '#quality': 'light', '#pdf-compress': 'none', '#page-size': 'fit', '#margin': 'none' })) app.find(selector).value = value;
    app.files.length = 0;
    app.find('#status').textContent = '';
    await app.find('#generate').fire('click');
    await until(() => /PDF pronto|não foi gerado|deu errado|Não deu/.test(said()));
    assert.match(said(), /PDF pronto/);
    const bytes = new Uint8Array(await app.files[0].arrayBuffer());
    const text = await everything(bytes);
    if (!text.includes('DCTDecode')) qpdfCheck(bytes); // o JPEG dos testes não é um de verdade
    return text;
  }

  for (const [name, [bytes, kept, gone]] of Object.entries(CASES)) for (const [form, args] of Object.entries(FORMS)) {
    test(`aba da ${old.version}${used ? ' que já gerou um PDF' : ''}, ${name}, ${form}: abre, desenha, copia o texto e gera`, async (context) => {
      const file = args.length ? qpdfRun(['--stream-data=preserve', ...args], bytes)?.output : bytes;
      if (!file) return context.skip('sem o qpdf (fora do CI)');
      const page = await open(file, form);
      assert.match(said(), /2 páginas adicionadas/);
      assert.equal(page.drawn, true, 'a miniatura é a página, e não o cartão');
      for (const index of [0, 1]) {
        const { canvas, real, missing } = await tools.drawPdfPage(page.doc, { index, width: 600, height: 800 }, { maxSide: 300, number: index + 1 });
        assert.deepEqual([real, missing], [true, false]);
        assert.deepEqual(shades(canvas), [index === 0, false], 'o que está à vista, sem a camada oculta');
      }
      const copied = await deps.copyText(page, { signal: new AbortController().signal, progress() {} });
      const text = await generate();
      for (const word of kept) assert.ok(copied.includes(word) && text.includes(word), word);
      for (const word of gone) assert.ok(!text.includes(word), word);
      assert.ok(text.includes('SEGUNDA'));
      await deps.saveRedactions(page, [{ x0: 0, y0: 0, x1: 1, y1: 0.3, color: 'black' }]);
      const redacted = await generate();
      assert.ok(!redacted.includes('VISIVEL') && redacted.includes('SEGUNDA') && redacted.includes('DCTDecode'), 'com a tarja');
      for (const module of ['app.js', ...(used ? old.used : [])]) assert.ok(asked.has(module), `${module} antigo`);
      return undefined;
    });
  }
  // O leitor da 5.13.7 recusa o arquivo, como antes da atualização; o de agora faz da página uma imagem.
  for (const [form, args] of Object.entries(FORMS)) test(`aba da ${old.version}${used ? ' que já gerou um PDF' : ''}, camada que não dá para separar, ${form}`, async (context) => {
    const file = args.length ? qpdfRun(['--stream-data=preserve', ...args], DOUBT)?.output : DOUBT;
    if (!file) return context.skip('sem o qpdf (fora do CI)');
    const page = await open(file, form);
    if (used) {
      assert.match(said(), /Não consegui abrir folhas\.pdf\. Este PDF tem camadas ocultas que o app não consegue separar/);
      return undefined;
    }
    assert.match(said(), /2 páginas adicionadas/);
    assert.equal(page.drawn, true);
    const text = await generate();
    assert.ok(text.includes('DCTDecode') && text.includes('SEGUNDA') && !/VISIVEL|CAMADA-OCULTA/.test(text));
    return undefined;
  });
}
