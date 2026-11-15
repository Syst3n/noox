Estado posterior: o proprietário confirmou o upgrade 39d57b4 e a correção de
isolamento do gh em 21120c7. O runtime atual está em GH-STATE-ISOLATION.md.
O texto abaixo registra o diagnóstico e a preparação dessa etapa anterior.

# Histórico da compatibilidade do token de CI

A primeira implantação automática (run 43645373004) falhou no cliente com
CI_BUILD_TOKEN_REJECTED, antes do SSH. O build separado 43645372958 foi aprovado
e publicou sua imagem assinada; isso não representa deploy. O TEST anterior
continua em execução e respondeu HTTPS 401 sem autenticação.

O diagnóstico 43645501880 comprovou um token válido de 377 caracteres. Publicou
somente comprimento e classes de caracteres, sem valor/prefixo/claims. A API do
GitHub aceitou o token. O CI 43646562570 também validou esse token com a função
corrigida. O limite histórico era 255 e não aceitava ponto/hífen.

A validação é compartilhada pelo cliente, protocolo e adaptadores root. Agora
aceita 20–2048 caracteres ASCII alfanuméricos/ponto/hífen/underscore e recusa
controles, espaços e pontuação extra. Não interpreta claims ou confia em formato:
assinatura Ed25519, contexto HEAD/run concluído e identidade da imagem continuam
obrigatórios. Tokens permanecem fora de argv, artifacts e ambiente da aplicação.

O runtime root é imutável e não se atualiza por pedido do CI. Por isso a correção
exige mais um bootstrap owner-only, com fonte e hashes fixados, antes de integrar
#14 em test. Não exige chave nova nem autenticação administrativa nova.

Fonte alvo: 39d57b4c147bbaeee4b96150343657cda80440f8. O upgrade verifica os hashes
dos 23 arquivos da fonte anterior, conserva a release e salva a evidência ready
antes da desativação. Arquiva o registro desativado antes de instalar o novo.
Falha/interrupção conserva evidências e permite retomar o mesmo comando; a
aplicação não é reiniciada e seus dados não são alterados. Há desativação
administrativa e recuperação de transação sem token/GitHub.

506 testes locais passaram antes dos três casos adicionais do bootstrap. O
ensaio Ubuntu com SSH/sudo reais passou na fonte alvo (run 43647089182), após a
fixture reproduzir o /opt root:root 0755 confirmado pelo proprietário. O runner
tinha /opt 0777; a fixture restaura seu modo original ao terminar. A checagem
produtiva não foi relaxada. Os testes incluem seis pontos de SIGKILL no upgrade,
recusa de fonte alterada/transação pendente e preservação do lock de admissão.

Instalação nova na VPS, consulta externa com o pin novo e implantação efetiva
continuam pendentes. Retenção de exclusão continua desativada e MAIN não é
alterado por este procedimento.
