# Segurança da aplicação TEST

A aplicação recusa o acesso anônimo às APIs e mantém os papéis de administrador e visualização. As credenciais existentes e o estado habilitado/desabilitado do visitante não são alterados por esta atualização.

## Login e sessão

As tentativas malsucedidas permanecem contabilizadas durante a janela de um minuto, inclusive após um login válido de administrador ou visitante. Vinte falhas bloqueiam novos logins até a expiração da janela. Sessões já autenticadas e as verificações internas do executor continuam funcionando durante esse bloqueio. A autenticação Basic é restrita à conexão de loopback direta dentro do contêiner, sem cabeçalhos de navegador/origem/proxy. Acesso remoto usa a tela de login e sessões revogáveis; cabeçalhos de encaminhamento não tornam uma conexão confiável.

O identificador de origem continua sendo o endereço da conexão TCP. Não se confia em X-Forwarded-For enviado pelo cliente. Atrás de um proxy, usuários podem compartilhar o mesmo contador; a topologia e a sanitização desses cabeçalhos devem ser verificadas na VPS antes de configurar proxies confiáveis.

Cookies de sessão usam Secure, HttpOnly, SameSite=Strict e prefixo __Host-. O visitante recebe somente os GETs autorizados e o logout; operações de gerenciamento são recusadas no servidor.

## Políticas do navegador

A CSP permite recursos locais, os hashes exatos dos scripts/estilos distribuídos no Studio e o SDK oficial https://player.twitch.tv/js/embed/v1.js. Frames são limitados a https://player.twitch.tv. Scripts inline injetados, eval, atributos de estilo, objetos, bases alternativas e enquadramento por outros sites são bloqueados. Os dois estilos de atributos existentes foram movidos para classes, mantendo o visual.

Os hashes são calculados ao iniciar a aplicação, com a normalização de quebras de linha do HTML feita pelo navegador. Alterações legítimas no Studio passam a usar seus novos hashes na próxima criação do contêiner.

Strict-Transport-Security usa max-age=2592000 (30 dias), apenas para o host visitado, sem includeSubDomains ou preload. A terminação TLS continua no proxy existente. Esse cabeçalho no TEST não configura HSTS no MAIN. Navegadores ignoram HSTS recebido por HTTP.

## Construção e atualizações

package-lock.json fixa a resolução e os hashes de integridade dos pacotes. A imagem e os testes usam npm ci com scripts de instalação desabilitados. As dependências diretas também têm versões exatas. A imagem base do Dockerfile e as Actions de build/validação estão fixadas por digest/SHA. A lista de permissão do .dockerignore exclui dados, node_modules e arquivos privados do contexto de construção.

Versões fixas precisam de manutenção: revisar atualizações de Node, dependências e Actions; atualizar os pins/lockfile em PR; executar npm audit, os testes HTTP e os testes do navegador antes de publicar. Os pacotes Debian instalados via apt continuam vindo do repositório configurado; a construção não é hermética. npm audit não substitui uma análise dos pacotes do sistema operacional da imagem.

## Publicação

Mudanças passam pelas validações da PR, pela construção assinada e pelo executor restrito a TEST. O executor só substitui o contêiner quando o TEST está ocioso. Não se alteram o runtime privilegiado instalado, o MAIN, senhas ou o estado do acesso de visualização.

## Entrada de mídia

O upload aceita uma única parte de arquivo, sem campos adicionais. A extensão .mp4 precisa corresponder a um contêiner reconhecido pelo demuxer MOV/MP4; apenas renomear Matroska ou uma playlist não passa pela validação. ffprobe e a entrada de arquivo do FFmpeg têm protocolos limitados a file/pipe, referências externas de tracks desabilitadas e caminhos absolutos de aliases desabilitados. Isso não limita os protocolos da saída RTMP(S). Os testes usam mídia gerada localmente e um destino TCP local para provar que a saída de rede continua funcionando.
