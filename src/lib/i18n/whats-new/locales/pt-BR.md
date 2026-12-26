---
version: 0.3.0
locale: pt-BR
sourceDigest: 7d121bcbec0746d66dfb3204d8ab3db4094d57a0b1ff5529f17d5a08fb9356fd
---

### Adicionado

- **Modo de superfície Black:** escolha entre Slate e a nova superfície escura Black, com hierarquia de elevação reconstruída e visuais incorporados que se adaptam ao tema.
- **Árvore de subagentes e navegação de leitura unificada:** inspecione subagentes ativos, aguardando e concluídos (incluindo subagentes do harness e arquivados) em uma única árvore, navegue entre eles pela folha de leitura ou pelo Seletor rápido e volte pela pílula unificada de retorno na barra de título da thread.
- **Janela de novidades:** leia off-line as notas da versão em execução em Ajustes › Sobre ou no aviso de atualização da Barra lateral esquerda.
- **Árvore de arquivos do Git e ordem inteligente de diffs:** navegue por Alterações em árvore compacta ou lista simples pelo popover unificado de Visualização, ordene diffs com a ordem inteligente no seletor de ordenação e percorra diffs no celular com o navegador Git deslizável.
- **Atalho para arquivar thread:** arquive a thread atual pelo teclado, respeitando sobreposições abertas e mantendo a continuidade de foco.
- **Atualização automática do checkout principal inativo:** atualiza automaticamente o checkout principal de um projeto quando sua última thread ativa fica inativa.
- **Encaminhamento de CLI:** execute subcomandos do `ren-daemon` diretamente pelo `ren`.
- **Diagnósticos de harness não resolvidos:** exibe problemas pendentes de harness diretamente no popover de Uso.
- **Arrastar threads iniciando:** arraste e organize threads na Barra lateral esquerda enquanto elas ainda estão iniciando.

### Alterado

- **Experiência de nova thread:** usa a tela centralizada de Nova thread como estado vazio padrão com uma barra de local sem bordas, removendo a linha temporária de rascunho na barra lateral e seções passivas da barra lateral direita.
- **Blocos de mídia e visualizador unificado:** padroniza os blocos de anexos de imagem e vídeo aos limites da área principal, com visualizador de mídia unificado com zoom (incluindo zoom por trackpad no iOS) e retenção de foco por teclado.
- **Sistema de anel de foco em três níveis e ergonomia de teclado:** introduz um sistema de anel de foco em três níveis (controles em linha, painéis roláveis emoldurados e regiões roláveis delimitadas), tabindex itinerante em listas e menus, proteção contra Enter pressionado, anúncios ao vivo para cópias e confirmações e dicas que não bloqueiam cliques.
- **Trilho permanente discreto de cópia e interface refinada:** substitui botões de cópia exibidos ao passar o mouse por um trilho permanente discreto, aprimora o vidro flutuante Slate e o contraste AA, unifica emblemas de canto, exibe cartões editoriais de erro na linha do tempo e troca a marca de inicialização por um ícone de app usinado.
- **Desempenho de animações e renderização:** abre instantaneamente sobreposições acionadas pelo teclado com molas mais firmes no ponteiro, reduz recálculos de layout na linha do tempo, barras laterais, compositor e popovers e isola o rastreamento reativo para eliminar propagações O(N).
- **Reforço do servidor, hosts e camada nativa:** aplica políticas de segurança tipadas em rotas edge e mapas de comandos nativos, persiste `lastUsage` nas threads salvas, unifica a propriedade de configuração por host e aplica regras Rust/Clippy mais rígidas com bloqueios seguros contra falhas e testes de sincronização de ACL.

### Corrigido

- **Recuperação de desconexão durante o envio:** recupera mensagens em andamento após desconexões usando recibos, marcadores de fila e sinalizadores de rejeição em rede para que envios com falha nunca sejam confirmados por engano nem travem novas tentativas.
- **Continuidade de subagentes e linha do tempo:** mantém visíveis e navegáveis subagentes do harness com falha dentro de subagentes arquivados, remove o travamento da roda de rolagem para encadear a rolagem em detalhes aninhados de ferramentas, preserva a continuação de cota entre divisores e corrige oscilações de altura e barras laterais em prévias de vídeo.
- **Confiabilidade da barra lateral e configuração de hosts:** mantém a posição e os fixados das threads ao excluir uma pasta, tenta novamente ler configurações de hosts remotos ao reconectar e corrige a limpeza de pastas de rascunho entre abas.
- **Refinamentos de teclado, IME e toque:** mantém a continuidade do foco em transições assíncronas, diálogos e confirmações armadas (cancelando todas com um único Escape), protege a composição de IME e pressionamentos repetidos de Enter e garante áreas de toque separadas de altura total nas pílulas divididas no celular.
- **Visuais, terminais e mídia local:** ressincroniza paletas de terminais ao reconectar, isola URLs de imagens locais do visualizador em relação ao cache de miniaturas do WebKit, remove atributos data não confiáveis de Markdown e mantém sincronizados os esmaecimentos de rolagem em áreas de texto durante a digitação.
