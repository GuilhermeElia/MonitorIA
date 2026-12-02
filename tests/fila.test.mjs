// Fila ponta a ponta com um Claude simulado (tests/apoio/claude-falso.mjs): o projeto vem de fora do
// MonitorIA (MONITORIA_PROJETO, como no config.json), o Claude roda na pasta do projeto, recebe as
// instruções pelo --append-system-prompt e a tarefa sai de Pendentes para "Aguardando autorização".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RODAR = path.join(RAIZ, 'fila', 'rodar-fila.mjs');
const FALSO = path.join(RAIZ, 'tests', 'apoio', 'claude-falso.mjs');

const FILA = `# Fila de tarefas

## Pendentes
- [ ] primeira tarefa <!-- id:aaa111 -->
- [ ] segunda, só depois da primeira <!-- id:bbb222 --> <!-- depois:aaa111 -->

## Em andamento

## Aguardando autorização de commit

## Bloqueadas
`;

function novoProjeto() {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'monitoria-proj-'));
  fs.mkdirSync(path.join(proj, 'tarefas'));
  fs.writeFileSync(path.join(proj, 'tarefas', 'fila.md'), FILA);
  return proj;
}

function rodar(proj, extra = []) {
  const registro = path.join(proj, 'registro.jsonl');
  const r = spawnSync(process.execPath, [RODAR, ...extra], {
    cwd: os.tmpdir(), // de propósito fora do projeto: a pasta tem que vir da configuração
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      MONITORIA_PROJETO: proj,
      MONITORIA_CONFIG: path.join(proj, 'sem-config.json'), // nunca o config.json de verdade
      FILA_FILE: '',
      CHAT_MONITOR_FILA: '',
      FILA_FAKE_CLAUDE: FALSO,
      FILA_PERFIS: path.join(proj, 'sem-perfis.json'),
      FILA_CONTROLE_MS: '200',
      FAKE_REGISTRO: registro,
    },
  });
  const chamadas = fs.existsSync(registro)
    ? fs.readFileSync(registro, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
  return { ...r, chamadas };
}

const secao = (txt, titulo) => {
  const ini = txt.indexOf(`## ${titulo}`);
  const fim = txt.indexOf('\n## ', ini + 1);
  return txt.slice(ini, fim < 0 ? undefined : fim);
};

test('--so-verificar mostra o que rodaria, sem chamar o Claude', () => {
  const proj = novoProjeto();
  const r = rodar(proj, ['--so-verificar']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Ha trabalho na fila: primeira tarefa/);
  assert.doesNotMatch(r.stdout, /segunda/); // espera a dependência
  assert.equal(r.chamadas.length, 0);
});

test('roda as tarefas na pasta do projeto, respeitando a dependência, com as instruções genéricas', () => {
  const proj = novoProjeto();
  const r = rodar(proj);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);

  assert.equal(r.chamadas.length, 2);
  const [c1, c2] = r.chamadas;
  assert.ok(c1 && c2);
  assert.match(c1.pedido, /id:aaa111/);
  assert.match(c2.pedido, /id:bbb222/); // a segunda só depois da primeira
  for (const c of [c1, c2]) {
    assert.equal(path.resolve(c.cwd).toLowerCase(), path.resolve(proj).toLowerCase());
    assert.match(c.pedido, /^Modo automático da fila de tarefas/); // o acompanhar-fila acha a sessão por isso
    assert.match(c.sistema ?? '', /instruções genéricas/);
    assert.equal(c.configDir, process.env.CLAUDE_CONFIG_DIR ?? null); // sem perfis.json: conta do ambiente
  }

  const fila = fs.readFileSync(path.join(proj, 'tarefas', 'fila.md'), 'utf8');
  assert.doesNotMatch(secao(fila, 'Pendentes'), /aaa111|bbb222/);
  assert.match(secao(fila, 'Aguardando'), /- \[x\] primeira tarefa \(início: [\d-]+ [\d:]+\) <!-- id:aaa111 -->/);
  assert.match(secao(fila, 'Aguardando'), /bbb222/);

  const log = fs.readFileSync(path.join(proj, 'tarefas', 'logs', 'agendador.log'), 'utf8');
  assert.match(log, /primeira tarefa/);
  assert.ok(!fs.existsSync(path.join(proj, 'tarefas', '.rodando.lock')), 'a trava é tirada no fim');
});

test('usa o tarefas/prompt-fila.md do projeto quando existe', () => {
  const proj = novoProjeto();
  fs.writeFileSync(path.join(proj, 'tarefas', 'prompt-fila.md'), '﻿# Instruções do meu projeto\nSiga o pipeline X.');
  const r = rodar(proj);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.ok(r.chamadas.length >= 1);
  for (const c of r.chamadas) {
    assert.equal(c.sistema, '# Instruções do meu projeto\nSiga o pipeline X.'); // sem o BOM
  }
});

test('fila vazia não chama o Claude', () => {
  const proj = novoProjeto();
  fs.writeFileSync(path.join(proj, 'tarefas', 'fila.md'), '# Fila\n\n## Pendentes\n\n## Em andamento\n\n## Aguardando autorização de commit\n\n## Bloqueadas\n');
  const r = rodar(proj);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.equal(r.chamadas.length, 0);
});
