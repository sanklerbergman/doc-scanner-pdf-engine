// Avisos provisórios do cartão do resultado (#54): o que o app ainda não garante. Cada condição sai sozinha, quando a
// correção dela entrar: apague a função e a linha dela em pendingNotes. Código puro, sem DOM.
import { t } from './i18n.js';

const isPdf = (page) => page.kind === 'pdf';

// Sai com a #58. Página de PDF no arquivo e algo escondido (tarja, texto por cima dela ou texto trocado).
const hidInPdf = (used) => used.some(isPdf) && used.some((page) => page.redactions?.length);

// Sai com a #58. Algum arquivo leva só uma parte das páginas de um PDF de origem: uma ficou de fora, ou ele foi dividido.
const partOfPdf = (files) => files.some((pages) => {
  const kept = new Map(); // PDF de origem → páginas dele neste arquivo
  for (const page of pages.filter(isPdf)) kept.set(page.doc, (kept.get(page.doc) ?? new Set()).add(page.index));
  return [...kept].some(([doc, indices]) => indices.size < doc.pages.length);
});

// Sai com a segunda etapa da #54. Edição em qualquer página: foto, Word ou PDF.
const edited = (used, extras) => used.some((page) => page.edits?.length) || extras.flat(2).length > 0;

// Sai com a #55. Word com imagem.
const hasPicture = (page) => !!page.layout?.items.some((item) => item.type === 'image');

/**
 * @param {object[]} list as páginas da lista
 * @param {number[][]} groups as posições da lista em cada arquivo gerado
 * @param {object[][][]} [extras] as edições de "em todas as páginas", por arquivo e página (fileExtras, em edits.js)
 * @returns {{hidden: string, redactions: boolean, metadata: boolean}} hidden: a nota do resultado, ou vazio; redactions
 *   e metadata: se o cartão pode dizer "Tarjas conferidas" e "Sem metadados"
 */
export function pendingNotes(list, groups, extras = []) {
  const files = groups.map((group) => group.map((i) => list[i]));
  const used = files.flat();
  const warn = hidInPdf(used) || partOfPdf(files) || edited(used, extras);
  return {
    hidden: warn ? t('Ainda não garantimos que o que você escondeu ou removeu saiu do arquivo. Até corrigirmos, não compartilhe este PDF se ele tinha um dado que ninguém pode ver.') : '',
    redactions: !used.some(isPdf), // sai com a #58
    metadata: !used.some(isPdf) && !used.some(hasPicture), // a parte do Word sai com a #55; a de PDF, com a correção dela
  };
}
