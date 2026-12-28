---
version: 0.5.0
locale: pt-BR
sourceDigest: 7eb7a470a684ef447a82b9968e84c3afad79c102aa39cf97055f5e3aa1b8e8df
---

### Adicionado

- **Contexto multi-host e busca de locais entre hosts:** exiba o contexto do host em threads, Configurações, Git, terminais e pré-visualizações de arquivos, diferencie hosts de contas com um editor simplificado e navegue e pesquise locais em hosts conectados antes de escolher.
- **Padrões de projeto e checkout:** defina padrões por host para novas threads em projetos e checkouts (restritos a perfis salvos) e resolva um único projeto favorito global por rascunho.
- **Saúde da conexão e controle de delegação da barra lateral:** inspecione a saúde do link de hosts remotos e diagnósticos sanitizados, gerencie a delegação da barra lateral separadamente do roteamento de hosts e reproduza edições de pastas offline com aliases sequenciados e limites de lote.
- **Destaque de tokens alterados e filtro de espaços no Git:** destaque tokens modificados nas linhas de diff de Edição e Git, e mostre alterações de espaços em branco por padrão com um filtro persistente.
- **Controles de heartbeat na Barra lateral direita:** inspecione e execute heartbeats de threads diretamente em Segundo plano na Barra lateral direita.
- **Recuperação de prompts e destaque de mensagens recebidas:** recupere prompts anteriores no editor sem paginar a linha do tempo e destaque mensagens recebidas na thread assim que chegam.
- **Anexos MCP remotos e roteamento de ferramentas por host:** anexe arquivos do chamador a prompts MCP locais e remotos de threads e roteie as ferramentas `archive` e `cancel` para hosts remotos conectados.

### Alterado

- **Inicialização mais rápida, linha do tempo virtualizada e pacotes mais leves:** adie painéis secundários, resultados do seletor e visuais, divida a Barra lateral direita, limite caches de sessão, mantenha linhas virtuais da linha do tempo estáveis entre atualizações, coloque gavetas móveis fechadas em repouso no iOS, transmita relatórios de uso remotos por stream e reduza o empacotamento do daemon (excluindo a galeria de design em produção).
- **Fronteiras de falha reforçadas e autorização nativa de comandos:** endureça fronteiras de falha de analisadores, visuais, servidor e shell a partir de testes de fuzzing, verifique a autorização nativa de comandos com um visitante AST `syn` e exiba diagnósticos de falha copiáveis ao lado de Recarregar quando a inicialização falhar.
- **Acabamento de arrasto e árvores de subagentes mais limpas:** alinhe o encaixe ao arrastar threads no recuo da linha com destaque do grupo de origem e emblemas de status visíveis, remova threads arquivadas da árvore de subagentes e padronize alturas de cabeçalho de diálogo, margens de canto, alinhamento de indicadores e espaçamento móvel das etapas.

### Corrigido

- **Recuperação multi-host, roteamento e reprodução offline:** mantenha threads remotas, avisos, controles do editor, destinos, terminais e catálogos de rascunho estáveis em reconexões após suspensão, recuperação de rotas e reinicializações de host; traduza menções remotas, histórico de prompts e links de mensagens no contexto do host primário; e preserve a identidade das pastas e edições offline em reproduções interrompidas.
- **Foco de teclado e acessibilidade:** preserve o foco em trocas de thread, remoções de linhas, sobreposições empilhadas, menus e fechamentos por toque, respeite a perda intencional de foco quando itens navegáveis mudam, vincule controles aos seus painéis e mantenha ações e rótulos de status traduzidos legíveis em telas estreitas.
- **Confiabilidade do editor, Git, linha do tempo, voz e Configurações:** isole rascunhos, recuperação de prompts, ações de fila e carregamentos de checkout Git entre trocas; mantenha mensagens retrocedidas fora do histórico ao vivo e paginado; libere ditados interrompidos e reforce a recuperação do Visualizador de mídia; desarme confirmações de habilidades ocultas e preserve horários de agendamentos e rascunhos de contas.
- **Resiliência do daemon, servidor e camada nativa:** preserve pinos de servidor válidos e arquivos de mídia salvos em operações nativas com falha, feche túneis travados e recolha comandos expirados do servidor, cancele monitoramentos e tarefas de threads aposentadas, valide envios MCP de arquivos com detecção MIME rasterizada e isole resultados de limpeza local e buscas de pai ao desanexar.
