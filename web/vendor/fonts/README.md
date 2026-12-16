# Fontes extras do editor (Carlito, Caladea e Caveat)

Fontes livres (só o peso regular) usadas no **Editar → Texto** e no **Trocar texto**:

- **Carlito** ("Como a Calibri"): tem as mesmas larguras da Calibri, a letra padrão do Word.
- **Caladea** ("Como a Cambria"): tem as mesmas larguras da Cambria.
- **Caveat** ("Manuscrita"): letra cursiva, para preencher campo como se fosse à mão.

| Fonte | Arquivo servido | Tamanho (`.ttf.js`) | Tamanho (`.ttf`) | SHA-256 do `.ttf` | SHA-256 do `.ttf.js` | Licença |
| --- | --- | ---: | ---: | --- | --- | --- |
| Carlito 1.104 | `Carlito-Regular.ttf.js` | 359 844 B (351,4 KB) | 628 032 B | `f6418f708baede9789daef5d458c0f53d2a888af9820e8062934e504fedc6595` | `65a0d52bb45a517f8c55eb567ac89395d3594cbd18a1a2f4a5938cdf417a7028` | SIL OFL 1.1 (`LICENSE-Carlito`) |
| Caladea 1.001 | `Caladea-Regular.ttf.js` | 54 828 B (53,5 KB) | 81 600 B | `f1e899278b7b4491aba5b6a8253c4b04c050cc59b21865be5c37559a775153cd` | `2ec4281b940ef15e9f6682bb0e431a0c4e8f5d89a731a693e6568b01c308a278` | SIL OFL 1.1 (`LICENSE-Caladea`) |
| Caveat 2.000 | `Caveat-Regular.ttf.js` | 207 161 B (202,3 KB) | 297 900 B | `7af58d70e539c9195cc328617a68c9961ed804a4404b0b818989ba7c013e8776` | `c05f3136cb6de24cc6c56cd8e493da28fd9feb3a547a33a1bb228ec2dabbce96` | SIL OFL 1.1 (`LICENSE-Caveat`) |

## Origem

- **Carlito:** [googlefonts/carlito](https://github.com/googlefonts/carlito), commit `3a810cab78ebd6e2e4eed42af9e8453c4f9b850a` (`fonts/ttf/Carlito-Regular.ttf` e `OFL.txt`, SHA-256 `58402f82a7c332a700294988fe7554fbb0a63a8d27ccc1ee3bbc640311990a00`).
- **Caladea:** [googlefonts/caladea](https://github.com/googlefonts/caladea), commit `336a529cfad3d103d6527752686f8331d13e820a` (`fonts/ttf/Caladea-Regular.ttf` e `OFL.txt`, SHA-256 `ccdab61d371d8c8683a128a92cd7d498dbdb1d37689f7cb21f1bf6b16658d213`). Originalmente lançada em 2012 sob Apache 2.0 no ChromeOS, a família foi relicenciada pela Huerta Tipográfica sob SIL OFL 1.1 no repositório oficial e no Google Fonts.
- **Caveat:** [googlefonts/caveat](https://github.com/googlefonts/caveat), commit `59745e818ef7973e11e70cb1358d0e902b56c5fc` (`fonts/ttf/Caveat-Regular.ttf` e `OFL.txt`, SHA-256 `1f9d81d094273d82f3898a1ee8b598a717d050ecbf5ff7bede105b704880157b`).

Os `.ttf` entram sem nenhuma alteração (nenhuma letra cortada). Só mudam de embalagem: cada arquivo é compactado sem perdas (zlib `deflate`) e guardado em base64 dentro de um módulo JS, pelo `scripts/gerar-fontes-editor.mjs` (que confere o SHA-256 dos originais e garante que cada arquivo servido fica abaixo de 800 KB).

## Licenças

As três famílias estão sob a SIL Open Font License 1.1 (`LICENSE-Carlito`, `LICENSE-Caladea` e `LICENSE-Caveat`), que permite distribuir as fontes junto com software e embutir subconjuntos delas em documentos PDF.

## Como o app usa

- **Sob demanda e offline:** os arquivos não estão em `APP_FILES` do `sw.js`, então não pesam no primeiro carregamento. Cada fonte só é baixada quando a pessoa escolhe a letra no painel (ou troca um texto em Calibri/Cambria). Depois do primeiro uso, o service worker guarda o arquivo no cache para funcionar offline.
- **Sem rede nem afrouxamento da CSP:** a fonte vem de um módulo JS do próprio site (`script-src 'self'`), é descompactada na memória (`js/inflate.js`) e registrada na tela com `new FontFace(nome, bytes)` (`document.fonts.add`), sem `fetch` e sem liberar `connect-src` nem `font-src`.
- **Sempre embutida no PDF:** como os leitores de PDF não trazem Carlito, Caladea nem Caveat, o app embute sempre o subconjunto só com as letras usadas (TrueType + `/Widths` + `ToUnicode`), com ou sem PDF/A (`js/ttf.js` e `js/pdfa-fonts.js`).

## Para atualizar

1. Baixe os `.ttf` e `OFL.txt` dos repositórios oficiais acima numa pasta fora do repositório (`Carlito-Regular.ttf`, `Caladea-Regular.ttf`, `Caveat-Regular.ttf`, `LICENSE-Carlito`, `LICENSE-Caladea`, `LICENSE-Caveat`).
2. Atualize os SHA-256 em `scripts/gerar-fontes-editor.mjs` e rode `node scripts/gerar-fontes-editor.mjs <pasta>`.
3. Atualize as larguras WinAnsi em `web/js/fonts.js`, a tabela acima e aumente o `CACHE` do `web/sw.js`.
