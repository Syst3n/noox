# Validação desta entrega

- 118 testes passaram localmente com Node 22.23.4.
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
  separado do ensaio de transação descrito abaixo.
- Sintaxe JS/shell e parser YAML passaram. O CI também executa o cenário Docker
  isolado; consulte o resultado da última execução no PR.

Não houve acesso à VPS, leitura de secrets reais, configuração de GitHub variables,
ativação de sudo, deploy remoto ou exclusão de backups. A integração do adaptador
com o entry point remoto e os ensaios na instalação privilegiada real continuam pendentes.

## Código legado e identidade de implantação

O v2 e o root normalizados passaram em bash -n, e a transcrição do wrapper em
sh -n. Nenhum script foi executado. O relatório está em legacy/; scripts integrais
continuam apenas no ambiente local. O proprietário forneceu metadados limitados
de mount, sudo, permissões e UID/GID; não houve conexão à VPS pelo Codex.

Três regressões recusam rollback/históricos legados e o caminho de dados diferente
sem stop ou rename. Vinte testes validam conta dedicada/grupo privado e recusam
UID/GID 1000, root, grupos suplementares, GID do socket Docker, conta ausente e
metadados inválidos. A política usa respostas de id simuladas; não cria contas,
não altera permissões e não consulta a VPS. Suíte total: 118 testes em Node 22.

A publicação do relatório e dos ajustes foi autorizada pelo proprietário.
Resultados da execução remota de CI devem ser conferidos no PR para o último SHA.

## Transações com Docker real em sandbox

22 cenários de transação passaram em Node 22 com contêineres reais: deploy,
falhas de stop/rename/create/start/health e journal, HTTP 500 real, rollback falho
seguido de nova recuperação, SIGKILL em oito janelas, exclusão entre processos,
recusa de desired/FFmpeg, arquivamento/retencão consultiva e original preservado.
Estado, modo finish e bytes de mídia sintética permanecem após recuperação.
Um start HTTP durante o bloqueio foi recusado com 503.

A suíte usa núcleo/adaptador, journal e flock reais. O transporte de teste isola
nomes e paths e verifica network none antes de traduzir esses campos para a
política fixa. GHCR/atestação são substituídos por fixtures locais: não se declara
verificação de assinatura ou digest OCI de registry. Os detalhes e limitações
estão em [tests/TRANSACTIONS.md](tests/TRANSACTIONS.md).

Os workflows executam agora a suíte padrão de 118 testes, o teste do guard em
Docker e os 22 cenários de transação. Não houve build da imagem Noox completa,
instalação de FFmpeg na fixture, streaming, acesso à VPS ou ativação de deploy.
