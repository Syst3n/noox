# Ensaio da imagem assinada antes da primeira troca do TEST

O proprietário confirmou `NOOX_TEST_SNAPSHOT_RESTORE_VERIFIED` na VPS: snapshot
`ecc4d08887bd0201282f021737490246`, 4 arquivos/2 diretórios, 4699 bytes, manifesto
`d1d4113cd2a329e4a938ed47b4eaf0d1d4f09d00cfdd062a751ce718aa725124`.
Origem estável, cópias conferidas, contêineres preservados e nenhuma escrita nos
dados ativos. Isso ainda não comprova a imagem nova funcionando nessa VPS.

O HEAD atual de test é `4b304eee6e3e07cbff32d34d3347a69bea0f6e13`, run de build
`43266860551`, tentativa 1, sucesso; deploy-test foi ignorado. Imagem assinada:
`ghcr.io/syst3n/noox-test@sha256:efcf373bd7cc9dab33762d8e423182007b5359355fcd501e4386e2a372a97a2b`.
O artifact `13965983518` contém recibo, assinatura e pública, ZIP SHA-256
`b81a594afcc98b1c4d643f086ff44aee04865ff616647c1570c44b4168df67d9`.
A assinatura foi conferida contra o fingerprint independente do proprietário
`587cffc8c9bcd05a68789b825f2bcddfe8694c72ee4f97ca65423e191eef973c`.
`rehearsal-image.json` conserva somente recibo e assinatura públicos desse artifact.
Não contém chave privada ou credencial.

`rehearse-test-image.js --plan` repete o check do TEST e confere recibo completo
do snapshot, origem e as duas cópias por Python. Usa a confiança pública local,
verifica assinatura Ed25519 e consulta HEAD/run atuais no GitHub. Divergência
impede o ensaio. Os IDs anteriores e o hash informado pelo proprietário são fixos.

`--apply` faz essas mesmas conferências e baixa somente o digest assinado.
É uma operação supervisionada com o perfil de bootstrap privado já autorizado;
não é a autenticação do futuro executor. O GHCR privado requer `read:packages`.
Se essa permissão não estiver presente no OAuth do gh, o helper chama `gh auth
refresh --hostname github.com --scopes read:packages` interativamente, no terminal
do proprietário, com navegador em modo de imprimir link. A autorização deve ser
concluída pelo proprietário na tela do GitHub. Não enviar código/token ao chat.
O script recusa cabeçalho de escopos ausente em vez de adivinhar permissões.

Token vai do stdout privado do gh ao stdin do Docker login, nunca para argv ou
logs. Docker usa configuração temporária root 0700 própria; credenciais dessa
configuração são removidas logo após o pull, antes de iniciar a aplicação.
Confere digest local, plataforma linux/amd64 e revisão OCI exata.

O ensaio usa um contêiner temporário `noox-test-image-check-<32 hex>` com usuário
1000:1000, init, 512 MiB, pids 128, capabilities removidas e no-new-privileges.
Não publica portas e usa network none, filesystem somente leitura e bind
somente leitura do snapshot. Não monta os dados ativos. Um control próprio tem
marker de bloqueio, separado do control do TEST. O probe inicia o servidor e
confere HTTP anônimo 401/autenticado 200, leitura dos vídeos, modo persistido,
controle de reprodução no painel, guard ativo e POSTs de start/modo recusados
com 503. Não retorna nomes dos vídeos, status bruto, env, logs ou stream key.

O probe encerra seu próprio processo em até 25 s e o Docker usa `--rm` e restart
no. Assim o contêiner do ensaio também termina após queda do controlador; não
há daemon novo ou executor persistente. Um SIGKILL do controlador pode deixar
a pasta temporária root 0700 no disco, inclusive credencial se ocorrer durante
o pull; não há limpeza global ou remoção automática de pastas desconhecidas.
O token já pertence ao perfil privado de bootstrap, que permanece na VPS.

Após o ensaio, o script reconfere atividade, os IDs do TEST, a origem e as cópias.
Sucesso imprime `NOOX_TEST_SIGNED_IMAGE_REHEARSED`. Imagem fica disponível no
cache local para a troca posterior. TEST, backup original, SSH/sudo, dados ativos,
MAIN e porta 3000 são preservados; implantação automática continua desabilitada.
O ensaio não testa escrita nos dados nem equivale à troca supervisionada: esta
continua exigindo verificação atual de atividade e procedimento de recuperação.

## Fonte fixada

`bootstrap-image-rehearsal.sh --apply` confere os hashes dos 11 arquivos do commit
`b2d8dfa06f46c3fa056721f3df5e2ad2663ce235`, retém a fonte privada em
`tools/image-rehearsal-<commit>` e executa plan antes de apply. Usa Node 22 privado
e Python 3 já disponíveis; não instala pacotes. Código retido divergente é
preservado e rejeitado. Reutilizar a fonte não dispensa o perfil de bootstrap:
a assinatura e o HEAD/run são conferidos de novo a cada execução.

## Resultado do proprietário

O proprietário confirmou NOOX_TEST_SIGNED_IMAGE_REHEARSED para a imagem acima,
snapshot e hash fixados: 401/200, guardVerified/playbackControlVerified/sourceStable
true, liveDataWrites/testContainerChanges false e deployment disabled. A nova
permissão de leitura do registro foi autorizada pelo fluxo do GitHub no terminal.
[INITIAL-MIGRATION.md](INITIAL-MIGRATION.md) prepara a primeira troca supervisionada.
