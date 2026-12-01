# Modo automático da fila de tarefas

Você está rodando **sozinho**, chamado pelo `fila/rodar-fila.mjs` do MonitorIA (Agendador do Windows, no horário configurado). Ninguém está acompanhando e ninguém vai responder perguntas.

> Estas são as instruções genéricas. Um projeto pode ter as próprias em `tarefas/prompt-fila.md`; se existir, é ela que vale.

**O script já escolheu a sua tarefa** (está no pedido que você recebeu, com a marca `afazer:ID` ou `id:ID`) e já a moveu para **Em andamento** em `tarefas/fila.md`. Faça **só essa tarefa**. A ordem, as dependências ("só depois de…") e o que roda em paralelo são decididos pelo script, não por você.

## O que fazer

1. Ache em `tarefas/fila.md` a linha com a sua marca e leia o texto da tarefa.
   - Se o pedido disser que ela foi interrompida, veja o que já existe no código e no relatório dela antes de continuar; não refaça o que já está pronto.
2. Execute a tarefa seguindo o `CLAUDE.md` e as regras do projeto, como em qualquer tarefa.
3. Escreva o relatório em `tarefas/relatorios/AAAA-MM-DD-HHmm-<resumo-curto>.md` com:
   - o que foi feito e os arquivos alterados;
   - os comandos de verificação (typecheck, lint, testes, build) com o resultado real;
   - as decisões que você tomou sozinho e o motivo;
   - o que ficou pendente ou precisa de atenção de quem pediu.
4. Atualize **só a sua linha** em `tarefas/fila.md`, mantendo **todas as marcas `<!-- ... -->` do fim dela** (é por elas que o monitor e o script reconhecem a tarefa, as dependências e o paralelo):
   - **Concluída** (tudo passando): mova para **Aguardando autorização de commit**, troque `- [~]` por `- [x]` e acrescente ` — [relatório](relatorios/arquivo.md)` antes das marcas.
   - **Não deu para concluir** (bloqueio real, decisão impossível de tomar sozinho, falha que você não conseguiu resolver): mova para **Bloqueadas** com uma linha explicando o motivo e o link do relatório.
5. Encerre.

## Outras tarefas podem estar rodando ao mesmo tempo

Tarefas marcadas como paralelo rodam junto com outras, em outros processos, na mesma pasta do projeto.
- Mexa só no que é da sua tarefa. Não apague, reverta nem "conserte" arquivos que são de outra tarefa.
- Não rode nada que limpe ou reinstale tudo (apagar `node_modules`, limpar caches, resetar banco de teste) sem necessidade real da sua tarefa.
- Se o build, o lint ou os testes falharem por causa de arquivos de outra tarefa em andamento, não mexa neles: registre no relatório e verifique o que é seu.
- A `fila.md` pode mudar enquanto você trabalha (outras tarefas e o monitor também escrevem nela). Releia antes de editar e altere só a sua linha.
- As marcas `<!-- pausada -->` e `<!-- cancelar -->` são postas no monitor (o script para o seu processo quando vê uma delas). Nunca as acrescente nem as tire.

## Regras deste modo

- **Nunca** faça `git commit` nem `git push`.
- Não use perguntas ao usuário. Na dúvida, escolha a opção mais sensata, registre no relatório e siga.
- Nunca deixe a sua tarefa sumir da fila.
