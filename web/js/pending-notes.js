// Avisos provisórios (#54): o que o app ainda não garante em página de PDF, no Editar, no Tarjar e no cartão do resultado.
// Tudo o que muda quando a garantia valer nela (#69) está aqui. O Editar em foto e Word também leva os avisos: é o
// que está marcado com #81. Código puro, sem DOM.
import { t } from './i18n.js';

/** Página em que o que foi escondido ainda pode seguir no arquivo por outro caminho: o aviso fica à vista ao esconder. */
export const unproven = (page) => page.kind === 'pdf';

/** A margem em volta do que foi escondido pegou algo escrito: na prévia e no resultado. */
export const ROOM_NOTE = () => t('Para proteger o que você escondeu, o app cobriu um pouco mais em volta. Confira se o texto ao lado continua legível.');

/** Página em que a tarja pode ficar sobre uma imagem: a foto e a do Word que tem imagem, dela ou posta no Editar. */
export const hasImage = (page) => page.kind === 'photo' || (page.kind === 'document'
  && [...(page.layout?.items ?? [{ type: 'image' }]), ...(page.edits ?? [])].some(({ type }) => type === 'image'));

/** O aviso ou a dica à vista no Tarjar, no Substituir e no Trocar texto; vazio quando não há. */
export const redactNote = (page) => (unproven(page)
  ? t('Ainda não garantimos que o que você esconder aqui saia do PDF. Até corrigirmos, não compartilhe um PDF com dado escondido.')
  : hasImage(page) ? t('Em foto ou imagem, deixe em volta do dado uma folga da altura de uma letra. Se a letra for miúda, como a de rodapé, deixe o dobro.') : '');

/** Página em que o Editar abre com o aviso à vista: toda página (#81). */
export const unprovenCover = () => true;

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
 * @param {boolean} [room] a margem em volta do que foi escondido pegou algo escrito
 * @returns {{hidden: string, room: string, seal: string, spoken: string, metadata: boolean}} hidden: a nota do
 *   resultado; room: o aviso da margem; seal e spoken: o que foi conferido, no cartão e para o leitor
 *   de tela; vazios quando não se aplicam. metadata: se o cartão pode dizer "Sem metadados"
 */
export function pendingNotes(list, groups, covered = false, extras = [], room = false) {
  const files = groups.map((group) => group.map((i) => list[i]));
  const used = files.flat();
  const redacted = used.some((page) => page.redactions?.length);
  const doubt = used.some(unproven);
  // Texto do app sobre imagem ainda tem ressalva: com ele, sem selo.
  const typed = files.some((pages, g) => pages.some((page, p) => hasImage(page) && [...(page.edits ?? []), ...(extras[g]?.[p] ?? [])].some(({ type }) => type === 'text')));
  // Foto ou Word com qualquer edição, tapando ou não (#81).
  const edited = files.some((pages, g) => pages.some((page, p) => !unproven(page) && (page.edits?.length || extras[g]?.[p]?.length)));
  const warn = edited || (doubt && (redacted || covered)) || partOfPdf(files);
  return {
    hidden: warn ? t('Ainda não garantimos que o que você escondeu ou removeu saiu do arquivo. Até corrigirmos, não compartilhe este PDF se ele tinha um dado que ninguém pode ver.') : '',
    room: room ? ROOM_NOTE() : '',
    seal: doubt || typed ? '' : redacted ? t('Tarjas conferidas: nada sob elas') : '',
    spoken: doubt || typed ? '' : redacted ? t('Tarjas conferidas: não sobrou texto embaixo delas.') : '',
    // As imagens das páginas de PDF são limpas ao gerar (pdf-images.js); as do Word, ao abrir. Um PDF aberto pela versão
    // anterior do app, numa aba que ficou aberta, não passou pela limpeza.
    metadata: used.every((page) => !unproven(page) || !!page.doc?.clean),
  };
}
