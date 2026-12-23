// Roda dentro do worker do PDF.js (pdf-render.js). A imagem que ele não consegue abrir fica fora do desenho, e o único
// rastro que serve para todos os casos (imagem, máscara, imagem dentro do conteúdo) é um aviso no console. Aqui esse
// aviso vira mensagem para o app, que não pode pôr no PDF uma página com um pedaço faltando (#68).
export const MISSED = 'scanner-doc:imagem-fora-do-desenho';

// Os textos são os da versão em web/vendor/pdfjs: ao atualizar, test/pdf-draw.test.js acusa se mudarem.
const LOST = /Unable to decode (inline )?image|getOperatorList - ignoring XObject/;

export function reportMissedImages() {
  console.warn = (message) => { if (LOST.test(message)) postMessage({ type: MISSED }); };
}
