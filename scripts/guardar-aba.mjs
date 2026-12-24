// Guarda em test/fixtures/aba-X.Y.Z.json.gz o código dos módulos que uma aba aberta na versão X.Y.Z tem na memória: os da
// abertura e os que ela traz ao gerar o primeiro PDF. Serve ao teste que roda essa aba com os módulos novos
// (test/helpers/old-tab.js). É fixo: só se guarda outra versão quando um defeito pedir.
//   node scripts/guardar-aba.mjs v5.13.7
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { loadedWith, readModule } from './lib/modulos.mjs';

const tag = process.argv[2];
if (!/^v\d+\.\d+\.\d+$/.test(tag ?? '')) {
  console.error('Uso: node scripts/guardar-aba.mjs vX.Y.Z');
  process.exit(1);
}
const root = fileURLToPath(new URL('../', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1e8 });
const sources = Object.fromEntries(git('ls-tree', '--name-only', tag, 'web/js/').split('\n').filter((path) => path.endsWith('.js'))
  .map((path) => [path.slice('web/js/'.length), git('show', `${tag}:${path}`)]));
const modules = Object.fromEntries(Object.entries(sources).map(([name, source]) => [name, readModule(source)]));
const opening = [...loadedWith(modules, 'app.js')].sort();
const used = [...loadedWith(modules, 'pdf-usage.js')].filter((name) => !opening.includes(name)).sort();
const file = `test/fixtures/aba-${tag.slice(1)}.json.gz`;
writeFileSync(new URL(`../${file}`, import.meta.url), gzipSync(JSON.stringify({ version: tag.slice(1), opening, used, sources: Object.fromEntries([...opening, ...used].map((name) => [name, sources[name]])) }), { level: 9 }));
console.log(`${file}: ${opening.length} módulos na abertura e ${used.length} ao gerar (${used.join(', ')}).`);
