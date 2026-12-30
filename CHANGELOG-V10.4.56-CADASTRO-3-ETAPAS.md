# BaBuLo Play V10.4.56 — Cadastro em três etapas

## O que foi implementado
- Cadastro em três etapas para Ouvinte e Artista.
- Etapa 1: e-mail e palavra-passe com requisitos reforçados.
- Etapa 2: nome completo, data de nascimento e género; nome artístico obrigatório para Artista.
- Etapa 3: aceitação obrigatória dos Termos e Condições e opções opcionais de marketing/partilha de dados.
- Registo dos consentimentos na base de dados com versão dos termos, data/hora, IP e user-agent.
- Mantida a verificação de e-mail antes do primeiro acesso.
- Idade mínima de 13 anos validada também na API.

## Migração
`048_signup_profile_consents.sql` cria a tabela `user_consents`.
A migração foi adicionada à sequência automática de inicialização da API.

## Nota
Os textos legais publicados nas páginas Termos e Privacidade são uma base inicial e devem ser revistos por profissional jurídico antes da abertura pública do serviço.
