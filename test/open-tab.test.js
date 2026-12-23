// Aba aberta na versão anterior quando o site é atualizado: os módulos que ela já carregou continuam os antigos, e os que
// baixa depois são os novos. O que a versão no ar tem está em fixtures/versao-no-ar.json (scripts/gerar-exportados.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { lazyRoots, missingNames, readModule } from '../scripts/lib/modulos.mjs';
import { installDom } from './helpers/dom.js';

const live = JSON.parse(readFileSync(new URL('fixtures/versao-no-ar.json', import.meta.url), 'utf8'));
const folder = new URL('../web/js/', import.meta.url);
const now = Object.fromEntries(readdirSync(folder).filter((name) => name.endsWith('.js')).map((name) => [name, readModule(readFileSync(new URL(name, folder), 'utf8'))]));

test(`aba aberta na versão ${live.version}: os módulos carregados sob demanda só pedem nomes que ela tem`, () => {
  for (const name of ['app.js', 'viewer.js', 'pending-notes.js']) assert.ok(live.opening.includes(name), name);
  const roots = lazyRoots(now);
  for (const name of ['editor.js', 'edit-image.js', 'edit-text-tool.js', 'edit-mark-tools.js', 'form-panel.js', 'document.js', 'pdf-open.js', 'pdf-usage.js', 'pdf-view.js', 'pdf-render.js', 'pdf-crypt.js', 'pdf-append.js', 'sign.js', 'ocr.js']) assert.ok(roots.includes(name), name);
  assert.deepEqual(missingNames(live, now), [], 'use import * as, com um valor para quando o nome não existe');
});

test('o que a conferência acusa: nome que falta na abertura ou num módulo que outro uso já trouxe, e não no que vem junto', () => {
  const read = (files) => Object.fromEntries(Object.entries(files).map(([name, source]) => [name, readModule(source)]));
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
  assert.deepEqual(after({ 'tool.js': "import { n } from './new.js';\nexport const tool = n;", 'new.js': "import { b } from './base.js';\nexport const n = b;" }), ['new.js pede b ao base.js']);
});

// O pending-notes.js da 5.13.3 não tinha unproven; o da 5.13.4 tinha, só para página de PDF.
for (const [version, source] of [['5.13.3', ''], ['5.13.4', 'export const unproven = (page) => page.kind === "pdf";']]) test(`Editar novo com o pending-notes.js da ${version}: abre, aplica e deixa o aviso à vista em PDF, foto e Word`, async (context) => {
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
