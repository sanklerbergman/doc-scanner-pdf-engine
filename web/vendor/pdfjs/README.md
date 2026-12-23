# PDF.js 6.3.289

Renderizador de PDF da Mozilla. Desenha as páginas dos PDFs abertos no app (miniaturas e tela cheia), para dar para conferir o que vai entrar no PDF novo. Não participa da geração: a cópia das páginas é feita pelo `js/pdf-reader.js`.

- Origem: pacote npm `pdfjs-dist@6.3.289` (SHA-256 do `.tgz`: `06f25e887adc6489f04c9fcb14198c77e4e5623a59a0bba5c4cea5838a4f1241`), arquivos `build/pdf.min.mjs` e `build/pdf.worker.min.mjs`, copiados sem alterações (só renomeados para `.js`, para qualquer servidor entregar com o tipo certo)
- SHA-256 de `pdf.min.js`: `f80490490320511e5df18c580b9edd6b5db8058dceebaf6f161992e0a964b9e2`
- SHA-256 de `pdf.worker.min.js`: `8ab0e5e30031b4a06ecfddd5ae9562f0227f830ee7ec9ed1a968b134243d2386`
- Do mesmo pacote, da pasta `wasm/`, sem alterações: os decodificadores em JavaScript puro das imagens que o navegador não abre
  - `jbig2_nowasm_fallback.js` (JBIG2 e CCITT, o PDFium compilado; 145.703 bytes), SHA-256 `04c795a6657a4553a64b781ea3e85256203d913c3b71b72b85fa3ce00622f458`
  - `openjpeg_nowasm_fallback.js` (JPEG 2000, o OpenJPEG compilado; 451.590 bytes), SHA-256 `0f998419819da4491d8302222aa9e2ff2494685641aa2a6c21c3760c29f3e319`
- Licença: Apache-2.0 (ver `LICENSE`); os decodificadores: BSD de 3 cláusulas (`LICENSE_JBIG2`) e BSD de 2 cláusulas (`LICENSE_OPENJPEG`), e o que a Mozilla acrescentou neles (`LICENSE_PDFJS_JBIG2`, Apache-2.0, e `LICENSE_PDFJS_OPENJPEG`, BSD de 2 cláusulas)
- Carregado sob demanda por `js/pdf-render.js`, só quando um PDF é adicionado
- O worker nasce de um blob que importa o arquivo daqui, então herda a política de segurança da página (`connect-src 'none'`). O WebAssembly fica desligado e não é copiado; no lugar dele entram os dois decodificadores, baixados em segundo plano depois da primeira página desenhada (para ficarem guardados para o uso sem rede) e usados por `js/pdfjs-decoders/`, que recusa imagem acima do limite de tamanho; as fontes padrão vêm do sistema. Nada é baixado de outro lugar, e os scripts que um PDF possa ter não rodam (o `pdf.sandbox` não é copiado)

Para atualizar: `npm pack pdfjs-dist@<versão>`, copie os dois arquivos de `build/` renomeando para `.js` e os dois `*_nowasm_fallback.js` de `wasm/` com as licenças, atualize versão e SHA-256 aqui e rode `test/pdf-draw.test.js` (ele acusa se mudarem os avisos ou os nomes de que o app depende).
