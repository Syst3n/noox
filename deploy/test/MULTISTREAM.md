# Twitch e YouTube com controles independentes

No painel TEST, configure a chave de cada plataforma em **Configurações**.
A chave Twitch existente é preservada. A chave YouTube deve ser copiada do
YouTube Studio, na transmissão por codificador, e colada diretamente no painel
Noox. Não envie chaves pelo chat ou pelo GitHub.

Em **Transmissão**, use **Iniciar Twitch** e **Iniciar YouTube** separadamente.
Ambas podem ficar ativas. Parar uma saída não para a outra. Cada saída começa
o mesmo MP4 selecionado do início, na hora do seu próprio início; não há
sincronização de posição entre elas. Para trocar o MP4, pare as duas.

No YouTube Studio, prepare a transmissão e confirme a recepção. Quando o início
automático estiver desativado, o envio do encoder precisa ser seguido do botão
**Transmitir ao vivo** no Studio. Ao parar o Noox, confira também o encerramento
do evento no Studio. O Noox envia o sinal; não cria ou encerra eventos pela API
do YouTube. Habilitar lives pela primeira vez pode levar até 24 horas.

O modo de reprodução é compartilhado, e cada saída o captura ao iniciar.
Em **Finalizar live**, cada saída termina quando seu próprio vídeo acaba.
A reconexão e a restauração após reinício respeitam o desejo salvo por destino.
A renovação de sessão após 40 horas continua restrita à Twitch.

## Recursos e proteção

São dois processos FFmpeg, ambos com `-c:v copy`. O vídeo precisa continuar
pré-preparado em H.264 até 1080p e 24–60 FPS, com áudio AAC. Um MP4 sem áudio
recebe silêncio AAC; em modo finish, o silêncio termina junto do vídeo.
Enviar a mesma mídia às duas plataformas consome aproximadamente o dobro da
banda de saída. O limite de memória de 512 MiB permanece compartilhado.

O YouTube usa o destino fixo `rtmps://a.rtmps.youtube.com:443/live2/`.
Não há entrada de URL arbitrária. As duas chaves ficam no arquivo privado
`secrets.json`, sem retorno ao navegador, e são ocultadas dos logs. A chave de
uma plataforma só pode ser trocada quando aquela plataforma estiver parada.

`state.destinations` guarda o desejo de cada saída. O campo legado
`state.desired` permanece como o OU de todos os destinos, para que o executor
TEST já instalado recuse deploy enquanto qualquer saída estiver desejada.
O status agregado e o guard também consideram ambos os processos. Instalações
antigas com apenas `state.desired=true` retomam somente a Twitch.
Os endpoints legados `/api/start`, `/api/stop` e `/api/key` continuam exclusivos
da Twitch. Os novos são `/api/destinations/{twitch|youtube}/{start|stop|key}`.

## Validação

`node --test deploy/test/tests/multistream-http.test.js` usa dados temporários,
chaves sintéticas e ferramentas falsas para validar sobreposição, encerramento
independente, reconexão, migração, persistência, autenticação existente e guard.
Os dois casos de mídia reais requerem `ffmpeg`, `ffprobe` e `libx264` no runner;
redirecionam exclusivamente dentro da fixture as saídas para arquivos FLV locais,
com áudio AAC e com silêncio. Não se conectam a Twitch ou YouTube.

A validação local do navegador cobriu os controles, endpoints, bloqueio de chave
por plataforma e telas desktop/mobile. A recepção em um canal YouTube real
requer a chave do proprietário e deve ser confirmada no Studio.

Referência: [Criar uma transmissão com codificador no YouTube](https://support.google.com/youtube/answer/2907883?hl=pt-BR).
