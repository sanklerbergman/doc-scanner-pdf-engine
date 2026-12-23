// JBIG2 e CCITT (fax): o PDF.js pede este nome; o decodificador é o dele, em web/vendor/pdfjs.
import { guarded } from './guard.js';

// O tamanho vem do PDF (largura, altura), 1 bit por ponto.
const pointsOf = (args) => args[2] * args[3];

// Linha de CCITT que não dá para ler fica preta, sem erro. A folha toda preta só vale se o arquivo tem o que ler: cada
// linha de verdade leva pelo menos um bit 1.
const BITS = Uint8Array.from({ length: 256 }, (_, byte) => byte.toString(2).replaceAll('0', '').length);
export function unread(name, args, bytes, image) {
  if (name !== '_ccitt_decode' || !image) return false;
  const [, , width, height, , , , blackIs1] = args;
  const row = Math.ceil(width / 8);
  const spare = row * 8 - width; // bits que sobram no fim da linha
  const black = blackIs1 ? 0xff : 0;
  const allBlack = image.every((byte, i) => (i % row === row - 1 ? (byte ^ black) >> spare === 0 : byte === black));
  return allBlack && bytes.reduce((sum, byte) => sum + BITS[byte], 0) < height / 2;
}

export default guarded(() => import('../../vendor/pdfjs/jbig2_nowasm_fallback.js'), { _jbig2_decode: pointsOf, _ccitt_decode: pointsOf }, 400e6, unread);
