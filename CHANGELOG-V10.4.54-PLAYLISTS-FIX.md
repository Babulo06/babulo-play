# BaBuLo Play V10.4.54 — Correção de acesso e partilha de playlists

- Adicionado atalho visível “Playlists do artista” no topo da Área do Artista, com deslocação direta para a gestão de playlists.
- Melhorado o carregamento da gestão: erros da API deixam de ser ocultados e passam a mostrar mensagem e opção para tentar novamente.
- A área explica quando o artista ainda não tem músicas publicadas disponíveis para adicionar.
- Corrigida a partilha para criar um endereço que abre o perfil público do artista e aponta para a playlist partilhada.
- Corrigida a preparação do URL de áudio das faixas tocadas a partir de uma playlist pública.
- Mantida a migração 047 e os endpoints de criação, consulta e remoção já adicionados na V10.4.53.

## Nota de validação

A API passou o typecheck. A compilação web completa ainda precisa de ser executada num ambiente com as dependências npm instaladas. No Render, os comandos de build definidos em `render.yaml` recompilam a API e a aplicação web.
