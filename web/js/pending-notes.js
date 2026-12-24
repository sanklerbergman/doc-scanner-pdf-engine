// Avisos provisórios (#54): o que o app ainda não garante em página de PDF, no Editar, no Tarjar e no cartão do resultado.
// Tudo o que muda quando a garantia valer nela (#69) está aqui. Até a correção da #81, o Editar em foto e Word também leva
// os avisos: é o que está marcado com #81. Código puro, sem DOM.
import { t } from './i18n.js';

/** Página em que o que foi escondido ainda pode seguir no arquivo por outro caminho: o aviso fica à vista ao esconder. */
export const unproven = (page) => page.kind === 'pdf';

// Os textos da tarja sobre imagem, cada um num lugar só.
const REDACT_IMAGE = () => t('Nas imagens, cubra com folga: deixe em volta do dado uma margem com quatro vezes a altura das letras dele. Tarja justa demais pode não esconder tudo.');
const REDACTED_IMAGE = () => t('Tarja justa demais sobre uma imagem pode não esconder tudo. Antes de compartilhar, confira se há em volta do dado uma margem com quatro vezes a altura das letras dele. Se não houver, aumente a tarja e gere de novo. Se o dado for sensível, não compartilhe este PDF por enquanto.');

/** Página em que a tarja pode ficar sobre uma imagem: a foto e a do Word que tem imagem, dela ou posta no Editar. */
export const hasImage = (page) => page.kind === 'photo' || (page.kind === 'document'
  && [...(page.layout?.items ?? [{ type: 'image' }]), ...(page.edits ?? [])].some(({ type }) => type === 'image'));

/** O aviso à vista no Tarjar, no Substituir e no Trocar texto; vazio quando não há. */
export const redactNote = (page) => (unproven(page)
  ? t('Ainda não garantimos que o que você esconder aqui saia do PDF. Até corrigirmos, não compartilhe um PDF com dado escondido.')
  : hasImage(page) ? REDACT_IMAGE() : '');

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
 * @returns {{hidden: string, tight: string, seal: string, spoken: string, metadata: boolean}} hidden: a nota do
 *   resultado; tight: a da tarja em página com imagem; seal e spoken: o que foi conferido, no cartão e para o leitor
 *   de tela; vazios quando não se aplicam. metadata: se o cartão pode dizer "Sem metadados"
 */
export function pendingNotes(list, groups, covered = false, extras = []) {
  const files = groups.map((group) => group.map((i) => list[i]));
  const used = files.flat();
  const redacted = used.some((page) => page.redactions?.length);
  const doubt = used.some(unproven);
  const tight = used.some((page) => page.redactions?.length && hasImage(page));
  // Foto ou Word com qualquer edição, tapando ou não (#81).
  const edited = files.some((pages, g) => pages.some((page, p) => !unproven(page) && (page.edits?.length || extras[g]?.[p]?.length)));
  const warn = edited || (doubt && (redacted || covered)) || partOfPdf(files);
  return {
    hidden: warn ? t('Ainda não garantimos que o que você escondeu ou removeu saiu do arquivo. Até corrigirmos, não compartilhe este PDF se ele tinha um dado que ninguém pode ver.') : '',
    tight: tight ? REDACTED_IMAGE() : '',
    seal: doubt || tight ? '' : redacted ? t('Tarjas conferidas: nada sob elas') : '',
    spoken: doubt || tight ? '' : redacted ? t('Tarjas conferidas: não sobrou texto embaixo delas.') : '',
    // As imagens das páginas de PDF são limpas ao gerar (pdf-images.js); as do Word, ao abrir. Um PDF aberto pela versão
    // anterior do app, numa aba que ficou aberta, não passou pela limpeza.
    metadata: used.every((page) => !unproven(page) || !!page.doc?.clean),
  };
}
