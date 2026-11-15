# Estado automático do gh — correção do preflight de metadados

A VPS confirmou permissões root corretas e uma entrada `.local` em
`/opt/noox-test-deploy/github-runtime-empty`. O gh oficial 2.103.3 foi baixado
com o mesmo SHA256 do bootstrap e reproduziu, até em `--version`, a criação de
`.local/state/gh/device-id`. O uso do mesmo diretório para HOME e configuração
invalidava a próxima checagem de diretório vazio. A recusa ocorria antes da
transação de implantação, não na assinatura da imagem.

O novo cliente exige um diretório raiz de requests root 0700 e cria uma pasta
exclusiva nova para cada GET. HOME, GH_CONFIG_DIR e XDG state/cache/config são
pastas diferentes 0700. Não lê perfis de requests anteriores nem herda login,
proxy ou debug. Somente o token explícito do job entra no ambiente do gh; não
entra em argv. A pasta própria é removida após sucesso/falha. SIGKILL pode deixar
uma pasta privada, que nunca será reutilizada como perfil.

O diretório antigo e seu device-id são preservados. Não remover `.local` para
contornar o preflight: o binário voltaria a criá-lo. A correção exige uma nova
release root versionada e um novo pin do cliente.

Instalado confirmado: 21120c71ecda062e65d2c76334e81c084dc4c308.
Anterior preservado: 39d57b4c147bbaeee4b96150343657cda80440f8.
O proprietário confirmou NOOX_TEST_GATEWAY_UPGRADED sem mudanças de contêiner
ou dados. O nonce externo também passou:
https://github.com/Syst3n/noox/actions/runs/43659184507 .

`upgrade-gateway-cache.js` verifica a fonte anterior de 24 arquivos e usa um
journal separado (`gateway-cache-upgrade.json`), preservando os registros e
releases anteriores. Desativa o gateway antigo, arquiva seu registro desativado
e instala o novo; não reinicia contêiner, altera SSH/sudoers global ou grava dados
da aplicação. O bootstrap confere 24 hashes antes de executar e conserva a fonte
para retomar/desativar sem GitHub. O proprietário confirmou o upgrade e o CI comprovou o nonce do novo runtime
antes da integração em test.

A regressão executa o binário oficial (arquivo do release SHA256
4c806978ffce1cec70853302a56d70ac6da4f19bae7adca4e1a8ab00633dd91d, binário SHA256
b768184570b12536be4ac1528893f6340d1c6a7b40b56ad45bca9cd0e87ad34d). O CI usa só o
token read-only do próprio job, sem sessão administrativa ou chave SSH, para dois
GETs reais e leitura de uma imagem TEST imutável. Outra fixture Ubuntu testa o
upgrade root/SSH/sudo com o cache antigo presente e confere sua preservação.
Fixtures e testes de SIGKILL continuam separados da VPS.

A assinatura Ed25519, HEAD/run concluído, digest/revisão da imagem, identidade do
TEST e verificação de inatividade não foram afrouxados. Códigos fixos não
sensíveis do preflight/Docker/journal agora passam pela allowlist de diagnóstico;
stdout/stderr arbitrários continuam ocultos. Não há retry automático do deploy.

Comandos administrativos após instalar a fonte alvo:

```sh
/opt/noox-test-deploy/tools/node-v22.23.5-linux-x64/bin/node /opt/noox-test-deploy/tools/gateway-cache-fix-21120c71ecda062e65d2c76334e81c084dc4c308/upgrade-gateway-cache.js --disable 21120c71ecda062e65d2c76334e81c084dc4c308
/opt/noox-test-deploy/tools/node-v22.23.5-linux-x64/bin/node /opt/noox-test-deploy/runtime-releases/21120c71ecda062e65d2c76334e81c084dc4c308/runtime/root-gateway.js --recover
```

O resultado de cada implantação é verificado separadamente no workflow
noox-deploy-test.yml. Upgrade e nonce não são prova de uma implantação.
MAIN e a exclusão de backups não fazem parte desta correção.
