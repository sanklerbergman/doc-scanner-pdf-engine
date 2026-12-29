// O app inteiro (web/js/app.js) no Node: a tela é de mentira, e o resto é o de verdade, do arquivo aberto ao PDF pronto.
// Serve para testar a ligação entre os módulos, que só existe no app.js.
import { registerHooks } from 'node:module';
import { Canvas, jpegOf, makeCanvas, pixelsOf } from './canvas.js';
import { startRenderer } from './pdfjs.js';
import { decodeJpeg } from './jpeg.js';
import { orient, orientationOf } from './browser.js';

// Um elemento que aceita tudo o que a tela faz com ele. O que o app põe (textContent, value, hidden) fica guardado.
function makeElement(tag = 'div') {
  const listeners = [];
  const attributes = new Map();
  const own = {
    tagName: tag.toUpperCase(), hidden: false, disabled: false, checked: false, value: '', textContent: '', className: '', open: false, files: [],
    children: [], childNodes: [], options: [], dataset: {}, style: { setProperty() {}, removeProperty() {} }, clientWidth: 400, clientHeight: 600,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute: (name, value) => attributes.set(name, String(value)), getAttribute: (name) => attributes.get(name) ?? null,
    removeAttribute: (name) => attributes.delete(name), hasAttribute: (name) => attributes.has(name), toggleAttribute() {},
    addEventListener: (type, listener) => listeners.push([type, listener]),
    removeEventListener: (type, listener) => { const i = listeners.findIndex(([name, one]) => name === type && one === listener); if (i >= 0) listeners.splice(i, 1); }, matches: () => false, contains: () => false,
    querySelector: () => makeElement(), querySelectorAll: () => [], getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600 }),
    decode: async () => {}, getAnimations: () => [],
    fire: (type) => Promise.all(listeners.filter(([name]) => name === type).map(([, listener]) => listener({ target: element, currentTarget: element, preventDefault() {}, stopPropagation() {} }))),
  };
  const element = new Proxy(own, {
    get(target, key) {
      if (key in target || typeof key === 'symbol') return target[key];
      if (['closest', 'cloneNode', 'appendChild', 'insertBefore'].includes(key)) return () => makeElement();
      if (key === 'getContext') return () => makeCanvas(1, 1).getContext('2d');
      if (['parentElement', 'nextElementSibling', 'firstElementChild', 'content'].includes(key)) return (target[key] = makeElement());
      return () => undefined; // append, focus, scrollIntoView, showModal…
    },
  });
  return element;
}

/**
 * Liga o app. swap: troca funções de um módulo do app ({'ocr.js': (real) => ({...})}), para ver o que ele faz quando
 * uma etapa erra.
 * @returns {Promise<{find: (selector: string) => object, files: File[]}>} files: os PDFs que o app entregou
 */
export async function startApp({ swap = {} } = {}) {
  await startRenderer();
  const known = new Map();
  const find = (selector) => {
    if (!known.has(selector)) known.set(selector, makeElement());
    return known.get(selector);
  };
  Canvas.prototype.toBlob = function toBlob(done, type) { done(new Blob([jpegOf(this)], { type })); };
  for (const name of ['setAttribute', 'addEventListener', 'append', 'remove']) Canvas.prototype[name] ??= () => {};
  const files = [];
  const create = URL.createObjectURL;
  URL.createObjectURL = (blob) => { if (blob instanceof File) files.push(blob); return create.call(URL, blob); };
  const createCanvas = globalThis.document.createElement;
  Object.assign(globalThis.document, {
    querySelector: find, querySelectorAll: () => [], getElementById: (id) => find(`#${id}`), addEventListener() {}, body: makeElement('body'), hidden: false,
    createElement: (tag) => (tag === 'canvas' ? createCanvas(tag) : makeElement(tag)), createElementNS: () => makeElement(), createTextNode: (text) => text,
    createDocumentFragment: () => makeElement(), fonts: { add() {}, load: async () => [], ready: Promise.resolve() },
  });
  Object.assign(globalThis.document.documentElement, { lang: 'pt-BR', style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} } });
  const window = { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), scrollBy() {}, scrollTo() {}, devicePixelRatio: 1, innerWidth: 400, innerHeight: 800 };
  window.requestAnimationFrame = (run) => setTimeout(run);
  window.top = window.self = window;
  const globals = {
    window, matchMedia: window.matchMedia, location: new URL('http://localhost/'), getComputedStyle: () => new Proxy({}, { get: () => '0' }),
    requestAnimationFrame: window.requestAnimationFrame, cancelAnimationFrame: clearTimeout, addEventListener() {},
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} }, HTMLElement: class {}, Node: class {},
  };
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  // O "JPEG" rápido dos testes (canvas.js) não é um JPEG de verdade: só ele passa direto por cleanJpeg; o resto limpa de verdade.
  const isFakeJpeg = (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes[3] === 0xc0
    && bytes.length === 21 + ((bytes[7] << 8) | bytes[8]) * ((bytes[9] << 8) | bytes[10]) * 3;
  const swaps = {
    'jpeg-clean.js': (real) => ({ cleanJpeg: (bytes) => (isFakeJpeg(bytes) ? bytes : real.cleanJpeg(bytes)) }),
    ...swap,
  };
  globalThis.testSwap = swaps;
  registerHooks({
    resolve(specifier, context, next) {
      const found = next(specifier, context);
      const name = found.url.split('/').at(-1);
      return Object.hasOwn(swaps, name) && !context.parentURL?.startsWith('data:') ? { url: wrapped(found.url, name), shortCircuit: true } : found;
    },
  });
  // Abre o "JPEG" dos testes (canvas.js) e o JPEG de verdade (jpeg.js), que o navegador vira pelo EXIF. Também copia um
  // canvas ou outra imagem aberta, inteira ou só um pedaço.
  globalThis.createImageBitmap = async (source, ...args) => {
    const [x = 0, y = 0, width, height] = args.length >= 4 ? args : [];
    const { imageOrientation = 'from-image' } = args[args.length === 1 ? 0 : 4] ?? {};
    const whole = source instanceof Blob ? await openJpeg(new Uint8Array(await source.arrayBuffer()), imageOrientation) : source;
    const canvas = makeCanvas(width ?? whole.width, height ?? whole.height);
    for (let row = 0; row < canvas.height; row++) {
      const from = ((y + row) * whole.width + x) * 4;
      canvas.data.set(whole.data.subarray(from, from + canvas.width * 4), row * canvas.width * 4);
    }
    return Object.assign(canvas, { close() {} });
  };
  globalThis.ImageData ??= class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } };
  await import('../../web/js/app.js');
  return { find, files };
}

/** Os pixels de um JPEG, o dos testes ou um de verdade. */
export async function openJpeg(bytes, imageOrientation = 'none') {
  if (bytes[3] === 0xc0 && bytes.length === 21 + ((bytes[7] << 8) | bytes[8]) * ((bytes[9] << 8) | bytes[10]) * 3) return pixelsOf(bytes);
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[3] < 0xe0) throw new Error('Imagem desconhecida');
  const picture = await decodeJpeg(bytes);
  return imageOrientation === 'none' ? picture : orient(picture, orientationOf(bytes));
}

// O módulo de verdade, com as funções trocadas por cima.
const wrapped = (url, name) => `data:text/javascript,${encodeURIComponent(`
import * as real from ${JSON.stringify(url)};
export * from ${JSON.stringify(url)};
export const { ${Object.keys(globalThis.testSwap[name]({})).join(', ')} } = globalThis.testSwap[${JSON.stringify(name)}](real);`)}`;
