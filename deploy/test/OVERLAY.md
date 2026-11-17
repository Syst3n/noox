> A ativação/desativação durante a live foi atualizada: veja [LIVE-PNG.md](LIVE-PNG.md). Os bloqueios abaixo continuam válidos para trocar arquivos, canto/tamanho e preparar mídias.

# PNG compartilhado nas lives do TEST

No painel, abra Configurações → Imagem na live. Ao selecionar um PNG de até 30 MB e 4096 × 4096 pixels, a prévia aparece imediatamente no navegador. A seleção não envia nem aplica a imagem à live: use Enviar PNG para salvá-la. Escolha um dos quatro cantos e um tamanho máximo entre 10% e 30% do vídeo; salve os ajustes e use Preparar vídeo com PNG. Quando aparecer Pronto, Twitch e YouTube podem ser iniciados separadamente usando a mesma cópia preparada. A transparência e a proporção da imagem são preservadas. A prévia do painel ilustra a posição, sem simular o vídeo original.

## Processamento e transmissão

Não há recodificação durante as lives: as duas saídas continuam com H.264 por cópia. A composição é feita antes, em uma única cópia MP4 compartilhada. A preparação é um trabalho de segundo plano com uma thread por estágio do FFmpeg, prioridade nice 19 e execução intercalada (50 ms ativa / 150 ms pausada), aproximadamente 25% de um núcleo. Isso reduz a disputa por CPU; não é uma reserva exclusiva de recursos nem garantia de latência da VPS. A preparação pode levar mais tempo que a duração do vídeo, conforme conteúdo e carga da máquina.

O original não é modificado nem apagado. O áudio AAC é copiado para o MP4 preparado. O vídeo preparado usa H.264 até 1080p e limite de 6 Mbps; a codificação pode alterar a qualidade em relação ao original. Arquivos sem áudio continuam compatíveis com a inserção de silêncio feita ao iniciar uma saída. As configurações de loop/finalização e os controles independentes das plataformas permanecem iguais.

A imagem, canto, tamanho ou seleção de outro MP4 invalidam a preparação anterior. Desativar o PNG permite usar o original imediatamente; reativar os mesmos ajustes pode reutilizar a cópia existente. Trocar o arquivo da imagem, canto/tamanho ou preparar mídias exige que as duas saídas do TEST estejam paradas; a visibilidade pode ser alterada durante uma live iniciada com as variantes preparadas. Elas não param transmissões automaticamente e não operam o MAIN.

## Persistência, cancelamento e limites

Configuração em data/overlay.json; PNGs normalizados e cópia derivada em data/overlay/. O cache é identificado pela imagem, ajustes e identidade/tamanho/modificação do MP4. Publicação dos arquivos e da configuração é atômica; falha de gravação conserva a cópia anteriormente válida. Apenas caches derivados e temporários próprios do módulo são removidos, sem apagar originais, snapshots ou backups de contêineres.

A preparação pode ser cancelada no painel, inclusive enquanto o TEST está marcado para atualização. Durante a preparação, o guard mantém o TEST ocupado para impedir substituição do contêiner. Reiniciar encerra o trabalho parcial; uma cópia já preparada permanece disponível. O módulo verifica espaço livre antes e durante o trabalho, reserva 512 MB, limita o resultado a 8 GiB e encerra trabalhos acima de 24 horas. O progresso permanece abaixo de 100% até a validação e publicação do resultado.

PNGs de até 30 MB e 4096 × 4096 pixels são conferidos por assinatura e dimensões e decodificados/normalizados com formato e protocolos de arquivo restritos, sem metadados de origem. A cópia normalizada cabe em 1024 × 1024 pixels, preserva a proporção e a transparência e não amplia imagens pequenas. O Node lê apenas os 33 bytes de cabeçalho da entrada; a prévia local também usa uma miniatura para arquivos grandes. O visitante vê a configuração e a imagem, mas não pode enviar, configurar, preparar ou cancelar. Todas as mutações mantêm autenticação e proteção de origem.

## Validação

Testes HTTP com FFmpeg real verificam transparência e pixels nos quatro cantos, preservação de áudio/original, cache compartilhado nas duas saídas, transmissão por cópia, persistência, cancelamento durante drain, prioridade de segundo plano e pausas do processo, rollback em falha de configuração, limites de PNG e permissões do visitante. Os fixtures de HTTP/Docker incluem o mesmo módulo que a imagem de produção. A validação do navegador cobre envio, canto/tamanho, conservação de edições durante polling, preparação, visualização e layouts de computador/celular com a CSP ativa.


## Biblioteca de vídeos e imagens

A aba Biblioteca reúne Vídeos e Imagens. O Studio separa os controles em dois cards: Vídeo da live e Imagem na live. O primeiro concentra a escolha do MP4; o segundo reúne seleção de PNGs, ativação/desativação, canto/tamanho e preparação/cancelamento do vídeo com PNG. Biblioteca permite apenas visualizar e excluir arquivos. Os envios de MP4 e PNG ficam em Configurações, junto com a prévia local do arquivo antes do envio. Os ajustes de canto/tamanho ficam no Studio. Imagens anteriores em `overlay/logo-<sha256>.png` são descobertas automaticamente; nomes de novos envios são persistidos em `overlay/images.json`. Envios com o mesmo conteúdo normalizado reutilizam a mesma imagem. As miniaturas exigem sessão e ficam disponíveis ao acesso somente de visualização.

O administrador seleciona os PNGs no Studio e pode excluí-los na Biblioteca, inclusive a imagem ativa, ou excluir todas as imagens com confirmação. Excluir a ativa desativa a sobreposição e remove sua cópia preparada, preservando os vídeos de origem. Trocar a imagem exige uma preparação válida para a nova combinação antes de iniciar as saídas.

Vídeos selecionados e o primeiro `data/video.mp4` também podem ser excluídos, individualmente ou em conjunto, com confirmação. Ao excluir o selecionado, outro vídeo restante é selecionado; sem vídeos, a seleção fica vazia até novo envio. Cópias preparadas são descartadas quando necessário. Só arquivos da biblioteca são removidos; configurações, credenciais, snapshots e arquivos não gerenciados são preservados.

Todas as exclusões e trocas de PNG exigem as duas saídas do TEST paradas, sem início/reconexão desejada. Upload, preparação e outras gravações em andamento também bloqueiam operações concorrentes. O acesso de visualização não pode alterar nem excluir mídia. As rotas mantêm as proteções de sessão, origem e drenagem de implantação. A implantação e as alterações continuam restritas ao TEST; MAIN exige aprovação separada do proprietário.

A opção Usar PNG nas duas plataformas, no Studio, salva a ativação/desativação imediatamente. Com as variantes preparadas antes do início, pode ser alterada durante a live; o emissor alterna a variante sem encerrar a conexão. Sem preparação válida, o modo desativado usa o original e não permite ativar PNG em execução. A troca de vídeo também é salva diretamente no seletor do Studio. Os seletores respeitam os bloqueios de live. O controle de ativação pode ser usado durante a live preparada e mantém os bloqueios de gravação, preparação, atualização e acesso somente de visualização.
