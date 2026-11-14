# Chave nova do cliente CI — sem autorização SSH instalada

O host público TEST:22 já anunciou a chave correspondente ao pin fornecido pelo
proprietário. [SSH-HOST.md](SSH-HOST.md) registra a prova e seus limites. Isso
permite preparar uma credencial de cliente separada; ainda não houve login.

`bootstrap-ssh-client.sh` é executado somente pelo proprietário na instalação
confirmada, com root, Node 22.23.5 x64 e gh 2.103.3 isolados. Não recebe paths,
repo, usuário, token ou chave por argumento/env. Os paths e o pin do host são fixos.
Os testes alteram constantes apenas em cópia de fixture, nunca no script publicado.

## Check

`--check` valida base/ferramentas/perfil de autenticação root, ledger ready,
nooxdeploy-ci 500:500, home root vazio, senha bloqueada, expiração, nologin,
grupo único, GID diferente do socket e negação explícita de sudo. Recusa paths de
acesso ativos. Confere o fingerprint da chave pública local do host contra o pin
independente; não lê sua chave privada. Confirma conta GitHub Syst3n/admin do repo
fixo e ausência do Secret/Variable novos, incluindo paginação de nomes.
As consultas usam `gh api --paginate` nos endpoints Actions do repositório,
com saída filtrada por nome. Não usam `--limit`, opção inexistente nos comandos
`gh secret list` e `gh variable list`.

Não gera chave, grava arquivo, instala autorização ou altera o GitHub. Falha em
qualquer pré-condição recusa a operação antes de gerar material.

## Apply

`--apply` repete as verificações sob o flock privado do estado. Cria uma pasta
nova `/opt/noox-test-deploy/ssh-client-bootstrap` root 0700 e gera uma chave
Ed25519 de cliente NOVA com ssh-keygen. Os arquivos ficam root 0600:

- `id_ed25519`: privada nova, exclusiva para autorização do CI, sem passphrase
  para o futuro uso não interativo. Nunca é lida pelo Codex nem publicada como
  arquivo no repositório. Não reutiliza chave SSH existente ou chave de assinatura.
- `id_ed25519.pub` e `client-fingerprint.txt`: identidade pública desse cliente.
- `known_hosts`: chave pública do servidor derivada do arquivo público local cujo
  pin foi conferido; não é a chave privada do servidor.
- `setup.json`: propósito noox-test-ci-auth-v1, repo/usuário/host/porta, fingerprints
  públicos de host e cliente e activation disabled. Não contém credencial/token.

Envia a privada nova por stdin ao Actions Secret `NOOX_TEST_CI_SSH_PRIVATE_KEY` e
define somente a Variable pública `NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT`. O gh recebe
ambiente limpo e o perfil administrativo separado do bootstrap. A privada não
entra em argv/variável shell/log/artifact; erros de upload não ecoam stderr bruto.
O stdout contém apenas confirmação e fingerprint público do cliente.
Esse cadastro inicial usa Secret do repositório. Ele ainda não implementa
isolamento por GitHub Environment/branch; a proteção do job e do uso do Secret
integra a revisão de ativação futura. Somente o workflow de conferência local da
identidade descrito abaixo consome o Secret; nenhum job de deploy o usa.

Não instala authorized_keys, chave pública na home, launcher, sudoers ou sshd_config;
não libera shell/expiração, faz login ou modifica contêiner/dados. Os workflows de
deploy e CLIs permanecem bloqueados e ainda não referenciam esse Secret novo.
A identidade do cliente ainda precisará ser conferida no CI e vinculada ao
forced command restrito, em etapa própria, antes da autenticação real.

## Cadastro confirmado e conferência no CI

O proprietário executou o helper do commit
`463ad95eb401484d61b1fd975c61caa5f4ca6094`, com checksum
`2eaef24bd716e2f6bc1027c37a4286a56855ef61a2f3755c0c0517dc0cbfb0dd`.
Retornou CHECK_OK, STAGED e fingerprint público independente do cliente
`SHA256:FRDGhvxFkpls4LUyzQ4Q82ujDBDm2mgLY4iy4THWY0M`, com SSH disabled,
sudo denied e deployment disabled. Não repetir a geração.

`noox-ssh-client-check.yml` só dispara por push na branch
`codex/noox-test-ci-client-key` que altere o workflow ou
`verify-ssh-client-key.sh`. O job tem contents:read, checkout sem persistência de
credenciais e timeout de dois minutos. Não roda em pull_request/dispatch nem usa
sudo, ssh, rede para a VPS ou artifacts. O Secret fica no ambiente de uma única
etapa, dentro do runner descartável do GitHub; não é recebido pelo Codex.

O script exige contexto fixo e a Variable igual ao pin independente informado
pelo proprietário. Grava a privada em diretório temporário exclusivo 0700 com
arquivo 0600, remove a variável exportada, deriva a pública com ssh-keygen e
compara seu fingerprint Ed25519 com esse mesmo pin. Apaga o diretório por trap
tanto no sucesso quanto na recusa. Erros são códigos fixos, sem stderr do parser
de chave. A saída de sucesso contém somente marcador, fingerprint público,
commit e authentication/deployment not-attempted. O fingerprint sozinho não
vem de uma Variable autoconsistente: ele é derivado da privada real no runner e
comparado ao valor independente fixado no código. Isso ainda não é login ou
autorização SSH. O resultado do primeiro run deve ser verificado separadamente.

O run real 43311591247 passou, com o fingerprint do cliente acima e resultado
NOOX_TEST_CI_SSH_IDENTITY_VERIFIED. [SSH-AUTHORIZATION.md](SSH-AUTHORIZATION.md)
prepara agora a consulta local de compatibilidade e os testes descartáveis da
autorização de diagnóstico, mantendo o acesso e o deploy inativos na VPS.

## Falha, repetição e backup

Pasta ou configuração GitHub preexistente provoca recusa, sem rotação/sobrescrita.
Falha depois da geração preserva a única chave e a configuração parcial. Não apagar
os arquivos nem gerar outra chave para tentar novamente; diagnosticar e concluir
somente os passos faltantes sob revisão. Não existe remoção automática de chaves.
A pasta privada permanece sob controle do proprietário até decidir backup/remoção
após completar o bootstrap. Não enviar privada/token ao chat ou ao PR.

17 testes adicionais usam chave pública de host descartável, ssh-keygen real para
o cliente e respostas gh/NSS/sudo de fixture. Cada chamada gh também passa pelo
parser do CLI instalado com `--help`, offline e sem autenticação, para detectar
opções incompatíveis. Cobrem check sem escrita, ambiente isolado,
identidade/host/ledger/configuração inválidos, permissões/symlink, geração nova,
correspondência independente privada/pública, recusa de falhas nas consultas
antes da geração e falhas de upload sem vazamento.
Nenhum upload real de Secret ou geração de chave definitiva ocorreu nesses testes.
