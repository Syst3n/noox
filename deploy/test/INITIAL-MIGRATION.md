# Primeira troca supervisionada do TEST

O proprietário confirmou na VPS `NOOX_TEST_SIGNED_IMAGE_REHEARSED`: commit
`4b304eee6e3e07cbff32d34d3347a69bea0f6e13`, imagem
`ghcr.io/syst3n/noox-test@sha256:efcf373bd7cc9dab33762d8e423182007b5359355fcd501e4386e2a372a97a2b`.
HTTP 401/200, guard e controle de reprodução conferidos, origem estável, sem
escrita nos dados ativos nem mudança no TEST. O proprietário também concluiu
a autorização OAuth read:packages no perfil de bootstrap. Não repetir geração
de chave ou autenticação para esta troca; ela usa a imagem já baixada, sem pull.

Esta é uma operação root manual em janela coordenada, com TEST sem live/upload
e sem uso concorrente do painel durante a execução. A versão antiga ainda não
tem o marker montado; as verificações de inatividade são observações e não
bloqueiam uma solicitação concorrente à versão antiga. Não executar durante uso
do TEST. A troca exige breve indisponibilidade desse ambiente. Produção não é
endereçada pela ferramenta.

## Aplicação

`initial-migration-adapter.js --plan` confere novamente assinatura e HEAD/run,
recibo do snapshot, origem e cópias, conta isolada/sudo negado, nomes/IDs,
isolamento do legado e imagem local linux/amd64/revisão/digest. Compara credenciais
do env privado com as do contêiner antigo sem publicá-las; opções Node/env
adicionais são recusadas. Verifica original e ausência de transação do executor.
Não altera contêineres ou marker. O perfil administrativo é usado somente para
as duas consultas de metadados supervisionadas; nenhuma credencial do gh é enviada
ao Docker ou instalada no futuro runtime.

`--apply` faz essas mesmas conferências, usa flock compartilhado com o runtime e
registra journal root 0600 durável em `state/initial-migration.json`. Cria marker
root 0644 com ID da transação e contêiner novo ainda parado, com nome próprio
`noox-v2-preview-failed-<32 hex>`. Isso permite descobrir um create que terminou
antes do ID chegar ao journal e evita parar o legado se a criação falhar.

Antes da primeira parada, grava stop-intent, reconfere origem e consulta por ID
o estado autenticado, desired persistido e FFmpeg do legado. Campo desconhecido
ou atividade impedem a parada. Não usa pause. Após parar, reconfere a origem,
preserva o mesmo ID antigo como `noox-v2-preview-previous`, renomeia o candidato
para `noox-v2-preview` e inicia somente o candidato. O original
`noox-v2-preview-backup` permanece intocado e é conferido por ID.

O novo TEST usa UID/GID 1000:1000, init, memória 512 MiB/pids 128, capabilities
removidas, no-new-privileges, porta 127.0.0.1:3001:3000, dados existentes e control
root somente leitura. As labels o identificam como TEST gerenciado. Durante a
verificação o marker bloqueia novas mutações e inícios; health confere 401/200,
guard, inatividade, persistência e leitura dos vídeos. A origem é novamente
comparada ao manifesto antes do commit.

O journal recebe committed antes de remover o marker e complete depois. Sucesso
retorna `NOOX_TEST_INITIAL_MIGRATED`; o painel volta a aceitar uso normal em
test.noox.livesysten.tech. Depois da liberação, dados e atividade podem mudar;
recuperar uma transação já committed não para ou reinicia esse candidato.

## Recuperação

`--recover` usa somente journal validado, Docker local, fonte retida e snapshot;
não precisa do perfil gh ou de rede. Não é um comando SSH/sudo liberado.
Reconciliam-se IDs, labels, imagem, nomes e fingerprint imutável do legado antes
das ações. Antes do commit, candidato parado/ocioso é preservado com nome failed;
legado é renomeado de volta e reiniciado com o mesmo ID se os dados ainda
correspondem ao snapshot. Falha normal tenta esse rollback automaticamente.

Não há exclusão de contêineres, restauração sobre dados ativos, chown dos dados
ou limpeza de históricos. Candidato com indício de FFmpeg/desired persistido,
marker estrangeiro, conflito de identidade, dados alterados antes do reinício
ou falha na recuperação exigem revisão: marker/journal são mantidos quando
possível. Não reiniciar versão antiga de dados alterados nem sobrescrevê-los
automaticamente. Um aborto anterior à parada deixa o legado que já estava
rodando intacto, mesmo se ele passou a ter atividade nesse intervalo.

SIGKILL/queda do controlador pode deixar o TEST indisponível até o proprietário
executar --recover. O bootstrap imprime o comando de recuperação e preserva a
fonte root 0700; não apaga journal após sucesso/rollback. Uma transação encerrada
não é silenciosamente reutilizada para uma segunda migração. A recuperação não
desfaz uma troca já committed. Marker de outra operação nunca é removido.

O executor automático, job de deploy, SSH de implantação e regra sudo continuam
desabilitados. MAIN, porta 3000, `/opt/noox/data`, conta antiga, backup original e
os snapshots privados são preservados. Nenhum comando genérico de shell,
Docker remoto, prune ou compose faz parte desta ferramenta.

## Validação e limites dos ensaios

Testes de disco/flock cobrem fases duráveis, falhas e SIGKILL em nove janelas,
atividade antes da parada, rollback que falha e retoma, journal desconhecido e
identidade/configuração do legado. A suíte Docker adicional exercita o mesmo
adaptador com legado realmente sem labels de gerenciamento/marker/init, create/stop/rename/start,
HTTP 500, flags reais de atividade, SIGKILL e preservação de marker estrangeiro.
Nomes, dados e imagens são descartáveis; a rede física dos ensaios é none.
Traduções de nomes/mounts/referências de imagem são explícitas somente na fixture;
GitHub e prova do snapshot são seams, com assinatura Ed25519 real descartável.
A prova Python/root dos dados e o ensaio GHCR na VPS são evidências separadas.
Não se declara teste de queda de energia ou garantia contra uso concorrente do
legado; a janela manual continua necessária.

## Fonte fixada e comando de recuperação

`bootstrap-initial-migration.sh --apply` confere 14 arquivos do commit
`98a00ecac709fb2bfc0adc1d0e2cb05fa565f73c`, mantém a fonte privada em
`tools/initial-migration-<commit>`, imprime o comando root de recuperação e
executa plan antes de apply. Não altera o Node do sistema ou instala pacotes.

Para recuperar usando a fonte retida e conferida:

```sh
/opt/noox-test-deploy/tools/node-v22.23.5-linux-x64/bin/node \
  /opt/noox-test-deploy/tools/initial-migration-98a00ecac709fb2bfc0adc1d0e2cb05fa565f73c/initial-migration-adapter.js --recover
```

O bootstrap também aceita --recover, sem baixar código se a fonte não existir;
assim não depende do GitHub para recuperar uma instalação já iniciada. Código
retido diferente é preservado e recusado, nunca sobrescrito.
