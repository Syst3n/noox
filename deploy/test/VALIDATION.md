# Validação desta entrega

- O diagnóstico V2 e a autenticação externa foram confirmados. O novo check
  standalone prepara o inventário da primeira migração do TEST, sem sudo/deploy
  ou mutação de contêiner. Onze testes adicionais cobrem flags de atividade,
  isolamento, orçamento de cópia, preservação e redaction; o ensaio Docker real
  passa a exercer seu template/worker. CI desta revisão e estado atual da VPS
  precisam ser conferidos. [EXECUTOR-READINESS.md](EXECUTOR-READINESS.md).

- O proprietário confirmou V2_READY na VPS: diagnóstico local autenticado,
  UID 500, pin esperado, sudo/deploy negados, dados/registro anterior preservados
  e nenhuma falha de auditoria. O novo workflow faz uma única autenticação externa
  ao comando fixo com nonce, usando o Secret somente no runner. Nove testes novos
  usam chaves descartáveis, cliente SSH simulado e ssh-keygen real; conferem pins,
  resposta exata, gates de contexto e limpeza, sem acesso à VPS. CI real pendente.

- A fonte V2 passou no CI 43549049291: 356 testes padrão, 24 cenários Docker e
  fixtures Ubuntu de conta/SSH, incluindo instalação/reuso/desativação, sessão
  restrita real e SIGKILL/recuperação com históricos preservados. O bootstrap
  adiciona três testes de fonte/checksums, recuperação sem auth e não sobrescrita.
  A instalação V2 foi posteriormente confirmada pelo proprietário; o acesso
  externo do CI tem conferência separada.

- O proprietário confirmou a sonda corrigida na VPS: todas as etapas concluídas,
  nenhuma falha, baseline restaurado e conta inalterada. Esta revisão prepara a
  instalação V2 em journal novo e auditoria sanitizada, exigindo essa evidência
  e preservando os três registros históricos. Dez testes adicionais exercitam
  o instalador V2; a fixture Ubuntu amplia sessão real e SIGKILL/recuperação.
  A validação CI desta revisão deve ser consultada separadamente.

- O relatório real da VPS reproduziu reloading imediatamente após reload e a
  recusa do gate antigo; baseline restaurado sem falha, conta inalterada e sem
  autenticação. A correção mantém preflight estrito e valida cada leitura durante
  uma espera limitada por active. Treze testes novos cobrem a espera e recusas;
  um testa a sonda corrigida com evidência prévia obrigatória e registro separado.
  O CI desta revisão deve ser consultado separadamente. O bootstrap/fonte antigo
  permanece imutável; não reaplicar nem apagar journals.

- O proprietário confirmou o ensaio privado: sintaxe e políticas aceitas,
  baseline preservado, nenhuma alteração/reload/login. Causa original pendente.
  A nova sonda rastreada publica temporariamente nos quatro paths e recarrega
  SSH mantendo a conta expirada/nologin. Quatro testes novos cobrem restauração,
  falha original separada da limpeza, estado transitório e evidência preservada.
  O job Ubuntu acrescenta reload real, login recusado e SIGKILL/recuperação;
  CI desta revisão deve ser consultado separadamente. Journal antigo intacto.
  [SSH-DIAGNOSTIC-INSTALL.md](SSH-DIAGNOSTIC-INSTALL.md) descreve os efeitos.

- Cinco testes desta revisão cobrem o ensaio privado de pré-autenticação com
  sshd nativo e o fallback limitado de auth.log. O relatório real da VPS confirmou
  rollback completo, mas a causa original ainda está pendente. O ensaio não
  repete a instalação nem recarrega/habilita acesso de produção.

- Esta revisão acrescenta 20 testes do instalador e três do bootstrap de fonte
  preservada do diagnóstico SSH, e amplia o
  job Ubuntu para executar install/reload/disable, falha de reload e SIGKILL real.
  A versão anterior passou 297 testes padrão e 24 cenários Docker no run
  43336537911. Detalhes em [SSH-DIAGNOSTIC-INSTALL.md](SSH-DIAGNOSTIC-INSTALL.md).

- A conferência real do Secret SSH passou no run 43311591247 e a suíte anterior
  passou 278 testes padrão e 24 cenários Docker no run 43311602729.
  Esta revisão adiciona 19 testes de política/plan SSH e um job de sessões SSH
  reais em Ubuntu descartável. [SSH-AUTHORIZATION.md](SSH-AUTHORIZATION.md).

- A revisão anterior passou 273 testes padrão, 24 cenários Docker, HTTP/guard,
  pacote inativo e fixture real de conta no CI run 43306219148.
  Esta revisão acrescenta cinco testes da conferência de identidade do cliente.
- A versão anterior passou 24 cenários de transação Docker em Node 22, incluindo
  assinatura inválida diante de journal pendente sem disparar recuperação.
  O CI executará a suíte completa, além do ensaio separado
  de HTTP/guard em contêiner descartável. Nenhum ensaio executa na VPS.
- HTTP local real: 401/200, persistência do modo finish, bloqueio de mutações e
  reinício com marker preservado; durante deploy um start real recebe 503.
- Journal em disco/fsync, permissões, recusa de symlink/hardlink/corrupção;
  arquivo preservado após SIGKILL de escritor. flock real exclui concorrência e
  libera lock quando o controlador morre. Não equivale a queda de energia.
- A transação exercita create/start/stop/rename/health reais, HTTP 500 real,
  falhas injetadas, rollback falho seguido de nova recuperação e SIGKILL em oito
  janelas. Confere IDs, modo, sentinel de estado e bytes de mídia sintética.
- Cinco deploys sucessivos preservam original, rollback e históricos; retenção
  continua consultiva, sem exclusão. Cenários/limites em tests/TRANSACTIONS.md.
- Assinatura Ed25519 real antes da transação, com chave descartável: alteração
  é recusada antes de stop. GitHub HEAD/run e GHCR ainda são fixtures no sandbox;
  imagens são locais e a referência usa ID sintético, não digest OCI de registry.
- Probe nativo real no Actions recusou atestação para repositório privado pessoal
  (run 42952586588). Diagnóstico verde registra signatureVerified=false e não é
  prova de assinatura. O repositório não mudou de visibilidade.
- Testes de assinatura cobrem bytes canônicos, propósito, commit/digest/attempt,
  pin/chave incorretos, contexto de CI, permissões e ausência de assinatura sem
  fallback. CLI de CI é exercitado com PEM descartável via env, sem logging.
- Preparação em filesystem temporário: manifesto/hashes reais, plan sem escrita,
  repetição, concorrência, permissões, corrupção, symlink/hardlink/traversal e
  arquivos extras. JS do pacote não é executado. Base/owner só são injetados na
  biblioteca de testes; CLI mantém paths fixos e exige root para apply.
- Sintaxe JS/shell e parser YAML passaram. CI publica pacote inativo do SHA exato
  do source head (não do merge sintético), e executa as suítes acima.

## Evidência recebida do proprietário

Os três scripts legados foram analisados sem executar suas linhas; bash -n/sh -n
passaram. O relatório está em legacy/REVIEW.md; scripts integrais permanecem
apenas locais. Mount, sudo, permissões e UID/GID foram fornecidos por consultas
limitadas executadas pelo proprietário. Codex não conectou à VPS.

## Preparação e recibo real confirmados

O proprietário confirmou chave/Secret dedicados, confiança pública root, Node 22
isolado, instalação inativa do runtime anterior e assinatura do recibo real na
VPS. O CI construiu/publicou a imagem Noox/FFmpeg real e manteve o job de deploy
ignorado. Commit, digest, run e limites constam em [OWNER-SETUP.md](OWNER-SETUP.md).
Na etapa seguinte o proprietário criou a conta nova 500:500 inativa. Dados,
UID/GID antigos, SSH/sudo ativos e contêineres foram preservados.
Não houve streaming ou deploy/health da imagem nova na VPS.
CLI/wrapper/job remoto permanecem bloqueados; não se declara automação completa.

## Novo cliente de metadados — ainda não instalado na VPS

Testes com subprocesso real e fixtures cobrem credencial explícita, ambiente
isolado, ausência de token em argv, GET restrito ao HEAD de test e ao run indicado,
limites/timeout configurados, permissão/owner/symlink/hardlink, configuração vazia,
JSON inválido e ocultação de erros/stderr que contêm token descartável. A assinatura
real é validada antes de invocar o cliente. Nenhum token real foi usado nesses
testes, e a consulta real do procedimento anterior não exercitou esse novo cliente.
O escopo e a expiração do futuro token dependem do job de CI, ainda não implementado.

## Entrada e transporte ainda bloqueados

32 testes adicionais passam para frame canônico/limites/EOF/UTF-8, erros de stdin,
identidade sudo, recusa antes de montar runtime, erros sanitizados, restrições do
comando SSH, chave/known_hosts e retorno remoto. Há pipe real entre processos com
assinatura real e runtime/metadados de teste; não há sessão SSH ou regra sudo real.
Nenhum token definitivo foi usado. [TRANSPORT.md](TRANSPORT.md) distingue a entrada
proposta, os gates ainda fechados e o fluxo de CI separado necessário.

## Helper de configuração inicial por terminal VPS

10 testes adicionais passaram: OpenSSL real com chave descartável e envio stdin
para cliente gh falso, FP compatível com Node, check sem escrita, conta/admin
incorretos, configuração existente, symlink/permissões e uploads parcialmente
falhos sem logging de material privado. Somente path e UID esperados são trocados
na cópia de teste; CLI publicado mantém root e paths fixos. Não houve chamada
real para cadastrar secrets, geração de chave definitiva ou Docker na VPS pelo Codex.

## Preparação de conta inativa

28 testes adicionais passam para plan sem escrita, ID livre/grupo exclusivo,
durabilidade das fases anteriores às mutações, recusa de recursos desconhecidos,
preservação de falhas parciais, idempotência e invariantes de conta/arquivos.
O job real de runner Ubuntu 24.04 descartável passou, conferindo expiração,
senha bloqueada/nologin, negação explícita de sudo, templates inativos,
separação de UID e preservação da configuração e entradas antigas;
[ACCOUNT-PREPARATION.md](ACCOUNT-PREPARATION.md) descreve efeitos e limites.
O proprietário confirmou account-prepared-inactive na VPS, conta 500:500 e
arquivos somente no staging privado. Nenhum acesso SSH/sudo ativo foi instalado.

## Observação pública do host SSH

13 testes novos usam chave pública descartável e ssh-keygen real para conferir
o fingerprint; keyscan é substituído por fixtures. Cobrem pin independente,
endpoint fixo TEST:22, formato estrito, chave divergente/resposta mista e ausência
de credenciais. O pin local da VPS foi informado pelo proprietário e fixado em
ssh-host.json. O probe real passou no run 43144396177 e seu artifact público foi
validado independentemente por digest/inventário e ssh-keygen contra esse pin.
Isso registra chave anunciada correspondente, não login. Os testes padrão
continuam usando fixtures e não fazem login.

## Preparação de chave nova do cliente CI

17 testes adicionais passam para geração real descartável Ed25519, envio stdin
para cliente gh falso com argumentos validados pelo parser real offline,
identidade/host/ledger/configuração recusados, ambiente
limpo, permissões, não sobrescrita e falha parcial preservada sem logging privado.
A primeira execução na VPS validou o checksum e recusou a consulta de nomes antes
de gerar material: a revisão anterior usava `--limit`, que o CLI não aceita.
Esta revisão usa endpoints REST paginados e testa falhas de ambas as consultas
antes da geração. O proprietário executou a correção do commit 463ad95e e
reportou CHECK_OK, STAGED e o fingerprint público independente do cliente,
com SSH disabled, sudo denied e deployment disabled. Não houve instalação de
authorized_keys ou abertura de acesso. [SSH-CLIENT-KEY.md](SSH-CLIENT-KEY.md)
descreve efeitos e limites. Chaves de teste não autorizam acesso a serviço algum.

Cinco testes novos de verify-ssh-client-key.sh usam pares descartáveis e
ssh-keygen real: derivação da identidade privada/pública, Variable divergente,
outra privada válida, privada ausente/corrompida e contexto/argumentos recusados.
Conferem ausência de chave nos logs e remoção do diretório temporário em sucesso
ou falha. Não contêm a chave definitiva. O workflow separado fará a primeira
conferência do Secret real dentro do GitHub, sem autenticação ou deploy remoto.
