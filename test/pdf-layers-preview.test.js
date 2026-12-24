// Camadas (#59): o que o app deixa numa página tem de ser o que a prévia mostra. O PDF.js do web/vendor responde a cada
// caso daqui: se ele for trocado e a regra mudar, este teste acusa. E a máscara de transparência que uma camada oculta escolhe.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openPdf, copyPages, PdfStream } from '../web/js/pdf-reader.js';
import { startRenderer, stopRenderer } from './helpers/pdfjs.js';
import { makeRawPdf } from './helpers/pdf.js';
import { buildPdf } from './helpers/qpdf.js';

let pdfjs;
before(async () => { await startRenderer(); pdfjs = await import('../web/vendor/pdfjs/pdf.min.js'); });
after(stopRenderer);

// O texto que o PDF.js mostra numa página, com as camadas dela.
async function previewText(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice() });
  try {
    const pdf = await task.promise;
    const config = await pdf.getOptionalContentConfig();
    const { fnArray, argsArray } = await (await pdf.getPage(1)).getOperatorList();
    const { OPS } = pdfjs;
    const open = [];
    let text = '';
    fnArray.forEach((fn, i) => {
      const args = argsArray[i];
      if (fn === OPS.beginMarkedContentProps) open.push(args[0] !== 'OC' || config.isVisible(args[1]));
      else if (fn === OPS.beginMarkedContent) open.push(true);
      else if (fn === OPS.endMarkedContent) open.pop();
      else if (fn === OPS.showText && open.every(Boolean)) text += `${args[0].map((glyph) => glyph?.unicode ?? '').join('')} `;
    });
    return text;
  } finally {
    await task.destroy();
  }
}

// Todo o texto do PDF que o app gera.
async function madeText(bytes) {
  const doc = await openPdf(bytes);
  const copy = copyPages(doc, [0]);
  const made = await openPdf(buildPdf([{ copy: { source: copy, page: copy.pages.get(0) } }]));
  let text = '';
  for (const num of made.entries.keys()) {
    const value = made.object(num);
    if (value instanceof PdfStream && !['Image', 'XML'].includes(value.dict.get('Subtype')?.value)) text += `${Buffer.from(await made.decode(value)).toString('latin1')}\n`;
  }
  return text;
}

const TEXT = (word, y) => `BT /F1 12 Tf 50 ${y} Td (${word}) Tj ET`;

// ---------- A regra ----------

const MARKED = 'BT /F1 12 Tf 50 700 Td (PAGINA) Tj ET /OC /c BDC BT /F1 12 Tf 50 600 Td (MARCA) Tj ET EMC /B Do';
// Uma página com a mesma camada em três lugares: no conteúdo, num bloco e numa anotação.
const page = ({ oc = '6 0 R', props = '/OCGs [6 0 R 8 0 R] /D << /OFF [6 0 R] >>', objects = {} }) => makeRawPdf({
  1: `<< /Type /Catalog /Pages 2 0 R ${props === null ? '' : `/OCProperties << ${props} >>`} >>`,
  2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> /Properties << /c ${oc} >> /XObject << /B 14 0 R >> >> /Contents 4 0 R /Annots [15 0 R] >>`,
  4: { data: MARKED },
  5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  6: '<< /Type /OCG /Name (Um) >>',
  8: '<< /Type /OCG /Name (Dois) >>',
  9: '<< /Type /OCG /Name (Fora da lista) >>',
  14: { dict: `/Type /XObject /Subtype /Form /BBox [0 0 600 700] /OC ${oc} /Resources << /Font << /F1 5 0 R >> >>`, data: 'BT /F1 12 Tf 50 500 Td (BLOCO) Tj ET' },
  15: `<< /Type /Annot /Subtype /Stamp /F 4 /Rect [100 100 200 120] /OC ${oc} /AP << /N 16 0 R >> >>`,
  16: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 100 20] /Resources << /Font << /F1 5 0 R >> >>', data: 'BT /F1 12 Tf 2 5 Td (ANOTACAO) Tj ET' },
  ...objects,
}).bytes;

const group = (dict) => ({ oc: '10 0 R', objects: { 10: `<< /Type /OCMD ${dict} >>` } });
const usage = (state) => ({ 6: `<< /Type /OCG /Name (Um) /Usage << /View << /ViewState /${state} >> >> >>` });
const nested = (levels) => `${'[/Not '.repeat(levels)}6 0 R${']'.repeat(levels)}`;
const AS = '/AS [<< /Event /View /Category [/View] /OCGs [6 0 R] >>]';

// O primeiro valor é o que a prévia mostra hoje: sem ele, os dois poderiam errar juntos (ou nada ser comparado).
const CASES = {
  'camada na lista /OFF': [false, {}],
  'camada sem nada': [true, { props: '/OCGs [6 0 R 8 0 R] /D << >>' }],
  '/OFF, e o /AS com ViewState /ON a religaria': [false, { props: `/OCGs [6 0 R 8 0 R] /D << /OFF [6 0 R] ${AS} >>`, objects: usage('ON') }],
  'ViewState /OFF sem /AS': [false, { props: '/OCGs [6 0 R 8 0 R] /D << >>', objects: usage('OFF') }],
  'ViewState /OFF com /AS': [false, { props: `/OCGs [6 0 R 8 0 R] /D << ${AS} >>`, objects: usage('OFF') }],
  'ViewState /OFF, e na lista /ON': [false, { props: '/OCGs [6 0 R 8 0 R] /D << /ON [6 0 R] >>', objects: usage('OFF') }],
  '/OFF de camada só de desenho técnico (/Intent /Design)': [false, { objects: { 6: '<< /Type /OCG /Name (Um) /Intent /Design >>' } }],
  '/Intent /Design no estado do PDF': [false, { props: '/OCGs [6 0 R 8 0 R] /D << /Intent /Design /OFF [6 0 R] >>' }],
  'BaseState /OFF': [false, { props: '/OCGs [6 0 R 8 0 R] /D << /BaseState /OFF >>' }],
  'BaseState /OFF e lista /ON': [true, { props: '/OCGs [6 0 R 8 0 R] /D << /BaseState /OFF /ON [6 0 R] >>' }],
  'BaseState /Unchanged': [true, { props: '/OCGs [6 0 R 8 0 R] /D << /BaseState /Unchanged >>' }],
  'nas listas /ON e /OFF': [false, { props: '/OCGs [6 0 R 8 0 R] /D << /ON [6 0 R] /OFF [6 0 R] >>' }],
  'camada fora da lista do PDF, com BaseState /OFF': [true, { oc: '9 0 R', props: '/OCGs [6 0 R] /D << /BaseState /OFF /OFF [9 0 R] >>' }],
  'PDF sem /D': [true, { props: '/OCGs [6 0 R]' }],
  'PDF sem a lista de camadas': [true, { props: '/D << /OFF [6 0 R] >>' }],
  'uma camada da lista sem leitura': [true, { props: '/OCGs [6 0 R 99 0 R] /D << /OFF [6 0 R] >>' }],
  'PDF sem tabela de camadas': [true, { props: null }],
  'grupo sem /OCGs': [true, group('')],
  'grupo com a lista vazia': [false, group('/OCGs []')],
  'AllOn com a lista vazia': [true, group('/OCGs [] /P /AllOn')],
  'grupo de uma camada só': [false, group('/OCGs 6 0 R')],
  'AnyOn, uma ligada': [true, group('/OCGs [6 0 R 8 0 R]')],
  'AnyOn, nenhuma ligada': [false, group('/OCGs [6 0 R] /P /AnyOn')],
  'AllOn, uma desligada': [false, group('/OCGs [8 0 R 6 0 R] /P /AllOn')],
  'AllOn, todas ligadas': [true, group('/OCGs [8 0 R] /P /AllOn')],
  'AnyOff, uma desligada': [true, group('/OCGs [8 0 R 6 0 R] /P /AnyOff')],
  'AnyOff, todas ligadas': [false, group('/OCGs [8 0 R] /P /AnyOff')],
  'AllOff, uma ligada': [false, group('/OCGs [6 0 R 8 0 R] /P /AllOff')],
  'AllOff, todas desligadas': [true, group('/OCGs [6 0 R] /P /AllOff')],
  'regra desconhecida': [true, group('/OCGs [6 0 R] /P /Nenhuma')],
  'grupo com camada fora da lista depois da desligada': [true, group('/OCGs [6 0 R 9 0 R]')],
  'AllOn com camada fora da lista antes da desligada': [true, group('/OCGs [9 0 R 6 0 R] /P /AllOn')],
  'AllOn com camada fora da lista depois da desligada': [false, group('/OCGs [6 0 R 9 0 R] /P /AllOn')],
  '/VE /Not': [true, group('/VE [/Not 6 0 R]')],
  '/VE /Not de uma ligada': [false, group('/VE [/Not 8 0 R]')],
  '/VE /And': [false, group('/VE [/And 8 0 R 6 0 R]')],
  '/VE /Or': [true, group('/VE [/Or 6 0 R 8 0 R]')],
  '/VE /Or, nenhuma ligada': [false, group('/VE [/Or 6 0 R]')],
  '/VE com expressão dentro': [true, group('/VE [/And 8 0 R [/Not 6 0 R]]')],
  '/VE vale mais que /OCGs': [true, group('/VE [/Not 6 0 R] /OCGs [6 0 R]')],
  '/VE vazia: vale o /OCGs': [false, group('/VE [] /OCGs [6 0 R]')],
  '/VE com regra desconhecida: vale o /OCGs': [false, group('/VE [/Xor 6 0 R] /OCGs [6 0 R]')],
  '/VE com camada fora da lista': [true, group('/VE [/And 9 0 R 6 0 R]')],
  '/VE com 9 níveis': [true, group(`/VE ${nested(9)}`)],
  '/VE com 10 níveis': [false, group(`/VE ${nested(10)}`)],
  '/VE com 11 níveis': [null, group(`/VE ${nested(11)}`)],
  '/VE com 12 níveis': [null, group(`/VE ${nested(12)}`)],
  'tipo desconhecido': [true, { oc: '10 0 R', objects: { 10: '<< /Type /Outro >>' } }],
  'camada que não existe no arquivo': [null, { oc: '99 0 R' }],
  'camada que não é um dicionário': [null, { oc: '10 0 R', objects: { 10: '[6 0 R]' } }],
  'null entre os operandos da marca': [false, { objects: { 4: { data: MARKED.replace('/c BDC', '/c null BDC') } } }],
  'grupo com regra de nome vazio': [false, group('/OCGs [6 0 R] /P /')],
  'grupo com regra de nome igual ao de uma função do JavaScript': [true, group('/OCGs [6 0 R] /P /toString')],
  'grupo com item nulo': [null, group('/OCGs [null 6 0 R]')],
};

test('camadas: em cada regra, fica o que a prévia mostra e sai o que ela esconde, no conteúdo, num bloco e numa anotação', async () => {
  const places = ['PAGINA', 'MARCA', 'BLOCO', 'ANOTACAO'];
  const wrong = [];
  for (const [name, [shown, options]] of Object.entries(CASES)) {
    const bytes = page(options);
    const [preview, made] = [await previewText(bytes), await madeText(bytes).catch((err) => `ERRO: ${err.message}`)];
    const [there, here] = [preview, made].map((text) => places.filter((word) => text.includes(word)).join(' '));
    if (!there.startsWith('PAGINA')) wrong.push(`${name}: a prévia não mostrou a página`);
    if (shown !== null && there !== (shown ? places.join(' ') : 'PAGINA')) wrong.push(`${name}: a prévia mostra "${there}"`);
    if (there !== here) wrong.push(`${name}: prévia "${there}", app "${here}"`);
  }
  assert.deepEqual(wrong, []);
});

test('camadas: com operandos a mais, valem os últimos, como na prévia; marca sem nome deixa a página em dúvida', async () => {
  const at = (content, objects = {}) => page({ objects: { 4: { data: `${TEXT('PAGINA', 700)} ${content} ${TEXT('DEPOIS', 200)}` }, ...objects } });
  for (const [name, bytes] of Object.entries({
    'número antes da marca': at(`0 /OC /c BDC ${TEXT('OCULTO', 600)} EMC`),
    'nome antes da marca': at(`/X /OC /c BDC ${TEXT('OCULTO', 600)} EMC`),
    'número antes do bloco': at('0 /B Do'),
    'ponto marcado com dados': at('/OC /c BDC /Nota << /T (OCULTO) >> DP /Nota MP EMC'),
  })) {
    const [preview, made] = [await previewText(bytes), await madeText(bytes)];
    for (const text of [preview, made]) assert.ok(text.includes('PAGINA') && text.includes('DEPOIS') && !/OCULTO|BLOCO/.test(text), name);
  }
  for (const content of [`/OC /c BDC /X << /A 1 >> BMC EMC ${TEXT('OCULTO', 600)}`, `/OC /c BDC /OC BDC EMC ${TEXT('OCULTO', 600)} EMC`]) {
    assert.deepEqual([...(await openPdf(at(content))).layers.doubt], [[0, 'conteúdo da página mal formado']], content);
  }
});

test('camadas: o null entre operandos não muda os outros operadores do conteúdo refeito', async () => {
  const kept = ['[(DEPOIS) null -20 (FIM)] TJ', '[3 null 2] 0 d', '/Cor null cs', '0.5 null scn', '/Outro null Do', '1 0 null 0 1 5 5 cm', '10 10 null 20 20 re'];
  const text = await madeText(page({ objects: {
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> /Properties << /c 6 0 R >> /ColorSpace << /Cor [/Separation /Tinta /DeviceGray << /FunctionType 2 /Domain [0 1] /C0 [1] /C1 [0] /N 1 >>] >> /XObject << /B 14 0 R /Outro 17 0 R >> >> /Contents 4 0 R >>',
    4: { data: `/OC /c null BDC ${TEXT('OCULTO', 600)} EMC /B null Do ${kept.slice(1).join(' ')} f BT /F1 12 Tf 50 500 Td ${kept[0]} ET` },
    17: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 9 9]', data: '0 0 1 1 re f' },
  } }));
  for (const piece of kept) assert.ok(text.includes(piece), piece);
  assert.ok(!/OCULTO|BLOCO|\/B\b/.test(text), 'a camada oculta, na marca e no bloco');
});

test('camadas: expressão pequena que se multiplica a cada nível não prende a abertura', async () => {
  const lists = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [20 + i, `[/And ${(i < 8 ? `${21 + i} 0 R ` : '8 0 R ').repeat(60)}]`]));
  const doc = await openPdf(page({ ...group('/VE 20 0 R'), objects: { ...group('/VE 20 0 R').objects, ...lists } }));
  assert.deepEqual([...doc.layers.doubt], [[0, 'conteúdos demais']]);
});

// ---------- A máscara escolhida na camada oculta ----------

const MASK = '<< /Type /ExtGState /SMask << /Type /Mask /S /Luminosity /G 20 0 R >> >>';
const masked = (content, objects = {}) => page({ objects: {
  3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> /Properties << /c 6 0 R /v 8 0 R >> /ExtGState << /M ${MASK} /N << /SMask /None >> /E << /ca 0.5 >> >> /XObject << /B 21 0 R >> >> /Contents 4 0 R >>`,
  4: { data: `${TEXT('PAGINA', 700)} ${content}` },
  20: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 600 800] /Group << /S /Transparency /CS /DeviceGray >> /Resources << /Font << /F1 5 0 R >> >>', data: `1 g ${TEXT('SEGREDO', 300)}` },
  21: { dict: `/Type /XObject /Subtype /Form /BBox [0 0 600 800] /Resources << /Properties << /c 6 0 R >> /ExtGState << /M ${MASK} >> >>`, data: '/OC /c BDC q /M gs 0 0 600 800 re f Q EMC' },
  ...objects,
} });
const FILL = '0 0 600 800 re f';

test('máscara escolhida só dentro da camada oculta: sai, com o que ela guarda, e o resto da página fica', async () => {
  for (const [name, content] of Object.entries({
    'com q e Q': `/OC /c BDC q /M gs ${FILL} Q EMC ${TEXT('DEPOIS', 500)}`,
    'q de dentro de outro q': `/OC /c BDC q /M gs q ${FILL} Q ${FILL} Q EMC ${TEXT('DEPOIS', 500)}`,
    'num bloco à vista': `/B Do ${TEXT('DEPOIS', 500)}`,
    'a camada vai até o fim da página': `${TEXT('DEPOIS', 500)} /OC /c BDC /M gs ${FILL}`,
  })) {
    const text = await madeText(masked(content));
    assert.ok(text.includes('PAGINA') && text.includes('DEPOIS'), name);
    assert.ok(!text.includes('SEGREDO'), `${name}: a máscara foi junto`);
  }
});

test('máscara que continua valendo depois da camada oculta: a página fica em dúvida', async () => {
  for (const [name, content] of Object.entries({
    'Q depois da camada': `q /OC /c BDC /M gs ${FILL} EMC Q ${TEXT('DEPOIS', 500)}`,
    'com um desenho à vista antes do Q': `q /OC /c BDC /M gs ${FILL} EMC ${FILL} Q`,
    'sem q': `/OC /c BDC /M gs ${FILL} EMC ${TEXT('DEPOIS', 500)}`,
  })) {
    const doc = await openPdf(masked(content));
    assert.deepEqual([...doc.layers.doubt], [[0, 'máscara escolhida numa camada oculta']], name);
  }
});

test('máscara fora da camada oculta, ou estilo sem máscara dentro dela: a página continua normal', async () => {
  for (const [name, content, kept] of [
    ['camada à vista', `/OC /v BDC q /M gs ${FILL} Q EMC`, true],
    ['escolhida antes da camada', `q /M gs ${FILL} /OC /c BDC ${TEXT('OCULTO', 400)} EMC Q`, true],
    ['só a opacidade', `/OC /c BDC /E gs ${FILL} EMC ${TEXT('DEPOIS', 500)}`, false],
  ]) {
    const text = await madeText(masked(content));
    assert.ok(text.includes('PAGINA') && !text.includes('OCULTO'), name);
    assert.equal(text.includes('SEGREDO'), kept, name);
  }
});
