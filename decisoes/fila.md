# Fila automática de tarefas

**Assunto:** o Claude Code trabalhar sozinho numa fila de tarefas de um projeto, inclusive depois do limite de uso de 5 h.

## Onde fica cada coisa (2026-11-30)

- **Scripts** no MonitorIA (`fila/`):
  - `rodar-fila.mjs`: a lógica;
  - `rodar-fila.ps1`: entrada do Agendador, acha o Node;
  - `instalar-agendamento.ps1`: cria a tarefa; `-Remover` tira; `-Simular` só mostra o horário;
  - `agenda.ps1`: valida o horário e calcula a próxima execução (usado pelo instalador e pelo widget);
  - `acompanhar-fila.mjs`: acompanhamento ao vivo;
  - `prompt-fila.md`: instruções genéricas.
- **Dados** no projeto: `tarefas/fila.md`, `tarefas/relatorios/`, `tarefas/logs/`, `tarefas/.rodando.lock`, `tarefas/.execucao.json`, `tarefas/.limite-uso.json`.
- **Qual projeto:** `projeto` do `config.json` do MonitorIA. Sem ele, a pasta atual (a pasta de trabalho da tarefa agendada).
- **Instruções:** vão ao Claude pelo `--append-system-prompt`, relidas a cada tarefa. Se existir `<projeto>/tarefas/prompt-fila.md`, valem as do projeto; senão, as genéricas. Pelo prompt de sistema, o Claude não precisa ler um arquivo fora do projeto, o que no `-p` poderia ser negado.
- A primeira mensagem de cada sessão da fila começa com "Modo automático da fila de tarefas"; é por ela que o acompanhamento acha as sessões.

## Agendamento (2026-12-01)

- Tarefa do Agendador do Windows (nome em `tarefaAgendada` do `config.json`; padrão `<pasta do projeto> - fila do Claude`), rodando `fila/rodar-fila.ps1` com a pasta de trabalho no projeto.
- **Horário configurável** no `config.json`: `filaInicio` (`HH:mm`, padrão `00:00`) e `filaIntervaloMinutos` (inteiro de 5 a 1440, padrão 60). Valor inválido: o instalador para com a explicação e não cria nada.
  - Gatilho diário em `filaInicio`, repetindo a cada N minutos durante 1 dia: roda em `filaInicio`, `+N`, `+2N`… o dia todo, e a contagem recomeça em `filaInicio` todo dia. Com 1440, uma vez por dia, sem repetição.
  - O gatilho começa no `filaInicio` de ontem quando o de hoje ainda não chegou, para as repetições da madrugada valerem já no dia da instalação.
  - **Muda pela engrenagem do widget**, seção "Fila automática" (aparece com afazeres e fila ligados):
    - "Começa às": campo HH:mm; Enter ou sair do campo salva, Esc desfaz;
    - "Repete a cada": 5, 10, 15, 20, 30, 45 min, 1 h, 1 h 30, 2, 3, 4, 6, 12 h ou 1x por dia. Valor do `config.json` fora da lista aparece marcado;
    - a próxima execução e "Começar daqui a 2 min (para testar)".
  - Salvar roda `instalar-agendamento.ps1 -Inicio -IntervaloMinutos` num processo à parte, porque o Agendador leva segundos e travaria a tela.
    - Grava os dois campos no `config.json` mantendo os outros (cópia em `config.json.bak`, gravação atômica; inválido não grava nada) e recria a tarefa.
    - O widget avisa o resultado e a próxima execução; com o automático desligado, lembra de ligar na aba Fila.
  - À mão: editar o `config.json` e rodar `instalar-agendamento.ps1` de novo. A tarefa é recriada e mantém o ligado/desligado.
  - O widget mostra o intervalo e a próxima execução lidos da própria tarefa, não do `config.json`.
  - Serve para a fila começar logo que o limite de 5 h volta. Tentativa com a fila vazia ou com todas as contas no limite não gasta uso, então intervalos curtos são baratos.
- Roda como o próprio usuário, só logado (não guarda senha); não acorda o PC da suspensão; limite de 6 h por execução; não roda duas ao mesmo tempo.
- O Agendador foi escolhido no lugar de `/loop` (que exige a conversa aberta) e de `/schedule` na nuvem (que exige o projeto num repositório git): funciona com o VS Code fechado.

## Formato da `fila.md` (2026-11-30)

- Seções: **Pendentes**, **Em andamento**, **Aguardando autorização de commit** e **Bloqueadas**. O título é reconhecido pelo começo do nome.
- Uma tarefa por linha começando com `- `. A ordem é a prioridade.
- Marcas no fim da linha (comentários HTML):

| Marca | Significado |
| --- | --- |
| `<!-- afazer:ID -->` | veio dos afazeres do widget |
| `<!-- id:ID -->` | id de tarefa escrita à mão, criado quando preciso |
| `<!-- depois:ID1,ID2 -->` | só começa depois dessas |
| `<!-- paralelo -->` | roda junto com as outras |
| `<!-- pausada -->` | não roda até tirar a marca |
| `<!-- cancelar -->` | o script para o Claude dela e tira a linha |

- O Claude mantém todas as marcas ao mover a linha e nunca põe ou tira `pausada`/`cancelar`.

## Regras de execução (2026-11-30)

- Quem escolhe a tarefa é o script, não o Claude. O script move a linha para "Em andamento" e chama o Claude com a tarefa definida. O Claude executa e move a linha para "Aguardando autorização de commit" (com link do relatório) ou "Bloqueadas" (com o motivo).
- **Ordem:** "Em andamento" interrompido é retomado primeiro, de onde parou; depois "Pendentes", de cima para baixo.
- **Tarefa normal:** uma por vez.
- **Paralelo:** não espera a vez; até 3 ao mesmo tempo no total.
- **`depois:X`:** só começa quando X está em "Aguardando autorização" ou já saiu da fila. Se X ficar bloqueada, ela continua esperando. O servidor recusa dependência de si mesma e ciclos.
- **Limites da execução:**
  - até 10 tarefas por execução;
  - tarefa que termina sem sair de "Em andamento" não é repetida na mesma execução;
  - a execução para se uma rodada não mudar a fila.
- O script também inicia tarefas durante a execução: retomadas ou adicionadas enquanto ele roda.
- Fila vazia não chama o Claude.
- Nada é commitado. `git commit`, `git push` e perguntas ao usuário são bloqueados (`--disallowedTools`); o Claude roda com `--permission-mode acceptEdits` e as permissões do projeto.
- **Paralelo divide a pasta de código:** cada tarefa mexe só no que é dela e não "conserta" arquivos de outra. Paralelo serve melhor para áreas diferentes.
- **Logs:**
  - `tarefas/logs/agendador.log` (resumo) e um `.log` por tarefa, apagados após 30 dias;
  - os dois registram a conta usada.

## Contas (2026-11-30)

- A fila usa as contas do `perfis.json`, na ordem das siglas, só as com login (`.credentials.json`) e sem `"fila": false`. Cada tarefa roda com `CLAUDE_CONFIG_DIR` da primeira conta livre. Sem `perfis.json`, usa a conta do ambiente.
- **Limite de uso:**
  - bateu o limite, a conta fica de fora nesta execução e a tarefa recomeça na próxima conta;
  - com todas no limite, para de iniciar tarefas e tenta na próxima hora;
  - o texto de limite só conta se a tarefa não terminou; "You've hit your 5-hour limit" e variações são reconhecidos.
- Antes de começar, a fila consulta o monitor (`/api/live`): conta com 5 h ou semana em 100% fica de fora. Sem monitor ligado, descobre o limite rodando.
- Na primeira tarefa de cada conta, a pasta do projeto é marcada como confiável no `.claude.json` daquela conta (`hasTrustDialogAccepted`). Sem isso, o `claude -p` ignora o `permissions.allow` do projeto.

## Limite de uso escolhido (2026-12-02)

- A fila para e o automático desliga quando o uso chega na % escolhida. São dois limites no `config.json`: `filaLimite5h` e `filaLimiteSemana` (inteiro de 1 a 100; 0 ou ausente = não para, que é o padrão). Valor inválido não vale e vai para o log.
- **Muda pela engrenagem**, seção "Fila automática": "Parar com uso de 5 h em" e "Parar com uso da semana em" (não parar, 50, 60, 70, 75, 80, 85, 90, 95%). Vale sem reiniciar: a fila e o servidor releem o limite.
- **Por conta:** a conta que chega em qualquer um dos dois limites sai da fila. A tarefa que roda nela é parada, fica em "Em andamento" e continua de onde parou na próxima conta livre.
- **Todas as contas da fila no limite:** a fila para e a tarefa agendada é desligada. **Não religa sozinha** quando o uso baixa: só pelo widget.
- Conta que só bateu os 100% do plano não conta como limite escolhido. Com uma assim e outra no limite escolhido, a fila não roda, mas o automático continua ligado.
- **Rodar agora (▶)** respeita o limite: acima dele, só avisa.
- **De onde vem o uso:** do monitor, conferido a cada 1 min. Monitor desligado ou com dado de mais de 10 min: a fila pergunta direto à CLI (não gasta uso). Sem nenhuma leitura, a fila roda normal, porque só para com uso confirmado.
- O monitor atualiza o uso a cada 2 min, então o uso pode passar um pouco do limite antes de a fila parar.
- O motivo e a hora ficam em `tarefas/.limite-uso.json`. O widget avisa quando acontece e mostra o motivo na aba Fila; ligar ou desligar o automático à mão apaga.

## Pausar e cancelar (2026-11-30)

- O monitor só põe a marca (`pausada` ou `cancelar`) na linha. O script confere a fila a cada 2 s e, se a tarefa marcada estiver rodando nele, encerra o processo do Claude com todos os filhos (`taskkill /T /F`).
- **Pausar:**
  - a tarefa fica em "Em andamento" e não começa nem é retomada;
  - pausar uma tarefa normal libera a vez para a próxima;
  - **Retomar** tira a marca e dispara a fila; a tarefa continua de onde parou.
- **Cancelar** (com confirmação): para o Claude e tira a tarefa da fila. O afazer volta para a aba Afazeres; tarefa escrita à mão é apagada. O que o Claude já alterou no código fica como está.
- `tarefas/.execucao.json` guarda o PID do script e as tarefas em execução, com a conta. Tarefa em andamento sem processo vivo aparece como "parada · retoma na próxima execução".

## Widget: abas Afazeres e Fila (2026-11-30)

- **Afazeres:**
  - cada plano tem "Mandar para a fila", que acrescenta a linha em Pendentes com `<!-- afazer:ID -->`;
  - o plano sai da aba enquanto estiver na fila e volta se for tirado de lá;
  - o afazer só é marcado como feito pelo ✓ Concluir.
- **Fila, por seção:** rodando agora, esperando (numeradas na ordem real de execução, seguindo a mesma regra do script), pronto (relatório, ✓ Concluir) e bloqueadas.
- **Ações por tarefa:** ▲▼ (ordem), ✕ (tirar; tarefa escrita à mão pede confirmação), ⋯ / botão direito ("Rodar em paralelo", "Rodar só depois de", "Tirar dependências") e ⏸ Pausar / ▷ Retomar / □ Cancelar.
- A linha mostra "em paralelo", "esperando terminar: …" ou "depois de: … (ok)".
- **Contas da fila:** linha de siglas liga/desliga (colorida = usa; riscada = fora; tooltip com nome, e-mail, uso e login). Não deixa desligar a última conta ligada.
- **Automático:** liga/desliga habilita ou desabilita a tarefa agendada e mostra a próxima execução. ▶ "Rodar agora" funciona com o automático desligado (chama o `rodar-fila.ps1` direto).
- Chave de cada linha no servidor: `a:<id>` (afazer), `i:<id>` (id próprio) ou `l:<hash>` (escrita à mão, sem id).

## Acompanhamento ao vivo (2026-11-30)

- `fila/acompanhar-fila.mjs` mostra cada passo numa linha, com hora, tarefa e agente (principal e subagentes): mensagens, ferramentas, agentes iniciados e erros, além das linhas novas do `agendador.log`.
- Lê o histórico da sessão gravado na hora pelo Claude Code (`<pasta da conta>/projects/<pasta>/<sessão>.jsonl` e `subagents/agent-*.jsonl` com `.meta.json`), de todas as contas do `perfis.json`. Só lê; não interfere.
- Opções: `--historico N` (padrão 25) e `--horas H` (padrão 8).
- Atalhos: task "Acompanhar fila automática" no `.vscode/tasks.json` do MonitorIA e `npm run fila:acompanhar`.
- **Risco aceito:** o formato do histórico é interno do Claude Code e pode mudar numa atualização.

## Testes (2026-11-30)

- Com `FILA_FAKE_CLAUDE`, a fila nunca chama o Agendador nem a CLI; `MONITORIA_CONFIG` troca o `config.json`.
- `FILA_FAKE_CLAUDE` troca o Claude por um script Node simulado (`tests/apoio/claude-falso.mjs`), sem gastar uso. `MONITORIA_PROJETO` / `FILA_FILE` apontam para uma fila de teste.
