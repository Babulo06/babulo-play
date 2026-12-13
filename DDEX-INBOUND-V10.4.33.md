# Guia de integração DDEX/ERN — BaBuLo Play V10.4.33

## 1. Configuração no Render

Na API, configurar:

- `DDEX_INBOUND_API_TOKEN`: token longo e aleatório de fallback para parceiros.
- Opcional: `DDEX_PARTNER_ACME_TOKEN`: credencial exclusiva do parceiro cujo `partnerCode` é `ACME`.
- `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` e `R2_BUCKET`: credenciais do Cloudflare R2.

O endpoint de assets bloqueia uploads em produção quando o R2 não está configurado, para não depender do disco temporário do Render.

## 2. Enviar o XML ERN

`POST /api/inbound/ddex/ern`

Headers:

- `Content-Type: application/json`
- `X-BaBuLo-Inbound-Token: <token>`

Body:

```json
{
  "partnerCode": "ACME",
  "messageId": "ACME-ERN-000001",
  "ernXml": "<?xml version=\"1.0\"?><NewReleaseMessage>...</NewReleaseMessage>"
}
```

Também é aceite XML direto com `Content-Type: application/xml`, desde que sejam enviados `X-BaBuLo-Partner-Code` e `X-BaBuLo-Inbound-Token`.

A repetição do mesmo `partnerCode + messageId` com o mesmo XML é idempotente. Reutilizar o MessageId com XML diferente devolve conflito HTTP 409.

## 3. Enviar áudio e capa

`POST /api/inbound/ddex/assets` como `multipart/form-data`.

Headers:

- `X-BaBuLo-Partner-Code: ACME` (necessário para resolver o token exclusivo antes de o multipart ser processado)
- `X-BaBuLo-Inbound-Token: <token>`

Campos do formulário:

- `file`: ficheiro binário.
- `partnerCode`: `ACME`.
- `messageId`: `ACME-ERN-000001`.
- `resourceReference`: referência do recurso tal como consta no XML ERN.
- `assetType`: `AUDIO` ou `ARTWORK`.

Áudio aceite: MP3, WAV, FLAC, M4A, AAC e AIFF, com verificação da assinatura básica do formato. Artwork aceite: JPG/JPEG/PNG, exatamente 600×600 px. Cada referência só pode ter um ficheiro de cada tipo por mensagem.

Exemplo com cURL:

```bash
curl -X POST "$API_URL/api/inbound/ddex/assets" \
  -H "X-BaBuLo-Partner-Code: ACME" \
  -H "X-BaBuLo-Inbound-Token: $DDEX_TOKEN" \
  -F "partnerCode=ACME" \
  -F "messageId=ACME-ERN-000001" \
  -F "resourceReference=A1" \
  -F "assetType=AUDIO" \
  -F "file=@faixa-01.wav"
```

## 4. Revisão e publicação pelo Owner

- `GET /api/owner/inbound/ddex`: lista a caixa de entrada e as contagens de assets.
- `GET /api/owner/inbound/ddex/:id`: devolve XML, metadados, assets e artistas ativos.
- `POST /api/owner/inbound/ddex/:id/decision` com `{ "status": "APPROVED", "artistId": "<UUID_DO_ARTISTA>" }` para aprovar e publicar, ou `{ "status": "REJECTED", "note": "..." }` para rejeitar.

A aprovação é transacional. Para cada lançamento, a API exige uma capa associada e áudio associado a todas as faixas importadas. Só então cria os registos de lançamento, faixas e ficheiros com estado `PUBLISHED`. Os ouvintes recebem as faixas publicadas através de `GET /api/tracks`.

## 5. Limites e interoperabilidade

A implementação cobre o subconjunto ERN necessário ao fluxo inicial de NewReleaseMessage e deve ser validada com amostras reais de cada parceiro. Não representa certificação DDEX nem compatibilidade garantida com todos os perfis ERN, extensões ou processos de entrega dos distribuidores. Mensagens de takedown, atualizações de catálogo, SFTP e assinatura/certificados de parceiro não estão incluídos nesta entrega.
