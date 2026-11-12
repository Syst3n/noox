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
integra a revisão de ativação futura. Nenhum workflow o consome nesta entrega.

Não instala authorized_keys, chave pública na home, launcher, sudoers ou sshd_config;
não libera shell/expiração, faz login ou modifica contêiner/dados. Os workflows de
deploy e CLIs permanecem bloqueados e ainda não referenciam esse Secret novo.
A identidade do cliente ainda precisará ser conferida no CI e vinculada ao
forced command restrito, em etapa própria, antes da autenticação real.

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
