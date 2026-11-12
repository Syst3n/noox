# Protocolo e entrada restrita — preparação sem ativação

`request-protocol.js`, `root-entry.js` e `send-request.js` implementam bibliotecas
para o futuro transporte TEST. Seus CLIs continuam recusando execução com
`NOOX_TEST_V2_EM_PREPARACAO`. O forced command valida a chamada literal e também
recusa execução. Não há launcher instalado, regra sudo, conta ou job habilitado.

## Contrato único

O comando SSH é exatamente `noox-test-deploy`, sem argumentos, espaços adicionais
ou shell encaminhado. O futuro sudo chama um launcher root de caminho fixo e
sem argumentos; SHA/digest/run/attempt não entram na linha de comando.

Um único JSON canônico, terminado por LF, trafega em stdin com limite de 16 KiB e
10 segundos até EOF. Contém versão, propósito `noox-test-deploy-request-v1`, SHA,
digest, run/attempt, envelope assinado e token explícito de metadados. O encoder
define ordem dos campos. O decoder recusa campos extras/duplicados, BOM, UTF-8
inválido, outro JSON, CRLF, whitespace alternativo, corpo incompleto e excesso.
Não aceita terminal interativo. Nenhum corpo inválido é reproduzido em erros.

A estrutura do envelope e o contexto assinado precisam corresponder ao pedido;
isso não prova a assinatura. Root ainda verifica Ed25519 com sua chave local e
consulta HEAD/workflow/run/attempt antes de ler/reconciliar o journal ou operar
contêineres. A obtenção do lock e as leituras de configuração/identidade são
anteriores a essa verificação. Pedido recusado não libera marker de transação
pendente. Recuperação administrativa separada continua sendo operação root;
não é um comando remoto sem autenticação.

## Entrada root proposta

`handleRequest` exige root, nenhum argumento e identidade sudo `nooxdeploy-ci`.
UID/GID devem corresponder à conta isolada verificada no host, não podem ser 0
ou 1000 e não são escolhidos pelo pacote. Só depois de ler/validar o pedido e
conferir o chamador monta o runtime com token explícito e executa a transação.
Opções injetadas são biblioteca de teste, não flags ou variáveis de ativação.

O launcher futuro precisa selecionar Node 22 e release aprovados por caminhos
root fixos e limpar o ambiente, especialmente NODE_OPTIONS/NODE_PATH, antes de
iniciar Node. Somente os campos SUDO_USER/UID/GID gerados pelo sudo devem compor
o contexto do chamador. A regra sudo futura deve permitir só esse launcher, sem
argumentos, SETENV, shell genérico ou wildcards. A configuração deve excluir
registro de stdin para esse comando, pois o corpo contém credencial temporária.
Nenhum desses arquivos/regras é criado por esta revisão.

## Cliente proposto

`sendRequest` usa `/usr/bin/ssh`, configuração `/dev/null`, usuário fixo
`nooxdeploy-ci`, host DNS/IPv4 e porta explícitos. Exige chave privada e
known_hosts regulares, canônicos, sem hardlink/symlink e pertencentes ao usuário
do runner; chave privada não pode ser acessível por grupo/outros. A chave de host
precisa ser verificada pelo proprietário antes de criar o arquivo conhecido.
Não há aceitação automática, ssh-keyscan como confiança, agente encaminhado,
proxy, multiplexação, senha, TTY, shell local ou configuração SSH herdada.

O corpo segue pela pipe em memória para stdin do SSH; o token não entra em argv,
ambiente SSH, arquivo ou logs da aplicação. Apenas o gh remoto recebe token no
ambiente de seu processo filho. Testes e mensagens não expõem stderr bruto.
Erros de transporte, timeout ou resposta inválida retornam resultado não
comprovado: não há retry automático, pois a transação remota pode ter avançado.
Uma resposta aceita contém somente sucesso, SHA/digest esperados e container ID.

## Fluxo de CI ainda necessário

O run assinado precisa estar `completed/success`. Um job `needs` dentro do mesmo
run de build ainda encontraria o run em andamento; o placeholder atual
`deploy-test` não deve ser ativado para contornar essa regra. O futuro transporte
precisa de execução separada após conclusão, com token temporário
`contents: read`/`actions: read`. Não afrouxar `validateRun` nem mover código para
MAIN para fazer o fluxo funcionar. A integração/acionamento desse fluxo, escopo
de leitura do registry privado e provisionamento SSH continuam pendentes.

## O que os testes comprovam

Há roundtrip de bytes por pipe real entre processos, parser root com identidade
injetada e assinatura Ed25519 real com chave descartável; metadados GitHub e
retorno de deploy são fixtures. São testados timeout/erro/overflow, resposta
adulterada, configuração recusada, credencial fora de argv/env do SSH, recusa de
chamador e sanitização. Isso não é sessão SSH real, validação de sudo/sshd na VPS,
uso de token real ou ativação root. A suíte Docker separada cobre transação e
recusa de assinatura antes da recuperação, com recursos descartáveis.
