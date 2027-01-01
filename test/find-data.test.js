// Busca de dados para tarjar (find-data.js): padrões brasileiros, dígitos verificadores, falsos positivos comuns
// e a área de cada dado na página.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findSensitive, findAddresses, findInPieces, padRect, validCpf, validCnpj, validLuhn } from '../web/js/find-data.js';

const found = (text) => findSensitive(text).map(({ type, value }) => `${type}:${value}`);

test('CPF: válido com e sem pontuação; dígito errado e números repetidos não', () => {
  assert.ok(validCpf('529.982.247-25') && validCpf('52998224725'));
  assert.ok(!validCpf('529.982.247-26') && !validCpf('111.111.111-11') && !validCpf('1234567890'));
  assert.deepEqual(found('CPF: 529.982.247-25, ou 52998224725, ou 529982247-25.'), ['cpf:529.982.247-25', 'cpf:52998224725', 'cpf:529982247-25']);
  assert.deepEqual(found('CPF 529.982.247-26 e 111.111.111-11'), []);
});

test('CNPJ: numérico e alfanumérico (Receita, 2026), com o dígito verificador', () => {
  assert.ok(validCnpj('11.222.333/0001-81') && validCnpj('11222333000181'));
  // Exemplo oficial de CNPJ alfanumérico da Receita Federal.
  assert.ok(validCnpj('12.ABC.345/01DE-35') && validCnpj('12ABC34501DE35'));
  assert.ok(!validCnpj('11.222.333/0001-82') && !validCnpj('12.ABC.345/01DE-36') && !validCnpj('00.000.000/0000-00'));
  assert.deepEqual(found('CNPJ 11.222.333/0001-81; 11222333000181; filial 12.ABC.345/01DE-35'),
    ['cnpj:11.222.333/0001-81', 'cnpj:11222333000181', 'cnpj:12.ABC.345/01DE-35']);
  // Alfanumérico sem pontuação poderia ser qualquer palavra: só com a máscara.
  assert.deepEqual(found('código 12ABC34501DE35'), []);
});

test('e-mail, telefone (com DDD, +55, celular e fixo), CEP e cartão (Luhn)', () => {
  assert.deepEqual(found('maria.silva+teste@exemplo.com.br'), ['email:maria.silva+teste@exemplo.com.br']);
  assert.deepEqual(found('(11) 91234-5678, +55 21 3333-4444, 11 98765-4321, 3333-4444 e 91234-5678'),
    ['telefone:(11) 91234-5678', 'telefone:+55 21 3333-4444', 'telefone:11 98765-4321', 'telefone:3333-4444', 'telefone:91234-5678']);
  assert.deepEqual(found('(01) 91234-5678 e (10) 3333-4444'), [], 'DDD com zero não existe');
  assert.deepEqual(found('CEP 01310-100, CEP: 01310100 e 01.310-100'), ['cep:01310-100', 'cep:01310100', 'cep:01.310-100']);
  assert.ok(validLuhn('4111 1111 1111 1111') && !validLuhn('4111 1111 1111 1112'));
  assert.deepEqual(found('4111 1111 1111 1111, 5555-5555-5555-4444 e 4111111111111112'), ['cartao:4111 1111 1111 1111', 'cartao:5555-5555-5555-4444']);
});

test('falsos positivos comuns: processo, datas, valores, protocolo, boleto e número dentro de outro maior', () => {
  const texts = [
    'Processo nº 0001234-56.2026.8.26.0100',
    'Data: 16/10/2026, 2026-10-16 e 16.10.2026',
    'Valor: R$ 1.234.567,89 e R$ 52.998,22',
    'Protocolo 2026/123456 e matrícula 1234567',
    'Linha digitável 23793.38128 60082.677139 66000.063305 9 86650000010000',
    'Código 152998224725 e 5299822472500', // o CPF 52998224725 dentro de um número maior
    'Hora 10:30 e página 1-3',
  ];
  for (const text of texts) assert.deepEqual(found(text), [], text);
});

test('sem sobreposição: o CPF não aparece também como telefone, e o texto original volta como estava', () => {
  const results = findSensitive('CPF 529.982.247-25');
  assert.equal(results.length, 1);
  assert.equal(results[0].value, '529.982.247-25');
  assert.equal(results[0].start, 4);
});

// Trechos de uma linha (como vêm do layout do Word ou do PDF.js), com a posição de cada letra.
function piece(str, x0, charWidth, y0 = 0.1, y1 = 0.12) {
  return { str, xs: Array.from({ length: str.length + 1 }, (_, i) => x0 + i * charWidth), y0, y1 };
}

test('área do dado: só os caracteres dele, mesmo quando o dado está dividido em trechos', () => {
  const size = { width: 600, height: 800 };
  // "CPF: " e o número em dois trechos colados (ex.: negrito e normal), e outra linha mais abaixo.
  const pieces = [piece('CPF: ', 0.1, 0.01), piece('529.982.', 0.15, 0.01), piece('247-25 fim', 0.23, 0.01), piece('E-mail a@b.com', 0.1, 0.01, 0.2, 0.22)];
  const results = findInPieces(pieces, size);
  assert.deepEqual(results.map((r) => `${r.type}:${r.value}`), ['cpf:529.982.247-25', 'email:a@b.com']);
  const cpf = results[0].rect;
  assert.ok(Math.abs(cpf.x0 - 0.15) < 1e-9 && Math.abs(cpf.x1 - 0.29) < 1e-9, JSON.stringify(cpf));
  assert.deepEqual([cpf.y0, cpf.y1], [0.1, 0.12]);
  assert.ok(Math.abs(results[1].rect.x0 - 0.17) < 1e-9, 'o e-mail começa depois de "E-mail "');
});

test('palavras do OCR separadas por espaço viram um texto só; palavras longe não se juntam ao número', () => {
  const size = { width: 1000, height: 1000 };
  // "CPF" e o número em palavras separadas por um espaço visível.
  const words = [piece('CPF', 0.1, 0.01), piece('529.982.247-25', 0.15, 0.01)];
  assert.deepEqual(findInPieces(words, size).map((r) => r.value), ['529.982.247-25']);
  // "529.982" e "247-25" muito afastados (outra coluna): não formam um CPF.
  const columns = [piece('529.982.', 0.1, 0.01), piece('247-25', 0.6, 0.01)];
  assert.deepEqual(findInPieces(columns, size), []);
});

test('número que o OCR partiu na pontuação, com um vão entre as palavras, continua sendo achado', () => {
  const size = { width: 1000, height: 1000 };
  // "529.982" e ".247-25," com um vão de uma letra (o Tesseract partiu o CPF no ponto).
  const cpf = findInPieces([piece('CPF', 0.1, 0.01), piece('529.982', 0.14, 0.01), piece('.247-25,', 0.22, 0.01)], size);
  assert.deepEqual(cpf.map((r) => r.value), ['529.982.247-25']);
  assert.ok(Math.abs(cpf[0].rect.x0 - 0.14) < 1e-9 && Math.abs(cpf[0].rect.x1 - 0.29) < 1e-9, JSON.stringify(cpf[0].rect));
  // Partido depois do ponto ("529.982." e "247-25"), também.
  assert.deepEqual(findInPieces([piece('529.982.', 0.1, 0.01), piece('247-25', 0.19, 0.01)], size).map((r) => r.value), ['529.982.247-25']);
  // Sem pontuação no corte, números separados continuam separados.
  assert.deepEqual(findInPieces([piece('529982', 0.1, 0.01), piece('24725', 0.17, 0.01)], size), []);
});

test('palavras do OCR numa linha um pouco torta: a linha que o OCR leu junta o CPF, mesmo descendo ao longo dela', () => {
  const size = { width: 1000, height: 1000 };
  // Linha torta 2°: cada palavra uns 0,02 abaixo da anterior, mais que a altura das letras (0,02). Pela altura, "CPF:",
  // "529.982" e ".247-25" ficam em linhas diferentes; e a linha de baixo começa mais acima do que acaba esta.
  const tilted = [
    { ...piece('Nome', 0.1, 0.01, 0.1, 0.12), line: 0 }, { ...piece('CPF:', 0.3, 0.01, 0.12, 0.14), line: 0 },
    { ...piece('529.982', 0.5, 0.01, 0.14, 0.16), line: 0 }, { ...piece('.247-25', 0.58, 0.01, 0.16, 0.18), line: 0 },
    { ...piece('Outra', 0.1, 0.01, 0.15, 0.17), line: 1 },
  ];
  const found = findInPieces(tilted, size);
  assert.deepEqual(found.map((r) => `${r.type}:${r.value}`), ['cpf:529.982.247-25']);
  assert.deepEqual([found[0].rect.y0, found[0].rect.y1], [0.14, 0.18], 'a área vai só da altura das palavras do CPF');
  // Sem a linha do OCR, pela altura, o CPF não se junta (como antes).
  assert.deepEqual(findInPieces(tilted.map(({ line, ...rest }) => rest), size), []);
  // O vão entre as palavras é medido pela altura delas, não pela da linha torta inteira: "CPF" e o número continuam
  // separados por um espaço (colados, "CPF529.982.247-25" não seria achado).
  assert.equal(findInPieces([{ ...piece('CPF', 0.1, 0.01, 0.1, 0.12), line: 0 }, { ...piece('529.982.247-25', 0.14, 0.01, 0.13, 0.15), line: 0 }], size)[0]?.value, '529.982.247-25');
});

// Palavras de uma linha lida por OCR, com letras de 0,01 numa linha de 0,02 de altura: [texto, vão antes dela em alturas].
function ocrLine(...list) {
  let x = 0.1;
  return list.map(([str, gap = 0.5]) => {
    const word = { ...piece(str, x + gap * 0.02, 0.01), line: 0 };
    x = word.xs.at(-1);
    return word;
  });
}
const SQUARE = { width: 1000, height: 1000 };
const inOcr = (...list) => findInPieces(ocrLine(...list), SQUARE, { ocr: true });
const names = (list) => list.map(({ type, value }) => `${type}:${value}`);

test('texto lido por OCR (#107): a palavra que termina como endereço da internet é sugerida, mesmo sem o "@"', () => {
  assert.deepEqual(names(inOcr(['amarildo@exemplo.com'])), ['email:amarildo@exemplo.com']);
  assert.deepEqual(names(inOcr(['amarildoGexemplo.com'])), ['site:amarildoGexemplo.com']);
  assert.deepEqual(names(inOcr(['contato&exemplo.com.br'])), ['site:contato&exemplo.com.br']);
  assert.deepEqual(inOcr(['www.exemplo.com.br']), []);
  assert.deepEqual(inOcr(['nota.pdf']), []);
  const address = (text) => findAddresses(text).map(({ start, end }) => text.slice(start, end));
  for (const good of ['ana(Dexemplo.org', 'anaQexemplo.net', 'contatoOprefeitura.gov.br', 'paulo99&usp.br', 'MARCIAGEXEMPLO.COM.BR', 'joao_s(&correio.net']) assert.deepEqual(address(`Fale com ${good} hoje`), [good]);
  assert.deepEqual(address('E-mail:anaGexemplo.com; (rgomes(Descola.com), "beto&loja.com.br". leoGa.com;biaGb.com'), ['anaGexemplo.com', 'rgomes(Descola.com', 'beto&loja.com.br', 'leoGa.com', 'biaGb.com']);
  for (const other of ['http://exemplo.com', 'https://www.exemplo.com.br/ajuda', 'Site:www.exemplo.com', '(www.exemplo.com)', 'exemplo.com/ajuda', 'casa.Com isso', 'R$ 1.234,56', 'art.5', '12.345.br', 'foto.jpg', 'S.A.', 'fim.', '.com']) assert.deepEqual(address(other), [], other);
});

test('texto que não veio do OCR: só o e-mail com "@", como antes', () => {
  for (const text of ['amarildoGexemplo.com', 'contato&exemplo.com.br', 'exemplo.com']) assert.deepEqual(findInPieces([piece(text, 0.1, 0.01)], SQUARE), []);
  assert.deepEqual(names(findInPieces([piece('amarildo@exemplo.com', 0.1, 0.01)], SQUARE)), ['email:amarildo@exemplo.com']);
});

test('endereço que o OCR partiu em mais de uma palavra: a área cobre do começo ao fim', () => {
  const cases = [
    [['atendimento'], ['&prefeitura.gov.br', 0.3]], [['contato'], ['Q&exemplo.com.br', 0.41]], [['contato'], ['Qexemplo.com.br', 0.35]],
    [['atendimento'], ['O&prefeitura.gov.br', 0.26]], [['amarildo&'], ['exemplo.com', 0.27]], [['amarildoQ&'], ['exemplo.com', 0.38]], [['ana(D'], ['exemplo.com', 0.4]],
    [['amarildo'], ['@exemplo.com', 0.5]], [['amarildo'], ['@', 0.5], ['exemplo.com', 0.5]], [['anaGexemplo'], ['.com.br', 0.5]], [['anaGexemplo.'], ['com', 0.2]],
    [['joao.'], ['souza22(Dcorreio.net', 0.24]], [['joao'], ['souza22Gcorreio.net', 0.04]],
  ];
  for (const parts of cases) {
    const line = ocrLine(['Enviar'], ['para'], ...parts.map(([str, gap]) => [str, gap ?? 0.5]), ['até'], ['sexta-feira']);
    const label = JSON.stringify(parts);
    const [only, ...rest] = findInPieces(line, SQUARE, { ocr: true });
    assert.deepEqual(rest, [], label);
    assert.equal(only?.value, parts.map(([str]) => str).join(''), label);
    assert.ok(Math.abs(only.rect.x0 - line[2].xs[0]) < 1e-9 && Math.abs(only.rect.x1 - line[1 + parts.length].xs.at(-1)) < 1e-9, label);
  }
  // Com o "@" lido e só o fim do e-mail achado, vale o endereço inteiro, uma vez só.
  assert.deepEqual(names(inOcr(['(joao.'], ['souza22@correio.net)', 0.24])), ['email:joao.souza22@correio.net']);
  // Palavras de verdade, separadas por um espaço comum, ficam de fora.
  assert.deepEqual(names(inOcr(['Contato.'], ['anaGexemplo.com', 0.4], ['conferido', 0.4])), ['site:anaGexemplo.com']);
  assert.deepEqual(names(inOcr(['Silva'], ['&', 0.4], ['Souza', 0.4], ['anaGexemplo.com', 0.4])), ['site:anaGexemplo.com']);
});

test('texto lido por OCR: CPF, CNPJ, telefone, CEP, cartão e e-mail continuam como antes, também ao lado de um endereço', () => {
  const data = [['529.982.247-25'], ['11.222.333/0001-81'], ['(11)'], ['91234-5678'], ['CEP'], ['01310-100'], ['4111'], ['1111'], ['1111'], ['1111'], ['ana@exemplo.com,beto@exemplo.com']];
  const before = findInPieces(ocrLine(...data), SQUARE);
  assert.deepEqual(names(before), ['cpf:529.982.247-25', 'cnpj:11.222.333/0001-81', 'telefone:(11) 91234-5678', 'cep:01310-100', 'cartao:4111 1111 1111 1111', 'email:ana@exemplo.com', 'email:beto@exemplo.com']);
  assert.deepEqual(findInPieces(ocrLine(...data), SQUARE, { ocr: true }), before);
  assert.deepEqual(names(inOcr(['529.982'], ['.247-25', 0.5], ['Qexemplo.com.br', 0.4])), ['cpf:529.982.247-25', 'site:Qexemplo.com.br']);
});

// Os vãos de um espaço apertado ao de um espaço largo, em alturas de letra.
const GAPS = [0.24, 0.3, 0.4, 0.5, 0.6];
// As palavras com o mesmo vão antes de cada uma, e o que é sugerido, com e sem a leitura do OCR.
const spaced = (gap, words) => ocrLine(...words.map((str) => [str, gap]));
// A área vai do começo da palavra first ao fim da palavra last.
const spans = (found, line, first, last) => Math.abs(found.rect.x0 - line[first].xs[0]) < 1e-9 && Math.abs(found.rect.x1 - line[last].xs.at(-1)) < 1e-9;

test('texto lido por OCR: o endereço continua sugerido com a palavra seguinte, que fica de fora', () => {
  for (const gap of GAPS) {
    for (const [words, value] of [
      [['anaGexemplo.com', 'Quando'], 'anaGexemplo.com'], [['anaGexemplo.com', '(Outro)'], 'anaGexemplo.com'],
      [['anaGexemplo.com', '&', 'outro'], 'anaGexemplo.com'], [['ana', '@exemplo.com', 'Quando'], 'ana@exemplo.com'],
    ]) {
      const line = spaced(gap, words);
      const found = findInPieces(line, SQUARE, { ocr: true });
      const label = `${JSON.stringify(words)} ${gap}`;
      assert.deepEqual(found.map(({ value: v }) => v), [value], label);
      assert.ok(spans(found[0], line, 0, value.length > words[0].length ? 1 : 0), label);
    }
    // Completar o fim do endereço continua valendo.
    assert.deepEqual(names(inOcr(['anaGexemplo.com'], ['.br', gap], ['Quando', gap])), ['site:anaGexemplo.com.br'], String(gap));
    // Com o "@" lido, como sem a leitura do OCR.
    for (const words of [['ana@exemplo.com', 'Quando'], ['ana@exemplo.com', '&', 'outro'], ['ana@exemplo.com', '(Outro)']]) {
      assert.deepEqual(names(findInPieces(spaced(gap, words), SQUARE, { ocr: true })), ['email:ana@exemplo.com'], `${JSON.stringify(words)} ${gap}`);
    }
  }
});

test('texto lido por OCR: o e-mail com o "@" não engole a palavra vizinha, e dois e-mails com vírgula são dois', () => {
  for (const gap of GAPS) {
    for (const [words, expected] of [
      [['Enviar', 'para', 'Queiroz@exemplo.com'], ['email:Queiroz@exemplo.com']], [['Joao', 'Quadros', 'Queiroz@exemplo.com'], ['email:Queiroz@exemplo.com']],
      [['Silva', '&', 'ana@exemplo.com'], ['email:ana@exemplo.com']], [['Ola,', 'ana@exemplo.com'], ['email:ana@exemplo.com']],
      [['ana@exemplo.com,', 'beto@exemplo.com'], ['email:ana@exemplo.com', 'email:beto@exemplo.com']],
    ]) {
      const label = `${JSON.stringify(words)} ${gap}`;
      const found = findInPieces(spaced(gap, words), SQUARE, { ocr: true });
      assert.deepEqual(names(found), expected, label);
      assert.deepEqual(found, findInPieces(spaced(gap, words), SQUARE), `${label}: como sem a leitura do OCR`);
    }
    // Sem o "@", dois endereços com vírgula também são dois.
    assert.deepEqual(names(inOcr(['anaGexemplo.com,'], ['betoGexemplo.com', gap])), ['site:anaGexemplo.com', 'site:betoGexemplo.com'], String(gap));
  }
  assert.deepEqual(names(inOcr(['anaGexemplo.com,betoGexemplo.com'])), ['site:anaGexemplo.com', 'site:betoGexemplo.com']);
  // O ponto colado e o vão curto são a prova de que a leitura partiu o e-mail.
  assert.deepEqual(names(inOcr(['(joao.'], ['souza22@correio.net)', 0.24])), ['email:joao.souza22@correio.net']);
});

test('texto lido por OCR: o endereço não inclui um CPF, CNPJ, telefone, CEP ou cartão da mesma linha', () => {
  const data = [[['529.982.247-25'], 'cpf:529.982.247-25'], [['11.222.333/0001-81'], 'cnpj:11.222.333/0001-81'], [['(11)', '91234-5678'], 'telefone:(11) 91234-5678'],
    [['91234-5678'], 'telefone:91234-5678'], [['CEP', '01310-100'], 'cep:01310-100'], [['4111', '1111', '1111', '1111'], 'cartao:4111 1111 1111 1111'], [['529.982', '.247-25'], 'cpf:529.982.247-25']];
  for (const gap of GAPS) {
    for (const [words, datum] of data) {
      for (const [address, value, type] of [['Queiroz@exemplo.com', 'Queiroz@exemplo.com', 'email'], ['QueirozGexemplo.com', 'QueirozGexemplo.com', 'site'], ['Qexemplo.com.br', 'Qexemplo.com.br', 'site']]) {
        const line = spaced(gap, [...words, address]);
        const label = `${JSON.stringify([...words, address])} ${gap}`;
        const found = findInPieces(line, SQUARE, { ocr: true });
        assert.deepEqual(names(found), [datum, `${type}:${value}`], label);
        assert.ok(spans(found[1], line, words.length, words.length), label);
        assert.deepEqual(found[0], findInPieces(line, SQUARE)[0], `${label}: o mesmo de antes`);
      }
    }
  }
  for (const text of ['529.982.247-25,anaGexemplo.com', '529.982.247-25;anaGexemplo.com', 'CPF:529.982.247-25,anaGexemplo.com']) {
    const found = inOcr([text]);
    assert.deepEqual(names(found), ['cpf:529.982.247-25', 'site:anaGexemplo.com'], text);
    assert.ok(found[1].rect.x0 > found[0].rect.x1, text);
  }
});

test('texto lido por OCR: o site partido pela leitura ("http://", "www.") continua de fora', () => {
  for (const gap of GAPS) {
    for (const words of [['http://', 'exemplo.com'], ['https://', 'exemplo.com.br'], ['http:', '//exemplo.com'], ['www.', 'exemplo.com.br'], ['Site:', 'www.', 'exemplo.com']]) {
      assert.deepEqual(findInPieces(spaced(gap, words), SQUARE, { ocr: true }), [], `${JSON.stringify(words)} ${gap}`);
    }
    // O e-mail ao lado continua.
    assert.deepEqual(names(inOcr(['www.', 0.5], ['exemplo.com.br', gap], ['anaGexemplo.com', 0.5])), ['site:anaGexemplo.com'], String(gap));
  }
});

test('dado depois de um número e da pontuação em trechos separados: continua sugerido, com e sem a leitura do OCR', () => {
  for (const gap of GAPS) for (const ocr of [false, true]) {
    for (const [words, expected] of [
      [['529.982.247-25', '/', '111.444.777-35'], ['cpf:529.982.247-25', 'cpf:111.444.777-35']], [['45', '-', '01310-100'], ['cep:01310-100']],
      [['91234-5678', '/', '91234-9999'], ['telefone:91234-5678', 'telefone:91234-9999']], [['Item 3', '.', '529.982.247-25'], ['cpf:529.982.247-25']],
    ]) {
      const line = ocrLine([words[0]], [words[1], 0], [words[2], gap]);
      assert.deepEqual(names(findInPieces(line, SQUARE, { ocr })), expected, `${JSON.stringify(words)} ${gap} ${ocr}`);
    }
  }
});

test('texto lido por OCR: dois endereços separados por barra ou dois-pontos são dois', () => {
  for (const sign of ['/', ':']) {
    assert.deepEqual(names(inOcr([`anaGexemplo.com${sign}betoGexemplo.com`])), ['site:anaGexemplo.com', 'site:betoGexemplo.com']);
    assert.deepEqual(names(inOcr([`E-mail:anaGexemplo.com${sign}betoGexemplo.com`])), ['site:anaGexemplo.com', 'site:betoGexemplo.com']);
  }
  for (const other of ['exemplo.com/ajuda', 'www.exemplo.com/outro.com', 'http://exemplo.com/outro.com']) assert.deepEqual(inOcr([other]), [], other);
});

test('texto lido por OCR: o endereço partido no "@" mal lido ou no último ponto é coberto inteiro', () => {
  for (const gap of GAPS) {
    for (const words of [['amarildoG', 'exemplo.com'], ['anaGexemplo.', 'com'], ['ana(Dexemplo.', 'com.br'], ['contato&exemplo.', 'com.br']]) {
      const line = spaced(gap, ['Enviar', ...words, 'hoje']);
      const found = findInPieces(line, SQUARE, { ocr: true });
      assert.deepEqual(names(found), [`site:${words.join('')}`], `${words} ${gap}`);
      assert.ok(spans(found[0], line, 1, 2), `${words} ${gap}`);
    }
    // Com o espaço comum, texto corrido fica de fora.
    if (gap >= 0.3) for (const words of [['papel,', 'etc.', 'com', 'ele'], ['Foi', 'para', 'casa.', 'com', 'ela'], ['no', 'site', 'exemplo.com']]) {
      assert.deepEqual(names(findInPieces(spaced(gap, words), SQUARE, { ocr: true })), words.at(-1) === 'exemplo.com' ? ['site:exemplo.com'] : [], `${words} ${gap}`);
    }
    for (const words of [['ana@exemplo.', 'com'], ['ana@exemplo.', 'com.br']]) {
      const line = spaced(gap, ['Enviar', ...words, 'hoje']);
      const found = findInPieces(line, SQUARE, { ocr: true });
      assert.deepEqual(found.map(({ value }) => value), [words.join('')], `${words} ${gap}`);
      assert.ok(spans(found[0], line, 1, 2), `${words} ${gap}`);
    }
    // O e-mail já achado nunca perde letras quando o endereço cresce.
    const line = ocrLine(['joao.1.'], ['234@exemplo.com', gap], ['.br', gap]);
    const [only, ...rest] = findInPieces(line, SQUARE, { ocr: true });
    assert.ok(!rest.length && spans(only, line, 0, 2), `${only?.value} ${gap}`);
  }
});

test('texto lido por OCR: a busca de endereços leva um tempo que cresce em linha reta', () => {
  const time = (text) => { const start = performance.now(); findAddresses(text); return performance.now() - start; };
  for (const text of ['!'.repeat(60000) + 'a', ':'.repeat(60000) + 'a.com', ','.repeat(60000) + 'a.com', 'a,'.repeat(30000) + 'a.com', 'a.'.repeat(30000) + 'b.com', 'a.com/'.repeat(10000) + 'b.com', 'www.a.com/'.repeat(6000) + 'b.com', '/'.repeat(60000) + 'a.com']) {
    time(text.slice(0, 100));
    assert.ok(time(text) < 300, `${text.slice(0, 4)}...: ${time(text).toFixed(0)} ms`);
  }
});

test('trecho marcado como inteiro (loose): a área do dado é o trecho todo, e o trecho seguinte não gruda nele', () => {
  const size = { width: 1, height: 1 };
  const made = (str, x0, x1, more) => ({ str, xs: Array.from({ length: str.length + 1 }, (_, i) => x0 + ((x1 - x0) * i) / str.length), y0: 0.1, y1: 0.12, ...more });
  const line = (more) => [made('Nome do dono 529.982.247-25', 0.1, 0.6, more), made('Rua', 0.5, 0.55)];
  const [found] = findInPieces(line({ loose: true }), size);
  assert.equal(found.value, '529.982.247-25');
  assert.ok(Math.abs(found.rect.x0 - 0.1) < 1e-9 && Math.abs(found.rect.x1 - 0.6) < 1e-9);
  const back = findInPieces(line({ loose: true }).map((piece) => ({ ...piece, xs: piece.xs.map((x) => 1 - x) })), size);
  assert.ok(Math.abs(back[0].rect.x0 - 0.4) < 1e-9 && Math.abs(back[0].rect.x1 - 0.9) < 1e-9);
  // Sem a marca, só o dado.
  const [usual] = findInPieces([made('Nome do dono 529.982.247-25', 0.1, 0.6)], size);
  assert.ok(usual.rect.x0 > 0.3);
});

test('margem da tarja: cresce em volta, proporcional à altura, sem sair da página', () => {
  const rect = padRect({ x0: 0.5, y0: 0.1, x1: 0.6, y1: 0.12 }, { width: 1000, height: 1000 }, 0.5);
  assert.ok(Math.abs(rect.y0 - 0.09) < 1e-9 && Math.abs(rect.y1 - 0.13) < 1e-9 && Math.abs(rect.x0 - 0.49) < 1e-9);
  assert.deepEqual(padRect({ x0: 0, y0: 0, x1: 1, y1: 1 }, { width: 1, height: 1 }), { x0: 0, y0: 0, x1: 1, y1: 1 });
});
