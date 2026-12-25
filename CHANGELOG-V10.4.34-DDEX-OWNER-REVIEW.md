# BaBuLo Play V10.4.34 — Correção da revisão DDEX/ERN

- Introduz o estado final `PUBLISHED` para catálogos aprovados pelo Owner.
- Guarda permanentemente o artista associado à mensagem DDEX.
- Recupera a associação de artista dos lançamentos já publicados na versão anterior, quando possível.
- Mantém o artista associado visível na inbox e ao reabrir os detalhes.
- Bloqueia novas decisões para mensagens já publicadas ou rejeitadas, evitando tentativas repetidas.
- Exige motivo para rejeição.
- Regista a migração `042_ddex_owner_review_persistence.sql` na sequência automática de migrações da API.

A publicação continua a validar a existência de capa e áudio para cada faixa antes de criar os lançamentos.
