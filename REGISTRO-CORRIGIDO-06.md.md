# BaBuLo Play V10.4.30 — seleção individual de plataformas

- Removido o botão/aba separada de Distribuição da Área do Artista.
- A escolha dos destinos passou para a etapa Pagamento do Novo Lançamento.
- BaBuLo Play foi adicionada como destino próprio selecionável.
- O artista pode selecionar somente BaBuLo Play ou qualquer combinação de plataformas.
- A seleção é guardada no pagamento em `platformCodes`.
- Perfis externos PENDING/NOT_IDENTIFIED não são enviados até Artist Mapping confirmado.
- Após aprovação, o backend cria automaticamente o pedido de distribuição para os destinos selecionados.
- Se BaBuLo Play estiver selecionada, o lançamento é publicado no catálogo interno após aprovação.
- BaBuLo Play não usa conector externo.
- Mantida compatibilidade com pagamentos antigos MAIN/ALL.
