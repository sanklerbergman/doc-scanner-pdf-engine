// No navegador, cada worker do PDF.js tem o próprio canal e o próprio nível de avisos. Nos testes todos dividem o processo: o da
// conferência das tarjas toma os dois do que desenha as páginas, e depois do primeiro PDF com tarja o desenho que falta
// passaria sem aviso, e o teste não provaria nada. Chame depois do startApp.
export function keepWarnings() {
  const { Worker } = globalThis;
  globalThis.Worker = class extends Worker {
    constructor(...args) {
      const { postMessage } = globalThis;
      super(...args);
      this.giveBack = () => { if (postMessage) globalThis.postMessage = postMessage; };
    }

    postMessage(message, ...rest) {
      super.postMessage(message?.action === 'configure' ? { ...message, data: { ...message.data, verbosity: 1 } } : message, ...rest);
    }

    terminate() {
      super.terminate();
      this.giveBack();
    }
  };
}
