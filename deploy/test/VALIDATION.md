# Validação desta entrega

- 95 testes passaram localmente com Node 22.23.4.
- HTTP real isolado: 401/200, persistência do modo finish, bloqueio de mutações
  pelo marcador e reinício com bloqueio preservado.
- Arquivos reais: journal com escrita/fsync/rename, permissões privadas e recusa
  de symlink, hardlink, arquivo excessivo ou inválido. O journal permaneceu legível
  depois de SIGKILL de um processo escritor. Isso não simula queda de energia.
- flock real: segunda execução recusada e lock liberado após SIGKILL do controlador.
- Docker adaptador: comandos e inspect com respostas simuladas; recusa de MAIN,
  backup original, mounts/portas indevidos, root, privilégios e limites ausentes.
  Verificação de imagem exige digest imutável, Linux amd64 e revisão exata.
- Proveniência: política e argv do gh testados com respostas simuladas; rejeita
  commit/ref/run/attempt/fork/workflow/subject/invocationId divergentes. Não foi
  executada verificação criptográfica real. O gh local não oferece attestation.
- Transação: falhas em pull, image, stop, rename, create, start e journal;
  recuperação das fases preparadas, rollback e falha do rollback; retenção apenas
  consultiva. CLI e wrapper permanecem incapazes de ativar operação remota.
- Docker REAL local (daemon gerenciado, não VPS): teste separado criou apenas
  sandbox com nome aleatório e dados temporários, imagem oficial Node 22 e rede
  desabilitada. Autenticação, persistência, marcador somente leitura e reinício
  passaram. O sandbox e seus dados foram removidos. Não foi build da imagem Noox,
  nem transação completa do adaptador com rollback.
- Sintaxe JS/shell e parser YAML passaram. O CI também executa o cenário Docker
  isolado; consulte o resultado da última execução no PR.

Não houve acesso à VPS, leitura de secrets reais, configuração de GitHub variables,
ativação de sudo, deploy remoto ou exclusão de backups. A integração do adaptador
com um entry point remoto e os ensaios completos de restauração continuam pendentes.
