# Pré-verificação da autorização SSH de diagnóstico

O proprietário executou --plan na VPS e recebeu PLAN_READY sem alterações.
[SSH-DIAGNOSTIC-INSTALL.md](SSH-DIAGNOSTIC-INSTALL.md) descreve o instalador
seguinte, limitado ao diagnóstico, com shell restrito e desativação própria.

A chave nova do cliente foi cadastrada pelo proprietário e conferida no CI:
run [43311591247](https://github.com/Syst3n/noox/actions/runs/43311591247), commit
`ff07bfcff74e59a0742775d1e4052eb049b6fa8d`. O fingerprint derivado da privada
no runner correspondeu ao pin independente
`SHA256:FRDGhvxFkpls4LUyzQ4Q82ujDBDm2mgLY4iy4THWY0M`.
Nenhuma conexão à VPS foi feita. Não repetir a geração ou copiar a privada.

## Entrega atual: somente plan

`plan-ssh-authorization.js --plan` é uma consulta root, específica da instalação
confirmada. Não tem opção apply/stage e não instala autorização. Reutiliza a
verificação da conta preparada: nooxdeploy-ci 500:500, grupo isolado, senha
bloqueada, expiração, nologin, home root vazio, ledger/arquivos inativos íntegros
e sudo explicitamente negado. Confere apenas chaves públicas e setup.json contra
os pins independentes de host e cliente; não abre a chave privada do cliente.

Lê a configuração local do SSH sem publicá-la. Exige o Include padrão da pasta
sshd_config.d, arquivos root protegidos e ausência de autorização instalada.
Configurações com Match preexistente ou Includes adicionais são recusadas para
revisão, pois o plano ainda não modela todas as combinações de precedência.
Também recusa AcceptEnv amplo, SetEnv, UsePAM desligado e políticas que impeçam
as restrições propostas. Não corrige a configuração global automaticamente.

O OpenSSH real calcula a configuração efetiva com a política candidata recebida
por stdin. Um pipeline fixo de cat entrega um pipe comum ao sshd; nenhum conteúdo
da configuração vira comando shell. A comparação exige configuração efetiva
idêntica para root e nooxdeploy. A gramática aceita somente configuração global
antes do novo Match User exclusivo, e o bloco termina em Match all. Um segundo
digest recusa mudança da configuração durante a consulta. O relatório contém
somente códigos, fingerprints/digests públicos, paths propostos e estados
inativos; não contém a configuração SSH completa, shadow, token ou chave privada.

O plano não grava arquivos, altera conta/serviço, recarrega SSH, acessa Docker,
conecta à VPS ou toca dados/env da aplicação. Não usa gh nem a sessão
administrativa do bootstrap. Sucesso não autoriza instalação futura sem repetir
a pré-verificação; a configuração pode mudar depois da consulta.

## Política proposta, ainda não instalada

O próximo instalador deverá preparar somente o diagnóstico antes de liberar
qualquer operação de deploy. A proposta desta revisão inclui:

- Conta fixa nooxdeploy-ci; autenticador somente publickey Ed25519 bruto, sem
  senha, teclado interativo, certificados CA ou comandos externos de chaves.
- Chave pública em arquivo root-owned externo à home, com opções restrict e
  command. A legibilidade exigida pelo sshd é testada: diretórios 0755 e arquivo
  público 0644. A privada do cliente permanece em sua pasta root 0700/0600.
- ForceCommand root-owned executável que exige UID/GID/grupo único 500 e aceita
  somente `noox-test-auth-check ` seguido por exatamente 32 caracteres hex
  minúsculos. A resposta JSON devolve esse desafio e deployment disabled.
  Não lê stdin, usa eval, chama sudo/Docker ou interpreta o comando pedido.
- TTY, forwarding TCP/Unix/agent, túnel, X11 e user rc desativados; uma sessão
  por conexão. PermitUserEnvironment deve continuar globalmente no.

Paths propostos: `/usr/local/libexec/noox-test-auth-check`,
`/etc/ssh/noox-test-ci/authorized_keys` e
`/etc/ssh/sshd_config.d/noox-test-deploy-ci.conf`.
O launcher de deploy e o sudoers continuam ausentes. Não há código de instalação,
usermod ou reload no helper de produção desta entrega. A futura liberação de
shell/expiração da conta só pode ocorrer depois de instalar e verificar as duas
barreiras de forced command. A home continua sem chave ou arquivo do usuário.

## Testes e limites

19 testes adicionais exercitam o parser nativo sshd, comparação das políticas,
plan sem escrita nem privada de cliente, pins/metadata/configuração recusados,
ambiente permitido e comandos de diagnóstico/injeção. A troca de id no teste de
shell ocorre somente em cópia de fixture; o script publicado exige 500.

Um job próprio em Ubuntu 24.04 descartável usa chaves e conta de fixture novas,
sem Secrets GitHub ou dados da VPS. Instala a política somente em paths temporários
e inicia daemon próprio em 127.0.0.1 numa porta temporária. Verifica conta
expirada recusada, sessão autenticada após habilitação exclusiva da fixture,
host key estrita, desafio, chave errada/host errado, shell, deploy, sudo,
scp/sftp, TTY e forwarding recusados. Confere sudo negado, estado global/usuários
legados preservados e ausência dos paths reais da VPS. Não deve rodar na VPS.

O teste de fixture modifica shell/expiração somente de sua conta descartável;
isso não é um instalador. O resultado do CI precisa ser conferido separadamente.
A VPS ainda precisa executar --plan para conhecer incompatibilidades locais.
Autenticação real na VPS, instalação/reload reversível, isolamento por GitHub
Environment/branch, executor privilegiado e migração com snapshot/restauração
continuam etapas pendentes. MAIN e deploy automático permanecem preservados.
