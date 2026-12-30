// "Procurar dados para tarjar" no texto lido por OCR (#107): o endereço sem o "@" e a dica de conferir, do arquivo aberto à
// tarja, em português e em inglês (um arquivo de teste por idioma: find-ocr-*.test.js). Os dados são fictícios.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import '../../web/js/i18n.js'; // escolhe o idioma antes de o startApp trocar o document
import { startApp } from './app.js';
import { stopRenderer } from './pdfjs.js';
import { makeRawPdf } from './pdf.js';
import { makeDocx, p } from './docx.js';
import { blankPage, jpegOf } from './canvas.js';

const TEXTS = {
  pt: {
    hint: 'Em foto e página digitalizada, a leitura pode falhar. Confira se sobrou algum dado à vista antes de compartilhar.',
    none: 'Não achei CPF, CNPJ, e-mail, telefone, CEP nem cartão no texto das páginas.', email: 'E-mail', site: 'E-mail ou site', items: (n) => new RegExp(`^${n} dados? em 1 página\\.`),
  },
  en: {
    hint: 'In photos and scanned pages, reading can fail. Check for any data still in view before sharing.',
    none: 'No CPF, CNPJ, email, phone, CEP or card number found in the text of the pages.', email: 'Email', site: 'Email or website', items: (n) => new RegExp(`^${n} items? on 1 page\\.`),
  },
};
const HELV = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
const pdf = (content) => new File([makeRawPdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 5 0 R /Resources << /Font << /F 4 0 R >> /XObject << /K 6 0 R >> >> >>',
  4: HELV, 5: { data: content }, 6: { dict: '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8', data: new Uint8Array(3) },
}).bytes], 'a.pdf', { type: 'application/pdf' });
const FILES = {
  foto: () => new File([jpegOf(blankPage({ width: 300, height: 400 }, 1).canvas)], 'f.jpg', { type: 'image/jpeg' }),
  'página digitalizada': () => pdf('q 200 0 0 20 40 300 cm /K Do Q'),
};
const line = (text) => pdf(`BT /F 12 Tf 20 300 Td (${text}) Tj ET`);
// Uma palavra lida: de x0 a x1, em milésimos da largura.
const word = (text, x0, x1, last = false) => ({ text, x0: x0 / 1000, x1: x1 / 1000, y0: 0.1, y1: 0.12, baseline: 0.116, size: 0.02, last, confidence: 90, angle: 0 });

/** @param {'pt' | 'en'} lang */
export function findOcrCases(lang) {
  const text = TEXTS[lang];
  let app;
  let deps;
  let words = [];
  const rows = []; // o que a janela lista
  before(async () => {
    app = await startApp({ swap: {
      'viewer.js': (real) => ({ setupViewer: (given) => { deps = given; return real.setupViewer(given); } }),
      'ocr.js': () => ({ startOcr: async () => ({ workers: 1, recognize: async () => words, cancel() {}, terminate() {} }), preloadOcr() {}, lowConfidence: () => false }),
    } });
    const create = document.createElement;
    document.createElement = (tag) => { const made = create(tag); if (tag === 'span') rows.push(made); return made; };
  });
  after(stopRenderer);
  const said = () => app.find('#status').textContent;
  const until = async (pattern) => {
    for (let i = 0; i < 800 && !pattern.test(said()); i++) await new Promise((resolve) => { setTimeout(resolve, 10); });
    assert.match(said(), pattern);
  };
  // Abre o arquivo e procura: a dica, o resumo e as linhas da janela, e as tarjas de quem aceita tudo.
  async function search(file, read = []) {
    words = read;
    for (let i = 0; i < 2 && deps.step(null, 1); i++) await app.find('#clear').fire('click'); // o segundo toque confirma
    for (const [id, value] of Object.entries({ '#filter-all': 'original', '#page-size': 'fit', '#margin': 'none', '#quality': 'light', '#pdf-compress': 'none', '#output-mode': 'single' })) app.find(id).value = value;
    app.find('#status').textContent = '';
    const input = app.find('#file-input');
    input.files = [file];
    await input.fire('change');
    await until(/adicionada|added/);
    const { page } = deps.step(null, 1);
    for (const id of ['#status', '#find-summary', '#find-hint']) app.find(id).textContent = '';
    app.find('#find-hint').hidden = true;
    rows.length = 0;
    await app.find('#find-data').fire('click');
    await until(/encontrado|Não achei| found/);
    const seen = { said: said(), summary: app.find('#find-summary').textContent, hint: app.find('#find-hint').hidden ? null : app.find('#find-hint').textContent,
      list: rows.map((row) => String(row.textContent)).filter((row) => /: ./.test(row)) };
    app.find('#find-list').querySelector = () => ({ checked: true });
    await app.find('#find-apply').fire('click');
    return { ...seen, marks: page.redactions ?? [] };
  }

  for (const [kind, make] of Object.entries(FILES)) {
    test(`${lang}, ${kind}: o endereço sem o "@" é sugerido, o site não, e a janela mostra a dica`, async () => {
      const seen = await search(make(), [word('E-mail:', 50, 130), word('amarildoGexemplo.com', 150, 400, true)]);
      assert.deepEqual(seen.list, [`${text.site}: amarildoGexemplo.com`]);
      assert.match(seen.summary, text.items(1));
      assert.equal(seen.hint, text.hint);
      assert.equal(seen.marks.length, 1);
      assert.ok(seen.marks[0].x0 > 0.13 && seen.marks[0].x0 <= 0.15 && seen.marks[0].x1 >= 0.4, JSON.stringify(seen.marks));
      const whole = await search(make(), [word('amarildo@exemplo.com', 150, 400, true)]);
      assert.deepEqual(whole.list, [`${text.email}: amarildo@exemplo.com`]);
      assert.equal(whole.hint, text.hint);
    });
    test(`${lang}, ${kind}: sem nenhum dado, a dica vai junto do aviso`, async () => {
      const seen = await search(make(), [word('www.exemplo.com.br', 50, 300), word('nota.pdf', 330, 400, true)]);
      assert.equal(seen.said, `${text.none} ${text.hint}`);
      assert.deepEqual(seen.marks, []);
    });
  }
  test(`${lang}, PDF com texto próprio e Word: só o e-mail com "@", e nenhuma dica`, async () => {
    const word1 = (str) => new File([makeDocx({ body: p(str) })], 'w.docx');
    for (const make of [line, word1]) {
      const seen = await search(make('amarildoGexemplo.com e maria@exemplo.com'));
      assert.deepEqual(seen.list, [`${text.email}: maria@exemplo.com`]);
      assert.equal(seen.hint, null);
      assert.equal((await search(make('amarildoGexemplo.com'))).said, text.none);
    }
  });
}
