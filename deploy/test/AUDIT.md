# Auditoria inicial — NOOX TEST

Base consultada pelo conector GitHub: `test`, HEAD
`a18ce06f86d6c9d7571d4b9f579d7270904074fd`. Árvore recursiva completa,
10 arquivos, sem AGENTS.md e sem truncamento. Nenhum acesso à VPS realizado.

## Fatos confirmados no código original

- Express + multer; Node >=18 declarado, Node 22 no Docker/build e Node 20 no
  workflow de validação. Esta proposta alinha a validação em Node 22.
- HTTP Basic protege inclusive arquivos estáticos. Senha obrigatória com pelo
  menos 16 caracteres; comparação dos hashes em tempo constante. Sem sessão.
- `data/state.json`, `secrets.json`, `videos.json` e MP4 persistem no volume.
  Escritas usam arquivo temporário + rename, sem fsync. Chave Twitch não é
  retornada pela API; logs substituem a chave atual por texto oculto.
- FFmpeg copia H.264 e AAC, valida até 1080p e 24–60 FPS; cria áudio silencioso
  quando necessário. Não aplica overlay e não transcodifica vídeo.
- `loop` usa `-stream_loop -1`; `finish` encerra a intenção de transmissão ao
  terminar normalmente. Retentativa em 10 segundos e renovação após 40 horas.
- Biblioteca com seleção de um vídeo; não há sequenciador de playlist.
- Estado `desired` provoca retomada no boot. Antes desta proposta, nenhum
  protocolo coordenava deploy e início/reconexão de transmissão.
- Docker roda como `node`, sem lockfile; usa npm install. Não migrei para npm ci
  sem lockfile revisado. Dependências existentes foram preservadas.
- `compose.yaml` aponta para `/opt/noox`, porta 3000 e dados MAIN. Não é um
  template TEST. Foi mantido intacto e NÃO deve ser usado neste procedimento.
- `noox-test.yml` publica tags no GHCR, sem deploy; testes originais eram sintaxe
  e busca de marcadores. `noox-validate.yml` também só fazia verificações estáticas.
- Nenhum executor, wrapper SSH, política sudo, template TEST ou teste de rollback
  estava versionado. O README menciona `.env.example`, ausente na árvore.

## Informações recebidas, ainda não verificadas

Todos os contêineres, backups, limites e caminhos da VPS descritos na transferência;
Caddy e autenticação em TEST; estado da live MAIN; script v2 e wrapper existentes;
chave SSH, sudo desabilitado, secrets do GitHub e autenticação privada no GHCR.
A ausência de scripts na árvore não prova o conteúdo instalado na VPS.

## Entrega desta proposta e limites

Núcleo de transação testado com adaptador em memória, bloqueio coordenado no
servidor, testes HTTP reais locais e publicação de registro de digest no CI.
O CLI e o wrapper sempre recusam execução. Nenhum adaptador Docker privilegiado
foi instalado ou disponibilizado. Métodos de verificação de proveniência são
contratos obrigatórios, simulados nos testes; não são verificação criptográfica
implementada. A publicação BuildKit de provenance não substitui essa verificação.

Não se declara deploy, retenção destrutiva, restauração real, fsync, flock, acesso
SSH ou recuperação após reinício da VPS como comprovados. Esses pontos exigem o
adaptador real e os ensaios isolados descritos no README antes da ativação.
