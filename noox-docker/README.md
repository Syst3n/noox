# Noox Docker - Ubuntu 24.04 / Hostinger

## Conteúdo
- Dockerfile: imagem local Node.js 22 + FFmpeg
- compose.yaml: serviço Noox usando build em /opt/noox
- O login, a biblioteca de mídias, o Studio e a transmissão ficam em `server.js`, `public/` e `package.json`.
- A configuração privada do serviço existente fica em `/opt/noox/.env`.

## Implantação
1. Antes de atualizar, confirme que as transmissões e os envios do MAIN terminaram. Preserve a imagem atual e faça um backup privado da configuração e do volume de dados.
2. Prepare a imagem com o código da revisão aprovada. Use o projeto Compose existente e mantenha os caminhos de `/opt/noox/.env` e `/opt/noox/data`.
3. Recrie apenas o serviço `noox` e confira o estado do contêiner, a tela de login e a biblioteca. Se a verificação falhar, restaure a imagem anterior.

O Compose publica o painel em `127.0.0.1:3000` no host. O domínio público do MAIN é `https://noox.livesysten.tech`. Em outro domínio HTTPS, configure `NOOX_PUBLIC_ORIGIN` com a origem do painel.

## No Hostinger Docker Manager
Pode criar projeto `noox` e colar o conteúdo de compose.yaml no editor YAML SOMENTE depois de transferir os arquivos para /opt/noox e configurar /opt/noox/.env. A interface precisa suportar build a partir do caminho local; se não suportar, execute `docker compose` no Web Console.

## Limitações
O vídeo deve usar H.264 até 1080p e 24–60 FPS, com AAC quando houver áudio. O aplicativo aceita uploads de MP4 conforme o espaço disponível no volume de dados, com uma reserva de 512 MiB. A troca de visibilidade do PNG durante a live exige que o vídeo tenha sido preparado antes, no Studio. A renovação programada da sessão Twitch causa breve interrupção.
