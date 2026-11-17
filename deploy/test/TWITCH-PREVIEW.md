# Prévia Twitch no TEST

O painel usa a API JavaScript oficial `Twitch.Player`, com o canal público configurado (`syst3nfps` por padrão), HTTPS, `parent` correspondente ao hostname, sem autoplay e com áudio inicialmente mudo. A prévia nunca controla o envio de Twitch/YouTube nem usa chaves de transmissão. A largura mínima de 400 px e altura de 300 px seguem os requisitos do player; em espaços menores o painel oferece o link do canal.

## Login e classificação do conteúdo

A Twitch pode exigir login e confirmação de idade no player. O login do Noox, a autorização OAuth de um aplicativo e a sessão de espectador da Twitch têm funções distintas. A API Helix não é um mecanismo para fornecer cookies de login ao iframe. Conectar uma conta a um aplicativo não garante a liberação de conteúdo no player.

Quando a pessoa assiste diretamente na Twitch mas o embed pede login, o isolamento/bloqueio de cookies entre sites é uma hipótese de diagnóstico. O painel oferece Entrar na Twitch, ajuda para uma exceção limitada ao site no Firefox/Brave e Abrir canal caso o bloqueio persista. O Noox não lê cookies nem tokens da Twitch, não altera configurações do navegador e não confirma autenticação/idade em nome do provedor. Ao voltar do link de login, a prévia remonta uma única vez; avisos e permissões continuam sob controle da Twitch.

Eventos READY e ONLINE indicam, respectivamente, disponibilidade do player e canal online. Só PLAYING indica início de reprodução. PAUSE, ENDED, OFFLINE e PLAYBACK_BLOCKED atualizam o estado, e eventos de players descartados são ignorados. Pausar a prévia ao ocultar o painel não pausa a transmissão.

## Fontes oficiais

- Player e eventos: https://dev.twitch.tv/docs/embed/video-and-clips/
- Login dos embeds: https://dev.twitch.tv/docs/embed/everything/
- Tokens da API: https://dev.twitch.tv/docs/authentication/
- Classificação do conteúdo: https://help.twitch.tv/s/article/content-classification-labels?language=en_US
- Firefox: https://support.mozilla.org/en-US/kb/third-party-cookies-firefox-tracking-protection
- Brave: https://support.brave.app/hc/en-us/articles/360022806212-How-do-I-use-Shields-while-browsing

Mudanças limitadas ao TEST. MAIN exige aprovação explícita separada. A prévia YouTube é uma etapa posterior.
