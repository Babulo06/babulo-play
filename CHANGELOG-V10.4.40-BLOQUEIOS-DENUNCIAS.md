# BaBuLo Play V10.4.40 — Bloqueios e denúncias de artistas

- Criada a migração `044_artist_blocks_reports.sql` para persistir bloqueios por conta e denúncias de artistas.
- API autenticada para bloquear/desbloquear artistas, consultar bloqueios e enviar denúncias.
- API de moderação protegida pela permissão `MODERATION`, com consulta e decisão de denúncias.
- O perfil público deixou de guardar bloqueios e denúncias apenas no navegador: as ações passam a ser persistidas no PostgreSQL do Render.
- A lista de artistas e os resultados de pesquisa ocultam artistas bloqueados na conta autenticada.
- A área Admin/Owner → Moderação passa a apresentar denúncias de artistas e permitir marcar em análise, arquivar, resolver ou registar ação tomada.

## Deploy
A API aplica automaticamente a migração 044 no arranque, através do mecanismo de migrações existente. Não apagar nem recriar a base de dados.
