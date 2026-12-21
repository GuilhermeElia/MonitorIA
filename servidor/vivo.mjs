// Chats abertos agora (para o widget).
// Parte do servidor do MonitorIA (ver server.mjs).

import fsp from 'node:fs/promises';
import path from 'node:path';
import { loadPerfis } from './perfis.mjs';
import { cache, short, refreshFile, projectName, listDirSafe, readMeta, publicSession, scan } from './leitura.mjs';
import { readTodos } from './afazeres.mjs';
import { CONFIG, FILA_FILE, estadoLimiteUso, readFila } from './fila.mjs';
import { MEM_STATUS } from './memoria.mjs';
import { ID_SERVIDOR } from './base.mjs';

// ---------- Chats abertos agora (para o widget) ----------

export const CLOSED_KEEP_MS = 20 * 60_000; // chats fechados ficam cinza por 20 min e depois somem
/** @type {Map<string, { reg: any, closedAt: number | null }>} sessionId -> último registro visto (reg.perfil = id da conta) */
export const known = new Map();

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

export async function readRegistry(perfis) {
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

export const COLOR_ORDER = { yellow: 0, blue: 1, green: 2, gray: 3 };

export const fmtUsd = (v) => 'US$ ' + (v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function fmtTok(n) {
  n = n || 0;
  if (n >= 1e6) return (n / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + 'M';
  if (n >= 1e3) return Math.round(n / 1e3) + 'k';
  return String(n);
}
export const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '--:--');

/** Texto do "passar o mouse" de cada chat no widget. */
export function chatInfo(it, s, pct, winTotal, conta) {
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

export function prettyModel(m) {
  const r = /claude-(\w+)-(\d+)(?:-(\d+))?/.exec(m || '');
  if (!r) return m || '';
  return `${r[1][0].toUpperCase()}${r[1].slice(1)} ${r[2]}${r[3] ? '.' + r[3] : ''}`;
}

export async function live() {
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
  const profiles = data.profiles.map(({ id, nome, sigla, cor, email, plan, spend, fila, memoria, isDefault }) => ({ id, nome, sigla, cor, email, plan, spend, fila, memoria, isDefault }));
  const plan = data.profiles[0] ? data.profiles[0].plan : null;
  return { srv: ID_SERVIDOR, now: new Date(now).toISOString(), counts, items, spend: data.spend, current, plan, profiles, todos, fila, memoria: { ...MEM_STATUS } };
}

export async function sessionDetail(projectDir, sessionId, agentId, perfilId) {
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
