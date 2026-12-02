// Simula o `claude -p` nos testes da fila (FILA_FAKE_CLAUDE): não gasta uso nem mexe em código.
// Registra o que recebeu (pasta, pedido, prompt de sistema, conta) em FAKE_REGISTRO (uma linha JSON por chamada)
// e faz o que o Claude de verdade faria no fim: move a linha da tarefa para "Aguardando autorização de commit".
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const valor = (nome) => {
  const i = args.indexOf(nome);
  return i >= 0 ? args[i + 1] ?? null : null;
};
const pedido = valor('-p') ?? '';
const sistema = valor('--append-system-prompt');

if (process.env.FAKE_REGISTRO) {
  fs.appendFileSync(process.env.FAKE_REGISTRO, JSON.stringify({
    cwd: process.cwd(), pedido, sistema, configDir: process.env.CLAUDE_CONFIG_DIR ?? null,
  }) + '\n');
}

// FAKE_ESPERA_MS: demora antes de terminar (para testar parar no meio)
if (Number(process.env.FAKE_ESPERA_MS) > 0) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_ESPERA_MS)));

const marca = pedido.match(/marcada com "((?:afazer|id):\w+)"/)?.[1];
const arq = path.join(process.cwd(), 'tarefas', 'fila.md');
if (marca && fs.existsSync(arq)) {
  const linhas = fs.readFileSync(arq, 'utf8').split('\n');
  const i = linhas.findIndex((l) => l.includes(`<!-- ${marca} -->`));
  if (i >= 0) {
    const [linha] = linhas.splice(i, 1);
    const pronta = (linha ?? '').replace('- [~]', '- [x]');
    const j = linhas.findIndex((l) => l.startsWith('## Aguardando'));
    linhas.splice(j + 1, 0, pronta);
    fs.writeFileSync(arq, linhas.join('\n'));
  }
}
console.log('claude falso: terminei');
