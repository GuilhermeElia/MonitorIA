// Limite de uso da fila (filaLimite5h / filaLimiteSemana): regra, fila ponta a ponta (Claude e monitor simulados),
// /api/live e gravação pela engrenagem do widget. Nunca mexe no Agendador nem no config.json de verdade.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { lerConfig, lerLimiteUso, motivoDoLimite } from '../config.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RODAR = path.join(RAIZ, 'fila', 'rodar-fila.mjs');
const FALSO = path.join(RAIZ, 'tests', 'apoio', 'claude-falso.mjs');
const AGENDA_PS1 = path.join(RAIZ, 'fila', 'agenda.ps1');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'monitoria-limite-'));
const daquiA = (h) => new Date(Date.now() + h * 3_600_000).toISOString();

// ---------- regra ----------

test('lerLimiteUso: ausente, null ou 0 não param; de 1 a 100 vale; inválido é explicado e não vale', () => {
  for (const j of [null, {}, { filaLimite5h: 0, filaLimiteSemana: null }]) {
    assert.deepEqual(lerLimiteUso(j), { limites: { h5: null, semana: null }, erro: null });
  }
  assert.deepEqual(lerLimiteUso({ filaLimite5h: 1, filaLimiteSemana: 100 }).limites, { h5: 1, semana: 100 });
  for (const v of [-1, 101, 80.5, '80', '80%', true, [], {}]) {
    const r = lerLimiteUso({ filaLimite5h: v, filaLimiteSemana: 90 });
    assert.deepEqual(r.limites, { h5: null, semana: 90 }, JSON.stringify(v));
    assert.match(r.erro ?? '', /filaLimite5h inválido/);
  }
});

test('lerConfig traz o limite e aceita outro arquivo por MONITORIA_CONFIG', () => {
  const f = path.join(tmp(), 'config.json');
  fs.writeFileSync(f, JSON.stringify({ filaLimite5h: 80 }));
  assert.deepEqual(lerConfig({ env: { MONITORIA_CONFIG: f } }).limiteUso, { h5: 80, semana: null });
});

test('motivoDoLimite: igual ou acima para; abaixo, sem dado ou com reset passado não para', () => {
  const plan = (s, w, reset = daquiA(1)) => ({ session: s === null ? null : { percent: s, resetsAt: reset }, week: w === null ? null : { percent: w, resetsAt: reset } });
  const lim = { h5: 80, semana: 90 };
  assert.equal(motivoDoLimite(plan(79, 89), lim), null);
  assert.equal(motivoDoLimite(plan(80, 10), lim), 'uso de 5 h em 80% (limite 80%)');
  assert.equal(motivoDoLimite(plan(10, 95), lim), 'uso da semana em 95% (limite 90%)');
  assert.equal(motivoDoLimite(plan(100, 100), { h5: null, semana: null }), null);
  assert.equal(motivoDoLimite(plan(99, 10), { h5: null, semana: 90 }), null);
  assert.equal(motivoDoLimite(plan(99, 99, daquiA(-1)), lim), null);
  assert.equal(motivoDoLimite(plan(null, null), lim), null);
  assert.equal(motivoDoLimite(null, lim), null);
  assert.equal(motivoDoLimite({ session: { percent: 85, resetsAt: null }, week: null }, lim), 'uso de 5 h em 85% (limite 80%)');
});

// ---------- fila ponta a ponta ----------

/** Monitor falso: `uso(id, n)` devolve [5 h, semana] da conta na n-ésima consulta. */
async function monitorFalso(ids, uso) {
  let n = 0;
  const srv = http.createServer((_req, res) => {
    n++;
    const profiles = ids.map((id) => {
      const [s, w] = uso(id, n);
      return { id, plan: { at: new Date().toISOString(), source: 'live', session: { percent: s, resetsAt: daquiA(2) }, week: { percent: w, resetsAt: daquiA(50) } } };
    });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ profiles }));
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${srv.address().port}/`, fechar: () => { srv.closeAllConnections(); srv.close(); } };
}

async function rodarFila({ config = {}, contas = ['c1'], uso, espera = 0 }) {
  const proj = tmp();
  fs.mkdirSync(path.join(proj, 'tarefas'));
  fs.writeFileSync(path.join(proj, 'tarefas', 'fila.md'), '# Fila\n\n## Pendentes\n- [ ] tarefa do teste <!-- id:aaa111 -->\n\n## Em andamento\n\n## Aguardando autorização de commit\n\n## Bloqueadas\n');
  const cfg = path.join(proj, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ tarefaAgendada: 'Tarefa de teste', ...config }));
  const perfis = path.join(proj, 'perfis.json');
  fs.writeFileSync(perfis, JSON.stringify({ perfis: contas.map((id) => ({ id, nome: `Conta ${id}`, dir: path.join(proj, id) })) }));
  const agendador = path.join(proj, 'agendador.txt');
  const registro = path.join(proj, 'registro.jsonl');
  const mon = uso ? await monitorFalso(contas, uso) : null;
  try {
    const status = await new Promise((resolve, reject) => {
      const p = spawn(process.execPath, [RODAR], {
        cwd: os.tmpdir(), stdio: 'ignore',
        env: {
          ...process.env, MONITORIA_PROJETO: proj, MONITORIA_CONFIG: cfg, FILA_FILE: '', CHAT_MONITOR_FILA: '',
          FILA_FAKE_CLAUDE: FALSO, FILA_PERFIS: perfis, FILA_CONTROLE_MS: '100', FILA_USO_MS: '200',
          FILA_MONITOR_URL: mon ? mon.url : '', FILA_FAKE_AGENDADOR: agendador, FAKE_REGISTRO: registro, FAKE_ESPERA_MS: String(espera),
        },
      });
      const t = setTimeout(() => { p.kill(); reject(new Error('a fila não terminou em 40 s')); }, 40_000);
      p.on('exit', (c) => { clearTimeout(t); resolve(c); });
    });
    const ler = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
    const fila = ler(path.join(proj, 'tarefas', 'fila.md'));
    const onde = ['Pendentes', 'Em andamento', 'Aguardando', 'Bloqueadas'].find((s) => new RegExp(`## ${s}[^#]*aaa111`).test(fila));
    const parada = ler(path.join(proj, 'tarefas', '.limite-uso.json'));
    return {
      status, onde, log: ler(path.join(proj, 'tarefas', 'logs', 'agendador.log')),
      desligou: ler(agendador).trim().split('\n').filter(Boolean),
      parada: parada ? JSON.parse(parada) : null,
      contasUsadas: ler(registro).trim().split('\n').filter(Boolean).map((l) => path.basename(JSON.parse(l).configDir ?? '')),
      sobras: fs.readdirSync(path.join(proj, 'tarefas')).filter((f) => f.endsWith('.tmp') || f.endsWith('.lock') || f === '.execucao.json'),
    };
  } finally { mon?.fechar(); }
}

test('já no limite: não chama o Claude, desliga o automático uma vez e guarda o motivo', async () => {
  const r = await rodarFila({ config: { filaLimite5h: 80 }, uso: () => [80, 10] });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(r.contasUsadas, []);
  assert.equal(r.onde, 'Pendentes');
  assert.deepEqual(r.desligou, ['Tarefa de teste']);
  assert.equal(r.parada?.motivo, 'uso de 5 h em 80% (limite 80%)');
  assert.ok(Number.isFinite(Date.parse(r.parada?.em)));
  assert.deepEqual(r.sobras, []);
});

test('limite da semana também para', async () => {
  const r = await rodarFila({ config: { filaLimiteSemana: 90 }, uso: () => [5, 93] });
  assert.deepEqual(r.contasUsadas, []);
  assert.deepEqual(r.desligou, ['Tarefa de teste']);
  assert.equal(r.parada?.motivo, 'uso da semana em 93% (limite 90%)');
});

test('chega no limite no meio: para a tarefa rodando, que fica em andamento, e desliga o automático', async () => {
  const r = await rodarFila({ config: { filaLimite5h: 80 }, uso: (_id, n) => [n <= 4 ? 50 : 85, 10], espera: 30_000 });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(r.contasUsadas, ['c1']);
  assert.equal(r.onde, 'Em andamento', r.log);
  assert.match(r.log, /Parando pelo limite de uso/);
  assert.deepEqual(r.desligou, ['Tarefa de teste']);
  assert.deepEqual(r.sobras, []);
});

test('duas contas: a primeira chega no limite no meio e a tarefa continua na segunda', async () => {
  const r = await rodarFila({ config: { filaLimite5h: 80 }, contas: ['c1', 'c2'], uso: (id, n) => [id === 'c1' && n > 4 ? 85 : 10, 10], espera: 3000 });
  assert.deepEqual(r.contasUsadas, ['c1', 'c2'], r.log);
  assert.equal(r.onde, 'Aguardando', r.log);
  assert.deepEqual(r.desligou, []);
});

test('duas contas: só a primeira no limite, a fila roda na segunda e o automático continua ligado', async () => {
  const r = await rodarFila({ config: { filaLimite5h: 80 }, contas: ['c1', 'c2'], uso: (id) => [id === 'c1' ? 90 : 10, 10] });
  assert.deepEqual(r.contasUsadas, ['c2'], r.log);
  assert.equal(r.onde, 'Aguardando');
  assert.deepEqual(r.desligou, []);
  assert.equal(r.parada, null);
});

test('uma conta no limite da semana e outra em 100% de 5 h: não roda, mas não desliga (a segunda volta no reset)', async () => {
  const r = await rodarFila({ config: { filaLimiteSemana: 80 }, contas: ['c1', 'c2'], uso: (id) => (id === 'c1' ? [5, 85] : [100, 10]) });
  assert.deepEqual(r.contasUsadas, []);
  assert.deepEqual(r.desligou, []);
});

test('sem limite configurado, abaixo dele, ou sem conseguir ler o uso: roda normal e não desliga', async () => {
  const casos = [
    { uso: () => [95, 95] },
    { config: { filaLimite5h: 0, filaLimiteSemana: 0 }, uso: () => [95, 95] },
    { config: { filaLimite5h: 80, filaLimiteSemana: 90 }, uso: () => [79, 89] },
    { config: { filaLimite5h: 80 } },
  ];
  for (const c of casos) {
    const r = await rodarFila(c);
    assert.equal(r.onde, 'Aguardando', JSON.stringify(c.config) + r.log);
    assert.deepEqual(r.desligou, []);
    assert.equal(r.parada, null);
  }
});

test('limite inválido no config.json: avisa no log e roda como se não tivesse limite', async () => {
  const r = await rodarFila({ config: { filaLimite5h: '80%' }, uso: () => [95, 10] });
  assert.equal(r.onde, 'Aguardando');
  assert.match(r.log, /filaLimite5h inválido/);
});

// ---------- /api/live ----------

test('/api/live: limite do config.json (relido sem reiniciar) e a parada gravada pela fila', async () => {
  const base = tmp();
  const proj = tmp();
  fs.mkdirSync(path.join(proj, 'tarefas'));
  fs.writeFileSync(path.join(proj, 'tarefas', 'fila.md'), '# Fila\n\n## Pendentes\n');
  for (const f of ['server.mjs', 'config.mjs', 'porta.mjs', 'index.html']) fs.copyFileSync(path.join(RAIZ, f), path.join(base, f));
  fs.cpSync(path.join(RAIZ, 'servidor'), path.join(base, 'servidor'), { recursive: true }); // modulos do servidor
  fs.mkdirSync(path.join(base, 'conta', 'projects'), { recursive: true });
  fs.writeFileSync(path.join(base, 'conta', '.claude.json'), JSON.stringify({
    oauthAccount: { emailAddress: 'teste@exemplo.com' },
    cachedUsageUtilization: { fetchedAtMs: Date.now(), utilization: { five_hour: { utilization: 85, resets_at: daquiA(2) }, seven_day: { utilization: 20, resets_at: daquiA(50) } } },
  }));
  fs.writeFileSync(path.join(base, 'perfis.json'), JSON.stringify({ perfis: [{ id: 't', nome: 'Teste', sigla: 'T', dir: path.join(base, 'conta') }] }));
  const cfg = path.join(base, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ projeto: proj, filaLimite5h: 80 }));
  const port = 45000 + Math.floor(Math.random() * 1000);
  // PATH vazio: a consulta à CLI falha e o servidor usa o cache da conta falsa
  const env = { ...process.env, MONITORIA_PROJETO: '', MONITORIA_CONFIG: '', FILA_FILE: '', CHAT_MONITOR_FILA: '', PATH: '', Path: '' };
  const srv = spawn(process.execPath, [path.join(base, 'server.mjs'), '--port', String(port)], { stdio: 'ignore', env });
  const ler = async () => { try { return (await (await fetch(`http://127.0.0.1:${port}/api/live`)).json()).fila.limiteUso; } catch { return null; } };
  try {
    let l = null;
    for (let i = 0; i < 60 && !l?.atingido; i++) { await new Promise((r) => setTimeout(r, 250)); l = await ler(); }
    assert.deepEqual(l, { h5: 80, semana: null, atingido: true, motivo: 'uso de 5 h em 85% (limite 80%)', parada: null });

    fs.writeFileSync(cfg, JSON.stringify({ projeto: proj, filaLimite5h: 90 }));
    const parada = { em: '2026-12-02T10:00:00.000Z', motivo: 'uso de 5 h em 85% (limite 80%)' };
    fs.writeFileSync(path.join(proj, 'tarefas', '.limite-uso.json'), JSON.stringify(parada));
    assert.deepEqual(await ler(), { h5: 90, semana: null, atingido: false, motivo: null, parada });

    fs.writeFileSync(path.join(proj, 'tarefas', '.limite-uso.json'), '{quebrado');
    assert.equal((await ler()).parada, null);
  } finally { srv.kill(); }
});

// ---------- engrenagem do widget ----------

test('engrenagem: Set-FilaLimiteConfig grava só o limite, guarda .bak e recusa inválido; Get-FilaLimite lê como o config.mjs', () => {
  const arq = path.join(tmp(), 'config.json');
  const original = JSON.stringify({ projeto: '~/Projeto Ção', filaInicio: '05:20', filaLimiteSemana: 70 });
  fs.writeFileSync(arq, original);
  const q = (s) => `'${String(s).replaceAll("'", "''")}'`;
  const valores = [0, 1, 100, 101, -5, 80.5, '80', true, null];
  const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. ${q(AGENDA_PS1)}
$o = @{}
Set-FilaLimiteConfig ${q(arq)} 'filaLimite5h' 80
$o.bak = [IO.File]::ReadAllText(${q(arq + '.bak')}, [Text.Encoding]::UTF8)
try { Set-FilaLimiteConfig ${q(arq)} 'filaLimite5h' 101; $o.alto = 'aceitou' } catch { $o.alto = $_.Exception.Message }
try { Set-FilaLimiteConfig ${q(arq)} 'projeto' 50; $o.campo = 'aceitou' } catch { $o.campo = $_.Exception.Message }
$o.lidos = @(${valores.map((v) => `(Get-FilaLimite (${q(JSON.stringify({ x: v }))} | ConvertFrom-Json) 'x')`).join(', ')})
$o.semCfg = Get-FilaLimite $null 'x'
$o | ConvertTo-Json -Compress`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout.trim());
  assert.equal(o.bak, original);
  assert.match(o.alto, /filaLimite5h invalido/);
  assert.match(o.campo, /desconhecido/);
  assert.deepEqual(o.lidos, [0, 1, 100, 0, 0, 0, 0, 0, 0]);
  assert.equal(o.semCfg, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(arq, 'utf8')), { projeto: '~/Projeto Ção', filaInicio: '05:20', filaLimiteSemana: 70, filaLimite5h: 80 });
});
