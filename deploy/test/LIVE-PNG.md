# Ligar e desligar o PNG durante a live — TEST

No Studio, selecione o vídeo e o PNG, salve canto/tamanho e use **Preparar vídeo com PNG** antes de iniciar. A preparação agora produz versões compatíveis com e sem imagem. Depois, **Usar PNG nas duas plataformas** pode ser ligado/desligado durante as lives, sem reiniciar os processos nem a conexão RTMP. O áudio permanece numa entrada contínua independente. Cada saída inicia do começo do vídeo quando seu próprio botão Iniciar é acionado.

A escolha é aplicada no próximo trecho com keyframe (aproximadamente um segundo), somada ao buffer do emissor e ao atraso da Twitch/YouTube. O painel confirma a configuração solicitada, não a reprodução no player remoto. Trocar PNG, vídeo, canto ou tamanho, excluir arquivos e preparar novas variantes continua exigindo ambas as saídas do TEST paradas. Visitantes apenas visualizam.

## Preparação e migração

O cache antigo não contém a variante sem PNG compatível. Após a atualização, prepare novamente **uma vez** antes de usar PNG nas próximas lives. Não é necessário reenviar o PNG nem o MP4. Uma saída iniciada sem preparação continua funcionando no modo antigo; o servidor recusa mudar sua imagem em execução. A atualização nunca interrompe automaticamente uma live ativa e não altera o MAIN.

As duas variantes H.264 usam FPS constante, GOP fechado de aproximadamente um segundo, sem B-frames, mesma configuração SPS/PPS, dimensões e timebase. O servidor verifica esses campos e os limites dos segmentos antes de publicar a preparação. AAC é copiado; sem áudio, é gerado silêncio. A qualidade pode mudar pela preparação H.264/CRF 22, até 6 Mbps. Quando um bundle preparado está válido, mesmo o modo PNG desligado usa a variante limpa compatível durante toda a sessão. O original continua preservado.

Cada destino tem um alimentador com leitura limitada a 4 MiB por segmento, escrita com contrapressão, relógio e contadores TS próprios. PTS/DTS/PCR são avançados explicitamente a cada loop, incluindo a volta do relógio de 33 bits. Não há recodificação de vídeo durante a transmissão. Nenhuma porta de controle nova fica aberta. Erros de leitura encerram apenas o emissor afetado e seguem a reconexão existente; parar uma saída cancela sua leitura e seus timers.

A preparação continua em segundo plano, nice 19, uma thread por codificador e cota por pausas de 50 ms ativa/150 ms pausada. Preparar duas versões demora mais e ocupa mais disco. O conjunto derivado tem limite de 8 GiB, reserva de 512 MiB e prazo total de 24 horas. Configuração é publicada por último; falha/cancelamento preserva a preparação anterior válida. Temporários e caches obsoletos próprios do módulo são removidos; originais, imagens da biblioteca, snapshots e backups não são apagados por essa migração.

## Verificação reproduzível

- `node --test deploy/test/tests/live-overlay*.test.js`: RTMP real estritamente local, duas saídas iniciadas separadamente, quatro trocas, vários loops de duração fracionária, verificação dos pixels decodificados, DTS estritamente crescente, ausência de lacunas A/V acima de 120 ms, áudio/vídeo alinhados, PIDs preservados e parada independente. Inclui vídeo sem áudio, FPS 30000/1001 e finalização natural.
- `NOOX_LIVE_PNG_HD_PROOF=1 node --test deploy/test/tests/live-overlay-http.test.js`: versão estendida com vídeo sintético em movimento 1080p60 e intervalos de 12 segundos entre trocas. Pode ser executada na imagem da aplicação com 1 CPU, 512 MiB e rede externa desabilitada; os receptores RTMP ficam no próprio contêiner.
- Testes HTTP adicionais: falha de persistência não muda a visibilidade em memória, sem exposição de erros privados; visitante/sem sessão/origem externa/drain recusados; sessões sem preparação recusadas; alteração de canto/preparação bloqueada enquanto live.
- Testes de unidade: travessia de diretório, symlinks, arquivos ausentes/alterados, relógios incompatíveis, wrap de PTS/PCR, continuidade TS, limite de buffer e cancelamento com pipe bloqueado.

Os ensaios usam dados sintéticos e não acessam chaves nem ingest dos provedores. Eles não substituem conferir o player real numa próxima live TEST. O fluxo de implantação permanece assinado e protegido pelo guard existente.
