// Servidor + config.json: com projeto configurado, /api/live traz a fila do projeto e o nome da tarefa
// agendada; sem config.json, a fila fica desligada e as operações devolvem um aviso claro.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Copia o servidor para uma pasta temporária (com conta falsa e, se pedido, config.json) e sobe numa porta livre. */
async function subir(config) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'monitoria-srv-'));
  for (const f of ['server.mjs', 'config.mjs', 'porta.mjs', 'index.html']) fs.copyFileSync(path.join(RAIZ, f), path.join(base, f));
  fs.cpSync(path.join(RAIZ, 'servidor'), path.join(base, 'servidor'), { recursive: true }); // modulos do servidor
  const conta = path.join(base, 'conta');
  fs.mkdirSync(path.join(conta, 'projects'), { recursive: true });
  fs.writeFileSync(path.join(base, 'perfis.json'), JSON.stringify({ perfis: [{ id: 't', nome: 'Teste', sigla: 'T', dir: conta }] }));
  if (config) fs.writeFileSync(path.join(base, 'config.json'), JSON.stringify(config));
  const port = 44000 + Math.floor(Math.random() * 1000);
  const env = { ...process.env, MONITORIA_PROJETO: '', FILA_FILE: '', CHAT_MONITOR_FILA: '' };
  const srv = spawn(process.execPath, [path.join(base, 'server.mjs'), '--port', String(port)], { stdio: 'ignore', env });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try { if ((await fetch(`${url}/api/live`)).ok) return { url, srv }; } catch { /* ainda subindo */ }
  }
  srv.kill();
  throw new Error('servidor não respondeu');
}

const op = (url, corpo) => fetch(`${url}/api/todos`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-chat-monitor': '1' }, body: JSON.stringify(corpo),
});

test('com config.json: /api/live mostra a fila do projeto e o nome da tarefa agendada', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'monitoria-proj-'));
  fs.mkdirSync(path.join(proj, 'tarefas'));
  fs.writeFileSync(path.join(proj, 'tarefas', 'fila.md'), '# Fila\n\n## Pendentes\n- [ ] tarefa do teste <!-- id:abc123 -->\n\n## Em andamento\n\n## Aguardando autorização de commit\n\n## Bloqueadas\n');
  const { url, srv } = await subir({ projeto: proj, tarefaAgendada: 'Teste - fila' });
  try {
    const live = await (await fetch(`${url}/api/live`)).json();
    assert.ok(live.fila, 'a fila deve vir no /api/live');
    assert.equal(path.resolve(live.fila.file), path.join(proj, 'tarefas', 'fila.md'));
    assert.equal(live.fila.tarefaAgendada, 'Teste - fila');
    assert.equal(live.fila.counts.pendente, 1);
  } finally { srv.kill(); }
});

test('sem config.json: fila desligada e operação da fila devolve aviso de configuração', async () => {
  const { url, srv } = await subir(null);
  try {
    const live = await (await fetch(`${url}/api/live`)).json();
    assert.equal(live.fila, null);
    const r = await op(url, { op: 'filaPausar', key: 'i:abc123', on: true });
    assert.equal(r.status, 400);
    const j = await r.json();
    assert.match(j.error, /config\.json/);
  } finally { srv.kill(); }
});
