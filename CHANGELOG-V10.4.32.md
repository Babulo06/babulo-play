# BaBuLo Play V10.4.32 — DDEX Inbound Gateway

## Incluído
- Endpoint externo autenticado `POST /api/inbound/ddex/ern` para receber mensagens DDEX ERN por JSON (`partnerCode`, `messageId`, `ernXml`).
- Autenticação por `X-BaBuLo-Inbound-Token` ou `Authorization: Bearer`, comparação em tempo constante.
- Validação básica do envelope ERN, limite de 2 MB, SHA-256 e idempotência por parceiro + MessageId.
- Extração inicial de metadados de lançamentos e gravações para uma caixa de entrada.
- Fila de revisão exclusiva do OWNER: listar, consultar XML/metadados e aprovar/rejeitar.
- Migration `040_ddex_inbound_gateway.sql`, adicionada à inicialização do schema.

## Limites desta fase
- É uma primeira camada de recepção/inbox, não uma certificação DDEX nem um destino DSP aprovado.
- Ainda não implementa SFTP, certificados/assinaturas de parceiros, transferência/validação de áudio e artwork, cobertura de todos os perfis ERN, takedown ou publicação no catálogo dos ouvintes.
- Ativar configurando `DDEX_INBOUND_API_TOKEN` como segredo na API do Render. Nunca colocar o token no frontend ou no GitHub.
- Cada distribuidor ainda precisa aprovar BaBuLo e acordar requisitos técnicos, legais e comerciais.
