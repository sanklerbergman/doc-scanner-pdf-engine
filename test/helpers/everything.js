// Tudo o que um PDF guarda, para procurar nele um marcador que não devia estar lá.
import { openPdf, PdfDict, PdfStream } from '../../web/js/pdf-reader.js';
import { decodeContent } from '../../web/js/pdf-usage.js';

const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');

/** Tudo o que está nos objetos do arquivo, usados ou não: o texto dos dicionários e os streams sem os filtros sem perda. */
export async function everything(bytes, password = null) {
  const doc = await openPdf(bytes, { password, asIs: true });
  const text = [];
  const show = (value) => {
    if (value instanceof PdfDict) for (const [key, item] of value) { text.push(`/${key}`); show(item); }
    else if (Array.isArray(value)) value.forEach(show);
    else if (value?.bytes) text.push(latin1(value.bytes));
    else text.push(String(value?.value ?? ''));
  };
  for (const [num, entry] of doc.entries) {
    if (!entry.type) continue;
    const value = doc.object(num);
    if (!(value instanceof PdfStream)) { show(value); continue; }
    show(value.dict);
    text.push(latin1(value.data));
    try {
      text.push(latin1(await decodeContent(doc, value, { left: 1e9 })));
    } catch { /* formato de imagem: vai como está */ }
  }
  // Os textos escritos em hexadecimal também.
  const all = text.join('\n');
  return `${all}\n${[...all.matchAll(/<([0-9a-f]+)>/g)].map(([, hex]) => latin1(Buffer.from(hex, 'hex'))).join('\n')}`;
}
