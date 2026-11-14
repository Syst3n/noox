# Cópia privada e prova de restauração do TEST

O check do proprietário confirmou TEST rodando, sem live/desired/upload/FFmpeg,
dados separados UID/GID 1000 modo 0700 e espaço para duas cópias. O contêiner
legado ainda precisa de migração inicial antes de aceitar o executor preparado.

`snapshot-test-data.js --plan` repete o check e calcula o inventário privado dos
dados. `--apply` usa o mesmo lock do runtime, exige os IDs exatos do TEST e do
backup original confirmados pelo proprietário, repete a verificação de atividade
após copiar e só registra sucesso com hashes e metadados conferidos novamente.
Não exige o cliente de metadados do futuro executor para fazer esta cópia.

Cada execução cria uma pasta nova root:root 0700 em
`/opt/noox-test-deploy/data-snapshots/<32 hex>`, contendo:

- `snapshot/`: cópia dos dados do TEST;
- `restore-check/`: restauração da cópia em outro diretório privado;
- `manifest.json` e `receipt.json`: manifesto e recibo root 0600.

O worker Python 3 usa descritores de diretório e `O_NOFOLLOW`; recusa links,
arquivos especiais, bits especiais, árvores acima de 1 GiB/10.000 entradas e
metadados excessivos. Compara bytes SHA-256, UID/GID, modos, mtime em nanossegundos
e xattrs suportados entre origem, cópia e restauração. A verificação da origem
também compara inode/device/ctime para detectar trocas e alterações concorrentes.
Somente xattrs `user.*` e ACL POSIX são aceitos. Não promete preservar atime;
ler arquivos pode atualizá-lo. Não imprime nomes ou conteúdo dos dados.

É uma cópia conferida de dados estáveis, não um snapshot atômico de filesystem:
o serviço continua rodando e não é pausado. Alteração detectada ou início de
atividade impede recibo completo. Uma migração posterior precisa repetir a
verificação de atividade e conferir a origem contra o manifesto; não pode usar
este recibo como autorização permanente para parar ou substituir o TEST.

Falha mantém as cópias parciais e registra `failed` quando possível. SIGKILL deixa
o recibo durável `in-progress`; isso nunca vale como restauração comprovada.
Não há limpeza automática, sobrescrita de backup anterior ou restauração sobre
os dados ativos. Os dois contêineres existentes são preservados.

Dados e manifesto podem conter credenciais e permanecem apenas na VPS. Não
enviar backup, manifesto ou conteúdo de arquivos para GitHub/chat/artifacts.
O resultado público contém somente contagens, hash e caminho privado da cópia.

Esta etapa não instala executor, sudo, SSH ou imagem e não altera MAIN, porta
3000 ou `/opt/noox/data`. A implantação automática continua desabilitada.
Os testes usam dados descartáveis e cobrem restauração, metadados, concorrência,
SIGKILL e preservação de recibo desconhecido. Uma fixture Ubuntu como root também
confere UID/GID 1000 e nega leitura das cópias ao UID da aplicação.

## Execução pelo proprietário

`bootstrap-test-snapshot.sh --apply` baixa quatro arquivos do commit fixo
`11ecd9e487f65fad14001100dbced3af69c28d3d`, confere SHA-256 e preserva a fonte
em `tools/test-snapshot-<commit>` root 0700, arquivos 0600. Usa o Node 22 privado
já instalado e `/usr/bin/python3` isolado; não instala pacotes ou altera o Node
do sistema. Executa plan antes de apply, limpando tokens/opções herdados do
ambiente. Fonte retida diferente é preservada e rejeitada, nunca sobrescrita.

O resultado esperado é `NOOX_TEST_SNAPSHOT_RESTORE_VERIFIED` com recibo completo.
Somente esse resumo deve ser compartilhado. O recibo comprova esta cópia e esta
verificação, sem habilitar deploy ou selecionar versão ativa do runtime.

## Resultado na VPS

O proprietário confirmou o resultado esperado para snapshot
`ecc4d08887bd0201282f021737490246`, 4 arquivos, 2 diretórios e 4699 bytes;
manifesto `d1d4113cd2a329e4a938ed47b4eaf0d1d4f09d00cfdd062a751ce718aa725124`.
restoreVerified/sourceStable foram true, com contêineres preservados, sem escrita
nos dados ativos ou mudança de conta. [IMAGE-REHEARSAL.md](IMAGE-REHEARSAL.md)
prepara o ensaio da imagem assinada usando esse backup em somente leitura.
