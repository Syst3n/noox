# Instalação reversível do diagnóstico SSH

## Estado confirmado

O proprietário confirmou a instalação V2 e a autenticação local do comando
restrito, UID 500, sudo negado e deploy desativado. Registros históricos e dados
da aplicação foram preservados. A verificação externa pelo CI é uma etapa
separada, descrita ao final; consultar seu resultado no PR.

## Histórico: falha da versão original

O relatório real do proprietário confirmou journal disabled, conta preparada
correspondente, expirada/bloqueada/nologin, grupo privado, sudo negado e home
protegido/vazio. Os quatro arquivos estão ausentes, configuração/digests de
root/nooxdeploy preservados e ssh.service ativo. Os ancestrais permitem
travessia por bits de modo, a privada tem metadados seguros, não há nologin
global e não foram encontradas listas allow/deny de usuários/grupos.
As duas consultas limitadas ao journal não encontraram registros da conta nova;
isso não identifica a etapa nem prova ausência de tentativa de autenticação.

`check-ssh-preauth.js --check` acrescenta um ensaio SEM instalação de produção.
Exige primeiro o rollback confirmado. Verifica hashes dos módulos de política
da fonte preservada f528ce4c e cria somente uma pasta temporária root 0700 em
tools. Nela verifica a primitiva de publicação (write/chmod/fsync/link/unlink),
monta a configuração candidata na posição lexical exata do novo drop-in entre
os Includes existentes e consulta sshd -t/-T. Compara políticas root/legada e
restrições do alvo. Relata etapas e nomes de opções divergentes, nunca valores
da configuração ou stderr bruto. Não executa os programas de diagnóstico.

O ensaio não grava em /etc ou /usr/local, altera conta/journal original, recarrega
serviço, faz login ou abre a privada do cliente. Remove sua pasta temporária e
reconfere o baseline e hashes dos dois journals de preparação/instalação. A
primitiva de filesystem é exercitada só no filesystem de tools, não nos destinos
de produção; isso e as consultas candidatas não reproduzem todas as condições
da tentativa antiga. Uma causa continua sendo hipótese até haver evidência.

O coletor também consulta identificadores sshd/sshd-session e lê no máximo
256 KiB do final de auth.log/auth.log.1, se disponíveis como arquivos regulares,
sem symlinks. Retém apenas eventos do SSH/usermod na mesma janela temporal e
classifica a conta nova/PIDs. Timestamps não interpretáveis são excluídos;
fontes ausentes ficam desconhecidas. Não consulta logs da aplicação nem publica
texto, endereços ou identificadores de processo. Os relatórios continuam públicos.

Quatro testes nativos do ensaio cobrem sucesso com drop-in anterior, políticas
divergentes, syntax error sanitizado, fonte alterada e limpeza/preservação.
Um teste adicional cobre o fallback auth.log com janela temporal e symlink.

O proprietário executou o bootstrap 7bbfc8dd e a fonte preservada f528ce4c.
O plan passou, inclusive o gate do serviço, mas o apply retornou
SSH_INSTALL_FAILED_ROLLED_BACK. Isso informa que o caminho de desativação
terminou, não comprova que a autenticação funcionou. A revisão instalada não
persistiu a causa original: seu callback de auditoria padrão é vazio e o journal
terminal guarda apenas disabled. Não existe diagnóstico retroativo exato da
etapa a partir desse journal. Não apagar/resetar o journal nem repetir apply.

`diagnose-ssh-install.js --check` é uma ferramenta separada, somente leitura e
sem dependências locais. Confere flags de identidade/expiração/shell/grupos/sudo,
home protegido, ausência dos quatro arquivos, configuração e políticas
root/legada contra os digests do journal. A privada dedicada é apenas objeto de
lstat, nunca aberta. Consulta flags da política de acesso e serviço, sem imprimir
regras, nomes de terceiros, configuração completa ou shadow.
Observa também bits de travessia dos ancestrais dos quatro paths, na ordem
command/shell/chave pública/drop-in. Isso não é teste de ACL/noexec e não altera
permissões de diretório. Uma restrição será investigada antes de qualquer ajuste.

Consulta somente journalctl de ssh.service e do identificador usermod numa
janela de 180 segundos antes e 30 depois do mtime do journal terminal, limitada
a 200 registros por consulta. Correlaciona conta nova/PIDs e retorna apenas
contagens e flags de categorias; não retorna mensagens, IPs, fingerprints de
logs, tokens ou comandos. Consulta indisponível fica desconhecida; ausência de
categoria numa janela limitada não exclui a causa. Não consulta logs da aplicação,
faz login, recarrega serviço, altera conta/arquivos ou tenta instalar novamente.

Três testes com fixtures verificam a consulta sem escrita, flags de rollback,
sanitização de logs/config/shadow/privada, logs indisponíveis e privada symlink
não aberta. O resultado da consulta na VPS ainda é necessário para corrigir a
causa específica. A aprovação anterior do CI se refere ao ambiente descartável.

O proprietário executou a pré-verificação da revisão 65233d8e na VPS. Resultado
NOOX_TEST_SSH_AUTHORIZATION_PLAN_READY, conta 500:500 inativa, sudo negado,
fingerprints de host/cliente conferidos e configurationChanges/accountChanges/
applicationDataChanges false. Digest da configuração aprovada:
`7219cbded72222e09cae53e2ecb8f992bdfeef6af51c036ab06d0e8321ae1d19`.
O instalador fixa esse digest e repete a consulta antes de criar sua transação.

## Escopo

`install-ssh-diagnostic.js --plan` consulta a preparação anterior e o serviço
Ubuntu ssh.service; não grava arquivos ou altera a conta. `--apply` instala
somente a autorização de diagnóstico e comprova uma sessão local. Não instala
launcher de deploy, sudoers, runtime ativo, tarefa de CI remoto ou permissões
Docker. Não altera MAIN, dados/env/UID 1000 da aplicação ou a conta antiga.

O login shell novo é `/usr/local/libexec/noox-test-auth-shell`, um programa
restrito que só aceita `-c /usr/local/libexec/noox-test-auth-check`, limpa o
ambiente e chama esse único executável. Não interpreta o texto do cliente.
Assim, a conta nunca recebe /bin/sh como shell geral, inclusive em interrupções.
O forced command e as opções restrict/command da chave permanecem barreiras
adicionais. O único pedido aceito contém um desafio de 32 hex minúsculos.

## Ordem do apply

1. Confere conta expirada/bloqueada/nologin, home vazio, grupo exclusivo, sudo
   negado, chaves públicas, configuração aprovada e ancestrais root protegidos.
   Recusa um programa de login preexistente ou transação parcial/desativada.
2. Exige ssh.service ativo/recarregável, sem drop-ins/Environment adicionais,
   unit padrão com sshd -D e reload por teste de sintaxe/HUP, e SSHD_OPTS vazio
   em /etc/default/ssh. Configuração alternativa exige revisão; não há fallback
   de start/restart/stop. O plan mostra somente o digest público dessa evidência.
3. Sob flock, grava intent durável root 0600 em
   `state/ssh-diagnostic-installation.json`. O journal guarda preparação,
   fingerprints por digest, bytes públicos de chave e inventário dos quatro
   arquivos; nunca chave privada, shadow, token ou configuração SSH completa.
4. Publica command e login shell root 0755, chave pública root 0644 em pasta
   root 0755 e drop-in root 0600. Escrita/fsync precedem link exclusivo no nome
   final, sem sobrescrever arquivo preexistente. Confere inventário, política
   efetiva e digests das configurações de root/nooxdeploy.
5. Grava intenção de reload, executa somente `systemctl reload ssh.service` e
   repete as verificações. A conta ainda está expirada/nologin nesse ponto.
6. Grava enable-intent e muda somente o shell/expiração de nooxdeploy-ci para
   o programa restrito e expiração vazia. A senha continua exatamente !; UID,
   GID, grupos, home e GECOS não mudam. Confere sudo negado novamente.
7. OpenSSH local usa a chave de cliente NOVA já criada pelo bootstrap, por seu
   path root 0600, sem copiá-la ou carregá-la no JavaScript. Confere known_hosts
   público contra o pin independente e conecta apenas a 127.0.0.1:22 com
   HostKeyAlias do TEST, host key estrita, sem agente/senha/proxy/forwarding.
   Exige JSON exato com desafio aleatório correspondente e deployment disabled.
   Só então grava ready. Isso não prova conectividade externa do CI.

O apply ready repetido valida os arquivos/conta e repete o diagnóstico, sem nova
alteração de conta. O código-fonte usado precisa permanecer em pasta privada
versionada na VPS para executar --disable ou inspecionar uma interrupção.

`bootstrap-ssh-diagnostic.sh --plan|--apply|--disable` baixa 11 arquivos do commit
imutável `f528ce4cf821be9c37ead9bfcf7c9de60a4463c8`, confere cada SHA-256 e
preserva a pasta root 0700 `tools/ssh-diagnostic-<commit>` com arquivos 0600.
Em chamadas seguintes reconfere inventário/owner/modos/hashes sem substituir
conteúdo. Recusa fonte alterada, symlink, arquivos extras ou recuperação sem
fonte preservada. Usa gh/perfil privados com ambiente limpo apenas no download;
Node recebe ambiente limpo sem credencial GitHub. O plan do bootstrap só grava
essa ferramenta privada; continua sem alterações na conta/SSH/aplicação.

## Desativação, falhas e interrupção

`--disable` exige o journal próprio e a identidade/GECOS da preparação. Primeiro
restaura expiração em 1970-01-02 e shell nologin somente dessa conta. Depois
verifica bytes, owner, modo e links de todos os arquivos antes de remover
qualquer nome próprio; remove a pasta pública somente se ela não contiver
outros arquivos. Recarrega o SSH após confirmar a política anterior e preserva
o journal terminal disabled. Não depende da privada nem da pública original
continuarem presentes. Não apaga chaves, dados, conta/grupo, staging anterior ou
backups. O diretório libexec criado, se necessário, permanece root protegido.

Falha normal tenta essa desativação automaticamente. Arquivos alterados,
hardlinks desconhecidos, conteúdo parcial ou configuração global divergente
provocam preservação de evidência e mensagem de recuperação; a tentativa de
fechar a conta vem antes da limpeza. Não repetir apply sobre journal parcial ou
disabled e não apagar o journal para contornar a recusa.

SIGKILL/queda pode ocorrer depois de habilitar o diagnóstico e antes de gravar
ready ou devolver a resposta. Nesse caso o diagnóstico pode continuar acessível,
com as três barreiras e sem shell geral/sudo/deploy. Usar --disable da mesma
versão preservada. O administrador conserva seu acesso; como contenção manual
da conta dedicada pode executar `usermod --shell /usr/sbin/nologin --expiredate
1970-01-02 nooxdeploy-ci`, sem remover arquivos ou mexer em outras contas.

## Evidência e limites

20 testes adicionais exercitam plan sem escrita, ordem durável, repetição,
dez falhas por etapa, reload recusado, arquivo desconhecido preservado com conta
fechada, transação/configuração/serviço/paths recusados, shell sem avaliação e
parser de unit/SSHD_OPTS. Não usam a chave definitiva.

Três testes do bootstrap conferem manifesto/fonte, retenção e reuso para os três
modos, corrupção recusada antes de Node, limpeza apenas do temporário e recusa
de fonte modificada sem sobrescrita. Gh/Node são fixtures nesse teste de download.

O teste real em Ubuntu descartável agora usa o MESMO instalador: instala/recarrega
um daemon próprio em loopback, prova sessão local e recusas de comandos, desativa,
força falha de reload e mata um processo instalador com SIGKILL após habilitar a
conta de fixture. Confere que só o diagnóstico funciona nessa interrupção e que
--disable restaura bloqueio. Preserva tabelas globais exceto a conta nova e não
usa VPS/Secrets. Apenas a fixture arquiva journals terminais para testar outra
transação independente; produção não oferece reset automático de journal.

A chamada de reload da fixture sinaliza somente seu daemon. O gate do unit Ubuntu
tem testes de propriedades recusadas e consulta read-only ao systemctl/unit
instalados no runner; o estado ativo é simulado nessa consulta, sem iniciar o
serviço global. Na VPS todos os campos reais ainda precisam passar --plan.
O resultado do CI deve ser conferido separadamente. Login externo pelo CI,
isolamento por Environment/branch, sudo/executor e migração/restauração do TEST
continuam pendentes. Deploy automático segue desativado.


## Sonda rastreada antes de autenticação

O proprietário confirmou que `check-ssh-preauth.js --check` passou publicação
privada, candidato, sintaxe e políticas sem mudança de conta/configuração ou
reload. O baseline continuou preservado; logs limitados não localizaram eventos.
Isso não identifica a causa da instalação anterior. A fonte f528ce4c e o journal
terminal disabled continuam intactos; não reaplicar o instalador nem apagar o journal.

`probe-ssh-preauth-live.js --probe` executa uma transação limitada nos quatro
paths reais de diagnóstico, mantendo a conta expirada, senha bloqueada e shell
nologin durante todo o ensaio. Não chama usermod, não faz login, não abre a chave
privada, não instala sudo e não chama Docker. Confere os onze hashes da fonte
preservada, o baseline aprovado e as políticas das outras contas antes de publicar.
Consulta `ssh -G` sem conexão e com identidades /dev/null para conferir opções.

A sonda grava cada intenção/etapa em `state/ssh-preauth-live-probe.json`, separado
do journal anterior. Publica os quatro arquivos por link exclusivo, valida
sshd -t/-T, executa somente reload de ssh.service e registra imediatamente o
estado e a validação do serviço. Depois remove apenas arquivos próprios
com hashes, modos, dispositivo/inode e links correspondentes; restaura o baseline
e recarrega novamente se houve intenção de reload. Um estado reloading imediato
é hipótese a observar, não causa comprovada; não relaxa o gate do instalador.
A limpeza pode aguardar até três segundos por active, mantendo as demais regras.

Antes de publicar, preserva esta sonda e seu coletor root 0600 em uma pasta
root 0700 `tools/ssh-preauth-probe-<digest>`. O JSON devolve falha original e falha
de limpeza separadas, estados sanitizados, confirmação de baseline e o comando
`--recover` dessa mesma fonte. Não retorna stderr bruto/configuração/shadow/chaves.
Um segundo --probe recusa o registro existente; --recover apenas limpa o próprio
inventário e restaura o baseline. Não habilita conta nem reinicia a instalação.
Manter o terminal administrativo aberto durante o ensaio.

Em SIGKILL a conta continua expirada/nologin. Usar a fonte preservada com
--recover. Arquivo parcial, inode desconhecido, diretório alterado ou interrupção
entre criar um recurso e registrar sua identidade provocam preservação e recusa,
sem apagar recursos cuja propriedade não possa ser comprovada. O registro
anterior disabled e a preparação devem permanecer byte a byte iguais.

Quatro testes novos cobrem sucesso/restauração, falha de reload sem vazamento,
estado transitório e conteúdo desconhecido preservado. A fixture Ubuntu própria
exercita publicação/reload reais com login recusado, SIGKILL e recuperação pela
sonda, preservando os journals e a conta bloqueada. Não usa a VPS ou seus Secrets.


## Falha de reload reproduzida e correção

O proprietário executou a sonda do commit a835563b. Ela publicou os quatro
arquivos, aceitou sintaxe/políticas e executou reload. Imediatamente depois,
ssh.service estava loaded/recarregável com ActiveState=reloading; o gate antigo
exigiu active e retornou SSH_INSTALL_SERVICE_REVIEW_REQUIRED. A limpeza terminou
sem erro, com serviço active, configuração restaurada, conta inalterada e ambos
os journals anteriores preservados. Isso reproduz a recusa de estado transitório;
não comprova que etapas posteriores de autenticação já estejam funcionando.

O módulo atual ssh-system-service.js mantém check() estrito antes do reload.
Após um reload solicitado, settle() permite somente reloading enquanto aguarda
active, com no máximo 50 esperas de 100 ms entre consultas. Cada consulta revalida
unit/defaults, comandos carregados, ausência de drop-ins/Environment e o digest
anterior. Estado failed/inactive/activating/deactivating, alteração estrutural,
digest diferente ou timeout recusam a operação. Não repete reload, start ou restart.

`probe-ssh-preauth-live.js --probe-reload-fixed` usa esse módulo corrigido e exige
a evidência terminal da sonda anterior: fonte pública com packageHash
17284d4884e0dad61a0d81b1c37de36c96905502658791763ee789d55339178a,
recusa imediatamente após reload com reloading e limpeza concluída. Confere que
os hashes do journal disabled original e da preparação continuam correspondendo.
Usa registro novo `state/ssh-preauth-reload-fixed.json` e preserva byte a byte o
registro da sonda anterior. Publicação/validação/limpeza são as mesmas, com conta
sempre expirada/nologin e nenhuma tentativa de autenticação.

Preserva três fontes (sonda, coletor e módulo corrigido) antes das alterações.
A recuperação usa --recover-reload-fixed dessa versão preservada. Não oferece
reset/reaplicação sobre registro parcial ou terminado. O bootstrap legado e sua
fonte f528ce4c continuam imutáveis na VPS e não recebem essa correção; não usar
seu --apply para tentar novamente. Fixtures guardam uma cópia exata do módulo
antigo para testar downloads/recuperações imutáveis e não substituem seus pins.

Treze testes novos do serviço reproduzem reloading→active, timeout, preflight
estrito, cinco estados indevidos e mudanças de unit/defaults/comandos/políticas.
Um teste novo da sonda confere evidência exigida, registro separado, recuperação
e preservação. A fixture Ubuntu amplia o ensaio com daemon próprio, transição
simulada nos metadados reais do unit, login recusado e evidência antiga intacta.
O estado simulado nessa fixture não altera o serviço global do runner.


## Instalação V2 após evidência aprovada

O proprietário confirmou NOOX_TEST_SSH_RELOAD_FIXED_PROBE com failure,
cleanupFailure e recordFailure nulos, baseline-restored e serviço active em todas
as leituras. A conta permaneceu expirada/nologin e nenhuma autenticação ocorreu.
A fonte de recuperação dessa sonda tem packageHash
4663c4e4d063e6eb4022d82a4ea688dd22678ade3c10af4abab714a91c2dd26e.

install-ssh-diagnostic-v2.js exige ambos os registros das sondas, seus pins de
fonte e hashes vinculados ao journal disabled original e à preparação 500:500.
Confere manifesto dos quatro arquivos e o digest anterior do serviço. Antes de
uma transação nova exige baseline restaurado e metadados seguros da chave nova.
Plan continua sem escrita. Apply confere a mesma evidência sob flock e a repete
antes de ready; alteração concorrente provoca rollback.

A nova instalação usa exclusivamente state/ssh-diagnostic-installation-v2.json.
Não apaga, renomeia, reseta ou reutiliza o journal anterior ou as duas sondas.
O core só aceita os dois basenames explícitos, mantendo o default original para
compatibilidade. Cada evento de falha recebe código/etapa sanitizados em
state/ssh-diagnostic-v2-events.json, root 0600, com vínculo aos hashes da evidência.
O registro antecede publicação/reload/alteração de conta. Falha original e falha
da recuperação são eventos separados; falha ao gravar o evento aparece como
recordFailure, sem impedir a tentativa de fechar a conta.

A instalação publica os mesmos quatro arquivos e valida políticas root/legada,
usa a espera corrigida de reload e então muda somente shell/expiração de
nooxdeploy-ci para diagnóstico restrito. Senha !, UID/GID 500, grupo exclusivo,
home e GECOS permanecem. Não instala sudo/executor, shell geral ou deploy.
OpenSSH local usa a chave nova existente sem copiá-la para JavaScript/chat e
exige pin de host e resposta JSON exata com nonce. Só então grava ready.

--disable usa o journal V2 validado e fecha essa conta primeiro. Não depende de
evidência histórica/audit intactos ou da privada para fechar a conta e remover
arquivos próprios. Conteúdo desconhecido é preservado. Falha parcial/disabled
não admite novo apply; não há reset automático. Em SIGKILL pode permanecer
apenas o diagnóstico restrito habilitado; usar --disable da fonte V2 preservada.
Não usar o instalador/bootstrap antigos para administrar a transação V2.

Dez testes V2 exercitam plan, instalação/reuso/desativação, evidência recusada,
service digest diferente, auditoria prévia desconhecida, evento durável sem
vazamento, evidência alterada antes de ready e contenção diante de histórico/audit
corrompidos. A fixture Ubuntu deve conferir sessão real, recusa de shell, journal
separado, preservação dos três históricos e desativação após SIGKILL.


bootstrap-ssh-diagnostic-v2.sh fixa 13 fontes do commit
85fc265e5852bd06057ddc9953554a588cdb2163. Confere SHA-256, owner, modo,
links e inventário e preserva tools/ssh-diagnostic-v2-<commit> root 0700, com
arquivos 0600. Apply executa plan antes de apply; a conferência sob lock continua
obrigatória. A saída informa a fonte e o comando local --disable para recuperação.
Fonte existente é reconferida, nunca sobrescrita. --disable com fonte preservada
não precisa de gh/perfil GitHub; esses recursos são exigidos apenas no download.
Três testes conferem todos os pins, plan antes de apply, modos, fonte retida,
recuperação sem auth e recusa/preservação de conteúdo desconhecido.

O CI 43549049291 aprovou a fonte V2: 356 testes padrão, 24 cenários Docker,
fixtures de conta e SSH Ubuntu, sessão restrita e recuperação após SIGKILL.
O CI do bootstrap deve ser consultado separadamente. O proprietário depois
confirmou V2_READY; esse resultado local não comprova acesso externo do CI.


## Diagnóstico externo pelo CI

O proprietário confirmou NOOX_TEST_SSH_DIAGNOSTIC_V2_READY na VPS, UID 500,
fingerprint do cliente correspondente, diagnóstico local autenticado, sudo
negado, deployment disabled, dados da aplicação inalterados e registros prévios
preservados, sem falha de auditoria. Isso comprova o diagnóstico local; o acesso
externo será registrado separadamente.

noox-ssh-auth-check.yml executa somente em push da branch exata
codex/noox-test-ssh-diagnostic-installer quando workflow/cliente/known_hosts mudam.
Confere repositório/ID/evento/ref/workflow, usa actions fixadas por SHA e somente
contents:read; checkout sem credencial persistida. O Secret já cadastrado é
entregue apenas ao passo do cliente Node. Não há artifacts, cache da chave,
inputs arbitrários ou job de deploy. Concurrency serializa este diagnóstico.

check-ci-ssh-auth.js confere o pin independente do cliente/Variable, bytes e
fingerprint do host, deriva a identidade pública da privada dentro do runner e
faz exatamente uma chamada SSH a test.noox.livesysten.tech:22, nooxdeploy-ci,
com noox-test-auth-check e nonce aleatório de 32 hex. Exige resposta canônica
exata com nonce, UID 500 e deployment disabled. Nenhuma outra string de comando
é enviada; não instala ou recarrega nada na VPS.

A chave fica em pasta temporária 0700/arquivo 0600. O cliente remove o Secret do
ambiente próprio antes dos subprocessos; filhos recebem ambiente limpo. Usa
host key estrita, apenas identidades Ed25519 fixadas, sem agente, senha, proxy,
TTY, forwarding ou socket compartilhado. Respostas/erros nativos são capturados
e limitados, sem logging bruto. Finalmente remove somente sua pasta temporária.
SIGKILL/queda depende da destruição do runner descartável para a limpeza final.
O relatório contém apenas resultado, commit, endpoint e fingerprints públicos;
falhas retornam categoria sanitizada, nunca chave, token ou stderr remoto.

Nove testes com chaves descartáveis e ssh-keygen real cobrem sessão simulada,
nonce/UID/deployment divergentes, saída extra/chaves duplicadas, erro sanitizado,
identidade/host/contexto/temp recusados e limpeza. Não acessam a VPS ou o Secret
real. O resultado do job externo real deve ser consultado separadamente.
