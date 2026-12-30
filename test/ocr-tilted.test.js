// O texto pesquisável (OCR) numa folha inclinada com tarja: o PDF sai, sem nenhuma palavra que a tarja cobre e com as outras, e a
// conferência continua recusando o que ficar sob a tarja. Pelo próprio app.js, do arquivo aberto ao PDF. O que o OCR lê é dado
// aqui, inventado.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.js';
import { stopRenderer } from './helpers/pdfjs.js';
import { blankPage, jpegOf } from './helpers/canvas.js';
import { makeRawPdf } from './helpers/pdf.js';
import { textWidth } from '../web/js/fonts.js';
import { unskew, unskewRect } from '../web/js/geometry.js';
import { filterWords, writableWords, textUnderRedactions } from '../web/js/redact.js';
import { layerBoxes } from '../web/js/ocr-layer.js';
import { buildPdf } from '../web/js/pdf.js';

let app;
let deps;
let words = []; // o que o OCR lê na página
let extra = []; // palavras a mais na camada de texto do PDF
let written = []; // as palavras da camada de cada página
before(async () => {
  app = await startApp({ swap: {
    'viewer.js': (real) => ({ setupViewer: (given) => { deps = given; return real.setupViewer(given); } }),
    'ocr.js': () => ({ startOcr: async () => ({ workers: 1, recognize: async () => structuredClone(words), cancel() {}, terminate() {} }), preloadOcr() {}, lowConfidence: () => false }),
    'imaging.js': (real) => ({ renderPageAsync: async (...args) => real.renderPage(...args) }), // o filtro sem o Web Worker dele
    'pdf.js': (real) => ({ buildPdf: (pages, ...rest) => {
      written.push(...pages.map(({ ocr }) => (ocr ?? []).map(({ text }) => text)));
      return real.buildPdf(pages.map((page) => (extra.length ? { ...page, ocr: [...page.ocr ?? [], ...extra] } : page)), ...rest);
    } }),
  } });
});
after(stopRenderer);

const [PW, PH] = [310, 438];
const sheets = new Map();
function drawnSheet(width = PW, height = PH) {
  const key = `${width} ${height}`;
  if (sheets.has(key)) return sheets.get(key);
  const { canvas, ctx } = blankPage({ width, height }, 1);
  ctx.fillStyle = '#141418';
  ctx.font = '8px Helvetica';
  for (let y = 30; y < 425; y += 20) ctx.fillText('Linha de texto da folha de teste numero 1234', 20, y);
  sheets.set(key, canvas);
  return canvas;
}
const FILES = {
  foto: (photo = []) => new File([jpegOf(drawnSheet(...photo))], 'folha.jpg', { type: 'image/jpeg' }),
  'página de PDF digitalizado': () => {
    const { data } = drawnSheet();
    const gray = Buffer.alloc(PW * PH);
    for (let i = 0; i < gray.length; i++) gray[i] = data[i * 4];
    return new File([makeRawPdf({
      1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /XObject << /I 5 0 R >> >> >>',
      4: { data: 'q 595 0 0 842 0 0 cm /I Do Q' }, 5: { dict: `/Type /XObject /Subtype /Image /Width ${PW} /Height ${PH} /ColorSpace /DeviceGray /BitsPerComponent 8`, data: gray },
    }).bytes], 'folha.pdf', { type: 'application/pdf' });
  },
};

const said = () => app.find('#status').textContent;
async function until(done) {
  for (let i = 0; i < 4000 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 10); });
  assert.ok(done(), said());
}

const pixels = (rotation) => (rotation % 180 ? [1754, 1240] : [1240, 1754]);

/**
 * As palavras como o OCR as mede na folha inclinada. lines: {letter, size, words: [texto, x0, x1, linha de base]}, em pixels da
 * imagem endireitada.
 */
function readTilted(lines, angle, [W, H]) {
  return lines.flatMap(({ letter, size, words: list }) => list.map(([text, x0, x1, base], i) => {
    const straight = {
      x0: x0 / W, x1: x1 / W, baseline: base / H,
      y0: (base - letter * (/[A-Z0-9bdfhklt]/.test(text) ? 0.73 : 0.53)) / H, y1: (base + (/[gjpqç,]/.test(text) ? letter * 0.21 : 0)) / H,
    };
    const [, y] = unskew((x0 + x1) / 2, base, angle, W, H);
    return { text, ...unskewRect(straight, angle, { width: W, height: H }), baseline: Math.min(1, Math.max(0, y / H)), size: size / H, last: i === list.length - 1, confidence: 90, angle, straight };
  }));
}
// Uma linha escrita de `x` em diante, com o espaço de sempre entre as palavras.
function line(text, x, base, letter, size = letter) {
  const list = text.split(' ').map((word) => {
    const from = x;
    x += textWidth(word, 'Helvetica', letter);
    const at = [word, from, x, base];
    x += letter * 0.3;
    return at;
  });
  return { letter, size, words: list };
}

const touches = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** Abre a folha e põe as tarjas. bars em pixels da imagem: [x0, y0, x1, y1]. */
async function open({ kind = 'foto', rotation = 0, margin = 'none', size = 'a4', angle, lines, bars, pages = 1, everywhere = false, output = 'single', photo }) {
  extra = [];
  if (deps.step(null, 1)) for (let i = 0; i < 2; i++) await app.find('#clear').fire('click');
  for (const [id, value] of Object.entries({ '#filter-all': 'original', '#page-size': size, '#margin': margin, '#quality': 'light', '#pdf-compress': 'none', '#output-mode': output })) app.find(id).value = value;
  app.find('#ocr').checked = true;
  app.find('#status').textContent = '';
  const input = app.find('#file-input');
  input.files = Array.from({ length: pages }, () => FILES[kind](photo));
  await input.fire('change');
  await until(() => /adicionada/.test(said()));
  const [W, H] = photo ?? pixels(rotation);
  words = readTilted(lines, angle, [W, H]);
  const list = [];
  for (let next; list.length < pages && (next = deps.step(list.at(-1) ?? null, 1));) list.push(next.page);
  for (const page of list) page.rotation = rotation;
  const marks = () => bars.map(([x0, y0, x1, y1]) => ({ x0: x0 / W, y0: y0 / H, x1: Math.min(1, x1 / W), y1: Math.min(1, y1 / H), color: 'black', ...(everywhere ? { everywhere } : {}) }));
  for (const page of everywhere ? list.slice(0, 1) : list) await deps.saveRedactions(page, marks());
  // A tarja vale até onde ela é pintada (page.bars).
  return { list, covered: (page = list[0]) => words.filter((word) => page.bars.list.some((bar) => touches(bar, word))).map(({ text }) => text) };
}
/** Gera e devolve o texto de cada página, como o PDF.js lê; lista vazia: o PDF não saiu. */
async function generate() {
  app.files.length = 0;
  written = [];
  app.find('#status').textContent = '';
  await app.find('#generate').fire('click');
  await until(() => /pronto|não foi gerado|deu errado|Não deu/.test(said()));
  const { pageTexts } = await import('../web/js/pdf-render.js');
  const texts = [];
  for (const file of app.files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const count = written.length / app.files.length;
    const found = await pageTexts(bytes, Array.from({ length: count }, (_, i) => i));
    for (const boxes of found.values()) texts.push(boxes.map(({ str }) => str).join(' ').replace(/\s+/g, ' ').trim());
  }
  return texts;
}

// Três folhas em que o PDF não saía: as linhas perto da tarja, em pixels. out: as palavras que a tarja não toca e que saem do
// texto, porque a conferência as acusaria.
const SCENES = {
  'foto virada 90°, 4,9° inclinada, margem pequena, tarja numa palavra do pé da página': {
    rotation: 90, margin: 'small', size: 'a4', angle: 0.084597,
    bars: [[739.63, 1110.3, 777.49, 1136.19]],
    lines: [
      { letter: 21.4, size: 24.3, words: [['essa', 84.5, 129.8, 1117.7], ['mesmo', 135.5, 205.8, 1117.1], ['muito', 212.6, 265.1, 1116.8], ['mais', 270.6, 315.9, 1117.3], ['reconhecimento', 324.9, 477.5, 1117], ['se', 487.3, 510, 1117.1], ['também', 516.7, 594.1, 1116.5], ['mais', 598.9, 644.1, 1117], ['com', 650.4, 690.9, 1116.7], ['seu', 699.2, 733.7, 1117.5], ['total', 740.3, 780.9, 1117.3], ['não', 787.9, 823.7, 1116.9], ['só', 895.3, 918, 1117], ['ao', 926.6, 950.5, 1117.3], ['reconhecimento', 956.4, 1109, 1117.6], ['eu', 1118.6, 1142.5, 1116.6], ['/', 1149.5, 1155.4, 1117], ['aos', 1160.5, 1195.1, 1116.8], ['essa', 1201.2, 1246.5, 1117.5], ['em', 1252.9, 1282.7, 1117.5], ['na', 1290.7, 1314.5, 1117.6], ['eles', 1322.8, 1362.1, 1117.2], ['até', 1366.9, 1396.7, 1117.2], ['os', 1470.3, 1493, 1117.2], ['assinado', 1498.1, 1584, 1116.7], ['total', 1591.8, 1632.3, 1117.1], ['a', 1638.9, 1650.8, 1116.9]] },
      { letter: 21.4, size: 22.57, words: [['de', 75.7, 99.5, 1215.9], ['isso', 104.5, 142.6, 1214.9], ['em', 214.2, 244, 1215.4], ['depois', 249.9, 313.1, 1215.1], ['o', 385.6, 397.6, 1215.4], ['meu', 404.9, 446.6, 1214.9], ['nem', 453, 494.7, 1215.4], ['as', 503, 525.7, 1215.2], ['contrato', 534.4, 611.9, 1214.9], ['(65)', 619.6, 657.7, 1215.1], ['também', 728.1, 805.6, 1215.3], ['meu', 816.3, 858, 1215.4], ['sem', 864.3, 904.8, 1215.7], ['aos', 912, 946.6, 1215], ['nos', 955.7, 990.3, 1215.5], ['seus', 995, 1040.3, 1215.3], ['muito', 1047.1, 1099.6, 1215.9], ['muito', 1105.1, 1157.6, 1216], [':', 1165.8, 1171.7, 1215.3], ['12/05/2026', 1178.6, 1285.9, 1215], ['valor', 1290.9, 1337.4, 1214.9], ['pelo', 1346.4, 1386.9, 1216], ['nem', 1397.1, 1438.9, 1216], ['esse', 1447, 1492.3, 1215.2], ['nas', 1498.1, 1532.6, 1215.6], ['seu', 1606.3, 1640.9, 1215.1], ['do', 1648.1, 1671.9, 1216]] },
    ],
    out: ['(65)'],
  },
  'foto virada 270°, 4,1° inclinada, tarja ao lado de duas palavras iguais': {
    rotation: 270, margin: 'small', size: 'fit', angle: 0.072106,
    bars: [[1287.91, 709.89, 1424.88, 761.9]],
    lines: [
      { letter: 31.9, size: 30.49, words: [['das', 79.3, 130.7, 781.6], ['mas', 237.7, 298, 782.2], ['constitucionalmente', 311.4, 593.3, 781.3], ['só', 607.3, 641, 781.8], ['minha', 651.2, 738.1, 782.2], ['pela', 748.1, 808.4, 781.4], ['de', 824.1, 859.5, 781.6], ['12/05/2026', 866.9, 1026.6, 782.1], ['os', 1039.9, 1073.6, 781.2], ['das', 1087.7, 1139.1, 781.8], ['das', 1146.7, 1198.1, 781.7], ['num', 1206.8, 1268.8, 782.2], ['suas', 1282.6, 1350, 782.1], ['das', 1359.1, 1410.6, 782.2], ['eu', 1423.3, 1458.7, 781.6], ['das', 1471.6, 1523.1, 781.4], ['minha', 1532.3, 1619.2, 781.5]] },
      { letter: 31.9, size: 34.21, words: [['eles', 101, 159.5, 894.9], ['constitucionalmente', 169.4, 451.3, 895], ['ao', 462, 497.5, 893.9], ['como', 504.7, 582.7, 894.6], ['1.234,56', 596, 720.1, 894.8], ['como', 731.3, 809.3, 894.3], ['sem', 823, 883.2, 894.9], ['ao', 898.2, 933.6, 893.9], ['requerimento', 947.4, 1135.4, 894.2], ['(65)', 1148.8, 1205.5, 894.6], ['essa', 1218.8, 1286.2, 894.3], ['o', 1301, 1318.8, 894.1], ['município', 1331.5, 1468, 894.4], ['município', 1483.4, 1619.9, 894.5]] },
    ],
    out: ['município'],
  },
  'foto virada 90°, 10,2° inclinada, cinco tarjas no pé da página, um PDF por página': {
    rotation: 90, margin: 'normal', size: 'a4', angle: 0.178421, pages: 3, output: 'each',
    bars: [[1572.79, 1032.11, 1754, 1070.21], [1730.01, 920.73, 1754, 944.62], [1226.97, 1031.23, 1299.58, 1068.64], [1683.72, 927.79, 1714.39, 953.14], [425.72, 1194.1, 529.52, 1240]],
    lines: [
      { letter: 25.5, size: 25.31, words: [['12/05/2026', 101.7, 229.5, 1087.5], ['R$', 240.4, 273, 1087.9], ['administrativa', 284.4, 441.9, 1088.4], ['ao', 529.8, 558.2, 1087.5], ['o', 570.8, 585, 1088], ['por', 593.6, 630.5, 1088], ['nos', 640, 681.2, 1088.4], ['R$', 686.9, 719.5, 1088.2], ['valor', 728.2, 783.5, 1087.6], ['identificação', 791.4, 933.4, 1087.6], ['para', 939.2, 990.3, 1088.2], ['sua', 999.2, 1040.3, 1087.9], ['mesmo', 1053.1, 1136.8, 1088], [':', 1144.1, 1151.2, 1087.4], ['pela', 1157.6, 1205.8, 1088.6], ['assinado', 1214.4, 1316.5, 1088.1], ['e', 1324.1, 1338.3, 1087.6], ['município', 1347.4, 1456.7, 1087.7], ['identificação', 1463.8, 1605.8, 1088.5], ['se', 1615.6, 1642.6, 1088.1], [':', 1653, 1660.1, 1088], ['-', 1668.8, 1677.3, 1088.1]] },
      { letter: 25.5, size: 25.8, words: [['482.913.000-11', 81.9, 260.8, 1118.5], ['ela', 273.4, 307.5, 1118.4], ['só', 315.8, 342.8, 1118.5], ['município', 349.2, 458.5, 1118.8], ['documento', 469.8, 596.2, 1118.2], ['/', 608.3, 615.4, 1118.9], ['sua', 621.9, 663.1, 1118.2], ['à', 669.3, 683.5, 1118.6], ['mas', 693.3, 741.5, 1118.5], ['os', 747.6, 774.6, 1118.4], ['seus', 786, 839.9, 1118.8], ['-', 845.9, 854.4, 1118.9], ['aos', 861.2, 902.3, 1118.1], ['ela', 913.9, 948, 1117.9], ['valor', 957.8, 1013.1, 1118.3], ['de', 1019, 1047.4, 1118.9], ['de', 1058.1, 1086.5, 1117.9], ['total', 1096.8, 1145.1, 1118], ['mais', 1153.9, 1207.8, 1117.9], ['como', 1218, 1280.5, 1117.9], [':', 1286.7, 1293.8, 1118.5], ['na', 1301.3, 1329.7, 1118], ['até', 1338.6, 1374.1, 1118.1], ['nos', 1383.1, 1424.2, 1118.3], ['o', 1434.5, 1448.7, 1118.9], ['mesmo', 1537.3, 1621, 1118.5], ['das', 1629.9, 1671.1, 1118.2]] },
      { letter: 25.5, size: 22.98, words: [['à', 98.7, 112.9, 1148.8], ['você', 121.7, 175.7, 1148.9], ['se', 185, 211.9, 1148.4], ['1.234,56', 224, 323.4, 1148.6], ['também', 331.4, 423.6, 1148.4], ['das', 433.5, 474.7, 1148.5], ['como', 482.7, 545.2, 1148.6], ['eu', 555.3, 583.7, 1148.6], ['sem', 595.1, 643.4, 1148.5], ['se', 656, 682.9, 1148.3], ['entre', 692.5, 750.7, 1148.9], ['entre', 761.4, 819.6, 1149.3], ['das', 830.3, 871.5, 1148.4], ['sem', 881.1, 929.3, 1148.5], ['sua', 941.3, 982.5, 1149.3], ['I', 988.4, 995.5, 1148.5], ['Nº', 1004.9, 1032.6, 1148.9], ['as', 1042, 1068.9, 1149.4], ['de', 1078, 1106.4, 1148.7], ['meu', 1112.6, 1162.2, 1148.7], ['as', 1172.5, 1199.4, 1148.7], ['mas', 1206.9, 1255.1, 1148.5], ['responsabilidade', 1261.4, 1454.4, 1149], ['nos', 1461.7, 1502.9, 1149.1], ['nem', 1514.5, 1564.1, 1148.8], ['da', 1574.5, 1602.9, 1149.1], ['aos', 1615.1, 1656.3, 1149.3]] },
      { letter: 25.5, size: 24.14, words: [['da', 106.1, 134.5, 1179.1], ['sua', 144.7, 185.8, 1179.1], ['no', 198.4, 226.8, 1179.6], ['total', 315.8, 364.1, 1179.1], ['já', 372.3, 392.1, 1178.7], ['depois', 402.4, 477.6, 1178.9], ['requerimento', 484.8, 635.2, 1178.9], ['com', 642.9, 691.1, 1179.5], ['nos', 700, 741.2, 1179.1], ['eu', 753.5, 781.8, 1179.8], ['quem', 794, 857.9, 1178.8], ['pela', 863.5, 911.8, 1179.7], ['a', 917.9, 932.1, 1179.6], ['à', 1015.1, 1029.2, 1179.5], ['até', 1035.6, 1071.1, 1179.5], ['assinado', 1079.7, 1181.9, 1179.4], ['nas', 1194, 1235.1, 1178.9], ['na', 1247.7, 1276.1, 1179.4], ['assinado', 1287.9, 1390.1, 1179.1], ['e', 1402.7, 1416.9, 1178.7], ['você', 1423.8, 1477.7, 1178.7], ['mas', 1486.9, 1535.1, 1179.2], ['de', 1542.1, 1570.5, 1179], ['num', 1581.8, 1631.5, 1178.9]] },
      { letter: 25.5, size: 27.44, words: [['identificação', 104.5, 246.4, 1209.8], ['nem', 252.4, 302.1, 1210], ['nas', 313, 354.2, 1209.3], ['entre', 366.1, 424.3, 1210.1], ['já', 432.9, 452.7, 1209.1], ['entre', 461.1, 519.3, 1209.2], ['1.234,56', 531.6, 631, 1209.5], ['1.234,56', 641.5, 740.9, 1209.2], ['ou', 752.2, 780.6, 1209.1], ['aos', 787.5, 828.7, 1209.7], ['suas', 839.1, 893, 1209.9], ['ela', 905.3, 939.4, 1209.8], ['das', 949.8, 990.9, 1209.3], ['só', 998.9, 1025.9, 1209.4], ['mais', 1032.5, 1086.4, 1209.5], ['eu', 1098.3, 1126.7, 1209.2], ['-', 1137.1, 1145.6, 1209.5], ['sem', 1152.4, 1200.7, 1209.5], ['suas', 1211.1, 1265.1, 1209.5], ['requerimento', 1275.8, 1426.2, 1209.6], ['valor', 1432.1, 1487.5, 1209.7], ['suas', 1497.2, 1551.1, 1209.6], ['Cuiabá', 1562.5, 1643.4, 1209.7]] },
    ],
    out: ['entre', 'entre', 'eu', 'identificação', 'já', 'já', 'nas', 'nem', 'total'],
  },
};

const squeeze = (text) => text.replace(/\s+/g, ''); // o PDF.js nem sempre separa as palavras com espaço
const equal = (a, b) => assert.deepEqual([...a].sort(), [...b].sort());
// As palavras que ficam: todas, menos as que a tarja toca e as de `out`, uma vez cada.
function left(covered, out = []) {
  const gone = [...covered, ...out];
  return words.map(({ text }) => text).filter((text) => { const at = gone.indexOf(text); if (at >= 0) gone.splice(at, 1); return at < 0; });
}

for (const [name, { out, ...scene }] of Object.entries(SCENES)) {
  test(`${name}: o PDF sai com o resto do texto`, async () => {
    const { covered } = await open(scene);
    const texts = await generate();
    assert.equal(texts.length, scene.pages ?? 1, said());
    for (const list of written) equal(list, left(covered(), out));
    texts.forEach((text, i) => assert.equal(squeeze(text), written[i].join(''), 'o texto lido do PDF'));
  });
}

// Linhas no meio e no pé da folha, com o que se tapa em 1, 2 e 5 palavras. As palavras tapadas não se repetem no resto da folha.
const HIDDEN = [['482913'], ['735', '2046'], ['91', '605', '7718', '340', '5529']];
function fullSheet([W, H]) {
  const lines = [];
  const bars = [];
  for (const top of [H * 0.45, H - 190]) {
    HIDDEN.forEach((hidden, i) => {
      const base = top + i * 60;
      lines.push(line(`linha de cima com texto comum e mais palavras ${i}a`, W * 0.12, base - 30, 25));
      const row = line(`codigo do cliente ${hidden.join(' ')} e o resto da linha`, W * (0.1 + 0.1 * i), base, 25);
      lines.push(row);
      bars.push(row.words.filter(([text]) => hidden.includes(text)));
    });
  }
  return { lines, bars };
}
// A tarja justa numa sequência de palavras da folha inclinada.
function barOn(list, angle, size, room = 2) {
  const found = readTilted([{ letter: 25, size: 25, words: list }], angle, size);
  const [xs, ys] = [found.flatMap(({ x0, x1 }) => [x0 * size[0], x1 * size[0]]), found.flatMap(({ y0, y1 }) => [y0 * size[1], y1 * size[1]])];
  return [Math.min(...xs) - room, Math.min(...ys) - room, Math.max(...xs) + room, Math.max(...ys) + room];
}
const numbers = HIDDEN.flat();
const tiltedScene = (rotation, angle) => {
  const { lines, bars } = fullSheet(pixels(rotation));
  return { rotation, angle, lines, bars: bars.map((list) => barOn(list, angle, pixels(rotation))) };
};
// O PDF saiu em todas as páginas, sem nada do que a tarja cobre e com o texto da camada.
function checkTexts(texts, covered, count, where) {
  assert.equal(texts.length, count, `${where}: ${said()}`);
  texts.forEach((text, i) => {
    for (const number of numbers) assert.ok(!squeeze(text).includes(number), `${where}: ${number} no texto`);
    assert.equal(squeeze(text), written[i].join(''), `${where}: o texto lido do PDF`);
    const free = left(covered(i));
    assert.ok(written[i].length > 0.8 * free.length, `${where}: ${written[i].length} de ${free.length} palavras`);
    // Cada palavra, na quantidade em que ela aparece fora da tarja.
    for (const word of written[i]) {
      const at = free.indexOf(word);
      assert.ok(at >= 0, `${where}: ${word} a mais`);
      free.splice(at, 1);
    }
  });
}

for (const kind of Object.keys(FILES)) {
  for (const rotation of [0, 90, 180, 270]) {
    test(`${kind} inclinada, giro de ${rotation}: tarja em uma, duas e várias palavras, no meio e no pé, com e sem margem`, async () => {
      for (const angle of [0.09, -0.09]) {
        for (const margin of ['none', 'small']) {
          const { covered, list } = await open({ kind, margin, ...tiltedScene(rotation, angle) });
          checkTexts(await generate(), (i) => covered(list[i]), 1, `${angle} ${margin}`);
        }
      }
    });
  }
  test(`${kind} inclinada, tarja repetida em todas as páginas: o PDF sai`, async () => {
    const { covered, list } = await open({ kind, pages: 2, everywhere: true, ...tiltedScene(0, 0.07) });
    checkTexts(await generate(), (i) => covered(list[i]), 2, 'todas');
  });
  test(`${kind} inclinada: com texto sob a tarja no PDF montado, ele não sai`, async () => {
    const { covered } = await open({ kind, ...tiltedScene(90, 0.09) });
    assert.ok(covered().includes('482913'));
    extra = words.filter(({ text }) => text === '482913').slice(0, 1).map((word) => ({ ...word, last: true }));
    assert.deepEqual(await generate(), []);
    assert.match(said(), /A conferência achou texto sob uma tarja na página 1: o PDF não foi gerado/);
  });
}

// A folha do tamanho da foto, sem margem: uma medida dela não é exata em duas casas, e o PDF leva a arredondada.
const EDGES = {
  'de cima': { photo: [1000, 1414], word: ['contrato', 800, 900, 14], bar: [600, 0, 1000, 60], page: { width: 595.28, height: (595.28 * 1414) / 1000 } },
  'da direita': { photo: [1414, 1000], word: ['contrato', 1395, 1410, 900], bar: [1300, 700, 1414, 1000], page: { width: (595.28 * 1414) / 1000, height: 595.28 } },
};
for (const [edge, { photo, word, bar, page }] of Object.entries(EDGES)) {
  const lines = [{ letter: 25, size: 25, words: [word] }, line('linha longe da tarja', 200, 500, 25)];
  test(`foto inclinada, palavra presa à borda ${edge}, com tarja em cima: o PDF sai`, async () => {
    await open({ size: 'fit', photo, angle: 0.08, lines, bars: [bar] });
    const [text] = await generate();
    assert.ok(text, said());
    assert.match(squeeze(text), /linhalongedatarja$/);
  });
  test(`linha inclinada, palavra presa à borda ${edge}: o lugar dela é o que o PDF.js lê`, async () => {
    const { pageTexts } = await import('../web/js/pdf-render.js');
    const box = { x: 0, y: 0, w: page.width, h: page.height };
    const ocr = readTilted(lines.slice(0, 1), 0.08, photo);
    const [{ str, quad }] = (await pageTexts(buildPdf([{ ...page, jpeg: jpegOf(drawnSheet(30, 42)), box, ocr }]), [0])).get(0);
    assert.equal(str, 'c'); // as outras letras começam fora da página
    const [placed] = layerBoxes(ocr, box, page);
    quad.forEach((p, k) => assert.ok(Math.hypot(p[0] - placed.quad[k][0], p[1] - placed.quad[k][1]) < 5e-4, `${p} ${placed.quad[k]}`));
  });
}

test('linha inclinada: a palavra toda fora da página não muda o trecho das vizinhas', async () => {
  const { pageTexts } = await import('../web/js/pdf-render.js');
  const jpeg = jpegOf(blankPage({ width: 30, height: 42 }, 1).canvas);
  const page = { width: 595.28, height: 841.89 };
  // A imagem passa da página: a palavra do meio começa acima dela, e a última volta para dentro.
  const box = { x: 0, y: 0, w: 595.28, h: 900 };
  const [W, H] = [1240, Math.round((1240 * box.h) / box.w)];
  // Larguras de letra iguais, com o espaço da própria fonte: só a altura separa as palavras.
  const row = (list, size = 25) => {
    let x = 600;
    return list.map(([text, base, back = 0]) => {
      const from = x - back;
      const end = from + textWidth(text, 'Helvetica', 25);
      x = end + textWidth(' ', 'Helvetica', 25);
      return { letter: 25, size, text, at: [text, from, end, base] };
    });
  };
  const apart = (list) => list.map(({ at, ...rest }) => ({ ...rest, words: [at] }));
  const together = (list) => [{ letter: 25, size: 25, words: list.map(({ at }) => at) }];
  const other = (list) => list.map((each) => (each.text === 'dois' ? { ...each, size: 30 } : each));
  for (const [name, lines] of Object.entries({
    fim: together(row([['um', 130], ['dois', 112]])),
    meio: together(row([['um', 130], ['dois', 112], ['tres', 130, 52]])),
    'vão pequeno': together(row([['um', 130], ['dois', 112], ['tres', 130, 57]])),
    'vão pequeno, sem espaço antes': apart(row([['um', 130], ['dois', 112], ['tres', 130, 57]])),
    'vão pequeno, um espaço antes': [...together(row([['um', 130], ['dois', 112]])), ...apart(row([['um', 130], ['dois', 112], ['tres', 130, 57]]).slice(2))],
    'cada uma numa linha': apart(row([['um', 130], ['dois', 112], ['tres', 130, 52]])),
    'outro tamanho': apart(other(row([['um', 130], ['dois', 112], ['tres', 130, 52]]))),
  })) {
    const words = readTilted(lines, 0.08, [W, H]);
    const found = (await pageTexts(buildPdf([{ ...page, jpeg, box, ocr: words }]), [0])).get(0);
    assert.ok(!found.some(({ str }) => str.includes('dois')), `${name}: fora da página`);
    const boxes = layerBoxes(words, box, page).filter(({ str }) => str !== 'dois');
    const places = [...new Set(boxes.map(({ quad }) => quad))];
    assert.equal(places.length, found.length, `${name}: ${found.map(({ str }) => str).join('|')}`);
    found.forEach(({ quad }, i) => quad.forEach((p, k) => assert.ok(Math.hypot(p[0] - places[i][k][0], p[1] - places[i][k][1]) < 5e-4, `${name}: ${i}`)));
  }
});

test('folhas inclinadas variadas: o lugar das palavras é o que o PDF.js lê, e só sai a que a conferência acusaria', async () => {
  const { pageTexts } = await import('../web/js/pdf-render.js');
  let seed = 11;
  const random = (a, b) => a + (b - a) * ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const jpeg = jpegOf(blankPage({ width: 30, height: 42 }, 1).canvas);
  const page = { width: 595.28, height: 841.89 };
  const sheets = Array.from({ length: 120 }, (_, n) => {
    const margin = n % 3 ? 0 : 24; // sem margem, a linha torta passa da borda da página
    const box = { x: margin, y: margin, w: page.width - 2 * margin, h: page.height - 2 * margin };
    const [W, H] = [1240, Math.round((1240 * box.h) / box.w)];
    const angle = random(0.035, 0.2) * (n % 2 ? 1 : -1);
    const letter = random(18, 36);
    const lines = Array.from({ length: 8 }, (_, i) => {
      const base = (n % 4 < 2 ? H * 0.4 : H - letter * 10) + i * letter * random(1.1, 1.3);
      let x = random(40, 140);
      return { letter, size: letter * random(0.85, 1.45), words: Array.from({ length: 14 }, () => {
        const from = x;
        const text = (random(0, 2) < 1 ? 'abcdefghi' : 'aceomnrsu').slice(0, Math.ceil(random(0, 9)));
        x += textWidth(text, 'Helvetica', letter);
        const at = [text, from, x, base + random(-1, 1)];
        x += letter * random(0.15, 0.7);
        return at;
      }).filter(([, , end]) => end < W) };
    });
    const all = readTilted(lines, angle, [W, H]);
    const row = lines[Math.floor(random(1, 7))].words;
    const from = Math.floor(random(0, row.length - 4));
    const [x0, y0, x1, y1] = barOn(row.slice(from, from + 1 + (n % 4)), angle, [W, H], random(2, letter * 0.35));
    const bar = { x0: x0 / W, y0: y0 / H, x1: x1 / W, y1: y1 / H };
    const onPage = { x0: (box.x + bar.x0 * box.w) / page.width, x1: (box.x + bar.x1 * box.w) / page.width, y0: (box.y + bar.y0 * box.h) / page.height, y1: (box.y + bar.y1 * box.h) / page.height };
    const placed = (list) => layerBoxes(list, box, page);
    const first = filterWords(all, [bar]);
    return { all, box, placed, first, after: writableWords(first, placed, [onPage]), bar: onPage };
  });
  const read = async (lists) => {
    const found = await pageTexts(buildPdf(lists.map(([{ box }, ocr]) => ({ ...page, jpeg, box, ocr }))), lists.map((_, i) => i));
    return lists.map((_, i) => found.get(i) ?? []);
  };
  const accused = async (lists) => (await read(lists)).map((boxes, i) => textUnderRedactions(boxes, [lists[i][0].bar]).length > 0);
  // Cada trecho lido é um dos previstos, e há palavras juntas.
  let joined = 0;
  (await read(sheets.map((each) => [each, each.all]))).forEach((boxes, i) => {
    const places = new Set(sheets[i].placed(sheets[i].all).map(({ quad }) => quad));
    joined += sheets[i].all.length - places.size;
    const near = (a, b) => a.every((p, k) => Math.hypot(p[0] - b[k][0], p[1] - b[k][1]) < 5e-4);
    for (const { quad, str } of boxes) assert.ok([...places].some((each) => near(each, quad)), `folha ${i}: ${str}`);
  });
  assert.ok(joined > 100);
  const before = await accused(sheets.map((each) => [each, each.first]));
  assert.ok(before.filter(Boolean).length > 5);
  assert.ok((await accused(sheets.map((each) => [each, each.after]))).every((is) => !is), 'nada sob a tarja');
  sheets.forEach(({ first, after: kept }, i) => assert.equal(kept === first, !before[i], `folha ${i}`));
  // Cada uma que saiu, de volta sozinha, faria a conferência recusar.
  const back = sheets.flatMap((each) => {
    const same = (a, b) => a.straight.x0 === b.straight.x0 && a.straight.baseline === b.straight.baseline;
    const kept = each.first.map((word) => each.after.some((other) => same(word, other)));
    return each.first.flatMap((_, k) => (kept[k] ? [] : [[each, each.first.flatMap((word, i) => {
      if (!kept[i] && i !== k) return [];
      return [i + 1 < kept.length && !kept[i + 1] && i + 1 !== k ? { ...word, last: true } : word];
    })]]));
  });
  assert.ok(back.length > 5);
  assert.ok((await accused(back)).every(Boolean));
});
