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
Caddy e autenticação em TEST; estado da live MAIN; permissões e cadeia efetiva dos executores;
chave SSH, sudo desabilitado, secrets do GitHub e autenticação privada no GHCR.
A ausência de scripts na árvore não prova o conteúdo instalado na VPS.

## Estado atual da proposta e limites

Núcleo de transação, guard, módulos do adaptador Docker, journal durável, flock e
verificador via GitHub CLI estão versionados. CLI e wrapper continuam bloqueados;
nenhum adaptador foi instalado na VPS. A retenção continua somente consultiva.

Os testes cobrem a política de CI com respostas simuladas e a assinatura
Ed25519 com criptografia real e chaves descartáveis. Imagem real com chave
definitiva e acesso privado de leitura na VPS ainda não foram validados. O workflow prepara assinatura condicional ao suporte do
repositório, sem ativar a variável ou o deploy. BuildKit provenance e artifact
JSON isolados não autorizam implantação.

Há ensaio real em Docker local, sem rede, para autenticação, persistência,
marker somente leitura e reinício. A suíte posterior de transação também cobre deploy/rollback, SIGKILL e
reconciliação em Docker local com transporte de sandbox. Não equivale à validação
da instalação, assinatura ou recuperação de queda de energia na VPS. Retenção
permanece consultiva. MAIN não foi acessado.

## Auditoria dos executores e metadados enviados pelo proprietário

Os três códigos (wrapper, executor root e v2) foram recebidos e comparados em
[legacy/REVIEW.md](legacy/REVIEW.md), sem execução. O wrapper chama o root antigo,
que não possui o bloqueio do v2 e usa origem de dados diferente. A consulta sudo
enviada nega privilégios a nooxdeploy; não reativar esse caminho.

O TEST reportado monta `/opt/noox-v2-test/data`, está running com User=node,
sem init, memória 512 MiB e pids 128. Scripts e env têm propriedade/permissões
root adequadas nos metadados enviados. UID/GID 1000 são compartilhados entre
nooxdeploy no host e node no TEST; nooxdeploy tem apenas o grupo 1000.

O runtime passa a exigir nova identidade de implantação isolada; não cria contas
nem concede permissões. O [plano de bootstrap](BOOTSTRAP-PLAN.md) preserva UID/GID
e dados da aplicação. Não adotar o contêiner legado adicionando labels.

Essas são consultas fornecidas pelo proprietário, não inspeção direta do Codex.
ACLs, symlinks, acesso SSH efetivo, recibo real da imagem e restauração na VPS continuam
pendentes. Código/testes/relatório têm publicação autorizada no PR privado;
scripts integrais e segredos não foram incluídos. Nenhuma alteração na VPS.

## Capacidade de assinatura e preparação

Probe no Actions (run 42952586588) recusou atestação com a mensagem de recurso
indisponível para repositórios privados pessoais. O relatório marca assinatura
não verificada; job verde de diagnóstico não equivale a prova de proveniência.
O repositório permanece privado. A alternativa Ed25519 usa chave própria do TEST
e política root explícita, não fallback automático e não reutilização de SSH.

Há pacote/instalador de preparação com hashes, flock e fsync, sem execução do
pacote, troca de versão ativa ou alteração de dados/contas. Ainda não foram
configuradas chave definitiva/CI secret/política root nem instalado código na VPS.
