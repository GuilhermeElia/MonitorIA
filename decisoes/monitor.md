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
- O texto "Command running in background with ID" só conta no começo do resultado e quando não há o registro estruturado (`toolUseResult`).
- O Monitor do Claude Code (que só observa) não segura o chat.
- Pendência sem aviso por mais de 6 h é ignorada.
- O widget sobe o servidor sozinho e tenta de novo a cada 15 s se ele cair.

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
  - o balão da bandeja fica só de reserva;
  - exemplo no menu: "Testar o oi do claudezinho".
- **Executável:**
  - `MonitorClaude.exe`, compilado por `exe/build.ps1` com o `csc` do .NET Framework, roda o `widget.ps1` no próprio processo, então a janela aparece na barra de tarefas e pode ser fixada;
  - abrir de novo só traz a janela para a frente;
  - o build cria os atalhos "Monitor do Claude" no Menu Iniciar e na Inicialização do Windows;
  - o `widget.vbs` chama o exe quando ele existe.

## Contas do Claude (2026-11-30)

- Cada conta é uma pasta de configuração (`CLAUDE_CONFIG_DIR`). A padrão é `~/.claude`; as extras são `~/.claude-contaN`.
- **`perfis.json`:** `{ perfis: [{ id, nome, sigla, dir, cor, fila? }] }`, relido a cada leitura (conta nova entra sem reiniciar). Backup em `perfis.json.bak` a cada gravação. Sem o arquivo, só a conta padrão.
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
  - cria `~/.claude-contaN` com o `settings.json` da conta principal e liga a memória do projeto configurado por junção;
  - acrescenta a linha no `perfis.json` (sigla e cor automáticas);
  - abre um terminal com `CLAUDE_CONFIG_DIR` da conta rodando o `claude` para o login (atalho em `<pasta da conta>/abrir-claude.cmd`);
  - limite de 8 contas.
- **Botão direito na sigla:** "Entrar / abrir o Claude desta conta (terminal)", "Renomear...", "Usar na fila automática" (grava `"fila": false` quando desligado) e "Tirar da lista..." (com confirmação; a conta principal não sai). Tirar não apaga a pasta: criar a conta de novo com o mesmo número reaproveita o login.
- **Uso paralelo no VS Code:** cada janela usa um perfil do VS Code com `CLAUDE_CONFIG_DIR` apontando para a pasta da conta (`claudeCode.environmentVariables` e `terminal.integrated.env.windows`). O monitor não cria perfis do VS Code automaticamente.
- **API:** `POST /api/perfis` (`op`: criar, entrar, renomear, fila, remover) e `POST /api/contas/trocar`.

## Segurança (2026-11-30)

Ser local não basta: um site aberto no navegador consegue falar com `localhost`, e o texto que o Claude lê pode vir de fora (prompt injection).

- **Host:** toda requisição passa pela checagem do cabeçalho `Host` (`hostPermitido`), contra DNS rebinding. Fora do modo rede, só nomes locais. No modo `--lan`, também o IP e o nome da máquina.
- **Sem CORS.**
- **Rotas que alteram dados** (`/api/todos`, `/api/perfis`, `/api/contas/trocar`) exigem chamada local, `Content-Type: application/json` e o cabeçalho `X-Chat-Monitor: 1`, também no modo rede.
- **Modo `--lan`:** acesso de fora da máquina exige o token da URL, comparado em tempo constante (`crypto.timingSafeEqual`).
- **Arquivos:**
  - `/api/session` valida os parâmetros e não lê fora da pasta de projetos;
  - link de relatório só vale para `.md` dentro de `tarefas/relatorios`, inclusive com caminho codificado (`%2e%2e`);
  - o widget só abre com `Start-Process` URLs próprias ou `.md` existente (`Open-Markdown`).
- **Comandos:** processos chamados com lista de argumentos, sem shell. Nome de conta limpo de metacaracteres antes de entrar no `abrir-claude.cmd`.
- **Painel web:** todo texto dinâmico passa pelo `esc()`.
- **Testes:** `tests/seguranca.test.mjs` (Host, modo rede, token, rotas de escrita, `/api/session`, links de relatório).
- **Risco aceito:** quem consegue escrever na `fila.md` consegue mandar o Claude executar coisas. A fila roda com `acceptEdits` e as permissões do projeto, por definição.
