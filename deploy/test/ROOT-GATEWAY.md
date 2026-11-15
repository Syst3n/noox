# Gateway restrito do TEST

Estado atual confirmado: runtime 21120c71ecda062e65d2c76334e81c084dc4c308,
versões anteriores preservadas, upgrade sem mudanças de contêiner/dados e nonce
externo aprovado em 43659184507. Consulte GH-STATE-ISOLATION.md para os comandos
administrativos atuais; os comandos das fases anteriores abaixo são históricos.
O resultado de implantação é registrado separadamente pelo workflow de deploy.

O proprietário confirmou a primeira migração do TEST na VPS. Contêiner gerenciado
ativo `0a94edd9a2a8af39f00bc5d580496913545887fc00c8487766d3451f2300a7be`, commit
`4b304eee6e3e07cbff32d34d3347a69bea0f6e13`; legado e original preservados.
O domínio HTTPS TEST respondeu 401 sem autenticação. PR #12 foi atualizado e
marcado pronto para revisão. Isso ainda não comprova implantação automática.

Esta revisão prepara a ativação de uma regra NOVA somente para nooxdeploy-ci
500:500. Não reativa a regra antiga de nooxdeploy/UID 1000. O launcher é root
0700, sem argumentos, Node 22 privado e ambiente limpo; sudo usa NOSETENV e
NOLOG_INPUT. Chamada fora da identidade sudo 500:500 é recusada antes do frame.
SSH aceita apenas o comando literal noox-test-deploy ou o diagnóstico anterior.
Shell, argumentos, scp, tty e encaminhamentos continuam recusados.

O instalador preserva a configuração e o shell atuais do SSH, mudando somente
o helper forced-command já existente para uma ponte auditada. Não há reload
de sshd, mudança de NSS, Docker group ou operação mutável de contêiner/dados.
A cópia original do diagnóstico é conservada; sua resposta antiga descreve
somente aquela operação de diagnóstico, não o estado global do novo gateway.
A nova consulta de prontidão tem campo enabled explícito.

Pacote v2: 17 módulos root 0600 em release privada 0700, com manifesto/hashes,
separado do pacote histórico de preparação. Fonte recebida pelo frame nunca
seleciona executável ou release root. A consulta canônica com nonce confirma
UID root, chamador 500, commit instalado e estado de ativação sem montar runtime
ou implantar imagem. Há lock separado de admissão para limitar stdin a 16 KiB
e 10 segundos; o deploy continua sob o lock global da transação.

O gateway só aceita deploy quando gateway-installation.json está ready e todos
os arquivos de capacidade correspondem aos hashes/modes instalados. A ativação
é reconferida dentro do lock global, evitando um pedido que entre depois de
uma desativação. Instalação grava intent antes de publicar arquivos; a regra
sudo é a última capacidade publicada. Consulta SSH local é verificada com
enabled false antes de marcar ready e repetida com enabled true depois.
Falha tenta desativar e restaurar o diagnóstico; SIGKILL exige --disable com
fonte retida. Desativação marca disabling antes de revogar sudo e restaurar
arquivos. Bytes desconhecidos são preservados e recusados. Não remove releases
anteriores, dados, contêineres, snapshots ou políticas globais.

O executor v2 registra intent antes de criar marker, faz nova verificação de
inatividade depois do download e associa o marker ao ID da transação. Recuperar
prepared com o processo original ainda ativo remove só o próprio bloqueio e
preserva uma live que tenha começado nesse intervalo. Recuperar committed após
marker já liberado não volta a bloquear/reiniciar o candidato. Candidato ativo
sem seu marker é recusado. --recover administrativo root funciona sem token ou
GitHub e não pode ser selecionado pelo sudo sem argumentos.

O cliente de Docker usa config vazia própria para operações locais e config
temporária 0700/0600 somente para pull do digest fixo GHCR. Credencial é o token
temporário do CI com packages:read; não usa sessão administrativa do bootstrap.
Token não entra em argv ou ambiente de contêiner. Uma queda pode deixar o config
root privado até expiração do token; limpeza é somente da própria pasta.
GitHub metadata continua usando token explícito, config vazia e dois GETs.

Os testes desta revisão incluem falhas, SIGKILL, corrida de início de live,
commit já liberado, pacote, registro privado, entrada root e limpeza de token.
Uma fixture Ubuntu separada testa SSH/sudo reais, inclusive NOLOG_INPUT com
log_input configurado para o usuário, restauração do diagnóstico e recusa de
shell/Docker/argumentos. Nenhuma chave ou VPS Secret é usada nesses testes.
Preflight da implantação atual é seam na fixture. A instalação real foi
confirmada pelo proprietário com NOOX_TEST_GATEWAY_INSTALLED, sem mudanças
de dados/contêiner. A consulta externa passou; o primeiro deploy ainda será
verificado após integração na branch test.

A integração futura usa workflow on:push separado na branch test, que aguarda
o workflow de build concluir com sucesso. Não altera MAIN nem aceita run ainda
em andamento. A política de retenção permanece consultiva; exclusão de backups
nunca é implicitamente ativada por instalar este gateway.

## Cliente e workflow preparados

`noox-deploy-test.yml` usa on:push/test com os mesmos filtros do build, token
temporário contents/actions/packages read e concorrência sem cancelamento de
deploy em curso. `ci-build-record.js` aguarda até 10 minutos pelo run de build
do mesmo SHA em completed/success, ignora SHA superado e recusa run ambíguo.
Confere digest/tamanho do ZIP, inventário exato dos três arquivos públicos,
limites e assinatura contra o pin independente antes da etapa que recebe a
chave SSH. Não extrai caminhos do ZIP no filesystem.

`deploy-from-ci.js` valida contexto exato de workflow/ref/repositório, pin de
host e identidade privada do cliente, consulta prontidão com nonce/commit do
runtime e envia um único frame. Token não fica em argv/env do SSH ou artifact;
chave temporária é removida no finally. Resposta não comprovada nunca gera retry
automático. Reexecução da mesma imagem saudável é idempotente no servidor e
preserva uma live em andamento. Uma imagem diferente ainda exige inatividade.

O pin do runtime no cliente aponta para o commit imutável de fonte
879fd7f86d3524dca13c0701fcda3f057ba73720. O bootstrap confere os hashes dos
23 arquivos antes de executar o instalador e conserva a fonte para --disable
sem GitHub. Instalação na VPS e consulta externa foram comprovadas. O run
[43644692646](https://github.com/Syst3n/noox/actions/runs/43644692646) confirmou
NOOX_TEST_CI_ROOT_GATEWAY_VERIFIED sem deploy. Integração e primeiro deploy
na branch test serão verificados a seguir. Os entry points históricos continuam fechados.

A nova aplicação mantém interface de guard v1 e passa a esperar todas as
mutações em curso terminarem antes de drainReady. Intenção de transmissão já
existente aguarda o marker e volta a iniciar após liberação; teste HTTP com
ferramentas de mídia falsas comprova a retomada sem tráfego Twitch.

## Validação nativa do sudo

A fixture de Ubuntu comprovou SSH UID500 -> sudo exato -> nonce UID0 e
NOLOG_INPUT mesmo com log_input habilitado. O binário e a fonte copiados do
runner são explicitamente selados como root-owned, como na VPS. Sintaxe sudoers
é validada com arquivo explícito e propriedade/escrita são verificadas à parte;
isso preserva modos seguros já existentes sem normalizar políticas globais.

## Comandos administrativos conservados na VPS

Executar como root somente para diagnóstico/recuperação da própria transação.
Não apagar marker ou journal manualmente para contornar uma recusa de live.

Desativar o gateway e restaurar o diagnóstico SSH:

```sh
/opt/noox-test-deploy/tools/node-v22.23.5-linux-x64/bin/node /opt/noox-test-deploy/tools/gateway-installer-879fd7f86d3524dca13c0701fcda3f057ba73720/install-gateway.js --disable 879fd7f86d3524dca13c0701fcda3f057ba73720
```

Reconciliar transação do executor sem token ou rede GitHub:

```sh
/opt/noox-test-deploy/tools/node-v22.23.5-linux-x64/bin/node /opt/noox-test-deploy/runtime-releases/879fd7f86d3524dca13c0701fcda3f057ba73720/runtime/root-gateway.js --recover
```

Esses comandos não integram o fluxo cotidiano de publicação. Uma atualização
de código do executor root exige outro pacote/instalador revisado; o frame do
CI nunca atualiza o próprio runtime privilegiado.

## Compatibilidade do token temporário do GitHub

A primeira tentativa após o merge de #13 foi recusada pelo cliente antes do SSH:
CI_BUILD_TOKEN_REJECTED. O token real tem 377 caracteres e usa pontuação de
base64url/JWT; o contrato histórico limitava a 255 alfanuméricos/underscore.
O valor nunca foi impresso. O diagnóstico publicou somente tamanho/classes e
comprovou acesso read-only ao repositório. A validação corrigida também passou
com o token real no CI.

O runtime anterior 879fd7f está confirmado na VPS. O alvo de compatibilidade é
39d57b4c147bbaeee4b96150343657cda80440f8, com validador opaco limitado a 2048
caracteres, sem espaços/controles. Assinatura, run/HEAD e frame de 16KiB continuam
obrigatórios. Não é uma autenticação baseada no formato do token: GitHub verifica
a credencial e o root verifica a imagem/CI separadamente.

A atualização owner-only conserva a fonte anterior de 23 arquivos e a release,
registra intent e a evidência pronta, desativa o gateway anterior, arquiva o
registro desativado e instala a nova release. Reexecução reconcilia interrupções;
não troca o contêiner nem grava dados. O lockfile de admissão existente é
validado e preservado. Instalação na VPS e nova consulta externa ainda pendentes.
Após atualizar, usar os comandos da nova fonte, em vez do desativador histórico:

```sh
/opt/noox-test-deploy/tools/node-v22.23.5-linux-x64/bin/node /opt/noox-test-deploy/tools/gateway-upgrade-39d57b4c147bbaeee4b96150343657cda80440f8/upgrade-gateway.js --disable 39d57b4c147bbaeee4b96150343657cda80440f8
/opt/noox-test-deploy/tools/node-v22.23.5-linux-x64/bin/node /opt/noox-test-deploy/runtime-releases/39d57b4c147bbaeee4b96150343657cda80440f8/runtime/root-gateway.js --recover
```
