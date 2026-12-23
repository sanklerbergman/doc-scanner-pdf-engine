// Avisos provisórios do cartão do resultado (#54): o que o app ainda não garante. Cada condição sai sozinha, quando a
// correção dela entrar: apague a função e a linha dela em pendingNotes. Código puro, sem DOM.
import { t } from './i18n.js';

const isPdf = (page) => page.kind === 'pdf';

// Sai com a segunda etapa da #54. Edição em qualquer página: foto, Word ou PDF.
const edited = (used, extras) => used.some((page) => page.edits?.length) || extras.flat(2).length > 0;

// Sai com a #55. Word com imagem.
const hasPicture = (page) => !!page.layout?.items.some((item) => item.type === 'image');

/**
 * @param {object[]} list as páginas da lista
 * @param {number[][]} groups as posições da lista em cada arquivo gerado
 * @param {object[][][]} [extras] as edições de "em todas as páginas", por arquivo e página (fileExtras, em edits.js)
 * @returns {{hidden: string, metadata: boolean}} hidden: a nota do resultado, ou vazio; metadata: se o cartão pode dizer
 *   "Sem metadados"
 */
export function pendingNotes(list, groups, extras = []) {
  const used = groups.flat().map((i) => list[i]);
  return {
    hidden: edited(used, extras) ? t('Ainda não garantimos que o que você escondeu ou removeu saiu do arquivo. Até corrigirmos, não compartilhe este PDF se ele tinha um dado que ninguém pode ver.') : '',
    metadata: !used.some(isPdf) && !used.some(hasPicture), // a parte do Word sai com a #55; a de PDF, com a correção dela
  };
}
