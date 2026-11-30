#!/usr/bin/env node
// Acompanha AO VIVO o que a fila automática (claude -p) está fazendo, no terminal do VS Code.
// VS Code: Terminal > Executar Tarefa... > "Acompanhar fila automática"
// Manual:  node <MonitorIA>/fila/acompanhar-fila.mjs [--historico N] [--horas H]
// Projeto: config.json do MonitorIA (ver config.mjs); sem ele, a pasta atual.
//
// Como funciona: o `claude -p` só escreve tarefas/logs/*.log quando termina, mas grava cada passo
// na hora no histórico da sessão (~/.claude/projects/<pasta>/<sessao>.jsonl, e cada subagente em
// <sessao>/subagents/agent-*.jsonl + .meta.json com o tipo: dev, revisor, tester).
// Este script acha as sessões da fila (primeira mensagem começa com "Modo automático da fila")
// e mostra cada passo resumido numa linha. Também mostra as linhas novas do tarefas/logs/agendador.log.
// Só lê arquivos; não interfere na execução.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { lerConfig, RAIZ_MONITOR } from '../config.mjs';

const CONFIG = lerConfig();
const RAIZ = CONFIG.projeto ?? process.cwd();
const FILA = CONFIG.filaFile ?? path.join(RAIZ, 'tarefas', 'fila.md');
const AGENDADOR = path.join(path.dirname(FILA), 'logs', 'agendador.log');
const MARCA_FILA = 'Modo automático da fila de tarefas';

const arg = (nome, padrao) => {
  const i = process.argv.indexOf(nome);
  const v = i >= 0 ? Number(process.argv[i + 1]) : NaN;
  return Number.isFinite(v) ? v : padrao;
};
const HISTORICO = arg('--historico', 25); // passos antigos mostrados por arquivo ao abrir
const HORAS = arg('--horas', 8); // sessões modificadas nas últimas H horas
const INTERVALO_MS = 1000;

// ---------- cores (terminal do VS Code entende ANSI) ----------
const cor = (n) => (s) => `\x1b[${n}m${s}\x1b[0m`;
const dim = cor('2');
const ciano = cor('36');
const magenta = cor('35');
const amarelo = cor('33');
const vermelho = cor('31');
const verde = cor('32');
const negrito = cor('1');

/** Pasta de sessões do Claude deste projeto: o caminho com tudo que não é letra/número virando "-". */
export function pastaDeSessoes(raiz = RAIZ, home = os.homedir(), configDir = path.join(home, '.claude')) {
  const base = path.join(configDir, 'projects');
  const alvo = raiz.replace(/[^A-Za-z0-9]/g, '-').toLowerCase();
  try {
    const achada = fs.readdirSync(base).find((n) => n.toLowerCase() === alvo);
    if (achada) return path.join(base, achada);
  } catch { /* sem pasta de projetos */ }
  return path.join(base, raiz.replace(/[^A-Za-z0-9]/g, '-'));
}

const hora = (ts) => {
  const d = ts ? new Date(ts) : new Date();
  const ok = Number.isNaN(d.getTime()) ? new Date() : d;
  return ok.toLocaleTimeString('pt-BR', { hour12: false });
};

const umaLinha = (s, max) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

const relativo = (p) => {
  if (typeof p !== 'string') return '';
  const r = path.relative(RAIZ, p);
  return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : p;
};

/** Resumo de uma chamada de ferramenta: nome + o argumento que mais diz o que ela faz. */
export function resumoFerramenta(nome, input) {
  const i = input && typeof input === 'object' ? input : {};
  const s = (k) => (typeof i[k] === 'string' ? i[k] : '');
  switch (nome) {
    case 'Read': case 'Write': case 'Edit': case 'NotebookEdit':
      return `${nome} ${relativo(s('file_path') || s('notebook_path'))}`;
    case 'Bash': case 'PowerShell':
      return `${nome} ${umaLinha(s('description') || s('command'), 140)}${s('description') ? dim(`  $ ${umaLinha(s('command'), 80)}`) : ''}`;
    case 'Grep': return `Grep "${umaLinha(s('pattern'), 60)}"${s('path') ? ` em ${relativo(s('path'))}` : ''}`;
    case 'Glob': return `Glob ${s('pattern')}`;
    case 'Agent': case 'Task': return `Agente ${s('subagent_type') || 'geral'}: ${umaLinha(s('description'), 100)}`;
    case 'Skill': return `Skill ${s('skill')}`;
    case 'TodoWrite': return 'Atualizou a lista de passos';
    default: {
      const primeiro = Object.values(i).find((v) => typeof v === 'string');
      return `${nome}${primeiro ? ` ${umaLinha(primeiro, 100)}` : ''}`;
    }
  }
}

/** Converte uma linha do .jsonl da sessão nas linhas a mostrar (pode ser nenhuma). */
export function formatarEvento(ev) {
  if (!ev || typeof ev !== 'object') return [];
  const conteudo = ev.message?.content;
  const saida = [];
  if (ev.type === 'assistant' && Array.isArray(conteudo)) {
    for (const c of conteudo) {
      if (c?.type === 'text' && String(c.text ?? '').trim()) saida.push(`💬 ${umaLinha(c.text, 300)}`);
      else if (c?.type === 'tool_use') saida.push(`🔧 ${resumoFerramenta(c.name, c.input)}`);
    }
  } else if (ev.type === 'user' && Array.isArray(conteudo)) {
    for (const c of conteudo) {
      if (c?.type === 'tool_result' && c.is_error) {
        const txt = Array.isArray(c.content) ? c.content.map((x) => x?.text ?? '').join(' ') : c.content;
        saida.push(vermelho(`⚠️  erro: ${umaLinha(txt, 200)}`));
      }
    }
  }
  return saida;
}

/** Texto da tarefa a partir do prompt da fila (o que está entre aspas depois dos dois-pontos). */
export function tarefaDoPrompt(prompt) {
  const m = String(prompt ?? '').match(/Em andamento"\):\s*"(.*?)"\.(?:\s|$)/s);
  return m?.[1] ?? umaLinha(prompt, 60);
}

// ---------- leitura incremental ----------

/** @type {Map<string, {pos: number, resto: Buffer, rotulo: string, agente: string}>} */
const seguidos = new Map();
/** sessões já olhadas (fila ou não), para não reler a primeira linha toda hora */
const vistas = new Map(); // arquivo -> rotulo | null

function lerNovo(arq, estado) {
  let st;
  try { st = fs.statSync(arq); } catch { return []; }
  if (st.size < estado.pos) { estado.pos = 0; estado.resto = Buffer.alloc(0); }
  if (st.size === estado.pos) return [];
  const fd = fs.openSync(arq, 'r');
  try {
    const buf = Buffer.alloc(st.size - estado.pos);
    fs.readSync(fd, buf, 0, buf.length, estado.pos);
    estado.pos = st.size;
    const tudo = Buffer.concat([estado.resto, buf]);
    const ultimaQuebra = tudo.lastIndexOf(0x0a);
    if (ultimaQuebra < 0) { estado.resto = tudo; return []; }
    estado.resto = tudo.subarray(ultimaQuebra + 1);
    return tudo.subarray(0, ultimaQuebra).toString('utf8').split('\n').filter((l) => l.trim());
  } finally { fs.closeSync(fd); }
}

function primeiraMensagem(arq) {
  try {
    const fd = fs.openSync(arq, 'r');
    try {
      const buf = Buffer.alloc(64 * 1024);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      for (const l of buf.subarray(0, n).toString('utf8').split('\n')) {
        try {
          const ev = JSON.parse(l);
          if (ev?.type === 'user') {
            const c = ev.message?.content;
            return typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x?.text ?? '').join(' ') : '';
          }
        } catch { /* linha cortada ou não-JSON: tenta a próxima */ }
      }
    } finally { fs.closeSync(fd); }
  } catch { /* arquivo sumiu */ }
  return '';
}

function imprimir(estado, linhasJson, limite) {
  const saida = [];
  for (const l of linhasJson) {
    let ev;
    try { ev = JSON.parse(l); } catch { continue; }
    for (const txt of formatarEvento(ev)) saida.push({ ts: ev.timestamp, txt });
  }
  const mostrar = limite >= 0 ? saida.slice(-limite) : saida;
  if (limite >= 0 && saida.length > mostrar.length) console.log(dim(`   … ${saida.length - mostrar.length} passos anteriores ocultos`));
  for (const { ts, txt } of mostrar) {
    console.log(`${dim(hora(ts))} ${ciano(`[${estado.rotulo}]`)} ${magenta(estado.agente.padEnd(9))} ${txt}`);
  }
}

function seguir(arq, rotulo, agente, primeiraVez) {
  if (seguidos.has(arq)) return;
  const estado = { pos: 0, resto: Buffer.alloc(0), rotulo, agente };
  seguidos.set(arq, estado);
  imprimir(estado, lerNovo(arq, estado), primeiraVez ? HISTORICO : -1);
}

function varrer(dir, primeiraVez) {
  let nomes = [];
  try { nomes = fs.readdirSync(dir); } catch { return; }
  const limiteIdade = Date.now() - HORAS * 3600000;
  for (const n of nomes.filter((x) => x.endsWith('.jsonl'))) {
    const arq = path.join(dir, n);
    if (!vistas.has(arq)) {
      let mtime = 0;
      try { mtime = fs.statSync(arq).mtimeMs; } catch { continue; }
      if (mtime < limiteIdade) continue;
      const prompt = primeiraMensagem(arq);
      if (!prompt) continue; // ainda sem a primeira mensagem: tenta de novo depois
      const ehFila = prompt.startsWith(MARCA_FILA);
      const rotulo = ehFila ? umaLinha(tarefaDoPrompt(prompt), 26) : null;
      vistas.set(arq, rotulo);
      if (ehFila) {
        console.log(negrito(verde(`\n▶ Tarefa da fila: ${tarefaDoPrompt(prompt)}`)) + dim(`  (${n})`));
      }
    }
    const rotulo = vistas.get(arq);
    if (!rotulo) continue;
    seguir(arq, rotulo, 'principal', primeiraVez);
    // subagentes desta sessão (dev, revisor, tester...)
    const sub = path.join(dir, n.replace(/\.jsonl$/, ''), 'subagents');
    let subs = [];
    try { subs = fs.readdirSync(sub).filter((x) => x.endsWith('.jsonl')); } catch { /* sem subagentes ainda */ }
    for (const s of subs) {
      const sArq = path.join(sub, s);
      if (seguidos.has(sArq)) continue;
      let tipo = 'subagente';
      let desc = '';
      try {
        const meta = JSON.parse(fs.readFileSync(sArq.replace(/\.jsonl$/, '.meta.json'), 'utf8'));
        tipo = typeof meta?.agentType === 'string' ? meta.agentType : tipo;
        desc = typeof meta?.description === 'string' ? meta.description : '';
      } catch { /* sem meta */ }
      if (!primeiraVez) console.log(`${dim(hora())} ${ciano(`[${rotulo}]`)} ${amarelo(`↪ começou o agente ${tipo}${desc ? `: ${desc}` : ''}`)}`);
      seguir(sArq, rotulo, tipo, primeiraVez);
    }
  }
  for (const [arq, estado] of seguidos) {
    if (!primeiraVez) imprimir(estado, lerNovo(arq, estado), -1);
  }
}

const agendador = { pos: 0, resto: Buffer.alloc(0) };
function seguirAgendador(primeiraVez) {
  const linhas = lerNovo(AGENDADOR, agendador);
  for (const l of primeiraVez ? linhas.slice(-5) : linhas) console.log(amarelo(`📋 agendador: ${l.replace(/^﻿/, '')}`));
}

/** Pastas de configuração das contas do monitor (a fila roda em qualquer uma delas); sem perfis.json, só a padrão. */
export function pastasDasContas(home = os.homedir(), perfisFile = path.join(RAIZ_MONITOR, 'perfis.json')) {
  const out = [path.join(home, '.claude')];
  try {
    const j = JSON.parse(fs.readFileSync(perfisFile, 'utf8'));
    for (const p of Array.isArray(j.perfis) ? j.perfis : []) {
      if (!p || typeof p.dir !== 'string' || !p.dir.trim()) continue;
      const d = path.resolve(p.dir.trim().replace(/^~(?=$|[\\/])/, home));
      if (!out.some((x) => x.toLowerCase() === d.toLowerCase())) out.push(d);
    }
  } catch { /* sem perfis.json: só a pasta padrão */ }
  return out;
}

function main() {
  // relidas a cada volta: conta criada no monitor entra sem reiniciar
  const pastas = () => pastasDasContas().map((c) => pastaDeSessoes(RAIZ, os.homedir(), c));
  console.log(negrito(`Acompanhando a fila automática de ${path.basename(RAIZ)}`) + dim(`  (Ctrl+C para sair)`));
  console.log(dim(`Sessões: ${pastas().join('  |  ')}`));
  console.log(dim(`Fila: ${FILA}\n`));
  seguirAgendador(true);
  for (const dir of pastas()) varrer(dir, true);
  if (seguidos.size === 0) console.log(dim('\nNenhuma tarefa da fila rodando agora. Esperando a próxima…'));
  setInterval(() => {
    try { seguirAgendador(false); for (const dir of pastas()) varrer(dir, false); } catch (e) {
      console.error(vermelho(`Erro ao ler: ${e instanceof Error ? e.message : String(e)}`));
    }
  }, INTERVALO_MS);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
