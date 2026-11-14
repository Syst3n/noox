# Plano de separação de identidades e bootstrap

Documento do bootstrap de transporte, ainda não ativado. A preparação de assinatura,
ferramentas isoladas e runtime inativo já foi executada pelo proprietário;
[OWNER-SETUP.md](OWNER-SETUP.md) registra a evidência atual.
A publicação deste plano e do relatório no PR privado foi autorizada pelo proprietário. Não constitui instrução para ativar sudo.

## Decisão: preservar o UID/GID dos dados

As consultas fornecidas pelo proprietário confirmaram nooxdeploy e node no
contêiner TEST com UID/GID 1000, além do mount TEST já identificado. Modos 0700
não separam processos com o mesmo UID. Sudo negado não retira o acesso de um
usuário aos arquivos que lhe pertencem.

Preservar UID/GID 1000 da aplicação e dos dados. Não executar chown, usermod -u,
usermod -g ou mudança de nome da conta atual. Esses IDs podem ser usados por
outros contêineres, inclusive MAIN, e isso não foi inspecionado. Não tocar neles.

Preparar uma nova conta de transporte/implantação, proposta `nooxdeploy-ci`, com
UID e grupo privado distintos de 0 e 1000, sem grupos suplementares e sem acesso
ao socket Docker. Confirmar ausência de conta/grupo preexistente antes de criar;
se houver colisão, abortar e revisar, nunca reutilizar automaticamente.

O runtime agora recusa identidade de implantação ausente, UID/GID da aplicação,
grupo suplementar, grupo primário inesperado e GID do socket Docker. A verificação
é só leitura; não cria conta nem concede permissões. Todos os entry points remotos
continuam bloqueados.

## Sequência de implantação inicial a completar e aprovar

1. A suíte de transação já cobre deploy, falhas de stop/rename/create/start/health,
   rollback, SIGKILL por fase e reconciliação em Docker local, com transporte de
   sandbox. Ainda validar o entry point/paths/conta privilegiados reais no ambiente
   de instalação e o recibo da imagem real assinado pela chave definitiva antes de
   ativar acesso. O método Ed25519 só requer gh api, não gh attestation.
2. Criar a conta nova e grupo privado somente depois da revisão do instalador;
   senha bloqueada, acesso SSH dedicado com chave nova e verified host key.
   Não copiar chave privada da VPS. Não adicionar conta ao grupo Docker/sudo.
   [ACCOUNT-PREPARATION.md](ACCOUNT-PREPARATION.md) prepara inicialmente uma conta
   expirada, senha bloqueada, shell nologin e home root vazio, sem chaves ou sudo.
   Essa preparação inativa é anterior à instalação/ativação do transporte.
3. Instalar chaves públicas, forced command, journal, lock e executor em caminhos
   root-owned dedicados e versionados. Não sobrescrever wrappers legados ou
   ativar regras sudo existentes. Arquivos de chave pública precisam ser legíveis
   pelo sshd na configuração escolhida; não presumir permissões sem testar login.
4. Preservar os backups existentes por ID. Tirar snapshot dos dados TEST com ele
   inativo e comprovar restauração no sandbox antes de trocar a primeira imagem.
   Novo TEST usa dados atuais, guard read-only, UID/GID 1000, init e limites já
   planejados. Não adotar o contêiner legado somente adicionando labels.
5. Com nova conexão restrita testada, desautorizar o caminho de deploy antigo
   para SSH, preservando cópias de configuração para recuperação. Não remover a
   conta UID 1000 nem mudar dados. Não desligar acesso root/administrativo usado
   pelo proprietário, não alterar MAIN e não aplicar regra SSH global sem revisão.
   O sudo antigo permanece negado durante toda a migração.
6. Só após testes e revisão, conceder à conta nova regra sudo exata para o novo
   executor, sem shell genérico, wildcards amplos ou execução arbitrária. Validar
   launcher sem argumentos e validar SHA/digest/run/attempt no frame limitado
   recebido por stdin, antes de qualquer recuperação ou alteração de contêiner.
7. Proprietário configura secrets GitHub em escopo TEST; NOOX_TEST_USER aponta
   para a conta nova. Habilitar assinatura só com suporte comprovado. Deploy
   automático exige nova alteração explícita e revisada; job continua if:false.
8. Fazer primeiro deploy TEST supervisionado, confirmar health autenticado,
   digest/commit e isolamento, comprovar rollback e recuperação. Preservar o
   backup original e manter retenção destrutiva desabilitada até restauração real.

## Situação atual

- Conta/grupo novos nooxdeploy-ci 500:500 preparados inativos pelo proprietário.
  Dados, UID/GID 1000 antigos, SSH/sudo ativos e contêineres foram preservados.
- PRs #2 a #5 integradas somente em test. Proprietário concluiu a preparação inativa e
  a assinatura do recibo real. Transporte/entry point continuam pendentes;
  a preparação não habilita deploy.
- Não são necessários mais comandos na VPS para desenvolver os testes e o
  instalador de preparação. A execução futura do bootstrap terá aprovação própria.

## Ferramentas agora preparadas

[PREPARATION.md](PREPARATION.md) descreve o pacote e instalador que apenas grava
versão inativa. [SIGNING.md](SIGNING.md) registra a recusa real de atestação para
este repositório privado pessoal e a alternativa Ed25519 com confiança root
explícita. Chave dedicada, política root e Secret já foram configurados pelo
proprietário; o recibo da imagem real foi validado na VPS. Conta nova foi preparada
inativa; transporte continua pendente. O novo adaptador de leitura de metadados requer token
temporário explícito do futuro CI e não usa a autenticação administrativa inicial.
As bibliotecas de entrada/transporte em [TRANSPORT.md](TRANSPORT.md) preservam
todos os gates: parser e pipe testados não equivalem a sudo/SSH configurados.
O helper separado de conta não faz parte do pacote de runtime: pode mostrar plan
ou preparar uma identidade ainda sem acesso, sem selecionar versão ativa.

A observação pública do host TEST:22 passou contra o pin independente do
proprietário; isso não foi login. [SSH-CLIENT-KEY.md](SSH-CLIENT-KEY.md) prepara
somente a geração de chave nova de cliente e seu cadastro dedicado no GitHub,
mantendo conta/SSH/sudo/deploy inativos até a instalação restrita revisada.
