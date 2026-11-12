# Ensaios de transação com Docker local

Executar na raiz, depois da instalação das dependências da aplicação e pull da
imagem oficial `node:22-bookworm-slim`:

```sh
node deploy/test/tests/transaction-docker.js
```

A suíte não faz parte do glob `*.test.js`; os dois workflows a chamam explicitamente
com prazo de 10 minutos. Exige daemon local acessível, Node 22 e pelo menos 3 GiB
livres para os recursos temporários. Usa somente o socket local explícito,
ignorando seletores de Docker remoto herdados. Não usa nem altera a VPS.

## O que é real

- Contêineres executam a aplicação Express, autenticação e guard atuais, por
  UID/GID 1000, com init, limites/capabilities e marker somente leitura.
- Criação, start, stop, rename, consulta de processos, HTTP, persistência e
  restauração ocorrem no daemon real. Imagens fixture são construídas localmente
  a partir de Node 22 e dependências já instaladas, sem RUN com rede.
- O executor usa o núcleo e o adaptador Docker versionados, journal com fsync
  em disco e flock entre processos. Cada deploy e reconciliação roda em processo
  filho novo. SIGKILL acontece depois de operações reais e antes da próxima fase.
- São verificadas exclusão concorrente, recusa HTTP 503 de start durante a troca, identidade do contêiner restaurado,
  remoção do bloqueio somente após health e preservação do estado/mídia sintética.
- O caso HTTP 500 executa um servidor defeituoso real no candidato; o health do
  adaptador falha e restaura a aplicação anterior autenticada.

## Isolamento e limites do transporte de teste

`transaction-sandbox.js` é exclusivo dos testes e nunca é importado pelo runtime.
Ele traduz nomes lógicos para nomes aleatórios, paths canônicos para pastas
mkdtemp e referências lógicas para IDs imutáveis de imagens fixture locais.
Antes de retornar inspect ao adaptador, confere dono operacional pelo label da
sessão, ID físico, image ID, mounts temporários e network mode **none**. Só então
traduz esses campos para a representação esperada pela política de produção.
Os demais campos de isolamento são dados reais do inspect.

Isso exercita a transação real em nomes/volumes descartáveis. Não valida o
provisionamento dos paths root reais, a nova conta SSH/sudo ou a assinatura de
imagens. Não é um build do Dockerfile completo do Noox: FFmpeg não é instalado na
fixture e nenhuma mídia é transmitida. O teste de processo ffmpeg usa um processo
Node com esse nome para testar o bloqueio, sem iniciar streaming.

A referência lógica usa o ID da configuração da imagem local como identificador
sintético. Pull GHCR e atestação são seams explicitamente substituídos; a checagem
local confirma ID e label revision da fixture. Isso NÃO comprova digest OCI de
registry ou proveniência assinada. Esses critérios continuam obrigatórios no
runtime de produção e não foram flexibilizados para acomodar os testes.

## Cenários

24 cenários: assinatura alterada recusada antes de stop e diante de journal
pendente (sem recuperar, remover marker ou alterar seus bytes); sucesso;
falhas injetadas de stop/rename/create/start/health e três
fases do journal; HTTP 500 real; rollback falho seguido de nova recuperação;
SIGKILL após prepared, stop, rename, replaced, create, created, start e committed;
recusa com desired ativo; recusa com processo ffmpeg; cinco deploys sucessivos
com arquivamento, backup original preservado e retenção sem exclusão.

Em todos os casos recuperados são conferidos o modo finish, um sentinel de estado
e os bytes de um arquivo de mídia sintético. Isso não comprova recuperação de
migrações de esquema ou de uma queda de energia. O teste de committed mantém o
candidato aprovado; os outros pontos restauram o anterior.

## Recursos e limpeza

Todos os recursos têm label de sessão e nomes exclusivos. O transporte recusa
IDs de outra sessão; a limpeza reinspeciona identidade antes de remover somente
seus contêineres. Tags fixture só são removidas após conferir label da suíte.
Não há prune, remoção por prefixo sem inspeção ou comando sobre MAIN/TEST reais.
O helper de propriedade usa uma única pasta de dados temporária e rede none;
serve para runners cujo UID difere de 1000, sem alterar contas ou dados do host.

A suíte para no primeiro erro e tenta limpar seus recursos. Após SIGKILL do
executor, o controlador continua e recupera; após SIGKILL do controlador inteiro,
a limpeza não é garantida. Nesse caso, inspecionar os labels de sessão antes de
qualquer ação. Não usar prune global. Build cache pode permanecer no daemon.

Para repetir somente um cenário durante diagnóstico:

```sh
NOOX_TRANSACTION_CASE='actual HTTP 500' node deploy/test/tests/transaction-docker.js
```

A seleção afeta somente a suíte de teste, nunca o CLI ou o deploy remoto.
