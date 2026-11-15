# Implantação exclusiva do TEST

O TEST usa imagem por digest imutável, assinatura Ed25519 fixada na VPS e
executor root versionado. A migração inicial e o acesso restrito foram
confirmados. O runtime atual é `21120c71ecda062e65d2c76334e81c084dc4c308`,
instalado pelo proprietário, com versão anterior preservada. O CI confirmou
UID root/chamador 500 e esse pin por nonce:
[verificação externa](https://github.com/Syst3n/noox/actions/runs/43659184507).

As correções de token e estado automático do gh estão registradas em
[TOKEN-COMPATIBILITY.md](TOKEN-COMPATIBILITY.md) e
[GH-STATE-ISOLATION.md](GH-STATE-ISOLATION.md). O resultado de cada implantação
é registrado no workflow [NOOX TEST - Deploy completed signed build](https://github.com/Syst3n/noox/actions/workflows/noox-deploy-test.yml).
Nonce comprova acesso/runtime; a implantação exige o resultado próprio do
workflow de deploy. MAIN não faz parte deste fluxo.

## Fluxo cotidiano

1. Uma alteração em `test` executa `.github/workflows/noox-test.yml`.
2. Testes aprovados permitem publicar a imagem e seu recibo assinado.
3. O workflow separado `noox-deploy-test.yml` aguarda o build concluir, valida
   artifact/assinatura e consulta o gateway instalado com nonce e pin de versão.
4. O servidor valida assinatura, HEAD atual e execução de CI independentemente.
5. Uma imagem diferente só é aplicada com o TEST inativo. Live, intenção de
   live, upload ou estado desconhecido recusam a transação antes da troca.
6. O anterior fica preservado para rollback; falha tenta restaurá-lo. Repetir
   a mesma imagem saudável não reinicia o contêiner e pode ocorrer durante live.

Nenhuma senha/token fica em argv ou nos artifacts. A chave de CI está em
`NOOX_TEST_CI_SSH_PRIVATE_KEY`; o fingerprint público está na variável
`NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT`. Não copiar credenciais para comandos ou
logs. O runtime usa token temporário do job com contents/actions/packages read,
separado da autenticação administrativa usada no bootstrap.

## Operação e recuperação

- [ROOT-GATEWAY.md](ROOT-GATEWAY.md): instalação, protocolo, isolamento e
  evidências; pin do host e pin do cliente permanecem independentes.
- [INITIAL-MIGRATION.md](INITIAL-MIGRATION.md): primeira adoção do TEST,
  preservação do legado e recuperação da migração inicial.
- [TEST-SNAPSHOT.md](TEST-SNAPSHOT.md): snapshot privado e restauração comprovada.
- [IMAGE-REHEARSAL.md](IMAGE-REHEARSAL.md): ensaio da imagem assinada antes da adoção.
- [SIGNING.md](SIGNING.md): assinatura dedicada e confiança fixada na VPS.
- [tests/TRANSACTIONS.md](tests/TRANSACTIONS.md): ensaios Docker e limites.

O comando SSH aceito é somente `noox-test-deploy` ou o diagnóstico legado
limitado. O launcher sudo não aceita argumentos; shell, scp, tty, forwarding,
Docker group e a regra antiga de nooxdeploy/UID1000 continuam recusados.
Os entry points históricos `executor.js`, `root-entry.js`, `send-request.js`
e `ssh-command.sh` permanecem fechados como CLI. A conexão ativa é somente o
launcher novo para `root-gateway.js`/`runtime-v2.js`/`executor-v2.js` instalados.

Se uma execução terminar sem resultado comprovado, não repeti-la para forçar
uma troca. O journal e o marker associam a recuperação à transação. O comando
administrativo root fixo está documentado em ROOT-GATEWAY.md; ele não exige
GitHub/token e não pode ser solicitado por argumentos do sudo remoto.

## Backups e limites

A automação conserva o anterior em `noox-v2-preview-rollback`; um rollback
mais antigo parado é arquivado por ID. O contêiner legado, o backup original
e o snapshot privado continuam preservados. Não existe remove/prune no executor.
Retenção além dos dois históricos mais recentes é somente consultiva: exclusão
exige proposta verificada e aprovação explícita do proprietário. Espaço deve
ser acompanhado enquanto não houver coleta aprovada. Não considerar a política
de exclusão automática implementada.

Dados são compartilhados entre versões TEST. Rollback do contêiner não desfaz
mudanças de esquema: qualquer migração futura de dados exige snapshot e teste
de compatibilidade/restauração antes de publicar a aplicação.

## Validação

Node 22 ou superior, na raiz do repositório:

```sh
npm install --prefix noox-docker --ignore-scripts --package-lock=false --no-audit --no-fund
node --test deploy/test/tests/*.test.js
node --check noox-docker/server.js
```

O CI também usa Docker isolado e fixtures Ubuntu descartáveis para testar
rollback, SIGKILL, retomada sem interromper processo ativo, SSH/sudo reais,
NOLOG_INPUT e desativação. As fixtures usam somente chaves e dados descartáveis.
O ensaio da cadeia de privilégios não substitui a validação de cada deploy real.
Documentos anteriores de auditoria/preparação registram fases históricas;
consulte este arquivo e ROOT-GATEWAY.md para o estado atual.
