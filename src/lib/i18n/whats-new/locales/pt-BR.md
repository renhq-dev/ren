---
version: 0.7.0
locale: pt-BR
sourceDigest: 041dd45b7ab214fd15f474033e3a91bccc56950df68a3fd18017430ec8e48ae5
---

### Adicionado

- **Fluxos de trabalho nativos:** execute fluxos de trabalho JavaScript reutilizáveis no QuickJS com replay durável em SQLite, reutilização de workers entre locais, histórico e retomada persistentes, veredictos e resultados brutos, progresso ao vivo na Barra lateral direita e na linha do tempo e a habilidade integrada `ren-workflow`.
- **Enxames nativos:** coordene threads pares em um único worktree em um quadro SQLite por host com commits Git serializados, diálogo de quadro responsivo, inspeção de pares em segundo plano e resumo de bloqueios do coordenador nas barras laterais esquerda e direita.
- **Hosts gerenciados e atualizações em frota:** distribua runtimes de host assinados e notarizados para Apple silicon e Linux com reversão automática, configuração integrada no Mac (Usar este Mac) e migração de npm no `ren.app`, atualizações iniciadas pelo usuário quando ocioso e controle de atualizações em frota multi-host em Configurações › Hosts.
- **Checklists ao vivo e salto para a resposta:** inspecione a checklist ao vivo do turno ativo em um popover recolhível na linha de status e salte direto para o início da última resposta em threads longas.
- **Troca de host primário no Mac e Barra lateral direita dividida:** escolha e memorize um host primário remoto em Configurações › Hosts no `ren.app` e navegue por Iniciado por separadamente de Subagentes na Barra lateral direita.
- **Threads singleton e reutilização de workspaces locais:** evite a criação concorrente duplicada de threads com `singletonKey` em `create_agent` e reutilize diretórios locais existentes com `reuseExisting` em `create_workspace`.

### Alterado

- **Migração para Solid 2 e reatividade mais estrita:** o frontend migrou para Solid 2.0.6 com derivação de estado na primeira renderização, reconciliação estável de listas, medição de texto e abas antes da primeira pintura e menos trabalho reativo na linha do tempo, no compositor e nas linhas de atividade.
- **Daemon sincronizado com Paseo `v0.23.3`:** pagina a descoberta e o histórico de threads por consultas SQLite indexadas, reduz a amplificação de escrita no SQLite em atualizações de threads, abre conexões de chamada de plugins sob demanda, compartilha links diretos de convite quando um listener loopback vem primeiro e permite que plugins criem workspaces sem projeto.
- **Cabeçalho fosco da área principal e cartões de leitura unificados:** redesenha o cabeçalho de vidro fosco da área principal com desfoque de borda refinado e medidor de contexto somente em anel, unifica espaçamento e controles de cópia em cartões de fluxos, mensagens e barra lateral, recolhe por padrão os cartões de fluxos na barra lateral e define `render_visual` no modo estático por padrão.
- **Voo do teclado no iOS e entrega de avisos de serviço:** aprimora o voo nativo do teclado no iOS com fechamento interativo na rolagem e recuperação assíncrona de foco no compositor, direciona avisos de fluxos de trabalho e serviços para turnos ativos sem varrer prompts humanos na fila e adiciona tratamento persistente de `Enter` no compositor.

### Corrigido

- **Rolagem da linha do tempo, streaming e estabilidade de foco:** o acompanhamento automático e a rolagem suave cedem imediatamente ao toque e à roda nativos, deslizes interrompidos e reduções de tamanho estabilizam sem saltos, linhas de ferramentas ao vivo, checklists e foco permanecem estáveis entre atualizações e trocas de thread e campos compostos ficam protegidos contra anéis de foco duplos.
- **Avisos offline de hosts, pré-visualizações e confiabilidade do compositor:** unifica avisos de desconexão de hosts preservando atividades e linhas do tempo em cache nas reconexões, recupera o botão Enviar e o seletor de local ao criar threads no iOS, mantém o compositor estável ao encerrar o ditado e abre corretamente links simbólicos entre diretórios, vídeos de pares e links relativos na linha do tempo.
- **Harnesses, entrega de mensagens e durabilidade do daemon:** salva envios diretos antes de carregar o histórico preservando recibos reenviáveis e a ordem de trocas de harness retidas por Parar, mantém prompts enfileirados avançando em harnesses sem modos, rebobina threads após coleta de execução ociosa, renova a autenticação expirada de uso do Codex em HTTP 401 e separa assentos do Codex Business, além de corrigir recarga/desarquivamento/retomada de provedor personalizado no Codex, falhas na preparação de consultas do Claude, condução de turnos autônomos do OMP, opções de esforço do CodeBuddy ACP e argumentos sobrescritos de ACP.
- **Fluxos de trabalho, enxames e empacotamento:** reinicia fases em laço de fluxos com títulos de workers sincronizados e leituras entre threads, fixa commits de enxames na branch Git ativa, mantém arquivos de host do macOS livres de metadados AppleDouble e permite executar `pnpm run deploy` a partir de worktrees vinculados do checkout proprietário.
