// Guarda em test/fixtures/versao-no-ar.json o que cada módulo de web/js tem na versão publicada, para o teste das abas
// abertas antes de uma atualização (test/open-tab.test.js). Rode depois de publicar, com a tag da versão nova:
//   node scripts/gerar-exportados.mjs v5.13.3
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadedWith, readModule } from './lib/modulos.mjs';

const tag = process.argv[2];
if (!/^v\d+\.\d+\.\d+$/.test(tag ?? '')) {
  console.error('Uso: node scripts/gerar-exportados.mjs vX.Y.Z');
  process.exit(1);
}
const root = fileURLToPath(new URL('../', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1e8 });
const files = git('ls-tree', '--name-only', tag, 'web/js/').split('\n').filter((path) => path.endsWith('.js'));
const modules = Object.fromEntries(files.map((path) => [path.slice('web/js/'.length), readModule(git('show', `${tag}:${path}`))]));
const opening = [...loadedWith(modules, 'app.js')].sort(); // o index.html carrega só o app.js
const lines = Object.entries(modules).map(([name, each]) => `    ${JSON.stringify(name)}: ${JSON.stringify(each)}`);
writeFileSync(new URL('../test/fixtures/versao-no-ar.json', import.meta.url),
  `{\n  "version": ${JSON.stringify(tag.slice(1))},\n  "opening": ${JSON.stringify(opening)},\n  "modules": {\n${lines.join(',\n')}\n  }\n}\n`);
console.log(`test/fixtures/versao-no-ar.json: ${tag}, ${files.length} módulos, ${opening.length} na abertura.`);
