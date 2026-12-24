// A assinatura em laços sobre um texto de letra 10, em imagem do Word de 200x100 pontos, e quanto do texto à vista continua lá.
import { makeCanvas } from './canvas.js';
import { box, nextOrder } from './cover-flow.js';
import { flateImage, storeImage } from '../../web/js/edit-media.js';

export const FINE = 6; // pixels por ponto da imagem do Word
const LINE = 'Valor 1.234,56 conta 98765-4 ag';
let made = 0;
/** Os laços de uma assinatura, com a distância dada, em pontos, entre um traço e o seguinte. */
export const loops = (gap) => Array.from({ length: Math.floor(110 / gap) * 24 + 1 }, (_, i) => {
  const [t, a] = [i / 24, (i / 12) * Math.PI];
  return [45 + t * gap + 5 * Math.sin(a), 50 + 26 * Math.cos(a) * (0.75 + 0.25 * Math.sin(t))];
});
/** Os laços num canvas com density pixels por ponto, a off pontos do canto. */
export function signature(ctx, gap, density, color, off = 0) {
  Object.assign(ctx, { strokeStyle: color, lineWidth: 1.2 * density, lineCap: 'round', lineJoin: 'round' });
  ctx.beginPath();
  loops(gap).forEach(([x, y], i) => (i ? ctx.lineTo((x + off) * density, (y + off) * density) : ctx.moveTo((x + off) * density, (y + off) * density)));
  ctx.stroke();
}
/** A mesma, em PNG de fundo transparente, posta na imagem do Word (item) pela ferramenta Imagem. */
export async function signedImage(gap, item, density = 4, off = 0) {
  const canvas = makeCanvas(Math.round(200 * density), Math.round(100 * density));
  signature(canvas.getContext('2d'), gap, density, '#1d2e88');
  const id = `assinada-${++made}`;
  storeImage(id, { ...await flateImage(canvas.data, canvas.width, canvas.height), picture: canvas });
  return { type: 'image', ...box(item.x + off, item.y + off, item.x + off + item.w, item.y + off + item.h), image: id, order: nextOrder() };
}
const blank = (width, height) => { const canvas = makeCanvas(width, height); canvas.data.fill(255); return canvas; };
export const written = () => {
  const canvas = blank(200 * FINE, 100 * FINE);
  Object.assign(canvas.getContext('2d'), { fillStyle: '#101010', font: `${10 * FINE}px Helvetica` });
  for (let i = 0; i < 6; i++) canvas.getContext('2d').fillText(LINE, 10 * FINE, (22 + i * 13) * FINE);
  return canvas;
};
/** As letras que se leem perto da assinatura, só pelos pontos que ela não toca. Fora as que ela mesma cobre em boa parte. */
export function reading(image, clear) {
  const w = 200 * FINE;
  const high = 13 * FINE;
  const ctx = makeCanvas(1, 1).getContext('2d');
  ctx.font = `${10 * FINE}px Helvetica`;
  const shapes = new Map([...new Set(LINE.replaceAll(' ', ''))].map((char) => {
    const cell = blank(12 * FINE, high);
    Object.assign(cell.getContext('2d'), { fillStyle: '#101010', font: ctx.font });
    cell.getContext('2d').fillText(char, 0, 10 * FINE);
    return [char, cell];
  }));
  let out = '';
  for (let row = 1; row < 5; row++) {
    [...LINE].forEach((char, i) => {
      const left = Math.round(10 * FINE + ctx.measureText(LINE.slice(0, i)).width);
      if (char === ' ' || left < 38 * FINE || left > 155 * FINE) return;
      const [top, wide] = [(12 + row * 13) * FINE, Math.round(ctx.measureText(char).width)];
      const own = shapes.get(char);
      let [ink, free] = [0, 0];
      for (let y = 0; y < high; y++) for (let x = 0; x < wide; x++) {
        if (own.data[(y * own.width + x) * 4] >= 100) continue;
        ink++;
        free += clear[(top + y) * w + left + x];
      }
      if (free < ink * 0.6) return;
      let best = [Infinity, ''];
      for (const [name, cell] of shapes) {
        let sum = 0;
        for (let y = 0; y < high; y++) for (let x = 0; x < wide; x++) {
          const p = (top + y) * w + left + x;
          if (clear[p]) sum += Math.abs(image.data[p * 4] - cell.data[(y * cell.width + x) * 4]);
        }
        if (sum < best[0]) best = [sum, name];
      }
      out += best[1];
    });
  }
  return out;
}
/** all: os pontos de tinta à vista perto da assinatura; share: quanto deles mudou, em %. */
export function faded(source, sent, clear) {
  let [all, lost] = [0, 0];
  for (let y = 22 * FINE + 1; y < 78 * FINE; y++) for (let x = 38 * FINE + 1; x < 162 * FINE; x++) {
    const p = y * sent.width + x;
    if (!clear[p] || source.data[p * 4] >= 100) continue;
    all++;
    if (sent.data[p * 4] - source.data[p * 4] > 100) lost++;
  }
  return { all, share: (100 * lost) / all };
}
