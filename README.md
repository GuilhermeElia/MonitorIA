# MonitorIA

Monitor dos chats do **Claude Code** no Windows, com **afazeres** e **fila automática de tarefas**.

- **Monitor de chats**: mostra quem está trabalhando, quem terminou e quem precisa de você, em todas as contas (pastas `CLAUDE_CONFIG_DIR`). Só lê os históricos em `~/.claude*/projects`.
- **Widget** (`widget.ps1` / `MonitorClaude.exe`): janela flutuante com ícone na barra de tarefas, aba presa na borda da tela, aviso do claudezinho ("Oi! Terminei"), uso de 5 h e da semana por conta, troca de contas.
- **Afazeres**: temas e planos anotados no widget (ou pelo `afazer.mjs`), que podem abrir num chat novo ou ir para a fila.
- **Fila automática**: `tarefas/fila.md` do projeto rodada pelo Agendador do Windows de hora em hora com `claude -p`, com ordem, dependências ("só depois de"), tarefas em paralelo, pausar/cancelar, várias contas (passa para a próxima ao bater o limite) e acompanhamento ao vivo.
- **Painel web** (`index.html`) e **extensão do Chrome** (`extension/`) para ver os chats no navegador ou no celular (`--lan`).

Sem dependências: só **Node 20+**, **PowerShell 5.1** e o **Claude Code** (`~/.local/bin/claude.exe`).

## Instalação

```powershell
git clone https://github.com/GuilhermeElia/MonitorIA.git $env:USERPROFILE\MonitorIA
cd $env:USERPROFILE\MonitorIA
copy config.example.json config.json      # e ajuste "projeto"
powershell -ExecutionPolicy Bypass -File exe\build.ps1                 # MonitorClaude.exe + atalhos (Menu Iniciar e Inicialização)
powershell -ExecutionPolicy Bypass -File fila\instalar-agendamento.ps1 # fila de hora em hora (opcional)
```

Abra pelo atalho **Monitor do Claude** (ou `widget.vbs`). O widget sobe o `server.mjs` sozinho (porta 4317).

## Configuração (`config.json`, fora do git)

```json
{
  "projeto": "~/MeuProjeto",
  "tarefaAgendada": "MeuProjeto - fila do Claude"
}
```

| Campo | O que é |
| --- | --- |
| `projeto` | Pasta do projeto onde a fila roda. A fila fica em `<projeto>/tarefas/fila.md`, com `relatorios/` e `logs/` ao lado. Sem ele, a aba Fila mostra o aviso de configuração. |
| `tarefaAgendada` | Nome da tarefa do Agendador do Windows. Padrão: `<pasta do projeto> - fila do Claude`. |

Variáveis de ambiente têm prioridade: `MONITORIA_PROJETO`, `FILA_FILE` (ou `CHAT_MONITOR_FILA`), `CLAUDE_EXE`, `CHAT_MONITOR_PORT`. Mudou o `config.json`? Reinicie o widget (o servidor lê na subida).

Outros arquivos locais, também fora do git: `perfis.json` (contas, criadas pelo **+** do widget) e `afazeres.json`.

## Estrutura

```
server.mjs            servidor (API + painel web), lê os históricos das contas
config.mjs            leitura do config.json (usado pelo servidor e pela fila)
widget.ps1            widget WPF (PowerShell); widget.vbs abre sem console
exe/                  MonitorClaude.exe (csc do .NET Framework, sem instalar nada) + atalhos
extension/            extensão do Chrome e gerador dos ícones (gen-icons.mjs)
afazer.mjs            anota afazeres pela linha de comando (usado pelos agentes)
usage-probe.mjs       consulta o uso de 5 h / semana de uma conta
fila/
  rodar-fila.mjs      escolhe e roda as tarefas (claude -p), contas, pausar/cancelar
  rodar-fila.ps1      ponto de entrada do Agendador (acha o Node)
  instalar-agendamento.ps1   cria/remove a tarefa agendada (-Remover)
  acompanhar-fila.mjs mostra ao vivo cada passo do Claude da fila (principal e subagentes)
  prompt-fila.md      instruções genéricas do modo automático
tests/                node --test (npm test)
```

## Fila automática

`<projeto>/tarefas/fila.md`:

```markdown
## Pendentes
- [ ] descrição da tarefa
- [ ] outra, só depois da primeira <!-- id:b2 --> <!-- depois:a1 -->

## Em andamento

## Aguardando autorização de commit

## Bloqueadas
```

- **Ordem:** "Em andamento" interrompido é retomado primeiro; depois "Pendentes" de cima para baixo. Uma tarefa normal por vez; `<!-- paralelo -->` roda junto (até 3); `<!-- depois:X -->` espera X terminar. Até 10 tarefas por execução.
- **Instruções:** vão para o Claude pelo `--append-system-prompt`. Se existir `<projeto>/tarefas/prompt-fila.md`, valem as do projeto; senão, as genéricas de `fila/prompt-fila.md`.
- **Contas:** as do `perfis.json`, na ordem, com login e sem `"fila": false`. Bateu o limite, a tarefa recomeça na próxima conta.
- **Proteções:** trava contra execução dupla (`tarefas/.rodando.lock`), `git commit`/`git push` e perguntas bloqueados, nada é commitado (o que termina vai para "Aguardando autorização de commit" com relatório).
- **Pausar/cancelar:** o widget põe `<!-- pausada -->` / `<!-- cancelar -->` na linha; o script confere a cada 2 s e para o Claude da tarefa.

Comandos:

```powershell
npm run fila:verificar     # o que rodaria agora
npm run fila               # roda agora (o mesmo que o ▶ do widget)
npm run fila:acompanhar    # acompanha ao vivo
Start-ScheduledTask -TaskName 'MeuProjeto - fila do Claude'
```

No VS Code do projeto, uma task para acompanhar:

```json
{ "label": "Acompanhar fila automática", "type": "process", "command": "node",
  "args": ["${env:USERPROFILE}/MonitorIA/fila/acompanhar-fila.mjs"], "isBackground": true, "problemMatcher": [] }
```

## Testes

```powershell
npm test
```

Cobrem o `config.json`, a fila ponta a ponta com um Claude simulado (`tests/apoio/claude-falso.mjs`, via `FILA_FAKE_CLAUDE`, sem gastar uso), o servidor com e sem projeto configurado e o "terminou de verdade" (agentes e comandos em segundo plano).
