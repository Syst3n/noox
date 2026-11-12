# Observação da chave pública do host SSH

A conta `nooxdeploy-ci` já foi preparada inativa pelo proprietário na VPS. Antes
de criar uma credencial de cliente, precisamos conferir o destino de rede e fixar
a chave pública do servidor por canal independente. Domínio web/TLS não define
confiança SSH. A porta configurada reportada pelo proprietário é 22.

O fingerprint esperado deve vir da chave **pública** local da VPS:

```sh
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub -E sha256
```

Não obter o pin esperado de ssh-keyscan. Não ler/copiar a chave privada do host,
reutilizar a chave de assinatura Ed25519 ou instalar authorized_keys nesta etapa.
Esse fingerprint do host tem propósito diferente do fingerprint de assinatura da
imagem e da futura chave de autorização do cliente CI.

## Probe preparado

`ssh-host-probe.js` só permite `test.noox.livesysten.tech:22`, chave ssh-ed25519 e
pin independente no formato SHA256 do OpenSSH. Executa somente ssh-keyscan com
ambiente limpo, sem agente/credenciais, limite de 20 s e 64 KiB. Não faz login nem
executa comando remoto. Recusa chave divergente, alvo/tipo inesperados, blob
malformado, dados extras, erros e resultados mistos de múltiplos endereços.

A configuração `deploy/test/ssh-host.json` contém exatamente version,
host, port e fingerprint. O proprietário forneceu o fingerprint público local
`SHA256:HLDg33r6E1RTotvaAM8Z7DfNQVy3AhaCvqNeSdH8kUk` (ED25519), usado como pin
independente antes da observação de rede. O workflow dedicado só dispara por mudança desse arquivo na
branch `codex/noox-test-ssh-host-probe`; ausência de configuração não é sucesso
de rede, pois o probe não é iniciado. O contexto CLI é restrito a esse push no
repositório correto. Não há workflow_dispatch ou mudanças em MAIN para acioná-lo.

Depois de observar correspondência com o pin, o probe produz apenas check.json
e known_hosts públicos num artifact separado. Não define/atualiza pin por conta
própria, não cria cliente/chave SSH, não abre shell, instala sudo ou ativa deploy.
Não usa os secrets do TEST nem a sessão gh administrativa da VPS.

## Limites da evidência

Keyscan observa a chave anunciada, sem autenticar uma sessão ou demonstrar posse
da chave privada. O resultado se chama NOOX_SSH_HOST_KEY_MATCHED e registra
authentication: not-attempted. A futura conexão SSH com StrictHostKeyChecking
terá de verificar assinatura do host e login restrito antes de qualquer ativação.
O teste não valida firewall administrativo, conta, sudo, health ou restauração.

13 testes locais adicionais passam, incluindo fingerprint comparado com
ssh-keygen real e chave pública descartável, validação do alvo/pin/blobs, recusa
de respostas mistas, limites, ambiente sem credenciais e erros sanitizados.
As respostas keyscan da suíte são fixtures. A observação real separada passou no
run `43144396177`, commit `9be52883a8af194ec2a52bfc266f8a8558f22aad`.
O artifact `13911460236` teve ZIP, inventário e fingerprint conferidos, incluindo
ssh-keygen independente do verificador Node. `ssh-host.known_hosts` contém somente
a linha pública verificada desse artifact. A prova segue sem autenticação/login.

[SSH-CLIENT-KEY.md](SSH-CLIENT-KEY.md) prepara uma chave nova de cliente em etapa
separada, sem instalar autorização no servidor ou reutilizar a chave do host.
