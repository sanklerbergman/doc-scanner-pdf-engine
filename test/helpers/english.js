// Põe o app em inglês nos testes: importado antes dos módulos do app, que escolhem o idioma ao carregar (i18n.js).
globalThis.document ??= { documentElement: { lang: 'en' } };
