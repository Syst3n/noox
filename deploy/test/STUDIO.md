# NOOX Studio no TEST

O modelo escolhido pelo proprietário usa navegação superior e duas plataformas
lado a lado. O nome da área é **Studio**. Em telas menores, os destinos são
empilhados. Iniciar/parar Twitch e YouTube continua independente; a biblioteca,
as chaves privadas, os logs e o modo de reprodução permanecem disponíveis.
O endereço antigo `#transmission` abre o Studio.

A prévia usa a API oficial `Twitch.Player`, carregada de
`https://player.twitch.tv/js/embed/v1.js`. O canal público padrão é `syst3nfps`,
conforme solicitado; pode ser alterado ou removido em **Configurações → Prévia
Twitch**. Não requer OAuth, client secret nem chave de transmissão. O servidor
aceita login ou link de domínio Twitch e salva apenas o login normalizado.
O POST é autenticado e participa do guard de deploy, inclusive quando o cliente
desconecta durante a escrita. Não altera o desejo de nenhuma saída FFmpeg.

O player recebe `parent: [location.hostname]`, `autoplay: false` e `muted: true`.
Use o painel por HTTPS e clique no player para assistir. A prévia é do canal
público, portanto pode mostrar uma live enviada por outro sistema, inclusive o
MAIN. Os eventos ONLINE/OFFLINE do player são exibidos separadamente do status
local do encoder TEST. Nada na prévia inicia, encerra ou altera uma transmissão.
A prévia pausa ao sair do Studio ou ocultar a aba. Falha de rede/adblock mostra
mensagem e permite recarregar ou abrir o canal em outra aba.

A Twitch exige player de pelo menos 400 × 300 px. Quando a área disponível tem
menos de 400 px de largura, o painel oferece o link do canal; em modo paisagem
ou em tela maior, volta a carregar a prévia. Os controles das duas plataformas
continuam disponíveis mesmo sem player. O YouTube mantém link para o Studio;
não há alegação de prévia YouTube incorporada.

Validação: HTTP real com persistência, autenticação e guard; escrita de canal
enquanto YouTube permanece ativo; três testes do contrato do SDK, fallback e
retry; Chromium a 1280/1024/736/390/320 px, sem overflow nem erros de script.
O SDK público real foi carregado em fixture de navegador HTTPS com o parent do
TEST, reportou READY e ONLINE para `syst3nfps`; nenhum POST real foi enviado à
VPS e nenhuma transmissão foi iniciada. O Chromium de teste usou exceção de
certificado para o proxy do runner; o aplicativo não relaxa TLS.

A fixture de reconexão de multistream passou a publicar seu registro de processo
por rename atômico, para não ler JSON parcial durante a troca de PID. Essa
alteração é restrita aos testes, sem relaxar verificações do aplicativo.

Referências: [API do player](https://dev.twitch.tv/docs/embed/video-and-clips/) e
[requisitos de incorporação](https://dev.twitch.tv/docs/embed/).
