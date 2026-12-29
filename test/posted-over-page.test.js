// Imagem posta pelo Editar em página de PDF, com uma tarja ao lado do que ela cobre ou sobre ela (#86).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { box, contents, deps, generate, nextOrder, opaque, open } from './helpers/cover-flow.js';
import { makeRawPdf } from './helpers/pdf.js';
import { makeCanvas, jpegOf } from './helpers/canvas.js';
import { storeImage } from '../web/js/edit-media.js';

/** Uma página de PDF com uma linha de texto, com a base a 200 pontos do alto. */
const lineOf = (text, size) => new File([makeRawPdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 5 0 R /Resources << /Font << /F 9 0 R >> >> >>',
  5: { data: `BT 0 g /F ${size} Tf 100 200 Td (${text}) Tj ET` }, 9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
}).bytes], 'linha.pdf', { type: 'application/pdf' });
const bar = (...at) => ({ ...box(...at), color: 'black', order: nextOrder() });
/** Uma imagem lisa, de side x side pixels. */
const posted = (side, ...at) => {
  const picture = makeCanvas(side, side);
  picture.getContext('2d').fillStyle = '#2255aa';
  picture.getContext('2d').fillRect(0, 0, side, side);
  storeImage(`lisa-${side}`, { kind: 'jpeg', width: side, height: side, data: jpegOf(picture), picture });
  return { type: 'image', ...box(...at), image: `lisa-${side}`, order: nextOrder() };
};
// A linha, a imagem posta (o lado dela, em pixels), a tarja e o que ela pinta, em pontos. A margem se mede na imagem: na de 40,
// a tarja vai até a borda dela, em cima, embaixo e à esquerda; à direita, passa dela e fica como foi feita.
const LINES = {
  'a tarja sobre parte da imagem': { text: (digit) => `28${digit}93`, size: 7.37, side: 1200, image: [77.84, 165.92, 129.37, 200.49], at: [86.16, 185.1, 130.41, 193.96] },
  'a tarja sobre parte de uma imagem de 40 por 40': { text: (digit) => `28${digit}93`, size: 7.37, side: 40, image: [77.84, 165.92, 129.37, 200.49], at: [86.16, 185.1, 130.41, 193.96], painted: [77.84, 165.92, 130.41, 200.49] },
  'a tarja ao lado da imagem': { text: (digit) => `75${digit}6`, size: 7.65, side: 40, image: [61.03, 193.57, 146.93, 200.62], at: [81.13, 200.81, 133.6, 231.73] },
};
for (const [name, { text, size, side, image: [x0, y0, x1, y1], at, painted = at }] of Object.entries(LINES)) {
  test(`imagem posta sobre uma linha da página de PDF, com ${name}: o PDF não muda com o algarismo`, async () => {
    const made = [];
    for (const digit of '0123456789') {
      const page = await open('pdf', 1, lineOf(text(digit), size));
      const image = posted(side, x0, y0, x1, y1);
      page.redactions = [bar(...at)];
      await deps.saveEdits(page, [image]);
      const pdf = await generate();
      const [whole] = (await contents(pdf)).pictures.sort((a, b) => b.width - a.width);
      const dot = whole.width / 300;
      let dark = 0;
      for (let y = Math.ceil(y0 * dot); y < y1 * dot; y++) for (let x = Math.ceil(99 * dot); x < 122 * dot; x++) { // só onde a linha está
        if (x > (painted[0] - 1) * dot && x < (painted[2] + 1) * dot && y > (painted[1] - 1) * dot && y < (painted[3] + 1) * dot) continue;
        const q = (y * whole.width + x) * 4;
        if (whole.data[q] < 120 && whole.data[q + 2] < 120) dark++;
      }
      made.push({ pdf, dark });
    }
    assert.deepEqual(made.map(({ dark }) => dark), Array(10).fill(0), 'pontos da linha na imagem da página');
    assert.deepEqual(made.flatMap(({ pdf }, i) => (Buffer.compare(pdf, made[0].pdf) ? [i] : [])), [], 'arquivos diferentes do primeiro');
  });
}
for (const kind of ['pdf', 'scan']) {
  test(`duas imagens postas, uma sobre a outra, sob a mesma tarja, em ${kind}: o PDF é gerado`, async () => {
    for (const [below, above, over] of [[[60, 200, 160, 260], [90, 215, 130, 245], [50, 190, 170, 270]], [[60, 200, 160, 260], [60, 200, 160, 260], [60, 200, 160, 260]]]) {
      const page = await open(kind);
      const images = [opaque(...below), opaque(...above)];
      page.redactions = [bar(...over)];
      await deps.saveEdits(page, images);
      assert.equal((await contents(await generate())).jpeg, true);
    }
  });
}
