# Validação desta entrega

- 46 testes passaram localmente com Node 22.23.4 e Node 24.22.1, sem Docker, SSH ou Twitch.
- Teste HTTP real: autenticação 401/200, persistência de modo finish, bloqueio de
  mutações pelo marcador, reinício com marcador preservado e leitura da biblioteca.
- Simulações: falha de provenance/pull/digest, estados ativos/FFmpeg/upload,
  falhas de stop/rename/create/start e journal, recuperação de interrupções,
  rollback/rollback falho, colisão de backup, retenção apenas consultiva,
  identidade/isolamento, concorrência e entradas de CLI sem possibilidade de ativar.
- Sintaxe de server.js, executor.js, scripts do dashboard e wrapper shell validada.
- Ambos workflows passaram por parser YAML. Isso não equivale a execução de Actions.
- Nenhum build Docker, teste em VPS, deploy GHCR ou restauração real foi executado
  localmente. Proveniência é contrato simulado; não há adaptador privilegiado real.

Os resultados do CI devem ser consultados no PR. Nada neste documento certifica
que o executor existente na VPS foi auditado ou substituído.
