# Monitor, widget e contas

**Assunto:** o servidor do monitor, o widget, o executável, a extensão, as contas do Claude e a segurança.

## Repositório e instalação (2026-11-30)

- O MonitorIA reúne o monitor de chats, o widget, o `MonitorClaude.exe`, a extensão do Chrome, os afazeres e os scripts da fila automática.
- Nenhum caminho de projeto ou da máquina fica no código. O projeto da fila vem do `config.json` (`config.mjs`); as contas, do `perfis.json`.
- Ficam fora do git: `config.json`, `perfis.json`, `afazeres.json`, backups, atalhos pessoais e o `.exe` (gerado pelo `exe/build.ps1`).
- O caminho legado `~/.claude/tools/chat-monitor` pode ser uma junção para a pasta do repositório, para que atalhos, extensão e chamadas antigas continuem funcionando.
- Testes com `node --test` (`npm test`), sem dependências.

## Servidor e status dos chats (2026-11-30)

- O servidor lê, só para leitura, os históricos em `<pasta da conta>/projects` e serve API e painel em `127.0.0.1:4317`.
- Cores: azul trabalhando, amarelo precisa do usuário, verde terminou.
- **Terminou só quando terminou de verdade:** cada agente (`async_launched`) e comando (`backgroundTaskId`) lançado em segundo plano fica pendente até chegar o aviso de fim (`<task-notification>` com `<status>`, inclusive enfileirado no meio de um turno). Enquanto houver pendência, o chat fica azul com "Em segundo plano: N agente(s) / comando(s)".
- Tarefa parada com `TaskStop` (ou `KillShell`/`KillBash`, formato antigo) não manda `<task-notification>`: a parada bem-sucedida tira a tarefa das pendências (id em `toolUseResult.task_id` ou no `task_id`/`shell_id` da chamada). Parada com erro não muda nada.
- O texto "Command running in background with ID" só conta no começo do resultado e quando não há o registro estruturado (`toolUseResult`).
- O Monitor do Claude Code (que só observa) não segura o chat.
- Pendência sem aviso por mais de 6 h é ignorada.
- O widget sobe o servidor sozinho e tenta de novo a cada 15 s se ele cair.

## Porta por usuário (2026-12-21)

- A 4317 é global na máquina: com dois usuários do Windows, o segundo servidor saía em silêncio e o widget dele lia o servidor do primeiro (dados de outra pessoa, sem atualizar).
- Sem `--port`/`CHAT_MONITOR_PORT`, o servidor tenta a porta gravada e depois 4317..4336. Porta ocupada: `/api/quem` mostra de quem é; se for do mesmo usuário e pasta (id = hash de usuário + pasta), sai sem fazer nada; senão tenta a próxima. Com `--port` explícito não procura outra e não grava o arquivo.
- A porta vai para `%LOCALAPPDATA%\claude-chat-monitor-porta.json` (`{ porta, id }`, gravação atômica). Widget (loop de fundo e tela), `afazer.mjs` e a fila (`porta.mjs`) leem dali; `CHAT_MONITOR_PORT` tem prioridade.
- `/api/live` traz `srv` (o id). O widget descarta resposta com id diferente do arquivo e nunca lê uma porta sem arquivo (não arrisca ler o servidor de outro usuário).
- Extensão do Chrome: `host_permissions` em `localhost:*`; procura nas 20 portas e fica com o primeiro servidor que responde (não consegue ler o arquivo).
- `chat-monitor.cmd` não abre mais o navegador direto (a porta varia); o endereço sai no console.

## Instalação conferível (2026-12-21)

- `npm run verificar` (`verificar.mjs`, só lê): Node, PowerShell, `csc.exe`, exe, Claude Code, contas com login, projeto da fila e servidor no ar; sai com 1 se falta algo obrigatório.
- `acharClaude()` (`config.mjs`): `CLAUDE_EXE`, `~/.local/bin/claude.exe`, `where claude` (inclusive o pacote do npm global) e `%APPDATA%\npm`. Usado pelo servidor e pela fila.

## Widget (2026-11-30)

- **Stack:** PowerShell 5.1 + WPF. Migrar para C# (WPF no .NET) fica como opção futura, se o desempenho voltar a ser problema ou o widget crescer muito.
- **Desempenho:**
  - nada lento na thread da tela: a busca no servidor e a leitura da tarefa agendada rodam num runspace de fundo; a tela lê o resultado a cada 300 ms e só reprocessa quando os dados mudam (ignorando o campo `now`);
  - a tarefa agendada é lida e alterada pelo COM `Schedule.Service`;
  - chamadas usam `127.0.0.1`, não `localhost`;
  - animações contínuas limitadas a 15 quadros/s (o deslize da aba fica a 60);
  - comparação das listas de afazeres e fila calculada uma vez por mudança de dados.
- **Aba na borda:**
  - soltar o widget na borda esquerda ou direita (sem outro monitor colado daquele lado) o transforma numa aba fina, com ícone, contagem por cor (amarelo pulsa e a borda fica dourada quando algum chat precisa do usuário) e barra do uso de 5 h por conta;
  - hover desliza a aba para fora; clique abre o widget encostado na borda; clicar fora, `Esc` ou o botão do canto recolhe;
  - arrastar na vertical muda a altura; arrastar para longe da borda solta; botão direito tem "Soltar da borda";
  - estado salvo em `%LOCALAPPDATA%\claude-chat-widget.json` (`dock`, `dockTop`);
  - o monitor do Windows é detectado pela posição da janela.
- **Claudezinho:** ícone em pixel art (14×10), desenhado em `extension/gen-icons.mjs` (gera os PNG da extensão e o `app.ico`) e no `$script:CLAUDE_GRID` do `widget.ps1`.
- **"Oi" do claudezinho:**
  - aparece quando um chat termina ("Oi! Terminei") ou passa a precisar do usuário ("Oi! Preciso de você", borda dourada), com o nome do chat e o projeto;
  - aparece com o widget aberto, encolhido, na borda ou minimizado; com o widget oculto, no canto da tela;
  - clique abre o chat; botão direito fecha; some em ~8 s (parado com o mouse em cima); no máximo 3 empilhados;
  - o balão da bandeja fica de reserva (ou no lugar do claudezinho, se escolhido nas configurações);
  - exemplo no menu: "Testar o oi do claudezinho".
- **Executável:**
  - `MonitorClaude.exe`, compilado por `exe/build.ps1` com o `csc` do .NET Framework, roda o `widget.ps1` no próprio processo, então a janela aparece na barra de tarefas e pode ser fixada;
  - abrir de novo só traz a janela para a frente;
  - o build cria os atalhos "Monitor do Claude" no Menu Iniciar e na Inicialização do Windows;
  - o `widget.vbs` chama o exe quando ele existe.

## Configurações do widget (2026-12-01)

- Engrenagem no cabeçalho, ao lado do botão de encolher, e item "Configurações" no botão direito do widget e na bandeja. A tela de configurações ocupa a lista; clicar numa aba ou em "Fechar" volta.
- Opções de escolha (tema, idioma, tamanho, largura, altura, opacidade) em **lista suspensa**: nome à esquerda; à direita o valor atual com a setinha, e o clique abre as opções com a atual marcada. Todas as listas com a mesma largura. Opções de ligar/desligar em chavinha.
- Cada mudança vale na hora e fica salva na chave `cfg` de `%LOCALAPPDATA%\claude-chat-widget.json`; ao reabrir, volta igual. Valor inválido ou ausente no arquivo volta ao padrão. Gravação atômica (temporário + troca).
- **Opções e padrões:**
  - tema: escuro (padrão), claro ou igual ao Windows (acompanha a mudança do Windows com o widget aberto);
  - idioma: igual ao Windows (padrão), português, inglês ou espanhol;
  - tamanho 90/100/110/125% (padrão 100%); largura compacta/normal/larga (260/296/360, padrão normal); altura da lista baixa/média/alta (padrão média); opacidade do fundo 100/95/85/75% (padrão 95%);
  - **afazeres e fila automática: desligado por padrão.** Desligado, as abas Afazeres e Fila, a opção de fila no menu das contas e a consulta ao Agendador somem; a tarefa agendada da fila no Windows não é alterada;
  - uso do plano, agente trabalhando agora e animações: ligados;
  - **fila automática** (só com afazeres e fila ligados): hora de início, intervalo e limites de uso da fila. Não ficam no estado do widget: vão para o `config.json` (e o horário, para a tarefa agendada). Ver `fila.md`, Agendamento e Limite de uso escolhido;
  - avisos ao terminar e ao precisar do usuário: ligados; som do Windows e balão do Windows no lugar do claudezinho: desligados;
  - sempre por cima: ligado; abrir junto com o Windows: liga/desliga o atalho da pasta Inicialização.
  - "Restaurar o padrão" volta tudo, com confirmação.
- **Tema claro:** as cores ficam só nas paletas `escuro` e `claro` do `widget.ps1`; no claro, as cores de status são mais escuras para ter contraste no fundo branco.
- **Cabeçalho que cabe na largura:** o cabeçalho tem a largura escolhida. Se as abas com nome não cabem, a aba aberta fica com nome e as outras viram símbolo + contagem (bolinha na cor para chats, glifo para Afazeres e Fila, nome no tooltip); se ainda não cabe, todas viram símbolo. Na largura compacta, a barrinha encolhida mostra só o uso de 5 h; a semana vai para o tooltip.

## Idiomas do widget (2026-12-01)

- Textos do widget em `i18n/<idioma>.json` (UTF-8): `pt-BR` (base), `en`, `es`. No código, `T 'chave'`; `{0}`, `{1}` para valores.
- Chave que falta num idioma usa o texto em português; chave que falta em tudo aparece como a própria chave.
- "Igual ao Windows" segue o idioma da interface do Windows: português e espanhol têm arquivo próprio; qualquer outro vira inglês. Datas e números seguem o idioma.
- Testes garantem que todo idioma tem as mesmas chaves e os mesmos `{N}` do pt-BR, e que toda chave usada no widget existe.
- **Fora do i18n por enquanto (próximo passo):** o conteúdo das abas Afazeres e Fila e o status dos chats que vem do servidor ("Trabalhando", "Precisa de você"...), que continuam em português.

## Contas do Claude (2026-11-30)

- Cada conta é uma pasta de configuração (`CLAUDE_CONFIG_DIR`). A padrão é `~/.claude`; as extras são `~/.claude-contaN`.
- **`perfis.json`:** `{ perfis: [{ id, nome, sigla, dir, cor, fila? }] }`, relido a cada leitura (conta nova entra sem reiniciar). Backup em `perfis.json.bak` a cada gravação. Sem o arquivo (ou com a lista vazia), vale a conta inicial: "Conta 1", id `conta1`, na pasta do `CLAUDE_CONFIG_DIR` ou em `~/.claude`. Ela pode ser renomeada e tirada da fila, e vira a primeira linha do arquivo na primeira alteração. Aceita BOM; com JSON inválido, nenhuma alteração é gravada (2026-12-02).
- O monitor mostra, por conta: uso de 5 h e da semana, e-mail, gasto e a conta de cada chat.
- **Seletor:**
  - a faixa `Todas | C1 | C2 | +` filtra barras de uso, chats e contadores; a escolha fica salva;
  - com uma conta só, aparecem a sigla e o **+**; o "Todas" e o ⇄ Trocar surgem a partir de 2 contas.
- **⇄ Trocar:**
  - troca os logins entre a conta principal (a 1ª do `perfis.json`) e a escolhida (ou a 2ª): `.credentials.json` e `oauthAccount`/cache de uso do `.claude.json`, com confirmação e backup `.bak-troca`;
  - é recusada se algum chat estiver trabalhando ou se uma das contas estiver sem login;
  - por 30 min, o servidor corrige o `.claude.json` se um processo antigo regravar a conta anterior;
  - os chats ficam na pasta onde estavam; muda só a assinatura.
- **Criar conta (+):**
  - pede o nome (padrão "Conta N");
  - cria `~/.claude-contaN` com o `settings.json` da conta principal e começa com memória própria (grupos de memória: ver "Grupos de memória" abaixo);
  - acrescenta a linha no `perfis.json` (sigla e cor automáticas);
  - abre um terminal com `CLAUDE_CONFIG_DIR` da conta rodando o `claude` para o login (atalho em `<pasta da conta>/abrir-claude.cmd`);
  - limite de 8 contas.
- **Botão direito na sigla:** "Entrar / abrir o Claude desta conta (terminal)", "Renomear...", "Usar na fila automática" (grava `"fila": false` quando desligado) e "Tirar da lista..." (com confirmação; a conta principal não sai). Tirar não apaga a pasta: criar a conta de novo com o mesmo número reaproveita o login.
- **Uso paralelo no VS Code:** cada janela usa um perfil do VS Code com `CLAUDE_CONFIG_DIR` apontando para a pasta da conta (`claudeCode.environmentVariables` e `terminal.integrated.env.windows`). O monitor não cria perfis do VS Code automaticamente.
- **API:** `POST /api/perfis` (`op`: criar, entrar, renomear, fila, remover, memoria, grupo-criar, grupo-renomear, grupo-apagar, sincronizar-memoria) e `POST /api/contas/trocar`.
- ~~**Memória única entre as contas (2026-12-21):** toda a memória (de **todos** os projetos, não só do configurado) é a mesma em todas as contas. Ela mora na principal (`~/.claude/projects/<projeto>/memory`) e cada conta extra tem uma junção para ela. O servidor sincroniza na subida, a cada 10 min e ao criar conta (`sincronizarMemorias`): memória que só uma conta tinha sobe para a principal; se as duas têm, os arquivos novos e as linhas novas do `MEMORY.md` vão para a principal (em conflito vale a principal) e a pasta original da conta fica como `memory.bak-<data>`. Motivo: o Guilherme pediu que a conta da Samara (conta 3) e as demais tenham a mesma memória da conta dele. *Substitui:* "liga a memória do projeto configurado" (só o DataPet).~~ **Substituída pelos grupos de memória (abaixo, 2026-12-21).**
- ~~**Controle da memória única pelo monitor (2026-12-21):** o Guilherme pediu que o monitor controle a memória única.
  - Cada conta extra pode sair dela: `"memoria": false` no `perfis.json` (ausente = ligada; a principal é a dona da memória e não sai).
  - **Desligar:** cada junção da conta vira uma cópia própria da memória atual. A principal não é tocada e, daí em diante, uma não vê o que a outra grava.
  - **Religar:** roda a sincronização normal: o que a conta aprendeu sozinha entra na principal (em conflito vale a principal) e a pasta dela fica como `memory.bak-<data>`.
  - A sincronização automática (na subida e a cada 10 min) pula as contas desligadas.
  - **Widget:** botão direito na sigla > "Memória compartilhada com a principal" (marcável; desligar pede confirmação). Na engrenagem, seção "MEMÓRIA" (com 2 contas ou mais): um botão por conta extra, a situação ("N projetos com memória · conferida às HH:mm", e o último erro, se houver) e o link "Sincronizar agora".
  - **API:** `POST /api/perfis` com `op: "memoria"` (`perfil`, `on`) e `op: "sincronizar-memoria"`. O `/api/live` manda `memoria` em cada conta e a situação em `memoria: { em, projetos, mudancas, erro }`.~~ **Substituído pelos grupos de memória (abaixo).**
- **Grupos de memória (2026-12-21):** o Guilherme não quis uma conta "principal" dona da memória; queria **PE e SA juntas numa memória compartilhada e SI separada**. Por isso a memória passou a ser organizada em grupos nomeados.
  - Cada conta tem memória **própria** (padrão) ou entra num **grupo**; as contas do mesmo grupo leem e gravam a mesma memória, em todos os projetos. Não existe conta principal de memória.
  - Grupos em `memorias.json` (fora do git, ao lado do `perfis.json`): `{ grupos: [{ id, nome }] }`. A conta entra com `"memoria": "<id do grupo>"` no `perfis.json` (ausente = própria).
  - A memória do grupo mora em `~/.claude-memorias/<id do grupo>/<projeto>/`; em cada conta do grupo, `<conta>/projects/<projeto>/memory` é uma junção para lá.
  - **Entrar num grupo:** o widget pede confirmação. A memória que a conta tinha vai para o grupo (projeto novo: a pasta inteira; projeto que o grupo já tem: junta os arquivos e as linhas novas do `MEMORY.md`, em conflito vale o do grupo, e a original fica como `memory.bak-<data e hora>`). A versão da conta que perde um conflito (mesmo arquivo, conteúdo diferente) é guardada em `~/.claude-memorias/<id do grupo>.conflitos/<data e hora>/<projeto>/`, nada se perde em silêncio. Junção antiga (de outro grupo ou do modelo da principal) tem o conteúdo juntado no grupo e é refeita.
  - **Sair (própria) ou apagar o grupo:** cada junção vira uma cópia própria do conteúdo atual; a pasta do grupo fica guardada no disco.
  - Sincronização na subida, a cada 10 min e pelo widget, uma por vez (fila interna), em duas passadas para o que uma conta trouxe chegar às outras.
  - **API** (`POST /api/perfis`): `memoria` (`perfil`, `grupo`; vazio = própria), `grupo-criar` (`nome`, `perfil` opcional já entra), `grupo-renomear`, `grupo-apagar`, `sincronizar-memoria`. O `/api/live` traz `memoria: { em, erro, grupos: [{ id, nome, contas, projetos }] }` e `memoria` (id do grupo) em cada conta.
  - **Widget:** botão direito na sigla > Memória (Própria, um item por grupo, Novo grupo...); engrenagem > MEMÓRIA (grupo de cada conta, renomear/apagar grupos, Novo grupo, Sincronizar agora).
  - **Configuração do Guilherme:** grupo "PE e SA" (`g-mxxbi42z`) com Pessoal e Sam; Sisloc (SI) com memória própria (a que já estava em `~/.claude`).

## Segurança (2026-11-30)

Ser local não basta: um site aberto no navegador consegue falar com `localhost`, e o texto que o Claude lê pode vir de fora (prompt injection).
- **Host:** toda requisição passa pela checagem do cabeçalho `Host` (`hostPermitido`), contra DNS rebinding. Fora do modo rede, só nomes locais. No modo `--lan`, também o IP e o nome da máquina.
- **Sem CORS.**
- **Rotas que alteram dados** (`/api/todos`, `/api/perfis`, `/api/contas/trocar`) exigem chamada local, `Content-Type: application/json` e o cabeçalho `X-Chat-Monitor: 1`, também no modo rede.
- **Modo `--lan`:** acesso de fora da máquina exige o token da URL, comparado em tempo constante (`crypto.timingSafeEqual`).
- **Arquivos:**
  - `/api/session` valida os parâmetros e não lê fora da pasta de projetos;
  - link de relatório só vale para `.md` dentro de `tarefas/relatorios`, inclusive com caminho codificado (`%2e%2e`);
  - o widget só abre com `Start-Process` URLs próprias ou `.md` existente (`Open-Markdown`). O `.md` abre no programa padrão do Windows; sem programa associado, no VS Code (`vscode://file/`) e, sem VS Code, no Bloco de Notas. Se nada abrir, aparece um aviso (2026-12-01).
- **Comandos:** processos chamados com lista de argumentos, sem shell. Nome de conta limpo de metacaracteres antes de entrar no `abrir-claude.cmd`.
- **Painel web:** todo texto dinâmico passa pelo `esc()`.
- **Testes:** `tests/seguranca.test.mjs` (Host, modo rede, token, rotas de escrita, `/api/session`, links de relatório).
- **Risco aceito:** quem consegue escrever na `fila.md` consegue mandar o Claude executar coisas. A fila roda com `acceptEdits` e as permissões do projeto, por definição.

## Servidor dividido em módulos (2026-12-21)

- O `server.mjs` tinha ~1.900 linhas e 10 assuntos misturados. Agora ele só liga as peças (HTTP + partida) e cada assunto mora em `servidor/<assunto>.mjs`: `base`, `perfis`, `custo`, `leitura`, `afazeres`, `fila`, `uso`, `contas`, `memoria`, `troca`, `vivo`.
- Motivo: arquivo grande demais é difícil de ler e de mexer sem quebrar outra parte. Sem mudar comportamento: mesma API, mesmas rotas, mesmos testes.
- `HERE` (pasta do monitor, onde ficam `perfis.json`, `afazeres.json`, `index.html`) continua sendo a raiz, definida em `servidor/base.mjs`. Quem copia o servidor para outra pasta (testes) precisa copiar `servidor/` junto.
- A partida do uso do plano (`refreshPlans`) e o `listen` ficam no fim do `server.mjs`, para os módulos poderem se importar entre si sem depender da ordem de carga.
- Próximo candidato: `widget.ps1` (~3.100 linhas), em arquivos carregados por dot-source (cuidado com `$script:` e com a regra de só ASCII).
- Os 21 `catch { }` do `widget.ps1` ganharam um comentário dizendo por que ignorar o erro é seguro.
- O arquivo de porta guarda só `{ porta, id }`: o `pid` saiu, porque o servidor duplicado (que só detecta o primeiro e sai) regravava o arquivo com um PID que morria logo depois.
