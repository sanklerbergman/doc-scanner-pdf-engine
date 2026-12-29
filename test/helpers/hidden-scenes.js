// As cenas dos testes hidden-edges*.test.js: a imagem na foto e no Word, e como olhar os pontos dela no PDF.
import { ink, box, nextOrder, OPEN } from './cover-flow.js';
import { makeCanvas, jpegOf } from './canvas.js';
import { makeDocx, p, drawing } from './docx.js';
import { flateImage, storeImage } from '../../web/js/edit-media.js';

export const AROUND = [120, 160, 215];
export const SHEET = '<w:sectPr><w:pgSz w:w="6000" w:h="8000"/><w:pgMar w:top="1640" w:bottom="400" w:left="800" w:right="400" w:header="0" w:footer="0"/></w:sectPr>';
const SIZE = [160, 120]; // a imagem na página do Word, em pontos

/** Uma imagem com a cor que color devolve em cada ponto dela, de 0 a 1. */
export function picture(width, height, color) {
  const canvas = makeCanvas(width, height);
  for (let y = 0, q = 0; y < height; y++) for (let x = 0; x < width; x++, q += 4) canvas.data.set([...color((x + 0.5) / width, (y + 0.5) / height), 255], q);
  return canvas;
}
export const photoFile = (canvas) => new File([jpegOf(canvas)], 'foto.jpg', { type: 'image/jpeg' });
export const wordFile = (canvas, { size = SIZE, copies = 1 } = {}) => new File([makeDocx({
  body: `${Array(copies).fill(`<w:p><w:pPr><w:pageBreakBefore/></w:pPr>${drawing('rIdFoto', ...size)}</w:p>${p(OPEN)}`).join('')}${SHEET}`,
  rels: [['rIdFoto', 'image', 'media/foto.jpg']], extra: { 'word/media/foto.jpg': jpegOf(canvas) },
})], 'foto.docx');
/** Uma foto com a imagem num canto, a 40 e 82 pontos, de 160x120. */
export const cornerPhoto = (canvas) => {
  const fine = canvas.width / 160;
  const whole = picture(300 * fine, 400 * fine, () => AROUND);
  whole.getContext('2d').drawImage(canvas, 40 * fine, 82 * fine, canvas.width, canvas.height);
  return photoFile(whole);
};
export const FILES = { photo: photoFile, word: wordFile };
/** Uma caixa na imagem, de 0 a 1, em pontos da página. */
export const on = (page, [x0, y0, x1, y1]) => {
  const item = page.layout?.items.find((each) => each.type === 'image') ?? { x: 0, y: 0, w: 300, h: 400 };
  return [item.x + x0 * item.w, item.y + y0 * item.h, item.x + x1 * item.w, item.y + y1 * item.h];
};
export const biggest = ({ pictures }) => [...pictures].sort((a, b) => b.width * b.height - a.width * a.height)[0];
export const at = ({ width, height, data }, u, v) => [...data.subarray((Math.floor(v * height) * width + Math.floor(u * width)) * 4).slice(0, 3)];
export const near = (a, b, slack = 3) => a.every((v, c) => Math.abs(v - b[c]) <= slack);
let made = 0;
/** Uma imagem lisa, com a opacidade dada. */
export async function plate(alpha, where, color = [34, 85, 170]) {
  const canvas = makeCanvas(40, 40);
  for (let q = 0; q < canvas.data.length; q += 4) canvas.data.set([...color, Math.round(alpha * 255)], q);
  const id = `lisa-${++made}`;
  storeImage(id, { ...await flateImage(canvas.data, 40, 40), picture: canvas });
  return { type: 'image', ...box(...where), image: id, order: nextOrder() };
}
export const dense = ([x0, y0, x1, y1], unit) => ink(Array.from({ length: Math.ceil((y1 - y0) / 2) + 1 }, (_, i) => [[x0, y0 + i * 2], [x1, y0 + i * 2]]), 4 * unit);
