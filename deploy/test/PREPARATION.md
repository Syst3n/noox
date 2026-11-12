# Preparação versionada do runtime — sem ativação

`package-release.js` cria um pacote estrito do runtime com manifesto de SHA-256.
O CI de PR publica `noox-runtime-preparation-<sha>`. O pacote contém somente os
módulos permitidos, commit declarado e tamanhos/hashes; não inclui env, dados,
chaves, scripts exportados da VPS ou código da aplicação/imagem.
São doze módulos, incluindo parser do protocolo e entrada root inativa; o cliente
SSH de CI não integra o pacote root. CLI da entrada continua bloqueado e o
instalador não gera launcher ou regra sudo.

O manifesto detecta alterações e erros de cópia; não é prova criptográfica de
origem. O proprietário deve obter pacote e instalador do commit revisado no GitHub
privado e conferir a versão por canal confiável. Não executar instalador vindo
de fonte desconhecida, artifact de outro repositório ou código copiado de logs.

## Comandos disponíveis, ainda não executados na VPS

A partir de um checkout separado do commit revisado, sem usar o checkout do MAIN:

```sh
node deploy/test/package-release.js NOVO_DIRETORIO_DO_PACOTE COMMIT_SHA
node deploy/test/install-preparation.js --plan NOVO_DIRETORIO_DO_PACOTE COMMIT_SHA
```

O plan valida o pacote/caminhos e imprime a preparação prevista; não grava no
destino. Apply existe para a instalação inicial aprovada, executado como root:

```sh
node deploy/test/install-preparation.js --apply DIRETORIO_DO_PACOTE COMMIT_SHA
```

Não executar apply antes da revisão do pacote/commit e autorização para a VPS.
Esses comandos não ativam SSH/sudo ou deploy; eles não substituem o bootstrap
completo nem a validação da assinatura real descrita em SIGNING.md.

## Efeitos exatos do apply

- Cria, se ausentes, base de deploy root 0755, runtime-releases root 0700,
  state root 0700, control root 0755 e github-runtime-empty root 0700. Este último
  precisa estar vazio para impedir herança de credenciais/configuração gh.
  Se caminhos já existem, valida owner,
  permissões e canonicalização; não corrige permissões existentes automaticamente.
- Sob flock próprio de preparação, grava arquivos root 0600 em diretório novo,
  faz fsync de arquivos/diretórios e renomeia para
  `/opt/noox-test-deploy/runtime-releases/<commit>`.
- Uma versão idêntica é aceita como already-staged; uma diferente no mesmo commit
  ou um path inseguro provoca recusa, sem sobrescrever o conteúdo anterior.
- Não importa/executa JS do pacote e não muda apontador current. Não cria contas,
  serviços, chaves, regras SSH/sudo ou contêineres; não lê env ou dados da aplicação.
  Não remove locks, backups, imagens ou versões anteriores.

O CLI não permite escolher destino/owner via argumento ou env. As opções de
base/owner da função de biblioteca são usadas apenas nos testes de filesystem,
nunca expostas pela CLI root. O runtime/entry points continuam bloqueados; instalar
os arquivos não é autorização para chamá-los como deploy.

## Interrupções e limites

Falha antes do rename pode deixar diretórios de preparação vazios. O finally
remove somente o temporário criado pela execução. SIGKILL/queda de energia podem
preservar um `.preparing-*` privado; nenhuma versão parcial é selecionada/ativada.
Não há limpeza automática de temporários ou versões desconhecidas.

O ensaio usa filesystem temporário com o UID do runner, caminhos injetados somente
na biblioteca, hashes reais e flock real. Cobre plan sem escrita, idempotência,
concorrência, permissões, corrupção, symlink/hardlink, traversal, arquivos extras,
versão já existente e prova de que JS do pacote não é executado. Não é ensaio de
instalação root na VPS; esse continua reservado ao bootstrap autorizado.
