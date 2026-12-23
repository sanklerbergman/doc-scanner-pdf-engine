// O que cada módulo de web/js exporta, importa e carrega sob demanda, lido do código, sem executar. Uma aba aberta antes
// de uma atualização continua com os módulos que já carregou, e os baixados depois são os novos: o nome que um deles
// importa de um que já está na aba tem de existir lá, senão nem abre. Usado por scripts/gerar-exportados.mjs e pelo teste
// test/open-tab.test.js. Só entende as formas de import e export que o app usa; as outras dão erro.

const FROM = /^(import|export)\s+(?:(\w+)|\*\s+as\s+\w+|\{([^}]*)\})\s+from\s+'([^']+)';?/gm;
const code = (source) => source.replace(/^[ \t]*\/\*\*?[^]*?\*\//gm, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/ \/\/ .*$/gm, '');
const file = (path) => (/^\.\/[\w-]+\.js$/.test(path) ? path.slice(2) : null); // os de vendor não importam os daqui
const listed = (text, side) => text.split(',').map((each) => each.trim()).filter(Boolean).map((each) => each.split(/\s+as\s+|\s*:\s*/).at(side));

/**
 * @param {string} source o código de um módulo
 * @returns {{exports: string[], imports: Record<string, string[]>, lazy: Record<string, string[]>}} imports: os módulos
 *   que vêm junto com ele, com os nomes que ele pede; lazy: os que ele carrega depois, com os nomes tirados na hora
 */
export function readModule(source) {
  const text = code(source);
  const exports = new Set();
  const imports = {};
  const lazy = {};
  const ask = (map, path, names) => { if (file(path)) (map[file(path)] ??= []).push(...names); };
  let rest = text.replace(FROM, (whole, kind, standard, names, path) => {
    ask(imports, path, standard ? ['default'] : names ? listed(names, 0) : []);
    if (kind === 'export') for (const name of listed(names, -1)) exports.add(name);
    return '';
  }).replace(/^import '([^']+)';?/gm, (whole, path) => { ask(imports, path, []); return ''; });
  rest = rest.replace(/^export (?:async )?(?:function\*?|class|const|let)\s+(\w+)/gm, (whole, name) => { exports.add(name); return ''; })
    .replace(/^export default/gm, () => { exports.add('default'); return ''; })
    .replace(/^export \{([^}]*)\};?/gm, (whole, names) => { for (const name of listed(names, -1)) exports.add(name); return ''; });
  const odd = /^(?:import\s*[^(\s.]|export\b).*/m.exec(rest);
  if (odd) throw new Error(`import ou export que este leitor não conhece: ${odd[0]}`);
  // const { a } = await import('./x.js'), const [{ a }, { b }] = await Promise.all([import(…), import(…)])
  for (const [, left, right] of rest.matchAll(/const ([{[][^=]*?[}\]]) = await (import\([^;]*|Promise\.all\(\[import\([^;]*)/g)) {
    const names = [...left.matchAll(/\{([^}]*)\}/g)].map(([, each]) => listed(each, 0));
    [...right.matchAll(/import\('([^']+)'\)/g)].forEach(([, path], i) => ask(lazy, path, names[i] ?? []));
  }
  // import('./x.js').then(({ a }) => …)
  for (const [, path, names] of rest.matchAll(/import\('([^']+)'\)\.then\((?:async )?\(\{([^}]*)\}\)/g)) ask(lazy, path, listed(names, 0));
  // Os outros, também os de lista (TOOL_MODULES) e de função (lazy, no app.js). Um new URL abre um Worker, com módulos só dele.
  for (const [, path] of rest.replace(/new URL\('[^']*'/g, '').matchAll(/'(\.\/[\w-]+\.js)'/g)) ask(lazy, path, []);
  const unique = (map) => Object.fromEntries(Object.entries(map).sort().map(([name, names]) => [name, [...new Set(names)].sort()]));
  return { exports: [...exports].sort(), imports: unique(imports), lazy: unique(lazy) };
}

/** O módulo e tudo o que vem junto com ele. */
export function loadedWith(modules, name, seen = new Set()) {
  if (!modules[name] || seen.has(name)) return seen;
  seen.add(name);
  for (const each of Object.keys(modules[name].imports)) loadedWith(modules, each, seen);
  return seen;
}

/** Os módulos carregados só quando a pessoa usa alguma coisa. */
export const lazyRoots = (modules) => [...new Set(Object.values(modules).flatMap(({ lazy }) => Object.keys(lazy)))].filter((name) => modules[name]).sort();

/**
 * O que os módulos novos, baixados por uma aba aberta na versão anterior, pedem e ela não tem.
 * @param {{opening: string[], modules: Record<string, object>}} before a versão no ar: o que a aba carrega ao abrir
 *   e o que cada módulo tem
 * @param {Record<string, object>} now os módulos de agora (readModule)
 * @returns {string[]} vazio: tudo certo
 */
export function missingNames(before, now) {
  const opening = new Set(before.opening);
  const groups = lazyRoots(before.modules).map((name) => loadedWith(before.modules, name)); // o que cada uso já trouxe
  const out = new Set();
  for (const root of lazyRoots(now)) {
    for (const name of loadedWith(now, root)) {
      if (opening.has(name)) continue; // a aba já tem o antigo, e não baixa o novo
      for (const [from, names] of [...Object.entries(now[name].imports), ...Object.entries(now[name].lazy)]) {
        const old = before.modules[from];
        // O antigo pode estar na aba sem que este módulo esteja: na abertura, ou por outro uso.
        if (!old || !(opening.has(from) || groups.some((group) => group.has(from) && !group.has(name)))) continue;
        for (const each of names) if (!old.exports.includes(each)) out.add(`${name} pede ${each} ao ${from}`);
      }
    }
  }
  return [...out].sort();
}
