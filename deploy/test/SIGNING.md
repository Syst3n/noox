# Assinatura privada da imagem TEST

## Resultado real da verificação de capacidade

O workflow de diagnóstico do PR executou somente a tentativa de atestar um arquivo
texto descartável. Run `42952586588`, commit
`118bf32a6b45723e2c3621b8ed2065f445268c89`. O GitHub recusou persistir a atestação:

> Feature not available for user-owned private repositories.

O relatório `noox-attestation-capability.json` registra signatureVerified=false.
O job de diagnóstico verde significa que coletou o resultado; não comprova uma
assinatura. Não mudar a visibilidade do repositório para contornar essa limitação.
Nenhuma imagem foi publicada ou implantada por esse diagnóstico.

## Alternativa implementada

Uma chave Ed25519 dedicada ao TEST assina um recibo canônico com propósito,
repositório, ref, workflow, commit, digest imutável, imagem e run/attempt. A chave
privada fica em um Actions Secret; só a pública e seu fingerprint ficam na VPS,
em arquivos protegidos por root. Não reutilizar chave SSH nem chave do MAIN.

O verificador exige assinatura válida e chave pública fixada, e consulta a API
GitHub para confirmar HEAD de test e workflow/run/attempt bem-sucedidos. Docker
continua verificando digest local, plataforma e revisão OCI antes da troca.
Isso é confiança em chave dedicada de CI, não uma atestação OIDC/Sigstore.
Quem obtiver a chave privada poderá assinar recibos; limitar acesso a secrets e
escrita de workflows é parte dessa escolha. Root nunca baixa uma nova chave para
confiar automaticamente nela.

A política root-owned em `/opt/noox-test-deploy/signature-policy.json` seleciona
explicitamente ed25519 e fixa keyFingerprint. A chave pública fica em
`/opt/noox-test-deploy/signing-public.pem`. A política deve ser root:root 0600;
a chave pública root:root 0644 ou mais restritiva, sem symlink/hardlink.
O diretório pai precisa permanecer root-owned sem escrita por grupo/outros.

Se essa política não existe, permanece o método original GitHub attestation,
que hoje não é suportado pelo repositório. Se existe mas é inválida, se o recibo
está ausente ou se a assinatura falha, a implantação é recusada. Não há fallback
após falha nem configuração via env da aplicação.

## Procedimento de configuração inicial

O proprietário já concluiu a alternativa por terminal VPS descrita adiante.
O roteiro abaixo permanece como referência para uma instalação nova; não repetir
geração ou cadastro de chave numa instalação configurada.

1. Em uma máquina confiável sua, com Node 22 e código do commit revisado, executar
   `node deploy/test/create-signing-key.js NOVA_PASTA_PRIVADA`. O diretório precisa
   ser novo. O utilitário imprime somente paths e fingerprint; não imprime PEM.
2. Cadastrar o conteúdo de signing-private.pem em Actions Secret
   `NOOX_TEST_SIGNING_PRIVATE_KEY` do repositório privado. Preferir upload por
   stdin de ferramenta autenticada, por exemplo:

   ```sh
   gh secret set NOOX_TEST_SIGNING_PRIVATE_KEY --repo Syst3n/noox < NOVA_PASTA_PRIVADA/signing-private.pem
   ```

   Não colar chave em chat, issue, PR, variável não secreta ou arquivo versionado.
   Conservar backup privado sob controle do proprietário; não copiar a chave para
   a VPS. Esse procedimento gera chave nova, não exporta a chave SSH do servidor.
3. Definir Actions Variables `NOOX_TEST_SIGNATURE_METHOD=ed25519` e
   `NOOX_TEST_SIGNING_PUBLIC_FINGERPRINT` com o fingerprint público gerado.
   Manter NOOX_TEST_ATTESTATIONS_ENABLED sem ativação. Restringir os responsáveis
   por secrets/workflows; se houver GitHub Environment com regras de branch,
   configurar proteção exclusiva para test antes de expor a chave ao job.
4. No bootstrap aprovado da VPS, instalar apenas signing-public.pem e
   signature-policy.json nos paths root acima, conferindo o fingerprint por
   canal confiável. Não modificar UID/GID, dados, SSH ou sudo para esta etapa.
5. Após código revisado chegar à branch test, o workflow assina o recibo ao fim
   do build e o inclui no artifact `noox-test-image-<sha>-<attempt>`. Conferir o
   recibo real com a chave fixada e com CI concluído antes de ativar o transporte.

Se a chave não está configurada, o build pode produzir imagem e recibo sem
assinatura, com mensagem explícita. Isso não autoriza deploy. A política de VPS
recusa recibo ausente; o CLI e o job remoto continuam bloqueados independentemente.

## Evidência atual e pendências

Há assinatura/verificação Ed25519 reais em testes, inclusive no caminho CLI de
CI, com chaves descartáveis geradas durante o ensaio. Há checagem de alteração,
replay em outro commit/digest/attempt, propósito diferente, troca de chave/pin,
permissões inseguras e ausência de recibo. A chave definitiva, imagem assinada e
verificação do recibo na VPS já foram confirmadas pelo proprietário; evidência e
limites em [OWNER-SETUP.md](OWNER-SETUP.md). Deploy e health dessa imagem continuam
pendentes; o runtime instalado é uma versão inativa anterior.

A rotação requer nova chave/secret e atualização explícita da confiança root,
comprovando nova assinatura antes de remover confiança anterior. Não automatizar
rotação pelo conteúdo do recibo nem confiar em keyId fornecido pelo chamador.

## Alternativa para quem só usa o terminal da VPS

O proprietário confirmou OpenSSL 3.0.13 e instalou GitHub CLI 2.103.3 isolado em
`/opt/noox-test-deploy/tools`, com checksum oficial conferido. A autenticação de
bootstrap usa perfil separado `github-bootstrap-auth`; não altera SSH ou Git do
projeto. O helper `bootstrap-signing.sh` é independente de Node/npm na VPS.

`bash deploy/test/bootstrap-signing.sh --check` consulta somente conta/admin e
metadados dos nomes de secrets/variables. `--apply` faz a configuração inicial:
valida a conta Syst3n e o repositório fixo, exige ausência da chave/configuração,
cria uma chave Ed25519 nova com OpenSSL em `signing-bootstrap` root 0700, mantém
privada 0600 e envia ao Actions Secret por stdin do gh. Define fingerprint público
e método ed25519. O stdout contém só confirmação e fingerprint, nunca PEM.

Este é um procedimento específico para gerar chave NOVA na VPS quando não há
terminal local disponível. Não lê/reutiliza/exporta chave SSH existente. A chave
privada permanece protegida na pasta de bootstrap até o proprietário decidir
sobre backup/remoção; não é instalada no runtime nem publicada no GitHub como
arquivo. Não usar cat ou enviar chave/código de login ao chat.

O helper não instala a confiança pública em seu path ativo, não cria contas,
não muda SSH/sudo, não executa Docker e não habilita workflow de deploy. Se já
existe secret/variable ou pasta de chave, aborta sem sobrescrever. Se falhar depois
de algum upload, preserva material/configuração parcial: diagnosticar e retomar
sem gerar chave diferente. O proprietário confirmou a configuração; os testes
do helper usam cliente gh falso, OpenSSL real e pastas temporárias.

## Configuração reportada pelo proprietário

O helper executado na VPS retornou NOOX_TEST_SIGNING_CONFIGURED. Fingerprint
público informado pelo proprietário:
`587cffc8c9bcd05a68789b825f2bcddfe8694c72ee4f97ca65423e191eef973c`.
Isso confirma o resultado reportado da configuração; a chave privada não foi
solicitada nem recebida pelo Codex. A primeira imagem foi construída em test,
e o recibo foi verificado contra esse pin independente no sandbox e na VPS.

O artifact do build assinado inclui também noox-test-image.public.pem. Essa chave
é pública e não define confiança sozinha: seu fingerprint deve coincidir com o
pin do proprietário. O runtime continua usando confiança root local, sem aceitar
uma chave fornecida pelo chamador como novo pin.

## Autenticação de leitura do futuro runtime

O método Ed25519 exige cliente de metadados explícito: ausência de cliente não
usa implicitamente uma sessão gh existente. O runtime monta `github-metadata.js`
com token fornecido para a operação, binário gh isolado e diretório root vazio.
Somente duas consultas GET a github.com são permitidas. Não reutiliza o perfil
administrativo do bootstrap nem herda tokens, debug, configuração Git ou proxy do
processo controlador. A VPS atual usa conexão pública direta; um proxy futuro
exigirá configuração explícita revisada, não herança do ambiente do chamador.
Token temporário com escopo mínimo e transporte por stdin ainda precisam ser
integrados ao job/entry point; nenhum token novo deve ser cadastrado nesta etapa.
