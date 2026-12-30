---
version: 0.6.0
locale: pt-BR
sourceDigest: 6aff3428dcd534c5c7cf2ab3e7c66a14c3fb5658d6cf15bfdb0df63f13020118
---

### Adicionado

- **Contas alternativas de harness:** adicione, configure e entre em contas alternativas de harness com diretórios gerenciados, ambientes personalizados, formulários de salvamento explícito e atribuição de uso por conta em Configurações.
- **Abas de terminal instantâneas:** abra novas abas de terminal imediatamente e enfileire o que você digita enquanto o terminal se conecta, com Tentar novamente embutido em caso de falha.
- **Threads arquivadas e worktrees entre hosts no Seletor rápido:** navegue e pesquise threads arquivadas e worktrees unificados em todos os hosts conectados.
- **Renomeação do host primário:** renomeie o host primário em Configurações e sincronize seu nome de exibição entre os clientes.
- **Roteamento bidirecional de ferramentas por host:** roteie ferramentas de agente de volta por conexões autenticadas entre hosts com contexto bidirecional entre máquinas conectadas.
- **Restauração de threads em repouso e modelos de destino:** restaure configurações salvas do editor em threads em repouso com pré-carregamento de habilidades e exiba o modelo de destino nas etapas `create_agent`.
- **Descoberta dinâmica de harnesses e acompanhamento de cotas:** descubra modelos e opções de raciocínio do Claude Code diretamente da CLI ativa, verifique e atualize a CLI do Antigravity, leia a cota do Antigravity via `agy usage` e informe quando a cota premium do GitHub Copilot se esgotar.

### Alterado

- **Daemon sincronizado com o Paseo `v0.23.0`:** troque a emulação de terminal para Ghostty VT, migre espaços de trabalho, threads, recibos e segredos de contas gerenciadas para SQLite, pagine linhas do tempo com âncoras limitadas em vez de leituras completas do histórico, transmita coleções de heartbeats ao vivo e aplique registro, expiração e revogação de dispositivos em hosts diretos.
- **Atualizações de host e compatibilidade do iOS separadas:** separe avisos de novas versões do host das verificações nativas de compatibilidade do iOS (`minNativeApi`) e retire os builds do TestFlight das publicações por tag.
- **Revisão completa de microcopy e configuração:** alinhe terminologia e textos nos nove idiomas, agrupe ações de recuperação na configuração inicial e refine boas-vindas, trilhas de diálogo, formulários de Configurações e diagnósticos em painéis estreitos.
- **Streaming, teclado do iOS e animações mais suaves:** agrupe o aparecimento de palavras no streaming, libere animações interrompidas ou fora da tela, faça cache da geometria do visualizador e das gavetas, coordene as transições do teclado do iOS a partir da posição de repouso e reduza o trabalho na thread principal em sessões longas.

### Corrigido

- **Visualizações de imagem do Codex e mídia local:** integre itens `imageView` do Codex em etapas de leitura com instantâneos ao vivo por hash de conteúdo, respeite caminhos personalizados de `worktrees.root`, sirva `paseo-attachments` na mídia local e recupere respostas finais ausentes do Codex ao recarregar.
- **Estabilidade do teclado e do editor no iOS:** mantenha o editor estável quando sugestões recentes de colagem aparecem ou somem, publique o estado do teclado antes do redimensionamento e mantenha docks expansíveis alinhados.
- **Resiliência multi-host e quedas de pares:** mantenha subagentes em espera de forma limpa durante quedas de hosts remotos, preserve avisos aninhados, isole clientes roteados e envios e imponha procedência do host e validade de rotas em reconexões.
- **Confiabilidade de harnesses, ditado e interface:** preserve diretórios de conta durante o fallback de login, restaure downloads locais do ditado Parakeet v3 com supervisores serializados de worker, mantenha a última mensagem parada sob avisos no topo e redimensionamentos de sobreposição, ajuste instantaneamente as linhas selecionadas e proteja medições de rolagem e folhas com testes de fuzzing.
