# BaBuLo Play — V10 Distribution Engine

Monorepo pronto para instalação com `npm install (o servidor instala `node_modules` automaticamente).

## Requisitos

- Node.js 20 ou 22 (recomendado: Node 22)
- npm 10+
- PostgreSQL 15+

## Instalação local

```bash
npm install
cp apps/api/.env.example apps/api/.env
# edite DATABASE_URL e JWT_SECRET
npm run build
npm run typecheck
npm run dev
```

Web: http://localhost:3000  
API: http://localhost:4000/api/health

## PostgreSQL

Execute o schema e as migrações pela ordem num banco PostgreSQL:

```text
packages/db/schema.sql
packages/db/migrations/001_preflight_isrc.sql
packages/db/migrations/002_rights_approval.sql
packages/db/migrations/003_royalties_ledger.sql
packages/db/migrations/004_payment_engine.sql
packages/db/migrations/005_distribution_engine.sql
```

## Produção / deploy

O deploy deve executar:

```bash
npm install
npm run build
```

> Este projeto ainda não inclui `package-lock.json`; por isso, neste estágio use `npm install`, e não `npm ci`. Depois de gerar e versionar o lockfile, podemos mudar o deploy para `npm ci`.

Para o serviço API:

```bash
npm --workspace apps/api run start
```

Para o serviço Web:

```bash
npm --workspace apps/web run start
```

Configure no ambiente de produção pelo menos `DATABASE_URL`, `JWT_SECRET`, `WEB_ORIGIN`, `PAYMENT_WEBHOOK_SECRET` e `PAYMENT_DEMO_MODE=false`.

> `node_modules` não é versionado nem incluído no ZIP. O servidor/PC instala as dependências através do `package.json` e, quando existir `package-lock.json`, deve preferir `npm ci`.

## V10 — Distribution Engine

Inclui pacotes de distribuição Single/EP/Album/Album Pro, destinos de plataformas, pedidos, entregas por plataforma, histórico, falhas/reenvio, migração de catálogo e endpoints administrativos.

Os conectores oficiais de Spotify, Apple Music, YouTube Music, Deezer, Amazon Music, TikTok, Meta e demais parceiros ainda precisam ser configurados com contratos/credenciais reais. O sistema não simula uma publicação real.

## GitHub + Render

O ficheiro `render.yaml` define a API, o Web e um PostgreSQL. Depois de ligar o repositório GitHub ao Render, o Render instala as dependências e faz o build automaticamente.

Variáveis que precisam de configuração no serviço Web/API: `NEXT_PUBLIC_API_URL`, `WEB_ORIGIN` e, para produção, os segredos gerados pelo próprio Render.

### Migrações PostgreSQL

As migrações devem ser executadas pela ordem: `schema.sql`, `001_preflight_isrc.sql`, `002_rights_approval.sql`, `003_royalties_ledger.sql`, `004_payment_engine.sql`, `005_distribution_engine.sql`.

O armazenamento local de uploads é adequado apenas para desenvolvimento. Em produção, a próxima etapa deve migrar os ficheiros para object storage + CDN.
\n\n## V10.2 — Metadados profissionais
O fluxo de Novo Lançamento agora inclui participação/feat., tipo de áudio (música, instrumental, acapella, live, remix e cover), uso de IA, onde a IA foi usada e letra. A migração `006_track_metadata.sql` cria o suporte no banco sem remover os dados existentes.

**Mídia:** esta versão inclui `amanha-de-manha.mp3` e `cafe.mp3`. A fotografia principal `young-black-baby-main.jpg` continua referenciada pelo site e deve ser preservada no repositório atual se já estiver publicada.


## V10.2.1 — inicialização automática da base de dados

A API passa a verificar e aplicar o schema e as migrações SQL de forma idempotente durante o arranque. Isso evita depender do `PSQL Command` do Render para preparar a estrutura V10.2.

Inclui as funcionalidades V10.2 de participação/feat, tipo de áudio, utilização de IA e letra.


## V10.4
- Workspaces separados para Ouvinte, Artista e Administração/Owner.
- Analytics de streams por país, cidade, ouvintes únicos e faixas.
- Dashboard financeiro administrativo com saldos separados.
- Sessão do artista isolada da área de ouvinte.

## V10.4.1 — primeiro OWNER via Render

A conta OWNER não pode ser criada pelo registo público. Para criar o primeiro OWNER de forma segura, use as variáveis privadas do serviço **babulo-play-api** no Render:

- `BOOTSTRAP_OWNER_ENABLED=true`
- `BOOTSTRAP_OWNER_EMAIL=seu-email`
- `BOOTSTRAP_OWNER_PASSWORD=uma-palavra-passe-forte-com-pelo-menos-12-caracteres`

Faça um deploy/redeploy. Na primeira inicialização, se ainda não existir nenhum OWNER, a API cria a conta automaticamente e grava uma marca de conclusão na base de dados. O bootstrap é **one-shot**: mesmo que as variáveis permaneçam no Render, não cria outro OWNER.

Depois de confirmar que consegue entrar como OWNER, altere `BOOTSTRAP_OWNER_ENABLED` para `false` e, por segurança, remova/limpe `BOOTSTRAP_OWNER_PASSWORD` das variáveis do Render.

Nunca coloque estas credenciais no GitHub, `.env` versionado, código-fonte ou screenshots.

## V10.4.21 — Partner Connectors
Owner can configure an authorized distribution partner per platform. Endpoint URL and credential variable name are stored in configuration; the actual secret stays in Render environment variables. DDEX is the default protocol.

## V10.4.22 — Cloudflare R2
The API supports Cloudflare R2 as the permanent media store. Configure `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET` in the Render API service. Keep the R2 bucket private; BaBuLo serves media through `/media/:key`. The R2 token should be limited to Object Read & Write for the `babulo-play-media` bucket.


## V10.4.26 — Perfil central e associação de plataformas
O cadastro ARTIST cria o perfil central BaBuLo. Perfis externos são associados a esse perfil e só associações verificadas são usadas para entrega a DSPs musicais.


## V10.4.32 — DDEX inbound gateway
Consulte `CHANGELOG-V10.4.32.md`. Configure `DDEX_INBOUND_API_TOKEN` como segredo no ambiente da API.
