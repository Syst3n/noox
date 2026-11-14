# Preparação do executor e primeira migração do TEST

O diagnóstico SSH V2 está instalado. O proprietário confirmou autenticação local
com UID 500, fingerprint esperado, sudo negado e deployment disabled. O CI
confirmou autenticação externa no run 43550959723, commit
232c1a2e5b05528c2cc68ec82923d68841b3db26. MAIN/test e os dados foram preservados.

O runtime preparado recusa o TEST legado: ele exige init, labels de gerenciamento,
mount read-only do control e confirmação do guard, além de inatividade verificada.
Não remover essas exigências para fazer a primeira atualização. A primeira
migração precisa preservar o contêiner por ID e tirar/comprovar restauração de um
snapshot dos dados antes da troca supervisionada. O executor automatizado e a
regra sudo ainda não estão instalados.

## Consulta limitada para fechar a migração

check-executor-readiness.js --check é um programa standalone Node 22/root, sem
flags de apply/ativação. Inspeciona somente noox-v2-preview e lista nomes/IDs de
seus históricos. Docker usa o socket Unix local fixo e configuração temporária
privada, sem credenciais herdadas. A consulta não lê Config.Env ou o conteúdo de
test.env no host, não importa runtime e não usa o perfil administrativo do gh.

O inspect seleciona ID, imagem, usuário, limites, mounts, porta e duas labels
públicas. Só executa a leitura de status dentro do TEST se nome, dados, porta,
mounts e privilégio forem compatíveis. Fonte diferente, porta diferente, mount
extra/socket, privilégio ou namespaces de rede/PID do host impedem a consulta interna. A leitura interna roda
como 1000:1000, faz GET autenticado de /api/status com credenciais construídas
dentro do contêiner, sem preloads Node ou proxy herdado nesse processo e retorna somente booleans/status. Lê apenas o campo desired
do state.json e comm para detectar FFmpeg; não retorna mídia, playlists, stream
keys, env, respostas/erros brutos ou argumentos de processos.

Inatividade só é confirmada com HTTP 200, running/desired/uploading/savedDesired/
ffmpeg todos falsos. Campo ausente ou erro ficam desconhecidos, nunca idle.
O relatório é uma observação momentânea, não um lock nem autorização para parar
o contêiner depois. A migração deverá reconferir o estado sob controle próprio.

A consulta mede tamanho aparente com du e espaço com statfs, sem seguir links do
diretório de dados. Mostra o orçamento para duas cópias adicionais e reserva de
1 GiB; não é prova de snapshot/restauração nem garante espaço para todas as imagens
futuras. Tamanho/atividade podem mudar enquanto a aplicação está em uso.

Confere metadados de env protegido, confiança pública Ed25519, identidade isolada,
sudo negado, estado do diagnóstico e ausência de launcher/regra sudo ativos.
Reporta transaction.json e marker pendentes sem removê-los. O diretório vazio
para metadados do futuro runtime, se ausente/inadequado, aparece como pendência;
a consulta usa sua própria configuração Docker vazia temporária.

Cria e remove somente uma pasta temporária root 0700 em tools para essa
configuração. Não para, reinicia, renomeia, remove, cria ou baixa contêiner/imagem;
não cria snapshot, altera dados/contas/sudo/SSH ou consulta produção. O relatório
mantém automaticDeploymentReady=false e snapshotRestoreProven=false. Esses
campos só poderão ser resolvidos por uma etapa de migração/restauração própria.

## Validação

Onze testes de filesystem e Docker simulado cobrem legado, atividade/campos
ausentes, espaço insuficiente, mount/porta/privilégio inesperados, cliente limpo,
preservação de dados/marker/journal, contexto e CLI somente check. O ensaio
Docker existente também exerce o mesmo template Go e o worker HTTP real em seu
contêiner descartável, conferindo que não imprime credencial e preserva state.json.
O CI desta revisão e o relatório da VPS devem ser conferidos separadamente.

## Próxima etapa preparada

O relatório do proprietário confirmou inatividade, dados 1000:1000/0700, espaço
e os dois IDs esperados. [TEST-SNAPSHOT.md](TEST-SNAPSHOT.md) descreve a cópia
privada e a restauração em diretório separado, sem interromper o contêiner.
Ainda não há recibo dessa operação na VPS; o check acima continua reportando
`snapshotRestoreProven=false` e não habilita implantação automática.
