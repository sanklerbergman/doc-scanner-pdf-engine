// Limpeza de um JPEG sem recomprimir: só passa o que é preciso para a imagem aparecer (tabelas, cabeçalho, dados
// comprimidos, JFIF, Adobe e perfil de cor). Metadados, comentários, miniaturas e o que vem depois do fim ficam de fora.
// A regra é por lista do que fica: o que não estiver nela sai, e estrutura fora do esperado é recusada (JpegError);
// quem chama redesenha a imagem no canvas (document.js).
// Também daqui: a orientação guardada no EXIF, e a escolha da posição da foto pela caixa dela no Word.

export class JpegError extends Error {}

const fail = (reason) => { throw new JpegError(`JPEG recusado: ${reason}`); };

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const DQT = 0xdb;
const DNL = 0xdc;
const DRI = 0xdd;
const DHT = 0xc4;
const COM = 0xfe;
const isRestart = (marker) => marker >= 0xd0 && marker <= 0xd7;
const isApp = (marker) => marker >= 0xe0 && marker <= 0xef;

const startsWith = (data, text) => data.length >= text.length && [...text].every((char, i) => data[i] === char.charCodeAt(0));

/**
 * Reescreve o JPEG só com o que fica. Os pixels decodificados são os mesmos; sem nada a tirar, os bytes também.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 * @throws {JpegError} estrutura inesperada: a imagem não pode ir como veio
 */
export function cleanJpeg(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== SOI) fail('sem o começo de JPEG');
  const out = [bytes.subarray(0, 2)];
  const keep = (marker, data) => {
    const length = data.length + 2;
    out.push(Uint8Array.of(0xff, marker, length >> 8, length & 0xff), data);
  };
  const profile = []; // partes do perfil de cor: {at: lugar em out, data}
  const tables = []; // tabelas de Huffman em uso (0 a 3: DC; 4 a 7: AC)
  let frame = null;
  let interval = 0;
  let scans = 0;
  let jfif = false;
  let adobe = false;

  let i = 2;
  for (;;) {
    // Bytes soltos entre segmentos não passam: anda até o próximo marcador.
    while (i < bytes.length && !(bytes[i] === 0xff && bytes[i + 1] !== 0xff && bytes[i + 1] !== 0)) i++;
    if (i + 1 >= bytes.length) fail('sem o fim da imagem');
    const marker = bytes[i + 1];
    i += 2;
    if (marker === EOI) break;
    if (i + 2 > bytes.length) fail('segmento cortado');
    if (marker < 0xc0 || isRestart(marker) || marker === SOI) fail(`marcador ${marker.toString(16)} fora do lugar`);
    const length = (bytes[i] << 8) | bytes[i + 1];
    if (length < 2 || i + length > bytes.length) fail('tamanho de segmento inválido');
    const data = bytes.subarray(i + 2, i + length);
    i += length;

    if (marker === COM) continue;
    if (isApp(marker)) {
      if (scans) continue; // depois do primeiro scan, nenhum deles muda a imagem
      if (marker === 0xe0 && startsWith(data, 'JFIF\0')) {
        if (jfif) continue;
        jfif = true;
        if (data.length < 14) fail('JFIF curto');
        const plain = data.slice(0, 14);
        plain[12] = plain[13] = 0; // sem miniatura
        keep(marker, plain);
      } else if (marker === 0xee && startsWith(data, 'Adobe')) {
        if (adobe || data.length < 12) fail('segmento Adobe inesperado');
        adobe = true;
        keep(marker, data.subarray(0, 12));
      } else if (marker === 0xe2 && startsWith(data, 'ICC_PROFILE\0')) {
        profile.push({ at: out.length, data });
        out.push(new Uint8Array(), new Uint8Array()); // preenchidos no fim, quando o perfil estiver inteiro
      }
      continue;
    }
    if (marker === DQT) {
      let k = 0;
      while (k < data.length) {
        if (data[k] >> 4 > 1 || (data[k] & 15) > 3) fail('tabela de quantização inválida');
        k += 1 + 64 * ((data[k] >> 4) + 1);
      }
      if (!k || k !== data.length) fail('tabela de quantização com sobra');
      keep(marker, data);
    } else if (marker === DHT) {
      readHuffman(data, tables);
      keep(marker, data);
    } else if (marker === DRI) {
      if (data.length !== 2) fail('intervalo de reinício inválido');
      interval = (data[0] << 8) | data[1];
      keep(marker, data);
    } else if (marker === DNL) {
      if (data.length !== 2 || !scans) fail('número de linhas inválido');
      keep(marker, data);
    } else if (marker >= 0xc0 && marker <= 0xc2) {
      if (frame) fail('dois cabeçalhos de imagem');
      frame = readFrame(data, marker === 0xc2);
      keep(marker, data);
    } else if (marker === SOS) {
      if (!frame) fail('dados antes do cabeçalho');
      const scan = readScan(data, frame, tables);
      keep(marker, data);
      const { parts, end } = splitScan(bytes, i, interval);
      checkScan(bytes, parts, scan, frame, interval);
      parts.forEach(([from, to], n) => {
        if (n) out.push(Uint8Array.of(0xff, 0xd0 + ((n - 1) % 8)));
        out.push(bytes.subarray(from, to));
      });
      i = end;
      scans++;
    } else {
      // Codificação aritmética, sem perda ou hierárquica: não dá para conferir os dados, e quase nada as desenha.
      fail(`marcador ${marker.toString(16)} sem suporte`);
    }
  }
  if (!scans) fail('sem imagem');
  placeProfile(profile, out);
  out.push(Uint8Array.of(0xff, EOI));

  const clean = new Uint8Array(out.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of out) {
    clean.set(part, at);
    at += part.length;
  }
  return clean;
}

// Perfil de cor (ICC), que pode vir em vários segmentos numerados: confere as partes e corta o que passar do
// tamanho que o próprio perfil declara.
function placeProfile(profile, out) {
  if (!profile.length) return;
  const HEAD = 14; // "ICC_PROFILE\0", número da parte e total de partes
  const parts = [...profile].sort((a, b) => a.data[12] - b.data[12]);
  if (parts.some(({ data }, n) => data.length <= HEAD || data[12] !== n + 1 || data[13] !== parts.length)) fail('perfil de cor incompleto');
  const start = parts[0].data.subarray(HEAD);
  if (start.length < 128 || !startsWith(start.subarray(36), 'acsp')) fail('perfil de cor inválido');
  let left = new DataView(start.buffer, start.byteOffset).getUint32(0);
  for (const { at, data } of parts) {
    const size = Math.min(left, data.length - HEAD);
    if (!size) fail('perfil de cor com sobra');
    left -= size;
    const length = HEAD + size + 2;
    out[at] = Uint8Array.of(0xff, 0xe2, length >> 8, length & 0xff);
    out[at + 1] = data.subarray(0, HEAD + size);
  }
  if (left) fail('perfil de cor cortado');
}

// ---------- Dados comprimidos ----------
// Conferidos símbolo por símbolo, sem montar a imagem: é o único jeito de saber onde os dados acabam de verdade, e
// de perceber algo escrito entre o último bloco e o marcador seguinte.

export function readFrame(data, progressive) {
  const count = data[5];
  if (data.length !== 6 + 3 * count || !count || count > 4) fail('cabeçalho de imagem inválido');
  const height = (data[1] << 8) | data[2];
  const width = (data[3] << 8) | data[4];
  if (data[0] !== 8 || !width || !height) fail('tamanho ou precisão sem suporte');
  const components = [];
  for (let n = 0; n < count; n++) {
    const [id, sampling, table] = data.subarray(6 + 3 * n);
    const h = sampling >> 4;
    const v = sampling & 15;
    if (!h || !v || h > 4 || v > 4 || table > 3 || components.some((c) => c.id === id)) fail('componente inválido');
    components.push({ id, h, v });
  }
  const maxH = Math.max(...components.map((c) => c.h));
  const maxV = Math.max(...components.map((c) => c.v));
  const mcusX = Math.ceil(width / (8 * maxH));
  const mcusY = Math.ceil(height / (8 * maxV));
  for (const c of components) {
    c.blocksX = Math.ceil(Math.ceil((width * c.h) / maxH) / 8);
    c.blocksY = Math.ceil(Math.ceil((height * c.v) / maxV) / 8);
    c.stride = mcusX * c.h;
    c.rows = mcusY * c.v;
    c.filled = null; // progressivo: quais coeficientes já têm valor
  }
  return { progressive, components, mcusX, mcusY };
}

// Tabela de Huffman pronta para consulta: 16 bits à frente → (tamanho do código << 8) | símbolo.
export function readHuffman(data, tables) {
  let k = 0;
  while (k < data.length) {
    const slot = data[k];
    if (slot >> 4 > 1 || (slot & 15) > 3 || k + 17 > data.length) fail('tabela de Huffman inválida');
    const lookup = new Uint16Array(65536);
    let at = k + 17;
    let next = 0;
    for (let size = 1; size <= 16; size++) {
      for (let n = data[k + size]; n > 0; n--) {
        const span = 1 << (16 - size);
        if (at >= data.length || next + span > 65536) fail('tabela de Huffman inválida');
        lookup.fill((size << 8) | data[at++], next, next + span);
        next += span;
      }
    }
    tables[(slot >> 4) * 4 + (slot & 15)] = lookup;
    k = at;
  }
  if (!k) fail('tabela de Huffman vazia');
}

export function readScan(data, { progressive, components }, tables) {
  const count = data[0];
  if (!count || count > 4 || data.length !== 4 + 2 * count) fail('cabeçalho de scan inválido');
  const [first, last, approx] = data.subarray(1 + 2 * count);
  const refine = approx >> 4 > 0;
  const valid = progressive
    ? last < 64 && (first ? first <= last && count === 1 : last === 0) && (!refine || (approx >> 4) - 1 === (approx & 15))
    : first === 0 && last === 63 && approx === 0;
  if (!valid) fail('faixa do scan inválida');
  const parts = [];
  for (let n = 0; n < count; n++) {
    const component = components.find((c) => c.id === data[1 + 2 * n]);
    const slots = data[2 + 2 * n];
    if (!component || slots >> 4 > 3 || (slots & 15) > 3 || parts.some((part) => part.component === component)) fail('componente do scan inválido');
    const part = { component, dc: tables[slots >> 4], ac: tables[4 + (slots & 15)] };
    if ((first === 0 && !refine && !part.dc) || (last > 0 && !part.ac)) fail('tabela de Huffman ausente');
    parts.push(part);
  }
  return { parts, first, last, refine };
}

// Divide os dados comprimidos nos marcadores RST, sem os bytes de preenchimento, até o próximo marcador.
export function splitScan(bytes, start, interval) {
  const parts = [];
  let from = start;
  let i = start;
  for (;;) {
    i = bytes.indexOf(0xff, i);
    if (i < 0 || i + 1 >= bytes.length) fail('dados cortados');
    if (bytes[i + 1] === 0) { i += 2; continue; }
    const to = i;
    while (bytes[i + 1] === 0xff) i++; // preenchimento antes do marcador
    if (i + 1 >= bytes.length) fail('dados cortados');
    const marker = bytes[i + 1];
    if (marker === 0) fail('preenchimento no meio dos dados');
    parts.push([from, to]);
    if (!isRestart(marker)) return { parts, end: i };
    if (!interval || marker !== 0xd0 + ((parts.length - 1) % 8)) fail('reinício fora de ordem');
    i += 2;
    from = i;
  }
}

// Percorre os blocos do scan e confere se cada trecho acaba junto com o último bloco dele.
function checkScan(bytes, ranges, scan, frame, interval) {
  const { parts, first, last, refine } = scan;
  const single = parts.length === 1;
  const [{ component: only }] = parts;
  const unitsX = single ? only.blocksX : frame.mcusX;
  const units = unitsX * (single ? only.blocksY : frame.mcusY);
  const step = interval || units;
  if (ranges.length !== Math.ceil(units / step)) fail('dados cortados ou com sobra');

  let bits = 0; // próximos bits, alinhados à esquerda em 32
  let ready = 0; // quantos deles valem (com zeros emprestados depois do fim)
  let borrowed = 0;
  let pos = 0;
  let end = 0;
  const fill = () => {
    while (ready <= 24) {
      let byte = 0;
      if (pos < end) {
        byte = bytes[pos];
        pos += byte === 0xff ? 2 : 1; // FF 00: o 00 não é dado
      } else borrowed += 8;
      bits |= byte << (24 - ready);
      ready += 8;
    }
  };
  const skip = (n) => { bits = n > 31 ? 0 : bits << n; ready -= n; };
  const take = (n) => {
    if (!n) return 0;
    if (ready < n) fill();
    const value = bits >>> (32 - n);
    skip(n);
    return value;
  };
  const symbol = (table) => {
    if (ready < 16) fill();
    const entry = table[bits >>> 16];
    if (!entry) fail('código inválido nos dados');
    skip(entry >> 8);
    return entry & 0xff;
  };

  let run = 0; // blocos seguintes sem coeficiente novo (progressivo)
  const block = ({ component, dc, ac }, x, y) => {
    if (first === 0) {
      if (refine) take(1);
      else {
        const size = symbol(dc);
        if (size > 11) fail('coeficiente inválido');
        take(size);
      }
    }
    if (last === 0) return;
    if (!frame.progressive) {
      for (let k = 1; k < 64; k++) {
        const code = symbol(ac);
        const size = code & 15;
        if (!size) {
          if (code !== 0xf0) return;
          k += 15;
          continue;
        }
        k += code >> 4;
        if (k > 63) fail('coeficiente inválido');
        take(size);
      }
      return;
    }
    component.filled ??= new Uint8Array(component.stride * component.rows * 64);
    const { filled } = component;
    const base = (y * component.stride + x) * 64;
    let k = first;
    if (!run) {
      for (; k <= last; k++) {
        const code = symbol(ac);
        const size = code & 15;
        let zeros = code >> 4;
        if (!size && zeros < 15) {
          run = (1 << zeros) + take(zeros);
          break;
        }
        if (!refine) {
          k += zeros;
          if (!size) continue;
          if (k > last) fail('coeficiente inválido');
          take(size);
          filled[base + k] = 1;
          continue;
        }
        if (size > 1) fail('coeficiente inválido');
        take(size); // sinal do coeficiente novo
        for (; k <= last; k++) {
          if (filled[base + k]) take(1);
          else if (--zeros < 0) break;
        }
        if (size) {
          if (k > last) fail('coeficiente inválido');
          filled[base + k] = 1;
        }
      }
    }
    if (run) {
      if (refine) for (; k <= last; k++) if (filled[base + k]) take(1);
      run--;
    }
  };

  let unit = 0;
  for (const range of ranges) {
    [pos, end] = range;
    bits = ready = borrowed = run = 0;
    for (const stop = Math.min(units, unit + step); unit < stop; unit++) {
      const ux = unit % unitsX;
      const uy = Math.floor(unit / unitsX);
      if (single) block(parts[0], ux, uy);
      else {
        for (const part of parts) {
          const { h, v } = part.component;
          for (let n = 0; n < h * v; n++) block(part, ux * h + (n % h), uy * v + Math.floor(n / h));
        }
      }
      if (borrowed > ready) fail('dados cortados');
    }
    if (pos < end || ready - borrowed >= 8) fail('bytes a mais depois dos dados');
  }
}

// ---------- Orientação ----------

/**
 * Orientação do EXIF (1 a 8) e onde ela está escrita. Vale também para JPEG com defeito: lê até onde der.
 * @param {Uint8Array} bytes
 * @returns {{orientation: number, offsets: number[]}} offsets: começo de cada valor (2 bytes) no arquivo
 */
export function readOrientation(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offsets = [];
  let orientation = 1;
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff || bytes[i + 1] === 0xff || bytes[i + 1] === 0) { i++; continue; }
    const marker = bytes[i + 1];
    if (marker === SOS || marker === EOI) break;
    if (marker < 0xc0 || isRestart(marker) || marker === SOI) { i += 2; continue; }
    const end = Math.min(bytes.length, i + 2 + view.getUint16(i + 2));
    if (marker === 0xe1 && startsWith(bytes.subarray(i + 4, end), 'Exif\0')) {
      const at = orientationOffset(view, i + 10, end);
      if (at) {
        const value = view.getUint16(at.offset, at.little);
        if (!offsets.length && value >= 1 && value <= 8) orientation = value;
        offsets.push(at.offset);
      }
    }
    i = Math.max(i + 4, end);
  }
  return { orientation, offsets };
}

// Procura a orientação (0x0112) na primeira lista de campos do EXIF.
export function orientationOffset(view, tiff, end) {
  if (tiff + 8 > end) return null;
  const order = view.getUint16(tiff);
  if (order !== 0x4949 && order !== 0x4d4d) return null;
  const little = order === 0x4949;
  const list = tiff + view.getUint32(tiff + 4, little);
  if (list + 2 > end) return null;
  const count = view.getUint16(list, little);
  for (let n = 0; n < count; n++) {
    const entry = list + 2 + n * 12;
    if (entry + 12 > end) return null;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    return view.getUint16(entry + 2, little) === 3 ? { offset: entry + 8, little } : null;
  }
  return null;
}

/** O mesmo arquivo com a orientação do EXIF zerada: qualquer navegador o abre na posição em que foi gravado. */
export function withoutOrientation(bytes, offsets) {
  const copy = bytes.slice();
  for (const at of offsets) copy[at] = copy[at + 1] = 0;
  return copy;
}

const ALMOST_SQUARE = 1.05;

/**
 * Orientação em que a foto aparece numa caixa do Word: a do EXIF ou 1 (como está gravada). A caixa é o sinal de como
 * a foto estava no documento; quando ela não decide (foto quase quadrada, orientação que não troca os lados ou
 * distâncias iguais), vale o EXIF.
 * @param {number} orientation a do EXIF, de 1 a 8
 * @param {{width: number, height: number}} photo tamanho da foto como está gravada
 * @param {{w: number, h: number}} box
 */
export function orientationInBox(orientation, photo, box) {
  if (orientation < 5) return orientation;
  const { width, height } = photo;
  if (Math.max(width, height) <= ALMOST_SQUARE * Math.min(width, height)) return orientation;
  const stored = Math.log(width / height);
  const shape = Math.log(box.w / box.h);
  return Math.abs(shape - stored) < Math.abs(shape + stored) ? 1 : orientation;
}

// Giro horário e espelhamento feitos no Word (#63), como orientações: só há 8 posições possíveis.
const TURNS = [1, 6, 3, 8]; // 0, 90, 180 e 270 graus
const linear = (orientation) => orientationMatrix(orientation, 0, 0).matrix.slice(0, 4);

/** Orientação que dá o mesmo que aplicar a primeira e, sobre o resultado, a segunda. */
export function composeOrientation(first, second) {
  const [a, b, c, d] = linear(first);
  const [A, B, C, D] = linear(second);
  const both = [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d].join();
  return [1, 2, 3, 4, 5, 6, 7, 8].find((orientation) => linear(orientation).join() === both);
}

/**
 * O que o Word faz com a imagem, como orientação: espelha e depois gira no sentido horário.
 * @param {number} degrees múltiplo de 90
 */
export function turnOrientation(degrees, flipH, flipV) {
  const flip = flipH ? (flipV ? 3 : 2) : flipV ? 4 : 1;
  return composeOrientation(flip, TURNS[(((degrees / 90) % 4) + 4) % 4]);
}

/**
 * Matriz do canvas (setTransform) que põe na posição do EXIF uma foto desenhada como gravada, e o tamanho final.
 * @returns {{matrix: number[], width: number, height: number}}
 */
export function orientationMatrix(orientation, width, height) {
  const matrix = {
    1: [1, 0, 0, 1, 0, 0],
    2: [-1, 0, 0, 1, width, 0],
    3: [-1, 0, 0, -1, width, height],
    4: [1, 0, 0, -1, 0, height],
    5: [0, 1, 1, 0, 0, 0],
    6: [0, 1, -1, 0, height, 0],
    7: [0, -1, -1, 0, height, width],
    8: [0, -1, 1, 0, 0, width],
  }[orientation];
  return orientation < 5 ? { matrix, width, height } : { matrix, width: height, height: width };
}
