// JPEG 2000: o PDF.js pede este nome; o decodificador é o dele, em web/vendor/pdfjs.
import { guarded } from './guard.js';

// O tamanho vem do próprio JPEG 2000, no marcador SIZ (FF51): a decodificação guarda 4 bytes por ponto de cada cor. Lendo
// só uma versão menor da imagem (reduce), a conta cai na mesma proporção.
export function pointsOf(args, bytes) {
  const at = bytes.findIndex((byte, i) => byte === 0xff && bytes[i + 1] === 0x51);
  if (at < 0 || at + 40 > bytes.length) return 0; // sem o marcador, o decodificador recusa sozinho
  const view = new DataView(bytes.buffer, bytes.byteOffset + at);
  const [right, bottom, left, top] = [6, 10, 14, 18].map((offset) => view.getUint32(offset));
  return ((right - left) * (bottom - top) * view.getUint16(38)) / 4 ** (args[5] ?? 0);
}
// Uma folha A4 em cores a 600 dpi são 104 milhões, com 1,3 GB na memória: aparelho com até 4 GB para antes disso.
const LIMIT = (globalThis.navigator?.deviceMemory ?? 8) <= 4 ? 60e6 : 150e6;
export default guarded(() => import('../../vendor/pdfjs/openjpeg_nowasm_fallback.js'), { _jp2_decode: pointsOf }, LIMIT);
