// A página de PDF que sai como imagem só vai para o arquivo inteira: sem o desenho, ou com uma imagem de fora dele, o
// PDF não é gerado, e a mensagem diz qual é a página (#68).
import { t } from './i18n.js';

/**
 * @param {{real: boolean, missing?: boolean}} drawn o que drawPdfPage (pdf-open.js) devolveu
 * @param {{n: number, name: string}} where a página na lista e o nome do PDF
 * @param {boolean} redacted a página tem tarja
 */
export function requireDrawn({ real, missing }, where, redacted) {
  const message = !real
    ? (redacted ? t('Não deu para desenhar a página {n} (do PDF {name}) para tarjar: o PDF não foi gerado.', where)
      : t('Não deu para desenhar a página {n} (do PDF {name}), que só pode sair como imagem: o PDF não foi gerado.', where))
    : missing ? t('Não deu para desenhar uma imagem da página {n} (do PDF {name}). O PDF não foi gerado, para ela não sair em branco. Tire essa página e gere de novo.', where) : '';
  if (message) throw Object.assign(new Error(message), { name: 'RedactionError' });
}
