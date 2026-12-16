// Gera os web/vendor/fonts/*.ttf.js: as fontes extras do Editar → Texto (Carlito, Caladea e Caveat, só regular) dentro
// de módulos JS, compactadas sem perdas (zlib deflate) em base64. Motivo: a página não abre conexão nenhuma
// (connect-src 'none'), então um módulo JS do próprio site carrega como script ('self'), sem afrouxar a CSP; a
// compactação mantém o .ttf intacto (nenhum glifo cortado) e deixa cada arquivo servido abaixo de 800 KB.
// O app descompacta o .ttf original com DecompressionStream('deflate') (js/inflate.js), registra na tela via FontFace
// e embute no PDF só o subconjunto das letras usadas (js/ttf.js e js/pdfa-fonts.js).
//
// Uso: node scripts/gerar-fontes-editor.mjs <pasta com os .ttf e LICENSE-*>
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const MAX_SERVED = 800 * 1024;

// SHA-256 de cada arquivo original (também anotados no web/vendor/fonts/README.md).
const FONTS = {
  'Carlito-Regular.ttf': {
    sha256: 'f6418f708baede9789daef5d458c0f53d2a888af9820e8062934e504fedc6595',
    note: 'Carlito 1.104, SIL Open Font License 1.1: ver LICENSE-Carlito',
  },
  'Caladea-Regular.ttf': {
    sha256: 'f1e899278b7b4491aba5b6a8253c4b04c050cc59b21865be5c37559a775153cd',
    note: 'Caladea 1.001, SIL Open Font License 1.1: ver LICENSE-Caladea',
  },
  'Caveat-Regular.ttf': {
    sha256: '7af58d70e539c9195cc328617a68c9961ed804a4404b0b818989ba7c013e8776',
    note: 'Caveat 2.000, SIL Open Font License 1.1: ver LICENSE-Caveat',
  },
};

const LICENSES = {
  'LICENSE-Carlito': '58402f82a7c332a700294988fe7554fbb0a63a8d27ccc1ee3bbc640311990a00',
  'LICENSE-Caladea': 'ccdab61d371d8c8683a128a92cd7d498dbdb1d37689f7cb21f1bf6b16658d213',
  'LICENSE-Caveat': '1f9d81d094273d82f3898a1ee8b598a717d050ecbf5ff7bede105b704880157b',
};

const [folder] = process.argv.slice(2);
if (!folder) {
  console.error('Uso: node scripts/gerar-fontes-editor.mjs <pasta com os .ttf e LICENSE-*>');
  process.exit(1);
}

const output = new URL('../web/vendor/fonts/', import.meta.url);
mkdirSync(output, { recursive: true });

for (const [name, expected] of Object.entries(LICENSES)) {
  const bytes = readFileSync(join(folder, name));
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== expected) {
    console.error(`${name}: SHA-256 diferente do esperado.\n  esperado: ${expected}\n  arquivo:  ${hash}`);
    process.exit(1);
  }
  copyFileSync(join(folder, name), new URL(name, output));
}

for (const [name, { sha256, note }] of Object.entries(FONTS)) {
  const bytes = readFileSync(join(folder, name));
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== sha256) {
    console.error(`${name}: SHA-256 diferente do esperado.\n  esperado: ${sha256}\n  arquivo:  ${hash}`);
    process.exit(1);
  }
  const compressed = deflateSync(bytes, { level: 9 });
  const content = `// ${name} (${note}), compactado sem perdas (zlib deflate) em base64; o .ttf original não foi alterado.\n`
    + `// Gerado por scripts/gerar-fontes-editor.mjs. SHA-256 do .ttf: ${sha256}\n`
    + `export const format = 'deflate';\n`
    + `export default '${compressed.toString('base64')}';\n`;
  if (Buffer.byteLength(content, 'utf8') > MAX_SERVED) {
    console.error(`${name}.js passou do limite de ${MAX_SERVED} bytes (${Buffer.byteLength(content, 'utf8')} bytes).`);
    process.exit(1);
  }
  const dest = new URL(`${name}.js`, output);
  writeFileSync(dest, content);
  const servedHash = createHash('sha256').update(content).digest('hex');
  console.log(`${name}.js: ${Buffer.byteLength(content, 'utf8')} bytes (ttf: ${bytes.length} bytes) | sha256(.ttf.js): ${servedHash}`);
}
