// Porta do monitor por usuario do Windows.
// A 4317 e a preferida, mas e global na maquina: com dois usuarios, o segundo servidor nao subia e o widget dele
// lia o servidor do primeiro (dados de outra pessoa, sem atualizar). Agora cada servidor escolhe uma porta livre
// (4317..4336) que nao seja de outro usuario e a grava num arquivo da pasta do proprio usuario; widget, afazeres,
// fila e extensao leem de la.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const PORTA_PADRAO = Number(process.env.MONITORIA_PORTA_BASE) || 4317; // MONITORIA_PORTA_BASE: so para testes
export const PORTAS_TENTADAS = 20;

/** Arquivo com a porta do servidor deste usuario (MONITORIA_PORTA_ARQ existe para os testes). */
export function arquivoPorta() {
  if (process.env.MONITORIA_PORTA_ARQ) return process.env.MONITORIA_PORTA_ARQ;
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'claude-chat-monitor-porta.json');
}

/** Identificador do servidor: usuario do Windows + pasta do monitor. Nao revela caminhos. */
export function identidade(pasta) {
  return crypto.createHash('sha256').update(`${os.homedir().toLowerCase()}|${path.resolve(pasta).toLowerCase()}`).digest('hex').slice(0, 16);
}

const portaValida = (n) => Number.isInteger(n) && n >= 1024 && n <= 65535;

/** Porta gravada pelo servidor deste usuario, ou null (sem arquivo, JSON invalido ou valor fora do esperado). */
export function lerPorta() {
  try {
    const j = JSON.parse(fs.readFileSync(arquivoPorta(), 'utf8').replace(/^﻿/, ''));
    return j && portaValida(j.porta) ? j.porta : null;
  } catch { return null; } // sem arquivo ou invalido: quem chamou usa a padrao
}

/** Porta que os clientes devem usar: variavel de ambiente, depois o arquivo, depois a padrao. */
export function portaDoMonitor() {
  const env = Number(process.env.CHAT_MONITOR_PORT);
  return portaValida(env) ? env : lerPorta() ?? PORTA_PADRAO;
}

/** Grava a porta (atomico: temporario + rename). Falha de disco nao derruba o servidor. */
export function gravarPorta(porta, id) {
  const arq = arquivoPorta();
  try {
    fs.mkdirSync(path.dirname(arq), { recursive: true });
    const tmp = `${arq}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ porta, id }));
    fs.renameSync(tmp, arq);
    return true;
  } catch (e) {
    console.error('Nao consegui gravar a porta do monitor:', e.message);
    return false;
  }
}

/** Quem responde na porta: o `id` de /api/quem, ou null (nada, ou um servidor antigo/de outro programa). */
export async function quemEstaNa(porta, ms = 1500) {
  try {
    const r = await fetch(`http://127.0.0.1:${porta}/api/quem`, { signal: AbortSignal.timeout(ms) });
    if (!r.ok) return null;
    const j = await r.json();
    return j && typeof j.id === 'string' ? j.id : null;
  } catch { return null; }
}

/** Portas a tentar, na ordem: a gravada e depois a faixa padrao. */
export function candidatas() {
  const lista = [];
  const salva = lerPorta();
  if (salva) lista.push(salva);
  for (let i = 0; i < PORTAS_TENTADAS; i++) if (!lista.includes(PORTA_PADRAO + i)) lista.push(PORTA_PADRAO + i);
  return lista;
}
