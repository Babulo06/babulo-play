# BaBuLo Play V10.4.57 — Feedback de ações e modal responsivo

## Implementado
- Botões principais de autenticação e cadastro mostram três pontos animados enquanto processam.
- Operações concluídas sem navegação mostram confirmação visual (✓ Feito).
- Erros mostram (✕ Erro) e mantêm a mensagem explicativa.
- Bloqueio temporário de duplo clique durante pedidos.
- Modal de login/cadastro com altura máxima adaptada ao ecrã e scroll vertical visível.
- Ajustes de espaço em ecrãs baixos para manter os controlos acessíveis.
- Aplicável a Ouvinte e Artista, incluindo login, cadastro, recuperação de palavra-passe e 2FA.

## Segurança e compatibilidade
- Não altera variáveis de ambiente, base de dados, consentimentos ou fluxo de verificação de e-mail.
- O indicador de sucesso não substitui mensagens da API; mostra apenas quando a operação foi aceite.
