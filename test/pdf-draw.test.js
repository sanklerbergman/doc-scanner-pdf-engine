// Imagem de uma página de PDF que não dá para desenhar (#68): o PDF.js só registra no console e desenha o resto; o app
// precisa saber, para não gerar uma folha em branco no lugar do documento. E as folhas escaneadas em JBIG2, CCITT e
// JPEG 2000 saem desenhadas. test/fixtures/imagens: a mesma folha inventada de 140 x 200 em cada formato; folha.pbm é a origem.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startRenderer, stopRenderer, freezeWorkers } from './helpers/pdfjs.js';
import { jpegOf, pixelsOf } from './helpers/canvas.js';
import { makeRawPdf } from './helpers/pdf.js';
import { buildPdf } from '../web/js/pdf.js';
import { paintRedactions } from '../web/js/redact.js';
import { guarded } from '../web/js/pdfjs-decoders/guard.js';
import { pointsOf } from '../web/js/pdfjs-decoders/openjpeg_nowasm_fallback.js';
import { unread } from '../web/js/pdfjs-decoders/jbig2_nowasm_fallback.js';
import { UNLOADED } from '../web/js/pdf-warnings.js';
import { requireDrawn } from '../web/js/drawn-page.js';
import EN from '../web/js/i18n-en.js';

const file = (path) => new Uint8Array(readFileSync(new URL(`fixtures/${path}`, import.meta.url)));
const GRAY = '/ColorSpace /DeviceGray /BitsPerComponent 1';

let render;
let textItems;
before(async () => { ({ renderPdfPage: render, pageTextItems: textItems } = await startRenderer()); });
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

// ---------- JBIG2, CCITT e JPEG 2000 ----------
const FAX = (k, extra = '') => `/Filter /CCITTFaxDecode /DecodeParms << /K ${k} /Columns 140 /Rows 200 ${extra} >>`;
const SCANS = {
  'JBIG2': ['/Filter /JBIG2Decode', 'folha.jbig2'],
  'CCITT grupo 4': [FAX(-1), 'folha.g4'],
  'CCITT grupo 3 de uma dimensão': [FAX(0, '/EndOfLine true'), 'folha.g3'],
  'CCITT grupo 3 de duas dimensões': [FAX(4, '/EndOfLine true'), 'folha.g32d'],
};
const scan = (name, dict = GRAY) => ({ dict: `${dict} ${SCANS[name][0]}`, data: file(`imagens/${SCANS[name][1]}`) });

// A folha de origem: onde tem tinta. No PBM, 1 é preto, 18 bytes por linha.
const paper = file('imagens/folha.pbm').slice(-18 * 200);
const inkAt = (x, y) => (paper[y * 18 + (x >> 3)] >> (7 - (x & 7))) & 1;

// Quantos pontos do desenho não batem com a origem; outside: só os de fora destas áreas (de 0 a 1).
function mismatches({ width, height, data }, { inverted = false, outside = [], tint } = {}) {
  assert.deepEqual([width, height], [140, 200]);
  let wrong = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (outside.some((r) => x >= Math.floor(r.x0 * width) && x < Math.ceil(r.x1 * width) && y >= Math.floor(r.y0 * height) && y < Math.ceil(r.y1 * height))) continue;
      const ink = !!inkAt(x, y) !== inverted;
      const expected = ink ? tint ?? [0, 0, 0] : [255, 255, 255];
      const p = (y * width + x) * 4;
      if (expected.some((value, c) => Math.abs(data[p + c] - value) > 60)) wrong++;
    }
  }
  return wrong;
}

test('a folha de origem tem tinta (sem isso as comparações não provam nada)', () => {
  let ink = 0;
  for (let y = 0; y < 200; y++) for (let x = 0; x < 140; x++) ink += inkAt(x, y);
  assert.ok(ink > 500 && ink < 14000, `${ink} pontos`);
});

for (const name of Object.keys(SCANS)) {
  test(`${name}: o desenho é a folha de origem, sem trocar preto e branco`, async () => {
    const seen = async (dict) => {
      const canvas = await draw(pdfWith({ Im0: scan(name, dict) }));
      assert.equal(canvas.missing, false);
      return canvas;
    };
    assert.equal(mismatches(await seen(GRAY)), 0, 'imagem');
    assert.equal(mismatches(await seen(`${GRAY} /Decode [1 0]`), { inverted: true }), 0, 'Decode [1 0]');
    assert.equal(mismatches(await seen('/ImageMask true /BitsPerComponent 1')), 0, 'máscara');
    assert.equal(mismatches(await seen('/ImageMask true /BitsPerComponent 1 /Decode [1 0]'), { inverted: true }), 0, 'máscara com Decode [1 0]');
  });
}

test('CCITT com BlackIs1: os bits vêm ao contrário, e Decode [1 0] desvira', async () => {
  const data = file('imagens/folha.g4');
  const filter = FAX(-1, '/BlackIs1 true');
  assert.equal(mismatches(await draw(pdfWith({ Im0: { dict: `${GRAY} ${filter}`, data } })), { inverted: true }), 0);
  assert.equal(mismatches(await draw(pdfWith({ Im0: { dict: `${GRAY} /Decode [1 0] ${filter}`, data } }))), 0);
  assert.equal(mismatches(await draw(pdfWith({ Im0: { dict: `/ImageMask true /BitsPerComponent 1 /Decode [1 0] ${filter}`, data } }))), 0);
});

const JPX = (path, dict = '') => ({ dict: `${dict} /Filter /JPXDecode`, data: file(`imagens/${path}`) });
test('JPEG 2000: em cinza, em cor e com Decode [1 0]', async () => {
  const gray = await draw(pdfWith({ Im0: JPX('folha.jp2') }));
  assert.equal(gray.missing, false);
  assert.equal(mismatches(gray), 0, 'cinza');
  assert.equal(mismatches(await draw(pdfWith({ Im0: JPX('folha-cor.jp2') })), { tint: [200, 30, 60] }), 0, 'cor');
  assert.equal(mismatches(await draw(pdfWith({ Im0: JPX('folha.jp2', '/ColorSpace /DeviceGray /Decode [1 0]') })), { inverted: true }), 0, 'Decode [1 0]');
});

const ALL = { ...Object.fromEntries(Object.keys(SCANS).map((name) => [name, scan(name)])), 'JPEG 2000': JPX('folha.jp2') };
const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');

for (const [name, image] of Object.entries(ALL)) {
  test(`${name} com tarja: a folha inteira vai para o PDF, menos o que está sob a tarja`, async () => {
    const canvas = await draw(pdfWith({ Im0: image }));
    const redactions = [{ x0: 0.05, y0: 0.4, x1: 0.9, y1: 0.55 }];
    let under = 0;
    for (let y = 80; y < 110; y++) for (let x = 7; x < 126; x++) under += inkAt(x, y);
    assert.ok(under > 50, 'tem tinta sob a tarja');
    paintRedactions(canvas.getContext('2d'), redactions, canvas.width, canvas.height);
    const jpeg = jpegOf(canvas);
    const pdf = buildPdf([{ jpeg, width: 140, height: 200, box: { x: 0, y: 0, w: 140, h: 200 } }]);
    const at = latin1(pdf).indexOf(latin1(jpeg.slice(0, 21)));
    const saved = pixelsOf(pdf.slice(at, at + jpeg.length));
    assert.equal(mismatches(saved, { outside: redactions }), 0, 'fora da tarja');
    for (let y = 80; y < 110; y++) for (let x = 7; x < 126; x++) assert.equal(saved.data[(y * 140 + x) * 4], 0, 'sob a tarja, só a cor dela');
    assert.ok(!latin1(pdf).includes(latin1(image.data.slice(40, 80))), 'a imagem original não vai junto');
  });
  test(`${name} como carimbo numa página com desenho: os dois aparecem`, async () => {
    const canvas = await draw(pdfWith({ Im0: JPEG, Im1: image }, [['Im1']], '0 0 1 rg 100 5 30 20 re f'));
    assert.equal(canvas.missing, false);
    assert.equal(mismatches(canvas, { outside: [{ x0: 0.7, y0: 0.85, x1: 0.95, y1: 1 }] }), 0, 'o carimbo');
  });
}

test('depois de uma imagem estragada, a próxima do mesmo formato sai desenhada', async () => {
  for (const [name, image] of Object.entries(ALL)) {
    const broken = { ...image, data: image.data.slice(0, 12).fill(0) };
    const bytes = pdfWith({ Im0: broken, Im1: image }, [['Im0'], ['Im1']]);
    const key = {};
    assert.equal((await draw(bytes, 0, key)).missing, true, name);
    const next = await draw(bytes, 1, key);
    assert.equal(next.missing, false, name);
    assert.equal(mismatches(next), 0, name);
  }
});

test('imagem que declara um tamanho enorme é recusada antes de pedir a memória', async () => {
  const { data } = scan('JBIG2');
  const bytes = pdfWith({ Im0: { dict: `${GRAY} /Filter /JBIG2Decode`, data } });
  const text = latin1(bytes).replace('/Width 140 /Height 200', '/Width 90000 /Height 90000');
  assert.equal((await draw(Buffer.from(text, 'latin1'))).missing, true);
});

test('o tamanho do JPEG 2000 sai do arquivo dele, e a leitura reduzida conta menos', () => {
  const data = file('imagens/folha-cor.jp2');
  assert.equal(pointsOf([0, data.length, 0, 0, 0, 0], data), 140 * 200 * 3);
  assert.equal(pointsOf([0, data.length, 0, 0, 0, 1], data), (140 * 200 * 3) / 4);
  assert.equal(pointsOf([0, 5, 0, 0, 0, 0], data.slice(0, 5)), 0);
});

test('CCITT ilegível sai todo preto do decodificador: conta como imagem que falta; folha preta de verdade, não', () => {
  const page = (blackIs1) => [0, 0, 10, 40, -1, 0, 0, blackIs1];
  const black = new Uint8Array(80); // 10 pontos por linha: 2 bytes, com 6 bits de sobra
  const real = new Uint8Array(6).fill(0xff);
  assert.equal(unread('_ccitt_decode', page(0), new Uint8Array(50), black), true);
  assert.equal(unread('_ccitt_decode', page(0), real, black), false);
  assert.equal(unread('_ccitt_decode', page(0), new Uint8Array(50), black.with(3, 0x40)), false, 'um ponto branco');
  assert.equal(unread('_ccitt_decode', page(0), new Uint8Array(50), black.with(3, 0x3f)), true, 'só a sobra');
  assert.equal(unread('_ccitt_decode', page(1), new Uint8Array(50), new Uint8Array(80).fill(0xff)), true);
  assert.equal(unread('_jbig2_decode', page(0), new Uint8Array(50), black), false);
});

test('decodificador que quebra no meio é trocado por um novo', async () => {
  let made = 0;
  const load = async () => ({ default: async () => { const id = ++made; return { _malloc: () => 1, writeArrayToMemory() {}, _d() { if (id === 1) throw new Error('memória'); this.imageData = id; } }; } });
  const decoder = await guarded(load, { _d: ([size]) => size }, 100)({});
  assert.equal(typeof decoder._malloc, 'function');
  assert.throws(() => decoder._d(101), /grande demais/);
  assert.throws(() => decoder._d(NaN), /grande demais/);
  assert.equal(made, 1, 'a recusa pelo tamanho não troca nada');
  assert.throws(() => decoder._d(100), /memória/);
  await new Promise((resolve) => { setTimeout(resolve); });
  decoder._d(100);
  assert.equal(decoder.imageData, 2);
});

test('worker preso: a página fica sem desenho em vez de esperar para sempre, e a próxima usa um novo', async () => {
  const bytes = pdfWith({ Im0: scan('JBIG2') });
  const key = {};
  assert.equal(mismatches(await draw(bytes, 0, key)), 0);
  freezeWorkers();
  await assert.rejects(render(key, bytes, 0, { maxSide: 200, check: 2 }), /parou de responder/);
  assert.equal(mismatches(await draw(bytes, 0, key)), 0);
});

test('o arquivo do decodificador não veio: o worker avisa, e a imagem falta', async () => {
  const sent = [];
  const { postMessage } = globalThis;
  globalThis.postMessage = (data) => sent.push(data.type);
  try {
    await assert.rejects(guarded(async () => { throw new TypeError('Failed to fetch dynamically imported module'); }, {}, 100)({}), TypeError);
  } finally {
    globalThis.postMessage = postMessage;
  }
  assert.deepEqual(sent, [UNLOADED]);
});

// Um <link> como o do Chrome: o endereço que falhou falha sempre, sem ir à rede. network: 'fora', 'pendurada' ou 'ok'.
function fakeChrome() {
  const { Worker } = globalThis;
  const chrome = { network: 'fora', made: 0, asked: [], failed: new Set(), hanging: [] };
  globalThis.Worker = class extends Worker { constructor(...args) { super(...args); chrome.made++; } };
  document.head = { append(link) {
    chrome.asked.push(link.href.split('/').at(-1));
    const answer = (ok) => { if (!ok) chrome.failed.add(link.href); (ok ? link.onload : link.onerror)(); };
    if (chrome.failed.has(link.href)) setTimeout(answer, 0, false);
    else if (chrome.network === 'pendurada') chrome.hanging.push(answer);
    else setTimeout(answer, 0, chrome.network === 'ok');
  } };
  chrome.answer = (ok) => { for (const each of chrome.hanging.splice(0)) each(ok); return tick(); };
  chrome.lose = () => { globalThis.postMessage({ type: UNLOADED }); return tick(); }; // o worker avisa que o arquivo não veio
  chrome.stop = () => { globalThis.Worker = Worker; delete document.head; };
  return chrome;
}
const tick = () => new Promise((resolve) => { setTimeout(resolve, 20); });

test('sem o arquivo do decodificador: o worker só é trocado quando o arquivo volta a vir, e a leitura de texto em andamento termina', async () => {
  const bytes = pdfWith({ Im0: scan('JBIG2') }, [['Im0']], 'BT /F1 9 Tf 20 100 Td (TEXTO) Tj ET');
  const key = {};
  await draw(bytes, 0, key);
  const chrome = fakeChrome();
  try {
    await chrome.lose();
    await draw(bytes, 0, key);
    await draw(bytes, 0, key);
    assert.equal(chrome.made, 0, 'sem rede, fica o mesmo');
    assert.equal(chrome.asked.length, 4);
    assert.equal(new Set(chrome.asked).size, 4, 'cada tentativa com um endereço novo');
    chrome.network = 'ok';
    const text = textItems(key, bytes, 0);
    const canvas = await draw(bytes, 0, key);
    assert.equal(chrome.made, 1, 'com rede, um novo');
    assert.equal(canvas.missing, false);
    assert.equal((await text).items[0].str, 'TEXTO');
    await draw(bytes, 0, key);
    assert.equal(chrome.made, 1, 'e só um');
    await chrome.lose();
    chrome.network = 'fora';
    await draw(bytes, 0, key);
    assert.equal(chrome.made, 1, 'o que veio antes de outra falha não vale');
  } finally {
    chrome.stop();
  }
});

test('rede pendurada: só o primeiro desenho espera o decodificador, e o que segue à resposta decide', async () => {
  const bytes = pdfWith({ Im0: scan('JBIG2') });
  const key = {};
  await draw(bytes, 0, key);
  const chrome = fakeChrome();
  const timed = async (wait) => { const from = performance.now(); await render(key, bytes, 0, { maxSide: 200, wait }); return performance.now() - from; };
  try {
    chrome.network = 'pendurada';
    await chrome.lose();
    assert.ok(await timed(600) >= 590, 'o primeiro espera');
    for (let i = 0; i < 2; i++) assert.ok(await timed(60000) < 5000, 'os outros, não');
    assert.equal(chrome.asked.length, 2, 'uma tentativa só');
    await chrome.answer(false);
    assert.ok(await timed(600) >= 590, 'terminou mal: outra tentativa');
    assert.equal(new Set(chrome.asked).size, 4, 'com outro endereço');
    assert.equal(chrome.made, 0);
    await chrome.answer(true);
    await timed(60000);
    assert.equal(chrome.made, 1, 'terminou bem: o desenho seguinte troca o worker');
  } finally {
    chrome.stop();
  }
});
