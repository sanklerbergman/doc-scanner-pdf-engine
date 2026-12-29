// A função de verdade do app.js que monta a página do Word com as tarjas, que não dá para importar no Node (ele monta a
// tela inteira ao carregar).
import { readFileSync } from 'node:fs';
import { redactLayout, toUnrotated, paintRedactions } from '../../web/js/redact.js';
import { canvasToBlob } from '../../web/js/imaging.js';
import { readJpegInfo } from '../../web/js/pdf.js';
import { jpegQuality } from '../../web/js/page-cover.js';

const app = readFileSync(new URL('../../web/js/app.js', import.meta.url), 'utf8');
const layout = /\nconst shownLayout = [^]*?\n\};\n/.exec(app)[0];
const rewrite = /\nasync function rewriteImage\([^\n]*\{\n[^]*?\n\}\n/.exec(app)[0];
const redact = /\nasync function redactDocumentPage\([^\n]*\{\n[^]*?\n\}\n/.exec(app)[0];
export const redactDocumentPage = new Function('redactLayout', 'toUnrotated', 'paintRedactions', 'canvasToBlob', 'readJpegInfo', 'jpegQuality', 'newCanvas', 'redactionError', 't', 'state', 'cleanLayout', 'barsOf', `${layout}${rewrite}${redact}; return redactDocumentPage;`)(
  redactLayout, toUnrotated, paintRedactions, canvasToBlob, readJpegInfo, jpegQuality, (width, height) => Object.assign(document.createElement('canvas'), { width, height }), (message) => new Error(message), (text) => text, { pages: [] },
  async (page) => page.layout, (page) => page.redactions ?? []); // aqui, só o lugar da tarja: a margem tem os testes dela
