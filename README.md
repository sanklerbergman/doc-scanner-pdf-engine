# Scanner Doc

**Português** · [English](README.en.md)

Foto, Word ou PDF: tudo vira PDF, **100% no navegador**. Sem upload, sem cadastro, sem rastreio.
Feito pela comunidade, para a comunidade.

**Usar agora: https://scanner.sankler.com.br/** (em inglês: https://scanner.sankler.com.br/en/)

## O que faz

- Tirar foto com a câmera do celular, com **botão de luz**, aviso de ambiente escuro e contorno do papel ao vivo, ou escolher várias imagens (também aceita arrastar e colar)
- **Recorte automático do papel** com correção de perspectiva e de proporção, ajustável arrastando os cantos, com uma lupa para acertar a borda do papel que o dedo cobre
- Ver cada página em tela cheia, como vai sair no PDF, e **copiar o texto** dela (foto, PDF escaneado, PDF com texto ou Word; o que está sob uma tarja não é copiado)
- Reordenar (arrastando pela alça do cartão ou pelos botões), girar e remover páginas
- Filtros: **Documento** (remove sombra, fundo branco, reforça texto fraco), **Cor realçada**, **Preto e branco** e **Original**
- Tamanho A4, Carta ou igual à imagem; margem e qualidade ajustáveis
- Baixar ou compartilhar o PDF (no celular)
- Abre **documentos do Word (.docx)**: o PDF sai com texto de verdade (selecionável e pesquisável), com títulos, listas, negrito e itálico, tabelas, imagens, cabeçalho e rodapé (com "Página X de Y"), no tamanho de página e nas margens do documento. As páginas podem ser misturadas com fotos
- **PDF/A** (PDF/A-2b, formato de arquivamento que alguns tribunais pedem no processo eletrônico): para fotos e documentos do Word, com ou sem o texto pesquisável e a assinatura (com o carimbo visível, se quiser). Nas páginas do Word e no carimbo, as fontes vão embutidas no PDF (as Liberation, com as mesmas medidas de Helvetica, Times e Courier, só com as letras usadas). Não vale para páginas de outro PDF e não combina com senha, porque o PDF/A não permite criptografia
- **Edita as páginas** (foto, Word ou página de PDF): na tela cheia, "Editar" acrescenta texto, desenho à mão, imagem (PNG com fundo transparente ou JPEG), retângulo, seta, ✓ e ✗, marca-texto, sublinhado e riscado, pelo dedo, pelo mouse ou pelo teclado. Em todas as páginas de uma vez: numeração ("1 de 7"), cabeçalho e rodapé, marca d'água ("CÓPIA", "CONFIDENCIAL") e a rubrica, desenhada uma vez. Tudo fica fixo na página: quem recebe o PDF não consegue tirar. O texto que já existe no PDF não é alterado, e a página em que a edição não tapa nada continua com o texto selecionável. **O que uma edição tapar** (com uma imagem, um desenho, um retângulo ou um texto por cima), em foto, Word ou página de PDF: o app ainda não garante que saiu do arquivo, e avisa disso. Até corrigirmos, não compartilhe um PDF com dado escondido assim. A página de outro PDF em que algo foi tapado vira imagem. O que é feito depois fica por cima: a tarja vai sobre o que estava embaixo, e o texto escrito no Editar depois dela fica por cima dela, sem precisar gerar o PDF e abrir de novo
- **Preenche formulários de PDF** (requerimentos, fichas, pedidos): na tela cheia de uma página com campos, "Preencher" mostra um campo por vez, com a página ampliada nele e o teclado certo no celular. Valores, datas, CNPJ, CPF e CEP saem no formato que o formulário pede, sem rodar os scripts do PDF. Os valores ficam fixos na página do PDF novo. Formulário preenchido em outro programa sai com os valores. Formulário feito só em XFA (para o Adobe Reader) não é preenchido
- **Trocar texto**: na tela cheia, "Trocar texto" contorna os textos que já estão na página (PDF com texto, Word e, pelo OCR, foto e PDF escaneado). Toque ou clique num deles, corrija e pronto: o novo vai no mesmo lugar, na mesma família e no mesmo tamanho de letra (é uma tarja branca com o texto novo por cima, então a página de outro PDF vira imagem)
- **Tarja de verdade**: na tela cheia da página, marque o que esconder (CPF, endereço, conta, assinatura). Nas fotos, os pixels sob a tarja são pintados; no Word, o texto embaixo sai da página; a página de outro PDF tarjada vira imagem, e nesse caso o app avisa que ainda não garante que o que foi escondido saiu do arquivo. A tarja pode ser preta ou branca, e dá para **escrever um texto por cima** dela, para trocar um dado. Antes de entregar, o app relê o texto do PDF novo e confere que nenhum texto selecionável ficou sob uma tarja; o que está dentro de uma imagem não entra nessa conferência. Tarja sobre imagem, em Word ou em foto: ainda não garantimos que ela esconda tudo quando está justa demais. Deixe em volta do dado uma margem com quatro vezes a altura das letras dele e, se ele for sensível, não compartilhe esse PDF por enquanto. O botão "Procurar dados para tarjar" acha CPF, CNPJ, e-mail, telefone, CEP e número de cartão no texto das páginas (nas fotos e nos PDFs escaneados, com o OCR) e sugere as tarjas, que a pessoa confirma uma a uma
- Abre **PDFs com senha** (contracheques, extratos, faturas): o app pede a senha, que só é usada no aparelho e não fica guardada. PDF que só tem restrições do autor abre direto. O PDF novo sai sem senha, a não ser que você ligue "Proteger o PDF com senha"
- **Protege o PDF gerado com senha** (AES-256): quem receber precisa da senha para abrir. O app não guarda a senha nem tem como recuperá-la
- **Junta, separa e comprime PDFs**: abra um ou mais PDFs, reordene, remova ou misture as páginas com fotos e documentos, e gere um PDF só, um por página ou um por intervalo (ex.: 1-3, 4-10). Dá para ver cada página antes e conferir, numa prévia, os arquivos que vão sair. As páginas vão como estão no original, com o texto selecionável (a que divide conteúdo com uma página removida, tarjada ou com algo tapado no Editar pode sair como imagem); links, scripts, metadados e o conteúdo de camadas ocultas ficam de fora, e os campos de formulário ficam fixos na página, com o que estiver preenchido. Para diminuir PDFs escaneados ou de fotos, as imagens podem ser recomprimidas, com o "antes → depois" do tamanho. Avisa quando o PDF tem assinatura digital, que deixa de valer no arquivo novo (para mantê-la, assine o PDF sem mudar nada nele)
- **Texto pesquisável (OCR)** nas fotos e nos PDFs escaneados: o texto impresso é reconhecido no próprio aparelho e vai para o PDF como uma camada invisível por cima da imagem, que dá para buscar, selecionar e copiar. Página de PDF que já tem texto fica como está. Folha torta (foto sem fundo para recortar ou folha que entrou torta no scanner) é lida como reta, até 15° de inclinação, e o app avisa em quais páginas parte do texto pode ter saído errada (foto tremida, escura ou com letra pequena). Opcional e desligado por padrão: na primeira vez, o app baixa uns 5 MB do próprio site (na página em inglês, o modelo de inglês, uns 7 MB)
- **Assina o PDF com certificado digital A1** (e-CPF ou e-CNPJ, arquivo .pfx ou .p12), no padrão PAdES, que o Acrobat reconhece. O certificado, a senha e o documento não saem do aparelho e não ficam guardados. Um carimbo visível ("Assinado digitalmente por", nome, data e hora) é opcional, na página e no lugar escolhidos, com prévia. Um PDF que já existe, aberto e assinado sem mudar nada, recebe a assinatura no fim do arquivo, sem ser reescrito: as assinaturas que ele já tinha continuam valendo, e duas pessoas podem assinar o mesmo contrato, uma depois da outra. PDF certificado pelo autor sem permitir alterações é recusado. Token, cartão (A3) e certificado em nuvem não funcionam, porque exigem programa instalado ou servidor da certificadora. Quem tem o A1 instalado no computador encontra, na tela de assinar, como exportar ele para um arquivo .pfx
- Abre fotos **HEIC** do iPhone em qualquer navegador (decodificador embutido, carregado só quando precisa)
- Em português e em inglês: o idioma fica no endereço (`/` e `/en/`), e o app não guarda nada no aparelho para lembrar
- Funciona offline depois do primeiro acesso

## Privacidade (o ponto principal)

| Garantia | Como |
| --- | --- |
| Nenhum arquivo sai do aparelho | Todo o processamento é feito no navegador (`<canvas>` e um Web Worker). Não há backend. |
| Nem dá para enviar | CSP com `connect-src 'none'`: o navegador bloqueia fetch/XHR/WebSocket/beacon na página e nos Workers, que são os únicos lugares por onde os arquivos passam. O service worker (cache offline) tem política própria: só busca arquivos do próprio site. |
| Zero terceiros | Sem analytics, cookies, scripts de CDN ou fontes externas. As quatro bibliotecas (libheif, para HEIC, o PDF.js, para mostrar as páginas dos PDFs, o Tesseract, para o OCR, e um gerador de QR Code) são servidas pelo próprio site e só carregam quando precisam, como as fontes do PDF/A (Liberation) e do editor (Carlito, Caladea e Caveat). A assinatura digital não usa biblioteca: quem assina é o próprio navegador (Web Crypto). |
| Nada guardado | Sem `localStorage`/IndexedDB. O service worker só faz cache dos arquivos do app. O certificado e as senhas (do certificado, de um PDF protegido e a escolhida para proteger o PDF novo) só existem na memória enquanto são usados; a chave do certificado entra no navegador sem como ser lida de volta. O texto reconhecido pelo OCR fica só na memória, e o "Copiar texto" só escreve na área de transferência do aparelho, quando você toca no botão. |
| PDF limpo | A foto é redesenhada, o que descarta o EXIF (GPS, modelo do celular, data). A garantia vale também para as imagens de dentro do Word: saem EXIF, miniatura, XMP, IPTC, comentários, C2PA e o que vier depois do fim da imagem, e a foto fica como aparece na prévia. Da imagem recortada no Word, a parte cortada também não vai para o PDF; se o app não conseguir ler o recorte, a imagem fica de fora, com um aviso. Do .docx, os metadados (autor, empresa, datas) nem são lidos. O PDF não tem `/Info`, datas nem "Producer". De PDFs juntados, o que estava em camadas ocultas não vem junto. O PDF assinado leva o certificado (com nome e CPF ou CNPJ, que é como quem recebe confere quem assinou) e a hora da assinatura; o app avisa antes. A exceção é assinar um PDF que já existe sem mudar nada: ele segue exatamente como veio, com o que tiver dentro, para as assinaturas anteriores continuarem valendo; o app também avisa antes. |

Dá para conferir: F12 → aba **Rede** enquanto gera um PDF. As únicas requisições são os arquivos do próprio app e URLs `blob:` (memória local).

### Limites dessa garantia

- A política chega de dois jeitos. O `<meta>` do `index.html` vale para a página e para os Workers. Os cabeçalhos que o Cloudflare envia com cada arquivo (regras em [`web/_headers`](web/_headers)) repetem essa política e cobrem o que o `<meta>` não alcança: o service worker, que só consegue buscar arquivos do próprio site, e o bloqueio do site dentro de outro (iframe).
- O Cloudflare, que hospeda o site, vê que alguém abriu a página, como em qualquer site, mas nunca vê os arquivos. Depois de cada publicação, o workflow confere que cada arquivo no ar é idêntico ao do repositório, sem nada injetado no caminho.
- Nenhuma política de navegador impede o próprio site de ser alterado por quem controla o repositório ou a conta do Cloudflare. A proteção contra isso é o código ser aberto, com o histórico de mudanças público, e a publicação sair só da branch `main`, depois dos testes.
- Extensões instaladas no navegador ficam fora de qualquer política da página: uma extensão com permissão para ler sites vê o que aparece na tela. Para documentos sensíveis, use um navegador sem extensões ou uma janela anônima, onde elas costumam vir desligadas.
- Quem hospeda uma cópia modificada pode trocar qualquer coisa, inclusive a chave Pix, e pode não enviar os cabeçalhos. Numa cópia falsa, o certificado digital e a senha poderiam ser roubados: só assine em https://scanner.sankler.com.br/, o endereço oficial.
- O texto do OCR fica escondido no PDF, mas continua lá: uma tarja feita depois, em outro programa, cobre a imagem e não apaga o texto que está embaixo. Para tarjar, use a tarja do próprio app (o OCR roda na foto já tarjada) ou gere o PDF sem o OCR.
- O que outro programa só cobriu com um desenho continua no arquivo, mesmo sem aparecer na tela. Para tirar, use a Tarja nessa página: ela sai como imagem.
- A tarja não alcança cópias do documento que já existem (o arquivo original, um e-mail enviado antes).
- Tarja sobre imagem, em Word ou em foto: ainda não garantimos que ela esconda tudo quando está justa demais. Deixe em volta do dado uma margem com quatro vezes a altura das letras dele e, se ele for sensível, não compartilhe esse PDF por enquanto.
- A assinatura sai no nível básico (PAdES B-B), com a hora do relógio do aparelho: carimbo do tempo e dados de revogação exigem rede.

Achou uma falha de segurança? Veja [SECURITY.md](SECURITY.md).

## Contribuindo

Veja [CONTRIBUTING.md](CONTRIBUTING.md). Regra de ouro: **nada de requisições externas nem rastreamento.**

## Licença

[MIT](LICENSE). As quatro bibliotecas em `web/vendor/` são distribuídas sem alterações e têm licença própria: o decodificador de HEIC [libheif-js](https://github.com/catdad-experiments/libheif-js) (LGPL-3.0), o renderizador de PDF [PDF.js](https://github.com/mozilla/pdf.js) (Apache-2.0, com os decodificadores de imagem do PDFium e do OpenJPEG, BSD), o OCR [Tesseract.js](https://github.com/naptha/tesseract.js) (Apache-2.0, com os modelos de português e de inglês do Tesseract) e o gerador de QR Code [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (MIT). As fontes em `web/vendor/liberation/` ([Liberation](https://github.com/liberationfonts/liberation-fonts)) e em `web/vendor/fonts/` ([Carlito](https://github.com/googlefonts/carlito), [Caladea](https://github.com/googlefonts/caladea) e [Caveat](https://github.com/googlefonts/caveat)) estão sob a SIL Open Font License 1.1.

---

<p>por <a href="https://sankler.com.br"><picture><source srcset="web/sankler-logo-reduzido-fundo-escuro.svg" media="(prefers-color-scheme: dark)"><img src="web/sankler-logo-reduzido-fundo-claro.svg" alt="Sankler" height="18"></picture></a></p>
