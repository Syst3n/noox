# Chaves de transmissão no TEST

Configurações oferece Salvar chave e Excluir chave para Twitch e YouTube. A exclusão exige confirmação no navegador, sessão de administrador e somente a respectiva saída parada, sem início, encerramento ou reconexão desejada. A outra saída pode continuar transmitindo. Visitantes não podem salvar nem excluir chaves; os endpoints mantêm proteção de origem e drenagem de implantação.

`DELETE /api/destinations/twitch/key` e `DELETE /api/destinations/youtube/key` removem apenas a chave salva no Noox para o destino indicado. `DELETE /api/key` mantém o alias legado da Twitch. A operação é idempotente, não revoga a chave no provedor e não expõe seu conteúdo na resposta ou nos logs. Para iniciar novamente esse destino, é necessário cadastrar uma chave válida.

As duas chaves usam `data/secrets.json`. Gravações e exclusões têm uma fila compartilhada, constroem o documento candidato com os últimos valores confirmados e atualizam a memória somente após a gravação atômica ter sucesso. Uma falha preserva a chave antiga, e uma operação concorrente do outro destino não pode persistir uma exclusão que falhou. O arquivo permanece privado; demais campos são preservados. As redações de chaves antigas permanecem ativas para mensagens tardias de processos.

A atualização não remove nenhuma chave existente. A nova operação só ocorre ao pedido explícito do administrador. Os testes usam chaves sintéticas e processos locais; não transmitem às plataformas. MAIN permanece fora desta implantação e exige aprovação separada do proprietário.
