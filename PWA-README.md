# BaBuLo Play — preparação PWA

Esta alteração prepara a aplicação web para instalação como PWA em navegadores compatíveis.

## Incluído
- Manifesto servido pelo App Router em `/manifest.webmanifest`.
- Ícones de aplicação 192×192 e 512×512 derivados do logótipo existente.
- Metadados de instalação e suporte Apple Web App.
- Registo do Service Worker em `/sw.js`.
- Cache limitado a recursos estáticos same-origin; pedidos de API/autenticação e páginas HTML não são guardados.

## Teste após publicar
1. Publicar a aplicação num endereço HTTPS.
2. Abrir no Chrome ou Edge e confirmar em DevTools → Application que o manifesto e o Service Worker foram carregados.
3. No Android/Chrome, usar o menu do navegador → Instalar aplicação (ou Adicionar ao ecrã principal).
4. No Windows/Edge ou Chrome, usar o ícone Instalar na barra de endereço/menu.
5. No iPhone/Safari, usar Partilhar → Adicionar ao Ecrã Principal.

A instalação e publicação nas lojas não são automáticas. O teste de build completo não foi executado neste ambiente porque a instalação das dependências não terminou dentro do tempo disponível. Antes de fazer merge/deploy, executar `npm ci` e `npm run build` no ambiente de desenvolvimento/CI.
