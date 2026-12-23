// Avisos provisórios (#54): o que o app ainda não garante em página de PDF, no Editar, no Tarjar e no cartão do resultado.
// Tudo o que muda quando a garantia valer nela (#69) está aqui. Até a correção da #81, o Editar em foto e Word também leva
// os avisos: é o que está marcado com #81. Código puro, sem DOM.
import { t } from './i18n.js';

/** Página em que o que foi escondido ainda pode seguir no arquivo por outro caminho: o aviso fica à vista ao esconder. */
export const unproven = (page) => page.kind === 'pdf';

/** Página em que o Editar abre com o aviso à vista: toda página (#81). */
export const unprovenEdits = () => true;

/** O que o Editar diz quando uma edição tapa conteúdo da página. Em foto e Word, nada além do aviso à vista (#81). */
export const coverNote = (page) => (unproven(page)
  ? t('Esta página vai sair como imagem, e o texto dela deixa de ser selecionável.')
  : '');

// Algum arquivo leva só uma parte das páginas de um PDF de origem: uma ficou de fora, ou ele foi dividido.
const partOfPdf = (files) => files.some((pages) => {
  const kept = new Map(); // PDF de origem → páginas dele neste arquivo
  for (const page of pages.filter(unproven)) kept.set(page.doc, (kept.get(page.doc) ?? new Set()).add(page.index));
  return [...kept].some(([doc, indices]) => indices.size < doc.pages.length);
});

/**
 * @param {object[]} list as páginas da lista
 * @param {number[][]} groups as posições da lista em cada arquivo gerado
 * @param {boolean} [covered] alguma edição tapou conteúdo, em qualquer página dos arquivos
 * @param {object[][][]} [extras] as edições de "em todas as páginas", por arquivo e posição
 * @returns {{hidden: string, seal: string, spoken: string, metadata: boolean}} hidden: a nota do resultado; seal e
 *   spoken: o que foi conferido, no cartão e para o leitor de tela; vazios quando não se aplicam. metadata: se o cartão
 *   pode dizer "Sem metadados"
 */
export function pendingNotes(list, groups, covered = false, extras = []) {
  const files = groups.map((group) => group.map((i) => list[i]));
  const used = files.flat();
  const redacted = used.some((page) => page.redactions?.length);
  const doubt = used.some(unproven);
  // Foto ou Word com qualquer edição, tapando ou não (#81).
  const edited = files.some((pages, g) => pages.some((page, p) => !unproven(page) && (page.edits?.length || extras[g]?.[p]?.length)));
  const warn = edited || (doubt && (redacted || covered)) || partOfPdf(files);
  return {
    hidden: warn ? t('Ainda não garantimos que o que você escondeu ou removeu saiu do arquivo. Até corrigirmos, não compartilhe este PDF se ele tinha um dado que ninguém pode ver.') : '',
    seal: doubt ? '' : redacted ? t('Tarjas conferidas: nada sob elas') : '',
    spoken: doubt ? '' : redacted ? t('Tarjas conferidas: não sobrou texto embaixo delas.') : '',
    metadata: !doubt, // sai com a correção do PDF de origem
  };
}
