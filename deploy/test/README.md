# Implantação exclusiva do TEST — preparação bloqueada

Esta é uma primeira entrega revisável baseada na branch `test`. Não é um executor
remoto pronto. `node deploy/test/executor.js` e `sh deploy/test/ssh-command.sh`
sempre terminam com código 1. Não há opção ou variável para liberar o deploy.
Nenhum arquivo ou processo na VPS é modificado por esta proposta.

## Componentes

- `executor.js`: máquina de estados com validação estrita de SHA/digest, identidade,
  pré-verificação de inatividade antes do pull, drain coordenado, preservação do
  contêiner anterior, health check, rollback e reconciliação por ID/transação.
- `tests/`: falhas e interrupções simuladas sem Docker/SSH, mais HTTP real local
  com dados temporários, autenticação, persistência e bloqueio após reinício.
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

Os testes não usam credenciais reais, Docker ou Twitch. O processo HTTP roda numa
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

O núcleo recebe um adaptador explícito, nunca parâmetros de shell. A implementação
real ainda precisa ser criada e revisada a partir da exportação segura da VPS.

- `lock(fn)`: flock exclusivo no caminho root fixo, cobrindo recovery e deploy.
- `save/load/clear`: journal root-only, sem symlinks, tamanho limitado e esquema
  estrito; write temp + fsync + rename + fsync do diretório. Campos são SHA,
  digest, ID da transação e IDs exatos dos contêineres; nunca senhas.
- `verifyProvenance(req)`: confirmar HEAD atual de `test` e execução aprovada do
  workflow correto, sucesso, repositório/ref/commit e digest idênticos. Verificar
  atestação assinada com identidade do workflow e cadeia confiável. Um JSON de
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
Proveniência assinada e sua verificação ainda são pendências, não estão prontas.

## Bootstrap único mínimo, somente após completar o adaptador e os ensaios

1. Obter exportação **somente do código**, sem env/secrets/inspect integral, de
   `/usr/local/bin/noox-deploy-test` e `/usr/local/sbin/noox-deploy-test-v2`.
   Comparar com a proposta. Manter o bloqueio e a regra sudo desabilitada.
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
