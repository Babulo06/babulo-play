# BaBuLo Play V10.4.35 — Pesquisa e perfil público de artistas

## Correções
- A pesquisa global combina os resultados reais da API com as faixas de demonstração que já são apresentadas na página inicial, para que “Café” e “Amanhã De Manhã” também possam ser encontradas enquanto essas faixas não estiverem registadas/publicadas no catálogo da base de dados.
- A pesquisa local ignora acentos, diferenças entre maiúsculas/minúsculas, espaços e pontuação.
- O perfil público do artista passa a apresentar um cabeçalho visual, número de seguidores, ação de reproduzir, seguir e partilhar.
- O link partilhado abre a BaBuLo Play diretamente no perfil do artista.
- Criada a tabela `artist_follows` e o endpoint autenticado para seguir/deixar de seguir artistas; o número de seguidores é calculado no servidor.

## Nota de catálogo
As faixas “Café” e “Amanhã De Manhã” continuam como faixas locais de demonstração na interface porque as respostas de produção `/api/tracks` mostradas durante o diagnóstico continham apenas “Minha Primeira Musica”. Para que sejam faixas oficiais do catálogo (e não demonstrações locais), devem ser registadas/publicadas na base de dados com os respetivos ficheiros de áudio.

## Deploy
A API aplica automaticamente a migração `043_artist_follows.sql` durante a inicialização, seguindo o mecanismo de migrações já existente.
