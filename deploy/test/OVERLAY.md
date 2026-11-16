# PNG compartilhado nas lives do TEST

No painel, abra Configurações → Imagem na live. Ao selecionar um PNG de até 30 MB e 4096 × 4096 pixels, a prévia aparece imediatamente no navegador. A seleção não envia nem aplica a imagem à live: use Enviar PNG para salvá-la. Escolha um dos quatro cantos e um tamanho máximo entre 10% e 30% do vídeo; salve os ajustes e use Preparar vídeo com PNG. Quando aparecer Pronto, Twitch e YouTube podem ser iniciados separadamente usando a mesma cópia preparada. A transparência e a proporção da imagem são preservadas. A prévia do painel ilustra a posição, sem simular o vídeo original.

## Processamento e transmissão

Não há recodificação durante as lives: as duas saídas continuam com H.264 por cópia. A composição é feita antes, em uma única cópia MP4 compartilhada. A preparação é um trabalho de segundo plano com uma thread por estágio do FFmpeg, prioridade nice 19 e execução intercalada (50 ms ativa / 150 ms pausada), aproximadamente 25% de um núcleo. Isso reduz a disputa por CPU; não é uma reserva exclusiva de recursos nem garantia de latência da VPS. A preparação pode levar mais tempo que a duração do vídeo, conforme conteúdo e carga da máquina.

O original não é modificado nem apagado. O áudio AAC é copiado para o MP4 preparado. O vídeo preparado usa H.264 até 1080p e limite de 6 Mbps; a codificação pode alterar a qualidade em relação ao original. Arquivos sem áudio continuam compatíveis com a inserção de silêncio feita ao iniciar uma saída. As configurações de loop/finalização e os controles independentes das plataformas permanecem iguais.

A imagem, canto, tamanho ou seleção de outro MP4 invalidam a preparação anterior. Desativar o PNG permite usar o original imediatamente; reativar os mesmos ajustes pode reutilizar a cópia existente. As mudanças de imagem e preparação exigem que as duas saídas do TEST estejam paradas. Elas não param transmissões automaticamente e não operam o MAIN.

## Persistência, cancelamento e limites

Configuração em data/overlay.json; PNGs normalizados e cópia derivada em data/overlay/. O cache é identificado pela imagem, ajustes e identidade/tamanho/modificação do MP4. Publicação dos arquivos e da configuração é atômica; falha de gravação conserva a cópia anteriormente válida. Apenas caches derivados e temporários próprios do módulo são removidos, sem apagar originais, snapshots ou backups de contêineres.

A preparação pode ser cancelada no painel, inclusive enquanto o TEST está marcado para atualização. Durante a preparação, o guard mantém o TEST ocupado para impedir substituição do contêiner. Reiniciar encerra o trabalho parcial; uma cópia já preparada permanece disponível. O módulo verifica espaço livre antes e durante o trabalho, reserva 512 MB, limita o resultado a 8 GiB e encerra trabalhos acima de 24 horas. O progresso permanece abaixo de 100% até a validação e publicação do resultado.

PNGs de até 30 MB e 4096 × 4096 pixels são conferidos por assinatura e dimensões e decodificados/normalizados com formato e protocolos de arquivo restritos, sem metadados de origem. A cópia normalizada cabe em 1024 × 1024 pixels, preserva a proporção e a transparência e não amplia imagens pequenas. O Node lê apenas os 33 bytes de cabeçalho da entrada; a prévia local também usa uma miniatura para arquivos grandes. O visitante vê a configuração e a imagem, mas não pode enviar, configurar, preparar ou cancelar. Todas as mutações mantêm autenticação e proteção de origem.

## Validação

Testes HTTP com FFmpeg real verificam transparência e pixels nos quatro cantos, preservação de áudio/original, cache compartilhado nas duas saídas, transmissão por cópia, persistência, cancelamento durante drain, prioridade de segundo plano e pausas do processo, rollback em falha de configuração, limites de PNG e permissões do visitante. Os fixtures de HTTP/Docker incluem o mesmo módulo que a imagem de produção. A validação do navegador cobre envio, canto/tamanho, conservação de edições durante polling, preparação, visualização e layouts de computador/celular com a CSP ativa.
