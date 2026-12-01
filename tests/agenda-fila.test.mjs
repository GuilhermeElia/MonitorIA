// Testes do horário da fila (fila/agenda.ps1) e do instalar-agendamento.ps1 -Simular.
// Roda o PowerShell 5.1 de verdade, sempre com config.json em pasta temporária; nunca mexe no Agendador.
// Os casos do agenda.ps1 vão todos numa chamada só ao PowerShell (cada uma leva segundos).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGENDA_PS1 = path.join(RAIZ, 'fila', 'agenda.ps1');
const INSTALAR_PS1 = path.join(RAIZ, 'fila', 'instalar-agendamento.ps1');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'monitoria-agenda-'));
const psStr = (s) => "'" + String(s).replaceAll("'", "''") + "'";

function rodarPs(script) {
  const b64 = Buffer.from(`[Console]::OutputEncoding = [Text.Encoding]::UTF8\n${script}`, 'utf16le').toString('base64');
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', b64], { encoding: 'utf8' });
}

const cfg = (obj) => (obj === null ? '$null' : `(${psStr(JSON.stringify(obj))} | ConvertFrom-Json)`);
const data = (s) => `([datetime]::ParseExact(${psStr(s)}, 'yyyy-MM-dd HH:mm:ss', $null))`;

// ---------- casos (expressões PowerShell) ----------
const exprAgenda = (obj) => `Get-FilaAgenda ${cfg(obj)}`;
const exprProxima = (inicio, intervalo, agora) => `(Get-FilaProxima ${psStr(inicio)} ${intervalo} ${data(agora)}).ToString('yyyy-MM-dd HH:mm:ss')`;
const exprBase = (agora) => `(Get-FilaBase '05:20' ${data(agora)}).ToString('yyyy-MM-dd HH:mm')`;
const exprCada = (n) => `Format-FilaCada ${n}`;

const AGENDA_VALIDAS = [
  [null, { inicio: '00:00', intervaloMinutos: 60 }],
  [{ projeto: '~/X' }, { inicio: '00:00', intervaloMinutos: 60 }],
  [{ filaInicio: '  ' }, { inicio: '00:00', intervaloMinutos: 60 }],
  [{ filaInicio: '05:20', filaIntervaloMinutos: 30 }, { inicio: '05:20', intervaloMinutos: 30 }],
  [{ filaInicio: '5:20' }, { inicio: '05:20', intervaloMinutos: 60 }],
  [{ filaInicio: ' 23:59 ', filaIntervaloMinutos: 1440 }, { inicio: '23:59', intervaloMinutos: 1440 }],
  [{ filaIntervaloMinutos: 5 }, { inicio: '00:00', intervaloMinutos: 5 }],
];
const INICIO_INVALIDO = ['24:00', '05:60', '5h20', '0520', '05:20:00', 520, true];
const INTERVALO_INVALIDO = [4, 0, -60, 1441, 30.5, '60', true];
const PROXIMAS = [
  // limite voltando às 5:20, de hora em hora
  ['05:20', 60, '2026-12-01 05:20:00', '2026-12-01 05:20:00'],
  ['05:20', 60, '2026-12-01 05:20:30', '2026-12-01 06:20:00'],
  ['05:20', 60, '2026-12-01 13:00:00', '2026-12-01 13:20:00'],
  // antes do início de hoje vale a repetição que começou ontem às 5:20
  ['05:20', 60, '2026-12-01 02:14:00', '2026-12-01 02:20:00'],
  // intervalo que não divide o dia: ontem 05:20 + 31 x 45 min = 04:35; a seguinte já é o início de hoje
  ['05:20', 45, '2026-12-01 04:40:00', '2026-12-01 05:20:00'],
  ['05:20', 45, '2026-12-01 05:21:00', '2026-12-01 06:05:00'],
  // uma vez por dia
  ['05:20', 1440, '2026-12-01 10:00:00', '2026-12-02 05:20:00'],
  ['05:20', 1440, '2026-12-01 05:00:00', '2026-12-01 05:20:00'],
  // virada de ano
  ['23:50', 30, '2026-12-31 23:55:00', '2027-01-01 00:20:00'],
];
const BASES = [
  ['2026-12-01 05:20:00', '2026-12-01 05:20'],
  ['2026-12-01 05:19:59', '2026-11-30 05:20'],
  ['2026-12-01 23:00:00', '2026-12-01 05:20'],
];
const CADA = [[45, 'a cada 45 min'], [60, 'a cada 1 h'], [90, 'a cada 1 h 30 min'], [120, 'a cada 2 h'], [0, '1x por dia'], [1440, '1x por dia']];

const EXPRS = [
  ...AGENDA_VALIDAS.map(([o]) => exprAgenda(o)),
  ...INICIO_INVALIDO.map((v) => exprAgenda({ filaInicio: v })),
  ...INTERVALO_INVALIDO.map((v) => exprAgenda({ filaIntervaloMinutos: v })),
  ...PROXIMAS.map(([i, n, a]) => exprProxima(i, n, a)),
  ...BASES.map(([a]) => exprBase(a)),
  ...CADA.map(([n]) => exprCada(n)),
];

/** Roda todas as expressões num PowerShell só; cada uma vira { v } ou { erro }. */
function rodarLote(exprs) {
  const corpo = exprs
    .map((e) => `try { $saida += ,@{ v = (${e}) } } catch { $saida += ,@{ erro = $_.Exception.Message } }`)
    .join('\n');
  const r = rodarPs(`$ErrorActionPreference = 'Stop'\n. ${psStr(AGENDA_PS1)}\n$saida = @()\n${corpo}\nConvertTo-Json -InputObject $saida -Depth 4 -Compress`);
  assert.ok(r.stdout.trim(), `sem saída do PowerShell: ${r.stderr}`);
  return JSON.parse(r.stdout.trim());
}

const RES = new Map();
let lido = false;
function res(expr) {
  if (!lido) {
    const saidas = rodarLote(EXPRS);
    EXPRS.forEach((e, i) => RES.set(e, saidas[i]));
    lido = true;
  }
  const r = RES.get(expr);
  assert.ok(r, `caso não está no lote: ${expr}`);
  return r;
}

// ---------- Get-FilaAgenda ----------

test('sem os campos: começa 00:00 e repete a cada 60 min (horas cheias, como antes); válidos são mantidos e normalizados', () => {
  for (const [obj, esperado] of AGENDA_VALIDAS) {
    assert.deepEqual(res(exprAgenda(obj)).v, esperado, JSON.stringify(obj));
  }
});

test('horário inválido é recusado com a explicação', () => {
  for (const v of INICIO_INVALIDO) {
    assert.match(res(exprAgenda({ filaInicio: v })).erro ?? '', /filaInicio invalido.*HH:mm/, `aceitou ${JSON.stringify(v)}`);
  }
});

test('intervalo fora de 5 a 1440, quebrado ou em texto é recusado', () => {
  for (const v of INTERVALO_INVALIDO) {
    assert.match(res(exprAgenda({ filaIntervaloMinutos: v })).erro ?? '', /filaIntervaloMinutos invalido.*5 a 1440/, `aceitou ${JSON.stringify(v)}`);
  }
});

// ---------- Get-FilaProxima / Get-FilaBase ----------

test('próxima execução: início, repetição, madrugada, intervalo que não divide o dia, 1x por dia e virada de ano', () => {
  for (const [inicio, intervalo, agora, esperado] of PROXIMAS) {
    assert.equal(res(exprProxima(inicio, intervalo, agora)).v, esperado, `${inicio} a cada ${intervalo}, agora ${agora}`);
  }
});

test('Get-FilaBase: início de hoje ou, se ainda não chegou, o de ontem', () => {
  for (const [agora, esperado] of BASES) assert.equal(res(exprBase(agora)).v, esperado, agora);
});

// ---------- Format-FilaCada ----------

test('texto do intervalo para o widget e o instalador', () => {
  for (const [n, esperado] of CADA) assert.equal(res(exprCada(n)).v, esperado, String(n));
});

// ---------- instalar-agendamento.ps1 -Simular ----------

function simular(conteudo) {
  const dir = tmp();
  const arq = path.join(dir, 'config.json');
  fs.writeFileSync(arq, typeof conteudo === 'string' ? conteudo : JSON.stringify(conteudo), 'utf8');
  return rodarPs(`& ${psStr(INSTALAR_PS1)} -Simular -Config ${psStr(arq)}`);
}

test('instalador -Simular usa o horário do config.json e não mexe no Agendador', () => {
  const r = simular({ projeto: 'C:/x/Proj', tarefaAgendada: 'Teste - fila', filaInicio: '05:20', filaIntervaloMinutos: 30 });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout.trim());
  assert.equal(j.nome, 'Teste - fila');
  assert.equal(j.inicio, '05:20');
  assert.equal(j.intervaloMinutos, 30);
  assert.match(j.gatilhoDesde, /T05:20:00$/);
  const prox = new Date(j.proxima);
  assert.ok(prox.getTime() >= Date.now() - 60000, `próxima no passado: ${j.proxima}`);
  assert.ok(prox.getTime() - Date.now() <= 31 * 60000, `próxima longe demais: ${j.proxima}`);
  assert.equal((prox.getHours() * 60 + prox.getMinutes() - (5 * 60 + 20) + 1440) % 30, 0);
});

test('instalador -Simular sem os campos novos: horas cheias (como antes) e aceita BOM', () => {
  const r = simular('\uFEFF' + JSON.stringify({ projeto: 'C:/x/Proj' }));
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout.trim());
  assert.equal(j.nome, 'Proj - fila do Claude');
  assert.equal(j.inicio, '00:00');
  assert.equal(j.intervaloMinutos, 60);
  assert.match(j.proxima, /:00:00$/);
});

test('instalador recusa horário inválido sem criar nada', () => {
  const r = simular({ projeto: 'C:/x/Proj', filaInicio: '5h20' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /filaInicio invalido/);
});

test('arquivos .ps1 da agenda só com ASCII (PowerShell 5.1)', () => {
  for (const f of [AGENDA_PS1, INSTALAR_PS1]) {
    const buf = fs.readFileSync(f);
    assert.ok(buf.every((b) => b < 0x80), `${path.basename(f)} tem caractere não ASCII`);
  }
});
