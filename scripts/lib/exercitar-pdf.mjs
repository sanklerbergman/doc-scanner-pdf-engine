// O que o app faz com um PDF, sem o navegador: abrir (com os avisos e os campos do formulário), juntar, dividir,
// comprimir, acrescentar a camada do OCR (com palavras simuladas), acrescentar edições (formas e desenho, como as da
// tela cheia), preencher todos os campos e acrescentar uma assinatura sem reescrever o arquivo (só a estrutura, com o
// espaço reservado: a chave não muda nada nela).
// Cada PDF gerado é reaberto pelo próprio leitor e, se pedido, passa pelo qpdf --check.
// Usado pela varredura (varrer-pdfs.mjs) e pelo fuzzing (fuzz-pdf.mjs), sempre dentro de um Worker com tempo e
// memória limitados (isolar.mjs): um PDF que trava o leitor derruba só o Worker dele.
//
// Resultado: 'ok', 'recusado' (o leitor recusou com PdfError e mensagem clara, como o app mostra) ou 'erro'
// (qualquer outra exceção, ou falha depois de abrir: no app, isso é "Algo deu errado").
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parentPort } from 'node:worker_threads';
import { openPdf, copyPages, PdfError } from '../../web/js/pdf-reader.js';
import { unusedObjects } from '../../web/js/pdf-usage.js';
import { cleanImages } from '../../web/js/pdf-images.js';
import { pagesToDraw, hiddenLeft } from '../../web/js/pdf-view.js';
import { compressObjects, compressibleBytes } from '../../web/js/pdf-compress.js';
import { buildPdf, layoutPage } from '../../web/js/pdf.js';
import { appendBlocker, buildAppendToSign } from '../../web/js/pdf-append.js';
import { rotateEdits } from '../../web/js/edits.js';
import { readForm, formatTyped } from '../../web/js/pdf-form.js';
import { storeImage, flateImage, rubricFromStrokes, rubricEdit } from '../../web/js/edit-media.js';

// O app recodifica as imagens num canvas; aqui, toda imagem vira o mesmo JPEG pequeno. Basta para passar pela
// leitura das imagens (descompactar, preditores, cores) e pela montagem do PDF com objetos trocados.
const SMALL_JPEG = new Uint8Array(readFileSync(new URL('../../test/fixtures/gray-16x24.jpg', import.meta.url)));
const encode = async () => ({ data: SMALL_JPEG, width: 16, height: 24 });

class OutputError extends Error {}

// Palavras de um OCR simulado: passam pela camada de texto invisível das páginas escaneadas.
const WORDS = [
  { text: 'Texto', x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.14, baseline: 0.135, size: 0.04, last: false },
  { text: '(reconhecido)', x0: 0.32, y0: 0.1, x1: 0.6, y1: 0.14, baseline: 0.135, size: 0.04, last: true },
];

// Edições simuladas (edits.js): as formas e o desenho da fase 1 e o texto da fase 2 (com fonte nos recursos), que viram
// conteúdo da página, com recursos de nomes novos.
const EDITS = [
  { type: 'rect', x0: 0.1, y0: 0.2, x1: 0.4, y1: 0.3, color: '#dc2626', width: 2 },
  { type: 'arrow', x0: 0.2, y0: 0.5, x1: 0.6, y1: 0.6, color: '#1d4ed8', width: 2, from: [0.06, 0.88], to: [0.94, 0.12] },
  { type: 'check', x0: 0.6, y0: 0.1, x1: 0.65, y1: 0.14, color: '#15803d', width: 2 },
  { type: 'cross', x0: 0.7, y0: 0.7, x1: 0.75, y1: 0.74, color: '#000000', width: 4 },
  { type: 'ink', x0: 0.1, y0: 0.8, x1: 0.5, y1: 0.9, color: '#000000', width: 2, strokes: [[[0, 0.5], [0.3, 0.1], [1, 0.5]], [[0.5, 0.5]]] },
  { type: 'text', x0: 0.1, y0: 0.05, x1: 0.5, y1: 0.08, text: 'Texto (novo) \\ ação', family: 'serif', color: '#000000' },
  // Fase 3: marca-texto (ExtGState com Multiply), sublinhado e marca d'água (fonte e ExtGState de opacidade).
  { type: 'highlight', x0: 0.1, y0: 0.32, x1: 0.5, y1: 0.35, tint: '#ffcc00' },
  { type: 'underline', x0: 0.1, y0: 0.36, x1: 0.5, y1: 0.37, color: '#dc2626', width: 2, from: [0, 0.5], to: [1, 0.5] },
  { type: 'watermark', x0: 0, y0: 0, x1: 1, y1: 1, text: 'CÓPIA' },
];

// Imagem com e sem transparência e rubrica (fase 4, edit-media.js): imagem com /SMask e Form XObject na página
// copiada, com nomes que ela ainda não usa.
const ALPHA = Uint8Array.from({ length: 4 * 3 * 4 }, (_, i) => (i % 4 === 3 ? (i * 40) & 255 : (i * 23) & 255));
storeImage('exercicio-jpeg', { kind: 'jpeg', width: 16, height: 24, data: SMALL_JPEG });
storeImage('exercicio-alfa', await flateImage(ALPHA, 4, 3));
EDITS.push(
  { type: 'image', x0: 0.55, y0: 0.4, x1: 0.7, y1: 0.55, image: 'exercicio-jpeg' },
  { type: 'image', x0: 0.75, y0: 0.4, x1: 0.95, y1: 0.5, image: 'exercicio-alfa' },
  rubricEdit(rubricFromStrokes([[[0.1, 0.6], [0.4, 0.2], [0.9, 0.5]]], { color: '#1d4ed8', width: 3 }, { width: 300, height: 120 }, 1),
    'bottom-right', 80, { width: 600, height: 800 }),
);

// Valor de teste para cada tipo de campo (pdf-form.js): texto com parênteses, barra e acento; a última opção do rádio;
// a primeira das listas. Campo com formato do Acrobat recebe um valor do formato, que vai formatado, como o painel faz.
const FORMAT_SAMPLES = { number: '1234,5', percent: '15', date: '10/10/2026', time: '10:30', special: '12345678' };
function sampleValue(field) {
  if (field.kind === 'checkbox') return true;
  if (field.kind === 'radio') return field.options.at(-1)?.value ?? null;
  if (field.kind === 'combo' || field.kind === 'list') return field.options[0]?.value ?? '';
  const { format } = field;
  if (format) {
    const typed = format.kind === 'mask' ? format.mask.replace(/[9O]/g, '1').replace(/[AX]/g, 'A') : FORMAT_SAMPLES[format.kind] ?? '1';
    return formatTyped(field, typed).text;
  }
  return field.multiline ? 'Texto (preenchido) \\ ação\nsegunda linha' : 'Texto (preenchido) \\ ação';
}

// Copia as páginas (girando uma sim, outra não, como o app permite), monta o PDF e reabre com o leitor. fill: os campos
// do formulário (pdf-form.js), como o app passa sempre: os preenchidos e os que outro programa não desenhou (#16).
async function rebuild(doc, indices, replace, ocr, edits, fill = doc.form?.fill()) {
  await cleanImages(doc, indices);
  // A página que não dá para saber o que usa, e a que divide com outra o que só mostra em parte, saem como imagem, como no app.
  const readable = indices.filter((index) => !doc.unreadable.has(index));
  const hidden = [...doc.pages.keys()].filter((index) => !indices.includes(index));
  const drawn = await pagesToDraw(doc, readable, hidden);
  const copied = readable.filter((index) => !drawn.has(index));
  const copy = copyPages(doc, copied, { replace, ocr, edits, fill });
  const out = buildPdf(indices.map((index, i) => (!copied.includes(index)
    ? { jpeg: SMALL_JPEG, ...layoutPage(16, 24, 'letter', 0) }
    : { copy: { source: copy, page: copy.pages.get(index) }, rotation: (i % 2) * 90 })));
  let again;
  try {
    again = await openPdf(out, { asIs: true });
  } catch (err) {
    throw new OutputError(`o PDF gerado não reabre: ${err.message}`);
  }
  if (again.pages.length !== indices.length) throw new OutputError(`o PDF gerado tem ${again.pages.length} páginas, e não ${indices.length}`);
  const left = unusedObjects(again);
  if (left.length) throw new OutputError(`o PDF gerado tem o que nenhuma página usa: ${left.slice(0, 5).join(', ')}`);
  const partly = await hiddenLeft(again, [{ doc, hidden, pages: indices.flatMap((index, i) => (copied.includes(index) ? [i] : [])),
    versions: [...replace ?? []].map(([num, { data }]) => [data, doc.object(num).data]) }]);
  if (partly.length) throw new OutputError(`a conferência recusou o que a escolha das páginas deixou passar: ${partly.slice(0, 5).join(', ')}`);
  return out;
}

// Limites dos leitores de PDF (ISO 32000-1, anexo C): número de objeto e de geração.
const MAX_OBJECT = 8388607;

// Assinar sem reescrever, quando o PDF permite: o original continua no começo, e o PDF com a assinatura acrescentada
// (com carimbo na última página) reabre inteiro, sem precisar de reparo, e com a assinatura reconhecida. Cada objeto
// do trecho acrescentado tem número e geração válidos e é o que o leitor acha por aquele número (a tabela xref nova
// aponta para ele). O resto do arquivo é o original, com os defeitos que ele tiver.
async function append(doc) {
  if (appendBlocker(doc)) return null;
  const { bytes } = buildAppendToSign(doc, {
    reserve: 64, time: new Date(2026, 0, 2, 3, 4, 5), stamp: { name: 'PESSOA DE TESTE', page: 'last', position: 'bottom-right' },
  });
  if (!doc.bytes.every((b, i) => bytes[i] === b)) throw new OutputError('o original mudou ao acrescentar a assinatura');
  let again;
  try {
    again = await openPdf(bytes);
  } catch (err) {
    throw new OutputError(`o PDF com a assinatura acrescentada não reabre: ${err.message}`);
  }
  if (again.repaired) throw new OutputError('o PDF com a assinatura acrescentada só abre com reparo');
  if (again.pages.length !== doc.pages.length) throw new OutputError(`o PDF com a assinatura acrescentada tem ${again.pages.length} páginas, e não ${doc.pages.length}`);
  if (!again.isSigned()) throw new OutputError('a assinatura acrescentada não é reconhecida');
  const tail = new TextDecoder('latin1').decode(bytes.subarray(doc.bytes.length));
  for (const [header, num, gen] of tail.matchAll(/^(\d+) (\d+) obj$/gm)) {
    if (Number(num) < 1 || Number(num) >= MAX_OBJECT || Number(gen) > 65535) throw new OutputError(`objeto acrescentado inválido: ${header}`);
    const offset = doc.bytes.length + tail.indexOf(`${header}\n`);
    if (again.entries.get(Number(num))?.offset !== offset) throw new OutputError(`a xref nova não aponta para ${header}`);
  }
  return bytes;
}

/**
 * @param {Uint8Array} bytes
 * @returns {Promise<{status: 'ok' | 'recusado' | 'erro', stage?: string, message?: string, stack?: string,
 *   pages?: number, ms: number, warnings: string[], outputs: Uint8Array[]}>}
 */
export async function exercise(bytes) {
  const warnings = [];
  const outputs = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args.map(String).join(' ')); // ex.: imagem que ficou como estava
  const start = performance.now();
  const done = (result) => ({ ...result, ms: Math.round(performance.now() - start), warnings: [...new Set(warnings)], outputs });
  let stage = 'abrir';
  try {
    const doc = await openPdf(bytes);
    stage = 'avisos';
    doc.isSigned();
    doc.hasAnnotations();
    compressibleBytes(doc);
    stage = 'campos';
    doc.form = await readForm(doc);
    doc.form.redrawn();
    const all = doc.pages.map((_, i) => i);
    stage = 'juntar';
    outputs.push(await rebuild(doc, all));
    stage = 'dividir';
    outputs.push(await rebuild(doc, all.length > 1 ? [all.length - 1, 0] : [0]));
    stage = 'comprimir';
    await cleanImages(doc, all);
    const replace = await compressObjects(doc, all, { encode });
    outputs.push(await rebuild(doc, all, replace));
    stage = 'OCR';
    outputs.push(await rebuild(doc, all, undefined, new Map(all.map((i) => [i, { words: WORDS, rotation: (i % 2) * 90 }]))));
    stage = 'edição';
    outputs.push(await rebuild(doc, all, undefined, undefined, new Map(all.map((i) => [i, { edits: rotateEdits(EDITS, (i % 2) * 90), rotation: (i % 2) * 90 }]))));
    stage = 'formulário';
    let form = null;
    if (doc.form.fields.length) {
      // Todo campo editável recebe um valor de teste (varrer-pdfs.mjs --preencher confere o PDF gerado no qpdf).
      form = { fields: doc.form.fields.length, filled: 0, clipped: 0, missing: '', output: outputs.length };
      const missing = new Set();
      for (const field of doc.form.fields) {
        if (!field.editable) continue;
        const result = doc.form.setValue(field.id, sampleValue(field));
        form.filled++;
        if (result.clipped) form.clipped++;
        for (const char of result.missing) missing.add(char);
      }
      form.missing = [...missing].join('');
    }
    outputs.push(await rebuild(doc, all));
    doc.form.clear();
    stage = 'assinar sem reescrever';
    const signed = await append(doc);
    if (signed) outputs.push(signed);
    return done({ status: 'ok', pages: doc.pages.length, appended: signed ? outputs.length - 1 : -1, form });
  } catch (err) {
    if (stage === 'abrir' && err instanceof PdfError) return done({ status: 'recusado', message: err.message });
    const message = err instanceof OutputError ? err.message : `${err?.name}: ${err?.message}`;
    return done({ status: 'erro', stage, message, stack: err instanceof OutputError ? undefined : err?.stack });
  } finally {
    console.warn = warn;
  }
}

// qpdf --check de um PDF: {status, text}. status 0: sem problemas; 3: avisos; 2: erros.
export function qpdfCheck(bytes, qpdf) {
  const dir = mkdtempSync(join(tmpdir(), 'qpdf-'));
  try {
    writeFileSync(join(dir, 'arquivo.pdf'), bytes);
    const result = spawnSync(qpdf, ['--check', join(dir, 'arquivo.pdf')], { encoding: 'utf8', timeout: 60000 });
    const text = `${result.stdout ?? ''}${result.stderr ?? ''}`.split(/\r?\n/)
      .filter((line) => line && !/^(checking |PDF Version|File is not|No syntax|errors that qpdf)/.test(line))
      .map((line) => line.replace(join(dir, 'arquivo.pdf'), 'arquivo.pdf'));
    return { status: result.status ?? -1, text: text.slice(0, 200) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Problemas que o qpdf achou num PDF gerado e não na entrada. O app copia o conteúdo byte a byte: um stream
// corrompido na entrada continua corrompido no PDF gerado, e o qpdf avisa nos dois. Isso não é falha do app.
// Numa entrada danificada, o qpdf às vezes nem chega aos streams dela (o leitor do app recupera mais do que
// ele): aí, dado de stream ou conteúdo de página com defeito também conta como herdado.
const CONTENT = /error decoding stream data|input stream is complete|\(content, offset|content stream/;

// Com o OCR ou a edição, o conteúdo da página vira uma lista (o original entre os streams novos), e o qpdf cita a
// lista toda: "stream 4 0, stream 6 0, stream 5 0" é o mesmo defeito do "stream 4 0" da entrada (#18).
const STREAMS = /stream \d+ \d+(?:, stream \d+ \d+)+/g;

// O PDF com a assinatura acrescentada guarda o original byte a byte, com os defeitos dele: o qpdf os descreve de
// outro jeito (e passa a conferir o formulário, que antes nem existia). Nele só conta erro (status 2) que a entrada
// não tinha; a estrutura do trecho acrescentado é conferida à parte (append).
export function newQpdfProblems(result) {
  if (!result.qpdf) return [];
  const appended = result.appended ?? -1;
  const kinds = (check) => new Set(check.text
    .filter((line) => !/^qpdf: |re-processed without filtering/.test(line))
    .map((line) => line.replace(/^(WARNING|ERROR): arquivo\.pdf[^:]*:\s*/, '$1: ').replace(/decode: .*$/, 'decode').replace(STREAMS, 'stream N N').replace(/\d+/g, 'N').trim()));
  const input = kinds(result.qpdf.input);
  const damaged = result.qpdf.input.status !== 0;
  return result.qpdf.outputs.flatMap((out, i) => {
    if (i === appended) return out.status === 2 && result.qpdf.input.status !== 2 ? out.text.slice(0, 3) : [];
    return [...kinds(out)].filter((kind) => !input.has(kind) && !(damaged && CONTENT.test(kind)));
  });
}

// Dentro do Worker: recebe {path} ou {bytes} e devolve o resultado. Com qpdf, confere o arquivo de entrada e os
// PDFs gerados (fora do tempo medido).
parentPort?.on('message', async ({ path, bytes, qpdf }) => {
  const input = bytes ?? new Uint8Array(readFileSync(path));
  const { outputs, ...result } = await exercise(input);
  if (qpdf) {
    result.qpdf = { input: qpdfCheck(input, qpdf), outputs: outputs.map((out) => qpdfCheck(out, qpdf)) };
  }
  result.outputSizes = outputs.map((out) => out.length);
  parentPort.postMessage(result);
});
