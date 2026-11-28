# Noox Docker - Ubuntu 24.04 / Hostinger

## Conteúdo
- Dockerfile: imagem local Node.js 22 + FFmpeg
- compose.yaml: serviço Noox usando build em /opt/noox
- server.js, public/, package.json: painel, upload MP4 e transmissão
- .env.example: modelo para configuração privada (NÃO enviar a senha no chat)

## Implantação
1. Envie o conteúdo deste pacote para /opt/noox na VPS. A pasta /opt/noox já foi criada anteriormente.
2. No console da VPS, execute:

   cd /opt/noox
   cp .env.example .env
   nano .env
   mkdir -p data
   chmod 600 .env
   docker compose -f compose.yaml up -d --build

3. Confira com `docker compose -f compose.yaml ps`.
4. Painel vinculado apenas a 127.0.0.1:3000 no host. Para acessar pelo Windows, use túnel SSH `ssh -L 3000:127.0.0.1:3000 root@IP_DA_VPS` e abra http://localhost:3000. Não publique 3000 diretamente.

## No Hostinger Docker Manager
Pode criar projeto `noox` e colar o conteúdo de compose.yaml no editor YAML SOMENTE depois de transferir os arquivos para /opt/noox e configurar /opt/noox/.env. A interface precisa suportar build a partir do caminho local; se não suportar, execute `docker compose` no Web Console.

## Limitações
Apenas MP4 previamente codificado em H.264 e AAC a 1080p30, sem transcodificação de vídeo. Sem overlay PNG e anúncios na v1. O aplicativo aceita uploads de MP4 conforme o espaço disponível no volume de dados, com uma reserva de 512 MiB. Renovação da sessão Twitch causa breve interrupção.
