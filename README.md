# MonitorIA

Monitor do desenvolvimento com IA: acompanha os chats do **Claude Code** no Windows, guarda **afazeres** e roda uma **fila automática de tarefas** no horário que você escolher (padrão: de hora em hora), inclusive depois do limite de uso de 5 h (passa para a próxima conta).

> Feito para **Windows 10/11**. Sem dependências npm: só Node, PowerShell e o próprio Claude Code.

---

## Sumário

1. [O que ele faz](#o-que-ele-faz)
2. [Pré-requisitos](#pré-requisitos)
3. [Instalação passo a passo](#instalação-passo-a-passo)
4. [Configuração (`config.json`)](#configuração-configjson)
5. [Contas do Claude (`perfis.json`)](#contas-do-claude-perfisjson)
6. [Usando o widget](#usando-o-widget)
7. [Afazeres](#afazeres)
8. [Fila automática](#fila-automática)
9. [Preparando o projeto para a fila](#preparando-o-projeto-para-a-fila)
10. [Painel web, celular e extensão do Chrome](#painel-web-celular-e-extensão-do-chrome)
11. [Variáveis de ambiente](#variáveis-de-ambiente)
12. [Arquivos locais (fora do git)](#arquivos-locais-fora-do-git)
13. [Estrutura do repositório](#estrutura-do-repositório)
14. [Testes](#testes)
15. [Atualizar, desinstalar e mover de pasta](#atualizar-desinstalar-e-mover-de-pasta)
16. [Solução de problemas](#solução-de-problemas)
17. [Segurança e privacidade](#segurança-e-privacidade)

---

## O que ele faz

| Parte | O que é |
| --- | --- |
| **Monitor de chats** | Lê (só leitura) os históricos do Claude Code em `~/.claude*/projects` e mostra cada chat com uma cor: **azul** trabalhando, **amarelo** precisa de você (pergunta ou permissão), **verde** terminou. Só marca "terminou" quando agentes e comandos em segundo plano também acabaram. |
| **Widget** | Janela flutuante (WPF) com ícone do claudezinho na barra de tarefas. Mostra os chats, o uso de 5 h e da semana de cada conta, o custo estimado e o modelo. Encosta na borda da tela e vira uma aba fininha. Quando um chat termina ou precisa de você, o claudezinho aparece dizendo "Oi!". |
| **Contas** | Várias assinaturas do Claude ao mesmo tempo (uma pasta `CLAUDE_CONFIG_DIR` por conta), com criação, login e troca pelo widget. |
| **Afazeres** | Temas e planos anotados no widget ou pela linha de comando. Cada plano pode abrir num chat novo ou ir para a fila. |
| **Fila automática** | `tarefas/fila.md` do seu projeto, executada pelo Agendador do Windows com `claude -p`: ordem, dependências, tarefas em paralelo, pausar/cancelar, troca de conta no limite e acompanhamento ao vivo. Nunca faz commit. |
| **Painel web e extensão** | O mesmo monitor no navegador (o endereço aparece no menu do widget; padrão `http://localhost:4317`), no celular (`--lan`) ou no painel lateral do Chrome. |

---

## Pré-requisitos

| Item | Versão | Para quê | Como conferir |
| --- | --- | --- | --- |
| Windows | 10 ou 11 | widget (WPF), Agendador de Tarefas | — |
| **Node.js** | **20 ou mais novo** | servidor, fila, testes | `node --version` |
| PowerShell | 5.1 (já vem no Windows) | widget e scripts da fila | `$PSVersionTable.PSVersion` |
| .NET Framework | 4.x (já vem no Windows) | compilar o `MonitorClaude.exe` (usa o `csc.exe` do sistema) | existe `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe` |
| **Claude Code** | atual, com login feito | os chats que serão monitorados e a fila | `claude --version` |
| Git | qualquer | clonar o repositório | `git --version` |

**Sobre o Claude Code:**

- A fila procura o executável em `%USERPROFILE%\.local\bin\claude.exe`, que é onde o instalador nativo coloca. Se o seu estiver em outro lugar (por exemplo, instalado pelo npm), defina `CLAUDE_EXE` como **variável de ambiente do usuário** (veja [Variáveis de ambiente](#variáveis-de-ambiente)). Variável só no terminal não chega na tarefa agendada.
- A leitura do uso de 5 h / semana chama `claude` pelo `PATH`. Confira que `claude --version` funciona num terminal novo.
- Node instalado pelo nvm-windows também é encontrado (`C:\nvm4w\nodejs` e `%APPDATA%\nvm\current`).

---

## Instalação passo a passo

### 1. Clonar

```powershell
git clone https://github.com/GuilhermeElia/MonitorIA.git "$env:USERPROFILE\MonitorIA"
cd "$env:USERPROFILE\MonitorIA"
```

Qualquer pasta serve; os exemplos usam `%USERPROFILE%\MonitorIA`.

### 2. Criar o `config.json`

```powershell
copy config.example.json config.json
notepad config.json
```

Troque `"~/MeuProjeto"` pela pasta do projeto onde a fila vai rodar (detalhes em [Configuração](#configuração-configjson)). Só vai usar o monitor e os afazeres, sem fila? Pode pular este passo: a aba Fila apenas avisa que não está configurada.

### 3. Liberar scripts do PowerShell (uma vez só)

Se o Windows bloquear `.ps1`:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

Os atalhos e a tarefa agendada já chamam o PowerShell com `-ExecutionPolicy Bypass`, então isso só é preciso para rodar os scripts na mão.

### 4. Compilar o executável e criar os atalhos

```powershell
powershell -ExecutionPolicy Bypass -File exe\build.ps1
```

Isso:

- compila `MonitorClaude.exe` na raiz do repositório (com o ícone `app.ico`);
- cria o atalho **Monitor do Claude** no **Menu Iniciar**;
- cria o mesmo atalho na pasta **Inicialização**, para abrir junto com o Windows. Para não abrir sozinho, apague `shell:startup\Monitor do Claude.lnk`.

Só o exe, sem atalhos: `exe\build.ps1 -SemAtalhos`.

### 5. Abrir

Menu Iniciar → **Monitor do Claude**. O widget sobe o servidor sozinho (`node server.mjs`) e tenta de novo a cada 15 s se ele cair.

Para fixar na barra de tarefas: com o widget aberto, clique com o botão direito no ícone da barra → **Fixar na barra de tarefas**.

Alternativas: `widget.vbs` (abre o exe ou, sem ele, o `widget.ps1` sem console) ou só o servidor com `chat-monitor.cmd` / `npm start`.

### 6. (Opcional) Ligar a fila automática

Depois de [preparar o projeto](#preparando-o-projeto-para-a-fila):

```powershell
powershell -ExecutionPolicy Bypass -File fila\instalar-agendamento.ps1
```

Cria a tarefa agendada (nome em `tarefaAgendada` do `config.json`) que roda `fila\rodar-fila.ps1` no horário de `filaInicio` / `filaIntervaloMinutos` (padrão: toda hora cheia), com a pasta de trabalho no projeto. Ela pode ser ligada e desligada depois pelo widget (aba **Fila**). Para conferir o horário sem mexer no Agendador, acrescente `-Simular`.

---

## Configuração (`config.json`)

Fica na raiz do MonitorIA e **não vai para o git**. Modelo: `config.example.json`.

```json
{
  "projeto": "~/MeuProjeto",
  "tarefaAgendada": "MeuProjeto - fila do Claude",
  "filaInicio": "05:20",
  "filaIntervaloMinutos": 60,
  "filaLimite5h": 80,
  "filaLimiteSemana": 90
}
```

| Campo | Obrigatório | O que é |
| --- | --- | --- |
| `projeto` | para usar a fila | Pasta do projeto. `~` vira a sua pasta de usuário. A fila fica em `<projeto>\tarefas\fila.md`, com `relatorios\` e `logs\` ao lado. |
| `tarefaAgendada` | não | Nome da tarefa no Agendador do Windows. Padrão: `<nome da pasta do projeto> - fila do Claude`. |
| `filaInicio` | não | Hora (`HH:mm`) da primeira execução do dia. Padrão: `"00:00"`. Use a hora em que o limite de 5 h costuma voltar para a fila começar assim que der. |
| `filaIntervaloMinutos` | não | De quantos em quantos minutos a fila tenta de novo, de `5` a `1440` (`1440` = uma vez por dia). Padrão: `60`. A fila roda em `filaInicio`, `+N`, `+2N`… o dia todo, e a contagem recomeça em `filaInicio` todo dia. Tentativa com a fila vazia ou com as contas no limite não gasta uso. |
| `filaLimite5h` | não | Uso de 5 h, em % (`1` a `100`), em que a fila para e o automático desliga. `0` ou ausente: não para. |
| `filaLimiteSemana` | não | O mesmo para o uso da semana. Com mais de uma conta, cada uma sai da fila ao chegar no limite, e o automático só desliga quando todas chegarem. Para voltar, ligue o automático na aba **Fila**. |

- O arquivo pode ser salvo pelo Bloco de Notas (com BOM): é lido normalmente.
- O servidor e o widget leem o `config.json` **ao abrir**. Mudou? Feche o widget (botão direito → **Sair**, ou pelo ícone da bandeja) e abra de novo.
- O horário da fila também muda pela engrenagem do widget (**Fila automática**), que grava o `config.json` e recria a tarefa sozinha. Os limites de uso também mudam lá e valem na hora, sem reabrir o widget.
- Mudou o projeto, o nome da tarefa ou o horário à mão? Rode `fila\instalar-agendamento.ps1` de novo (a tarefa é recriada e continua ligada ou desligada como estava). Para tirar a tarefa antiga, use `-Remover` **antes** de trocar o nome.
- JSON inválido: o servidor escreve o erro no console e segue sem fila.

---

## Contas do Claude (`perfis.json`)

Cada conta é uma pasta de configuração do Claude Code. A conta padrão é `~/.claude`; as outras ficam em `~/.claude-conta2`, `~/.claude-conta3`... (a CLI usa a pasta que estiver em `CLAUDE_CONFIG_DIR`).

**Pelo widget (recomendado):**

1. Clique no **+** ao lado das siglas das contas.
2. O monitor cria a pasta `~/.claude-contaN`, acrescenta a conta no `perfis.json` e abre um terminal com `CLAUDE_CONFIG_DIR` apontando para ela.
3. Faça o login com a assinatura dessa conta. Pronto: o widget passa a mostrar os chats e o uso dela.

No botão direito de cada sigla: **Renomear**, **Entrar / abrir o Claude desta conta (terminal)**, **Usar na fila automática** e **Tirar da lista** (só tira do monitor; a pasta, o login e os chats ficam guardados). O botão **⇄ Trocar** troca os logins entre a conta principal e a escolhida.

**Formato do arquivo** (criado e mantido pelo widget, editável à mão):

```json
{
  "perfis": [
    { "id": "conta1", "nome": "Conta 1", "sigla": "C1", "dir": "~/.claude",       "cor": "#C4B5FD" },
    { "id": "conta2", "nome": "Conta 2", "sigla": "C2", "dir": "~/.claude-conta2", "cor": "#FDBA74", "fila": false }
  ]
}
```

| Campo | O que é |
| --- | --- |
| `id` | identificador único |
| `nome` / `sigla` | como aparece no widget |
| `dir` | pasta de configuração da conta (`~` permitido) |
| `cor` | cor da sigla |
| `fila` | `false` deixa a conta fora da fila automática (padrão: entra) |

Sem `perfis.json`, o monitor mostra uma conta só ("Conta 1", em `~/.claude`) e a fila usa a conta do ambiente. O arquivo é criado sozinho quando você cria ou renomeia uma conta.

**Usar duas contas ao mesmo tempo no VS Code:** abra cada janela com um perfil do VS Code cuja variável `CLAUDE_CONFIG_DIR` aponte para a pasta da conta (por exemplo, um atalho `code --profile "Claude conta 2" <pasta>` com a variável definida no perfil). O monitor enxerga as duas.

---

## Usando o widget

- **Lista de chats:** um card por chat, com cor, título, projeto, conta, agente atual e há quanto tempo. Clique para abrir o chat no VS Code. Filtro por conta no seletor do topo.
- **Uso:** barras de 5 h e da semana por conta. O valor vem da própria CLI e é atualizado de tempos em tempos.
- **Aba na borda:** arraste o widget até a borda esquerda ou direita da tela (sem outro monitor daquele lado) e ele vira uma aba fininha, com contagem por cor e barra de uso. Clique abre; clicar fora ou `Esc` recolhe; arrastar para longe solta.
- **"Oi" do claudezinho:** aparece ao lado do widget quando um chat termina ou precisa de você. Clique abre o chat; botão direito fecha. Para ver um exemplo: botão direito no widget → **Testar o oi do claudezinho**.
- **Abas Afazeres e Fila:** vêm **desligadas**. Para usar, ligue em **Configurações → Afazeres e fila automática** (ver as seções abaixo). Desligar só esconde as abas: a tarefa agendada da fila no Windows não muda.
- Posição, tamanho e preferências ficam em `%LOCALAPPDATA%\claude-chat-widget.json`. Erros de inicialização vão para `%LOCALAPPDATA%\claude-chat-widget.log`.

### Configurações

Engrenagem no cabeçalho (ou botão direito no widget / na bandeja → **Configurações**). Cada mudança vale na hora e fica salva (chave `cfg` do `claude-chat-widget.json`); ao reabrir, volta igual.

| Grupo | Opção | Padrão |
|---|---|---|
| Aparência | Tema: Escuro, Claro ou Igual ao Windows (acompanha o modo do Windows sozinho) | Escuro |
| | Idioma: Igual ao Windows, Português, English, Español | Igual ao Windows |
| | Tamanho: 90%, 100%, 110%, 125% | 100% |
| | Largura: Compacta, Normal, Larga | Normal |
| | Altura da lista: Baixa, Média, Alta | Média |
| | Opacidade do fundo: 100%, 95%, 85%, 75% | 95% |
| O que mostrar | Afazeres e fila automática | desligado |
| | Uso do plano (barras de 5 h e semana) / Agente trabalhando agora | ligados |
| | Animações (bolinhas pulsando) | ligado |
| Fila automática (aparece com afazeres e fila ligados) | Começa às (HH:mm) e Repete a cada (5 min a 1x por dia), com a próxima execução; "Começar daqui a 2 min" para testar. Grava `filaInicio`/`filaIntervaloMinutos` no `config.json` e recria a tarefa agendada | 00:00, a cada 1 h |
| | Parar com uso de 5 h / da semana em: não parar, 50% a 95% | não parar |
| Avisos | Quando um chat terminar / precisar de você | ligados |
| | Tocar som / Usar o balão do Windows em vez do claudezinho | desligados |
| Janela | Sempre por cima | ligado |
| | Abrir junto com o Windows (atalho na pasta Inicialização) | como estiver |

Quando as abas não cabem na largura escolhida (ex.: Compacta com Afazeres e Fila), a aba aberta fica com o nome e as outras viram símbolo + contagem (nome no tooltip). Na largura Compacta, a barrinha encolhida mostra só o uso de 5 h (a semana fica no tooltip).

### Idiomas

Os textos do widget ficam em `i18n/<idioma>.json` (`pt-BR`, `en`, `es`). O `pt-BR.json` é a base: chave que faltar em outro idioma aparece em português. Para um idioma novo: copiar o `pt-BR.json`, traduzir e incluir o código em `widget-i18n.ps1` (`$WIDGET_IDIOMAS` e `Get-WidgetLang`) e em `widget-config.ps1` (opções de `idioma`). Os testes conferem que todo idioma tem as mesmas chaves e os mesmos `{0}`.

Ainda em português em qualquer idioma: o conteúdo das abas Afazeres e Fila e o status dos chats que vem do servidor ("Trabalhando", "Precisa de você"...).

---

## Afazeres

Na aba **Afazeres**: crie **temas** (ex.: Trabalho, Pessoal) e **planos** dentro deles. Em cada plano:

- **▶ Abrir num chat novo:** começa um chat do Claude Code com o texto do plano.
- **Mandar para a fila:** vira uma linha em "Pendentes" da `fila.md`. O plano sai da aba Afazeres enquanto estiver na fila e volta se for tirado de lá.
- Editar, concluir e excluir pelo menu (botão direito).

**Pela linha de comando** (útil para agentes anotarem pendências):

```powershell
node "$env:USERPROFILE\MonitorIA\afazer.mjs" --tema "Pendências da IA" --texto "o que precisa ser feito"
node "$env:USERPROFILE\MonitorIA\afazer.mjs" --listar
```

Cria o tema se não existir e não duplica plano aberto com o mesmo texto. Com o servidor ligado, o widget atualiza na hora; desligado, grava direto no `afazeres.json`.

---

## Fila automática

### Como funciona

1. A tarefa agendada (ou o ▶ do widget) roda `fila\rodar-fila.ps1`, que acha o Node e chama `fila\rodar-fila.mjs`.
2. O script lê `<projeto>\tarefas\fila.md`. Fila vazia: sai sem gastar uso.
3. Escolhe a próxima tarefa, move a linha para **Em andamento** e chama o Claude sem interface, na pasta do projeto:
   `claude -p "<a tarefa>" --append-system-prompt "<instruções da fila>" --permission-mode acceptEdits`
   com `AskUserQuestion`, `git commit` e `git push` **bloqueados**.
4. O Claude faz a tarefa, escreve o relatório em `tarefas\relatorios\` e move a linha para **Aguardando autorização de commit** (ou **Bloqueadas**, com o motivo).
5. Repete até 10 tarefas por execução ou até todas as contas baterem o limite.

### O arquivo `tarefas/fila.md`

```markdown
# Fila de tarefas

## Pendentes
- [ ] criar a tela de login com validação
- [ ] escrever os testes da API de pedidos <!-- id:b2 --> <!-- depois:a1 -->
- [ ] revisar textos da landing <!-- paralelo -->

## Em andamento

## Aguardando autorização de commit

## Bloqueadas
```

- Os quatro títulos de seção precisam existir (o começo do nome basta: "Pendentes", "Em andamento", "Aguardando…", "Bloqueadas").
- Uma tarefa por linha começando com `- `. **A ordem é a prioridade.**
- Quanto mais detalhe na linha (arquivos, telas, regras), melhor o resultado.

**Marcas no fim da linha** (comentários HTML, invisíveis no Markdown; o widget cria a maioria):

| Marca | Efeito |
| --- | --- |
| `<!-- afazer:ID -->` | veio dos afazeres do widget |
| `<!-- id:ID -->` | id de tarefa escrita à mão (criado quando preciso) |
| `<!-- depois:ID1,ID2 -->` | só começa quando essas terminaram |
| `<!-- paralelo -->` | não espera a vez: roda junto com as outras (até 3 ao mesmo tempo) |
| `<!-- pausada -->` | não roda até tirar a marca |
| `<!-- cancelar -->` | o script para o Claude dela e tira a linha |

### Regras de execução

- **Em andamento** interrompido (limite de uso, PC desligado) é retomado primeiro, de onde parou.
- Depois, **Pendentes** de cima para baixo. Tarefa normal: uma por vez. `paralelo`: junto com as outras, até 3.
- `depois:X` só começa quando X está em "Aguardando autorização" ou já saiu da fila. Se X ficar bloqueada, ela continua esperando.
- **Contas:** as do `perfis.json`, na ordem, só as com login e sem `"fila": false`. Bateu o limite, a tarefa recomeça na próxima conta. Antes de começar, o script consulta o monitor (se estiver aberto) e pula contas que já estão em 100%.
- Na primeira tarefa de cada conta, a pasta do projeto é marcada como confiável no `.claude.json` daquela conta (sem isso o `claude -p` ignora as permissões do projeto).
- Trava contra duas execuções ao mesmo tempo (`tarefas\.rodando.lock`). As tarefas rodando agora ficam em `tarefas\.execucao.json`.
- Logs: `tarefas\logs\agendador.log` (resumo) e um `.log` por tarefa, apagados depois de 30 dias.

### Aba Fila do widget

- Seções: rodando agora, esperando (numeradas na ordem real de execução), pronto e bloqueadas.
- Em cada tarefa: ▲▼ (ordem), ✕ (tirar), **⋯** (rodar em paralelo, rodar só depois de…, tirar dependências), relatório e ✓ concluir.
- Tarefa em andamento: **⏸ Pausar**, **▷ Retomar** e **□ Cancelar**. O widget só põe a marca; o script confere a cada 2 s e para o Claude da tarefa. O que ele já alterou no código fica como está.
- **Contas da fila:** liga/desliga cada conta.
- **▶ Rodar agora** e o **liga/desliga do automático** (habilita ou desabilita a tarefa agendada).

### Comandos

```powershell
cd "$env:USERPROFILE\MonitorIA"
npm run fila:verificar     # só diz o que rodaria agora
npm run fila               # roda agora (igual ao ▶ do widget)
npm run fila:acompanhar    # acompanha ao vivo cada passo do Claude da fila (principal e subagentes)
Start-ScheduledTask -TaskName 'MeuProjeto - fila do Claude'
powershell -ExecutionPolicy Bypass -File fila\instalar-agendamento.ps1 -Remover
```

`acompanhar-fila` aceita `--historico N` (passos antigos ao abrir, padrão 25) e `--horas H` (sessões das últimas H horas, padrão 8).

---

## Preparando o projeto para a fila

A fila roda o Claude **sem ninguém olhando**, então tudo o que pediria confirmação é negado. Antes de ligar:

### 1. Criar a fila

```powershell
mkdir "<projeto>\tarefas"
```

e crie `tarefas\fila.md` com as quatro seções do exemplo acima.

### 2. Liberar as permissões no projeto

Em `<projeto>\.claude\settings.json`, libere o que o Claude vai precisar (comandos de build, testes, edição):

```json
{
  "permissions": {
    "allow": ["Bash", "PowerShell", "Read", "Edit", "Write", "Glob", "Grep", "WebFetch", "WebSearch", "Agent", "Skill"],
    "ask": ["Bash(git commit *)", "Bash(git push *)"]
  }
}
```

Ajuste ao seu gosto. A fila já bloqueia `git commit` e `git push` por conta própria.

### 3. (Opcional) Instruções próprias do projeto

Sem nada, o Claude recebe as instruções genéricas de `fila\prompt-fila.md`. Para regras do seu projeto (pipeline de agentes, onde registrar decisões, quem autoriza commit), crie `<projeto>\tarefas\prompt-fila.md`: se existir, é ele que vale. Use o genérico como ponto de partida. O arquivo é relido a cada tarefa.

> A primeira mensagem de cada sessão da fila começa com "Modo automático da fila de tarefas". É assim que o `acompanhar-fila` acha as sessões; não mude esse começo.

### 4. Acompanhar pelo VS Code (opcional)

Em `<projeto>\.vscode\tasks.json`:

```json
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "Acompanhar fila automática",
      "type": "process",
      "command": "node",
      "args": ["${env:USERPROFILE}/MonitorIA/fila/acompanhar-fila.mjs"],
      "isBackground": true,
      "problemMatcher": [],
      "presentation": { "reveal": "always", "panel": "dedicated", "clear": true }
    }
  ]
}
```

Terminal → Executar Tarefa… → **Acompanhar fila automática**.

### 5. Limitações

- A tarefa agendada só roda com o **PC ligado e o usuário logado** (não guarda senha) e não acorda o PC da suspensão.
- Tarefas em paralelo mexem na mesma pasta: use paralelo para áreas diferentes do código.

---

## Painel web, celular e extensão do Chrome

- **Navegador:** com o widget aberto (ou `npm start`), use "Abrir o painel" no menu do widget (ou `http://localhost:4317`, se for a primeira porta livre).
- **Celular na mesma rede:** `node server.mjs --lan`. O terminal mostra a URL com um token (`/?k=...`); sem o token, o acesso de fora é recusado. O Firewall do Windows pode pedir para liberar o Node na rede privada. Se o widget já está aberto, o servidor dele já está no ar: use `--port 5000` para subir outro.
- **Outras opções do servidor:** `--port N` (sem ele, o servidor usa a primeira porta livre de 4317 a 4336, ver "Mais de um usuário no mesmo PC") e `--days N` (chats dos últimos N dias, padrão 3).
- **Extensão do Chrome / Edge:**
  1. Abra `chrome://extensions` e ligue o **Modo do desenvolvedor**.
  2. **Carregar sem compactação** → escolha a pasta `extension` do MonitorIA.
  3. O ícone mostra a contagem e avisa quando um chat termina; o painel lateral mostra a lista. Ela procura o servidor nas portas 4317 a 4336 de `localhost` (fica com o primeiro que responder), então o servidor precisa estar rodando.
  - Ícones: `npm run icones` regera os PNG da extensão e o `app.ico` a partir do desenho em `extension/gen-icons.mjs`.

---

## Variáveis de ambiente

Nenhuma é obrigatória. Para valerem na **tarefa agendada**, defina como variável do **usuário** (Configurações → Sistema → Sobre → Configurações avançadas → Variáveis de ambiente, ou `setx NOME valor`) e faça logoff/logon.

| Variável | Padrão | Para quê |
| --- | --- | --- |
| `CLAUDE_EXE` | `%USERPROFILE%\.local\bin\claude.exe` | executável do Claude usado pela fila e pela abertura de contas |
| `MONITORIA_PROJETO` | `projeto` do `config.json` | pasta do projeto (tem prioridade sobre o arquivo) |
| `FILA_FILE` / `CHAT_MONITOR_FILA` | `<projeto>\tarefas\fila.md` | outro arquivo de fila |
| `CHAT_MONITOR_PORT` | `4317` | porta fixa do servidor (sem ela, cada usuário usa a primeira livre de 4317 a 4336) |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | conta padrão do servidor quando não há `perfis.json` |
| `FILA_PERFIS` | `perfis.json` do MonitorIA | outro arquivo de contas para a fila |
| `FILA_MONITOR_URL` | porta do usuário em `/api/live` | onde a fila consulta o uso das contas |
| `FILA_CONTROLE_MS` | `2000` | de quanto em quanto a fila confere pausar/cancelar |
| `FILA_FAKE_CLAUDE` | — | **só testes:** troca o Claude por um script Node simulado |

---

## Arquivos locais (fora do git)

| Arquivo | Onde | Conteúdo |
| --- | --- | --- |
| `config.json` | raiz do MonitorIA | projeto da fila e nome da tarefa agendada |
| `perfis.json` | raiz do MonitorIA | contas do Claude |
| `afazeres.json` | raiz do MonitorIA | temas e planos |
| `MonitorClaude.exe` | raiz do MonitorIA | gerado pelo `exe\build.ps1` |
| `claude-chat-widget.json` / `.log` | `%LOCALAPPDATA%` | posição e preferências do widget, log de erros |
| `tarefas\fila.md`, `relatorios\`, `logs\`, `prompt-fila.md` | no seu projeto | a fila e o que ela produz |

Faça backup do `perfis.json` e do `afazeres.json` se for formatar a máquina.

---

## Estrutura do repositório

```
server.mjs              servidor: só o HTTP e a partida (liga as peças abaixo)
servidor/               o resto do servidor, um arquivo por assunto: base, perfis, custo, leitura (JSONL),
                        afazeres, fila, uso (plano), contas, memoria (grupos), troca, vivo (chats abertos)
porta.mjs               porta por usuário (arquivo + identidade do servidor)
verificar.mjs           confere a instalação (npm run verificar)
config.mjs              leitura do config.json (servidor e fila)
config.example.json     modelo do config.json
index.html              painel web
widget.ps1              widget WPF (PowerShell 5.1)
widget-config.ps1       configurações do widget: padrões, validação e o arquivo de estado
widget-i18n.ps1         idiomas do widget (escolha do idioma e leitura dos textos)
i18n/                   textos do widget por idioma (pt-BR, en, es)
widget.vbs              abre o widget sem console
chat-monitor.cmd        só o servidor + navegador (aceita --lan)
app.ico                 ícone do claudezinho
afazer.mjs              cria/lista afazeres pela linha de comando
usage-probe.mjs         lê o uso de 5 h / semana de uma conta pela CLI
exe/
  MonitorClaude.cs      executável que roda o widget.ps1 no próprio processo
  build.ps1             compila o exe e cria os atalhos
extension/              extensão do Chrome (manifest v3) e gerador dos ícones
fila/
  rodar-fila.mjs        escolhe e roda as tarefas (claude -p), contas, pausar/cancelar
  rodar-fila.ps1        ponto de entrada da tarefa agendada (acha o Node)
  instalar-agendamento.ps1  cria/remove a tarefa agendada (-Simular só mostra; -Inicio/-IntervaloMinutos grava o horário)
  agenda.ps1            horário da fila: valida filaInicio/filaIntervaloMinutos e calcula a próxima execução
  acompanhar-fila.mjs   acompanha ao vivo as sessões da fila
  prompt-fila.md        instruções genéricas do modo automático
tests/                  testes (node --test), inclusive de segurança
decisoes/               registro das decisões, por assunto (monitor, fila)
CLAUDE.md               regras para o Claude Code trabalhar neste repositório
```

---

## Testes

```powershell
npm test
```

Não gastam uso do Claude nem mexem nos seus dados (tudo em pastas temporárias). Cobrem:

- `config.json`: padrões, `~`, BOM, arquivo inválido, prioridade das variáveis de ambiente;
- fila de ponta a ponta com um Claude simulado (`tests/apoio/claude-falso.mjs`): dependência, pasta do projeto, prompt do projeto e o genérico, fila vazia, `--so-verificar`;
- servidor com e sem projeto configurado;
- "terminou de verdade" com agentes e comandos em segundo plano.

---

## Atualizar, desinstalar e mover de pasta

**Atualizar:**

```powershell
cd "$env:USERPROFILE\MonitorIA"
git pull
powershell -ExecutionPolicy Bypass -File exe\build.ps1 -SemAtalhos   # se exe/ mudou
```

Depois feche e abra o widget.

**Mover a pasta do MonitorIA:** depois de mover, rode `exe\build.ps1` (refaz os atalhos) e `fila\instalar-agendamento.ps1` (refaz a tarefa). Na extensão do Chrome, remova e carregue de novo a pasta `extension`. Se outras ferramentas apontam para o caminho antigo, uma junção resolve: `mklink /J <caminho antigo> <caminho novo>`.

**Desinstalar:**

```powershell
powershell -ExecutionPolicy Bypass -File fila\instalar-agendamento.ps1 -Remover
Remove-Item "$([Environment]::GetFolderPath('Programs'))\Monitor do Claude.lnk", "$([Environment]::GetFolderPath('Startup'))\Monitor do Claude.lnk"
```

Feche o widget, desafixe da barra e apague a pasta. As pastas `~/.claude-contaN` das contas extras continuam existindo (têm login e chats); apague se não for usar.

---

## Mais de um usuário no mesmo PC

A porta 4317 é única na máquina, então cada servidor escolhe a primeira livre entre **4317 e 4336** que não seja de outro usuário (`/api/quem` devolve um id por usuário e pasta). A porta escolhida fica em `%LOCALAPPDATA%\claude-chat-monitor-porta.json` (por usuário do Windows). Widget, `afazer.mjs` e a fila leem dela; o widget ainda confere o `srv` de cada resposta e ignora a de outro servidor. A extensão do Chrome não lê arquivos: procura nas 20 portas e fica com o primeiro servidor que responde.

`npm run verificar` confere a instalação (Node, PowerShell, Claude Code, contas, projeto da fila e servidor) e diz o que falta.

## Solução de problemas

| Sintoma | O que fazer |
| --- | --- |
| Widget não abre | Rode `powershell -NoProfile -ExecutionPolicy Bypass -STA -File widget.ps1` num terminal para ver o erro; veja `%LOCALAPPDATA%\claude-chat-widget.log`. |
| Widget abre sem chats ("servidor desligado") | Rode `npm run verificar` (diz o que falta). Confira `node --version` e rode `node server.mjs` para ver o erro. A porta fica em `%LOCALAPPDATA%\claude-chat-monitor-porta.json`. |
| Os dados não atualizam (mais de um usuário no PC) | Reabra o widget: ele confere o id do servidor e sobe o seu, numa porta própria. Ver "Mais de um usuário no mesmo PC". |
| Conta aparece "sem login" | Botão direito na sigla → **Entrar / abrir o Claude desta conta** e faça o login. |
| Uso de 5 h / semana não aparece | `claude --version` precisa funcionar num terminal novo (o `claude` tem que estar no `PATH`). |
| Aba Fila: "Fila não configurada" | Crie o `config.json` com `projeto` e reabra o widget. |
| Aba Fila: "Não achei a fila" | Crie `<projeto>\tarefas\fila.md` com as quatro seções. |
| "Não achei a tarefa agendada" | Rode `fila\instalar-agendamento.ps1`. Conferir o nome: `tarefaAgendada` do `config.json`. |
| Fila não faz nada | `npm run fila:verificar`. Veja `tarefas\logs\agendador.log`. Tarefa esperando dependência ou pausada não roda. |
| `claude.exe nao encontrado` no log | Defina `CLAUDE_EXE` como variável do usuário com o caminho certo. |
| Tarefa trava ou falha por permissão | Libere as ferramentas em `<projeto>\.claude\settings.json` (veja [Preparando o projeto](#preparando-o-projeto-para-a-fila)). |
| "Ja existe uma execucao em andamento" | Outra execução está rodando. Se nenhuma estiver (PC reiniciou), apague `tarefas\.rodando.lock`. |
| Tarefa parada em "Em andamento" | Foi interrompida (limite ou PC desligado): é retomada na próxima execução. Use ▶ para rodar já. |
| `build.ps1` falha | Confira se existe `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`. |

---

## Segurança e privacidade

- O monitor **só lê** os históricos do Claude Code; não manda nada para fora da máquina.
- Por padrão o servidor escuta só em `127.0.0.1`. Com `--lan` ele abre para a rede local (`0.0.0.0`), e quem acessa de outro aparelho precisa do token da URL.
- As ações que alteram dados (afazeres, fila, contas) só aceitam chamadas locais com JSON e um cabeçalho próprio, então um site aberto no navegador não consegue disparar essas ações.
- A fila nunca faz `git commit` nem `git push`, e não faz perguntas: o que termina fica esperando a sua revisão em "Aguardando autorização de commit".
- `perfis.json`, `afazeres.json` e `config.json` ficam fora do git. Login e tokens ficam nas pastas do próprio Claude Code (`~/.claude*`), nunca no MonitorIA.
