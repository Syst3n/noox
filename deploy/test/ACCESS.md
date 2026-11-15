# Login do Studio e acesso de visualização — TEST

O administrador entra pela tela de login com o usuário e a senha atuais do Noox.
Não houve padronização nem rotação de credenciais. O MAIN permanece inalterado.
**Sair** encerra a sessão do navegador, sem parar nenhuma transmissão.

Em **Configurações → Acesso de visualização**, o administrador define um usuário
separado (3–32 caracteres) e uma senha de pelo menos 8 caracteres, diferente da
senha administrativa. O formulário sugere `testenoox`, conforme solicitado;
a senha deve ser cadastrada diretamente no painel, fora do código e do GitHub.
O acesso começa desativado; a publicação não cria automaticamente credenciais.

## Todas as abas, sem alterações

O visitante usa o mesmo endereço e entra no mesmo Studio, com a indicação
**Somente visualização**. Pode navegar por Studio, Vídeos, Configurações e Logs,
assistir à Twitch e consultar métricas/status e a biblioteca. Os campos de
configuração e ações de gestão ficam desativados. As chaves e senhas existentes
nunca são devolvidas pela API, nem para o administrador.

A restrição é aplicada também no servidor por lista explícita de rotas e métodos:
GETs do Studio e das consultas necessárias são permitidos. POST/DELETE de iniciar,
parar, upload, seleção/exclusão de vídeo, chaves, reprodução, canal e contas são
recusados com 403. POST de logout é permitido e não modifica o streaming. Mudar
`role` no corpo do login ou habilitar botões no navegador não concede privilégios.
O endereço `/preview` encaminha para o Studio, sem criar outra interface limitada.

GET `/api/preview-access` devolve somente ativação e usuário, sem hash, salt ou
senha. O acesso Basic administrativo existente continua aceito para os clientes
de API e o executor TEST já instalado; o visitante não autentica por Basic.

## Sessões e credenciais

As sessões têm token aleatório opaco de 256 bits, com somente o hash no servidor,
e cookie `__Host-noox_session` Secure, HttpOnly, SameSite=Strict, Path=/, sem Domain.
O TTL absoluto é de 8 horas. Sessões expiram também ao reiniciar o aplicativo.
A senha não é guardada no navegador por código do Noox nem devolvida pela API.
Há rotação de token no login, revogação no logout, limite de sessões por perfil e tentativas,
checagem de origem nas mutações e respostas sem cache. Não há desafio Basic na
tela de login. A raiz sem sessão conserva HTTP 401, com o formulário como corpo,
para compatibilidade com verificadores antigos; `/login` é público e retorna 200.

A conta de visualização é salva em `data/preview-access.json`, por publicação
atômica com modo 600, usando scrypt (N=16384, r=8, p=1), salt aleatório e versão.
Nunca há senha em texto nesse arquivo ou na resposta de configuração. Trocar a
senha ou desativar o acesso revoga as sessões desse visitante. O administrador e
o fluxo de streaming permanecem ativos. Uma configuração inválida desativa
somente o visitante, sem impedir o acesso administrativo existente.

A origem HTTPS do TEST é reconhecida explicitamente, inclusive se o proxy local
reescrever Host. Outros hosts devem corresponder ao Origin; HTTP fica restrito
a testes locais. A implementação não modifica Nginx, SSH/sudo, envs da VPS nem
credenciais de serviços. Login e logout são operações em memória; mudar a conta
usa o guard e é recusado durante deploy. Mensagens de parsing nunca registram
texto de senhas no log.

## Validação

Testes HTTP reais cobrem sessão, cookie, logout, rotação/reinício, limite de
tentativas, origem, JSON malformado, Basic do executor e preservação do processo
YouTube durante login/logout. Os testes de autorização permitem as consultas
de todas as abas e recusam as mutações, inclusive paths codificados. Verificam
revogação, hash privado em disco e recusa de reutilização da senha administrativa.
O Chromium em proxy HTTPS descartável verifica login errado/correto, mostrar/
ocultar senha, recarga, logout e telas de 1280/736/390/320 px. O navegador cria
uma conta, entra como visitante e confere todas as abas, controles desativados,
403 ao tentar ações diretamente e recuperação de falha de rede no logout.
Tudo usa credenciais sintéticas, sem POST à VPS ou início de stream real.
