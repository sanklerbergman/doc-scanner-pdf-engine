// Aba aberta na versão anterior quando o site é atualizado: os módulos que ela já carregou continuam os antigos, e os que
// baixa depois são os novos. O que a versão no ar tem está em fixtures/versao-no-ar.json (scripts/gerar-exportados.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { bareNames, lazyRoots, lostNames, missingNames, readModule, readSpaces } from '../scripts/lib/modulos.mjs';
import { installDom } from './helpers/dom.js';

const live = JSON.parse(readFileSync(new URL('fixtures/versao-no-ar.json', import.meta.url), 'utf8'));
const folder = new URL('../web/js/', import.meta.url);
const sources = Object.fromEntries(readdirSync(folder).filter((name) => name.endsWith('.js')).map((name) => [name, readFileSync(new URL(name, folder), 'utf8')]));
const each = (files, read) => Object.fromEntries(Object.entries(files).map(([name, source]) => [name, read(source)]));
const now = each(sources, readModule);

test(`aba aberta na versão ${live.version}: os módulos carregados sob demanda só pedem nomes que ela tem`, () => {
  for (const name of ['app.js', 'viewer.js', 'pending-notes.js']) assert.ok(live.opening.includes(name), name);
  const roots = lazyRoots(now);
  for (const name of ['editor.js', 'edit-image.js', 'edit-text-tool.js', 'edit-mark-tools.js', 'form-panel.js', 'document.js', 'pdf-open.js', 'pdf-usage.js', 'pdf-view.js', 'pdf-render.js', 'pdf-crypt.js', 'pdf-append.js', 'sign.js', 'ocr.js']) assert.ok(roots.includes(name), name);
  assert.deepEqual(missingNames(live, now), [], 'use import * as, com um valor para quando o nome não existe');
});

test('o que a conferência acusa: nome que falta na abertura ou num módulo que outro uso já trouxe, e não no que vem junto', () => {
  const read = (files) => each(files, readModule);
  const APP = "import { a } from './base.js';\nconst open = () => import('./tool.js');\nconst sign = () => import('./sign.js');\nimport('./other.js').then(({ run }) => run());";
  const before = { opening: ['app.js', 'base.js'], modules: read({
    'app.js': APP, 'base.js': 'export const a = 1;', 'tool.js': "import { p } from './part.js';\nexport const tool = p;", 'part.js': 'export const p = 1;',
    'sign.js': "import { s } from './shared.js';\nexport const sign = s;", 'other.js': "import { s } from './shared.js';\nexport const run = s;", 'shared.js': 'export const s = 1;',
  }) };
  const after = (files) => missingNames(before, { ...before.modules, ...read(files) });
  assert.deepEqual(after({}), []);
  assert.deepEqual(after({ 'base.js': 'export const a = 1, x = 2;\nexport function b() {}', 'tool.js': "import { p } from './part.js';\nimport { a, b as c } from './base.js';\nexport const tool = c;" }), ['tool.js pede b ao base.js']);
  assert.deepEqual(after({ 'tool.js': "import * as base from './base.js';\nexport const tool = base.b ?? 1;" }), []);
  assert.deepEqual(after({ 'tool.js': "export const tool = async () => {\n  const [{ a, z }, { q }] = await Promise.all([import('./base.js'), import('./shared.js')]);\n};" }), ['tool.js pede q ao shared.js', 'tool.js pede z ao base.js']);
  assert.deepEqual(after({ 'tool.js': "import { p, q } from './part.js';\nexport const tool = q;" }), [], 'os dois novos: vêm juntos');
  assert.deepEqual(after({ 'sign.js': "import { t } from './shared.js';\nexport const sign = t;" }), ['sign.js pede t ao shared.js'], 'o other.js antigo pode ter trazido o shared.js');
  assert.deepEqual(after({ 'part.js': "import { w } from './new.js';\nexport const p = w;", 'tool.js': "import { p, q } from './part.js';\nexport const tool = q;", 'new.js': "import { q } from './part.js';\nexport const w = q;" }), [],
    'só o part.js novo traz o new.js: com o antigo na aba, ninguém o baixa');
  assert.deepEqual(after({ 'tool.js': "import { n } from './new.js';\nexport const tool = n;", 'new.js': "import { b } from './base.js';\nexport const n = b;" }), ['new.js pede b ao base.js']);
});

test(`aba aberta na versão ${live.version}: nenhum módulo que ela ainda vai buscar sumiu nem perdeu um nome`, () => {
  assert.deepEqual(lostNames(live, now), []);
});

test('o que a conferência inversa acusa: nome trocado ou módulo que sumiu, só nos carregados sob demanda', () => {
  const changed = (name, change) => lostNames(live, { ...now, [name]: readModule(change(sources[name])) });
  assert.deepEqual(changed('editor.js', (source) => source.replace('function setupEditor', 'function startEditor')), ['editor.js perdeu setupEditor']);
  assert.deepEqual(changed('pdf-open.js', (source) => source.replaceAll('pdfPageTextItems', 'pageItems')), ['pdf-open.js perdeu pdfPageTextItems']);
  const { 'form-panel.js': gone, ...left } = now;
  assert.ok(gone);
  assert.deepEqual(lostNames(live, left), ['form-panel.js não existe mais']);
  assert.deepEqual(changed('editor.js', (source) => `${source}\nexport const novo = 1;`), [], 'nome a mais');
  assert.deepEqual(changed('viewer.js', (source) => source.replace('function setupViewer', 'function startViewer')), [], 'a aba já carregou o antigo ao abrir');
});

test('nome novo usado por import * as, de um módulo que a aba já pode ter: há uma reserva no código', () => {
  assert.deepEqual(bareNames(live, now, each(sources, readSpaces)), []);
  // Os dois que existem hoje são vistos, e sem a reserva seriam acusados numa aba que não tem os nomes (a versão no ar já pode ter).
  const fresh = { 'pending-notes.js': ['unprovenCover'], 'pdf-usage.js': ['walker', 'annotationForms'], 'pdf-append.js': ['write'] };
  const modules = { ...live.modules };
  delete modules['pdf-absent.js'];
  for (const [name, names] of Object.entries(fresh)) modules[name] = { ...modules[name], exports: modules[name].exports.filter((one) => !names.includes(one)) };
  const older = { opening: live.opening, modules };
  assert.deepEqual(bareNames(older, now, each(sources, readSpaces)), []);
  const without = (name, from, to) => {
    assert.ok(sources[name].includes(from), `${name}: ${from}`);
    return bareNames(older, now, each({ ...sources, [name]: sources[name].replace(from, to) }, readSpaces));
  };
  assert.deepEqual(without('editor.js', ' ?? (() => true)', ''), ['editor.js usa unprovenCover do pending-notes.js sem reserva']);
  assert.deepEqual(without('pdf-absent.js', 'if (!walker || !annotationForms || !write) return null;', ''), [
    'pdf-absent.js usa annotationForms do pdf-usage.js sem reserva', 'pdf-absent.js usa walker do pdf-usage.js sem reserva', 'pdf-absent.js usa write do pdf-append.js sem reserva']);
  assert.deepEqual(without('pdf-absent.js', '!walker || ', ''), ['pdf-absent.js usa walker do pdf-usage.js sem reserva']);
});

test('o que conta como reserva, e o que não conta', () => {
  const APP = "import { a } from './base.js';\nconst open = () => import('./tool.js');";
  const files = { 'app.js': APP, 'base.js': 'export const a = 1;', 'tool.js': 'export const tool = 1;' };
  const before = { opening: ['app.js', 'base.js'], modules: each(files, readModule) };
  const accused = (body, from = './base.js') => {
    const after = { ...files, 'base.js': 'export const a = 1, b = 2;', 'part.js': 'export const b = 2;', 'tool.js': `import * as base from '${from}';\n${body}\nexport const tool = 1;` };
    return bareNames(before, each(after, readModule), each(after, readSpaces));
  };
  const BARE = ['tool.js usa b do base.js sem reserva'];
  for (const body of ['const b = base.b ?? 1;', 'const b = base.b\n  ?? 1;', 'const b = base.b || 1;', 'base.b?.();', 'const { b = 1 } = base;', 'const { b: other = 1 } = base;',
    'const { b } = base;\nfunction run() {\n  if (!b) return null;\n  return b();\n}', 'const b = base.b;\nfunction run() {\n  if (!x || !b) {\n    return;\n  }\n  b();\n}',
    'function run() {\n  if (!base.b) throw new Error();\n  base.b();\n}', 'base.a();', '// base.b()\nconst x = { base: 1 }, y = x.base;']) assert.deepEqual(accused(body), [], body);
  for (const body of ['base.b();', 'const b = base.b;\nb();', 'const { b } = base;\nb();', 'const { b: other } = base;\nif (!b) return;', 'const { b } = base;\nif (!b && x) return;\nb();',
    'const { b } = base;\nif (!b) x();\nb();', 'const b = base.b ?? 1;\nbase.b();']) assert.deepEqual(accused(body), BARE, body);
  assert.deepEqual(accused('run(base);'), ['tool.js usa * do base.js sem reserva'], 'o objeto inteiro: não dá para saber');
  assert.deepEqual(accused('base.b();', './part.js'), [], 'módulo novo: vem junto');
});

// O pending-notes.js da 5.13.3 não tinha unproven; o da 5.13.4 tinha, só para página de PDF; o da 5.13.5, outro para o Editar.
for (const [version, source] of [['5.13.3', ''], ['5.13.4', 'export const unproven = (page) => page.kind === "pdf";'],
  ['5.13.5', 'export const unproven = (page) => page.kind === "pdf";\nexport const unprovenEdits = () => true;']]) test(`Editar novo com o pending-notes.js da ${version}: abre, aplica e deixa o aviso à vista em PDF, foto e Word`, async (context) => {
  const hooks = registerHooks({
    resolve: (specifier, parent, next) => (specifier === './pending-notes.js' && parent.parentURL?.endsWith(`?aba-${version}`)
      ? { url: `data:text/javascript,${encodeURIComponent(`export function pendingNotes() {}\n${source}`)}`, shortCircuit: true } : next(specifier, parent)),
  });
  context.after(() => hooks.deregister());
  const { setupEditor } = await import(`../web/js/editor.js?aba-${version}`);
  const { find, element } = installDom(context, []);
  const saved = [];
  let left = 0;
  // O mínimo que o viewer.js antigo passa: sem warn, e o save não devolve aviso.
  const editor = setupEditor({ stage: element(), hint: element(), save: async (page, edits) => { saved.push([page.kind, edits.length]); }, confirm() {}, leave() { left++; editor.close(); }, zoom: { attach() {}, detach() {}, view() {}, layout() {} } });
  const edits = [{ type: 'rect', x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.2, color: '#000000', width: 2, order: 1 }];
  for (const kind of ['pdf', 'photo', 'document']) {
    await editor.open({ kind, edits }, { blob: new Blob([]), width: 595, height: 842 }, () => true);
    assert.equal(find('#edit').hidden, false, kind);
    assert.equal(find('#edit-note').hidden, false, `aviso em ${kind}`);
    assert.equal(find('#edit-tools').getAttribute('aria-describedby'), 'edit-note', kind);
    await find('#edit-apply').fire('click');
    assert.equal(find('#edit-note').hidden, true, 'some ao sair');
  }
  assert.deepEqual(saved, [['pdf', 1], ['photo', 1], ['document', 1]]);
  assert.equal(left, 3);
});
