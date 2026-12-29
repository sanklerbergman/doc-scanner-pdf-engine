// Imagem posta pelo Editar (#86): o que o app guarda do arquivo escolhido, a imagem que o aparelho não desenha no tamanho
// original e o resumo do OCR da página de PDF em que ela está.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, openAsBlob } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { imageRecord } from '../web/js/edit-media.js';
import { allPages, app, box, contents, deps, generate, ink, nextOrder, opaque, open, until, words } from './helpers/cover-flow.js';
import { jpegOf, makeCanvas } from './helpers/canvas.js';

const COLORS = ['#c03020', '#208040', '#2040c0', '#c0a020'];
/** Uma imagem de quatro faixas, com as cores a partir de first. */
function bands(first = 0, width = 400, height = 100) {
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d');
  for (let i = 0; i < 4; i++) { ctx.fillStyle = COLORS[(i + first) % 4]; ctx.fillRect((i * width) / 4, 0, width / 4, height); }
  return jpegOf(canvas);
}
/** Uma página de Word com a imagem do arquivo posta e uma edição sobre parte dela: a imagem no PDF pronto. */
async function post(file, before = () => {}) {
  const page = await open('word'); // a lista limpa tira as imagens da memória
  const { prepareImage } = await import('../web/js/edit-image.js');
  const { id, width } = await prepareImage(file);
  await deps.saveEdits(page, [{ type: 'image', ...box(40, 180, 240, 230), image: id, order: nextOrder() }, opaque(100, 190, 130, 220)]);
  await before(imageRecord(id), width);
  return biggest((await contents(await generate())).pictures);
}
const biggest = (pictures) => pictures.sort((a, b) => b.width - a.width)[0];
const same = (a, b) => a.width === b.width && !Buffer.compare(Buffer.from(a.data.buffer), Buffer.from(b.data.buffer));
const jpeg = (bytes) => new File([bytes], 'imagem.jpg', { type: 'image/jpeg' });

test('a imagem posta é a do arquivo escolhido, mesmo que ele saia do lugar antes de gerar', async (context) => {
  const folder = await promisify(mkdtemp)(join(tmpdir(), 'imagem-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'imagem.jpg');
  await writeFile(path, bands());
  const seen = await post(await openAsBlob(path, { type: 'image/jpeg' }), () => rm(path));
  assert.equal(seen.width, 400);
  assert.ok(same(seen, await post(jpeg(bands()))));
});

test('a imagem posta é a do arquivo escolhido, mesmo que ele mude de conteúdo', async () => {
  // Cada leitura depois da primeira do arquivo inteiro já encontra outra imagem.
  class Changing extends File {
    #read = 0;
    async arrayBuffer() { return new Blob([bands(this.#read++ ? 2 : 0)]).arrayBuffer(); }
  }
  const [seen, right, other] = [await post(new Changing([bands()], 'imagem.jpg', { type: 'image/jpeg' })), await post(jpeg(bands())), await post(jpeg(bands(2)))];
  assert.ok(same(seen, right));
  assert.ok(!same(seen, other));
});

test('imagem posta que o aparelho não desenha no tamanho original: a JPEG sai da imagem guardada, a outra não sai', async (context) => {
  const create = document.createElement;
  context.after(() => { document.createElement = create; });
  const small = () => {
    document.createElement = (tag, ...rest) => {
      const element = create.call(document, tag, ...rest);
      if (tag !== 'canvas') return element;
      const { getContext } = element;
      element.getContext = (...args) => {
        const ctx = getContext.apply(element, args);
        return element.width > 2000 ? Object.assign(ctx, { drawImage() {}, fillRect() {} }) : ctx;
      };
      return element;
    };
  };
  const file = () => jpeg(bands(0, 2400, 600));
  const seen = await post(file(), (record, width) => { assert.deepEqual([width, record.lossy], [2000, true]); small(); });
  document.createElement = create;
  const at = (u, v) => [...seen.data.subarray((Math.floor(v * seen.height) * seen.width + Math.floor(u * seen.width)) * 4).slice(0, 3)];
  assert.equal(seen.width, 2000);
  assert.ok(at(0.1, 0.5)[0] > 150 && at(0.1, 0.5)[1] < 90, `à vista: ${at(0.1, 0.5)}`);
  assert.deepEqual(at(0.38, 0.5), [255, 255, 255], 'sob a edição');
  await assert.rejects(post(file(), (record) => { record.lossy = false; small(); }), /Não deu para apagar uma parte de uma imagem posta no Editar/);
});

test('resumo do OCR: a página de PDF que segue copiada não conta como a que sai como imagem', async () => {
  const page = await open('pdf');
  const { prepareImage } = await import('../web/js/edit-image.js');
  const { id } = await prepareImage(new Blob([bands()], { type: 'image/jpeg' }));
  await deps.saveEdits(page, [{ type: 'image', ...box(40, 180, 240, 230), image: id, order: nextOrder() }, ink([[[80, 200], [220, 205]]], 1)]);
  const summary = () => app.find('#more-ocr-state').textContent;
  const before = summary();
  allPages(({ position }) => [words(`${position} de 1`, 10, 250, 376)]);
  await until(() => page.sheet, 'medida');
  assert.ok(page.cover.value.quiet);
  assert.equal(page.sheet.covered, false);
  assert.equal(summary(), before);
  allPages(null);
});
