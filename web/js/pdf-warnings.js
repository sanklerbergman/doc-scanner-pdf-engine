// Roda dentro do worker do PDF.js (pdf-render.js). A imagem que ele não consegue abrir fica fora do desenho, e o único
// rastro que serve para todos os casos (imagem, máscara, imagem dentro do conteúdo) é um aviso no console. Aqui esse
// aviso vira mensagem para o app, que não pode pôr no PDF uma página com um pedaço faltando (#68).
export const MISSED = 'scanner-doc:imagem-fora-do-desenho';
export const UNLOADED = 'scanner-doc:decodificador-nao-carregou';
export const PING = 'scanner-doc:ainda-responde';

// Os textos são os da versão em web/vendor/pdfjs: ao atualizar, test/pdf-draw.test.js acusa se mudarem.
const LOST = /Unable to decode (inline )?image|getOperatorList - ignoring XObject/;
const NO_DECODER = /#getJsModule/; // o arquivo do decodificador não veio (também em pdfjs-decoders/guard.js)

export function reportMissedImages() {
  console.warn = (message) => {
    if (LOST.test(message)) postMessage({ type: MISSED });
    else if (NO_DECODER.test(message)) postMessage({ type: UNLOADED });
  };
}

// O worker preso abrindo uma imagem não responde; pdf-render.js encerra o que passa do tempo.
export function answerPings(scope = globalThis) {
  scope.addEventListener('message', ({ data }) => { if (data?.type === PING) scope.postMessage({ type: PING }); });
}
