// Os decodificadores do PDF.js rodam no worker dele e pedem memória pelo tamanho que o arquivo declara: um PDF estragado,
// ou uma folha enorme, derrubaria a aba no celular. Aqui, a imagem acima do limite é recusada antes de começar, e o app fica
// sabendo como de qualquer imagem que não abre (pdf-warnings.js).

const LARGE = 8e6; // pontos: a memória pedida por uma imagem destas não fica presa no decodificador

/**
 * @param {() => Promise<{default: (options: object) => Promise<object>}>} load o arquivo do decodificador
 * @param {Object<string, (args: any[], bytes: Uint8Array) => number>} sizes função que decodifica → pontos que ela vai abrir
 * @param {number} limit pontos, no máximo
 * @param {(name: string, args: any[], bytes: Uint8Array, image?: Uint8Array) => boolean} unread a imagem saiu sem nada do
 *   arquivo, e o decodificador não acusou
 * @returns {(options: object) => Promise<object>} o que o PDF.js espera do arquivo
 */
export function guarded(load, sizes, limit, unread = () => false) {
  return async (options) => {
    const file = await load().catch((err) => {
      console.warn(`#getJsModule: ${err}`); // como o PDF.js avisa quando o arquivo não vem: o app troca o worker (pdf-render.js)
      throw err;
    });
    // Cada um com um objeto de opções só dele: o Emscripten monta o decodificador dentro do objeto que recebe, e dois no
    // mesmo objeto trocam de memória um com o outro.
    const create = () => file.default({ ...options });
    let decoder = await create();
    let input;
    // A memória do decodificador só cresce, e depois de uma falha no meio não serve mais: a próxima imagem usa um novo. A
    // troca espera quem pediu esta terminar: quem usa decodifica e solta a memória (_malloc, _free) sem esperar nada no meio.
    const renew = async () => { decoder = await create(); };
    return new Proxy({}, {
      get(_, name) {
        if (name === 'then') return undefined;
        if (name === 'writeArrayToMemory') return (bytes, at) => { input = bytes; decoder.writeArrayToMemory(bytes, at); };
        if (!sizes[name]) return decoder[name];
        return (...args) => {
          const points = sizes[name](args, input);
          if (!(points <= limit)) throw new Error(`imagem grande demais (${points} pontos)`);
          let result;
          try {
            result = decoder[name](...args);
          } catch (err) {
            renew().catch(() => {});
            throw err;
          }
          if (points > LARGE) renew().catch(() => {});
          if (unread(name, args, input, decoder.imageData)) throw new Error('nada para ler na imagem');
          return result;
        };
      },
      set(_, name, value) { decoder[name] = value; return true; },
      deleteProperty(_, name) { return delete decoder[name]; },
    });
  };
}
