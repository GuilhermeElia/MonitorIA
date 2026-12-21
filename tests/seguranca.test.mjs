// Segurança do servidor: DNS rebinding (cabeçalho Host), ações só com chamada local + cabeçalho próprio,
// token do modo rede e link de relatório que tenta sair da pasta tarefas/relatorios.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Sobe uma cópia do servidor numa pasta temporária. Devolve a porta, o token (modo rede) e como parar. */
async function subir({ lan = false, config = null } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'monitoria-seg-'));
  for (const f of ['server.mjs', 'config.mjs', 'porta.mjs', 'index.html']) fs.copyFileSync(path.join(RAIZ, f), path.join(base, f));
  fs.cpSync(path.join(RAIZ, 'servidor'), path.join(base, 'servidor'), { recursive: true }); // modulos do servidor
  const conta = path.join(base, 'conta');
  fs.mkdirSync(path.join(conta, 'projects'), { recursive: true });
  fs.writeFileSync(path.join(base, 'perfis.json'), JSON.stringify({ perfis: [{ id: 't', nome: 'Teste', sigla: 'T', dir: conta }] }));
  if (config) fs.writeFileSync(path.join(base, 'config.json'), JSON.stringify(config));
  const port = 45000 + Math.floor(Math.random() * 1000);
  const args = [path.join(base, 'server.mjs'), '--port', String(port), ...(lan ? ['--lan'] : [])];
  const env = { ...process.env, MONITORIA_PROJETO: '', FILA_FILE: '', CHAT_MONITOR_FILA: '' };
  const srv = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
  let saida = '';
  srv.stdout.on('data', (d) => { saida += d; });
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const token = saida.match(/\?k=([0-9a-f]+)/)?.[1] ?? null;
    if (saida.includes('Local:') && (!lan || token)) return { port, token, parar: () => srv.kill() };
  }
  srv.kill();
  throw new Error(`servidor não subiu:\n${saida}`);
}

/** Requisição com o Host escolhido (o fetch não deixa trocar o Host). */
function pedir({ ip = '127.0.0.1', port, caminho = '/api/live', host, metodo = 'GET', headers = {}, corpo }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: ip, port, path: caminho, method: metodo, headers: { host: host ?? `127.0.0.1:${port}`, ...headers } }, (res) => {
      let b = '';
      res.on('data', (d) => { b += d; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, corpo: b }));
    });
    req.on('error', reject);
    if (corpo) req.write(corpo);
    req.end();
  });
}

const ipDaRede = () => Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address ?? null;

test('DNS rebinding: Host de outro domínio é barrado; nomes locais passam', async () => {
  const { port, parar } = await subir();
  try {
    assert.equal((await pedir({ port, host: `site-malicioso.com:${port}` })).status, 403);
    assert.equal((await pedir({ port, host: `localhost.site-malicioso.com:${port}` })).status, 403);
    assert.equal((await pedir({ port, host: `localhost:${port}` })).status, 200);
    assert.equal((await pedir({ port, host: `127.0.0.1:${port}` })).status, 200);
  } finally { parar(); }
});

test('modo rede (--lan): DNS rebinding também é barrado (antes passava)', async () => {
  const { port, parar } = await subir({ lan: true });
  try {
    // um site que aponta o domínio dele para 127.0.0.1: chega como loopback, mas com o Host dele
    assert.equal((await pedir({ port, host: `site-malicioso.com:${port}` })).status, 403);
    const corpo = JSON.stringify({ op: 'addTheme', nome: 'invasor' });
    const post = await pedir({ port, caminho: '/api/todos', metodo: 'POST', host: `site-malicioso.com:${port}`,
      headers: { 'content-type': 'application/json', 'x-chat-monitor': '1' }, corpo });
    assert.equal(post.status, 403);
    // pelo nome local e pelo nome da máquina continua funcionando
    assert.equal((await pedir({ port, host: `localhost:${port}` })).status, 200);
    assert.equal((await pedir({ port, host: `${os.hostname().toLowerCase()}:${port}` })).status, 200);
  } finally { parar(); }
});

test('modo rede (--lan): de outro IP, só com o token certo', async (t) => {
  const ip = ipDaRede();
  if (!ip) { t.skip('máquina sem IPv4 de rede'); return; }
  const { port, token, parar } = await subir({ lan: true });
  try {
    const host = `${ip}:${port}`;
    assert.equal((await pedir({ ip, port, host })).status, 401);
    assert.equal((await pedir({ ip, port, host, caminho: '/api/live?k=errado' })).status, 401);
    assert.equal((await pedir({ ip, port, host, caminho: `/api/live?k=${'0'.repeat(token?.length ?? 24)}` })).status, 401);
    assert.equal((await pedir({ ip, port, host, caminho: `/api/live?k=${token}` })).status, 200);
    // ações que alteram dados: nunca de fora da máquina, nem com token
    const post = await pedir({ ip, port, host, caminho: `/api/todos?k=${token}`, metodo: 'POST',
      headers: { 'content-type': 'application/json', 'x-chat-monitor': '1' }, corpo: JSON.stringify({ op: 'addTheme', nome: 'x' }) });
    assert.equal(post.status, 403);
  } finally { parar(); }
});

test('ações exigem JSON + cabeçalho próprio (um formulário de site não consegue mandar)', async () => {
  const { port, parar } = await subir();
  try {
    const corpo = JSON.stringify({ op: 'addTheme', nome: 'x' });
    for (const caminho of ['/api/todos', '/api/perfis', '/api/contas/trocar']) {
      const semCabecalho = await pedir({ port, caminho, metodo: 'POST', headers: { 'content-type': 'application/json' }, corpo });
      assert.equal(semCabecalho.status, 403, `${caminho} sem cabeçalho`);
      const formulario = await pedir({ port, caminho, metodo: 'POST', headers: { 'content-type': 'text/plain', 'x-chat-monitor': '1' }, corpo });
      assert.equal(formulario.status, 403, `${caminho} sem JSON`);
    }
  } finally { parar(); }
});

test('/api/session não lê arquivo fora da pasta de projetos', async () => {
  const { port, parar } = await subir();
  try {
    for (const q of ['p=..&s=perfis', 'p=..%2F..&s=x', 'p=x&s=..%2F..%2Fperfis', 'p=x&s=y&a=..%2F..%2Fz']) {
      assert.equal((await pedir({ port, caminho: `/api/session?${q}` })).status, 404, q);
    }
  } finally { parar(); }
});

test('link de relatório só vale para .md dentro de tarefas/relatorios', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'monitoria-proj-'));
  fs.mkdirSync(path.join(proj, 'tarefas', 'relatorios'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'tarefas', 'fila.md'), [
    '# Fila', '', '## Pendentes', '', '## Em andamento', '', '## Aguardando autorização de commit',
    '- [x] boa — [relatório](relatorios/2026-ok.md) <!-- id:a1 -->',
    '- [x] sai da pasta — [relatório](relatorios/../../malicioso.exe) <!-- id:a2 -->',
    '- [x] codificado — [relatório](relatorios/%2e%2e/%2e%2e/x.md) <!-- id:a3 -->',
    '- [x] não é md — [relatório](relatorios/script.bat) <!-- id:a4 -->',
    '- [x] atalho — [relatório](relatorios/x.lnk) <!-- id:a5 -->',
    '', '## Bloqueadas', '',
  ].join('\n'));
  const { port, parar } = await subir({ config: { projeto: proj } });
  try {
    const live = JSON.parse((await pedir({ port })).corpo);
    const porId = new Map(live.fila.entries.map((e) => [e.key, e.relatorio]));
    assert.equal(porId.get('i:a1'), path.join(proj, 'tarefas', 'relatorios', '2026-ok.md'));
    for (const k of ['i:a2', 'i:a3', 'i:a4', 'i:a5']) assert.equal(porId.get(k), null, k);
  } finally { parar(); }
});
