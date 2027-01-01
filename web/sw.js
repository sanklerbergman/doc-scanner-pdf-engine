// Service worker: guarda só os arquivos do próprio app para funcionar offline.
// Rede primeiro (pega atualizações), cache como reserva. Imagens do usuário nunca passam por aqui.
// A política de segurança dele vem do cabeçalho (web/_headers): só consegue buscar arquivos do próprio site.
const CACHE = 'scanner-doc-v81';
const APP_FILES = [
  './',
  './en/',
  './en/manifest.webmanifest',
  './css/style.css',
  './css/shell.css',
  './css/wide.css',
  './js/app.js',
  './js/controls.js',
  './js/pdf.js',
  './js/imaging.js',
  './js/geometry.js',
  './js/viewer.js',
  './js/pending-notes.js',
  './js/drawn-page.js',
  './js/image-source.js',
  './js/page-zoom.js',
  './js/replace-text.js',
  './js/camera.js',
  './js/filters.js',
  './js/filter-worker.js',
  './js/pix.js',
  './js/document.js',
  './js/jpeg-clean.js',
  './js/image-crop.js',
  './js/docx.js',
  './js/layout.js',
  './js/fonts.js',
  './js/zip.js',
  './js/xml.js',
  './js/inflate.js',
  './js/ranges.js',
  './js/reorder.js',
  './js/pdf-reader.js',
  './js/pdf-layers.js',
  './js/pdf-trim.js',
  './js/font-boxes.js',
  './js/fax-rows.js',
  './js/pdf-images.js',
  './js/jpeg-trim.js',
  './js/pdf-usage.js',
  './js/pdf-view.js',
  './js/pdf-open.js',
  './js/pdf-plain.js',
  './js/pdf-absent.js',
  './js/pdf-render.js',
  './js/pdf-warnings.js',
  './js/pdfjs-decoders/guard.js',
  './js/pdfjs-decoders/jbig2_nowasm_fallback.js',
  './js/pdfjs-decoders/openjpeg_nowasm_fallback.js',
  './js/pdf-compress.js',
  './js/pdf-form.js',
  './js/form-panel.js',
  './js/config.js',
  './js/ocr.js',
  './js/ocr-plan.js',
  './js/sign.js',
  './js/asn1.js',
  './js/pkcs12.js',
  './js/legacy-ciphers.js',
  './js/x509.js',
  './js/cms.js',
  './js/pdf-crypt.js',
  './js/redact.js',
  './js/find-data.js',
  './js/icc.js',
  './js/md5.js',
  './js/stamp.js',
  './js/pdf-append.js',
  './js/ocr-layer.js',
  './js/ttf.js',
  './js/pdfa-fonts.js',
  './js/page-text.js',
  './js/clear-area.js',
  './js/page-clean.js',
  './js/covered.js',
  './js/page-cover.js',
  './js/suggest-name.js',
  './js/edits.js',
  './js/edit-shapes.js',
  './js/edit-marks.js',
  './js/edit-mark-tools.js',
  './js/watermark.js',
  './js/edit-types.js',
  './js/editor.js',
  './js/edit-nudge.js',
  './js/all-pages.js',
  './js/edit-text.js',
  './js/edit-text-tool.js',
  './js/keyboard-panel.js',
  './js/all-pages-text.js',
  './js/edit-media.js',
  './js/edit-image.js',
  './js/rubric.js',
  './js/pdf-form-format.js',
  './js/i18n.js',
  './js/i18n-en.js',
  './icon.svg',
  './sankler-logo-reduzido-fundo-claro.svg',
  './sankler-logo-reduzido-fundo-escuro.svg',
  './manifest.webmanifest',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(APP_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  // Fora a navegação, busca pela URL. O WebKit confere a política deste arquivo pela finalidade do pedido original:
  // o import feito de dentro de um Worker (o do PDF.js) cai em worker-src, que aqui é 'none', e a leitura do PDF
  // travava. Pela URL vale o connect-src 'self', que é a regra deste arquivo: só arquivos do próprio site.
  event.respondWith(
    fetch(request.mode === 'navigate' ? request : request.url)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true })),
  );
});
