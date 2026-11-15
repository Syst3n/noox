# Login do Studio e acesso só para prévia — TEST

O administrador entra pela tela de login com o usuário e a senha atuais do Noox.
Não houve padronização nem rotação de credenciais. O MAIN permanece inalterado.
**Sair** encerra a sessão do navegador, sem parar nenhuma transmissão.

Em **Configurações → Acesso só para prévia**, o administrador define um usuário
separado (3–32 caracteres) e uma senha de pelo menos 16 caracteres, diferente da
senha administrativa. Esses dados são definidos diretamente no painel, fora do
chat. O acesso começa desativado; não há usuário/senha de visitante padrão.

O visitante usa o mesmo endereço e a tela de login o encaminha para `/preview`.
Essa página mostra somente o canal Twitch configurado, o player oficial,
Recarregar prévia, Abrir canal e Sair. Não exibe abas de gestão, chaves, vídeos,
logs, métricas do servidor ou controles de transmissão. `/api/preview` devolve
somente o canal público. O YouTube continua com a prévia no próprio Studio.

A restrição é aplicada no servidor por lista explícita de rotas e métodos. O
visitante não acessa APIs de gestão por URL direta, não pode trocar canal,
ativar/desativar acessos, iniciar/parar lives, modificar chaves ou excluir vídeos.
Somente GETs da página/player e POST de logout são autorizados. `role` enviado
pelo cliente não concede privilégios. O acesso administrativo Basic existente
continua aceito para os clientes de API e para o executor TEST já instalado;
um usuário de prévia não pode se autenticar por Basic.

## Sessões e credenciais

As sessões têm token aleatório opaco de 256 bits, com somente o hash no servidor,
e cookie `__Host-noox_session` Secure, HttpOnly, SameSite=Strict, Path=/, sem Domain.
O TTL absoluto é de 8 horas. Sessões expiram também ao reiniciar o aplicativo.
A senha não é guardada no navegador por código do Noox nem devolvida pela API.
Há rotação de token no login, revogação no logout, limite de sessões e tentativas,
checagem de origem nas mutações e respostas sem cache. Não há desafio Basic na
tela de login. A raiz sem sessão conserva HTTP 401, com o formulário como corpo,
para compatibilidade com verificadores antigos; `/login` é público e retorna 200.

A conta de prévia é salva em `data/preview-access.json`, por publicação atômica
com modo 600, usando scrypt (N=16384, r=8, p=1), salt aleatório e versão. Nunca há
senha em texto nesse arquivo ou na resposta de configuração. Trocar a senha ou
desativar o acesso revoga as sessões desse visitante. O administrador e o fluxo
de streaming permanecem ativos. Uma configuração inválida desativa somente o
visitante, sem impedir o acesso administrativo existente.

Origem HTTPS do TEST é reconhecida explicitamente, inclusive se o proxy local
reescrever Host. Outros hosts devem corresponder ao Origin; HTTP fica restrito
a testes locais. A implementação não modifica Nginx, SSH/sudo, envs da VPS nem
credenciais de serviços. Login e logout são operações em memória; mudar a conta
de prévia usa o guard e é recusado durante deploy. Mensagens de parsing nunca
registram texto de senhas no log.

## Validação

Testes HTTP reais cobrem sessão, cookie, logout, rotação/reinício, limite de
tentativas, origem, JSON malformado, Basic do executor e preservação do processo
YouTube durante login/logout. Os testes de autorização verificam todas as APIs
de gestão contra o visitante, inclusive paths codificados, revogação e hash em
disco. Chromium em proxy HTTPS descartável verificou login errado/correto,
mostrar/ocultar senha, recarga, logout e telas de 1280/736/390/320 px. O navegador
criou a conta por Configurações, entrou como visitante, não encontrou controles
de live, recebeu 403 nas APIs administrativas e recuperou falha de rede no logout.
Tudo usa credenciais sintéticas, sem POST à VPS ou início de stream real.
