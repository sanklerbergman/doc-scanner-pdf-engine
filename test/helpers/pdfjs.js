// O PDF.js do app (web/vendor/pdfjs) rodando no Node, pelo próprio pdf-render.js: o Worker vira um canal de mensagens
// no mesmo processo, e a tela, o canvas em software (canvas.js). Serve para olhar o que saiu desenhado, não a aparência.
import { setMaxListeners } from 'node:events';
import { makeCanvas } from './canvas.js';
import { reportMissedImages, answerPings } from '../../web/js/pdf-warnings.js';

const WORKER = '../../web/vendor/pdfjs/pdf.worker.min.js';

// Só o que o PDF.js usa destas classes do navegador ao desenhar uma imagem.
class Matrix {
  constructor(m = [1, 0, 0, 1, 0, 0]) { [this.a, this.b, this.c, this.d, this.e, this.f] = m; }
  invertSelf() {
    const { a, b, c, d, e, f } = this;
    const det = a * d - b * c;
    Object.assign(this, { a: d / det, b: -b / det, c: -c / det, d: a / det, e: (c * f - d * e) / det, f: (b * e - a * f) / det });
    return this;
  }
  scale(x, y = x) { return new Matrix([this.a * x, this.b * x, this.c * y, this.d * y, this.e, this.f]); }
  translate(x, y) { return new Matrix([this.a, this.b, this.c, this.d, this.e + this.a * x + this.c * y, this.f + this.b * x + this.d * y]); }
}

// E do contexto 2D, por cima do canvas em software.
function extendContext() {
  const context = Object.getPrototypeOf(makeCanvas(1, 1).getContext('2d'));
  if (context.getTransform) return;
  const { setTransform } = context;
  Object.assign(context, {
    getTransform() { return new Matrix(this.m); },
    setTransform(...m) { setTransform.apply(this, typeof m[0] === 'object' ? [m[0].a, m[0].b, m[0].c, m[0].d, m[0].e, m[0].f] : m.length ? m : [1, 0, 0, 1, 0, 0]); },
    resetTransform() { this.setTransform(); },
    createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
    // Um padrão repetido vira a cor do ponto do meio dele.
    createPattern: ({ width, height, data }) => {
      const at = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
      return Object.assign(new String(`rgb(${data.slice(at, at + 3).join()})`), { setTransform() {} });
    },
    clip() {}, rect() {}, setLineDash() {}, getLineDash: () => [],
  });
}

const running = new Set();
/** Fecha os workers: o canal aberto deixaria o processo do teste no ar. */
export function stopRenderer() {
  for (const worker of running) worker.terminate();
}

/** Os workers abertos param de receber mensagens, como quando um cálculo não termina. */
export function freezeWorkers() {
  for (const worker of running) worker.postMessage = () => {};
}

/** Prepara o Node e devolve o pdf-render.js. */
export async function startRenderer() {
  extendContext();
  globalThis.DOMMatrix ??= Matrix;
  globalThis.Path2D ??= class { constructor() { this.points = []; } moveTo() {} lineTo() {} rect() {} closePath() {} addPath() {} };
  globalThis.document = { createElement: () => makeCanvas(0, 0), baseURI: 'http://localhost/', documentElement: { getElementsByTagName: () => [] } };
  // Só ao carregar: com o process à vista, o PDF.js pede a versão dele para o Node.
  const { process } = globalThis;
  globalThis.process = undefined;
  let WorkerMessageHandler;
  let renderer;
  try {
    ({ WorkerMessageHandler } = await import(WORKER));
    renderer = await import('../../web/js/pdf-render.js');
  } finally {
    globalThis.process = process;
  }
  globalThis.Worker = class {
    constructor() {
      const { port1, port2 } = new MessageChannel();
      this.port = port1;
      running.add(this);
      // O worker avisa pelo postMessage dele (pdf-warnings.js).
      globalThis.postMessage = (data) => port2.postMessage(data);
      for (const port of [port1, port2]) setMaxListeners(0, port); // cada PDF aberto escuta o mesmo canal
      port1.start();
      port2.start();
      this.other = port2;
      reportMissedImages();
      answerPings(port2);
      WorkerMessageHandler.initializeFromPort(port2);
    }
    postMessage(...args) { this.port.postMessage(...args); }
    addEventListener(...args) { this.port.addEventListener(...args); }
    removeEventListener(...args) { this.port.removeEventListener(...args); }
    terminate() { this.port.close(); this.other.close(); }
  };
  return renderer;
}
