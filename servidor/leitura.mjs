// Leitura incremental dos JSONL de cada conta (cache de estado por arquivo).
// Parte do servidor do MonitorIA (ver server.mjs).

import fsp from 'node:fs/promises';
import path from 'node:path';
import { loadPerfis, ACTIVE_MS, BG_MAX_MS, MAX_EVENTS } from './perfis.mjs';
import { costOf, localDay, winStats, addStats, emptyStats } from './custo.mjs';
import { perfilState } from './uso.mjs';
import { DAYS } from './base.mjs';

// ---------- Leitura incremental dos JSONL ----------

/** @type {Map<string, any>} caminho -> estado parseado */
export const cache = new Map();

export function newState(file) {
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

export function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n');
}

export function short(s, n = 300) {
  if (!s) return '';
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function toolSummary(name, input) {
  if (!input || typeof input !== 'object') return name;
  const pick =
    input.description || input.command || input.file_path || input.pattern || input.prompt ||
    input.url || input.query || input.skill || input.subagent_type || input.message || '';
  return `${name}${pick ? ': ' + short(pick, 140) : ''}`;
}

export function isNoiseUserText(t) {
  return /^<(command-|local-command|system-reminder|ide_|task-notification)/.test(t.trim());
}

export function pushEvent(st, ev) {
  st.events.push(ev);
  if (st.events.length > MAX_EVENTS) st.events.splice(0, st.events.length - MAX_EVENTS);
}

export function processLine(st, line) {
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

export async function refreshFile(file, stat) {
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
export function trackBackgroundLaunch(st, o, c, p, ts) {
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
export const FERRAMENTAS_DE_PARAR = new Set(['TaskStop', 'KillShell', 'KillBash']);

/** Id da tarefa que esta chamada para (task_id; shell_id no formato antigo), ou null. */
export function idDaTarefaParada(name, input) {
  if (!FERRAMENTAS_DE_PARAR.has(name) || !input || typeof input !== 'object') return null;
  const id = typeof input.task_id === 'string' && input.task_id.trim() ? input.task_id : input.shell_id;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

/** Parada bem-sucedida (TaskStop/KillShell): tira a tarefa das pendências. Parada com erro não muda nada. */
export function trackBackgroundStop(st, o, c, p) {
  if (c.is_error || !p || !FERRAMENTAS_DE_PARAR.has(p.name)) return;
  const r = o.toolUseResult && typeof o.toolUseResult === 'object' ? o.toolUseResult : null;
  const id = (r && typeof r.task_id === 'string' && r.task_id) || p.stopTaskId;
  if (id) st.bgTasks.delete(id.trim());
}

export function pendingBackground(st, now) {
  return [...st.bgTasks.values()].filter((b) => now - b.t < BG_MAX_MS);
}

export function backgroundLabel(bg) {
  const ag = bg.filter((b) => b.kind === 'agent').length, cmd = bg.length - ag;
  const parts = [];
  if (ag) parts.push(ag === 1 ? '1 agente' : `${ag} agentes`);
  if (cmd) parts.push(cmd === 1 ? '1 comando' : `${cmd} comandos`);
  return `Em segundo plano: ${parts.join(' e ')}`;
}

export function statusOf(st, now) {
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

export function projectName(dirName, cwd) {
  if (cwd) return path.basename(cwd.replace(/[\\/]+$/, '')) || cwd;
  return dirName;
}

export async function listDirSafe(p) {
  try { return await fsp.readdir(p, { withFileTypes: true }); } catch { return []; }
}

export async function readMeta(file) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return null; }
}

export function publicSession(st, now, extra = {}) {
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

export async function scan() {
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
      id: pf.id, nome: pf.nome, sigla: pf.sigla, cor: pf.cor, email: ps.email, fila: pf.fila, memoria: pf.memoria, isDefault: pf.isDefault,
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
export async function scanPerfil(pf, now, since, today) {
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
