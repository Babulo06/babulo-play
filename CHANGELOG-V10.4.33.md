# BaBuLo Play V10.4.33 — Importação DDEX/ERN, assets e publicação controlada

## Incluído
- Receção autenticada de XML ERN com validação de envelope, proteção contra DTD/ENTITY, limite de tamanho e idempotência por parceiro + MessageId.
- Leitura de lançamentos e gravações, com referências de recursos para associação de ficheiros.
- Endpoint multipart autenticado para receber áudio e artwork, validar formatos, validar capas em 600×600, calcular SHA-256 e guardar no Cloudflare R2 (ou armazenamento local de desenvolvimento).
- Inbox visual no painel do Owner com contagens de assets, detalhe XML, assets e lista de artistas ativos para associação do catálogo.
- Aprovação transacional: só publica quando cada lançamento tem capa e todas as faixas têm áudio associado; cria releases, tracks, track_artists e track_files com estado PUBLISHED. O catálogo publicado é disponibilizado no endpoint público de faixas com URLs de áudio e capa.
- Rejeição e auditoria da decisão do Owner.
- Migration 041 para assets DDEX e IDs dos lançamentos publicados.

## Endpoints
- `POST /api/inbound/ddex/ern` — JSON `{ partnerCode, messageId?, ernXml }` ou XML direto com `X-BaBuLo-Partner-Code`.
- `POST /api/inbound/ddex/assets` — multipart `file`, `partnerCode`, `messageId`, `resourceReference`, `assetType` (`AUDIO` ou `ARTWORK`).
- `GET /api/owner/inbound/ddex` — lista inbox.
- `GET /api/owner/inbound/ddex/:id` — detalhe, assets e artistas ativos.
- `POST /api/owner/inbound/ddex/:id/decision` — `{ status: "APPROVED", artistId, note? }` ou `{ status: "REJECTED", note? }`.

## Configuração
- Manter `DDEX_INBOUND_API_TOKEN` como segredo no Render.
- Configurar as variáveis `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` e `R2_BUCKET` para guardar permanentemente no Cloudflare R2.
- O distribuidor deve enviar os assets usando as referências de recursos do ERN.

## Nota de compatibilidade
A leitura XML nesta versão suporta os elementos e estruturas ERN mais comuns identificados nesta integração; não equivale a certificação DDEX nem garante compatibilidade universal com todos os perfis ERN e extensões proprietárias. Cada parceiro deve ser testado com mensagens reais.

## Documentação
- Ver `DDEX-INBOUND-V10.4.33.md` para configuração no Render, exemplos de envio XML/assets e fluxo de aprovação pelo Owner.
