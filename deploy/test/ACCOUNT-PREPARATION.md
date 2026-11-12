# Conta e arquivos de acesso inativos

`prepare-account.js --plan` é uma consulta root: valida diretórios, ausência de
conta/grupo/home/acesso preexistentes, UID/GID disponíveis e sintaxe do sudoers
proposto por stdin do visudo. Não cria arquivos, conta, grupo ou diretório.
`--apply` executa somente a preparação abaixo; não é ativação de transporte.
Requer Node 22, estado root 0700 já preparado e ferramentas padrão Ubuntu.

## Efeitos exatos do apply

- Sob o flock do estado, grava um ledger root 0600 com intent durável antes das
  alterações de conta. As fases files-staged, group-created, account-created,
  account-expired e ready são gravadas por rename/fsync. Nome da conta e todos os paths são fixos.
- Prepara três arquivos root 0600 em `transport-staging/<id>` root 0700 na base
  `/opt/noox-test-deploy`: forced command que recusa execução, launcher root que
  recusa execução e `sudoers.inactive`. Nenhum arquivo é copiado para /etc ou
  /usr/local, e os scripts não são executáveis pelo usuário novo.
- Cria grupo privado e usuário de sistema `nooxdeploy-ci`. Escolhe um ID livre
  entre 500 e 999, excluindo UIDs e GIDs primários presentes em passwd, GIDs de
  group e GID do socket Docker; confirma disponibilidade por lookup direto NSS.
  O UID/GID 1000 da aplicação e de `nooxdeploy` não é modificado.
- A conta recebe senha `!` bloqueada, expiração em 1970-01-02, shell
  `/usr/sbin/nologin`, nenhum grupo suplementar e GECOS com ID da preparação.
  Não aloca subuids/subgids nem cria home pelo useradd. A expiração é aplicada
  por usermod exclusivamente na conta que a transação acabou de criar; useradd
  de conta de sistema pode omitir campos de aging. Expiração ausente é recusada.
- Cria `/var/lib/nooxdeploy-ci` vazio, root:root 0700. Não instala `.ssh`, chave
  pública, chave privada ou perfil de shell. Confere identidade, expiração,
  bloqueio, grupo exclusivo, arquivos e negação explícita de `sudo -l -U` antes
  de marcar ready. Política sudo preexistente que conceda algo causa recusa.

Não lê env/dados da aplicação, não conecta ao socket Docker, não altera serviços,
contas antigas, chaves existentes, sshd_config, sudoers ativo ou workflow remoto.
Apenas consulta o GID do socket por stat. Não gera nem cadastra credenciais GitHub.
O sudoers privado proposto limita um launcher novo, sem argumentos, com registro
de stdin desativado; o launcher permanece de recusa e não está instalado.

## Recusas e interrupções

Conta/grupo/home preexistentes sem ledger próprio nunca são adotados, mesmo se
parecem corresponder ao plano. Um ledger ready só é aceito após reconferir todos
os invariantes. Mudança posterior de shell/senha/expiração, grupo, home ou arquivo
é recusada sem resetar o recurso. Paths ativos já existentes também abortam.

Qualquer ledger parcial impede novo plan/apply automático. Recursos e evidência
são preservados, inclusive uma criação que possa ter terminado antes de a fase
seguinte ser gravada. Não existe userdel, groupdel, rollback destrutivo ou remoção
automática de temporários/recursos desconhecidos. Resolver falha parcial exige
inspeção root pelo proprietário; não repetir com outra chave/UID nem apagar ledger.

## Validação e limites

28 testes novos com NSS/comandos injetados cobrem plan sem escrita, IDs/GIDs
ocupados ou órfãos, fases antes de groupadd/useradd, falhas parciais,
idempotência, recursos preexistentes, drift e
preservação do usuário legado/env. A suíte padrão totaliza 243 casos.
O teste real mostrou que a consulta root `sudo -l -U` pode terminar com exit 0
ao informar negação para o outro usuário. O helper exige o texto explícito de
negação para status 0 ou 1; status isolado, lista de privilégios ou erro são recusados.

O job separado `account-preparation` executa o teste real em runner Ubuntu 24.04
descartável, como root com ambiente limpo e token de repositório não persistido.
Usa base/home de fixture root próprios, pois os diretórios globais do runner não
necessariamente têm a política de ownership da VPS. A validação de diretórios
permanece a mesma; os paths fixos da VPS ainda exigem plan próprio. Exercita
getent/groupadd/useradd/usermod/id/visudo/sudo reais, confere conta expirada e
bloqueada, preservação das entradas antigas e configurações globais, scripts
inativos e acesso ao mesmo dado sintético por UID 1000 versus o UID novo.
Não executa sshd nem testa sessão SSH. Não usa a VPS. O fixture exige sinalização
de runner descartável e ausência da base/home; não deve ser executado na VPS.

Esta revisão ainda precisa passar esse job real no CI. Uma execução aprovada no
CI não substitui o plan na VPS. Liberar shell, instalar chaves/launchers/sudoers,
confirmar host/porta e chave de host, testar SSH real e ativar deploy são etapas
distintas ainda pendentes. O runtime preparado na VPS continua inativo.
