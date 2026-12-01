# MonitorIA

Monitor do desenvolvimento com IA no Windows: acompanha os chats do Claude Code, guarda afazeres e roda uma fila automática de tarefas no horário configurado. Visão completa, instalação e configuração no [README.md](README.md).

- **Monitor de chats** (`server.mjs`, `index.html`): lê os históricos em `~/.claude*/projects` e serve a API e o painel em `127.0.0.1:4317`.
- **Widget** (`widget.ps1`, `MonitorClaude.exe` via `exe/`): janela WPF com chats, uso por conta, contas, afazeres e fila. Configurações na engrenagem (`widget-config.ps1`) e textos por idioma em `i18n/` (`widget-i18n.ps1`).
- **Afazeres** (`afazer.mjs`, aba Afazeres): temas e planos, em `afazeres.json`.
- **Fila automática** (`fila/`): roda `<projeto>/tarefas/fila.md` com `claude -p`, chamada pelo Agendador do Windows.
- **Extensão do Chrome** (`extension/`).

## Estrutura

- `config.mjs` + `config.json` (local): qual projeto a fila roda, o nome da tarefa agendada e o horário da fila (`filaInicio`, `filaIntervaloMinutos`, lidos pelo `fila/agenda.ps1`).
- `perfis.json` (local): contas do Claude. `afazeres.json` (local): afazeres.
- `fila/`: `rodar-fila.mjs` (lógica), `rodar-fila.ps1` (entrada do Agendador), `instalar-agendamento.ps1`, `agenda.ps1` (horário), `acompanhar-fila.mjs`, `prompt-fila.md` (instruções genéricas).
- `tests/`: `node --test` (`npm test`).
- `decisoes/`: **registro de tudo o que foi definido**, um arquivo por assunto (índice em `decisoes/README.md`).

O widget e o servidor rodam desta pasta (o caminho legado `~/.claude/tools/chat-monitor` pode ser uma junção para ela). Mudou o código: reinicie, fechando o `MonitorClaude.exe` e o `node server.mjs` e abrindo o exe de novo.

## Registro de decisões (obrigatório)

- Antes de começar uma tarefa, ler em `decisoes/` os arquivos do assunto envolvido.
- Toda definição nova do usuário (ou decisão tomada pela IA que mude o rumo) é registrada **na mesma hora** no arquivo do assunto em `decisoes/`, com a data em que passou a valer. Separar por assunto, não por conversa.
- **Só definição pura:** o que vale hoje (regra, comportamento, limite, risco aceito). Sem nomes de pessoas, citações de conversas, "motivo" entre aspas nem caminhos de uma máquina específica. Uma justificativa técnica entra só quando faz parte da regra.
- Definição alterada: reescrever o texto para o estado atual, sem manter a versão antiga riscada. O histórico fica no git.
- Se o assunto não existir, criar o arquivo e incluí-lo no índice `decisoes/README.md`.
- **Nada do MonitorIA vai para os projetos que usam a fila:** decisões, documentação e commits sobre o monitor e a fila ficam só aqui. Nunca registrar nem commitar nada disso no repositório de um projeto.

## Regras de trabalho

- Idioma: português do Brasil (código pode ter nomes em inglês; textos de interface e mensagens em pt-BR).
- A IA tem autonomia total para ler, editar, rodar comandos, reiniciar o widget/servidor e mudar a própria configuração. Não há pipeline dev → revisor → tester aqui: a conversa implementa direto, mas **testa antes de dizer que terminou**.
- **Backup antes de mudanças grandes** (cópia do arquivo ou da pasta), principalmente no `widget.ps1` e no `server.mjs`. Nunca apagar nem sobrescrever `perfis.json`, `afazeres.json`, `config.json` ou as pastas `~/.claude*` sem cópia antes.
- **O objetivo é entregar.** Tarefa só termina com o resultado funcionando e verificado (testes passando e, quando mexer no widget ou no servidor, o widget reaberto e respondendo).
- **Sempre seguir em frente.** Não perguntar o que já se sabe (código, `CLAUDE.md`, `decisoes/`, memória) nem pedir permissão desnecessária. Na dúvida, escolher a opção mais sensata, seguir e informar a decisão. Perguntar só quando for impossível decidir sozinho e a escolha errada causar retrabalho grande.
- **Commit e push só com autorização explícita do usuário.** Nunca commitar por conta própria. Mensagens de commit em pt-BR. Para juntar com o remoto, preferir `merge` a `rebase`: o rebase esvazia a pasta no meio da operação e o widget aberto prende arquivos (`app.ico`, `MonitorClaude.exe`).

## Prevenção de erros (obrigatório)

- **Sem dependências npm.** Só a biblioteca padrão do Node 20+, PowerShell 5.1 e .NET Framework. Precisa de algo novo? Escrever, não instalar.
- **Arquivos `.ps1` só com ASCII.** O PowerShell 5.1 lê `.ps1` sem BOM como ANSI: acento quebra o script. Texto novo de interface do widget vai para `i18n/<idioma>.json` (UTF-8, todos os idiomas) e entra no código como `T 'chave'`; `[char]0x...` só no que ainda não foi migrado (abas Afazeres e Fila).
- **Variáveis no nível do script do widget:** no PowerShell, `$x` solto no nível do script é a mesma variável que `$script:x` (sem diferença de maiúsculas). Antes de criar uma, conferir que o nome não existe (ex.: `$cfg` é a configuração do widget).
- **Cores do widget só nas paletas** (`$script:PALETTES`, escuro e claro), aplicadas por `Set-Theme`. Cor nova entra nas duas.
- **Nada da máquina ou de um projeto fixo no código:** caminhos de projeto vêm do `config.json` (`config.mjs`), e contas do `perfis.json`. Dados pessoais e locais ficam fora do git (ver `.gitignore`).
- **Erros tratados sempre:** nada de `catch` vazio sem comentário dizendo por quê; mensagens claras em pt-BR para o usuário (toast no widget, `error` na API); a API não expõe detalhes internos.
- **Escrita de arquivos de dados é atômica** (arquivo temporário + `rename`), porque servidor, widget, fila e Claude escrevem ao mesmo tempo.
- **Widget não trava:** nada lento (rede, Agendador, disco grande) na thread da tela; usar o runspace de fundo que já existe.
- **Dados ausentes:** tratar arquivo inexistente, JSON inválido (inclusive com BOM), listas vazias e datas inválidas explicitamente.
- **Checagem antes de concluir:** `node --check` nos `.mjs` alterados, parse do `widget.ps1` sem erros e `npm test` passando.

## Segurança (obrigatório)

Ser local não basta: qualquer site aberto no navegador consegue falar com `localhost`, e o texto que o Claude lê pode vir de fora (prompt injection).

- Toda rota nova passa pela checagem de `Host` (`hostPermitido`, contra DNS rebinding). Nunca liberar CORS.
- Rota que **altera** algo exige chamada local + `Content-Type: application/json` + cabeçalho `X-Chat-Monitor: 1`, como as que já existem.
- Parâmetro que vira caminho de arquivo: validar formato e conferir que o caminho final fica dentro da pasta esperada.
- O widget só abre com `Start-Process` o que for seguro: URL `vscode://`/`http://127.0.0.1` ou `.md` conferido (`Open-Markdown`). Nunca caminho vindo da `fila.md` ou de chats sem filtro.
- Texto que vai para `.cmd`/linha de comando é limpo de metacaracteres (`limparNome`); processos são chamados com lista de argumentos, sem shell.
- No painel web, todo texto dinâmico passa pelo `esc()`.
- A fila nunca faz `git commit`/`git push` nem perguntas (`--disallowedTools`), e nunca roda fora da pasta do projeto configurado.

## Testes (obrigatório)

Nenhuma mudança é considerada pronta sem testes passando (`npm test`, com o comando e a saída reportados).

- **Unitários** para regras e utilitários (`config.mjs`, regras de ordem e dependência da fila, contas).
- **Servidor:** subir uma cópia numa pasta temporária, com conta falsa, e testar as rotas (sucesso, entrada inválida, proibido).
- **Fila:** ponta a ponta com o Claude simulado (`FILA_FAKE_CLAUDE` + `tests/apoio/claude-falso.mjs`), sem gastar uso.
- **Segurança:** todo ataque novo que for pensado vira caso em `tests/seguranca.test.mjs`.
- **Bugs:** todo bug corrigido ganha um teste que falhava antes da correção (confirmar rodando contra o código antigo).
- Testes nunca usam os dados reais (`perfis.json`, `afazeres.json`, `~/.claude*`, a `fila.md` de um projeto): tudo em pastas temporárias.
