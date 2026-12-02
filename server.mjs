#!/usr/bin/env node
// Painel de chats do Claude Code — genérico, sem dependências.
// Lê ~/.claude/projects/**/*.jsonl (somente leitura) e serve um painel em http://localhost:4317
//
// Uso:
//   node server.mjs                 -> só nesta máquina (localhost)
//   node server.mjs --lan           -> também na rede local (celular), protegido por token na URL
//   node server.mjs --port 5000 --days 7
//
// Variáveis: CLAUDE_CONFIG_DIR (padrão ~/.claude)

import http from 'node:http';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { lerConfig, toPlan, motivoDoLimite } from './config.mjs';

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : def;
};
const LAN = args.includes('--lan');
const PORT = Number(arg('port', process.env.CHAT_MONITOR_PORT || 4317));
const DAYS = Number(arg('days', 3));
const DEFAULT_DIR = path.join(os.homedir(), '.claude');
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || DEFAULT_DIR;
const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---------- Perfis (uma pasta de configuração = uma conta logada) ----------
// perfis.json ao lado deste arquivo: { "perfis": [ { id, nome, sigla, dir, cor } ] }. Sem o arquivo, só a pasta padrão.
// Relido a cada leitura: dá para incluir/tirar conta sem reiniciar o servidor.
const PERFIS_FILE = path.join(HERE, 'perfis.json');
const PERFIL_CORES = ['#C4B5FD', '#FDBA74', '#67E8F9', '#F9A8D4', '#86EFAC', '#FCA5A5', '#FDE68A', '#A5B4FC'];
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const expandHome = (p) => p.replace(/^~(?=$|[\\/])/, os.homedir());

function makePerfil(id, nome, sigla, dir, cor, fila = true) {
  const isDefault = samePath(dir, DEFAULT_DIR);
  return {
    id, nome, sigla, dir, cor, isDefault, fila,
    projectsDir: path.join(dir, 'projects'),
    sessionsDir: path.join(dir, 'sessions'),
    // sem CLAUDE_CONFIG_DIR a CLI usa ~/.claude.json; com ela, <pasta>/.claude.json
    metaFile: isDefault ? path.join(os.homedir(), '.claude.json') : path.join(dir, '.claude.json'),
  };
}

/** Conta usada enquanto não há perfis.json. A leitura e a edição usam a mesma, para o id não mudar ao gravar. */
const contaInicial = () => ({ id: 'conta1', nome: 'Conta 1', sigla: 'C1', dir: samePath(CLAUDE_DIR, DEFAULT_DIR) ? '~/.claude' : CLAUDE_DIR, cor: PERFIL_CORES[0] });
/** JSON do perfis.json; aceita o BOM que o Bloco de Notas grava. */
const parsePerfis = (txt) => JSON.parse(txt.replace(/^﻿/, ''));

async function loadPerfis() {
  let j = null;
  try { j = parsePerfis(await fsp.readFile(PERFIS_FILE, 'utf8')); } catch { j = null; } // sem arquivo ou inválido: conta inicial
  const lista = j && Array.isArray(j.perfis) ? j.perfis : [];
  const out = [];
  for (const p of lista) {
    if (!p || typeof p.id !== 'string' || !/^[\w-]{1,32}$/.test(p.id) || typeof p.dir !== 'string' || !p.dir.trim()) continue;
    const dir = path.resolve(expandHome(p.dir.trim()));
    if (out.some((x) => x.id === p.id || samePath(x.dir, dir))) continue;
    try { if (!(await fsp.stat(dir)).isDirectory()) continue; } catch { continue; } // pasta ainda não criada: ignora
    const nome = typeof p.nome === 'string' && p.nome.trim() ? p.nome.trim().slice(0, 40) : p.id;
    const sigla = typeof p.sigla === 'string' && p.sigla.trim() ? p.sigla.trim().slice(0, 4) : nome.slice(0, 2);
    const cor = typeof p.cor === 'string' && /^#[0-9a-fA-F]{6}$/.test(p.cor) ? p.cor : PERFIL_CORES[out.length % PERFIL_CORES.length];
    out.push(makePerfil(p.id, nome, sigla, dir, cor, p.fila !== false));
  }
  if (!out.length) {
    const c = contaInicial();
    out.push(makePerfil(c.id, c.nome, c.sigla, CLAUDE_DIR, c.cor));
  }
  return out;
}
const TOKEN = LAN ? crypto.randomBytes(12).toString('hex') : null;

/** Compara o token da URL em tempo constante (não vaza, pelo tempo de resposta, quantos caracteres batem). */
function tokenConfere(k) {
  if (!TOKEN || typeof k !== 'string') return false;
  const a = Buffer.from(k);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Nomes pelos quais o servidor aceita ser chamado (cabeçalho Host, sem a porta). Fora do modo rede: só os locais.
 * No modo rede: também os IPs e o nome desta máquina, relidos a cada minuto (o IP do Wi-Fi pode mudar).
 */
const HOSTS_LOCAIS = ['localhost', '127.0.0.1', '[::1]'];
let hostsRede = { em: 0, lista: /** @type {string[]} */ ([]) };
function hostsPermitidos() {
  if (!LAN) return HOSTS_LOCAIS;
  if (Date.now() - hostsRede.em > 60_000) {
    const lista = [...HOSTS_LOCAIS, os.hostname().toLowerCase()];
    for (const ifs of Object.values(os.networkInterfaces())) {
      for (const i of ifs || []) lista.push(i.family === 'IPv6' ? `[${i.address.toLowerCase()}]` : i.address);
    }
    hostsRede = { em: Date.now(), lista };
  }
  return hostsRede.lista;
}
export function hostPermitido(hostHeader, permitidos = hostsPermitidos()) {
  const h = String(hostHeader || '').toLowerCase().trim();
  const m = h.match(/^(\[[0-9a-f:.%a-z]+\]|[^:]+)(?::\d+)?$/);
  return !!m && !!m[1] && permitidos.includes(m[1]);
}

// Janela em que um chat sem resposta final ainda é considerado "trabalhando".
const ACTIVE_MS = 90_000;
// trabalho em segundo plano sem aviso de fim por mais que isso é ignorado (sessão reiniciada mata as tarefas sem avisar)
const BG_MAX_MS = 6 * 3600_000;
// Tempo máximo guardado por sessão para a linha do tempo.
const MAX_EVENTS = 400;

// ---------- Custo (equivalente ao preço da API, US$ por 1M tokens) ----------
// [input, output, cache read, cache write 5m, cache write 1h]. Fonte: tabela oficial (nov/2026).
// Conferido contra o costUSD que o Claude Code grava no ~/.claude.json (bate exato no Opus 5.5).
const PRICES = [
  [/opus-5-5/, [4, 20, 0.2, 5, 8]],
  [/opus-5/, [5, 25, 0.5, 6.25, 10]],
  [/opus-4/, [5, 25, 0.5, 6.25, 10]],
  [/sonnet-5-5/, [2, 10, 0.1, 2.5, 4]],
  [/sonnet-5/, [2, 10, 0.2, 2.5, 4]],
  [/sonnet-4/, [3, 15, 0.3, 3.75, 6]],
  [/haiku-5-5/, [0.1, 0.5, 0.01, 0.125, 0.2]],
  [/haiku-4/, [1, 5, 0.1, 1.25, 2]],
  [/(fable|mythos)-5-2/, [8, 40, 0.2, 10, 16]],
  [/(fable|mythos)-5/, [10, 50, 1, 12.5, 20]],
];
function costOf(usage, model) {
  if (!usage || !model) return 0;
  const p = (PRICES.find(([re]) => re.test(model)) || PRICES[0])[1];
  const cc = usage.cache_creation || {};
  const w5 = cc.ephemeral_5m_input_tokens ?? 0;
  const w1 = cc.ephemeral_1h_input_tokens ?? Math.max(0, (usage.cache_creation_input_tokens || 0) - w5);
  const usd = ((usage.input_tokens || 0) * p[0] + (usage.output_tokens || 0) * p[1] +
    (usage.cache_read_input_tokens || 0) * p[2] + w5 * p[3] + w1 * p[4]) / 1e6;
  return usage.speed === 'fast' ? usd * 2 : usd;
}
function localDay(ts) {
  const d = ts ? new Date(ts) : new Date();
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Soma custo e tokens das mensagens a partir de startMs (janela de 5h) e o total do arquivo. */
function winStats(st, startMs) {
  const w = { usd: 0, inp: 0, out: 0, cr: 0, cw: 0, allUsd: 0 };
  for (const v of st.msgCost.values()) {
    w.allUsd += v.usd;
    if (v.t >= startMs) { w.usd += v.usd; w.inp += v.inp || 0; w.out += v.out || 0; w.cr += v.cr || 0; w.cw += v.cw || 0; }
  }
  return w;
}
function addStats(a, b) {
  for (const k of Object.keys(a)) a[k] += b[k] || 0;
  return a;
}
const emptyStats = () => ({ usd: 0, inp: 0, out: 0, cr: 0, cw: 0, allUsd: 0 });

// ---------- Leitura incremental dos JSONL ----------

/** @type {Map<string, any>} caminho -> estado parseado */
const cache = new Map();

function newState(file) {
  return {
    file, offset: 0, partial: '', mtimeMs: 0, size: 0,
    sessionId: path.basename(file, '.jsonl'),
    title: null, lastPrompt: null, cwd: null, entrypoint: null, gitBranch: null, model: null,
    firstTs: null, lastTs: null,
    lastAssistantText: null, lastAssistantTs: null,
    lastMain: null, // { kind: 'assistant'|'user', stop, toolNames, isToolResult, isHuman, ts }
    pendingTools: new Map(), // tool_use_id -> { name, input, ts }
    bgTasks: new Map(), // agentes/comandos em segundo plano ainda sem <task-notification> de fim: taskId -> { kind, desc, t }
    userPrompts: 0, assistantTurns: 0, toolCalls: 0,
    tokensOut: 0, tokensIn: 0,
    msgCost: new Map(), // message.id -> { day, usd } (a mesma mensagem aparece em várias linhas)
    costByDay: {},
    events: [],
    // subagente
    agentId: null, meta: null,
  };
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n');
}

function short(s, n = 300) {
  if (!s) return '';
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function toolSummary(name, input) {
  if (!input || typeof input !== 'object') return name;
  const pick =
    input.description || input.command || input.file_path || input.pattern || input.prompt ||
    input.url || input.query || input.skill || input.subagent_type || input.message || '';
  return `${name}${pick ? ': ' + short(pick, 140) : ''}`;
}

function isNoiseUserText(t) {
  return /^<(command-|local-command|system-reminder|ide_|task-notification)/.test(t.trim());
}

function pushEvent(st, ev) {
  st.events.push(ev);
  if (st.events.length > MAX_EVENTS) st.events.splice(0, st.events.length - MAX_EVENTS);
}

function processLine(st, line) {
  let o;
  try { o = JSON.parse(line); } catch { return; }
  if (!o || typeof o !== 'object') return;
  // aviso de fim de agente/comando em segundo plano: chega como mensagem, como queue-operation (enfileirado no
  // meio de um turno) ou como attachment.queued_command. Procura em qualquer linha. Eventos de Monitor não têm <status>.
  if (st.bgTasks.size && line.includes('<task-notification>')) {
    for (const m of line.matchAll(/<task-id>([^<]+)<\/task-id>(?:(?!<\/task-notification>)[\s\S])*?<status>([^<]+)<\/status>/g)) {
      if (m[2].trim() !== 'running') st.bgTasks.delete(m[1].trim());
    }
  }

  switch (o.type) {
    case 'ai-title': if (o.aiTitle) st.title = o.aiTitle; return;
    case 'custom-title': if (o.customTitle) st.title = o.customTitle; return;
    case 'summary': if (o.summary && !st.title) st.title = o.summary; return;
    case 'last-prompt': if (o.lastPrompt) st.lastPrompt = o.lastPrompt; return;
    case 'queue-operation':
      if (o.operation === 'enqueue' && o.content) {
        pushEvent(st, { t: 'queued', ts: o.timestamp, text: short(o.content, 500) });
      }
      return;
  }
  if (o.type !== 'user' && o.type !== 'assistant') return;

  const ts = o.timestamp || null;
  if (ts) { if (!st.firstTs) st.firstTs = ts; st.lastTs = ts; }
  if (o.cwd) { st.cwd = o.cwd; if (!st.startCwd) st.startCwd = o.cwd; }
  if (o.entrypoint) st.entrypoint = o.entrypoint;
  if (o.gitBranch) st.gitBranch = o.gitBranch;
  if (o.agentId) st.agentId = o.agentId;
  const msg = o.message || {};

  if (o.type === 'assistant') {
    if (msg.model && msg.model !== '<synthetic>') st.model = msg.model;
    const content = Array.isArray(msg.content) ? msg.content : [];
    const toolNames = [];
    for (const c of content) {
      if (c.type === 'text' && c.text && c.text.trim()) {
        st.lastAssistantText = c.text;
        st.lastAssistantTs = ts;
        pushEvent(st, { t: 'assistant', ts, text: c.text.length > 4000 ? c.text.slice(0, 4000) + '…' : c.text });
      } else if (c.type === 'tool_use') {
        toolNames.push(c.name);
        st.toolCalls++;
        st.pendingTools.set(c.id, { name: c.name, ts, summary: toolSummary(c.name, c.input), stopTaskId: idDaTarefaParada(c.name, c.input) });
        pushEvent(st, { t: 'tool', ts, id: c.id, name: c.name, text: toolSummary(c.name, c.input) });
      }
    }
    if (msg.usage && msg.id && msg.model && msg.model !== '<synthetic>') {
      const day = localDay(ts);
      const prev = st.msgCost.get(msg.id);
      if (prev && prev.day) st.costByDay[prev.day] = (st.costByDay[prev.day] || 0) - prev.usd;
      const usd = costOf(msg.usage, msg.model);
      if (day) st.costByDay[day] = (st.costByDay[day] || 0) + usd;
      const u = msg.usage;
      st.msgCost.set(msg.id, {
        day, usd, t: ts ? Date.parse(ts) : 0,
        inp: u.input_tokens || 0, out: u.output_tokens || 0,
        cr: u.cache_read_input_tokens || 0, cw: u.cache_creation_input_tokens || 0,
      });
    }
    if (msg.usage) {
      st.tokensOut += msg.usage.output_tokens || 0;
      st.tokensIn = (msg.usage.input_tokens || 0) + (msg.usage.cache_read_input_tokens || 0) + (msg.usage.cache_creation_input_tokens || 0);
    }
    st.assistantTurns++;
    if (!o.isSidechain || st.agentId) {
      st.lastMain = { kind: 'assistant', stop: msg.stop_reason || null, toolNames, ts, apiError: !!o.isApiErrorMessage };
    }
    return;
  }

  // user
  const content = msg.content;
  let isToolResult = false;
  if (Array.isArray(content)) {
    for (const c of content) {
      if (c && c.type === 'tool_result') {
        isToolResult = true;
        const p = st.pendingTools.get(c.tool_use_id);
        st.pendingTools.delete(c.tool_use_id);
        trackBackgroundLaunch(st, o, c, p, ts);
        trackBackgroundStop(st, o, c, p);
        if (c.is_error) pushEvent(st, { t: 'tool-error', ts, name: p ? p.name : '?', text: short(textOf(c.content) || (typeof c.content === 'string' ? c.content : ''), 300) });
      }
    }
  }
  const text = textOf(content);
  // o VS Code anexa blocos <system-reminder>/<ide_…> antes do texto digitado: considera só os blocos reais
  const humanText = typeof content === 'string'
    ? (isNoiseUserText(content) ? '' : content)
    : (Array.isArray(content) ? content : []).filter((c) => c && c.type === 'text' && c.text && !isNoiseUserText(c.text)).map((c) => c.text).join('\n');
  const isHuman = !isToolResult && !o.isMeta && !!humanText.trim();
  if (isHuman) {
    st.userPrompts++;
    if (!st.firstPrompt) st.firstPrompt = humanText.slice(0, 4000);
    pushEvent(st, { t: 'user', ts, text: humanText.length > 3000 ? humanText.slice(0, 3000) + '…' : humanText });
  } else if (!isToolResult && text && /^<task-notification/.test(text.trim())) {
    pushEvent(st, { t: 'notify', ts, text: short(text.replace(/<[^>]+>/g, ' '), 300) });
  }
  if (!o.isMeta) st.lastMain = { kind: 'user', isToolResult, isHuman, ts, interrupted: /\[Request interrupted/.test(text) };
}

async function refreshFile(file, stat) {
  let st = cache.get(file);
  if (!st || stat.size < st.size) { st = newState(file); cache.set(file, st); }
  if (stat.size === st.size && stat.mtimeMs === st.mtimeMs) return st;
  const fh = await fsp.open(file, 'r');
  try {
    const len = stat.size - st.offset;
    if (len > 0) {
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, st.offset);
      st.offset = stat.size;
      const chunk = st.partial + buf.toString('utf8');
      const lines = chunk.split('\n');
      st.partial = lines.pop() || '';
      for (const l of lines) if (l.trim()) processLine(st, l);
    }
  } finally { await fh.close(); }
  st.size = stat.size; st.mtimeMs = stat.mtimeMs;
  return st;
}

// Agente (Agent em segundo plano) ou comando (Bash/PowerShell com run_in_background) lançado: o turno do
// orquestrador pode terminar logo depois, mas o trabalho continua até chegar a <task-notification> de fim.
// O Monitor fica de fora: só observa algo e pode durar bem mais que a tarefa.
function trackBackgroundLaunch(st, o, c, p, ts) {
  const r = o.toolUseResult && typeof o.toolUseResult === 'object' ? o.toolUseResult : null;
  const txt = typeof c.content === 'string' ? c.content : textOf(c.content) || '';
  const t = ts ? Date.parse(ts) : Date.now();
  let id = null, kind = null, desc = '';
  if (r && (r.isAsync || r.status === 'async_launched') && r.agentId) { id = r.agentId; kind = 'agent'; desc = r.description || ''; }
  else if (r && r.backgroundTaskId) { id = r.backgroundTaskId; kind = 'command'; }
  // reserva pelo texto (transcripts antigos sem toolUseResult): só no começo do resultado. Um comando comum que
  // IMPRIME esse texto (ex.: um grep nos transcripts) não é lançamento em segundo plano.
  else if (!r && /^\s*Async agent launched/.test(txt)) { id = (txt.match(/agentId:\s*(\w+)/) || [])[1]; kind = 'agent'; }
  else if (!r && /^\s*Command running in background with ID:/.test(txt)) { id = (txt.match(/with ID:\s*(\w+)/) || [])[1]; kind = 'command'; }
  if (!id || c.is_error) return;
  if (!desc && p && p.summary) desc = p.summary;
  st.bgTasks.set(id, { kind, desc: short(desc, 120), t });
}

// Ferramentas que param uma tarefa em segundo plano. Parada assim, a tarefa não manda <task-notification>:
// o fim vem só no resultado da própria ferramenta ("Successfully stopped task: <id>").
const FERRAMENTAS_DE_PARAR = new Set(['TaskStop', 'KillShell', 'KillBash']);

/** Id da tarefa que esta chamada para (task_id; shell_id no formato antigo), ou null. */
function idDaTarefaParada(name, input) {
  if (!FERRAMENTAS_DE_PARAR.has(name) || !input || typeof input !== 'object') return null;
  const id = typeof input.task_id === 'string' && input.task_id.trim() ? input.task_id : input.shell_id;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

/** Parada bem-sucedida (TaskStop/KillShell): tira a tarefa das pendências. Parada com erro não muda nada. */
function trackBackgroundStop(st, o, c, p) {
  if (c.is_error || !p || !FERRAMENTAS_DE_PARAR.has(p.name)) return;
  const r = o.toolUseResult && typeof o.toolUseResult === 'object' ? o.toolUseResult : null;
  const id = (r && typeof r.task_id === 'string' && r.task_id) || p.stopTaskId;
  if (id) st.bgTasks.delete(id.trim());
}

function pendingBackground(st, now) {
  return [...st.bgTasks.values()].filter((b) => now - b.t < BG_MAX_MS);
}

function backgroundLabel(bg) {
  const ag = bg.filter((b) => b.kind === 'agent').length, cmd = bg.length - ag;
  const parts = [];
  if (ag) parts.push(ag === 1 ? '1 agente' : `${ag} agentes`);
  if (cmd) parts.push(cmd === 1 ? '1 comando' : `${cmd} comandos`);
  return `Em segundo plano: ${parts.join(' e ')}`;
}

function statusOf(st, now) {
  const age = now - st.mtimeMs;
  const recent = age < ACTIVE_MS;
  const lm = st.lastMain;
  const pending = [...st.pendingTools.values()];
  const asking = pending.find((p) => p.name === 'AskUserQuestion' || p.name === 'ExitPlanMode');
  if (!lm) return { code: 'idle', label: 'Sem atividade' };
  if (asking) return { code: 'input', label: 'Esperando sua resposta' };
  if (lm.kind === 'assistant' && lm.apiError) return { code: 'error', label: 'Erro da API' };
  if (lm.kind === 'user' && lm.interrupted) return { code: 'idle', label: 'Interrompido' };
  if (lm.kind === 'assistant' && (lm.stop === 'end_turn' || lm.stop === 'stop_sequence' || lm.stop === 'max_tokens') && pending.length === 0) {
    // respondeu, mas deixou agentes/comandos rodando: ainda não terminou de verdade
    const bg = pendingBackground(st, now);
    if (bg.length) return { code: 'working', label: backgroundLabel(bg), background: bg.length };
    return { code: 'done', label: 'Terminou — sua vez' };
  }
  if (recent) {
    if (pending.length) return { code: 'working', label: `Rodando ${pending[pending.length - 1].name}` };
    return { code: 'working', label: 'Trabalhando' };
  }
  if (pending.length) return { code: 'stalled', label: `Em ${pending[pending.length - 1].name}: rodando há tempo ou pedindo permissão` };
  return { code: 'stalled', label: 'Parado (sem resposta final)' };
}

function projectName(dirName, cwd) {
  if (cwd) return path.basename(cwd.replace(/[\\/]+$/, '')) || cwd;
  return dirName;
}

async function listDirSafe(p) {
  try { return await fsp.readdir(p, { withFileTypes: true }); } catch { return []; }
}

async function readMeta(file) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return null; }
}

function publicSession(st, now, extra = {}) {
  const status = statusOf(st, now);
  return {
    id: st.sessionId,
    title: st.title || short(st.lastPrompt, 80) || '(sem título)',
    lastPrompt: st.lastPrompt ? short(st.lastPrompt, 400) : null,
    firstPrompt: st.firstPrompt || null,
    lastAssistantText: st.lastAssistantText ? short(st.lastAssistantText, 600) : null,
    lastAssistantTs: st.lastAssistantTs,
    cwd: st.cwd, entrypoint: st.entrypoint, gitBranch: st.gitBranch, model: st.model,
    firstTs: st.firstTs, lastTs: st.lastTs, mtime: new Date(st.mtimeMs).toISOString(),
    userPrompts: st.userPrompts, toolCalls: st.toolCalls, tokensOut: st.tokensOut, context: st.tokensIn,
    pending: [...st.pendingTools.values()].map((p) => p.summary),
    status,
    ...extra,
  };
}

async function scan() {
  const now = Date.now();
  const since = now - DAYS * 86_400_000;
  const today = localDay(now);
  const perfis = await loadPerfis();
  const projects = [];
  const profiles = [];
  let spentToday = 0;
  for (const pf of perfis) {
    const r = await scanPerfil(pf, now, since, today);
    projects.push(...r.projects);
    spentToday += r.spentToday;
    const ps = perfilState(pf.id);
    profiles.push({
      id: pf.id, nome: pf.nome, sigla: pf.sigla, cor: pf.cor, email: ps.email, fila: pf.fila, isDefault: pf.isDefault,
      plan: ps.plan,
      spend: { today: Math.round(r.spentToday * 100) / 100, currency: 'USD' },
      window: { start: new Date(r.winStart).toISOString(), totalUsd: r.winTotal },
    });
  }
  projects.sort((a, b) => (b.sessions[0].lastActivity > a.sessions[0].lastActivity ? 1 : -1));
  const first = profiles[0];
  return {
    now: new Date(now).toISOString(), days: DAYS, projects, profiles,
    spend: { today: Math.round(spentToday * 100) / 100, currency: 'USD' },
    window: first ? first.window : { start: new Date(now).toISOString(), totalUsd: 0 },
  };
}

/** Chats de uma conta (pasta de configuração). */
async function scanPerfil(pf, now, since, today) {
  const projects = [];
  let spentToday = 0;
  // janela de 5h do plano desta conta: começa 5h antes do reset (sem reset conhecido, últimas 5h)
  const plan = perfilState(pf.id).plan;
  const resetMs = plan && plan.session && plan.session.resetsAt ? Date.parse(plan.session.resetsAt) : NaN;
  const winStart = Number.isFinite(resetMs) ? resetMs - 5 * 3_600_000 : now - 5 * 3_600_000;
  let winTotal = 0;
  for (const d of await listDirSafe(pf.projectsDir)) {
    if (!d.isDirectory()) continue;
    const pdir = path.join(pf.projectsDir, d.name);
    const sessions = [];
    for (const f of await listDirSafe(pdir)) {
      if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
      const file = path.join(pdir, f.name);
      let stat; try { stat = await fsp.stat(file); } catch { continue; }
      // considera também a atividade de subagentes
      const subDir = path.join(pdir, path.basename(f.name, '.jsonl'), 'subagents');
      const subs = [];
      let lastActivity = stat.mtimeMs;
      for (const s of await listDirSafe(subDir)) {
        if (!s.isFile() || !s.name.endsWith('.jsonl')) continue;
        const sf = path.join(subDir, s.name);
        let sst; try { sst = await fsp.stat(sf); } catch { continue; }
        lastActivity = Math.max(lastActivity, sst.mtimeMs);
        if (sst.mtimeMs < since) continue;
        subs.push({ sf, sst });
      }
      if (lastActivity < since) continue;
      let st; try { st = await refreshFile(file, stat); } catch { continue; }
      spentToday += st.costByDay[today] || 0;
      const own = winStats(st, winStart);
      winTotal += own.usd;
      if (!st.lastMain && !st.title) continue;
      const subagents = [];
      const subsWin = emptyStats();
      for (const { sf, sst } of subs) {
        let a; try { a = await refreshFile(sf, sst); } catch { continue; }
        spentToday += a.costByDay[today] || 0;
        const aw = winStats(a, winStart);
        winTotal += aw.usd;
        addStats(subsWin, aw);
        if (!a.meta) a.meta = await readMeta(sf.replace(/\.jsonl$/, '.meta.json'));
        const ps = publicSession(a, now);
        subagents.push({
          ...ps,
          id: path.basename(sf, '.jsonl'),
          title: (a.meta && a.meta.description) || ps.title,
          agentType: (a.meta && a.meta.agentType) || 'subagente',
        });
      }
      subagents.sort((x, y) => (y.mtime > x.mtime ? 1 : -1));
      // nome do projeto = pasta onde o chat começou (o cwd muda quando ele roda comandos em subpastas)
      const ps = publicSession(st, now, {
        project: projectName(d.name, st.startCwd), projectDir: d.name, subagents, lastActivity: new Date(lastActivity).toISOString(),
        profile: pf.id, profileName: pf.nome,
      });
      ps.cwd = st.startCwd || st.cwd;
      ps.window = { own, subs: subsWin, total: addStats(addStats(emptyStats(), own), subsWin) };
      // sessão principal terminou mas subagente ainda roda em segundo plano
      if (ps.status.code === 'done' && subagents.some((s) => s.status.code === 'working')) {
        ps.status = { code: 'working', label: 'Subagente rodando em segundo plano' };
      }
      sessions.push(ps);
    }
    if (sessions.length) {
      sessions.sort((a, b) => (b.lastActivity > a.lastActivity ? 1 : -1));
      projects.push({ dir: d.name, name: sessions[0].project, cwd: sessions[0].cwd, profile: pf.id, profileName: pf.nome, sessions });
    }
  }
  return { projects, spentToday, winStart, winTotal };
}

// ---------- Afazeres (temas + planos) ----------
// Salvo em afazeres.json ao lado deste arquivo. Escrita atômica (arquivo temporário + rename).

const TODO_FILE = path.join(HERE, 'afazeres.json');
const LIMITS = { nome: 80, texto: 2000, temas: 200, itens: 500 };

async function readTodos() {
  const j = await readMeta(TODO_FILE);
  const temas = j && Array.isArray(j.temas) ? j.temas : [];
  return {
    temas: temas.filter((t) => t && typeof t.id === 'string').map((t) => ({
      id: t.id,
      nome: String(t.nome || 'Sem nome').slice(0, LIMITS.nome),
      aberto: t.aberto !== false,
      criadoEm: t.criadoEm || null,
      itens: (Array.isArray(t.itens) ? t.itens : []).filter((i) => i && typeof i.id === 'string').map((i) => ({
        id: i.id,
        texto: String(i.texto || '').slice(0, LIMITS.texto),
        feito: !!i.feito,
        criadoEm: i.criadoEm || null,
        feitoEm: i.feitoEm || null,
        chatEm: i.chatEm || null,
        filaEm: i.filaEm || null,
      })),
    })),
  };
}

async function writeTodos(doc) {
  const tmp = `${TODO_FILE}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify({ versao: 1, temas: doc.temas }, null, 2), 'utf8');
  await fsp.rename(tmp, TODO_FILE);
}

const newId = () => crypto.randomBytes(6).toString('hex');
const cleanText = (v, max) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, max) : '');

let todoQueue = Promise.resolve();
/** Aplica uma operação nos afazeres (serializado para não perder escrita). Devolve { ok } ou { error }. */
function applyTodoOp(op) {
  const run = async () => {
    const doc = await readTodos();
    const now = new Date().toISOString();
    const tema = (id) => doc.temas.find((t) => t.id === id);
    const item = (id) => { for (const t of doc.temas) { const i = t.itens.find((x) => x.id === id); if (i) return { t, i }; } return null; };
    switch (op && op.op) {
      case 'addTheme': {
        const nome = cleanText(op.nome, LIMITS.nome);
        if (!nome) return { error: 'Dê um nome ao tema.' };
        if (doc.temas.length >= LIMITS.temas) return { error: 'Limite de temas atingido.' };
        doc.temas.push({ id: newId(), nome, aberto: true, criadoEm: now, itens: [] });
        break;
      }
      case 'renameTheme': {
        const t = tema(op.id); const nome = cleanText(op.nome, LIMITS.nome);
        if (!t) return { error: 'Tema não encontrado.' };
        if (!nome) return { error: 'Dê um nome ao tema.' };
        t.nome = nome; break;
      }
      case 'toggleTheme': { const t = tema(op.id); if (!t) return { error: 'Tema não encontrado.' }; t.aberto = !t.aberto; break; }
      case 'delTheme': { const n = doc.temas.length; doc.temas = doc.temas.filter((t) => t.id !== op.id); if (doc.temas.length === n) return { error: 'Tema não encontrado.' }; break; }
      case 'addItem': {
        const t = tema(op.temaId); const texto = cleanText(op.texto, LIMITS.texto);
        if (!t) return { error: 'Tema não encontrado.' };
        if (!texto) return { error: 'Escreva o plano.' };
        if (t.itens.length >= LIMITS.itens) return { error: 'Limite de planos no tema atingido.' };
        t.itens.push({ id: newId(), texto, feito: false, criadoEm: now, feitoEm: null, chatEm: null, filaEm: null });
        break;
      }
      case 'editItem': {
        const f = item(op.id); const texto = cleanText(op.texto, LIMITS.texto);
        if (!f) return { error: 'Plano não encontrado.' };
        if (!texto) return { error: 'Escreva o plano.' };
        f.i.texto = texto; break;
      }
      case 'toggleItem': { const f = item(op.id); if (!f) return { error: 'Plano não encontrado.' }; f.i.feito = !f.i.feito; f.i.feitoEm = f.i.feito ? now : null; break; }
      case 'delItem': {
        const f = item(op.id); if (!f) return { error: 'Plano não encontrado.' };
        // excluir o afazer também tira a linha dele da fila (se estiver rodando, recusa)
        const r = await removeFromFila(`a:${f.i.id}`);
        if (r.error) return r;
        f.t.itens = f.t.itens.filter((x) => x.id !== op.id); break;
      }
      case 'launched': { const f = item(op.id); if (!f) return { error: 'Plano não encontrado.' }; f.i.chatEm = now; break; }
      case 'queue': {
        const f = item(op.id); if (!f) return { error: 'Plano não encontrado.' };
        const r = await addToFila(f.i.id, f.i.texto);
        if (r.error) return r;
        f.i.filaEm = now; break;
      }
      // operações da aba Fila: `key` identifica a linha ("a:<id>" = afazer, "l:<hash>" = tarefa escrita à mão)
      case 'filaUp':
      case 'filaDown': {
        const key = typeof op.key === 'string' ? op.key : '';
        if (!key) return { error: 'Tarefa não encontrada na fila.' };
        const r = await moveInFila(key, op.op === 'filaUp' ? -1 : 1);
        if (r.error) return r;
        return { ok: true }; // só a fila muda; afazeres.json fica igual
      }
      case 'filaParalelo': {
        const key = typeof op.key === 'string' ? op.key : '';
        if (!key) return { error: 'Tarefa não encontrada na fila.' };
        const r = await setParalelo(key, !!op.on);
        return r.error ? r : { ok: true };
      }
      case 'filaDep': {
        const key = typeof op.key === 'string' ? op.key : '';
        if (!key) return { error: 'Tarefa não encontrada na fila.' };
        const r = await setDependencia(key, typeof op.alvo === 'string' ? op.alvo : '', !!op.on);
        return r.error ? r : { ok: true };
      }
      case 'filaPausar': { // pausa (on) ou retoma (off); se estiver rodando, o rodar-fila.mjs para o Claude dela
        const key = typeof op.key === 'string' ? op.key : '';
        if (!key) return { error: 'Tarefa não encontrada na fila.' };
        const r = await setPausada(key, !!op.on);
        return r.error ? r : { ok: true };
      }
      case 'filaCancelar': { // para o Claude (se estiver rodando) e tira da fila; o afazer volta para a aba Afazeres
        const key = typeof op.key === 'string' ? op.key : '';
        if (!key) return { error: 'Tarefa não encontrada na fila.' };
        const r = await cancelarNaFila(key);
        if (r.error) return r;
        const f = key.startsWith('a:') ? item(key.slice(2)) : null;
        if (!f) return r;
        f.i.filaEm = null;
        await writeTodos(doc);
        return r;
      }
      case 'filaRemove': // tira da fila; o afazer volta para a aba Afazeres
      case 'filaDone': { // concluída: tira da fila e marca o afazer como feito
        const key = typeof op.key === 'string' ? op.key : '';
        if (!key) return { error: 'Tarefa não encontrada na fila.' };
        const r = await removeFromFila(key);
        if (r.error) return r;
        const f = key.startsWith('a:') ? item(key.slice(2)) : null;
        if (!f) return { ok: true }; // tarefa escrita à mão: só a fila muda
        f.i.filaEm = null;
        if (op.op === 'filaDone') { f.i.feito = true; f.i.feitoEm = now; }
        break;
      }
      default: return { error: 'Operação inválida.' };
    }
    await writeTodos(doc);
    return { ok: true };
  };
  const p = todoQueue.then(run, run);
  todoQueue = p.catch(() => undefined);
  return p;
}

// ---------- Fila automática (tarefas/fila.md do projeto configurado em config.json) ----------
// O Agendador do Windows roda essa fila (horario em filaInicio/filaIntervaloMinutos do config.json) com o Claude sem interface.
// Cada afazer mandado para a fila vira uma linha em "Pendentes" com a marca <!-- afazer:<id> -->,
// e a seção em que essa marca está hoje diz a situação dele.

// Projeto e arquivo da fila: config.json (ver config.mjs). Sem projeto configurado, a aba Fila mostra o aviso.
const CONFIG = lerConfig();
if (CONFIG.erro) console.error(CONFIG.erro);
const FILA_FILE = CONFIG.filaFile;
const FILA_AUSENTE = FILA_FILE
  ? `Não achei a fila (${FILA_FILE}).`
  : 'Fila não configurada: informe a pasta do projeto em config.json (veja config.example.json).';
const FILA_SECOES = [['Pendentes', 'pendente'], ['Em andamento', 'rodando'], ['Aguardando', 'pronto'], ['Bloqueadas', 'bloqueada']];
const filaTag = (id) => `<!-- afazer:${id} -->`;

const FILA_ITEM = /^\s*-\s+\S/;

// Marcas escondidas no fim da linha (mesmo formato do fila/rodar-fila.mjs):
//   <!-- afazer:ID -->  <!-- id:ID -->  <!-- depois:ID1,ID2 -->  <!-- paralelo -->
//   <!-- pausada -->  (não roda até tirar)   <!-- cancelar -->  (o rodar-fila.mjs para o Claude dela e tira a linha)
function marcasDaLinha(line) {
  const afazer = line.match(/<!--\s*afazer:(\w+)\s*-->/)?.[1] ?? null;
  const proprio = line.match(/<!--\s*id:(\w+)\s*-->/)?.[1] ?? null;
  const deps = (line.match(/<!--\s*depois:([\w,]+)\s*-->/)?.[1] ?? '').split(',').filter(Boolean);
  return {
    id: afazer ?? proprio, afazer, deps,
    paralelo: /<!--\s*paralelo\s*-->/.test(line),
    pausada: /<!--\s*pausada\s*-->/.test(line),
    cancelar: /<!--\s*cancelar\s*-->/.test(line),
  };
}

/** Põe ou tira uma marca simples (<!-- nome -->) no fim da linha. */
function comMarca(line, nome, on) {
  let l = line.replace(new RegExp(`\\s*<!--\\s*${nome}\\s*-->`, 'g'), '').replace(/\s+$/, '');
  if (on) l += ` <!-- ${nome} -->`;
  return l;
}

// O rodar-fila.mjs grava em tarefas/.execucao.json as tarefas que ele está rodando agora (com o PID dele).
// Se o PID dele não está vivo, nada está rodando de verdade (ex.: tarefa interrompida pelo limite de uso).
async function lerExecucao() {
  const j = await readMeta(path.join(path.dirname(FILA_FILE), '.execucao.json'));
  if (!j || !Number.isInteger(j.pid) || !pidAlive(j.pid) || !Array.isArray(j.tarefas)) return { ativo: false, ids: new Set(), contas: new Map() };
  // conta (nome) em que cada tarefa está rodando, gravada pelo rodar-fila.mjs
  const contas = new Map(j.tarefas.filter((t) => t && t.id && typeof t.contaNome === 'string').map((t) => [t.id, t.contaNome]));
  return { ativo: true, pid: j.pid, ids: new Set(j.tarefas.map((t) => t && t.id).filter(Boolean)), contas };
}

/** Chave de uma linha da fila: "a:<id>" (afazer), "i:<id>" (id próprio) ou "l:<hash>" (escrita à mão, sem id). */
function lineKey(line) {
  const m = marcasDaLinha(line);
  if (m.afazer) return `a:${m.afazer}`;
  if (m.id) return `i:${m.id}`;
  return `l:${crypto.createHash('sha1').update(line.trim()).digest('hex').slice(0, 12)}`;
}

/** Troca (ou tira, se vazio) as marcas de dependência e paralelo de uma linha. */
function comMarcas(line, deps, paralelo) {
  let l = line.replace(/\s*<!--\s*depois:[\w,]*\s*-->/g, '').replace(/\s*<!--\s*paralelo\s*-->/g, '').replace(/\s+$/, '');
  if (deps.length) l += ` <!-- depois:${deps.join(',')} -->`;
  if (paralelo) l += ' <!-- paralelo -->';
  return l;
}

/** Garante um id na linha (afazer ou id próprio); devolve [linha, id]. */
function comId(line) {
  const m = marcasDaLinha(line);
  if (m.id) return [line, m.id];
  const id = crypto.randomBytes(4).toString('hex');
  return [`${line.replace(/\s+$/, '')} <!-- id:${id} -->`, id];
}

/**
 * Limite de uso da fila: os valores do config.json (relidos sempre, porque mudam pela engrenagem), se todas as contas
 * da fila já chegaram nele, e a última parada feita pelo rodar-fila.mjs (tarefas/.limite-uso.json).
 */
async function estadoLimiteUso(profiles) {
  const { h5, semana } = lerConfig().limiteUso;
  const contas = profiles.filter((p) => p.fila !== false && p.email);
  const motivos = contas.map((p) => motivoDoLimite(p.plan, { h5, semana })).filter(Boolean);
  const j = await readMeta(path.join(path.dirname(FILA_FILE), '.limite-uso.json'));
  const parada = j && typeof j.em === 'string' && typeof j.motivo === 'string' ? { em: j.em, motivo: j.motivo } : null;
  return { h5, semana, atingido: contas.length > 0 && motivos.length === contas.length, motivo: motivos[0] ?? null, parada };
}

async function loadFila() {
  if (!FILA_FILE) return null;
  let txt; try { txt = await fsp.readFile(FILA_FILE, 'utf8'); } catch { return null; }
  return { lines: txt.split(/\r?\n/), eol: txt.includes('\r\n') ? '\r\n' : '\n' };
}

async function saveFila(lines, eol) {
  const tmp = `${FILA_FILE}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, lines.join(eol), 'utf8');
  await fsp.rename(tmp, FILA_FILE);
}

/** Para cada linha, a situação da tarefa ('pendente' | 'rodando' | 'pronto' | 'bloqueada') ou null se não for tarefa. */
function secoesDe(lines) {
  const out = [];
  let st = null;
  for (const l of lines) {
    const h = l.match(/^##\s+(.*)$/);
    if (h) { const f = FILA_SECOES.find(([n]) => (h[1] ?? '').trim().startsWith(n)); st = f ? f[1] : null; out.push(null); continue; }
    out.push(st && FILA_ITEM.test(l) ? st : null);
  }
  return out;
}

/** Texto da tarefa para mostrar: sem "- [ ]", sem marcas escondidas e sem o link do relatório. */
function textoDaLinha(line) {
  return line
    .replace(/^\s*-\s+(\[[ x~]\]\s+)?/i, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s*[—–-]?\s*\[relat[^\]]*\]\([^)]*\)/i, '')
    .trim();
}

/**
 * Caminho do relatório linkado na linha (relatorios/xxx.md), ou null. O widget abre esse caminho com o programa
 * padrão do Windows, então só vale um .md que fique de fato dentro de tarefas/relatorios: um link como
 * relatorios/../../x.exe (escrito por um Claude enganado por conteúdo malicioso) executaria o arquivo ao clicar.
 */
export function relatorioDaLinha(line, filaFile = FILA_FILE) {
  if (!filaFile) return null;
  const m = line.match(/\]\((relatorios\/[^)\s]+)\)/);
  if (!m || !m[1]) return null;
  let rel = m[1];
  try { rel = decodeURIComponent(rel); } catch { return null; }
  const pasta = path.resolve(path.dirname(filaFile), 'relatorios');
  const arq = path.resolve(path.dirname(filaFile), rel);
  const dentro = arq.toLowerCase().startsWith(pasta.toLowerCase() + path.sep);
  return dentro && /\.md$/i.test(arq) ? arq : null;
}

/**
 * Lê a fila: situação e posição de cada tarefa, quantas há em cada seção e a lista completa. null se não existir.
 * Ordem de execução: o que está em "Em andamento" é retomado primeiro; depois "Pendentes" de cima para baixo.
 * `pos` é a posição dentro da seção (em "Pendentes", 1 = o próximo a rodar).
 */
async function readFila() {
  const f = await loadFila();
  if (!f) return null;
  const exec = await lerExecucao();
  const secs = secoesDe(f.lines);
  const byId = new Map();
  const counts = { pendente: 0, rodando: 0, pronto: 0, bloqueada: 0 };
  const entries = [];
  f.lines.forEach((line, i) => {
    const st = secs[i];
    if (!st) return;
    counts[st]++;
    const key = lineKey(line);
    const m = marcasDaLinha(line);
    if (m.afazer) byId.set(m.afazer, { st, pos: counts[st] });
    entries.push({
      key, st, pos: counts[st], texto: textoDaLinha(line), afazerId: m.afazer, id: m.id, deps: m.deps, paralelo: m.paralelo,
      relatorio: relatorioDaLinha(line),
      // executando = o Claude dela está rodando agora; pausada/cancelando = pedidos feitos pelo monitor
      executando: !!(m.id && exec.ids.has(m.id)), conta: (m.id && exec.contas.get(m.id)) || null, pausada: m.pausada, cancelando: m.cancelar,
    });
  });
  // dependências: texto e situação de cada uma; "aguardando" = alguma ainda não terminou
  // (terminou = está em "pronto" ou já saiu da fila, mesma regra do rodar-fila.mjs)
  for (const e of entries) {
    e.depsInfo = e.deps.map((d) => {
      const x = entries.find((y) => y.id === d);
      return { id: d, texto: x ? x.texto : '(já saiu da fila)', st: x ? x.st : 'saiu' };
    });
    e.aguardando = e.depsInfo.some((d) => d.st !== 'pronto' && d.st !== 'saiu');
  }
  return { byId, counts, entries, execucao: { ativa: exec.ativo, pid: exec.pid ?? null } };
}

/**
 * Pausa (on=true) ou retoma uma tarefa pendente ou em andamento. Se ela estiver rodando, o rodar-fila.mjs
 * vê a marca em até ~2 s e encerra o Claude dela; a linha fica onde está até ser retomada.
 */
async function setPausada(key, on) {
  const f = await loadFila();
  if (!f) return { error: FILA_AUSENTE };
  const secs = secoesDe(f.lines);
  const idx = f.lines.findIndex((l, i) => secs[i] && lineKey(l) === key);
  if (idx < 0) return { error: 'Tarefa não encontrada na fila.' };
  if (secs[idx] !== 'pendente' && secs[idx] !== 'rodando') return { error: 'Só dá para pausar tarefa esperando ou em andamento.' };
  const line = f.lines[idx] ?? '';
  if (marcasDaLinha(line).cancelar) return { error: 'Essa tarefa já está sendo cancelada.' };
  f.lines[idx] = comMarca(line, 'pausada', !!on);
  await saveFila(f.lines, f.eol);
  return { ok: true };
}

/**
 * Cancela uma tarefa pendente ou em andamento. Se o Claude dela estiver rodando, marca "cancelar" e o
 * rodar-fila.mjs para o processo e tira a linha; se não estiver, tira a linha na hora.
 * Devolve { ok, parando } (parando = o processo ainda vai ser encerrado) ou { error }.
 */
async function cancelarNaFila(key) {
  const f = await loadFila();
  if (!f) return { error: FILA_AUSENTE };
  const secs = secoesDe(f.lines);
  const idx = f.lines.findIndex((l, i) => secs[i] && lineKey(l) === key);
  if (idx < 0) return { error: 'Tarefa não encontrada na fila.' };
  if (secs[idx] !== 'pendente' && secs[idx] !== 'rodando') return { error: 'Essa tarefa já terminou. Use Tirar ou Concluir.' };
  const line = f.lines[idx] ?? '';
  const m = marcasDaLinha(line);
  const exec = await lerExecucao();
  if (m.id && exec.ids.has(m.id)) {
    f.lines[idx] = comMarca(line, 'cancelar', true);
    await saveFila(f.lines, f.eol);
    return { ok: true, parando: true };
  }
  f.lines.splice(idx, 1);
  await saveFila(f.lines, f.eol);
  return { ok: true, parando: false };
}

/**
 * Tira a tarefa da fila (qualquer seção, menos "Em andamento", que é a que está rodando agora).
 * Se a fila ou a linha não existirem, não há nada a fazer: devolve { ok }.
 */
async function removeFromFila(key) {
  const f = await loadFila();
  if (!f) return { ok: true };
  const secs = secoesDe(f.lines);
  const idx = f.lines.findIndex((l, i) => secs[i] && lineKey(l) === key);
  if (idx < 0) return { ok: true };
  if (secs[idx] === 'rodando') return { error: 'Essa tarefa está em andamento. Use Cancelar (ou Pausar).' };
  f.lines.splice(idx, 1);
  await saveFila(f.lines, f.eol);
  return { ok: true };
}

/** Liga/desliga "paralelo" numa tarefa que ainda não terminou. */
async function setParalelo(key, on) {
  const f = await loadFila();
  if (!f) return { error: FILA_AUSENTE };
  const secs = secoesDe(f.lines);
  const idx = f.lines.findIndex((l, i) => secs[i] && lineKey(l) === key);
  if (idx < 0) return { error: 'Tarefa não encontrada na fila.' };
  const line = f.lines[idx] ?? '';
  f.lines[idx] = comMarcas(line, marcasDaLinha(line).deps, !!on);
  await saveFila(f.lines, f.eol);
  return { ok: true };
}

/**
 * Liga/desliga "rodar depois de <alvo>" na tarefa `key`. Com `alvo` vazio e on=false, tira todas as dependências.
 * Recusa dependência de si mesma e ciclos (A depois de B e B depois de A).
 */
async function setDependencia(key, alvoKey, on) {
  const f = await loadFila();
  if (!f) return { error: FILA_AUSENTE };
  const secs = secoesDe(f.lines);
  const achar = (k) => f.lines.findIndex((l, i) => secs[i] && lineKey(l) === k);
  const idx = achar(key);
  if (idx < 0) return { error: 'Tarefa não encontrada na fila.' };
  const atual = marcasDaLinha(f.lines[idx] ?? '');
  if (!alvoKey) {
    if (on) return { error: 'Escolha de qual tarefa ela depende.' };
    f.lines[idx] = comMarcas(f.lines[idx] ?? '', [], atual.paralelo);
    await saveFila(f.lines, f.eol);
    return { ok: true };
  }
  const ai = achar(alvoKey);
  if (ai < 0) return { error: 'A outra tarefa não está mais na fila.' };
  if (ai === idx) return { error: 'Uma tarefa não pode depender dela mesma.' };
  const [linhaAlvo, alvoId] = comId(f.lines[ai] ?? '');
  f.lines[ai] = linhaAlvo;
  const [linhaEu, meuId] = comId(f.lines[idx] ?? '');
  let deps = marcasDaLinha(linhaEu).deps.filter((d) => d !== alvoId);
  if (on) {
    // ciclo: o alvo (direta ou indiretamente) já depende desta tarefa?
    const depsDe = new Map();
    f.lines.forEach((l, i) => { if (secs[i]) { const m = marcasDaLinha(l); if (m.id) depsDe.set(m.id, m.deps); } });
    const visto = new Set();
    const pilha = [alvoId];
    while (pilha.length) {
      const x = pilha.pop();
      if (x === undefined || visto.has(x)) continue;
      if (x === meuId) return { error: 'Isso criaria um ciclo: a outra tarefa já espera por esta.' };
      visto.add(x);
      pilha.push(...(depsDe.get(x) ?? []));
    }
    deps = [...deps, alvoId];
  }
  f.lines[idx] = comMarcas(linhaEu, deps, marcasDaLinha(linhaEu).paralelo);
  await saveFila(f.lines, f.eol);
  return { ok: true };
}

/** Sobe (-1) ou desce (+1) uma tarefa dentro de "Pendentes". Devolve { ok } ou { error }. */
async function moveInFila(key, dir) {
  const f = await loadFila();
  if (!f) return { error: FILA_AUSENTE };
  const secs = secoesDe(f.lines);
  const itens = [];
  f.lines.forEach((_, i) => { if (secs[i] === 'pendente') itens.push(i); });
  const k = itens.findIndex((i) => lineKey(f.lines[i] ?? '') === key);
  if (k < 0) return { error: 'Essa tarefa não está esperando na fila.' };
  const a = itens[k];
  const alvo = itens[k + dir];
  if (alvo === undefined) return { error: dir < 0 ? 'Já é a primeira da fila.' : 'Já é a última da fila.' };
  if (a === undefined) return { error: 'Essa tarefa não está esperando na fila.' };
  [f.lines[a], f.lines[alvo]] = [f.lines[alvo] ?? '', f.lines[a] ?? ''];
  await saveFila(f.lines, f.eol);
  return { ok: true };
}

/** Acrescenta o afazer no fim de "Pendentes" (escrita atômica). Devolve { ok } ou { error }. */
async function addToFila(id, texto) {
  if (!FILA_FILE) return { error: FILA_AUSENTE };
  let txt; try { txt = await fsp.readFile(FILA_FILE, 'utf8'); } catch { return { error: FILA_AUSENTE }; }
  if (txt.includes(filaTag(id))) return { error: 'Esse plano já está na fila.' };
  const eol = txt.includes('\r\n') ? '\r\n' : '\n';
  const lines = txt.split(/\r?\n/);
  const h = lines.findIndex((l) => /^##\s+Pendentes/.test(l));
  if (h < 0) return { error: 'A fila não tem a seção "Pendentes".' };
  let end = lines.findIndex((l, i) => i > h && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  let at = end;
  while (at > h + 1 && (lines[at - 1] ?? '').trim() === '') at--;
  const umaLinha = texto.replace(/\s*\n\s*/g, ' ').replace(/<!--|-->/g, '').trim();
  lines.splice(at, 0, `- [ ] ${umaLinha} ${filaTag(id)}`);
  if (at + 1 < lines.length && (lines[at + 1] ?? '').trim() !== '') lines.splice(at + 1, 0, '');
  const tmp = `${FILA_FILE}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, lines.join(eol), 'utf8');
  await fsp.rename(tmp, FILA_FILE);
  return { ok: true };
}

async function readBody(req, max = 64 * 1024) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > max) throw Object.assign(new Error('grande'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}

// ---------- Uso do plano (sessão 5h / semana) ----------

const USAGE_EVERY_MS = 120_000;
/** @type {Map<string, { plan: any, busy: boolean, email: string | null }>} perfil -> uso do plano e e-mail da conta */
const perfisState = new Map();
// plan = { at, source, session: {percent, resetsAt}, week: {percent, resetsAt} }
function perfilState(id) {
  let s = perfisState.get(id);
  if (!s) { s = { plan: null, busy: false, email: null }; perfisState.set(id, s); }
  return s;
}

/** Lê do .claude.json da conta o cache de uso que a própria CLI grava (pode estar desatualizado) e o e-mail logado. */
async function metaDoPerfil(pf) {
  const j = await readMeta(pf.metaFile);
  const c = j && j.cachedUsageUtilization;
  const email = j && j.oauthAccount && typeof j.oauthAccount.emailAddress === 'string' ? j.oauthAccount.emailAddress : null;
  return { email, cachePlan: c ? toPlan(c.utilization, new Date(c.fetchedAtMs || 0).toISOString(), 'cache') : null };
}

async function refreshPlanPerfil(pf) {
  const ps = perfilState(pf.id);
  if (ps.busy) return;
  ps.busy = true;
  try {
    await corrigirContaAposTroca(pf).catch((e) => console.warn(`Troca de contas (${pf.nome}):`, e.message));
    const meta = await metaDoPerfil(pf);
    ps.email = meta.email;
    try {
      const { probeUsage } = await import('./usage-probe.mjs');
      const r = await probeUsage({ configDir: pf.isDefault ? null : pf.dir });
      ps.plan = toPlan(r && r.rate_limits, new Date().toISOString(), 'live') || ps.plan;
    } catch (e) {
      console.warn(`Uso do plano (${pf.nome}): consulta à CLI falhou, usando cache.`, e.message);
      const c = meta.cachePlan;
      if (c && (!ps.plan || c.at > ps.plan.at)) ps.plan = c;
    }
  } finally {
    ps.busy = false;
  }
}

// ---------- Criar, renomear, tirar e entrar numa conta (botão + e menu das siglas no widget) ----------
// Conta nova = pasta ~/.claude-contaN + linha no perfis.json. O login é feito numa janela de terminal
// aberta com CLAUDE_CONFIG_DIR apontando para a pasta (o Claude pede o login na primeira vez).
// Tirar da lista não apaga a pasta: login e chats ficam guardados (e voltam se a conta for criada de novo).

const MAX_PERFIS = 8;
const CLAUDE_EXE = process.env.CLAUDE_EXE || path.join(os.homedir(), '.local', 'bin', 'claude.exe');
const projetoDir = () => CONFIG.projeto ?? os.homedir(); // pasta onde a janela de login abre

/** Contas gravadas; sem arquivo ou com a lista vazia, a conta inicial (a que o monitor já mostra). */
async function lerPerfisArquivo() {
  let txt;
  try { txt = await fsp.readFile(PERFIS_FILE, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return [contaInicial()]; throw e; }
  const j = parsePerfis(txt);
  return j && Array.isArray(j.perfis) && j.perfis.length ? j.perfis : [contaInicial()];
}

async function gravarPerfisArquivo(lista) {
  try { await fsp.copyFile(PERFIS_FILE, `${PERFIS_FILE}.bak`); } catch { /* primeira gravação: sem backup */ }
  const tmp = `${PERFIS_FILE}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify({ perfis: lista }, null, 2)}\n`, 'utf8');
  await fsp.rename(tmp, PERFIS_FILE);
}

/** Nome digitado: sem caracteres de controle, espaços juntados, até 24 caracteres. */
function limparNome(s) {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f"<>|%^&]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
}

/** Sigla da conta: "Conta 3" -> "C3", "Conta Trabalho" -> "CT", "Pessoal" -> "PE". */
function siglaDe(nome) {
  const w = nome.split(' ').filter(Boolean);
  if (w.length >= 2) return w.slice(0, 2).map((x) => (/^\d+$/.test(x) ? x : x.charAt(0))).join('').toUpperCase().slice(0, 4);
  return (w[0] || '?').slice(0, 2).toUpperCase();
}

/** Liga a memória do projeto da conta nova à da conta principal (junction), como na conta 2. */
async function ligarMemoria(dir) {
  const base = path.join(DEFAULT_DIR, 'projects');
  const alvo = projetoDir().replace(/[^A-Za-z0-9]/g, '-').toLowerCase();
  let nomes = [];
  try { nomes = await fsp.readdir(base); } catch { return 'sem projetos na conta principal'; }
  const achada = nomes.find((n) => n.toLowerCase() === alvo);
  if (!achada) return 'projeto não encontrado na conta principal';
  const origem = path.join(base, achada, 'memory');
  try { await fsp.stat(origem); } catch { return 'conta principal sem memória'; }
  const destino = path.join(dir, 'projects', achada);
  await fsp.mkdir(destino, { recursive: true });
  const link = path.join(destino, 'memory');
  try { await fsp.lstat(link); return 'já existia'; } catch { /* cria abaixo */ }
  await fsp.symlink(origem, link, 'junction');
  return 'ligada';
}

/** Abre uma janela de terminal com o Claude da conta (login na primeira vez). */
async function entrarNaConta(id) {
  const pf = (await loadPerfis()).find((p) => p.id === id);
  if (!pf) return { error: 'Conta não encontrada.' };
  if (/["%^&|<>]/.test(pf.dir)) return { error: 'O caminho da pasta desta conta tem caracteres que o terminal não aceita.' };
  const nome = pf.nome.replace(/["%^&|<>]/g, '');
  let exe = 'claude';
  try { await fsp.stat(CLAUDE_EXE); exe = `"${CLAUDE_EXE}"`; } catch { /* usa o do PATH */ }
  const arq = path.join(pf.dir, 'abrir-claude.cmd');
  const linhas = [
    '@echo off',
    'chcp 65001 >nul',
    `title Claude - ${nome}`,
    pf.isDefault ? 'set "CLAUDE_CONFIG_DIR="' : `set "CLAUDE_CONFIG_DIR=${pf.dir}"`,
    `cd /d "${projetoDir()}"`,
    `echo Conta: ${nome}`,
    'echo Na primeira vez o Claude pede o login: entre com a conta desta assinatura.',
    'echo Depois do login pode usar aqui mesmo ou fechar a janela; o monitor ja passa a mostrar a conta.',
    'echo.',
    exe,
  ];
  await fsp.writeFile(arq, `${linhas.join('\r\n')}\r\n`, 'utf8');
  await new Promise((resolve, reject) => {
    const p = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"start "" "${arq}""`], {
      windowsVerbatimArguments: true, detached: true, stdio: 'ignore', windowsHide: true,
    });
    p.on('error', reject);
    p.on('spawn', () => { p.unref(); resolve(undefined); });
  });
  return { ok: true, msg: `Abri o Claude da ${pf.nome} num terminal.` };
}

async function criarPerfil(nomePedido) {
  const lista = await lerPerfisArquivo();
  if (lista.length >= MAX_PERFIS) return { error: `Já são ${MAX_PERFIS} contas. Tire uma antes de criar outra.` };
  let n = 2;
  const ocupado = (k) => lista.some((p) => p && (p.id === `conta${k}` || (typeof p.dir === 'string' && samePath(expandHome(p.dir), expandHome(`~/.claude-conta${k}`)))));
  while (ocupado(n)) n++;
  const nome = limparNome(nomePedido) || `Conta ${n}`;
  if (lista.some((p) => p && typeof p.nome === 'string' && p.nome.toLowerCase() === nome.toLowerCase())) return { error: `Já existe uma conta chamada "${nome}".` };
  const usadas = new Set(lista.map((p) => String(p && p.cor ? p.cor : '').toUpperCase()));
  const cor = PERFIL_CORES.find((c) => !usadas.has(c.toUpperCase())) || PERFIL_CORES[lista.length % PERFIL_CORES.length];
  const dirRel = `~/.claude-conta${n}`;
  const dir = expandHome(dirRel);
  let reaproveitada = false;
  try { await fsp.stat(path.join(dir, '.credentials.json')); reaproveitada = true; } catch { /* conta nova */ }
  await fsp.mkdir(dir, { recursive: true });
  // mesmas configurações gerais da conta principal (permissões, modelo, hooks)
  try { await fsp.stat(path.join(dir, 'settings.json')); } catch {
    try { await fsp.copyFile(path.join(DEFAULT_DIR, 'settings.json'), path.join(dir, 'settings.json')); } catch { /* principal sem settings.json */ }
  }
  try { await ligarMemoria(dir); } catch (e) { console.warn(`Memória da conta nova (${nome}):`, e.message); }
  const id = `conta${n}`;
  lista.push({ id, nome, sigla: siglaDe(nome), dir: dirRel, cor });
  await gravarPerfisArquivo(lista);
  if (reaproveitada) return { ok: true, id, msg: `${nome} criada com o login que já estava guardado em ${dirRel}.` };
  try { await entrarNaConta(id); } catch (e) {
    console.warn('Abrir o terminal da conta nova:', e.message);
    return { ok: true, id, msg: `${nome} criada, mas não consegui abrir o terminal. Clique com o botão direito na sigla > Entrar.` };
  }
  return { ok: true, id, msg: `${nome} criada. Faça o login na janela do terminal que abriu.` };
}

async function editarPerfil(id, mudar) {
  const lista = await lerPerfisArquivo();
  const p = lista.find((x) => x && x.id === id);
  if (!p) return { error: 'Conta não encontrada.' };
  if (mudar.nome !== undefined) {
    const nome = limparNome(mudar.nome);
    if (!nome) return { error: 'Digite um nome.' };
    if (lista.some((x) => x !== p && x && typeof x.nome === 'string' && x.nome.toLowerCase() === nome.toLowerCase())) return { error: `Já existe uma conta chamada "${nome}".` };
    p.nome = nome;
    p.sigla = siglaDe(nome);
  }
  if (mudar.fila !== undefined) {
    if (mudar.fila) delete p.fila; else p.fila = false;
  }
  await gravarPerfisArquivo(lista);
  const msg = mudar.fila === undefined ? `Conta renomeada para ${p.nome}.`
    : mudar.fila ? `${p.nome} volta a ser usada pela fila automática.` : `${p.nome} não será mais usada pela fila automática.`;
  return { ok: true, msg };
}

async function removerPerfil(id) {
  const lista = await lerPerfisArquivo();
  const i = lista.findIndex((x) => x && x.id === id);
  if (i < 0) return { error: 'Conta não encontrada.' };
  if (i === 0) return { error: 'A conta principal (a primeira) não pode ser tirada.' };
  const [p] = lista.splice(i, 1);
  await gravarPerfisArquivo(lista);
  return { ok: true, msg: `${p.nome} saiu da lista. A pasta ${p.dir} (login e chats) ficou guardada.` };
}

async function opPerfil(body) {
  const op = body && typeof body.op === 'string' ? body.op : '';
  const id = body && typeof body.perfil === 'string' ? body.perfil : '';
  switch (op) {
    case 'criar': return criarPerfil(body.nome);
    case 'entrar': return entrarNaConta(id);
    case 'renomear': return editarPerfil(id, { nome: body.nome });
    case 'fila': return editarPerfil(id, { fila: body.on !== false });
    case 'remover': return removerPerfil(id);
    default: return { error: 'Operação desconhecida.' };
  }
}

// ---------- Trocar contas (troca os logins entre a pasta principal e outra) ----------
// Troca claudeAiOauth (.credentials.json) e oauthAccount/cache de uso (.claude.json) entre as duas pastas.
// Backup de cada arquivo em <arquivo>.bak-troca. Um processo do Claude que ficou aberto pode regravar
// o oauthAccount antigo no .claude.json: durante 30 min o servidor corrige isso (TROCA_ESPERADA).
const TROCA_FIX_MS = 30 * 60_000;
/** @type {Map<string, { oauthAccount: any, ate: number }>} metaFile -> conta que deveria estar ali */
const TROCA_ESPERADA = new Map();
let trocaBusy = false;

async function gravarJsonAtomico(file, obj, mode) {
  const tmp = `${file}.${process.pid}.troca.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(obj, null, 2), mode ? { encoding: 'utf8', mode } : 'utf8');
  await fsp.rename(tmp, file);
}

async function corrigirContaAposTroca(pf) {
  const esp = TROCA_ESPERADA.get(pf.metaFile);
  if (!esp) return;
  if (Date.now() > esp.ate) { TROCA_ESPERADA.delete(pf.metaFile); return; }
  const j = await readMeta(pf.metaFile);
  if (!j || (j.oauthAccount && j.oauthAccount.accountUuid === esp.oauthAccount.accountUuid)) return;
  j.oauthAccount = esp.oauthAccount;
  await gravarJsonAtomico(pf.metaFile, j);
  console.log(`Troca de contas: ${pf.nome} tinha voltado para a conta antiga no .claude.json; corrigido.`);
}

async function trocarContas(alvoId) {
  if (trocaBusy) return { error: 'Já tem uma troca em andamento.' };
  trocaBusy = true;
  try {
    const perfis = await loadPerfis();
    if (perfis.length < 2) return { error: 'Só existe uma conta configurada (perfis.json).' };
    const a = perfis[0];
    const b = perfis.find((p) => p.id === alvoId && p.id !== a.id) || perfis[1];
    if (!b) return { error: 'Conta não encontrada.' };
    // chat trabalhando: o processo dele está usando o login agora e pode regravar o antigo
    const ocupados = (await readRegistry([a, b])).filter((r) => pidAlive(r.pid) && r.status === 'busy');
    if (ocupados.length) {
      const onde = [...new Set(ocupados.map((r) => (r.perfil === a.id ? a.nome : b.nome)))].join(' e ');
      return { error: `Tem chat trabalhando na ${onde}. Espere terminar e tente de novo.` };
    }
    const credA = path.join(a.dir, '.credentials.json');
    const credB = path.join(b.dir, '.credentials.json');
    const [ca, cb, ma, mb] = await Promise.all([readMeta(credA), readMeta(credB), readMeta(a.metaFile), readMeta(b.metaFile)]);
    if (!ca || !ca.claudeAiOauth || !ma || !ma.oauthAccount) return { error: `A ${a.nome} não está logada.` };
    if (!cb || !cb.claudeAiOauth || !mb || !mb.oauthAccount) return { error: `A ${b.nome} não está logada.` };
    if (ma.oauthAccount.accountUuid === mb.oauthAccount.accountUuid) return { error: 'As duas estão com a mesma conta: não há o que trocar.' };

    for (const f of [credA, credB, a.metaFile, b.metaFile]) await fsp.copyFile(f, `${f}.bak-troca`);
    [ca.claudeAiOauth, cb.claudeAiOauth] = [cb.claudeAiOauth, ca.claudeAiOauth];
    [ma.oauthAccount, mb.oauthAccount] = [mb.oauthAccount, ma.oauthAccount];
    [ma.cachedUsageUtilization, mb.cachedUsageUtilization] = [mb.cachedUsageUtilization, ma.cachedUsageUtilization];
    for (const m of [ma, mb]) if (m.cachedUsageUtilization === undefined) delete m.cachedUsageUtilization;
    await gravarJsonAtomico(credA, ca, 0o600);
    await gravarJsonAtomico(credB, cb, 0o600);
    await gravarJsonAtomico(a.metaFile, ma);
    await gravarJsonAtomico(b.metaFile, mb);

    const ate = Date.now() + TROCA_FIX_MS;
    TROCA_ESPERADA.set(a.metaFile, { oauthAccount: ma.oauthAccount, ate });
    TROCA_ESPERADA.set(b.metaFile, { oauthAccount: mb.oauthAccount, ate });
    // o uso do plano acompanha a conta: troca já, e a próxima leitura confirma
    const sa = perfilState(a.id), sb = perfilState(b.id);
    [sa.plan, sb.plan] = [sb.plan, sa.plan];
    [sa.email, sb.email] = [ma.oauthAccount.emailAddress || null, mb.oauthAccount.emailAddress || null];
    refreshPlans().catch(() => { /* a próxima rodada tenta de novo */ });
    return {
      ok: true,
      msg: `${a.nome}: ${sa.email || '?'} · ${b.nome}: ${sb.email || '?'}. Recarregue as duas janelas do VS Code (Ctrl+Shift+P, "Recarregar a Janela").`,
    };
  } catch (e) {
    console.error('Troca de contas falhou:', e);
    return { error: 'Não consegui trocar as contas. Os backups estão em .bak-troca ao lado de cada arquivo.' };
  } finally {
    trocaBusy = false;
  }
}

async function refreshPlans() {
  const perfis = await loadPerfis();
  await Promise.all(perfis.map((pf) => refreshPlanPerfil(pf).catch((e) => console.warn(`Uso do plano (${pf.nome}):`, e.message))));
}
refreshPlans();
setInterval(refreshPlans, USAGE_EVERY_MS).unref();

// ---------- Chats abertos agora (para o widget) ----------

const CLOSED_KEEP_MS = 20 * 60_000; // chats fechados ficam cinza por 20 min e depois somem
/** @type {Map<string, { reg: any, closedAt: number | null }>} sessionId -> último registro visto (reg.perfil = id da conta) */
const known = new Map();

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

async function readRegistry(perfis) {
  const out = [];
  for (const pf of perfis) {
    for (const f of await listDirSafe(pf.sessionsDir)) {
      // só os .json de cada processo (nunca os .key)
      if (!f.isFile() || !/^\d+\.json$/.test(f.name)) continue;
      const reg = await readMeta(path.join(pf.sessionsDir, f.name));
      if (reg && reg.sessionId) out.push({ ...reg, perfil: pf.id });
    }
  }
  return out;
}

const COLOR_ORDER = { yellow: 0, blue: 1, green: 2, gray: 3 };

const fmtUsd = (v) => 'US$ ' + (v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function fmtTok(n) {
  n = n || 0;
  if (n >= 1e6) return (n / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + 'M';
  if (n >= 1e3) return Math.round(n / 1e3) + 'k';
  return String(n);
}
const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '--:--');

/** Texto do "passar o mouse" de cada chat no widget. */
function chatInfo(it, s, pct, winTotal, conta) {
  const L = [it.title, `${it.label} · ${it.project}${s && s.gitBranch && s.gitBranch !== 'HEAD' ? ' · ' + s.gitBranch : ''}`];
  if (conta) L.push(`Conta: ${conta}`);
  L.push('');
  if (!s) return L.concat('Chat novo, ainda sem mensagens.').join('\n');
  const w = s.window;
  L.push(pct === null ? 'Janela de 5h: sem dados do plano ainda' : `Janela de 5h: ~${pct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% do limite`);
  L.push(w.subs.usd > 0.005
    ? `Custo na janela: ${fmtUsd(w.total.usd)} (chat ${fmtUsd(w.own.usd)} + subagentes ${fmtUsd(w.subs.usd)})`
    : `Custo na janela: ${fmtUsd(w.total.usd)}`);
  L.push(`Tokens na janela: ${fmtTok(w.total.out)} saída · ${fmtTok(w.total.inp)} entrada · ${fmtTok(w.total.cr)} cache lido · ${fmtTok(w.total.cw)} cache escrito`);
  L.push(`Custo total do chat: ${fmtUsd(w.total.allUsd)}`);
  L.push('');
  L.push(`Modelo: ${prettyModel(s.model) || '?'} · contexto atual: ${fmtTok(s.context)} tokens`);
  L.push(`Começou ${hhmm(s.firstTs)} · ${s.userPrompts} mensagens suas · ${s.toolCalls} ferramentas`);
  if (s.subagents.length) {
    const subs = s.subagents.slice(0, 4).map((a) => `${a.agentType} (${a.status.code === 'working' ? 'trabalhando' : a.status.code === 'done' ? 'terminou' : a.status.label.toLowerCase()})`);
    L.push(`Subagentes: ${subs.join(', ')}${s.subagents.length > 4 ? ` e mais ${s.subagents.length - 4}` : ''}`);
  }
  if (s.pending && s.pending.length) L.push(`Esperando: ${short(s.pending[s.pending.length - 1], 120)}`);
  if (s.lastAssistantText) { L.push(''); L.push(`Última resposta: ${short(s.lastAssistantText, 240)}`); }
  L.push('');
  L.push(`% estimado: o uso da janela (${fmtUsd(winTotal)} no total) dividido pelo custo de cada chat.`);
  return L.join('\n');
}

function prettyModel(m) {
  const r = /claude-(\w+)-(\d+)(?:-(\d+))?/.exec(m || '');
  if (!r) return m || '';
  return `${r[1][0].toUpperCase()}${r[1].slice(1)} ${r[2]}${r[3] ? '.' + r[3] : ''}`;
}

async function live() {
  const now = Date.now();
  const data = await scan();
  const byId = new Map();
  for (const p of data.projects) for (const s of p.sessions) byId.set(s.id, s);
  const profById = new Map(data.profiles.map((p) => [p.id, p]));
  const multi = data.profiles.length > 1;

  const regs = await readRegistry(await loadPerfis());
  const aliveIds = new Set();
  for (const reg of regs) {
    const alive = pidAlive(reg.pid);
    const k = known.get(reg.sessionId);
    if (alive) {
      aliveIds.add(reg.sessionId);
      known.set(reg.sessionId, { reg, closedAt: null });
    } else if (!k || k.closedAt === null) {
      known.set(reg.sessionId, { reg, closedAt: k ? now : (reg.updatedAt || now) });
    }
  }
  for (const [id, k] of known) {
    if (!aliveIds.has(id) && k.closedAt === null) k.closedAt = now; // registro sumiu: fechou
    if (k.closedAt !== null && now - k.closedAt > CLOSED_KEEP_MS) known.delete(id);
  }

  const items = [];
  for (const [id, { reg, closedAt }] of known) {
    const s = byId.get(id);
    const code = s ? s.status.code : 'idle';
    let color, label;
    if (closedAt !== null) { color = 'gray'; label = 'Fechado'; }
    else if (code === 'input') { color = 'yellow'; label = 'Precisa da sua resposta'; }
    else if (code === 'error') { color = 'yellow'; label = 'Deu erro'; }
    else if (code === 'stalled') { color = 'yellow'; label = 'Precisa de você (permissão?)'; }
    else if (code === 'working' || reg.status === 'busy') { color = 'blue'; label = s && s.status.label !== 'Trabalhando' ? s.status.label : 'Trabalhando'; }
    else if (!s || !s.lastTs) { color = 'green'; label = 'Novo chat'; }
    else { color = 'green'; label = 'Terminou'; }
    const workingSubs = s ? s.subagents.filter((a) => a.status.code === 'working').length : 0;
    const pf = profById.get(reg.perfil);
    items.push({
      id,
      profile: pf ? pf.id : null,
      profileName: pf ? pf.nome : null,
      profileColor: pf ? pf.cor : null,
      title: s ? s.title : 'Novo chat',
      project: projectName('', reg.cwd || (s && s.cwd)),
      color, label,
      detail: s && s.lastAssistantText ? short(s.lastAssistantText, 140) : '',
      since: closedAt !== null ? new Date(closedAt).toISOString() : (s ? s.lastActivity : new Date(reg.startedAt || now).toISOString()),
      workingSubs,
      url: reg.bridgeSessionId ? `https://claude.ai/code/${reg.bridgeSessionId}` : null,
      name: reg.name || null,
    });
  }
  // % da janela de 5h que cada chat gastou (proporcional ao custo dele dentro da janela da conta dele)
  for (const it of items) {
    const s = byId.get(it.id);
    const pf = profById.get(it.profile || '') || data.profiles[0];
    const winTotal = pf ? pf.window.totalUsd : 0;
    const sessPct = pf && pf.plan && pf.plan.session ? pf.plan.session.percent : null;
    const usd = s && s.window ? s.window.total.usd : 0;
    const pct = sessPct !== null && winTotal > 0 ? (sessPct * usd) / winTotal : null;
    it.pct5h = pct === null ? null : Math.round(pct * 10) / 10;
    it.info = chatInfo(it, s, pct, winTotal, multi && pf ? `${pf.nome}${pf.email ? ' (' + pf.email + ')' : ''}` : null);
  }

  items.sort((a, b) => (COLOR_ORDER[a.color] - COLOR_ORDER[b.color]) || (b.since > a.since ? 1 : -1));
  const counts = { yellow: 0, blue: 0, green: 0, gray: 0 };
  for (const i of items) counts[i.color]++;

  // agente atual: quem mexeu por último entre os chats que estão trabalhando
  const agents = [];
  for (const it of items) {
    if (it.color !== 'blue') continue;
    const s = byId.get(it.id);
    if (!s) continue;
    for (const a of s.subagents) {
      if (a.status.code === 'working') agents.push({ agent: a.agentType, task: a.title, model: a.model, chat: it.title, at: a.mtime });
    }
    if (s.status.code === 'working' || !s.subagents.some((a) => a.status.code === 'working')) {
      agents.push({ agent: 'principal', task: it.title, model: s.model, chat: it.title, at: s.mtime });
    }
  }
  agents.sort((a, b) => (b.at > a.at ? 1 : -1));
  const current = agents[0] ? { ...agents[0], model: prettyModel(agents[0].model), others: agents.length - 1 } : null;
  // afazeres: liga cada plano enviado para um chat ao chat que nasceu com aquele texto
  const todos = await readTodos();
  const filaLida = await readFila();
  const fila = filaLida ? { file: FILA_FILE, tarefaAgendada: CONFIG.tarefaAgendada, counts: filaLida.counts, entries: filaLida.entries, execucao: filaLida.execucao, limiteUso: await estadoLimiteUso(data.profiles) } : null;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  for (const t of todos.temas) {
    for (const it of t.itens) {
      const naFila = filaLida ? filaLida.byId.get(it.id) : undefined;
      it.fila = naFila ? naFila.st : null;
      it.filaPos = naFila && naFila.st === 'pendente' ? naFila.pos : null;
      it.chat = null;
      if (!it.chatEm) continue;
      const after = Date.parse(it.chatEm) - 120_000;
      const want = norm(it.texto);
      const match = items
        .map((i) => ({ i, s: byId.get(i.id) }))
        .filter(({ s }) => s && s.firstPrompt && s.firstTs && Date.parse(s.firstTs) >= after && norm(s.firstPrompt).includes(want))
        .sort((a, b) => (a.s.firstTs > b.s.firstTs ? 1 : -1))[0];
      if (match) it.chat = { id: match.i.id, color: match.i.color, label: match.i.label };
    }
  }
  // profiles: uso do plano de cada conta; plan: o da primeira (compatibilidade com quem só conhece uma conta)
  const profiles = data.profiles.map(({ id, nome, sigla, cor, email, plan, spend, fila, isDefault }) => ({ id, nome, sigla, cor, email, plan, spend, fila, isDefault }));
  const plan = data.profiles[0] ? data.profiles[0].plan : null;
  return { now: new Date(now).toISOString(), counts, items, spend: data.spend, current, plan, profiles, todos, fila };
}

async function sessionDetail(projectDir, sessionId, agentId, perfilId) {
  if (!/^[\w.-]+$/.test(projectDir) || !/^[\w-]+$/.test(sessionId) || (agentId && !/^[\w-]+$/.test(agentId))) return null;
  const perfis = await loadPerfis();
  const pf = perfis.find((p) => p.id === perfilId) || perfis[0];
  if (!pf) return null;
  const root = pf.projectsDir;
  const file = agentId
    ? path.join(root, projectDir, sessionId, 'subagents', `${agentId}.jsonl`)
    : path.join(root, projectDir, `${sessionId}.jsonl`);
  if (!path.resolve(file).startsWith(path.resolve(root))) return null;
  let stat; try { stat = await fsp.stat(file); } catch { return null; }
  const st = await refreshFile(file, stat);
  return { ...publicSession(st, Date.now()), events: st.events };
}

// ---------- HTTP ----------

const INDEX = path.join(HERE, 'index.html');

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://x');
    const ra = req.socket.remoteAddress || '';
    const loopback = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
    // contra DNS rebinding: só atende quem chama pelo nome local (e, no modo rede, pelo IP ou nome desta máquina).
    // Um site malicioso que aponta o domínio dele para 127.0.0.1 chega aqui com Host = domínio dele e é barrado.
    if (!hostPermitido(req.headers.host)) return send(res, 403, { error: 'Host não permitido' });
    if (TOKEN && !loopback && !tokenConfere(url.searchParams.get('k'))) return send(res, 401, 'Token inválido. Use a URL completa exibida no terminal.', 'text/plain; charset=utf-8');
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return send(res, 200, await fsp.readFile(INDEX), 'text/html; charset=utf-8');
    }
    if (url.pathname === '/api/sessions') return send(res, 200, await scan());
    if (url.pathname === '/api/live') return send(res, 200, await live());
    if (url.pathname === '/api/todos' && req.method === 'POST') {
      // Só aceita chamada local com JSON + cabeçalho próprio: um site aberto no navegador não consegue
      // mandar isso sem preflight de CORS (que este servidor não libera), então não cria afazeres por trás.
      if (!loopback || req.headers['x-chat-monitor'] !== '1' || !String(req.headers['content-type'] || '').startsWith('application/json')) {
        return send(res, 403, { error: 'Proibido' });
      }
      let op; try { op = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: 'JSON inválido' }); }
      const r = await applyTodoOp(op);
      return send(res, r.error ? 400 : 200, r);
    }
    if (url.pathname === '/api/contas/trocar' && req.method === 'POST') {
      // mesma proteção dos afazeres: só local, JSON e cabeçalho próprio (um site não manda isso sem preflight)
      if (!loopback || req.headers['x-chat-monitor'] !== '1' || !String(req.headers['content-type'] || '').startsWith('application/json')) {
        return send(res, 403, { error: 'Proibido' });
      }
      let body; try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return send(res, 400, { error: 'JSON inválido' }); }
      const r = await trocarContas(body && typeof body.perfil === 'string' ? body.perfil : '');
      return send(res, r.error ? 409 : 200, r);
    }
    if (url.pathname === '/api/perfis' && req.method === 'POST') {
      // mesma proteção dos afazeres: só local, JSON e cabeçalho próprio (um site não manda isso sem preflight)
      if (!loopback || req.headers['x-chat-monitor'] !== '1' || !String(req.headers['content-type'] || '').startsWith('application/json')) {
        return send(res, 403, { error: 'Proibido' });
      }
      let body; try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return send(res, 400, { error: 'JSON inválido' }); }
      let r;
      try { r = await opPerfil(body); } catch (e) {
        console.error('Contas:', e);
        r = { error: 'Não consegui alterar as contas (perfis.json). Veja o console do servidor.' };
      }
      return send(res, r.error ? 400 : 200, r);
    }
    if (url.pathname === '/api/session') {
      const d = await sessionDetail(url.searchParams.get('p') || '', url.searchParams.get('s') || '', url.searchParams.get('a') || '', url.searchParams.get('f') || '');
      return d ? send(res, 200, d) : send(res, 404, { error: 'Sessão não encontrada' });
    }
    send(res, 404, { error: 'Não encontrado' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'Erro interno ao ler os chats' });
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.log(`Porta ${PORT} já em uso — o painel provavelmente já está rodando: http://localhost:${PORT}`);
    process.exit(0);
  }
  throw e;
});

server.listen(PORT, LAN ? '0.0.0.0' : '127.0.0.1', () => {
  const q = TOKEN ? `/?k=${TOKEN}` : '/';
  console.log(`Painel de chats do Claude Code`);
  loadPerfis().then((ps) => { for (const p of ps) console.log(`  Lendo: ${p.nome} -> ${p.projectsDir} (últimos ${DAYS} dias)`); });
  console.log(`  Local: http://localhost:${PORT}${q}`);
  if (LAN) {
    for (const ifs of Object.values(os.networkInterfaces())) {
      for (const i of ifs || []) if (i.family === 'IPv4' && !i.internal) console.log(`  Rede:  http://${i.address}:${PORT}${q}`);
    }
  }
});
