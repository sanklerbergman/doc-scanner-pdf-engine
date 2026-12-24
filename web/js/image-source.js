// A imagem posta pelo Editar, desenhada de novo a partir da cópia do arquivo escolhido, para tirar uma parte dela (#86).
import { decodeFile } from './imaging.js';
import { t } from './i18n.js';

const newCanvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });

/**
 * @param {import('./edit-media.js').ImageRecord} record com file, no tamanho original dele; sem, no da imagem guardada
 * @param {object} options
 * @param {(ctx: CanvasRenderingContext2D) => Promise<void>} options.stored desenha a imagem guardada, quando não há file
 * @param {(ctx: CanvasRenderingContext2D, again: boolean) => void} options.paint tira a parte; again: a segunda vez, já no
 *   tamanho da imagem guardada
 * @param {(width: number, height: number) => HTMLCanvasElement} [options.make]
 * @returns {Promise<HTMLCanvasElement>} no tamanho da imagem guardada. Se o aparelho não desenha o arquivo inteiro, o JPEG
 *   (lossy) sai da imagem guardada, e o resto dá erro
 */
export async function redrawImage(record, { stored, paint, make = newCanvas }) {
  const canvases = [];
  const create = (width, height) => {
    const canvas = make(width, height);
    canvases.push(canvas);
    return canvas.getContext('2d', { willReadFrequently: true });
  };
  try {
    let ctx;
    if (record.file) {
      const image = await decodeFile(record.file);
      try {
        const { width, height } = image;
        ctx = create(width, height);
        // Canvas grande demais para o aparelho não desenha nem dá erro.
        ctx.fillRect(width - 1, height - 1, 1, 1);
        if (ctx.getImageData(width - 1, height - 1, 1, 1).data[3] !== 255) throw new Error('O canvas não desenhou a imagem');
        ctx.clearRect(width - 1, height - 1, 1, 1);
        ctx.drawImage(image.source, 0, 0, width, height);
      } finally {
        image.release();
      }
    } else {
      ctx = create(record.width, record.height);
      await stored(ctx);
    }
    paint(ctx, false);
    if (ctx.canvas.width === record.width && ctx.canvas.height === record.height) return ctx.canvas;
    const small = create(record.width, record.height);
    small.imageSmoothingQuality = 'high'; // como ao escolher a imagem (prepareImage, em edit-image.js)
    small.drawImage(ctx.canvas, 0, 0, record.width, record.height);
    ctx.canvas.width = ctx.canvas.height = 0;
    paint(small, true);
    return small.canvas;
  } catch (err) {
    for (const canvas of canvases) canvas.width = canvas.height = 0;
    if (record.file && record.lossy) return redrawImage({ ...record, file: null }, { stored, paint, make });
    console.error(err);
    throw Object.assign(new Error(t('Não deu para apagar uma parte de uma imagem posta no Editar: o PDF não foi gerado. Ponha uma imagem menor e tente de novo.')), { name: 'RedactionError' });
  }
}
