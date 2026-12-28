---
version: 0.4.0
locale: pt-BR
sourceDigest: c2c0f69942e755bfdf9cebefcd82c771a55e29c618a536974e827ede1e9e1b7a
---

### Adicionado

- **Localização em nove idiomas:** use o `ren` em inglês, japonês, espanhol, chinês simplificado, chinês tradicional, coreano, alemão, francês e português do Brasil, com seletor em Configurações › Geral › Idioma, inicialização sem cintilação no idioma escolhido, pacotes Apple localizados e notas de novidades traduzidas.
- **Bifurcações portáteis entre hosts e repasses em arquivo:** bifurque threads entre hosts remotos com repasses portáteis que removem caminhos locais, substitua a compactação via LLM por repasses uniformes baseados em arquivo, inspecione o escopo e a pré-visualização da bifurcação em um layout limpo sem chips e marque o histórico do Turno 1 bifurcado com um divisor de capítulo.
- **Botões interativos de rascunho em visuais:** suporte a botões `data-ren-draft` dentro de visuais integrados e no diálogo de visual para preencher diretamente o rascunho do editor a partir de gráficos e diagramas.
- **Ícone de gato sentado e inicialização unificada em preto:** adote o novo ícone do aplicativo com gato sentado, a marca da barra lateral e ícones PWA mascaráveis junto a superfícies unificadas de inicialização e abertura em preto puro.
- **Novidades em Configurações e no Seletor rápido:** leia as notas da versão integradas em Configurações › Sobre o ren ou abra-as diretamente pelo Seletor rápido.
- **Configuração de worktree na Barra lateral direita:** inspecione e revise a configuração de worktree (`ren.json`, incluindo configurações bloqueadas) diretamente em Local na Barra lateral direita e no diálogo de leitura.
- **Marcadores de compactação no Antigravity:** exiba marcadores de capítulo na linha do tempo quando o Antigravity compactar o contexto e limpe leituras desatualizadas de uso de contexto.
- **Recuperação de primeiro plano e de rede no iOS:** integre o despertar nativo em primeiro plano, `NWPathMonitor`, recuperação do processo WebContent e nova tentativa de configuração no iOS para que conexões móveis se recuperem com limpeza após suspensão ou troca de rede.
- **Folhas móveis de ponta a ponta e paridade em cores forçadas:** estenda folhas móveis de ponta a ponta com esmaecimento inferior na área segura, coordene fundos compartilhados de diálogos entre substituições e adicione paridade completa de contraste em cores forçadas para controles, destaques de busca e barras de rolagem.

### Alterado

- **Tokens de design Slate e Black calibrados:** alinhe a escala neutra Slate a um eixo OKLCH de 262 graus, calibre tintas suaves APCA e sinais semânticos P3, equilibre superfícies de vidro flutuante Black, matize sombras Slate e eleve o contraste de placeholders Slate para o nível AA.
- **Alvos de clique estáveis e ergonomia de layout:** congele a ordenação transitória de listas e seletores durante a interação para evitar deslocamentos sob o cursor, elimine mudanças cumulativas de layout em verificações de atualização e slots de recarga, estabilize a Barra lateral direita ancorada em Nova thread, amplie a área de soltura em Entrada e centralize avisos de terminal no topo.
- **Refinamento de leitura, editor, Git e Configurações:** aprimore a tipografia Markdown, diffs e tabelas de leitura, microindicadores de ritmo de Uso, pontos de atividade ao vivo versus indicadores de controles ocupados, esmaecimento superior ao deslizar barras laterais, cartões de solicitação, seletores e rolagem em telas baixas nas Configurações e no editor.
- **Desempenho da thread principal e linha do tempo virtualizada:** mantenha montadas as janelas virtuais de linhas dentro da margem de sobreescaneamento, otimize a navegação por destaques de busca, simplifique o patch de blocos Markdown e os degradês de rolagem, reduza reflows de inicialização e atividade de deslizamento ao passar o cursor, e remova caminhos de código mortos.
- **Endurecimento de segurança, arquitetura e navegadores mínimos:** adicione cabeçalhos de segurança edge de Estágio A, substitua o servidor WebSocket próprio por `ws`, analise HTML de visuais com `parse5` limitado em profundidade, unifique contratos tipados de HTTP edge e da ponte Rust-TS, confine blocos `unsafe` em Rust, eleve o suporte mínimo de navegadores e aplique TypeScript estrito (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`) com suítes de fuzzing limitadas no frontend, servidor, daemon e camada nativa.

### Corrigido

- **Gavetas móveis, folhas e navegação:** restaure os gestos de deslizar para abrir e fechar a gaveta esquerda, proteja gestos de borda sobre áreas com rolagem horizontal, evite cancelamentos e retornos bruscos no meio do arrasto, use `replaceState` nas trocas de thread em dispositivos móveis e PWA autônomo, e mantenha o fundo clicável durante o fechamento por deslize.
- **Confiabilidade de bifurcações, editor e linha do tempo:** preserve envios falhos anteriores em mesclagens, mantenha transcrições retrocedidas removíveis, preserve o foco após Tentar novamente e ao encerrar itens do menu Aguardando, proteja contra expressões regulares de busca excessivas e contagens fracionárias, e evite regressões de capacidade ou espaços em rascunhos de visuais.
- **Locais, hosts e reconexões:** aguarde o catálogo do host ficar pronto antes de exibir linhas de local, mantenha o seletor de host no telefone montado durante desconexões remotas, reforce a detecção de quedas móveis e a recuperação travada, e relate conflitos do Tailscale com clareza.
- **Segurança do Antigravity, repasses e daemon:** corrija a supressão de uso em compactações do Antigravity, o esvaziamento de mensagens de direcionamento e a deduplicação pós-turno, falhe de forma segura em compactações com acesso a ferramentas, limpe caminhos e chaves de credenciais em repasses portáteis, rejeite refspecs Git com curinga apenas na origem e preserve permissões de arquivos.
- **Ajustes em Configurações, atualizações e internacionalização:** preserve a seleção de idioma pendente ao remontar Configurações, mantenha avisos nativos de erro de atualização entre novas verificações, proteja a semântica de entrada IME e os escopos de cabeçalho de tabela, e preserve espaços e quebras de linha ao truncar nomes de arquivo.
