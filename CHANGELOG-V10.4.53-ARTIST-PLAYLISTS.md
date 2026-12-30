# BaBuLo Play V10.4.53 — Playlists do artista e perfil público

- Removida a apresentação da localização (cidade/país) abaixo dos indicadores de ouvintes e seguidores no perfil público.
- Criada gestão de playlists na Área do Artista: criar playlist, descrição, capa por URL, selecionar músicas publicadas do próprio catálogo, partilhar link e eliminar playlist.
- Playlists do artista passam a aparecer no perfil público com capa, descrição, lista de músicas e acesso à reprodução.
- Adicionada migração SQL 047 para `artist_playlists` e `artist_playlist_tracks`.
- Adicionados endpoints autenticados para listar músicas elegíveis, criar/listar/eliminar playlists e endpoint público para carregar playlists do artista.
- A criação valida que todas as músicas selecionadas pertencem ao catálogo publicado do artista.
