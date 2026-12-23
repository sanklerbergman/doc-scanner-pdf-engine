// DOM de mentira para os testes do Node: cada seletor devolve sempre o mesmo elemento, com o que o Editar (editor.js) e a
// tela cheia (viewer.js) usam para abrir e fechar. fire: chama os ouvintes que o app pôs num elemento.
export function fakeDom() {
  const context = new Proxy({}, { get: (target, key) => target[key] ?? (() => ({ width: 0 })), set: (target, key, value) => { target[key] = value; return true; } });
  const element = () => {
    const listeners = [];
    const attributes = new Map();
    return {
      hidden: true, style: { setProperty() {} }, dataset: {}, className: '', textContent: '', children: [], clientWidth: 400, clientHeight: 600,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute: (name, value) => attributes.set(name, String(value)), removeAttribute: (name) => attributes.delete(name),
      getAttribute: (name) => attributes.get(name) ?? null, append() {}, replaceChildren() {},
      addEventListener: (type, listener) => listeners.push([type, listener]),
      fire: (type) => Promise.all(listeners.filter(([name]) => name === type).map(([, listener]) => listener({ target: element(), preventDefault() {} }))),
      querySelector: () => element(), querySelectorAll: () => [], closest: () => element(), contains: () => false, focus() {}, select() {}, cloneNode: () => element(), before() {}, after() {}, prepend() {}, remove() {}, scrollTo() {}, scrollIntoView() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600 }),
      parentElement: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600 }) },
      getContext: () => context, decode: async () => {}, showModal() {}, close() {},
    };
  };
  const known = new Map();
  const find = (selector) => {
    if (!known.has(selector)) known.set(selector, element());
    return known.get(selector);
  };
  return { find, element };
}

/**
 * Põe o DOM de mentira no lugar do navegador, só durante o teste.
 * @param {import('node:test').TestContext} context
 * @param {string[]} [missing] seletores que a página não tem (a da versão anterior)
 */
export function installDom(context, missing = []) {
  const { find, element } = fakeDom();
  const globals = {
    document: {
      querySelector: (selector) => (missing.includes(selector) ? null : find(selector)), querySelectorAll: () => [],
      createElement: element, createElementNS: element, addEventListener() {}, activeElement: null, fonts: { add() {}, load: async () => [] },
    },
    window: { addEventListener() {}, removeEventListener() {}, devicePixelRatio: 1 },
    getComputedStyle: () => new Proxy({}, { get: () => '0' }),
    requestAnimationFrame: () => 0,
    ResizeObserver: class { observe() {} disconnect() {} },
  };
  const before = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  context.after(() => {
    for (const [name, old] of before) {
      if (old) Object.defineProperty(globalThis, name, old);
      else delete globalThis[name];
    }
  });
  return { find, element };
}
