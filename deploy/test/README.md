# Implantação exclusiva do TEST — preparação bloqueada

Esta é uma implementação em preparação baseada na branch `test`. Ainda não é um executor
remoto instalado e aprovado. `node deploy/test/executor.js` e `sh deploy/test/ssh-command.sh`
sempre terminam com código 1. Não há opção ou variável para liberar o deploy.
Nenhum arquivo ou processo na VPS é modificado por esta proposta.

## Componentes

- `executor.js`: máquina de estados com validação estrita de SHA/digest, identidade,
  pré-verificação de inatividade antes do pull, drain coordenado, preservação do
  contêiner anterior, health check, rollback e reconciliação por ID/transação.
- `tests/`: suíte padrão sem Docker/SSH, HTTP real local e ensaios de transação
  com Docker local sem rede; cenários e limites em [tests/TRANSACTIONS.md](tests/TRANSACTIONS.md).
- `noox-docker/deploy-guard.js` (a partir da raiz do repositório). MAIN só habilitaria o bloqueio se configurado
  explicitamente; esta proposta não altera a configuração de MAIN.
- `ssh-command.sh`: placeholder que nega toda execução, sem interpretar
  `SSH_ORIGINAL_COMMAND` nem conceder sudo.
- `AUDIT.md`: fatos confirmados e pendências.

## Testes locais não destrutivos

Na raiz do repositório, com Node 22 ou superior:

```sh
npm install --prefix noox-docker --ignore-scripts --package-lock=false --no-audit --no-fund
node --test deploy/test/tests/*.test.js
node --check noox-docker/server.js
```

A suíte padrão não usa credenciais reais, Docker ou Twitch. O teste separado
`docker-isolated.js` usa somente o daemon local e desabilita a rede do sandbox. O processo HTTP roda numa
cópia temporária da aplicação, sem vídeo ou chave. A simulação de interrupção
preserva o estado do adaptador e impede o catch de completar a recuperação;
não equivale a SIGKILL de um executor real ou queda de energia.

## Protocolo do bloqueio

Somente TEST deverá receber `NOOX_DEPLOY_MARKER=/run/noox-deploy/draining` e um
bind mount **read-only** de `/opt/noox-test-deploy/control` em `/run/noox-deploy`.
Diretório e marcador pertencem a root, sem escrita pelo UID 1000 ou nooxdeploy.
A existência do marcador bloqueia novas mutações HTTP e novos inícios/reinícios
FFmpeg. O servidor verifica novamente após o ffprobe, imediatamente antes de spawn.
O marcador não encerra uma live existente. Durante probe, live, intenção de live
ou upload a aplicação não confirma `drainReady`.

O executor futuro deve criar o marcador antes da segunda leitura autenticada;
a confirmação requer `deployGuardVersion=1`, `draining=true`, `drainReady=true`,
`desired=false`, `running=false`, `uploading=false` e ausência de FFmpeg. O marker
persiste após falha de processo. Nunca apagá-lo para forçar deploy sobre uma live.
A aplicação legada não confirma este protocolo: ela deve ser recusada, não parada.

## Contrato obrigatório do adaptador privilegiado pendente

O núcleo recebe um adaptador explícito, nunca parâmetros de shell. Os módulos `runtime.js`, `docker.js`, `journal.js`, `flock.js` e
`provenance.js` implementam esse contrato e estão versionados, mas ainda precisam
de revisão com a exportação segura da VPS e ensaios do entry point real antes de serem conectados ao acesso remoto. A
suíte Docker já exercita a transação no sandbox, com as diferenças documentadas.

- `lock(fn)`: flock exclusivo no caminho root fixo, cobrindo recovery e deploy.
- `save/load/clear`: journal root-only, sem symlinks, tamanho limitado e esquema
  estrito; write temp + fsync + rename + fsync do diretório. Campos são SHA,
  digest, ID da transação e IDs exatos dos contêineres; nunca senhas.
- `verifyProvenance(req)`: confirmar HEAD atual de `test` e execução aprovada do
  workflow correto, sucesso, repositório/ref/commit e digest idênticos. Verificar
  atestação com identidade do workflow/cadeia confiável, ou recibo Ed25519 com
  chave fixada por root e vínculo ao CI confirmado pela API, conforme SIGNING.md. Um JSON de
  artifact, label OCI ou tag SHA não é prova suficiente. Falha deve abortar.
- `pull/verifyImage`: exclusivamente `ghcr.io/syst3n/noox-test@sha256:...`, digest
  e plataforma local correspondentes; conferir revisão OCI. Sem fallback para tag.
- `inspect/find/findTransaction`: consultar Docker com argv fixo, normalizar TODAS
  as propriedades de isolamento. `findTransaction` deve rejeitar múltiplos matches.
  Não confiar em nomes, labels ou metadados de journal isoladamente.
- `create`: porta apenas 127.0.0.1:3001, data TEST, env TEST root-only, usuário
  1000:1000, init, no-new-privileges, cap-drop ALL, pids 128, memória 512m;
  marker read-only. Sem socket Docker ou mounts extras. Registrar labels de
  ambiente, gerenciador e transação antes de criar; conferir o ID retornado.
- `stop/rename/start`: somente IDs previamente inspecionados; timeouts finitos,
  stderr sanitizado, sem comando arbitrário, sem exec shell e sem listagem de env.
- `status/health`: credenciais lidas privadamente, sem args/logs; 401 anônimo,
  200 autenticado, esquema estrito, inatividade, processo FFmpeg, running sem OOM,
  versão/digest/commit, persistência e endpoints essenciais. Poll com prazo fixo.
- `drain`: controle root-owned no caminho fixo; remover apenas após validação
  completa de sucesso ou de rollback. `randomId`: 16 bytes aleatórios criptográficos.

O contrato normalizado em `owned()` é uma defesa adicional, não uma sandbox para
um adaptador que já possui privilégio Docker. Labels não autorizam exclusão.
O sistema não pode admitir contêiner legacy sem inspeção/bootstrap pelo proprietário.

## Recuperação e backups

O journal é gravado antes de parar o anterior. Falha em stop/rename/create/start
ou health dispara reconciliação. Criação sem ID gravado é localizada pelo ID da
transação. O candidato falho é parado e preservado; o anterior volta ao nome ativo
antes do start/health. Reexecução tolera candidato já arquivado como falho. Journal
`committed` exige o ID candidato correto e health antes de liberar o bloqueio.
Falha do rollback conserva journal e marcador, para diagnóstico e nova recuperação.
Um pedido novo verifica assinatura e CI sob lock antes de ler/reconciliar um
journal pendente. Pedido não aprovado não pode disparar rollback ou liberar marker.

O anterior fica em `noox-v2-preview-rollback`; rollback antigo parado pode ser
renomeado para `noox-v2-preview-archive-<32 hex>`. `noox-v2-preview-backup` é
expressamente excluído. `retention()` somente retorna IDs históricos elegíveis
além dos dois mais recentes. Não existe chamada remove/prune. Backups falhos
continuam preservados e exigem gestão futura de espaço. Não ativar automação
sem resolver essa gestão e testar restauração real antes de qualquer exclusão.
Dados são compartilhados entre versões TEST: rollback do contêiner não desfaz
mudança de esquema. Futuras migrações exigem snapshot/compatibilidade testados.

## CI preparado, remoto desligado

PRs executam testes e sintaxe. Build/push só roda em `refs/heads/test`; a imagem
recebe labels OCI e provenance BuildKit. O CI registra digest, SHA, run ID e
attempt no artifact `noox-test-image-<sha>-<attempt>`. O job `deploy-test` tem
`if: ${{ false }}` e não contém SSH. Não configura nem consome secrets remotos.
O futuro transporte exige um run de build já concluído em execução separada;
não basta remover esse if do job do mesmo run. [TRANSPORT.md](TRANSPORT.md)
documenta protocolo stdin, bibliotecas propostas e gates ainda fechados.
A opção nativa usa `actions/attest-build-provenance` fixada em commit, somente
com `NOOX_TEST_SIGNATURE_METHOD=github-attestation` e
`NOOX_TEST_ATTESTATIONS_ENABLED=true` nas variáveis do repositório. A variável não
habilita deploy e não foi configurada por este trabalho. Repositórios privados
precisam de suporte ao recurso no plano GitHub; sem isso, a assinatura fica
pendente e o verificador recusa a implantação. O registro JSON não substitui a assinatura.

## Adaptador implementado, ainda desconectado

`runtime.js` reúne o Docker no socket local fixo, journal com fsync, flock real e
verificador de atestações. Exige root, diretórios canônicos sem symlinks, dados
pertencentes ao UID 1000 e env TEST root-only com chaves permitidas. Ele não cria
diretórios, não instala arquivos, não altera sudo e não é chamado pelo CLI.

A instalação futura deve provisionar `/opt/noox-test-deploy/state` root:root 0700,
`control` root:root 0755 e `test.env` root:root 0600; os ancestrais precisam ser
root-owned e sem escrita por grupo/outros. `state` mantém o journal e o lockfile.
Não remover o lockfile entre execuções. O marker usa 0644 e o mount é somente
leitura. Binaries Docker/gh/flock também precisam ser root-owned e auditados.
O adaptador usa `/usr/bin/docker` e o gh isolado em
`/opt/noox-test-deploy/tools/gh-2.103.3/bin/gh`. O runtime exige token de metadados
explícito e usa configuração vazia separada do login administrativo do bootstrap.
No método Ed25519 só permite GET do HEAD de test e do run do recibo; não depende
do subcomando attestation. Estado confirmado e limites em [OWNER-SETUP.md](OWNER-SETUP.md).

`provenance.js` delega a validação criptográfica ao `gh attestation verify` com
identidade exata do workflow/ref, issuer GitHub, source/signature SHA, digest e
recusa de self-hosted runners. Depois confere HEAD, sucesso do run, origem sem
fork, evento permitido, workflow, subject e invocationId/attempt assinados.
Falhas e ausência do recurso abortam; não há fallback para tags ou artifact JSON.
A compatibilidade desse contrato com uma atestação real do repositório ainda
precisa ser comprovada. O gh disponível neste ambiente é antigo e não implementa
`attestation`; a assinatura/verificação reais não foram executadas.

O teste opcional `node deploy/test/tests/docker-isolated.js` roda numa cópia
temporária com nome exclusivo, sem rede e sem credenciais reais; valida HTTP,
persistência, marker read-only e reinício. Ele remove somente seu sandbox gerado.
A suíte adicional `node deploy/test/tests/transaction-docker.js` exercita deploy,
rollback e SIGKILL com o núcleo/adaptador em contêineres reais, nomes e volumes
descartáveis e rede none. O transporte traduz apenas o ambiente de teste;
GHCR/assinatura e a instalação privilegiada real ainda precisam ser validados.
Veja [tests/TRANSACTIONS.md](tests/TRANSACTIONS.md) para os limites exatos.

## Bootstrap único mínimo, após concluir os ensaios

1. Wrapper e v2 já foram recebidos como código/imagem e comparados em
   [legacy/REVIEW.md](legacy/REVIEW.md). O código de
   `/usr/local/sbin/noox-deploy-test-root`, alvo real do wrapper, também foi recebido.
   Ele não está bloqueado como o v2 e usa outro caminho de dados. O proprietário confirmou o mount atual
   `/opt/noox-v2-test/data -> /app/data`; preservar essa origem e não usar o root
   antigo como bootstrap. A consulta sudo enviada confirmou nooxdeploy sem autorização; manter esse
   bloqueio. Conferir permissões dos caminhos e configuração SSH antes de instalar. Não enviar
   env/secrets/inspect integral. Manter bloqueios e regra sudo como estão.
   Preservar backups legados `-previous`, `-archive-<12 hex>` e o original por ID;
   eles não serão adotados ou removidos automaticamente pelo novo executor.
2. Com autorização para TEST e sem live nele, inspecionar IDs, mounts, portas,
   usuários, limites e backups, confirmar dados separados e restaurabilidade.
   Instalar uma primeira imagem TEST com guard/mount/labels, preservando a anterior.
   Isso exige uma migração inicial controlada: não se força o deploy na versão antiga.
3. Instalar adaptador revisado em diretórios root-owned, journal/lock/control com
   permissões mínimas; configurar acesso GHCR de leitura. Testar Docker isolado,
   SIGKILL em cada janela, reinício e rollback/health/persistência antes de habilitar.
4. Gerar chave dedicada pelo procedimento aprovado, verificar fingerprint do host
   por canal independente e instalar chave pública com `restrict` + forced command.
   nooxdeploy continua fora do grupo docker. Só liberar regra sudo para executável
   root-owned com argumentos estritos após a auditoria; nunca shell genérico.
5. Proprietário configura, em GitHub Environment restrito a `test`,
   `NOOX_TEST_SSH_PRIVATE_KEY`, `NOOX_TEST_SSH_KNOWN_HOSTS`, `NOOX_TEST_HOST` e
   `NOOX_TEST_USER`. Nunca colar valores em chat, código ou logs.
6. Demonstrar proveniência, deploy TEST e rollback de ponta a ponta; somente depois
   revisar em PR a retirada dos bloqueios e integração SSH. Produção exige outra
   autorização explícita. Não usar compose MAIN, porta 3000, /opt/noox/data, prune
   global ou docker compose down neste procedimento.

Não há acesso à VPS neste ambiente nem confirmação dos secrets. As etapas acima
estão documentadas; nenhuma foi executada. Não copiar os placeholders bloqueados
sobre os scripts existentes. O objetivo de automação completa permanece pendente.

## Diagnóstico de propriedade antes do bootstrap

A consulta enviada pelo proprietário mostra scripts/env protegidos por root e
TEST com 512 MiB/pids 128. Os dados aparecem pertencendo a nooxdeploy e o
contêiner usa o nome node sem init. Conferir UID/GID numéricos antes da instalação.
Não mudar o proprietário dos dados nem remover o contêiner para adequá-lo à
política nova. Se a identidade Unix da implantação coincidir com a da aplicação,
planejar separação de contas antes de habilitar SSH/sudo; modo 0700 não isola o
mesmo UID. A primeira implantação com guard/init continua uma migração explícita.
A publicação dos resultados e ajustes no PR privado foi autorizada pelo proprietário.

## Separação de conta preparada

[SSH-CLIENT-KEY.md](SSH-CLIENT-KEY.md) prepara a criação de uma chave nova de CI
somente após validar a conta inativa e o host. Usa Secret novo
`NOOX_TEST_CI_SSH_PRIVATE_KEY` e fingerprint público separado; não substitui
credenciais legadas e não instala autorização no servidor. O known_hosts público
em `ssh-host.known_hosts` foi conferido contra o pin independente do proprietário.

A identidade numérica compartilhada foi confirmada. O plano está em
[BOOTSTRAP-PLAN.md](BOOTSTRAP-PLAN.md). `account-policy.js` prepara a verificação
da conta dedicada proposta `nooxdeploy-ci`, com grupo privado, sem UID/GID 1000,
sem grupos suplementares e sem GID do socket Docker. O runtime faz essa leitura
antes de montar o adaptador; conta ausente ou configuração inadequada aborta.
Os módulos do runtime não criam contas ou regras SSH/sudo. O helper root separado
[prepare-account.js](prepare-account.js), descrito em [ACCOUNT-PREPARATION.md](ACCOUNT-PREPARATION.md),
propõe plan sem escrita e apply de conta expirada/bloqueada com arquivos privados
inativos. Não usar a conta atual como transporte novo e não mudar os IDs dos dados.

## Preparação e assinatura após o ensaio Docker

O diagnóstico real do GitHub confirmou que atestações nativas não estão disponíveis
para este repositório privado pessoal. Não houve alteração de visibilidade.
[SIGNING.md](SIGNING.md) documenta a alternativa Ed25519 implementada, com chave
privada dedicada em Actions Secret e pública fixada em política root-owned.
Assinatura inválida ou ausente nunca provoca fallback. Sem configuração de confiança,
permanece o método nativo original, que recusa a implantação neste cenário.

[PREPARATION.md](PREPARATION.md) descreve o pacote de runtime com manifesto e o
instalador que só grava versão inativa; ambos têm testes de filesystem reais.
O proprietário confirmou chave/Secret, confiança pública e versão inativa;
[OWNER-SETUP.md](OWNER-SETUP.md) registra a evidência. Conta e configuração SSH/sudo
continuam pendentes, sem versão ativa selecionada. Os entry points e o job remoto
continuam bloqueados. O recebimento do
recibo assinado pelo futuro gateway também exige revisão antes de ativação.
