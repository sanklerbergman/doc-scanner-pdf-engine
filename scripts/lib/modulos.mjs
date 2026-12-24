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

// Cada módulo novo que uma aba aberta na versão anterior baixa, com os módulos que ele usa e que ela já tem antigos.
function* meetings(before, now) {
  const opening = new Set(before.opening);
  const old = lazyRoots(before.modules);
  const seen = new Set();
  // O que a aba já tem: a abertura, e o que um uso trouxe. Vários usos não acusam mais do que cada um: só deixam menos a baixar.
  for (const had of [opening, ...old.map((name) => new Set([...opening, ...loadedWith(before.modules, name)]))]) {
    // Baixa só o que falta nela, a partir do que os módulos antigos carregam e, depois, do que os novos pedem.
    const queue = [...old];
    const got = new Set();
    while (queue.length) {
      const name = queue.pop();
      if (!now[name] || had.has(name) || got.has(name)) continue;
      got.add(name);
      for (const from of new Set([...Object.keys(now[name].imports), ...Object.keys(now[name].lazy)])) {
        queue.push(from);
        if (!had.has(from) || seen.has(`${name} ${from}`)) continue;
        seen.add(`${name} ${from}`);
        yield [name, from];
      }
    }
  }
}

/**
 * O que os módulos novos, baixados por uma aba aberta na versão anterior, pedem e ela não tem.
 * @param {{opening: string[], modules: Record<string, object>}} before a versão no ar: o que a aba carrega ao abrir
 *   e o que cada módulo tem
 * @param {Record<string, object>} now os módulos de agora (readModule)
 * @returns {string[]} vazio: tudo certo
 */
export function missingNames(before, now) {
  const out = new Set();
  for (const [name, from] of meetings(before, now)) {
    for (const each of [...now[name].imports[from] ?? [], ...now[name].lazy[from] ?? []]) {
      if (!before.modules[from].exports.includes(each)) out.add(`${name} pede ${each} ao ${from}`);
    }
  }
  return [...out].sort();
}

/**
 * O caminho inverso: o que os módulos antigos da aba ainda vão buscar e já não existe. Vale para os carregados sob demanda.
 * @returns {string[]} vazio: tudo certo
 */
export function lostNames(before, now) {
  return lazyRoots(before.modules).filter((name) => !before.opening.includes(name)).flatMap((name) => (now[name]
    ? before.modules[name].exports.filter((each) => !now[name].exports.includes(each)).map((each) => `${name} perdeu ${each}`)
    : [`${name} não existe mais`]));
}

/**
 * Os nomes que um módulo usa por import * as, e se cada um tem reserva para quando não existe: x.nome ?? outro, x.nome?.(),
 * const { nome = outro } = x, ou um if (!nome) return. Só olha o texto: não prova que o if vem antes do uso.
 * @param {string} source o código de um módulo
 * @returns {Record<string, Record<string, boolean>>} módulo → nome → tem reserva ('*': o objeto inteiro, usado de outro jeito)
 */
export function readSpaces(source) {
  const text = code(source);
  const out = {};
  for (const [line, space, path] of text.matchAll(/^import \* as (\w+) from '([^']+)';?/gm)) {
    if (!file(path)) continue;
    const names = (out[file(path)] ??= {});
    const note = (name, safe) => { names[name] = (names[name] ?? true) && safe; };
    let rest = text.replace(line, '');
    const exits = [...rest.matchAll(/\bif \(([^;{}]*)\) (?:\{\s*)?(?:return|throw)\b/g)].map(([, test]) => test).filter((test) => !test.includes('&&'));
    const checked = (value) => exits.some((test) => test.split('||').some((each) => each.trim() === `!${value}`));
    rest = rest.replace(new RegExp(`(?:const|let) \\{([^}]*)\\} = ${space};`, 'g'), (_, list) => {
      for (const each of list.split(',').map((item) => item.trim()).filter(Boolean)) {
        const [, name, local, spare] = /^(\w+)(?:\s*:\s*(\w+))?(\s*=)?/.exec(each) ?? [null, '*'];
        note(name, !!spare || checked(local ?? name));
      }
      return '';
    }).replace(new RegExp(`(?:const|let) (\\w+) = ${space}\\.(\\w+);`, 'g'), (_, local, name) => { note(name, checked(local)); return ''; });
    for (const [, name, spare] of rest.matchAll(new RegExp(`(?<![\\w.$'"/-])${space}\\b(?!\\s*:|['"])(?:\\.(\\w+))?(\\s*(?:\\?\\?|\\|\\|)|\\?\\.)?`, 'g'))) {
      note(name ?? '*', !!name && (!!spare || checked(`${space}.${name}`)));
    }
  }
  return out;
}

/**
 * Os nomes novos que um módulo usa por import * as, sem reserva, de um módulo que a aba pode ter antigo.
 * @param {Record<string, object>} spaces por módulo, o que readSpaces devolve
 * @returns {string[]} vazio: tudo certo
 */
export function bareNames(before, now, spaces) {
  const out = [];
  for (const [name, from] of meetings(before, now)) {
    for (const [each, safe] of Object.entries(spaces[name]?.[from] ?? {})) {
      if (!safe && !before.modules[from].exports.includes(each)) out.push(`${name} usa ${each} do ${from} sem reserva`);
    }
  }
  return out.sort();
}
