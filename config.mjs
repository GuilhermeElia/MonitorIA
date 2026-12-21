// Configuração local do MonitorIA: config.json ao lado deste arquivo (fora do git; modelo em config.example.json).
// Lida por server.mjs, fila/rodar-fila.mjs e fila/acompanhar-fila.mjs. O widget.ps1 lê o mesmo arquivo.
//
// {
//   "projeto": "~/MeuProjeto",                     pasta do projeto onde a fila roda (tarefas/fila.md fica nela)
//   "tarefaAgendada": "MeuProjeto - fila do Claude" nome da tarefa do Agendador do Windows (padrão: "<pasta> - fila do Claude")
//   "filaInicio": "05:20", "filaIntervaloMinutos": 60  horário da fila; lidos só pelo fila/agenda.ps1 (instalador e widget)
//   "filaLimite5h": 80, "filaLimiteSemana": 90     a fila para e desliga o automático ao chegar nessa % de uso (0 ou ausente = não para)
// }
//
// Variáveis de ambiente têm prioridade: MONITORIA_PROJETO, CHAT_MONITOR_FILA / FILA_FILE (arquivo da fila).
// MONITORIA_CONFIG troca o arquivo de configuração (usado nos testes).

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/** Pasta do MonitorIA (onde ficam este arquivo, o perfis.json e o afazeres.json). */
export const RAIZ_MONITOR = path.dirname(fileURLToPath(import.meta.url));

export const expandHome = (p, home = os.homedir()) => p.replace(/^~(?=$|[\\/])/, home);

/**
 * Lê a configuração. `projeto` é null quando nada foi configurado (a fila fica desligada no monitor).
 * @param {{ file?: string, env?: NodeJS.ProcessEnv, home?: string }} [opts]
 */
export function lerConfig({ env = process.env, file = env.MONITORIA_CONFIG || path.join(RAIZ_MONITOR, 'config.json'), home = os.homedir() } = {}) {
  /** @type {Record<string, unknown>} */
  let j = {};
  let erro = null;
  try {
    const lido = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (lido && typeof lido === 'object' && !Array.isArray(lido)) j = lido;
    else erro = 'config.json precisa ser um objeto JSON';
  } catch (e) {
    if (!(e && typeof e === 'object' && 'code' in e && e.code === 'ENOENT')) erro = `config.json inválido: ${e instanceof Error ? e.message : String(e)}`;
  }
  const texto = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const projetoBruto = texto(env.MONITORIA_PROJETO) ?? texto(j.projeto);
  const projeto = projetoBruto ? path.resolve(expandHome(projetoBruto, home)) : null;
  const filaEnv = texto(env.FILA_FILE) ?? texto(env.CHAT_MONITOR_FILA);
  const filaFile = filaEnv ? path.resolve(expandHome(filaEnv, home)) : projeto ? path.join(projeto, 'tarefas', 'fila.md') : null;
  const tarefaAgendada = texto(j.tarefaAgendada) ?? (projeto ? `${path.basename(projeto)} - fila do Claude` : 'Fila do Claude');
  const { limites: limiteUso, erro: erroLimite } = lerLimiteUso(j);
  return { projeto, filaFile, tarefaAgendada, limiteUso, erro: erro ?? erroLimite };
}

/**
 * Limites de uso da fila (em %): filaLimite5h e filaLimiteSemana, inteiros de 1 a 100. Ausente, null ou 0 = não
 * para. Valor inválido não vale e vem explicado em `erro`.
 * @returns {{ limites: { h5: number | null, semana: number | null }, erro: string | null }}
 */
export function lerLimiteUso(j) {
  const erros = [];
  const ler = (campo) => {
    const v = j ? j[campo] : null;
    if (v === undefined || v === null || v === 0) return null;
    if (Number.isInteger(v) && v >= 1 && v <= 100) return v;
    erros.push(`${campo} inválido no config.json: use um número inteiro de 1 a 100 (0 = não parar).`);
    return null;
  };
  const limites = { h5: ler('filaLimite5h'), semana: ler('filaLimiteSemana') };
  return { limites, erro: erros.length ? erros.join(' ') : null };
}

/** Uso do plano no formato do monitor, a partir do rate_limits da CLI (ou do cache dela). */
export function toPlan(rl, at, source) {
  if (!rl) return null;
  const pick = (w) => (w && typeof w.utilization === 'number' ? { percent: Math.round(w.utilization), resetsAt: w.resets_at || null } : null);
  const session = pick(rl.five_hour);
  const week = pick(rl.seven_day);
  return session || week ? { at, source, session, week } : null;
}

/**
 * Diz se o uso de uma conta chegou ao limite da fila: texto do motivo ("uso de 5 h em 82% (limite 80%)") ou null.
 * Uso cujo reset já passou não conta.
 */
export function motivoDoLimite(plan, limites, agoraMs = Date.now()) {
  if (!plan || !limites) return null;
  const chegou = (j, lim) => lim && j && typeof j.percent === 'number' && j.percent >= lim && !(Date.parse(j.resetsAt) <= agoraMs);
  if (chegou(plan.session, limites.h5)) return `uso de 5 h em ${plan.session.percent}% (limite ${limites.h5}%)`;
  if (chegou(plan.week, limites.semana)) return `uso da semana em ${plan.week.percent}% (limite ${limites.semana}%)`;
  return null;
}

/**
 * Instruções do modo automático: as do projeto (tarefas/prompt-fila.md) se existirem; senão, as genéricas
 * do MonitorIA (fila/prompt-fila.md).
 */
export function arquivoDoPromptDaFila(projeto) {
  if (projeto) {
    const proprio = path.join(projeto, 'tarefas', 'prompt-fila.md');
    if (fs.existsSync(proprio)) return proprio;
  }
  return path.join(RAIZ_MONITOR, 'fila', 'prompt-fila.md');
}

/**
 * Acha o executavel do Claude Code: CLAUDE_EXE, o instalador nativo (~/.local/bin), o que o `where` encontra no PATH
 * e o pacote do npm global. Devolve o caminho ou null. `existe` e `onde` existem para os testes.
 */
export function acharClaude({ env = process.env, home = os.homedir(), existe = fs.existsSync, onde = ondeNoPath } = {}) {
  const candidatos = [];
  if (env.CLAUDE_EXE) candidatos.push(env.CLAUDE_EXE);
  candidatos.push(path.join(home, '.local', 'bin', 'claude.exe'));
  for (const c of onde('claude')) {
    if (/\.exe$/i.test(c)) candidatos.push(c);
    else candidatos.push(path.join(path.dirname(c), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')); // atalho .cmd do npm
  }
  if (env.APPDATA) candidatos.push(path.join(env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'));
  return candidatos.find((c) => existe(c)) ?? null;
}

function ondeNoPath(nome) {
  try {
    const r = spawnSync('where', [nome], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    return r.status === 0 ? r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  } catch { return []; } // sem `where`: so os caminhos conhecidos
}
