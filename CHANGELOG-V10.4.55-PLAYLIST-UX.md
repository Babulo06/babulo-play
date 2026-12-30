# BaBuLo Play V10.4.55 — Experiência de playlists do artista

## Perfil público
- A lista de playlists mostra apenas a capa, o nome e a quantidade de músicas.
- Ao selecionar uma playlist, abre-se uma janela própria com descrição, lista de faixas e ações.
- A janela inclui Partilhar e Tocar todas; a reprodução percorre a fila de faixas da playlist.
- Links com `#playlist-ID` abrem a playlist correspondente quando o perfil do artista é carregado.

## Área do artista
- Cada playlist tem ação Editar playlist e Eliminar playlist.
- A edição permite alterar nome e descrição, substituir a capa por fotografia carregada do dispositivo e adicionar/remover músicas publicadas.
- Foi adicionada a rota autenticada `PUT /api/artists/me/playlists/:id`, que confirma propriedade da playlist e valida que as faixas pertencem ao catálogo publicado do artista antes de guardar.
- O upload da capa aceita JPG, PNG e WEBP.

## Observação
- A compilação completa deve ser executada no ambiente de deploy com `npm install` e `npm run build` antes da publicação.
