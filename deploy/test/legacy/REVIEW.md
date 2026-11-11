# Revisão do código exportado da VPS

Fonte: arquivo de texto e imagem fornecidos pelo proprietário nesta conversa.
Não houve acesso direto à VPS nem execução dos scripts. As cópias completas permanecem apenas no ambiente local de auditoria e não
foram incluídas no repositório. Não executar os arquivos recebidos. A análise não confirma que o conteúdo permaneça igual na VPS.

O v2 foi normalizado somente removendo o prompt do terminal, convertendo CRLF
para LF e acrescentando newline final. SHA-256 do upload original:
`5cf8ccca2bc49c4be649c1dbb229f22c669310bd53e7ad900538766dad343ec5`.
SHA-256 da cópia v2 normalizada:
`aad6f060ab1385a1c1b7351aaf4c77c14d917cc1aadb2a07ac639e0b26dc20ed`.
O wrapper é transcrição das duas linhas visíveis na imagem; não é exportação
binária e não comprova permissões, proprietário, symlinks ou sudoers.
Nenhuma chave ou credencial foi incluída nas referências recebidas.

## Cadeia de código confirmada

O wrapper chama `/usr/local/sbin/noox-deploy-test-root` via sudo. O executor root
recebido não chama o v2 e não possui bloqueio de preparação. Ele faz fetch do HEAD
de test, build local e substituição do TEST. O v2 é um caminho separado, bloqueado
por `NOOX_TEST_V2_EM_PREPARACAO`, e declara funções sem chamar deploy/recovery no
fluxo superior. Seu lock é aberto antes do bloqueio final se receber SHA válido.

A consulta sudo enviada diz que nooxdeploy não está autorizado a executar sudo.
Isso bloqueia o salto do wrapper na política reportada. Não executar os scripts
para testar esse bloqueio. Forced command, authorized_keys, ACLs, symlinks e
outros acessos privilegiados ainda não foram inspecionados. `sudo -n` só impede
prompt interativo; não restringe permissões por si só. O wrapper não encaminha
`$@` nem interpreta `SSH_ORIGINAL_COMMAND`, e o root usa diretamente a branch.

## Metadados reportados pelo proprietário

| Item | Resultado enviado |
| --- | --- |
| Dados do TEST ativo | `/opt/noox-v2-test/data -> /app/data` |
| Usuário host nooxdeploy | UID/GID 1000, apenas grupo 1000 |
| Usuário node no TEST | UID/GID 1000, apenas grupo 1000 |
| Wrapper | root:root 0755 |
| Executores root e v2 | root:root 0700 |
| Bases deploy e TEST | root:root 0755 |
| Env TEST | root:root 0600; conteúdo não solicitado |
| Diretório de dados | nooxdeploy:nooxdeploy 0700 |
| Contêiner TEST | running; User=node; Init=<nil>; 536870912 bytes; pids 128 |
| Sudo de nooxdeploy | negado |

São evidências fornecidas pelo proprietário, não observações diretas do Codex.
O instante atual pode mudar. Não há evidência de comprometimento ou leitura
indevida de dados. O UID compartilhado representa falta de separação Unix entre
as funções; modo 0700 e sudo negado não retiram acesso como dono dos arquivos.

## Pendências que impedem ativação

| Prioridade | Achado | Tratamento |
| --- | --- | --- |
| P0 | Root não verifica live/FFmpeg/drain antes de remover o TEST por nome | Não executar o legado; novo protocolo exige marker persistente e drain confirmado |
| P0 | Root usa `/opt/noox-test-deploy/data`, diferente do mount ativo e do v2 | Preservar a origem ativa; não copiar/mesclar/mover dados |
| P0 | Root, v2 e novo runtime usam locks distintos | Não executar caminhos concorrentes; bootstrap mantém os legados desabilitados |
| P0 | Primeiro start do root pode falhar após remover o anterior, sem rollback nesse caminho | Nova transação preserva contêiner e journal; testar recuperação integral antes de ativar |
| P0 | Root não tem journal; v2 não chama recovery e retorna erro se candidato existente estiver unhealthy | Nova reconciliação por fases/IDs; ensaio completo com Docker ainda pendente |
| P0 | Root e funções de rollback do v2 removem por nome, sem validar identidade/configuração/inatividade do alvo | Novo adaptador valida configuração e preserva candidato falho |
| P0 | Deploy e aplicação compartilham UID/GID 1000 | Nova conta proposta `nooxdeploy-ci`, sem alterar UID/GID da aplicação nem dos dados |
| P1 | Root faz build local do HEAD/tag latest; v2 faz pull de tag SHA mutável | Digest imutável e atestação vinculada ao run; comprovação real ainda pendente |
| P1 | Health do root só exige 401 na raiz e curl não tem timeout explícito | Exigir API autenticada, esquema, persistência, inatividade e prazo limitado |
| P1 | Root tenta rollback por tag só após falha de health, sem health posterior | Comprovar recuperação; tag/imagem preservada não equivalem a rollback comprovado |
| P1 | V2 tem dois caminhos de rollback e funções de archive/list sem chamada pelo deploy | Não tratar retenção como implementada; manter exclusão desabilitada |
| P1 | Arquivamento legado filtra nomes/ID sintático, sem provar estado parado ou propriedade | Não adotar, renomear ou excluir backups antigos automaticamente |
| P1 | Caminhos/env não têm validação suficiente de propriedade/canonicalização no legado | Preflight root-owned estrito no novo runtime; conferir na instalação |

O root tem proteções de execução do contêiner (loopback 3001, memória/pids,
no-new-privileges e cap-drop), mas elas não corrigem as falhas de transação.
Não há comando explícito para reiniciar MAIN no código recebido; não se infere
isolamento total de recursos. O fetch altera refs em `/opt/noox/source`, cujo
compartilhamento não foi verificado; o build local disputa recursos da VPS.
Não ler/copiar a chave SSH referenciada. Nenhum build ou comando Docker desses
scripts foi executado pelo Codex.

## Compatibilidade de backups

| Papel | Legado | Novo executor |
| --- | --- | --- |
| Ativo TEST | `noox-v2-preview` | mesmo nome, requer guard e configuração aprovada |
| Rollback de contêiner v2 | `noox-v2-preview-previous` | `noox-v2-preview-rollback` |
| Históricos v2 | `noox-v2-preview-archive-<12 hex do ID>` | `noox-v2-preview-archive-<32 hex da transação>` |
| Backup original citado | `noox-v2-preview-backup`, não inspecionado | excluído de operação |

Preservar legados por ID. Não adicionar labels para autorizar adoção do ativo,
não alterar proprietários e não remover backups. A primeira imagem TEST com
init/guard requer bootstrap controlado quando inativo e restauração comprovada.
O plano de identidades está em [BOOTSTRAP-PLAN.md](../BOOTSTRAP-PLAN.md).

## Verificações e limites

Somente sintaxe: bash -n para v2/root normalizados e sh -n para a transcrição do
wrapper passaram. Isso não é execução ou prova de segurança/restauração.
SHA-256 da transcrição local root com newline final:
`bedccbdc1471bbcf917172930f31ec6991e4bb44e34e4321c059a53c1e656be4`.
Não é checksum coletado diretamente na VPS.

Os scripts integrais continuam apenas no ambiente local, fora do GitHub. O
proprietário autorizou publicar este relatório e os ajustes/testes no PR privado.
Nenhum segredo foi solicitado ou incluído. Não houve mudança de conta, grupo,
UID, dados, SSH, sudo ou contêiner na VPS. Sudo legado permanece negado no resultado
enviado; acesso SSH efetivo e restauração real continuam pendentes.
