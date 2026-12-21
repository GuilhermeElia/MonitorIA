// Porta por usuario: dois servidores (dois usuarios/pastas) no mesmo PC nao se confundem.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { acharClaude } from '../config.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function copia() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'monitoria-porta-'));
  for (const f of ['server.mjs', 'config.mjs', 'porta.mjs', 'index.html']) fs.copyFileSync(path.join(RAIZ, f), path.join(base, f));
  fs.cpSync(path.join(RAIZ, 'servidor'), path.join(base, 'servidor'), { recursive: true }); // modulos do servidor
  const conta = path.join(base, 'conta');
  fs.mkdirSync(path.join(conta, 'projects'), { recursive: true });
  fs.writeFileSync(path.join(base, 'perfis.json'), JSON.stringify({ perfis: [{ id: 't', nome: 'Teste', sigla: 'T', dir: conta }] }));
  return base;
}

function subir(base, arq, portaBase) {
  const env = { ...process.env, MONITORIA_PORTA_ARQ: arq, MONITORIA_PORTA_BASE: String(portaBase), MONITORIA_PROJETO: '', FILA_FILE: '', CHAT_MONITOR_FILA: '', CHAT_MONITOR_PORT: '' };
  const srv = spawn(process.execPath, [path.join(base, 'server.mjs')], { stdio: 'ignore', env });
  const saiu = new Promise((r) => srv.once('exit', (c) => r(c)));
  return { srv, saiu };
}

const esperarPorta = async (arq) => {
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try { const j = JSON.parse(fs.readFileSync(arq, 'utf8')); if (j.porta) return j; } catch { /* ainda subindo */ }
  }
  throw new Error('servidor nao gravou a porta');
};

test('dois usuarios: o segundo servidor pega outra porta e cada um fica com o seu id', async () => {
  const portaBase = 45000 + Math.floor(Math.random() * 900);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'monitoria-arq-'));
  const arqA = path.join(tmp, 'a.json');
  const arqB = path.join(tmp, 'b.json');
  const A = subir(copia(), arqA, portaBase);
  const B = subir(copia(), arqB, portaBase);
  try {
    const a = await esperarPorta(arqA);
    const b = await esperarPorta(arqB);
    assert.notEqual(a.porta, b.porta, 'cada servidor tem a sua porta');
    assert.equal(a.porta, portaBase);
    assert.equal(b.porta, portaBase + 1);
    const quemA = await (await fetch(`http://127.0.0.1:${a.porta}/api/quem`)).json();
    const quemB = await (await fetch(`http://127.0.0.1:${b.porta}/api/quem`)).json();
    assert.equal(quemA.id, a.id);
    assert.equal(quemB.id, b.id);
    assert.notEqual(quemA.id, quemB.id);
    // o /api/live carrega o id: o widget descarta resposta de outro servidor
    const live = await (await fetch(`http://127.0.0.1:${b.porta}/api/live`)).json();
    assert.equal(live.srv, b.id);

  } finally {
    A.srv.kill(); B.srv.kill();
  }
});

test('o mesmo usuario abrindo o servidor de novo sai sem mexer na porta', async () => {
  const portaBase = 46000 + Math.floor(Math.random() * 900);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'monitoria-arq-'));
  const arq = path.join(tmp, 'a.json');
  const base = copia();
  const A = subir(base, arq, portaBase);
  try {
    const a = await esperarPorta(arq);
    const A2 = subir(base, arq, portaBase);
    const codigo = await Promise.race([A2.saiu, new Promise((r) => setTimeout(() => r('travou'), 8000))]);
    assert.equal(codigo, 0);
    assert.equal(JSON.parse(fs.readFileSync(arq, 'utf8')).porta, a.porta);
    assert.equal((await fetch(`http://127.0.0.1:${a.porta}/api/quem`)).ok, true);
  } finally { A.srv.kill(); }
});

test('acharClaude: CLAUDE_EXE, instalador nativo, PATH e npm; null quando nao ha', () => {
  const nada = () => [];
  assert.equal(acharClaude({ env: { CLAUDE_EXE: 'X:\\c.exe' }, home: 'H', existe: (p) => p === 'X:\\c.exe', onde: nada }), 'X:\\c.exe');
  assert.equal(acharClaude({ env: {}, home: 'H', existe: (p) => p === path.join('H', '.local', 'bin', 'claude.exe'), onde: nada }), path.join('H', '.local', 'bin', 'claude.exe'));
  const npmExe = path.join('N', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  assert.equal(acharClaude({ env: {}, home: 'H', existe: (p) => p === npmExe, onde: () => [path.join('N', 'claude.cmd')] }), npmExe);
  assert.equal(acharClaude({ env: {}, home: 'H', existe: () => false, onde: nada }), null);
});
