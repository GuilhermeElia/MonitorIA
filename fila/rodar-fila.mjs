#!/usr/bin/env node
// Dispara as tarefas da fila do projeto (<projeto>/tarefas/fila.md) com o Claude Code sem interface (claude -p).
// Projeto: config.json do MonitorIA (ver config.mjs); sem ele, a pasta atual (WorkingDirectory da tarefa agendada).
// Chamado pelo Agendador do Windows no horario do config.json (filaInicio/filaIntervaloMinutos), via rodar-fila.ps1.
//
// Regras (ver README.md do MonitorIA):
//  - Ordem: "Em andamento" parado (interrompido) é retomado primeiro; depois "Pendentes" de cima para baixo.
//  - Tarefa normal: roda uma por vez (só começa se nenhuma outra tarefa normal estiver rodando).
//  - Tarefa "paralelo": não espera a vez; roda junto com as outras (até MAX_SIMULTANEAS no total).
//  - Tarefa com "depois:X,Y": só começa quando X e Y terminaram (estão em "Aguardando autorização"
//    ou já saíram da fila). Se uma delas estiver bloqueada, a tarefa continua esperando.
//  - O script move a tarefa para "Em andamento" e chama o Claude com ela definida; o Claude, ao terminar,
//    move para "Aguardando autorização de commit" ou "Bloqueadas". As instruções vão no prompt de sistema
//    (--append-system-prompt): <projeto>/tarefas/prompt-fila.md, ou o fila/prompt-fila.md genérico do MonitorIA.
//  - Bateu o limite de uso: passa para a próxima conta (ver "Contas" abaixo); com todas no limite, para de
//    iniciar tarefas (tenta de novo na próxima execução agendada). Tarefa que roda e não sai do lugar não é repetida
//    na mesma execução.
//
// Marcas escondidas no fim da linha (comentários HTML, invisíveis no Markdown):
//   <!-- afazer:ID -->      veio dos afazeres do monitor (ID = id do afazer)
//   <!-- id:ID -->          id de tarefa escrita à mão (criado quando preciso)
//   <!-- depois:ID1,ID2 --> só roda depois dessas
//   <!-- paralelo -->       pode rodar junto com as outras
//   <!-- pausada -->        pausada pelo monitor: não começa (nem é retomada) até tirarem a marca
//   <!-- cancelar -->       cancelamento pedido pelo monitor: o script para o Claude dela e tira a linha da fila
//
// Pausar/cancelar: o monitor de chats só põe a marca na linha. Este script confere a fila a cada
// CONTROLE_MS e, se a tarefa marcada estiver rodando aqui, encerra o processo do Claude dela (com os filhos).
// As tarefas rodando agora ficam em tarefas/.execucao.json (lido pelo monitor para saber o que roda de verdade).
//
// Contas: as do monitor (perfis.json na pasta do MonitorIA), na ordem do arquivo, só as com
// login e sem "fila": false. Cada tarefa roda na primeira conta que ainda não bateu o limite de uso
// (CLAUDE_CONFIG_DIR = pasta da conta). Bateu o limite: a tarefa recomeça na próxima conta; só para
// quando todas bateram. Sem perfis.json, usa a conta do ambiente (como antes).
//
// Limite de uso escolhido (filaLimite5h / filaLimiteSemana no config.json, relidos a cada conferência): a conta que
// chega nele sai da fila e a tarefa dela é parada (fica em "Em andamento" e continua na próxima conta, se houver).
// Com todas as contas nele, a fila para e a tarefa agendada é desligada; o motivo fica em tarefas/.limite-uso.json.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { lerConfig, arquivoDoPromptDaFila, motivoDoLimite, toPlan, RAIZ_MONITOR, acharClaude } from '../config.mjs';
import { probeUsage } from '../usage-probe.mjs';
import { portaDoMonitor } from '../porta.mjs';

const CONFIG = lerConfig();
const RAIZ = CONFIG.projeto ?? process.cwd();
const FILA = CONFIG.filaFile ?? path.join(RAIZ, 'tarefas', 'fila.md');
const LOGS = path.join(path.dirname(FILA), 'logs');
const TRAVA = path.join(path.dirname(FILA), '.rodando.lock');
const EXECUCAO = path.join(path.dirname(FILA), '.execucao.json');
const PARADA_USO = path.join(path.dirname(FILA), '.limite-uso.json');
const CLAUDE = acharClaude() || path.join(os.homedir(), '.local', 'bin', 'claude.exe');
const PERFIS = process.env.FILA_PERFIS || path.join(RAIZ_MONITOR, 'perfis.json');

export const MAX_SIMULTANEAS = 3;
const MAX_TAREFAS = 10; // por execução
const DIAS_DE_LOG = 30;
const CONTROLE_MS = Number(process.env.FILA_CONTROLE_MS) || 2000; // de quanto em quanto confere pausar/cancelar
const USO_MS = Number(process.env.FILA_USO_MS) || 60_000; // de quanto em quanto confere o limite de uso escolhido
const USO_VELHO_MS = 10 * 60_000; // uso do monitor mais velho que isso não vale: pergunta à CLI
// "You've hit your 5-hour limit" também conta (antes só "hit your limit" e a fila seguia tentando as outras)
export const LIMITE_RE = /usage limit|hit your (\S+ )?limit|\d+-hour limit|limit reached|rate.?limit|limite de uso/i;

const SECOES = [['Pendentes', 'pendente'], ['Em andamento', 'rodando'], ['Aguardando', 'pronto'], ['Bloqueadas', 'bloqueada']];
const ITEM_RE = /^\s*-\s+\S/;

// ---------- leitura da fila ----------

/** Marcas de uma linha: id (do afazer ou próprio), dependências e paralelo. */
export function marcas(line) {
  const afazer = line.match(/<!--\s*afazer:(\w+)\s*-->/)?.[1] ?? null;
  const proprio = line.match(/<!--\s*id:(\w+)\s*-->/)?.[1] ?? null;
  const deps = (line.match(/<!--\s*depois:([\w,]+)\s*-->/)?.[1] ?? '').split(',').filter(Boolean);
  const paralelo = /<!--\s*paralelo\s*-->/.test(line);
  const pausada = /<!--\s*pausada\s*-->/.test(line);
  const cancelar = /<!--\s*cancelar\s*-->/.test(line);
  return { id: afazer ?? proprio, afazer, deps, paralelo, pausada, cancelar };
}

export function textoDaLinha(line) {
  return line
    .replace(/^\s*-\s+(\[[ x~]\]\s+)?/i, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s*[—–-]?\s*\[relat[^\]]*\]\([^)]*\)/i, '')
    .trim();
}

/** Interpreta a fila: linhas, quebra de linha usada e as tarefas com seção, posição e marcas. */
export function interpretar(txt) {
  const eol = txt.includes('\r\n') ? '\r\n' : '\n';
  const lines = txt.split(/\r?\n/);
  const tasks = [];
  const pos = { pendente: 0, rodando: 0, pronto: 0, bloqueada: 0 };
  let st = null;
  lines.forEach((line, idx) => {
    const h = line.match(/^##\s+(.*)$/);
    if (h) { const f = SECOES.find(([n]) => (h[1] ?? '').trim().startsWith(n)); st = f ? f[1] : null; return; }
    if (!st || !ITEM_RE.test(line)) return;
    pos[st]++;
    tasks.push({ idx, st, pos: pos[st], raw: line, texto: textoDaLinha(line), ...marcas(line) });
  });
  return { lines, eol, tasks };
}

/** Dependências cumpridas: cada uma está em "pronto" ou não está mais na fila. */
export function dependenciasOk(t, tasks) {
  return t.deps.every((d) => {
    const x = tasks.find((y) => y.id === d);
    return !x || x.st === 'pronto';
  });
}

/**
 * Escolhe as próximas tarefas a iniciar.
 * @param tasks tarefas da fila
 * @param emExecucao Map id -> { paralelo } das tarefas que este script está rodando agora
 * @param ignorar Set de ids que não devem ser iniciados de novo nesta execução
 * @param vagas quantas podem ser iniciadas agora
 */
export function proximas(tasks, emExecucao, ignorar, vagas) {
  const escolhidas = [];
  let normais = [...emExecucao.values()].filter((x) => !x.paralelo).length;
  const candidatas = [...tasks.filter((t) => t.st === 'rodando'), ...tasks.filter((t) => t.st === 'pendente')];
  for (const t of candidatas) {
    if (escolhidas.length >= vagas) break;
    if (t.id && (emExecucao.has(t.id) || ignorar.has(t.id))) continue;
    if (t.pausada || t.cancelar) continue; // pausada ou sendo cancelada pelo monitor
    if (!dependenciasOk(t, tasks)) continue;
    if (!t.paralelo) {
      if (normais > 0) continue; // tarefa normal: uma por vez
      normais++;
    }
    escolhidas.push(t);
  }
  return escolhidas;
}

// ---------- contas ----------

/**
 * Contas que a fila pode usar, a partir do conteúdo do perfis.json do monitor (na ordem do arquivo).
 * Tira as marcadas com "fila": false e as repetidas. Lista vazia ou arquivo inválido: uma conta
 * "do ambiente" (dir null), que não mexe no CLAUDE_CONFIG_DIR, como antes.
 */
export function contasDaFila(json, home = os.homedir()) {
  const lista = json && Array.isArray(json.perfis) ? json.perfis : [];
  const padrao = path.resolve(home, '.claude').toLowerCase();
  const out = [];
  for (const p of lista) {
    if (!p || typeof p.id !== 'string' || typeof p.dir !== 'string' || !p.dir.trim() || p.fila === false) continue;
    const dir = path.resolve(p.dir.trim().replace(/^~(?=$|[\\/])/, home));
    if (out.some((c) => c.id === p.id || c.dir.toLowerCase() === dir.toLowerCase())) continue;
    const isDefault = dir.toLowerCase() === padrao;
    out.push({
      id: p.id,
      nome: typeof p.nome === 'string' && p.nome.trim() ? p.nome.trim() : p.id,
      dir,
      isDefault,
      // sem CLAUDE_CONFIG_DIR a CLI usa ~/.claude.json; com ela, <pasta>/.claude.json
      metaFile: isDefault ? path.join(home, '.claude.json') : path.join(dir, '.claude.json'),
      credFile: path.join(dir, '.credentials.json'),
    });
  }
  if (!out.length && !(lista.length && lista.some((p) => p && p.fila === false))) {
    return [{ id: 'ambiente', nome: 'conta do ambiente', dir: null, isDefault: false, metaFile: null, credFile: null }];
  }
  return out;
}

/** Ambiente do Claude de uma conta: CLAUDE_CONFIG_DIR apontando para a pasta dela (a padrão vai sem a variável). */
export function ambienteDa(conta, base = process.env) {
  const env = { ...base };
  if (!conta.dir) return env;
  if (conta.isDefault) delete env.CLAUDE_CONFIG_DIR;
  else env.CLAUDE_CONFIG_DIR = conta.dir;
  return env;
}

/** Primeira conta que ainda não bateu o limite nesta execução (ou null). */
export function contaLivre(contas, esgotadas) {
  return contas.find((c) => !esgotadas.has(c.id)) ?? null;
}

/**
 * Ids das contas que o monitor de chats diz que já estão no limite (5 horas ou semana em 100% e o
 * reset ainda não chegou). Pelo `profiles` do /api/live; sem monitor, nenhuma.
 */
export function noLimiteSegundoMonitor(live, agoraMs = Date.now()) {
  const out = new Set();
  for (const p of live && Array.isArray(live.profiles) ? live.profiles : []) {
    const cheio = (j) => j && typeof j.percent === 'number' && j.percent >= 100 && !(Date.parse(j.resetsAt) <= agoraMs);
    if (p && typeof p.id === 'string' && p.plan && (cheio(p.plan.session) || cheio(p.plan.week))) out.add(p.id);
  }
  return out;
}

async function lerMonitor() {
  if (process.env.FILA_FAKE_CLAUDE && !process.env.FILA_MONITOR_URL) return null; // teste: não consulta o monitor real
  try {
    const r = await fetch(process.env.FILA_MONITOR_URL || `http://127.0.0.1:${portaDoMonitor()}/api/live`, { signal: AbortSignal.timeout(4000) });
    return r.ok ? await r.json() : null;
  } catch { return null; } // monitor desligado: descobre o limite rodando
}

/**
 * Uso do plano de uma conta: o do monitor, se for recente; senão, pergunta à CLI do Claude (não gasta uso).
 * null = não deu para saber.
 */
async function usoDaConta(conta, live) {
  const p = (live && Array.isArray(live.profiles) ? live.profiles : []).find((x) => x && x.id === conta.id);
  const recente = p && p.plan && p.plan.source === 'live' && Date.now() - Date.parse(p.plan.at) < USO_VELHO_MS;
  if (recente) return p.plan;
  if (process.env.FILA_FAKE_CLAUDE) return null; // teste: não chama a CLI
  const configDir = conta.dir ? (conta.isDefault ? null : conta.dir) : process.env.CLAUDE_CONFIG_DIR || null;
  try {
    const r = await probeUsage({ configDir, exe: CLAUDE });
    return toPlan(r && r.rate_limits, new Date().toISOString(), 'live');
  } catch (e) {
    log(`Nao consegui ler o uso da ${conta.nome}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** Desliga a tarefa agendada (o "automático" do widget). Devolve o erro, ou null se deu certo. */
function desligarAutomatico() {
  if (process.env.FILA_FAKE_CLAUDE) { // teste: nunca mexe no Agendador de verdade
    if (process.env.FILA_FAKE_AGENDADOR) fs.appendFileSync(process.env.FILA_FAKE_AGENDADOR, `${CONFIG.tarefaAgendada}\n`);
    return null;
  }
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'schtasks.exe');
  const r = spawnSync(exe, ['/Change', '/TN', CONFIG.tarefaAgendada, '/DISABLE'], { windowsHide: true, encoding: 'utf8' });
  if (r.status === 0) return null;
  return (r.error ? r.error.message : r.stderr || r.stdout || '').trim() || `schtasks saiu com codigo ${r.status}`;
}

/** Guarda quando e por que a fila parou sozinha (o widget mostra). */
function gravarParada(motivo) {
  const tmp = `${PARADA_USO}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ em: new Date().toISOString(), motivo }, null, 2), 'utf8');
    fs.renameSync(tmp, PARADA_USO);
  } catch (e) { log(`Nao consegui gravar ${PARADA_USO}: ${e.message}`); }
}

function lerJson(arq) {
  try { return JSON.parse(fs.readFileSync(arq, 'utf8')); } catch { return null; }
}

/** Só contas com login (a do ambiente sempre entra). */
function contasComLogin() {
  const todas = contasDaFila(lerJson(PERFIS));
  return todas.filter((c) => !c.credFile || process.env.FILA_FAKE_CLAUDE || fs.existsSync(c.credFile));
}

/**
 * Marca a pasta do projeto como confiável no .claude.json da conta (sem isso o claude -p ignora o
 * permissions.allow do projeto). Só grava se faltar.
 */
export function garantirConfianca(conta, raiz = RAIZ) {
  if (!conta.metaFile) return 'sem arquivo';
  const j = lerJson(conta.metaFile);
  if (!j || typeof j !== 'object') return 'sem .claude.json';
  const chave = raiz.replace(/\\/g, '/');
  const chaves = [chave, chave.replace(/^[a-z]:/i, (d) => d.toLowerCase()), chave.replace(/^[a-z]:/i, (d) => d.toUpperCase())];
  j.projects = j.projects && typeof j.projects === 'object' ? j.projects : {};
  const ok = (k) => j.projects[k] && j.projects[k].hasTrustDialogAccepted === true;
  if (chaves.some(ok)) return 'ja confiavel';
  for (const k of new Set(chaves)) j.projects[k] = { ...(j.projects[k] || {}), hasTrustDialogAccepted: true };
  const tmp = `${conta.metaFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(j, null, 2), 'utf8');
  fs.renameSync(tmp, conta.metaFile);
  return 'marcada como confiavel';
}

// ---------- escrita da fila ----------

async function lerFila() {
  try { return interpretar(await fsp.readFile(FILA, 'utf8')); } catch { return null; }
}

async function salvarFila(lines, eol) {
  const tmp = `${FILA}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, lines.join(eol), 'utf8');
  await fsp.rename(tmp, FILA);
}

const agora = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/**
 * Marca a tarefa como iniciada: garante um id, troca "- [ ]" por "- [~]", anota o início e move
 * para o fim de "Em andamento". Devolve o id, ou null se a linha não existir mais.
 */
async function iniciar(t) {
  const f = await lerFila();
  if (!f) return null;
  const atual = f.tasks.find((x) => (t.id ? x.id === t.id : x.raw === t.raw));
  if (!atual) return null;
  let line = atual.raw;
  let id = atual.id;
  if (!id) { id = crypto.randomBytes(4).toString('hex'); line = `${line} <!-- id:${id} -->`; }
  if (atual.st === 'rodando') {
    f.lines[atual.idx] = line;
  } else {
    line = line.replace(/^(\s*-\s+)\[ \]/, '$1[~]');
    if (!/\(início:/.test(line)) line = line.replace(/(\s*<!--[\s\S]*)?$/, (m) => ` (início: ${agora()})${m}`);
    f.lines.splice(atual.idx, 1);
    const h = f.lines.findIndex((l) => /^##\s+Em andamento/.test(l));
    if (h < 0) return null;
    let end = f.lines.findIndex((l, i) => i > h && /^##\s/.test(l));
    if (end < 0) end = f.lines.length;
    let at = end;
    while (at > h + 1 && (f.lines[at - 1] ?? '').trim() === '') at--;
    f.lines.splice(at, 0, line);
    if (at + 1 < f.lines.length && (f.lines[at + 1] ?? '').trim() !== '') f.lines.splice(at + 1, 0, '');
  }
  await salvarFila(f.lines, f.eol);
  return id;
}

/**
 * Cancelamento pedido pelo monitor: tira a linha da fila se ela ainda não terminou (pendente/em andamento).
 * Se o Claude chegou a terminar antes de ser parado (linha já em Aguardando/Bloqueadas), só tira a marca.
 */
async function tirarCancelada(id) {
  const f = await lerFila();
  if (!f) return 'sem fila';
  const t = f.tasks.find((x) => x.id === id);
  if (!t) return 'saiu da fila';
  if (t.st === 'rodando' || t.st === 'pendente') {
    f.lines.splice(t.idx, 1);
    await salvarFila(f.lines, f.eol);
    return 'tirada da fila';
  }
  f.lines[t.idx] = t.raw.replace(/\s*<!--\s*cancelar\s*-->/g, '');
  await salvarFila(f.lines, f.eol);
  return `ja tinha terminado (${t.st}); ficou na fila`;
}

/** Grava quais tarefas estão rodando agora (o monitor lê para mostrar "rodando" x "parada"). */
function gravarExecucao(emExecucao) {
  const tarefas = [...emExecucao.entries()].map(([id, j]) => ({ id, pid: j.pid, inicio: j.inicio, log: j.arq, parando: j.parando ?? null, conta: j.conta?.id ?? null, contaNome: j.conta?.nome ?? null }));
  const tmp = `${EXECUCAO}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, atualizado: new Date().toISOString(), tarefas }, null, 2), 'utf8');
    fs.renameSync(tmp, EXECUCAO);
  } catch (e) { log(`Nao consegui gravar ${EXECUCAO}: ${e.message}`); }
}

/** Encerra o processo e todos os filhos dele (o Claude abre shells, node, testes...). */
function matar(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try { process.kill(pid, 'SIGTERM'); } catch { /* já saiu */ }
  }
}

// ---------- execução ----------

function log(msg) {
  fs.mkdirSync(LOGS, { recursive: true });
  fs.appendFileSync(path.join(LOGS, 'agendador.log'), `${agora()}  ${msg}\n`, 'utf8');
}

/** Instruções do modo automático (do projeto ou as genéricas do MonitorIA), relidas a cada tarefa. */
export function instrucoesDaFila(projeto = RAIZ) {
  const arq = arquivoDoPromptDaFila(projeto);
  try { return fs.readFileSync(arq, 'utf8').replace(/^\uFEFF/, ''); } catch (e) {
    log(`Nao consegui ler ${arq}: ${e instanceof Error ? e.message : String(e)}`);
    return 'Modo automático da fila: faça só a tarefa indicada, sem perguntas ao usuário e sem git commit/push; ao terminar, mova a linha dela em tarefas/fila.md para "Aguardando autorização de commit" ou "Bloqueadas", mantendo as marcas <!-- ... -->.';
  }
}

function promptDa(t, id) {
  const marca = t.afazer ? `afazer:${id}` : `id:${id}`;
  const retomar = t.st === 'rodando' ? ' Ela foi interrompida numa execução anterior: retome de onde parou, sem refazer o que já está pronto.' : '';
  return `Modo automático da fila de tarefas. Sua tarefa é a da linha de tarefas/fila.md marcada com "${marca}" ` +
    `(já está em "Em andamento"): "${t.texto}".${retomar} Siga as instruções do modo automático da fila (no seu prompt de sistema).`;
}

function rodarClaude(t, id, conta) {
  fs.mkdirSync(LOGS, { recursive: true });
  const stamp = agora().replace(/[: ]/g, '-');
  const arq = path.join(LOGS, `${stamp}_${id}.log`);
  const out = fs.openSync(arq, 'a');
  fs.writeSync(out, `[rodar-fila] conta: ${conta.nome}${conta.dir ? ` (${conta.dir})` : ''}\n`);
  const args = [
    '-p', promptDa(t, id),
    '--append-system-prompt', instrucoesDaFila(),
    '--permission-mode', 'acceptEdits',
    '--disallowedTools', 'AskUserQuestion',
    'Bash(git commit *)', 'Bash(git push *)', 'Bash(git push)',
    'PowerShell(git commit *)', 'PowerShell(git push *)', 'PowerShell(git push)',
  ];
  // FILA_FAKE_CLAUDE: só para teste, um script Node que simula o Claude (não gasta uso nem mexe no código)
  const fake = process.env.FILA_FAKE_CLAUDE;
  const [cmd, cmdArgs] = fake ? [process.execPath, [fake, ...args]] : [CLAUDE, args];
  const proc = spawn(cmd, cmdArgs, { cwd: RAIZ, stdio: ['ignore', out, out], windowsHide: true, env: ambienteDa(conta) });
  const fim = new Promise((resolve) => {
    proc.on('error', (e) => { fs.appendFileSync(arq, `\n[rodar-fila] falha ao iniciar o Claude: ${e.message}\n`); resolve(1); });
    proc.on('exit', (code) => resolve(code ?? 1));
  }).finally(() => { try { fs.closeSync(out); } catch { /* já fechado */ } });
  return { arq, fim, pid: proc.pid ?? null };
}

function vivo(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--so-verificar')) {
    const f = await lerFila();
    const prox = f ? proximas(f.tasks, new Map(), new Set(), MAX_SIMULTANEAS) : [];
    console.log(prox.length ? `Ha trabalho na fila: ${prox.map((t) => t.texto).join(' | ')}` : 'Nada para rodar agora.');
    return 0;
  }

  // trava: só uma execução por vez (a próxima hora sai na hora se esta ainda estiver rodando)
  try {
    const pid = Number(fs.readFileSync(TRAVA, 'utf8').trim());
    if (pid > 0 && vivo(pid)) { log(`Ja existe uma execucao em andamento (PID ${pid}). Saindo.`); return 0; }
  } catch { /* sem trava */ }
  fs.writeFileSync(TRAVA, String(process.pid));

  try {
    // apaga logs antigos
    try {
      for (const n of fs.readdirSync(LOGS)) {
        const p = path.join(LOGS, n);
        if (n !== 'agendador.log' && n.endsWith('.log') && Date.now() - fs.statSync(p).mtimeMs > DIAS_DE_LOG * 86400000) fs.rmSync(p);
      }
    } catch { /* sem pasta de logs */ }

    if (!process.env.FILA_FAKE_CLAUDE && !fs.existsSync(CLAUDE)) { log(`claude.exe nao encontrado em ${CLAUDE}. Saindo.`); return 1; }

    /** @type {Map<string, {paralelo: boolean, texto: string, arq: string, fim: Promise<number>, pid: number | null, inicio: string, conta: any, parando?: 'pausar' | 'cancelar' | 'limite'}>} */
    const emExecucao = new Map();
    const ignorar = new Set();
    /** @type {Array<[string, number]>} tarefas que terminaram e ainda não foram tratadas */
    const terminadas = [];
    let acordar = () => {};
    const esperar = (ms) => new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      acordar = () => { clearTimeout(t); resolve(undefined); };
    });
    let iniciadas = 0;
    let limite = false;
    const contas = contasComLogin();
    /** contas que bateram o limite de uso nesta execução */
    const esgotadas = new Set();
    if (!contas.length) { log('Nenhuma conta com login liberada para a fila (perfis.json do monitor). Saindo.'); return 0; }
    /** contas que chegaram no limite de uso escolhido (id -> motivo); refeito a cada conferência @type {Map<string, string>} */
    let noTeto = new Map();
    /** contas que não podem receber tarefa agora */
    const fora = () => new Set([...esgotadas, ...noTeto.keys()]);
    let conferindo = false;
    let conferidoEm = 0;
    let automaticoDesligado = false;
    let erroConfig = null;
    const conferirUso = async () => {
      conferindo = true;
      try {
        const { limiteUso, erro } = lerConfig();
        if (erro && erro !== erroConfig) log(erro);
        erroConfig = erro;
        const novo = new Map();
        if (limiteUso.h5 || limiteUso.semana) {
          const live = await lerMonitor();
          await Promise.all(contas.map(async (c) => {
            const plan = await usoDaConta(c, live);
            // sem leitura agora: mantém o que se sabia (a fila só para com uso confirmado)
            const motivo = plan ? motivoDoLimite(plan, limiteUso) : noTeto.get(c.id) ?? null;
            if (motivo) novo.set(c.id, motivo);
          }));
        }
        for (const c of contas) {
          if (novo.has(c.id) && !noTeto.has(c.id)) log(`${c.nome}: ${novo.get(c.id)}. Sai da fila ate o uso baixar.`);
        }
        noTeto = novo;
        if (!automaticoDesligado && contas.every((c) => noTeto.has(c.id))) {
          automaticoDesligado = true; // tenta uma vez por execução; se falhar, a próxima tenta de novo
          const motivo = noTeto.get(contas[0].id) ?? '';
          const erroAg = desligarAutomatico();
          if (erroAg) log(`Limite de uso escolhido atingido, mas nao consegui desligar a tarefa agendada: ${erroAg}`);
          else { gravarParada(motivo); log(`Limite de uso escolhido atingido (${motivo}). Fila parada e automatico desligado; ligue de novo na aba Fila.`); }
        }
      } catch (e) {
        log(`Erro ao conferir o limite de uso: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        conferidoEm = Date.now();
        conferindo = false;
        acordar();
      }
    };
    await conferirUso();
    const cheias = noLimiteSegundoMonitor(await lerMonitor());
    for (const c of contas) {
      if (cheias.has(c.id)) { esgotadas.add(c.id); log(`${c.nome} ja esta no limite de uso (monitor de chats); fica de fora nesta execucao.`); }
    }
    if (!contaLivre(contas, esgotadas)) limite = true;

    for (;;) {
      // 0. limite de uso escolhido: confere em segundo plano e para as tarefas das contas que chegaram nele
      if (!conferindo && Date.now() - conferidoEm >= USO_MS) conferirUso();
      for (const [id, job] of emExecucao) {
        const motivo = noTeto.get(job.conta.id);
        if (!motivo || job.parando) continue;
        job.parando = 'limite';
        log(`Parando pelo limite de uso (${job.conta.nome}: ${motivo}): "${job.texto}" [${id}] (PID ${job.pid ?? '?'}).`);
        matar(job.pid);
        gravarExecucao(emExecucao);
      }

      // 1. pausar/cancelar pedidos pelo monitor (marcas na linha)
      const fc = await lerFila();
      if (fc) {
        for (const [id, job] of emExecucao) {
          const t = fc.tasks.find((x) => x.id === id);
          if (!t || job.parando || !(t.pausada || t.cancelar)) continue;
          job.parando = t.cancelar ? 'cancelar' : 'pausar';
          log(`${t.cancelar ? 'Cancelando' : 'Pausando'} a pedido do monitor: "${job.texto}" [${id}] (PID ${job.pid ?? '?'}).`);
          matar(job.pid);
          gravarExecucao(emExecucao);
        }
        // cancelamento de tarefa que não está rodando aqui (ex.: interrompida numa execução anterior)
        for (const t of fc.tasks) {
          if (t.cancelar && t.id && !emExecucao.has(t.id)) log(`Cancelada (nao estava rodando): "${t.texto}" [${t.id}] -> ${await tirarCancelada(t.id)}.`);
        }
      }

      // 2. trata as que terminaram
      while (terminadas.length) {
        const [id, code] = terminadas.shift() ?? ['', 0];
        const job = emExecucao.get(id);
        emExecucao.delete(id);
        gravarExecucao(emExecucao);
        if (!job) continue;
        if (job.parando === 'limite') {
          try { fs.appendFileSync(job.arq, `\n[rodar-fila] parada pelo limite de uso em ${agora()}\n`); } catch { /* sem log */ }
          log(`Parada pelo limite de uso: "${job.texto}". Continua de onde parou ${contaLivre(contas, fora()) ? 'na proxima conta' : 'quando o uso baixar'}.`);
          continue; // não vai para `ignorar`: com outra conta livre, volta a rodar nesta execução
        }
        if (job.parando) {
          const quem = job.parando === 'cancelar' ? 'cancelada' : 'pausada';
          try { fs.appendFileSync(job.arq, `\n[rodar-fila] ${quem} pelo monitor de chats em ${agora()}\n`); } catch { /* sem log */ }
          if (job.parando === 'cancelar') log(`Cancelada pelo monitor: "${job.texto}" -> ${await tirarCancelada(id)}.`);
          else log(`Pausada pelo monitor: "${job.texto}". Fica em "Em andamento" ate ser retomada.`);
          continue; // pausada não vai para `ignorar`: se for retomada nesta execução, volta a rodar
        }
        let saida = '';
        try { saida = fs.readFileSync(job.arq, 'utf8'); } catch { /* sem log */ }
        const f = await lerFila();
        const depois = f?.tasks.find((x) => x.id === id);
        const naoSaiu = depois && (depois.st === 'rodando' || depois.st === 'pendente');
        // só é limite se a tarefa não terminou (uma tarefa sobre "rate limit" pode citar o termo no resumo)
        if (naoSaiu && LIMITE_RE.test(saida)) {
          esgotadas.add(job.conta.id);
          const prox = contaLivre(contas, fora());
          if (prox) {
            log(`Limite de uso na ${job.conta.nome} em "${job.texto}". Continua na ${prox.nome}.`);
          } else {
            limite = true;
            log(`Limite de uso atingido em "${job.texto}" (${job.conta.nome}; todas as contas da fila bateram o limite). Nao inicia mais nada; tenta de novo na proxima execucao agendada.`);
          }
        } else if (naoSaiu) {
          ignorar.add(id);
          log(`"${job.texto}" terminou (codigo ${code}) sem sair de "Em andamento". Fica para a proxima execucao.`);
        } else {
          log(`Concluida: "${job.texto}" -> ${depois ? depois.st : 'saiu da fila'} (codigo ${code}).`);
        }
      }

      // 3. inicia as próximas (também pega tarefa retomada ou adicionada enquanto esta execução roda)
      if (!limite && iniciadas < MAX_TAREFAS && emExecucao.size < MAX_SIMULTANEAS) {
        const f = await lerFila();
        const vagas = Math.min(MAX_SIMULTANEAS - emExecucao.size, MAX_TAREFAS - iniciadas);
        const prox = f ? proximas(f.tasks, emExecucao, ignorar, vagas) : [];
        for (const t of prox) {
          const conta = contaLivre(contas, fora());
          if (!conta) break;
          try {
            const c = garantirConfianca(conta);
            if (c === 'marcada como confiavel') log(`Pasta do projeto marcada como confiavel na ${conta.nome}.`);
          } catch (e) { log(`Nao consegui marcar a pasta como confiavel na ${conta.nome}: ${e.message}`); }
          const id = await iniciar(t);
          if (!id) continue;
          const r = rodarClaude(t, id, conta);
          emExecucao.set(id, { paralelo: t.paralelo, texto: t.texto, inicio: new Date().toISOString(), conta, ...r });
          r.fim.then((c) => { terminadas.push([id, c]); acordar(); });
          iniciadas++;
          gravarExecucao(emExecucao);
          log(`Iniciada${t.paralelo ? ' (paralelo)' : ''} na ${conta.nome}: "${t.texto}" [${id}] (log: ${r.arq})`);
        }
      }
      if (emExecucao.size === 0 && terminadas.length === 0) break;

      // espera alguma terminar ou o próximo controle
      if (terminadas.length === 0) await esperar(CONTROLE_MS);
    }
    if (noTeto.size && !contaLivre(contas, fora())) log('Nenhuma conta abaixo do limite de uso. Nada mais roda nesta execucao.');
    else if (iniciadas === 0 && limite) log('Todas as contas da fila estao no limite de uso. Tenta de novo na proxima execucao agendada.');
    else if (iniciadas === 0) log('Nada para rodar agora (fila vazia, pausada ou tarefas esperando dependencias).');
    return 0;
  } finally {
    try { fs.rmSync(EXECUCAO); } catch { /* já removido */ }
    try { fs.rmSync(TRAVA); } catch { /* já removida */ }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => process.exit(c), (e) => { log(`Erro inesperado: ${e && e.stack ? e.stack : e}`); process.exit(1); });
}
