# Preparação confirmada pelo proprietário

O proprietário executou os procedimentos abaixo no terminal da VPS. Codex não
tem sessão remota e não recebeu chaves privadas nem tokens. Esta evidência se
refere à preparação inativa e à assinatura do recibo; não comprova deploy,
health, restauração dos dados ou execução do novo adaptador de metadados.

- GitHub CLI 2.103.3 instalado em `tools/gh-2.103.3/bin/gh`, sob
  `/opt/noox-test-deploy`, com checksum oficial conferido.
  O proprietário confirmou depois owner 0:0 e modo 0700 no diretório da versão,
  em bin e em bin/gh. A correção limitou-se a esses três caminhos do gh.
- Chave Ed25519 nova cadastrada no Secret dedicado do TEST. Confiança pública
  instalada em `signing-public.pem` e `signature-policy.json` nessa base.
- Fingerprint público independente:
  `587cffc8c9bcd05a68789b825f2bcddfe8694c72ee4f97ca65423e191eef973c`.
- Node 22.23.5 instalado em `tools/node-v22.23.5-linux-<arch>/bin/node`, com
  checksum oficial conferido. Node 18.19.1 do sistema foi preservado.
- Runtime do commit `4143581d3e23be60f85b8bd1235840e805666a06` preparado em
  `runtime-releases/<commit>`. Instalador retornou `plan-only` e `staged-only`,
  ambos com `activation: disabled`, sem alterações de conta ou dados da aplicação.
- Verificação na VPS retornou `NOOX_TEST_SIGNATURE_VERIFIED`, para commit
  `1ff5ed3daccfb10fead6633ffa89793b3261654c` e imagem
  `ghcr.io/syst3n/noox-test@sha256:1b075a0f4d478550915ae41edf83af5c09e59a6a942a32bc13ccdcb15de6f91c`.
  O procedimento conferiu os hashes dos módulos instalados, a política local,
  a assinatura e snapshots recém-consultados do HEAD/run do GitHub, usando o
  cliente gh isolado e a sessão administrativa do bootstrap para essa consulta
  inicial supervisionada. A chave pública do artifact não definiu confiança.
- Run real de build/publicação: `43128134452`, tentativa 1, sucesso. O job
  `deploy-test` foi ignorado. Não houve pull/health da nova imagem na VPS por
  esse procedimento de assinatura.
- `prepare-account.js` do commit `eac5758a8d6ed238e36101a0334cefce485e9dae`
  passou --plan e --apply na VPS. Resultado account-prepared-inactive para
  `nooxdeploy-ci`, UID/GID 500:500, home `/var/lib/nooxdeploy-ci`, senha bloqueada,
  expiração e shell nologin; ssh disabled, sudo denied e deployment disabled.
  applicationDataChanges e legacyAccountChanges foram false. Arquivos de recusa
  e sudoers.inactive ficaram somente no staging privado.
- Porta configurada do SSH reportada pelo proprietário: 22. Endereço externo e
  chave anunciada foram depois conferidos no probe público do domínio TEST.
- Fingerprint público do host SSH fornecido pelo proprietário a partir da chave
  pública local da VPS: `SHA256:HLDg33r6E1RTotvaAM8Z7DfNQVy3AhaCvqNeSdH8kUk`
  (ED25519, 256 bits). Esse pin independente é anterior ao probe do domínio TEST;
  não é prova de conectividade ou login. Nenhuma chave privada foi recebida.
- Probe público do GitHub passou no run `43144396177`, commit
  `9be52883a8af194ec2a52bfc266f8a8558f22aad`: o domínio TEST:22 anunciou chave
  correspondente ao pin do proprietário. ZIP/inventário do artifact e fingerprint
  por ssh-keygen foram conferidos. authentication not-attempted e deployment disabled.

## Revisão seguinte: autenticação do runtime

O runtime instalado acima é uma versão anterior e permanece inativo. O novo
`github-metadata.js` usa o gh isolado com apenas duas consultas GET permitidas:
HEAD de `test` e o run declarado no recibo. O runtime exige `metadataToken`
explícito, destinado a um futuro token temporário do job de CI. Não busca token
no ambiente do controlador, em arquivo ou no perfil `github-bootstrap-auth`.

O processo gh recebe ambiente montado do zero, token somente no ambiente filho,
host fixo e diretório `github-runtime-empty` root 0700, que precisa estar vazio.
Não há login, escrita de credenciais, argumento contendo token ou extensão gh.
Falhas de processo/JSON não repassam stderr, stdout nem mensagem original.
Ancestrais, binário e configuração são conferidos antes de cada consulta.

O formato de um token não prova escopo nem validade temporal. O futuro workflow
deve fornecer token efêmero com `contents: read` e `actions: read` em job próprio.
Transporte desse token por stdin e entrada root têm bibliotecas propostas em
[TRANSPORT.md](TRANSPORT.md), com CLIs bloqueados. Launcher, instalação e
permissões do job ainda precisam de revisão. Não enviar token por chat ou argv.
O owner do gh extraído era inicialmente 1001:1001. O proprietário corrigiu os
três caminhos exigidos pelo adaptador para root 0700. O adaptador continua
recusando binário/ancestrais que não sejam root-owned e protegidos contra escrita.

PR #3 acrescentou o décimo módulo ao pacote e o diretório vazio ao instalador,
e foi integrada somente em test no commit `e8490a7043a7494495fa82f584d885b9f8cc0756`.
A prova do recibo anterior é histórica; o verificador continua exigindo HEAD
atual para um pedido novo, sem autorizar replay do commit antigo.
A revisão de transporte acrescenta mais dois módulos inativos (protocolo e entrada).
Não modifica a versão já preparada na VPS, não seleciona runtime ativo e
não habilita CLI, wrapper, SSH, sudo, conta, job remoto ou contêiner.

## Pendências de ativação

Conta `nooxdeploy-ci` foi criada inativa com identidade distinta de UID/GID 1000.
Transporte restrito, credenciais temporárias, verificação de host, entry point
ativo auditado e permissões exatas permanecem pendentes.
[SSH-HOST.md](SSH-HOST.md) prepara uma observação pública sem login. A primeira migração do TEST legado ainda exige
janela sem live, snapshot dos dados e restauração comprovada. Manter o MAIN,
dados/UID/GID existentes e backups originais preservados.

O proprietário executou o helper de [SSH-CLIENT-KEY.md](SSH-CLIENT-KEY.md) do
commit `463ad95eb401484d61b1fd975c61caa5f4ca6094` após conferir seu checksum.
O check passou e o apply retornou NOOX_TEST_CI_SSH_KEY_STAGED. Fingerprint
público independente do cliente novo:
`SHA256:FRDGhvxFkpls4LUyzQ4Q82ujDBDm2mgLY4iy4THWY0M`.
O resultado confirmou SSH disabled, sudo denied e deployment disabled. A privada
foi enviada por stdin ao Secret dedicado; Codex recebeu somente esse resultado
público. O helper não instala chave ou permissão de acesso. Não repetir a geração.
O próximo ensaio deriva a pública do Secret dentro do CI, sem conexão à VPS.
