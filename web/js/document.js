// Documentos do Word no app: abre o .docx, distribui em páginas e desenha as miniaturas.
// Carregado só quando aparece o primeiro .docx (app.js), junto com docx.js, layout.js e o resto.
import { readDocx, DocxError } from './docx.js';
import { layoutDocument } from './layout.js';
import { textWidth } from './fonts.js';
import { readJpegInfo } from './pdf.js';
import { cleanJpeg, readOrientation, withoutOrientation, orientationInBox, orientationMatrix, composeOrientation } from './jpeg-clean.js';
import { croppedOrientation, cropRegion, hasOrientation } from './image-crop.js';
import { t, plural } from './i18n.js';

// Erros com mensagem pronta para mostrar (arquivo antigo, corrompido, com senha, grande demais).
export { DocxError };

/**
 * @param {File} file
 * @returns {Promise<{pages: Array<{width: number, height: number, items: Array}>, notes: string[]}>}
 */
export async function openDocument(file) {
  const doc = await readDocx(new Uint8Array(await file.arrayBuffer()));
  let layout;
  try {
    layout = layoutDocument(doc);
  } catch (err) {
    if (err instanceof RangeError) throw new DocxError(err.message); // documento com páginas demais
    throw err;
  }
  const images = await prepareImages(doc.images, layout.pages.flatMap((page) => page.items.filter((item) => item.type === 'image')));
  // Cada imagem da página leva os bytes do JPEG (para o PDF) e a imagem pronta para desenhar (miniatura).
  // A que não deu para abrir sai da página e entra no aviso.
  const failed = new Set();
  for (const page of layout.pages) {
    page.items = page.items.filter((item) => {
      if (item.type !== 'image') return true;
      const image = images.get(item);
      if (!image) { failed.add(variantKey(item)); return false; }
      item.jpeg = image.jpeg;
      item.bitmap = image.bitmap;
      item.drawn = image.drawn;
      item.full = image.full;
      item.size = image.size;
      return true;
    });
  }
  doc.notes.images += failed.size;
  return { pages: layout.pages, notes: describeNotes(doc.notes, layout.missing) };
}

const MAX_IMAGE_SIDE = 2400; // imagens convertidas (PNG, GIF…) não precisam passar disso no PDF
const REDRAWN_QUALITY = 0.92; // imagem virada (EXIF ou Word) ou recortada: redesenhada no tamanho original

// Um recorte, uma variante: a mesma imagem pode aparecer inteira num lugar e recortada noutro.
const variantKey = ({ image, crop }) => JSON.stringify([image, crop && [crop.l, crop.t, crop.r, crop.b]]);

// A imagem de cada item, sem nada além do que se vê (#55). JPEG em RGB ou cinza entra no PDF sem recompressão, só com
// os metadados fora (jpeg-clean.js); o resto (PNG, GIF, WebP, BMP, JPEG em CMYK ou com estrutura inesperada) é
// convertido em JPEG pelo canvas, com fundo branco no lugar da transparência.
// Foto com orientação no EXIF: a posição depende da caixa de cada item, então a mesma foto pode ter duas variantes.
// Imagem recortada no Word (#60): cada recorte é outra variante, só com os pixels que aparecem. A parte cortada não
// entra nem no JPEG nem no bitmap; recorte que não dá para seguir deixa só aquele item de fora.
// Giro e espelhamento do Word (#63): entram depois da posição e do recorte, nos pixels. A caixa do item já é a da imagem
// girada; a posição da foto se decide pela caixa sem giro (item.turn).
// Cada variante só é feita se algum item usar, e os itens que a dividem levam o mesmo objeto (pdf.js junta por ele).
// Para rewriteImage (app.js, #86): drawn, o jpeg foi feito aqui; full, só com o bitmap reduzido, desenha a imagem no
// tamanho original.
async function prepareImages(images, items) {
  const out = new Map();
  for (const [path, image] of images) {
    const used = items.filter((item) => item.image === path);
    if (!used.length) continue;
    try {
      const source = await openImage(image);
      const variants = new Map();
      for (const item of used) {
        const { crop, turn } = item;
        const box = turn ?? item;
        const placed = crop
          ? croppedOrientation(source.orientation, source.bitmap, crop, box)
          : orientationInBox(source.orientation, source.bitmap, box);
        const orientation = placed && composeOrientation(placed, turn?.orientation ?? 1);
        // O recorte vale na posição de antes do giro: com outra posição, as mesmas frações são outro pedaço.
        const key = crop ? `${orientation} ${placed} ${variantKey(item)}` : orientation;
        if (!variants.has(key)) {
          const variant = crop
            ? await cropVariant(source, orientation, crop, placed).catch((err) => console.warn(`Imagem recortada ${path} ficou de fora:`, err.message))
            : await makeVariant(source, orientation);
          if (variant?.reduced) variant.full = () => wholeVariant(image, orientation, crop, placed);
          variants.set(key, variant);
        }
        if (variants.get(key)) out.set(item, variants.get(key));
      }
      if (!variants.has(1)) source.bitmap.close();
    } catch (err) {
      console.warn(`Imagem ${path} ficou de fora:`, err.message);
    }
  }
  return out;
}

// Abre a imagem como está gravada. O bitmap nunca sai de bytes com orientação no EXIF: os navegadores não concordam
// sobre girar ou não, e aqui o giro é sempre do app (makeVariant).
// jpeg: os bytes limpos, quando podem ir para o PDF sem recompressão; senão, null.
async function openImage({ bytes, type }) {
  let source = bytes;
  let jpeg = null;
  let orientation = 1;
  if (type === 'image/jpeg') {
    const exif = readOrientation(bytes);
    ({ orientation } = exif);
    try {
      source = cleanJpeg(bytes);
      const { components } = readJpegInfo(source);
      if (components === 1 || components === 3) jpeg = source;
    } catch (err) {
      console.warn('Imagem redesenhada:', err.message);
      source = withoutOrientation(bytes, exif.offsets);
    }
  }
  // Fora do JPEG, o giro do EXIF fica por conta do navegador: não dá para saber onde o recorte cai (cropVariant).
  const unsure = hasOrientation(bytes, type);
  return { bitmap: await createImageBitmap(new Blob([source], { type })), jpeg, orientation, unsure, photo: type === 'image/jpeg' };
}

// Imagem na posição pedida: os bytes para o PDF e o bitmap da prévia, sempre iguais um ao outro.
async function makeVariant({ bitmap, jpeg, photo }, orientation) {
  if (orientation === 1) return { jpeg: jpeg ?? (await drawJpeg(bitmap, { maxSide: MAX_IMAGE_SIDE, quality: 0.9 })).jpeg, bitmap, drawn: !jpeg, size: { width: bitmap.width, height: bitmap.height } };
  const options = { orientation, quality: REDRAWN_QUALITY, preview: true, maxSide: photo ? Infinity : MAX_IMAGE_SIDE };
  try {
    return await drawJpeg(bitmap, options);
  } catch (err) {
    if (!photo) throw err;
    return drawJpeg(bitmap, { ...options, maxSide: MAX_IMAGE_SIDE }); // maior que o canvas deste aparelho
  }
}

// Só o pedaço que aparece da imagem, com a sobra do recorte negativo em branco.
// placed: a posição em que o recorte foi feito; orientation: a final, com o giro do Word.
async function cropVariant(source, orientation, crop, placed) {
  const { bitmap, jpeg } = source;
  const { piece, frame } = await cropPiece(source, crop, placed);
  try {
    const options = { orientation, frame, quality: REDRAWN_QUALITY, preview: true };
    // A sobra não faz a imagem passar do tamanho da original (ou do limite das convertidas).
    const maxSide = jpeg ? Math.max(MAX_IMAGE_SIDE, bitmap.width, bitmap.height) : MAX_IMAGE_SIDE;
    try {
      return await drawJpeg(piece, { ...options, maxSide });
    } catch (err) {
      if (maxSide === MAX_IMAGE_SIDE) throw err;
      return await drawJpeg(piece, { ...options, maxSide: MAX_IMAGE_SIDE }); // maior que o canvas deste aparelho
    }
  } finally {
    piece.close();
  }
}

// O pedaço copiado 1:1, antes de qualquer redução: a suavização não alcança os pixels cortados.
async function cropPiece({ bitmap, unsure }, crop, placed) {
  if (unsure || !placed) throw new Error('o arquivo não diz em que posição o recorte foi feito');
  const region = cropRegion(bitmap, crop, placed);
  if (!region) throw new Error('o recorte não deixa nenhum pixel');
  const { x, y, w, h, frame } = region;
  return { piece: await createImageBitmap(bitmap, x, y, w, h), frame };
}

// A mesma imagem de makeVariant ou cropVariant, no tamanho original, num canvas. Aberta do arquivo só quando alguém pede:
// guardar todas assim pesaria na memória.
async function wholeVariant(image, orientation, crop, placed) {
  const source = await openImage(image);
  try {
    if (!crop) return drawCanvas(source.bitmap, { orientation }).canvas;
    const { piece, frame } = await cropPiece(source, crop, placed);
    try {
      return drawCanvas(piece, { orientation, frame }).canvas;
    } finally {
      piece.close();
    }
  } finally {
    source.bitmap.close();
  }
}

// frame: a área toda, com o bitmap em (left, top); sem ela, só o bitmap.
function drawCanvas(bitmap, { orientation = 1, maxSide = Infinity, frame = { left: 0, top: 0, width: bitmap.width, height: bitmap.height } }) {
  const scale = Math.min(1, maxSide / Math.max(frame.width, frame.height));
  const w = Math.max(1, Math.round(frame.width * scale));
  const h = Math.max(1, Math.round(frame.height * scale));
  // O bitmap dentro da área, em pixels inteiros. Com sobra demais em volta, ele some: não há o que mostrar.
  const span = (start, size, total, room) => {
    if (total === size) return [0, room];
    const from = Math.round(start * scale);
    const length = Math.round((start + size) * scale) - from;
    if (!(length > 0)) throw new Error('a sobra do recorte é grande demais');
    return [from, length];
  };
  const [left, across] = span(frame.left, bitmap.width, frame.width, w);
  const [top, down] = span(frame.top, bitmap.height, frame.height, h);
  const { matrix, width, height } = orientationMatrix(orientation, w, h);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.setTransform(...matrix);
  ctx.drawImage(bitmap, left, top, across, down);
  const [wide, high] = [Math.round(frame.width), Math.round(frame.height)];
  return { canvas, reduced: scale < 1, size: orientation > 4 ? { width: high, height: wide } : { width: wide, height: high } }; // size: o de antes de reduzir
}

async function drawJpeg(bitmap, { quality, preview = false, ...options }) {
  const { canvas, reduced, size } = drawCanvas(bitmap, options);
  try {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob) throw new Error('falha ao converter');
    return { jpeg: cleanJpeg(new Uint8Array(await blob.arrayBuffer())), bitmap: preview ? await createImageBitmap(canvas) : null, drawn: true, reduced, size };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function list(items) {
  return items.length < 2 ? items.join('') : t('{a} e {b}', { a: items.slice(0, -1).join(', '), b: items[items.length - 1] });
}

// Frases curtas sobre o que não aparece igual no PDF.
export function describeNotes(notes, missing = []) {
  const out = [];
  const left = [];
  if (notes.images) left.push(plural(notes.images, '{n} imagem', '{n} imagens'));
  if (notes.charts) left.push(plural(notes.charts, '{n} gráfico', '{n} gráficos'));
  if (notes.shapes) left.push(plural(notes.shapes, '{n} forma ou caixa de texto', '{n} formas ou caixas de texto'));
  if (notes.equations) left.push(plural(notes.equations, '{n} equação', '{n} equações'));
  if (notes.footnotes) left.push(plural(notes.footnotes, '{n} nota de rodapé', '{n} notas de rodapé'));
  if (notes.embedded) left.push(plural(notes.embedded, '{n} conteúdo embutido', '{n} conteúdos embutidos'));
  if (left.length) out.push(t('Ficou de fora do PDF: {list}.', { list: list(left) }));
  if (notes.columns) out.push(t('O texto em colunas aparece numa coluna só.'));
  if (missing.length) {
    const shown = missing.filter((char) => !/\p{Co}/u.test(char)).slice(0, 5);
    out.push(shown.length
      ? t('Alguns caracteres ({chars}) não existem nas fontes do PDF e viraram "?".', { chars: shown.join(' ') })
      : t('Alguns símbolos não existem nas fontes do PDF e viraram "?".'));
  }
  return out;
}

// Fontes do sistema mais parecidas com as do PDF. A miniatura usa as larguras do PDF (maxWidth),
// então a diferença entre as fontes só aparece no desenho das letras, nunca no lugar das palavras.
const CSS_FAMILIES = {
  Helvetica: 'Helvetica, Arial, "Liberation Sans", sans-serif',
  Times: '"Times New Roman", Times, "Liberation Serif", serif',
  Courier: '"Courier New", Courier, "Liberation Mono", monospace',
};

function cssFont(font, size) {
  const [family, variant = ''] = font.split('-');
  const italic = /Italic|Oblique/.test(variant) ? 'italic ' : '';
  const bold = /Bold/.test(variant) ? 'bold ' : '';
  return `${italic}${bold}${size}px ${CSS_FAMILIES[family]}`;
}

const cssColor = (color) => (color ? `rgb(${color.map((c) => Math.round(c * 255)).join(' ')})` : '#000');

/**
 * Desenha uma página de documento num canvas, do jeito que vai sair no PDF.
 * @param {{width: number, height: number, items: Array}} page
 * @param {{maxSide: number, rotation?: number}} options
 */
export function drawDocumentPage(page, { maxSide, rotation = 0 }) {
  const scale = maxSide / Math.max(page.width, page.height);
  const w = Math.max(1, Math.round(page.width * scale));
  const h = Math.max(1, Math.round(page.height * scale));
  const sideways = rotation % 180 !== 0;
  const canvas = document.createElement('canvas');
  canvas.width = sideways ? h : w;
  canvas.height = sideways ? w : h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.translate(-w / 2, -h / 2);
  ctx.scale(w / page.width, h / page.height);

  // Fundos e imagens por baixo, como no PDF; depois texto, linhas e bordas.
  for (const item of page.items) {
    if (item.type === 'rect') {
      ctx.fillStyle = cssColor(item.color);
      ctx.fillRect(item.x, item.y, item.w, item.h);
    } else if (item.type === 'image' && item.bitmap) {
      ctx.drawImage(item.bitmap, item.x, item.y, item.w, item.h);
    }
  }
  for (const item of page.items) {
    if (item.type === 'rect' || item.type === 'image') continue;
    if (item.type === 'redaction') {
      ctx.fillStyle = '#000';
      ctx.fillRect(item.x, item.y, item.w, item.h);
      continue;
    }
    if (item.type === 'line') {
      ctx.strokeStyle = cssColor(item.color);
      ctx.lineWidth = item.width;
      ctx.beginPath();
      ctx.moveTo(item.x1, item.y1 ?? item.y);
      ctx.lineTo(item.x2, item.y2 ?? item.y);
      ctx.stroke();
      continue;
    }
    ctx.fillStyle = cssColor(item.color);
    ctx.font = cssFont(item.font, item.size);
    const y = item.y - item.rise;
    const draw = (text, x) => {
      const width = textWidth(text, item.font, item.size);
      if (width > 0) ctx.fillText(text, x, y, width);
      return width;
    };
    if (!item.wordSpacing) {
      draw(item.text, item.x);
      continue;
    }
    // Texto justificado: palavra por palavra, com o espaço extra entre elas.
    const space = textWidth(' ', item.font, item.size) + item.wordSpacing;
    let x = item.x;
    for (const word of item.text.split(' ')) x += draw(word, x) + space;
  }
  return canvas;
}
