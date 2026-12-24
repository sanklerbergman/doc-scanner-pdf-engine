// O PDF que veio com senha, regravado sem ela, para o PDF.js desenhar uma página que o app não pode copiar: a que tem camadas
// que não dá para separar (pdf-layers.js). Vão todos os objetos, com o mesmo número e o mesmo valor, e com a tabela de camadas:
// a prévia sai como a do mesmo arquivo sem senha. O leitor já decifrou tudo ao abrir; aqui não entram a senha nem a chave.
//
// Só para um desenho: leva também o que está escondido. Fica na memória até ele acabar (pdf-open.js) e nunca sai do app.
import { Parser, PdfDict, PdfName, PdfRef, PdfStream, PdfString, formatName, formatNumber, formatString, isName } from './pdf-reader.js';

// O número como está no arquivo: o formatNumber arredonda, e uma medida poderia mudar o desenho.
function exact(n) {
  const text = String(n);
  if (!text.includes('e')) return text;
  return Math.abs(n) < 1 ? n.toFixed(20) : formatNumber(n);
}

function write(value) {
  if (value instanceof PdfRef) return `${value.num} ${value.gen} R`;
  if (value instanceof PdfName) return formatName(value.value);
  if (value instanceof PdfString) return formatString(value.bytes);
  if (typeof value === 'number') return exact(value);
  if (typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.map(write).join(' ')}]`;
  if (value instanceof PdfDict) return `<<${[...value].map(([key, item]) => ` ${formatName(key)} ${write(item)}`).join('')} >>`;
  return 'null';
}

function generationAt({ bytes }, offset) {
  const parser = new Parser(bytes, offset);
  try {
    parser.value();
    const gen = parser.value();
    return Number.isInteger(gen) && gen >= 0 ? gen : 0;
  } catch {
    return 0;
  }
}

/**
 * @param {object} doc documento do pdf-reader, aberto de um PDF com senha
 * @param {number} index a página do desenho, a única da árvore do arquivo montado
 * @param {Map<object, object>} [changed] streams do arquivo → o que vai no lugar (pdf-absent.js)
 * @returns {Uint8Array | null} null: um dos trocados não é um objeto do arquivo
 */
export function decryptedFile(doc, index, changed = new Map()) {
  const chunks = [];
  let length = 0;
  const push = (data) => {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  push('%PDF-1.7\n');
  let table = 'xref\n0 1\n0000000000 65535 f \n';
  let left = changed.size;
  let size = 1;
  for (const [num, entry] of doc.entries) {
    if (!entry.type) continue;
    const found = doc.object(num);
    if (changed.has(found)) left--;
    const value = changed.get(found) ?? found;
    const stream = value instanceof PdfStream;
    // Pacotes de objetos e tabelas: o que eles guardam vai solto. O que não deu para ler continua na tabela, como null.
    if (stream && ['ObjStm', 'XRef'].some((name) => isName(doc.resolve(value.dict.get('Type')), name))) continue;
    const gen = entry.type === 1 ? generationAt(doc, entry.offset) : 0;
    table += `${num} 1\n${String(length).padStart(10, '0')} ${String(gen).padStart(5, '0')} n \n`;
    size = Math.max(size, num + 1);
    if (stream) {
      const dict = new PdfDict(value.dict);
      dict.set('Length', value.data.length);
      push(`${num} ${gen} obj\n${write(dict)}\nstream\n`);
      push(value.data);
      push('\nendstream\nendobj\n');
    } else push(`${num} ${gen} obj\n${write(value)}\nendobj\n`);
  }
  if (left) return null;
  // O catálogo é o do arquivo, com uma árvore só da página. O que ela herda continua a vir do /Parent dela.
  const { node, ref } = doc.pages[index];
  const root = new PdfDict(doc.catalog());
  root.set('Pages', new PdfRef(size + 1, 0));
  const added = [root, new PdfDict([['Type', new PdfName('Pages')], ['Count', 1], ['Kids', [ref ? new PdfRef(size + 2, 0) : node]]])];
  if (ref) added.push(node);
  for (const [i, value] of added.entries()) {
    table += `${size + i} 1\n${String(length).padStart(10, '0')} 00000 n \n`;
    push(`${size + i} 0 obj\n${write(value)}\nendobj\n`);
  }
  const at = length;
  push(`${table}trailer\n<< /Size ${size + added.length} /Root ${size} 0 R >>\nstartxref\n${at}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let pos = 0;
  for (const chunk of chunks) { out.set(chunk, pos); pos += chunk.length; }
  return out;
}
