# Validação desta entrega

- 155 testes da suíte padrão validados localmente em Node 22.23.4; CI deve confirmar a execução conjunta.
- 23 cenários de transação Docker passaram em Node 22, além do ensaio separado
  de HTTP/guard em contêiner descartável. Nenhum ensaio executa na VPS.
- HTTP local real: 401/200, persistência do modo finish, bloqueio de mutações e
  reinício com marker preservado; durante deploy um start real recebe 503.
- Journal em disco/fsync, permissões, recusa de symlink/hardlink/corrupção;
  arquivo preservado após SIGKILL de escritor. flock real exclui concorrência e
  libera lock quando o controlador morre. Não equivale a queda de energia.
- A transação exercita create/start/stop/rename/health reais, HTTP 500 real,
  falhas injetadas, rollback falho seguido de nova recuperação e SIGKILL em oito
  janelas. Confere IDs, modo, sentinel de estado e bytes de mídia sintética.
- Cinco deploys sucessivos preservam original, rollback e históricos; retenção
  continua consultiva, sem exclusão. Cenários/limites em tests/TRANSACTIONS.md.
- Assinatura Ed25519 real antes da transação, com chave descartável: alteração
  é recusada antes de stop. GitHub HEAD/run e GHCR ainda são fixtures no sandbox;
  imagens são locais e a referência usa ID sintético, não digest OCI de registry.
- Probe nativo real no Actions recusou atestação para repositório privado pessoal
  (run 42952586588). Diagnóstico verde registra signatureVerified=false e não é
  prova de assinatura. O repositório não mudou de visibilidade.
- Testes de assinatura cobrem bytes canônicos, propósito, commit/digest/attempt,
  pin/chave incorretos, contexto de CI, permissões e ausência de assinatura sem
  fallback. CLI de CI é exercitado com PEM descartável via env, sem logging.
- Preparação em filesystem temporário: manifesto/hashes reais, plan sem escrita,
  repetição, concorrência, permissões, corrupção, symlink/hardlink/traversal e
  arquivos extras. JS do pacote não é executado. Base/owner só são injetados na
  biblioteca de testes; CLI mantém paths fixos e exige root para apply.
- Sintaxe JS/shell e parser YAML passaram. CI publica pacote inativo do SHA exato
  do source head (não do merge sintético), e executa as suítes acima.

## Evidência recebida do proprietário

Os três scripts legados foram analisados sem executar suas linhas; bash -n/sh -n
passaram. O relatório está em legacy/REVIEW.md; scripts integrais permanecem
apenas locais. Mount, sudo, permissões e UID/GID foram fornecidos por consultas
limitadas executadas pelo proprietário. Codex não conectou à VPS.

## Ainda não validado/configurado

Não há chave definitiva do projeto, secret de assinatura, confiança pública na
VPS, recibo de imagem TEST real validado, apply root na VPS ou transporte remoto
ativado. Também não houve build completo Noox/FFmpeg nesse sandbox nem streaming.
Nenhuma conta, UID/GID, dado, SSH, sudo ou contêiner da VPS foi alterado.
CLI/wrapper/job remoto permanecem bloqueados; não se declara automação completa.

## Helper de configuração inicial por terminal VPS

10 testes adicionais passaram: OpenSSL real com chave descartável e envio stdin
para cliente gh falso, FP compatível com Node, check sem escrita, conta/admin
incorretos, configuração existente, symlink/permissões e uploads parcialmente
falhos sem logging de material privado. Somente path e UID esperados são trocados
na cópia de teste; CLI publicado mantém root e paths fixos. Não houve chamada
real para cadastrar secrets, geração de chave definitiva ou Docker na VPS pelo Codex.
